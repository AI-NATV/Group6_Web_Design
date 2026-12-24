"""Two more forecasting methods that learn only from the series' own past.

Both were chosen with a rolling comparison (docs/TECHNICAL.md): they lowered the
error, while gradient boosting did not and was left out.
"""

import numpy as np
from sklearn.linear_model import Ridge

MIN_RIDGE_ORIGINS = 20
MAX_RIDGE_ORIGINS = 600


def theta(values, horizon, season):
    """Theta method: smoothed level plus half of the linear trend, on season-adjusted values."""

    series = np.asarray(values, dtype=float)
    count = len(series)
    pattern = np.zeros(max(season, 1))
    if season >= 2:
        weights = np.ones(season) / season if season % 2 else np.r_[0.5, np.ones(season - 1), 0.5] / season
        trend = np.convolve(series, weights, "valid")
        offset = (len(weights) - 1) // 2
        rest = series[offset:offset + len(trend)] - trend
        slots = (np.arange(len(rest)) + offset) % season
        pattern = np.array([rest[slots == slot].mean() if (slots == slot).any() else 0.0 for slot in range(season)])
        pattern -= pattern.mean()
        series = series - pattern[np.arange(count) % season]
    slope = float(np.polyfit(np.arange(count), series, 1)[0])
    best = None
    for alpha in (0.05, 0.1, 0.2, 0.3, 0.5, 0.7, 0.9):
        level, loss = series[0], 0.0
        for value in series[1:]:
            loss += (value - level) ** 2
            level += alpha * (value - level)
        if best is None or loss < best[0]:
            best = (loss, level, alpha)
    _, level, alpha = best
    start = (1 - (1 - alpha) ** count) / alpha
    predictions = [float(level + 0.5 * slope * (step + start) + pattern[(count + step) % len(pattern)]) for step in range(horizon)]
    return predictions, {"alpha": alpha, "slope": slope, "season_length": season}


def _ridge_history(season):
    return 4 * max(7, season)


def ridge_available(count, horizon, season):
    return count - horizon - _ridge_history(season) + 1 >= MIN_RIDGE_ORIGINS


def ridge_history(values, horizon, season):
    """One Ridge regression per run, pooled over all steps.

    Each row looks back from one origin: the same season slot one, two and three
    seasons ago, the last value and recent averages, all relative to the recent level.
    """

    series = np.asarray(values, dtype=float)
    count, season = len(series), max(season, 1)
    window = max(7, season)
    totals = np.r_[0.0, np.cumsum(series)]

    def rows(origins):
        origin = np.repeat(origins, horizon)
        step = np.tile(np.arange(horizon), len(origins))

        def recent(size):
            return (totals[origin] - totals[origin - size]) / size

        level = recent(window)
        columns = [series[origin - season + step % season - season * back] - level for back in range(3)]
        columns += [series[origin - 1] - level, recent(3) - level, recent(4 * window) - level]
        return np.column_stack(columns), level, origin + step

    origins = np.arange(_ridge_history(season), count - horizon + 1)[-MAX_RIDGE_ORIGINS:]
    features, level, targets = rows(origins)
    scale = features.std(axis=0) + 1e-9
    model = Ridge(alpha=1.0).fit(features / scale, series[targets] - level)
    future, future_level, _ = rows(np.array([count]))
    predictions = model.predict(future / scale) + future_level
    return [float(value) for value in predictions], {"alpha": 1.0, "training_origins": len(origins), "season_length": season if season > 1 else 0}
