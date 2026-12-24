"""Pydantic response contracts exposed by the FastAPI application."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field


class HealthResponse(BaseModel):
    status: str = "ok"
    service: str = "revenue-analytics-api"


class ForecastObservation(BaseModel):
    date: Any = None
    value: Any = None


class ForecastRequest(BaseModel):
    time_column: str = Field(min_length=1, max_length=200)
    target_column: str = Field(min_length=1, max_length=200)
    observations: list[ForecastObservation] = Field(min_length=1, max_length=50000)
    horizon: int = Field(default=7, ge=1, le=90)
    frequency: Literal["auto", "daily", "weekly", "monthly", "observations"] = "auto"
    missing_policy: Literal["error", "drop"] = "error"
    duplicate_policy: Literal["error", "sum", "mean"] = "error"
    season_length: int = Field(default=0, ge=0, le=365)


class ForecastMetrics(BaseModel):
    mae: float
    rmse: float


class ForecastPoint(BaseModel):
    step: int
    date: str | None
    predicted: float
    # Typical error range, estimated from the validation errors (see "interval" in the response).
    lower: float | None = None
    upper: float | None = None


class BacktestPoint(BaseModel):
    date: str
    actual: float
    predicted: float
    naive: float


class ForecastResponse(BaseModel):
    time_column: str
    target_column: str
    horizon: int
    frequency: str
    selected_model: str
    combined_models: list[str] = []  # the methods averaged when selected_model is "combination"
    model_parameters: dict[str, Any]
    comparison: list[dict[str, Any]]
    test_metrics: ForecastMetrics
    naive_test_metrics: ForecastMetrics
    splits: dict[str, Any]
    quality: dict[str, Any]
    warnings: list[str]
    history: list[dict[str, Any]]
    backtest: list[BacktestPoint]
    forecast: list[ForecastPoint]
    interval: dict[str, Any]
    reliability: dict[str, Any]  # level, error_vs_naive, rounds_won, rounds


class DatasetForecastTask(BaseModel):
    """One saved series; no client-supplied observations or ownership fields."""

    time_column: str = Field(min_length=1, max_length=200)
    target_column: str = Field(min_length=1, max_length=200)
    horizon: int = Field(default=7, ge=1, le=90)
    frequency: Literal["auto", "daily", "weekly", "monthly", "observations"] = "auto"
    missing_policy: Literal["error", "drop"] = "error"
    duplicate_policy: Literal["error", "sum", "mean"] = "error"
    season_length: int = Field(default=0, ge=0, le=365)
    series_column: str | None = Field(default=None, max_length=200)
    series_value: str | int | float | bool | None = None


class AssistedForecastRequest(DatasetForecastTask):
    selected_features: list[str] = Field(default_factory=list, max_length=8)
    confirmed: bool = False
    review_token: str | None = Field(default=None, max_length=64)


class AssistedForecastResponse(ForecastResponse):
    feature_plan: dict[str, Any]
    insights: dict[str, Any]
    # Id of the saved run (see GET /api/v1/forecast-runs/{id}); None if it could not be saved.
    run_id: int | None = None
