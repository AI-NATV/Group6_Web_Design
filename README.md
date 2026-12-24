# Revenue Analytics

[![Tests](https://github.com/AI-NATV/Group6_Web_Design/actions/workflows/tests.yml/badge.svg)](https://github.com/AI-NATV/Group6_Web_Design/actions/workflows/tests.yml)

Turn a sales CSV into a dashboard, custom charts and a tested forecast. For small shops and teams without a BI tool.

![Overview page](docs/images/overview.webp)

## Features

- **Overview:** KPIs compared with the previous period, trend, breakdowns, weekday heatmap and key findings. Click a chart to filter the page.
- **Data:** drag-and-drop upload; dates, currencies and percentages are recognised; quality score and one-click cleaning.
- **Charts:** seven chart types with a live preview, suggested charts, and PNG or CSV export.
- **Forecast:** up to nine methods compete on past data and the best three are averaged; the result shows its typical error, a likely range and how far to trust it.
- **Assistant:** suggests charts and forecasts that fit the data. With a Gemini (free tier) or Claude API key it also answers typed questions and draws the result.
- **Everywhere:** English and Vietnamese, light and dark, phone to desktop, and a guest mode with sample data.

![Forecast page](docs/images/forecast.webp)

![Assistant panel](docs/images/assistant.webp)

## Built with

| Part | Technology |
|---|---|
| Backend | Python, FastAPI, SQLModel, Alembic, SQLite or PostgreSQL |
| Analysis | pandas, NumPy, scikit-learn |
| Assistant | Gemini or Claude API with function calling (optional) |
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

To turn on typed questions, set `GEMINI_API_KEY` (free tier, from [Google AI Studio](https://aistudio.google.com/apikey)) or `ANTHROPIC_API_KEY` (or run `ant auth login` and set `ASSISTANT_ENABLED=true`, [ant CLI](https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart)) before starting. Everything else works without it. Hosting is described in the [technical notes](docs/TECHNICAL.md#deploy-on-render).

## Test

```powershell
python -m pytest backend/tests -q
```

The tests use an empty in-memory database and never touch your data.

## More

[Technical notes](docs/TECHNICAL.md): structure, data model, API, forecasting method, assistant, configuration and limitations.

Made by Group 6 for the Web Design and Programming course. The sample data is synthetic.
