import pytest
from fastapi.testclient import TestClient
from sqlalchemy.exc import OperationalError

from backend import config, database
from backend.main import app


@pytest.mark.parametrize("given, expected", [
    ("postgres://u:p@host/db", "postgresql+psycopg://u:p@host/db"),
    ("postgresql://u:p@host/db?sslmode=require", "postgresql+psycopg://u:p@host/db?sslmode=require"),
    ("postgresql+psycopg://u:p@host/db", "postgresql+psycopg://u:p@host/db"),
    ("sqlite:///./x.db", "sqlite:///./x.db"),
    ("", "sqlite:///./data/app.db"),
])
def test_database_url_from_a_host_is_accepted(monkeypatch, given, expected):
    monkeypatch.setenv("DATABASE_URL", given)
    assert config._database_url() == expected


def test_site_starts_without_a_database_and_recovers(monkeypatch):
    attempts = []

    def down():
        attempts.append(1)
        raise OperationalError("connect", {}, Exception("no such host"))

    monkeypatch.setattr(database, "_ready", False)
    monkeypatch.setattr(database, "_last_failure", None)
    monkeypatch.setattr(database, "create_db_and_tables", down)
    with TestClient(app) as client:
        assert client.get("/health").status_code == 200
        assert client.get("/", follow_redirects=False).headers["location"] == "/app/login.html"
        assert client.get("/app/login.html").status_code == 200
        response = client.post("/api/v1/token", data={"username": "a@example.com", "password": "password123"})
        assert response.status_code == 503
        assert "database" in response.json()["detail"] and "no such host" not in response.text
        assert len(attempts) == 1  # no new attempt within the pause
        monkeypatch.setattr(database, "create_db_and_tables", lambda: None)
        monkeypatch.setattr(database, "_last_failure", None)
        database.prepare_database()
        assert database._ready


def test_an_outdated_schema_still_stops_the_start(monkeypatch):
    def outdated():
        raise RuntimeError("run: alembic upgrade head")

    monkeypatch.setattr(database, "_ready", False)
    monkeypatch.setattr(database, "_last_failure", None)
    monkeypatch.setattr(database, "create_db_and_tables", outdated)
    with pytest.raises(RuntimeError, match="alembic"):
        with TestClient(app):
            pass
