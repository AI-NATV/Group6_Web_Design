"""Overview, sample data, demo accounts, rate limits and the extended visuals."""

from datetime import timedelta

import pytest
from sqlmodel import select

from backend import config
from backend.db_models import GUEST_DOMAIN, Dataset, User, Visual, utc_now
from backend.services.overview_service import aggregation_for

DATASETS = "/api/v1/datasets"

# Two four-day halves: North doubles, South halves. Unit price must be averaged, never summed.
CSV = "date,region,revenue,unit_price\n" + "".join(
    f"2026-03-{day:02d},North,{10 if day <= 4 else 20},5\n2026-03-{day:02d},South,{40 if day <= 4 else 20},7\n"
    for day in range(1, 9))


def upload(client, text=CSV, name="sales.csv"):
    response = client.post(DATASETS, files={"file": (name, text.encode(), "text/csv")})
    assert response.status_code == 201, response.text
    return response.json()["id"]


def overview(client, dataset_id, **params):
    response = client.get(f"{DATASETS}/{dataset_id}/overview", params=params)
    assert response.status_code == 200, response.text
    return response.json()


def test_totals_are_summed_and_prices_averaged(alice):
    body = overview(alice, upload(alice))
    kpis = {item["measure"]: item for item in body["kpis"]}
    assert body["measure"] == "revenue"
    assert kpis["revenue"]["value"] == 4 * 50 + 4 * 40
    assert (kpis["unit_price"]["aggregation"], kpis["unit_price"]["value"]) == ("average", 6)
    assert kpis["__rows__"]["value"] == 16
    assert kpis["revenue"]["previous"] is None  # nothing earlier to compare with


def test_a_period_is_compared_with_the_equally_long_one_before(alice):
    body = overview(alice, upload(alice), start="2026-03-05", end="2026-03-08")
    assert body["compared_with"] == {"start": "2026-03-01", "end": "2026-03-04"}
    assert body["kpis"][0]["change_pct"] == pytest.approx(-20)
    assert {item["label"]: item["change_pct"] for item in body["breakdowns"][0]["items"]} == {"North": 100, "South": -50}
    codes = {item["code"]: item for item in body["insights"]}
    assert codes["change"]["tone"] == "down" and codes["decline"]["label"] == "South"


def test_no_comparison_when_the_earlier_period_is_incomplete(alice):
    assert overview(alice, upload(alice), start="2026-03-03")["compared_with"] is None


def test_category_filter_changes_every_number(alice):
    body = overview(alice, upload(alice), dimension="region", value="North")
    assert body["kpis"][0]["value"] == 4 * 10 + 4 * 20
    assert body["dimensions"]["region"] == ["North", "South"]  # the choices stay complete


def test_weekday_table_is_an_average_per_day(alice):
    rows = {row["label"]: row["values"] for row in overview(alice, upload(alice))["weekdays"]["rows"]}
    assert rows["North"][6] == 15  # Sundays 1 March (10) and 8 March (20)


def test_overview_works_without_dates_or_numbers(alice):
    body = overview(alice, upload(alice, "city\nHue\nHue\nHanoi\nHanoi\n"))
    assert body["measure"] == "__rows__" and body["trend"]["points"] == [] and body["range"] is None
    assert body["kpis"][0]["value"] == 4


@pytest.mark.parametrize("params, status", [
    ({"measure": "region"}, 400), ({"dimension": "revenue"}, 400), ({"start": "2026-03-05", "end": "2026-03-01"}, 400),
    ({"start": "yesterday"}, 422),
])
def test_invalid_overview_requests(alice, params, status):
    assert alice.get(f"{DATASETS}/{upload(alice)}/overview", params=params).status_code == status


def test_an_empty_period_is_not_an_error(alice):
    body = overview(alice, upload(alice), start="2027-01-01", end="2027-02-01")
    assert body["rows"] == 0 and body["kpis"][0]["value"] is None


def test_overview_is_private(alice, client, login):
    dataset_id = upload(alice)
    assert client.get(f"{DATASETS}/{dataset_id}/overview").status_code == 401
    assert client.get(f"{DATASETS}/{dataset_id}/overview", headers=login("bob")).status_code == 403


@pytest.mark.parametrize("column, expected", [
    ("revenue", "sum"), ("quantity", "sum"), ("Volume", "sum"), ("unit_price", "average"), ("Close/Last", "average"),
    ("customer_age", "average"), ("usage", "sum"), ("storage", "sum"),
])
def test_default_aggregation(column, expected):
    assert aggregation_for(column) == expected


