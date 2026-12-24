"""Dashboard overview: KPIs, trend, breakdowns and plain findings for one dataset.

Everything is computed on the server from the saved rows, so the browser only
draws. Findings are returned as codes with parameters; the frontend words them
in the user's language.
"""

from __future__ import annotations

import re
from datetime import date

import pandas as pd

ROWS = "__rows__"  # pseudo-measure: number of records
MAX_KPI_MEASURES = 3
MAX_BREAKDOWN_ITEMS = 6
# Adding these up is meaningless (a sum of prices is not a price), so they are averaged.
NON_ADDITIVE = re.compile(
    r"(^|_)(price|rate|ratio|percent|percentage|pct|score|rating|age|avg|average|mean|margin|open|close|last|high|low|index|temperature)(_|$)"
)


class OverviewError(ValueError):
    pass


def aggregation_for(column: str, profile: dict | None = None) -> str:
    if (profile or {}).get("detected_type") == "percentage":
        return "average"
    name = re.sub(r"[^a-z0-9]+", "_", column.lower())
    return "average" if NON_ADDITIVE.search(name) else "sum"


def classify_columns(dataset, frame):
    """Split the columns into date / measures / dimensions using the user's review, else the import profile."""

    dates, measures, dimensions = [], [], []
    for column in dataset.columns:
        review = dataset.semantic_model.get(column, {})
        kind = review.get("type") or dataset.profiles.get(column, {}).get("analysis_type", "text")
        role = review.get("role")
        if kind == "date":
            dates.append(column)
        elif kind == "number" and role not in ("id", "category"):
            measures.append(column)
        elif role != "id" and dataset.profiles.get(column, {}).get("detected_type") != "identifier":
            distinct = frame[column].nunique()
            if 2 <= distinct <= min(50, max(2, len(frame) // 2)):
                dimensions.append(column)
    # Real totals (revenue, quantity) first; averages (price, rating) after them.
    measures.sort(key=lambda column: aggregation_for(column, dataset.profiles.get(column)) == "average")
    return dates, measures, dimensions


def _aggregate(values: pd.Series, how: str) -> float | None:
    values = values.dropna()
    if values.empty:
        return None
    return float(values.sum() if how == "sum" else values.mean())


def _change(current, previous):
    if current is None or not previous:
        return None
    return 100 * (current - previous) / abs(previous)


def _buckets(days: pd.Series, start: pd.Timestamp, end: pd.Timestamp):
    """Daily, weekly or monthly buckets; weeks are counted back from the last day so the newest one is complete."""

    span = (end - start).days + 1
    if span <= 92:
        return "day", days
    if span <= 400:
        return "week", end - pd.to_timedelta(((end - days).dt.days // 7) * 7 + 6, unit="D")
    return "month", days.dt.to_period("M").dt.to_timestamp()


def _is_partial(grain, label, start, end) -> bool:
    if grain == "week":
        return bool(label < start)
    if grain == "month":
        return bool(label < start or label + pd.offsets.MonthEnd(0) > end)
    return False


def _clean(value) -> str:
    return str(value)


def build_overview(dataset, start: date | None = None, end: date | None = None, measure: str | None = None,
                   dimension: str | None = None, value: str | None = None) -> dict:
    frame = pd.DataFrame(dataset.data, columns=dataset.columns)
    dates, measures, dimensions = classify_columns(dataset, frame)
    if measure and measure != ROWS and measure not in measures:
        raise OverviewError(f"{measure!r} is not a numeric measure of this dataset.")
    if dimension and dimension not in dimensions:
        raise OverviewError(f"{dimension!r} is not a category of this dataset.")
    if start and end and start > end:
        raise OverviewError("The start date must not be after the end date.")

    measure = measure or (measures[0] if measures else ROWS)
    how = {column: aggregation_for(column, dataset.profiles.get(column)) for column in measures} | {ROWS: "sum"}
    frame[ROWS] = 1
    for column in measures:
        frame[column] = pd.to_numeric(frame[column], errors="coerce")

    date_column = dates[0] if dates else None
    available = None
    if date_column:
        frame["__day__"] = pd.to_datetime(frame[date_column], format="%Y-%m-%d", errors="coerce")
        frame = frame[frame["__day__"].notna()]
        if frame.empty:
            date_column = None
            frame = pd.DataFrame(dataset.data, columns=dataset.columns).assign(**{ROWS: 1})
        else:
            available = (frame["__day__"].min(), frame["__day__"].max())

    options = {name: sorted(frame[name].dropna().map(_clean).unique()) for name in dimensions}
    if dimension and value is not None:
        frame = frame[frame[dimension].map(_clean) == value]

    current, previous = frame, None
    first = last = None
    if date_column:
        first = max(pd.Timestamp(start), available[0]) if start else available[0]
        last = min(pd.Timestamp(end), available[1]) if end else available[1]
        current = frame[frame["__day__"].between(first, last)]
        length = last - first + pd.Timedelta(days=1)
        # Compare only with a complete, equally long period; a shorter one would exaggerate growth.
        if first - length >= available[0]:
            previous = frame[frame["__day__"].between(first - length, first - pd.Timedelta(days=1))]

    grain, keys = None, None
    if date_column and not current.empty:
        grain, keys = _buckets(current["__day__"], first, last)

    def over_time(column):
        if keys is None:
            return []
        grouped = current.groupby(keys)[column]
        series = grouped.sum(min_count=1) if how[column] == "sum" else grouped.mean()
        return [{"date": label.date().isoformat(), "value": None if pd.isna(number) else float(number),
                 "partial": _is_partial(grain, label, first, last)} for label, number in series.items()]

    kpi_columns = [measure] + [column for column in measures if column != measure]
    kpi_columns = [column for column in kpi_columns if column != ROWS][:MAX_KPI_MEASURES] + [ROWS]
    kpis = []
    for column in kpi_columns:
        now = _aggregate(current[column], how[column])
        before = _aggregate(previous[column], how[column]) if previous is not None else None
        kpis.append({"measure": column, "aggregation": how[column], "value": now, "previous": before,
                     "change_pct": _change(now, before), "trend": [point["value"] for point in over_time(column)]})

    breakdowns = [_breakdown(current, previous, name, measure, how[measure]) for name in dimensions[:4]]
    result = {
        "measure": measure, "aggregation": how[measure], "measures": [*measures, ROWS],
        "aggregations": how, "dimensions": options, "date_column": date_column, "rows": len(current),
        "available": {"start": available[0].date().isoformat(), "end": available[1].date().isoformat()} if available else None,
        "range": {"start": first.date().isoformat(), "end": last.date().isoformat()} if date_column else None,
        "compared_with": {"start": (first - (last - first) - pd.Timedelta(days=1)).date().isoformat(),
                          "end": (first - pd.Timedelta(days=1)).date().isoformat()} if previous is not None else None,
        "kpis": kpis, "trend": {"grain": grain, "points": over_time(measure)},
        "breakdowns": breakdowns, "weekdays": _weekdays(current, dimensions, measure, how[measure]) if date_column else None,
    }
    result["insights"] = _insights(result)
    return result


def _breakdown(current, previous, name, measure, how):
    def totals(frame):
        grouped = frame.assign(__key__=frame[name].map(_clean, na_action="ignore")).groupby("__key__")[measure]
        return (grouped.sum() if how == "sum" else grouped.mean()).dropna()

    now = totals(current).sort_values(ascending=False, kind="stable")
    before = totals(previous) if previous is not None else {}
    additive = how == "sum" and bool((now >= 0).all()) and bool(now.sum() > 0)
    whole = float(now.sum())
    items = [{"label": label, "value": float(number), "share": 100 * float(number) / whole if additive else None,
              "change_pct": _change(float(number), float(before[label])) if label in before else None}
             for label, number in now.head(MAX_BREAKDOWN_ITEMS).items()]
    rest = now.iloc[MAX_BREAKDOWN_ITEMS:]
    # Averages cannot be folded into one "other" value without weights, so only totals get one.
    other = float(rest.sum()) if len(rest) and how == "sum" else None
    return {"dimension": name, "items": items, "other": other, "hidden": len(rest), "additive": additive}


def _weekdays(current, dimensions, measure, how):
    """Average per day for each weekday and category, so months with five Mondays are not favoured."""

    if current.empty:
        return None
    name = dimensions[0] if dimensions else None
    labels = current[name].map(_clean, na_action="ignore") if name else pd.Series("", index=current.index)
    table = current.assign(__label__=labels, __weekday__=current["__day__"].dt.weekday).dropna(subset=["__label__"])
    if how == "sum":
        daily = table.groupby(["__label__", "__weekday__", "__day__"])[measure].sum().reset_index()
        days = current.groupby(current["__day__"].dt.weekday)["__day__"].nunique()
        cells = daily.groupby(["__label__", "__weekday__"])[measure].sum()
        cells = {key: float(total) / int(days[key[1]]) for key, total in cells.items()}
    else:
        means = table.groupby(["__label__", "__weekday__"])[measure].mean().dropna()
        cells = {key: float(number) for key, number in means.items()}
    order = table.groupby("__label__")[measure].sum().sort_values(ascending=False).head(MAX_BREAKDOWN_ITEMS).index
    return {"dimension": name, "rows": [{"label": label, "values": [cells.get((label, day)) for day in range(7)]}
                                        for label in order]}


def _insights(result):
    found = []
    main = result["kpis"][0]
    if main["measure"] == result["measure"] and main["change_pct"] is not None:
        found.append({"code": "change", "tone": "up" if main["change_pct"] >= 0 else "down",
                      "measure": result["measure"], "percent": main["change_pct"]})
    ranked = [item for item in result["breakdowns"] if item["additive"] and len(item["items"]) > 1]
    if ranked:
        strongest = max(ranked, key=lambda item: item["items"][0]["share"])
        top = strongest["items"][0]
        found.append({"code": "top_share", "tone": "info", "dimension": strongest["dimension"],
                      "label": top["label"], "percent": top["share"]})
    movers = [(item["dimension"], entry) for item in ranked for entry in item["items"]
              if entry["change_pct"] is not None and entry["share"] >= 5]
    if movers:
        dimension, entry = min(movers, key=lambda pair: pair[1]["change_pct"])
        if entry["change_pct"] < 0:
            found.append({"code": "decline", "tone": "down", "dimension": dimension, "label": entry["label"],
                          "percent": entry["change_pct"]})
        else:
            dimension, entry = max(movers, key=lambda pair: pair[1]["change_pct"])
            found.append({"code": "growth", "tone": "up", "dimension": dimension, "label": entry["label"],
                          "percent": entry["change_pct"]})
    complete = [point for point in result["trend"]["points"] if point["value"] is not None and not point["partial"]]
    if len(complete) > 2:
        peak = max(complete, key=lambda point: point["value"])
        found.append({"code": "peak", "tone": "info", "date": peak["date"], "value": peak["value"],
                      "grain": result["trend"]["grain"]})
    return found
