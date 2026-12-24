# Revenue Analytics

[![Tests](https://github.com/AI-NATV/Group6_Web_Design/actions/workflows/tests.yml/badge.svg)](https://github.com/AI-NATV/Group6_Web_Design/actions/workflows/tests.yml)

Turn a sales CSV into a dashboard, custom charts and a tested forecast. For small shops and teams without a BI tool.

![Overview page](docs/images/overview.webp)

## Features

- **Overview:** KPIs compared with the previous period, trend, breakdowns, weekday heatmap and key findings. Click a chart to filter the page.
- **Data:** drag-and-drop upload; dates, currencies and percentages are recognised; quality score and one-click cleaning.
- **Charts:** seven chart types with a live preview, suggested charts, and PNG or CSV export.
- **Forecast:** up to six methods compete on past data; the result shows its typical error, a likely range and a comparison with a simple guess.
- **Everywhere:** English and Vietnamese, light and dark, phone to desktop, and a guest mode with sample data.

![Forecast page](docs/images/forecast.webp)

## Built with

| Part | Technology |
|---|---|
| Backend | Python, FastAPI, SQLModel, Alembic, SQLite or PostgreSQL |
| Analysis | pandas, NumPy, scikit-learn |
| Frontend | HTML, CSS and JavaScript without a framework, Chart.js |
| Security | bcrypt, JWT, per-user data access, request limits |
| Quality | pytest, a browser check, GitHub Actions |

## Run it

Needs Python 3.11 or newer.

```powershell
python -m venv .venv
.venv\Scripts\Activate.ps1
pip install -r requirements.txt
$env:SECRET_KEY = python -c "import secrets; print(secrets.token_hex(32))"
alembic upgrade head
uvicorn backend.main:app --reload
```

Open <http://127.0.0.1:8000/app/login.html> and choose **Try it with sample data**. The API documentation is at <http://127.0.0.1:8000/docs>.

A new `SECRET_KEY` signs everyone out, so keep one value for a real deployment.

## Test

```powershell
python -m pytest backend/tests -q
```

The tests use an empty in-memory database and never touch your data.

## More

[Technical notes](docs/TECHNICAL.md): structure, data model, API, forecasting method, configuration and limitations.

Made by Group 6 for the Web Design and Programming course. The sample data is synthetic.