def test_sample_dataset_supports_overview_and_forecast(alice):
    created = alice.post(f"{DATASETS}/sample")
    assert created.status_code == 201
    dataset_id = created.json()["id"]
    body = overview(alice, dataset_id, start="2026-04-01", end="2026-06-30")
    assert body["compared_with"] and body["insights"] and len(body["breakdowns"]) == 3
    forecast = alice.post(f"{DATASETS}/{dataset_id}/forecast", json={
        "time_column": "date", "target_column": "revenue", "horizon": 14, "duplicate_policy": "sum", "season_length": 7})
    assert forecast.status_code == 200, forecast.text
    result = forecast.json()
    assert {item["model"] for item in result["comparison"]} >= {"seasonal_naive", "holt_winters"}
    assert all(point["lower"] <= point["predicted"] <= point["upper"] for point in result["forecast"])
    assert 0 <= result["interval"]["test_covered"] <= result["interval"]["test_count"] == 14


def test_holt_winters_follows_a_trend_with_a_season(alice):
    pattern = [0, 5, 10, 40]
    rows = "".join(f"{value}\n" for value in (
        f"2026-{1 + index // 28:02d}-{1 + index % 28:02d},{100 + index + pattern[index % 4]}" for index in range(80)))
    dataset_id = upload(alice, "date,revenue\n" + rows)
    result = alice.post(f"{DATASETS}/{dataset_id}/forecast", json={
        "time_column": "date", "target_column": "revenue", "horizon": 4, "season_length": 4}).json()
    assert "holt_winters" in result["combined_models"]
    assert [point["predicted"] for point in result["forecast"]] == pytest.approx(
        [100 + index + pattern[index % 4] for index in range(80, 84)], abs=2)


def test_demo_account_is_ready_to_use(client):
    token = client.post("/api/v1/demo")
    assert token.status_code == 201
    headers = {"Authorization": f"Bearer {token.json()['access_token']}"}
    me = client.get("/api/v1/me", headers=headers).json()
    assert me["role"] == "user" and me["email"].endswith(GUEST_DOMAIN)
    dataset = client.get(DATASETS, headers=headers).json()[0]
    assert len(client.get(f"{DATASETS}/{dataset['id']}/visuals", headers=headers).json()) == 3


def test_expired_guests_are_deleted_but_real_accounts_stay(client, session, make_user):
    client.post("/api/v1/demo")
    guest = session.exec(select(User)).one()
    guest.created_at = utc_now() - timedelta(hours=25)
    old_id, alice_user = guest.id, make_user("alice")
    alice_user.created_at = utc_now() - timedelta(days=90)
    session.commit()
    client.post("/api/v1/demo")
    assert session.get(User, old_id) is None or session.get(User, old_id).created_at != guest.created_at
    assert len(session.exec(select(User)).all()) == 2
    assert len(session.exec(select(Dataset)).all()) == 1 and len(session.exec(select(Visual)).all()) == 3


def test_demo_can_be_disabled_and_its_domain_is_reserved(client, monkeypatch):
    monkeypatch.setattr(config, "DEMO_ENABLED", False)
    assert client.post("/api/v1/demo").status_code == 404
    body = {"email": f"me@{GUEST_DOMAIN}", "password": "password123"}
    assert client.post("/api/v1/register", json=body).status_code == 422


def test_repeated_logins_are_limited(client):
    form = {"username": "nobody@example.com", "password": "wrong-password"}
    codes = [client.post("/api/v1/token", data=form).status_code for _ in range(11)]
    assert codes == [401] * 10 + [429]


@pytest.mark.parametrize("body, status", [
    ({"chart_type": "bar", "fields": {"dimension": "date", "measure": "revenue", "series": "region", "grain": "week"}}, 201),
    ({"chart_type": "donut", "fields": {"dimension": "region", "measure": "revenue"},
      "date_filter": {"column": "date", "start": "2026-03-01", "end": "2026-03-04"}}, 201),
    ({"chart_type": "donut", "fields": {"dimension": "region", "measure": "revenue", "series": "region"}}, 422),
    ({"chart_type": "line", "fields": {"dimension": "date", "measure": "revenue", "grain": "century"}}, 422),
    ({"chart_type": "line", "fields": {"dimension": "date", "measure": "revenue", "series": "nope"}}, 400),
    ({"chart_type": "bar", "fields": {"dimension": "region", "measure": "revenue"},
      "date_filter": {"column": "date", "start": "2026-03-04", "end": "2026-03-01"}}, 422),
])
def test_extended_visuals(alice, body, status):
    response = alice.post(f"{DATASETS}/{upload(alice)}/visuals", json=body)
    assert response.status_code == status, response.text
