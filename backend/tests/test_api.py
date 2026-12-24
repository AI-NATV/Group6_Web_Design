"""Health, static frontend and CSV upload validation."""

import re


def test_health_check_returns_service_status(client):
    response = client.get("/health")

    assert response.status_code == 200
    assert response.json() == {"status": "ok", "service": "revenue-analytics-api"}
    assert response.headers["X-Request-ID"]


def test_frontend_workspaces_are_served_same_origin(client):
    pages = {"": "dropzone", "overview.html": "kpis", "visualize.html": "chartTypes", "forecast.html": "forecastForm",
             "login.html": "demoButton", "register.html": "registerForm"}
    for page, element_id in pages.items():
        response = client.get(f"/app/{page}")
        assert response.status_code == 200
        assert f'id="{element_id}"' in response.text
        assert response.headers["Cache-Control"] == "no-cache, must-revalidate"
        assert "\u00c2\u00b7" not in response.text  # text saved twice in the wrong encoding
        # Every local script, style sheet and image a page names must exist.
        for path in re.findall(r'(?:src|href)="((?:js|css|img)/[^"#?]+)', response.text):
            assert client.get(f"/app/{path}").status_code == 200, path


def test_upload_returns_json_safe_dataset(alice):
    response = alice.post(
        "/api/v1/datasets",
        files={"file": ("sales.csv", b"region,revenue\nNorth,1200\nSouth,\n", "text/csv")},
    )

    assert response.status_code == 201
    assert response.json()["columns"] == ["region", "revenue"]
    assert response.json()["data"][1]["revenue"] is None


def test_upload_normalizes_currency_without_losing_raw_values(alice):
    response = alice.post(
        "/api/v1/datasets",
        files={"file": ("prices.csv", b"date,close\n2026-09-01,\"$1,234.50\"\n2026-09-02,($12.25)\n", "text/csv")},
    )

    assert response.status_code == 201
    payload = response.json()
    assert payload["raw_data"][0]["close"] == "$1,234.50"
    assert payload["data"][0]["close"] == 1234.5
    assert payload["data"][1]["close"] == -12.25
    assert payload["profiles"]["close"]["detected_type"] == "currency"


def test_upload_normalizes_an_unambiguous_us_date_format(alice):
    response = alice.post(
        "/api/v1/datasets",
        files={"file": ("prices.csv", b"date,close\n07/31/2025,$177.87\n07/30/2025,$179.27\n", "text/csv")},
    )

    assert response.status_code == 201
    payload = response.json()
    assert payload["data"][0]["date"] == "2025-07-31"
    assert payload["profiles"]["date"]["date_format"] == "month/day/year"


def test_upload_rejects_invalid_files(alice):
    invalid_extension = alice.post(
        "/api/v1/datasets", files={"file": ("sales.txt", b"region,revenue\nNorth,1", "text/plain")}
    )
    empty_csv = alice.post("/api/v1/datasets", files={"file": ("sales.csv", b"", "text/csv")})

    assert invalid_extension.status_code == 400
    assert "Only CSV" in invalid_extension.json()["detail"]
    assert empty_csv.status_code == 400
    assert "empty" in empty_csv.json()["detail"].lower()


def test_upload_rejects_header_only_csv(alice):
    response = alice.post("/api/v1/datasets", files={"file": ("sales.csv", b"region,revenue\n", "text/csv")})

    assert response.status_code == 400
    assert "no data rows" in response.json()["detail"].lower()


def test_forecast_requires_real_observations(client):
    response = client.post("/forecast?period=1week")
    assert response.status_code == 422
