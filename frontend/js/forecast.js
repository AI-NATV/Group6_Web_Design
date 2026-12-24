const ForecastWorkspace = (() => {
  let running = false;
  let review = null;
  let lastReport = null;
  const t = (key, variables) => I18n.t(key, variables);
  const modelNames = {
    naive: "forecast.naive", moving_average: "forecast.average",
    holt_damped: "forecast.holt", holt_winters: "forecast.holtWinters", seasonal_naive: "forecast.seasonal",
    ridge_lagged: "assistant.ridge",
  };
  const HORIZONS = [7, 14, 30];
  const number = (value) => UI.formatNumber(value);
  const el = (id) => document.getElementById(id);
  const escape = (value) => UI.escapeHtml(value);

  function clearResults() {
    lastReport = null;
    ["forecastChart", "backtestChart", "comparisonChart"].forEach(Charts.unmount);
    el("forecastResults").hidden = true;
    el("forecastPlaceholder").hidden = false;
  }

  function configuration() {
    return {
      time_column: el("forecastTime").value,
      target_column: el("forecastTarget").value,
      horizon: Number(el("forecastHorizon").value),
      frequency: el("forecastFrequency").value,
      missing_policy: el("forecastMissing").value,
      duplicate_policy: el("forecastDuplicates").value,
      season_length: Number(el("forecastSeason").value),
      series_column: el("forecastSeriesColumn").value || null,
      series_value: el("forecastSeriesColumn").value ? JSON.parse(el("forecastSeriesValue").value || "null") : null,
    };
  }

  /* The rows of the chosen series, and the dates that remain usable in them. */
  function chosenRows() {
    const { series_column: column, series_value: value } = configuration();
    const rows = AppState.activeDataset().data;
    return column ? rows.filter((row) => (row[column] ?? null) === value) : rows;
  }

  /* Suggested settings, visible under "Advanced": rows on the same day are added up
   * (or averaged for prices), and a complete daily or monthly calendar gets its season. */
  function suggestSettings() {
    const { time_column: time, target_column: target } = configuration();
    if (!time || !target) return;
    const dates = chosenRows().map((row) => row[time]).filter(Charts.isDate).sort();
    const distinct = [...new Set(dates)];
    const how = Semantic.defaultAggregation(target, AppState.activeDataset().profiles[target]) === "sum" ? "sum" : "mean";
    el("forecastDuplicates").value = distinct.length < dates.length ? how : "error";
    const days = (index) => Date.parse(distinct[index]) / 86400000;
    const month = (index) => Number(distinct[index].slice(0, 4)) * 12 + Number(distinct[index].slice(5, 7));
    const every = (test) => distinct.length > 1 && distinct.slice(1).every((_, index) => test(index + 1));
    let season = 0;
    if (every((index) => days(index) - days(index - 1) === 1)) season = 7;
    else if (every((index) => month(index) - month(index - 1) === 1) && distinct.length >= 60) season = 12;
    el("forecastSeason").value = season;
  }

  function eligibility() {
    const config = configuration();
    const usable = config.time_column ? new Set(chosenRows().map((row) => row[config.time_column]).filter(Charts.isDate)).size : 0;
    const required = Math.max(40, Math.max(20, 2 * config.season_length) + 3 * config.horizon);
    let error = "";
    if (!config.time_column || !config.target_column) error = t("forecast.chooseFields");
    else if (config.time_column === config.target_column) error = t("forecast.differentColumns");
    else if (!Number.isInteger(config.horizon) || config.horizon < 1 || config.horizon > 90) error = t("forecast.horizonError");
    else if (!Number.isInteger(config.season_length) || config.season_length < 0 || config.season_length > 365 || config.season_length === 1) error = t("forecast.seasonError");
    else if (AppState.activeDataset().data.length > 50000) error = t("forecast.maxRows");
    else if (usable < required) error = t("forecast.needHistory", { required, rows: usable });
    UI.setMessage("forecastEligibility", error, "warning");
    document.querySelectorAll("[data-horizon]").forEach((button) => button.setAttribute("aria-pressed", String(Number(button.dataset.horizon) === config.horizon)));
    const selected = selectedFeatures();
    const unconfirmed = selected.length > 0 && !el("confirmFeatures").checked;
    el("runForecast").disabled = Boolean(error) || running || unconfirmed || selected.length > 8;
    el("reviewFeatures").disabled = Boolean(error) || running;
    el("confirmFeatures").disabled = selected.length === 0;
    el("featureSelectionCount").textContent = t("assistant.selectedCount", { count: selected.length });
    return !error;
  }

  function selectedFeatures() {
    return Array.from(document.querySelectorAll("#featureCandidates input:checked"), (input) => input.value);
  }

  function resetReview() {
    review = null;
    el("featureReview").hidden = true;
    el("featureCandidates").replaceChildren();
    el("confirmFeatures").checked = false;
    UI.setMessage("featureReviewMessage", "");
  }

  function populateSeriesValues() {
    const column = el("forecastSeriesColumn").value;
    el("forecastSeriesValueLabel").hidden = !column;
    const values = column ? [...new Set(AppState.activeDataset().data.map((row) => JSON.stringify(row[column] ?? null)))] : [];
    el("forecastSeriesValue").innerHTML = values.map((value) => `<option value="${escape(value)}">${escape(JSON.parse(value) ?? t("assistant.missingValue"))}</option>`).join("");
  }

  async function reviewFeatures() {
    if (running || !eligibility()) return;
    resetReview();
    clearResults();
    UI.setMessage("forecastMessage", "");
    running = true;
    el("forecastControls").disabled = true;
    UI.setMessage("featureReviewMessage", t("assistant.reviewing"), "info");
    try {
      review = await Api.reviewFeatures(AppState.activeDataset().id, configuration());
      el("featureReview").hidden = false;
      el("featureReviewScope").textContent = t("assistant.scope", { start: review.training_start, end: review.training_end, count: review.training_dates });
      el("featureCandidates").innerHTML = review.candidates.map((item, index) => `<div class="feature-candidate"><label class="check-label" for="feature-${index}">
        <input id="feature-${index}" type="checkbox" value="${escape(item.column)}" ${item.eligible ? "" : "disabled"} ${item.suggested ? "checked" : ""}>
        <span><strong>${escape(item.column)}</strong>${item.suggested ? ` — ${escape(t("assistant.suggested"))}` : ""}
          <span class="muted small">${escape(t(`assistant.reason.${item.reason}`))}</span>
          <span class="muted small">${escape(t("assistant.stats", { missing: number(item.missing_fraction * 100), correlation: item.lag1_correlation === null ? t("assistant.notAvailable") : number(item.lag1_correlation) }))}</span>
        </span></label></div>`).join("");
      UI.setMessage("featureReviewMessage", t(review.candidates.some((item) => item.eligible) ? "assistant.ready" : "assistant.none"), "info");
    } catch (error) {
      UI.setMessage("featureReviewMessage", error.message || t("forecast.error"), "error");
    } finally {
      running = false;
      el("forecastControls").disabled = false;
      eligibility();
    }
  }

  const modelName = (model) => t(modelNames[model] || "forecast.naive");
  const pointLabel = (point) => (point.date ? UI.formatDate(point.date, "short") : t("forecast.observation", { step: point.step }));

  /* The server words its warnings in English; the known ones are translated here. */
  function warningText(warning) {
    const known = [
      [/^Skipped (\d+) invalid rows/, "warn.skipped"], [/^Combined (\d+) extra rows using (\w+)/, "warn.combined"],
      [/^Horizon counts observations/, "warn.observations"], [/^The target is constant/, "warn.constant"], [/did not beat Naive/, "warn.notBetter"],
    ];
    for (const [pattern, key] of known) {
      const match = warning.match(pattern);
      if (match) return t(key, { count: number(Number(match[1] || 0)), rule: match[2] ? t(`aggregation.${match[2] === "mean" ? "average" : match[2]}`).toLowerCase() : "" });
    }
    return warning;
  }

  /* Three answers first: how much, how far off, and is it better than guessing. */
  function renderVerdict(result) {
    const target = result.target_column;
    const additive = Semantic.defaultAggregation(target, AppState.activeDataset().profiles[target]) === "sum";
    const predictions = result.forecast.map((point) => point.predicted);
    const total = predictions.reduce((sum, value) => sum + value, 0);
    const recent = (result.history || []).slice(-result.horizon).map((point) => point.actual);
    const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
    const change = recent.length === result.horizon && mean(recent) ? (100 * (mean(predictions) - mean(recent))) / Math.abs(mean(recent)) : null;
    const actual = Math.abs(mean(result.backtest.map((point) => point.actual)));
    const error = result.test_metrics.mae;
    const naive = result.naive_test_metrics.mae;
    const better = naive ? (100 * (naive - error)) / naive : 0;
    const block = (label, value, note, tone = "") => `<div><span>${escape(label)}</span><strong>${escape(value)}</strong><small class="${tone}">${escape(note)}</small></div>`;
    el("forecastSummary").innerHTML = [
      block(t(additive ? "forecast.totalNext" : "forecast.averageNext", { count: result.horizon, target }), UI.formatCompact(additive ? total : mean(predictions)),
        change === null ? modelName(result.selected_model) : t("forecast.versusRecent", { percent: UI.formatPercent(change), count: result.horizon })),
      block(t("forecast.typicalError"), `± ${UI.formatCompact(error)}`, actual ? t("forecast.errorShare", { percent: number(Math.round((1000 * error) / actual) / 10) }) : ""),
      block(t("forecast.versusNaive"), result.selected_model === "naive" ? t("forecast.sameAsNaive") : t(better >= 0 ? "forecast.better" : "forecast.worse", { percent: `${UI.formatNumber(Math.abs(better), 0)}%` }),
        t("forecast.naiveExplained"), result.selected_model === "naive" ? "" : better >= 0 ? "up" : "down"),
    ].join("");
  }

  function forecastConfig(result) {
    const history = (result.history || []).slice(-Math.max(60, result.horizon * 3));
    const labels = [...history.map((point) => point.date), ...result.forecast.map((point) => point.date || "")];
    const gap = history.map(() => null);
    const last = history[history.length - 1].actual;
    const join = (values) => [...gap.slice(1), last, ...values]; // the forecast line starts at the last real point
    const hasRange = result.forecast.every((point) => typeof point.lower === "number");
    const range = (key, fill) => ({ label: key, data: join(result.forecast.map((point) => point[key])), hiddenInTooltip: true, borderWidth: 0, pointRadius: 0, pointHoverRadius: 0, fill, backgroundColor: Charts.alpha(Charts.series(1), 0.16) });
    const setup = Charts.options({ legend: true, zero: false, yTitle: result.target_column });
    setup.plugins.legend.labels.filter = (item) => !["lower", "upper"].includes(item.text);
    setup.plugins.tooltip.filter = (item) => item.raw !== null && !item.dataset.hiddenInTooltip && !(item.datasetIndex === 1 && item.dataIndex === history.length - 1);
    setup.plugins.tooltip.callbacks.title = (items) => (items[0] ? (labels[items[0].dataIndex] ? UI.formatDate(labels[items[0].dataIndex], "long") : t("forecast.observation", { step: items[0].dataIndex - history.length + 1 })) : "");
    setup.plugins.tooltip.callbacks.afterLabel = (item) => {
      const point = result.forecast[item.dataIndex - history.length];
      return hasRange && item.datasetIndex === 1 && point ? `   ${t("forecast.range")}: ${number(point.lower)} – ${number(point.upper)}` : "";
    };
    return {
      type: "line",
      data: {
        labels: [...history.map((point) => UI.formatDate(point.date, "short")), ...result.forecast.map(pointLabel)],
        datasets: [
          { label: t("forecast.actual"), data: [...history.map((point) => point.actual), ...result.forecast.map(() => null)], ...Charts.lineStyle(0, false, labels.length) },
          { label: t("forecast.futurePoint"), data: join(result.forecast.map((point) => point.predicted)), ...Charts.lineStyle(1, false, labels.length), borderDash: [6, 3] },
          ...(hasRange ? [range("lower", false), range("upper", "-1")] : []),
        ],
      },
      options: setup,
    };
  }

  function backtestConfig(result) {
    const line = (label, key, index, extra = {}) => ({ label, data: result.backtest.map((point) => point[key]), ...Charts.lineStyle(index, false, result.backtest.length), ...extra });
    const gray = Charts.css("--muted");
    return {
      type: "line",
      data: { labels: result.backtest.map((point) => UI.formatDate(point.date, "short")), datasets: [
        line(t("forecast.actual"), "actual", 0), line(modelName(result.selected_model), "predicted", 1),
        ...(result.selected_model === "naive" ? [] : [line(t("forecast.naive"), "naive", 0, { borderColor: gray, backgroundColor: gray, pointBackgroundColor: gray, borderDash: [4, 4], pointRadius: 0, borderWidth: 1.5 })]),
      ] },
      options: Charts.options({ legend: true, zero: false, yTitle: result.target_column, dates: result.backtest.map((point) => point.date) }),
    };
  }

  function comparisonConfig(models, selected) {
    const setup = Charts.options({ horizontal: true, xTitle: t("forecast.validationMae") });
    return { type: "bar", data: { labels: models.map((item) => modelName(item.model)), datasets: [{ label: t("forecast.validationMae"), data: models.map((item) => item.validation.mae), ...Charts.barStyle(0, false, true),
      backgroundColor: models.map((item) => (item.model === selected ? Charts.series(1) : Charts.alpha(Charts.series(0), 0.45))) }] }, options: setup };
  }

  function render(result) {
    el("forecastPlaceholder").hidden = true;
    el("forecastResults").hidden = false;
    el("forecastTitle").textContent = t("forecast.resultTitle", { target: result.target_column, count: result.horizon });
    el("forecastModel").textContent = t("forecast.chosenModel", { name: modelName(result.selected_model) });
    renderVerdict(result);
    el("forecastRange").textContent = result.interval ? t("forecast.rangeNote", { covered: result.interval.test_covered, count: result.interval.test_count }) : "";
    el("forecastWarnings").innerHTML = result.warnings.filter((warning) => !warning.startsWith("Point forecasts only"))
      .map((warning) => `<p class="${/^Combined/.test(warning) ? "note" : "message warning"}">${escape(warningText(warning))}</p>`).join("");
    const split = result.splits;
    const stage = (title, dates, purpose) => `<li><strong>${escape(title)}</strong>${escape(dates)}<br><span class="muted">${escape(purpose)}</span></li>`;
    const period = (start, end) => `${UI.formatDate(start)} – ${UI.formatDate(end)}`;
    el("forecastSplits").innerHTML = [
      stage(t("forecast.initialTraining"), period(split.initial_train_start, split.initial_train_end), t("forecast.observationsCount", { count: split.initial_train_count })),
      stage(t("forecast.validation"), period(split.validation_start, split.validation_end), t("forecast.validationPurpose")),
      stage(t("forecast.heldTest"), period(split.test_start, split.test_end), t("forecast.testPurpose")),
      stage(t("forecast.finalRefit"), t("forecast.observationsCount", { count: split.refit_count }), t("forecast.refitPurpose")),
    ].join("");
    const models = [...result.comparison].sort((left, right) => left.validation.mae - right.validation.mae);
    el("forecastComparison").innerHTML = Charts.tableHtml({ headers: [t("forecast.model"), t("forecast.validationMae"), t("forecast.validationRmse")],
      rows: models.map((item) => [`${modelName(item.model)}${item.model === result.selected_model ? ` (${t("forecast.selected")})` : ""}`, item.validation.mae, item.validation.rmse]) }, t("forecast.comparisonCaption"));
    el("backtestTable").innerHTML = Charts.tableHtml({ headers: [t("forecast.date"), t("forecast.actual"), modelName(result.selected_model), t("forecast.naive")],
      rows: result.backtest.map((point) => [point.date, point.actual, point.predicted, point.naive]) }, t("forecast.heldOut"));
    el("forecastTable").innerHTML = Charts.tableHtml(forecastTable(result), t("forecast.futureCaption"));
    const features = result.feature_plan?.selected_features || [];
    el("forecastFeaturePlan").textContent = features.length ? t(result.selected_model === "ridge_lagged" ? "assistant.ridgeWon" : "assistant.baselineWon", { features: features.join(", ") }) : "";
    el("forecastMethod").textContent = t("forecast.parameters", { parameters: JSON.stringify(result.model_parameters) });
    if (!Charts.available()) {
      UI.setMessage("forecastMessage", t("chart.unavailable"), "warning");
      return;
    }
    Charts.mount("forecastChart", () => forecastConfig(result));
    drawEvaluation = () => {
      Charts.mount("backtestChart", () => backtestConfig(result));
      Charts.mount("comparisonChart", () => comparisonConfig(models, result.selected_model));
    };
    if (el("forecastEvaluationSection").open) drawEvaluation();
    UI.setMessage("forecastMessage", "");
  }

  let drawEvaluation = () => {}; // charts inside a closed <details> have no size, so they wait until it opens

  function forecastTable(result) {
    const range = result.forecast.every((point) => typeof point.lower === "number");
    return { headers: [t("forecast.date"), t("forecast.predicted", { field: result.target_column }), ...(range ? [t("forecast.low"), t("forecast.high")] : [])],
      rows: result.forecast.map((point) => [point.date || t("forecast.observation", { step: point.step }), point.predicted, ...(range ? [point.lower, point.upper] : [])]) };
  }

  function downloadReport() {
    if (lastReport) UI.download(new Blob([JSON.stringify(lastReport, null, 2)], { type: "application/json" }), "forecast-report.json");
  }

  async function run(event) {
    event.preventDefault();
    if (running || !eligibility() || el("runForecast").disabled) return;
    const config = configuration();
    const dataset = AppState.activeDataset();
    clearResults();
    running = true;
    el("forecastControls").disabled = true;
    el("runForecast").textContent = t("forecast.evaluating");
    UI.setMessage("forecastMessage", t("forecast.progress"), "info");
    try {
      const payload = { ...config, selected_features: selectedFeatures(), confirmed: el("confirmFeatures").checked,
        review_token: review?.review_token || null };
      const result = await Api.forecastDataset(dataset.id, payload);
      lastReport = { dataset_id: dataset.id, filename: dataset.filename, configuration: payload, result,
        generated_at: new Date().toISOString() };
      render(result);
      loadHistory();
    } catch (error) {
      UI.setMessage("forecastMessage", error.message || t("forecast.error"), "error");
    } finally {
      running = false;
      el("forecastControls").disabled = false;
      el("runForecast").innerHTML = `${UI.icon("forecast")}${escape(t("forecast.run"))}`;
      eligibility();
    }
  }

  // ---------- saved forecast runs ----------
  async function loadHistory() {
    try {
      const runs = await Api.listForecastRuns(AppState.activeDataset().id);
      el("forecastHistory").hidden = runs.length === 0;
      el("forecastHistoryList").innerHTML = runs.map((run) => `
        <li class="history-item"><span><strong>${escape(run.target_column)}</strong> · ${escape(t("forecast.periodsCount", { count: run.horizon }))} · ${escape(modelName(run.selected_model))}<br><span class="muted small">${escape(UI.formatWhen(run.created_at))}</span></span>
          <span class="actions"><button type="button" class="button-secondary" data-open-run="${escape(run.id)}">${escape(t("forecast.historyOpen"))}</button><button type="button" class="icon-button" data-delete-run="${escape(run.id)}" title="${escape(t("forecast.historyDelete"))}" aria-label="${escape(`${t("forecast.historyDelete")}: ${run.target_column}, ${UI.formatWhen(run.created_at)}`)}">${UI.icon("trash")}</button></span></li>`).join("");
    } catch (error) {
      UI.toast(error.message, "error");
    }
  }

  async function openRun(id) {
    try {
      const run = await Api.getForecastRun(id);
      // The long history is not stored with a run; its test window still shows the last real values.
      const result = { ...run.result, history: run.result.backtest.map((point) => ({ date: point.date, actual: point.actual })) };
      const dataset = AppState.activeDataset();
      render(result);
      lastReport = { dataset_id: dataset.id, filename: dataset.filename, run_id: run.id, result: run.result, generated_at: run.created_at };
      el("forecastModel").textContent += ` · ${t("forecast.savedAt", { when: UI.formatWhen(run.created_at) })}`;
      el("forecastResults").scrollIntoView({ block: "start" });
    } catch (error) {
      UI.toast(error.message, "error");
    }
  }

  async function deleteRun(id) {
    if (!(await UI.confirm({ title: t("forecast.historyDeleteConfirm"), text: t("forecast.historyDeleteText"), action: t("forecast.historyDelete") }))) return;
    try {
      await Api.deleteForecastRun(id);
      await loadHistory();
    } catch (error) {
      UI.toast(error.message, "error");
    }
  }

  async function initialise() {
    if (!(await UI.openWorkspace("forecast", "main"))) return;
    const { dataset, semanticModel } = AppState.read();
    el("forecastApp").hidden = false;
    const additive = (column) => Semantic.defaultAggregation(column, dataset.profiles[column]) === "sum";
    const numeric = dataset.columns.filter((column) => semanticModel[column]?.type === "number" && semanticModel[column]?.role !== "id");
    const dates = dataset.columns.filter((column) => semanticModel[column]?.type === "date" || semanticModel[column]?.role === "date");
    const groups = dataset.columns.filter((column) => !dates.includes(column) && !numeric.includes(column));
    const options = (columns) => columns.map((column) => `<option value="${escape(column)}">${escape(column)}</option>`).join("");
    el("forecastTime").innerHTML = `<option value="">${escape(t("forecast.chooseTime"))}</option>${options(dataset.columns)}`;
    el("forecastTarget").innerHTML = `<option value="">${escape(t("forecast.chooseTarget"))}</option>${options(numeric)}`;
    el("forecastTime").value = dates[0] || "";
    el("forecastTarget").value = numeric.find(additive) || numeric[0] || "";
    el("forecastSeriesColumn").innerHTML = `<option value="">${escape(t("assistant.allRows"))}</option>${options(groups)}`;
    el("horizonPresets").innerHTML = HORIZONS.map((value) => `<button type="button" data-horizon="${value}">${value}</button>`).join("");
    suggestSettings();
    bindEvents();
    eligibility();
    loadHistory();
  }

  function bindEvents() {
    el("forecastForm").addEventListener("submit", run);
    el("reviewFeatures").addEventListener("click", reviewFeatures);
    el("downloadForecast").addEventListener("click", downloadReport);
    el("downloadForecastCsv").addEventListener("click", () => lastReport && Charts.downloadCsv(forecastTable(lastReport.result), `forecast-${lastReport.result.target_column}`));
    el("downloadForecastPng").addEventListener("click", () => Charts.downloadPng("forecastChart", el("forecastTitle").textContent));
    el("forecastEvaluationSection").addEventListener("toggle", (event) => event.target.open && drawEvaluation());
    el("horizonPresets").addEventListener("click", (event) => {
      const value = event.target.closest("[data-horizon]")?.dataset.horizon;
      if (!value) return;
      el("forecastHorizon").value = value;
      el("forecastHorizon").dispatchEvent(new Event("input", { bubbles: true }));
    });
    el("forecastHistoryList").addEventListener("click", (event) => {
      const open = event.target.closest("[data-open-run]");
      const remove = event.target.closest("[data-delete-run]");
      if (open) openRun(open.dataset.openRun);
      if (remove) deleteRun(remove.dataset.deleteRun);
    });
    el("forecastForm").addEventListener("input", (event) => {
      clearResults();
      UI.setMessage("forecastMessage", "");
      const id = event.target.id;
      if (event.target.closest("#featureCandidates")) el("confirmFeatures").checked = false;
      else if (id !== "confirmFeatures") {
        if (id === "forecastSeriesColumn") populateSeriesValues();
        if (["forecastTime", "forecastTarget", "forecastSeriesColumn", "forecastSeriesValue"].includes(id)) suggestSettings();
        resetReview();
      }
      eligibility();
    });
  }

  return { initialise };
})();

window.addEventListener("DOMContentLoaded", ForecastWorkspace.initialise);
