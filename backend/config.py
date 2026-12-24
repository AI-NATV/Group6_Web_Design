"""Small, environment-based configuration surface for the API."""

from __future__ import annotations

import os


def _origins_from_environment() -> list[str]:
    """Return explicitly configured development/browser origins.

    The `null` entry supports opening the prototype HTML directly from disk in
    development. Deployments should set ALLOWED_ORIGINS to their real HTTPS
    frontend origin(s), and should normally serve the included frontend at
    `/app/` instead.
    """

    default = (
        "http://127.0.0.1:8000,http://localhost:8000,"
        "http://127.0.0.1:5500,http://localhost:5500,null"
    )
    raw_origins = os.getenv("ALLOWED_ORIGINS", default)
    return [origin.strip() for origin in raw_origins.split(",") if origin.strip()]


MAX_FILE_SIZE = int(os.getenv("MAX_FILE_SIZE_BYTES", str(10 * 1024 * 1024)))
ALLOWED_ORIGINS = _origins_from_environment()

# SQLite (a file under the git-ignored data/ folder) for development; set a
# PostgreSQL URL such as postgresql+psycopg://user:password@localhost:5432/dbname
# in the environment for a shared or deployed database. Never commit credentials.
def _database_url() -> str:
    """Hosts such as Render and Neon hand out postgres:// or postgresql:// URLs; this app uses the psycopg 3 driver."""

    url = os.getenv("DATABASE_URL", "").strip() or "sqlite:///./data/app.db"
    scheme, separator, rest = url.partition("://")
    return f"postgresql+psycopg://{rest}" if separator and scheme in ("postgres", "postgresql") else url


DATABASE_URL = _database_url()

# Signs login tokens (JWT). Required, with no default: anyone who knows it can
# forge a token for any user. Generate one per environment with
#   python -c "import secrets; print(secrets.token_hex(32))"
SECRET_KEY = os.getenv("SECRET_KEY", "")
# "Try the demo" creates guest accounts that are deleted after 24 hours.
DEMO_ENABLED = os.getenv("DEMO_ENABLED", "true").strip().lower() in ("1", "true", "yes")
ACCESS_TOKEN_EXPIRE_MINUTES = int(os.getenv("ACCESS_TOKEN_EXPIRE_MINUTES", "30"))

# Chat assistant (optional). Keys stay in the server's environment and never reach the
# browser. Without one, only the built-in suggestions work. Claude is used when both are set.
GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "").strip()


def _assistant_provider() -> str:
    """"claude", "gemini" or "" when the chat is off."""

    choice = os.getenv("ASSISTANT_PROVIDER", "").strip().lower()
    signed_in = os.getenv("ASSISTANT_ENABLED", "").strip().lower() in ("1", "true", "yes")  # for "ant auth login"
    claude = signed_in or bool(os.getenv("ANTHROPIC_API_KEY") or os.getenv("ANTHROPIC_AUTH_TOKEN"))
    available = {"claude": claude, "gemini": bool(GEMINI_API_KEY)}
    if choice:
        return choice if available.get(choice) else ""
    return next((name for name, usable in available.items() if usable), "")


ASSISTANT_PROVIDER = _assistant_provider()
ASSISTANT_MODEL = os.getenv("ASSISTANT_MODEL", "").strip() or (
    "gemini-3.5-flash-lite" if ASSISTANT_PROVIDER == "gemini" else "claude-opus-5-6")
# Questions per day for the whole site: they cost money, or use up the free quota.
ASSISTANT_DAILY_LIMIT = int(os.getenv("ASSISTANT_DAILY_LIMIT", "100"))
