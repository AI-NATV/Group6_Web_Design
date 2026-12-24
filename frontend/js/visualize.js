/* Chart builder: every choice redraws the preview at once. Fields can be picked
 * from the lists, by clicking a field chip, or by dragging a chip onto a list. */
const VisualizeWorkspace = (() => {
  const TYPES = ["bar", "hbar", "line", "area", "donut", "pie", "scatter"];
  const SPLIT_TYPES = ["bar", "line", "area"];
  const AGGREGATIONS = ["sum", "average", "count", "min", "max"];
  const PREVIEW = "activeChart";
  const t = (key, variables) => I18n.t(key, variables);
  const el = (id) => document.getElementById(id);
  const escape = UI.escapeHtml;
  let columns = { dates: [], numbers: [], categories: [] };
  let draft = null; // { chartType, dimension, measure, x, y, series, grain, aggregation, dateColumn, start, end }
  let ready = null; // the last valid visual, exactly as it would be saved
  let dates = null; // { min, max } of the chosen date column
  let saved = {};

  const state = () => AppState.read();

  // ---------- fields ----------
  function readColumns() {
    const { dataset, semanticModel } = state();
    const of = (test) => dataset.columns.filter((column) => test(semanticModel[column] || {}));
    columns = {
      dates: of((field) => field.type === "date").filter((column) => dataset.data.some((row) => Charts.isDate(row[column]))),
      numbers: of((field) => field.type === "number" && field.role !== "id"),
      categories: of((field) => field.type !== "number" && field.type !== "date" && Semantic.isDimensionField(field)),
    };
    // Totals first, so that the default measure is never a price or a percentage.
    columns.numbers.sort((left, right) => (Semantic.defaultAggregation(left, dataset.profiles[left]) === "average") - (Semantic.defaultAggregation(right, dataset.profiles[right]) === "average"));
  }

  const dimensions = () => [...columns.dates, ...columns.categories];
  const aggregationOf = (measure) => Semantic.defaultAggregation(measure, state().dataset.profiles[measure]);

  function dateRange(column) {
    const values = state().dataset.data.map((row) => row[column]).filter(Charts.isDate).sort();
    return values.length ? { min: values[0], max: values[values.length - 1] } : null;
  }

  function defaultGrain(column) {
    const range = dateRange(column);
    const days = range ? (Date.parse(range.max) - Date.parse(range.min)) / 86400000 : 0;
    return days > 400 ? "month" : days > 92 ? "week" : "day";
  }

  function freshDraft(values = {}) {
    const measure = values.measure || columns.numbers[0] || "";
    const dimension = values.dimension || dimensions()[0] || "";
    return {
      chartType: "bar", dimension, measure, x: columns.numbers[0] || "", y: columns.numbers[1] || columns.numbers[0] || "", series: "",
      grain: columns.dates.includes(dimension) ? defaultGrain(dimension) : "", aggregation: measure ? aggregationOf(measure) : "sum",
      dateColumn: columns.dates[0] || "", start: "", end: "", ...values,
    };
  }

  /* Ready-made starting points that fit the columns of this dataset. */
  function suggestions() {
    const [measure, second] = columns.numbers;
    const [date] = columns.dates;
    const [category, other] = columns.categories;
    const additive = measure && aggregationOf(measure) === "sum";
    return [
      measure && date && { chartType: "area", dimension: date, measure },
      measure && category && { chartType: "hbar", dimension: category, measure },
      measure && category && additive && { chartType: "donut", dimension: other || category, measure },
      measure && date && category && { chartType: "line", dimension: date, measure, series: category },
      measure && category && other && additive && { chartType: "bar", dimension: category, measure, series: other },
      measure && second && { chartType: "scatter", x: second, y: measure },
    ].filter(Boolean);
  }

  // ---------- the visual described by the form ----------
  function toVisual() {
    const { chartType, dimension, measure, x, y, series, grain, aggregation, dateColumn, start, end } = draft;
    const scatter = chartType === "scatter";
    if (scatter ? !x || !y : !dimension || !measure) return null;
    const fields = scatter ? { x, y } : { dimension, measure };
    if (!scatter && series && series !== dimension && SPLIT_TYPES.includes(chartType)) fields.series = series;
    if (!scatter && grain && columns.dates.includes(dimension)) fields.grain = grain;
    const limited = dateColumn && dates && (start || end);
    return { chartType, fields, aggregation: scatter ? "sum" : aggregation,
      dateFilter: limited ? { column: dateColumn, start: start || dates.min, end: end || dates.max } : null };
  }

  function drawPreview() {
    ready = null;
    const visual = toVisual();
    const fail = (message) => {
      Charts.unmount(PREVIEW);
      el("previewTitle").textContent = t("visual.preview");
      el("previewDetail").textContent = "";
      el("previewTable").innerHTML = "";
      UI.setMessage("builderMessage", message, "warning");
    };
    if (!visual) fail(t("visual.addFields"));
    else if (!Charts.available()) fail(t("chart.unavailable"));
    else {
      try {
        const drawing = Charts.visual(visual, state().dataset);
        const { title, detail } = Charts.describe(visual);
        Charts.mount(PREVIEW, drawing.build);
        el(PREVIEW).setAttribute("aria-label", title);
        el("previewTitle").textContent = title;
        el("previewDetail").textContent = detail;
        el("previewTable").innerHTML = Charts.tableHtml(drawing.table, title);
        UI.setMessage("builderMessage", "");
        ready = { visual, title, table: drawing.table };
      } catch (error) {
        fail(error.message || t("visual.chartError"));
      }
    }
    ["addToDashboard", "previewPng", "previewCsv"].forEach((id) => { el(id).disabled = !ready; });
  }

  // ---------- the form ----------
  function select(slot, label, items, { empty = "", names = (item) => item } = {}) {
    return `<label class="field" data-slot="${slot}"><span>${escape(label)}</span><select data-well-select="${slot}">${empty ? `<option value="">${escape(empty)}</option>` : ""}${items.map((item) => `<option value="${escape(item)}" ${draft[slot] === item ? "selected" : ""}>${escape(names(item))}</option>`).join("")}</select></label>`;
  }

  function renderForm() {
    el("chartTypes").innerHTML = TYPES.map((type) => `<button type="button" class="chart-type ${draft.chartType === type ? "active" : ""}" data-chart-type="${type}" aria-pressed="${draft.chartType === type}" title="${escape(t(`visual.use.${type}`))}">${UI.icon(type)}${escape(t(`visual.${type}`))}</button>`).join("");
    const isTime = columns.dates.includes(draft.dimension);
    const parts = draft.chartType === "scatter"
      ? [select("x", t("visual.xValue"), columns.numbers), select("y", t("visual.yValue"), columns.numbers)]
      : [
        select("dimension", t("visual.dimension"), dimensions()),
        ...(isTime ? [select("grain", t("visual.grain"), ["day", "week", "month"], { names: (item) => t(`grain.${item}`) })] : []),
        `<div class="field-pair">${select("measure", t("visual.measure"), columns.numbers)}${select("aggregation", t("visual.aggregation"), AGGREGATIONS, { names: (item) => t(`aggregation.${item}`) })}</div>`,
        ...(SPLIT_TYPES.includes(draft.chartType) && columns.categories.some((column) => column !== draft.dimension)
          ? [select("series", t("visual.series"), columns.categories.filter((column) => column !== draft.dimension), { empty: t("visual.noSeries") })] : []),
      ];
    el("fieldWells").innerHTML = parts.join("");
    el("dateFilter").hidden = !dates;
    if (dates) {
      Object.assign(el("startDate"), { min: dates.min, max: dates.max, value: draft.start || dates.min });
      Object.assign(el("endDate"), { min: dates.min, max: dates.max, value: draft.end || dates.max });
    }
  }

  function update(next) {
    draft = { ...draft, ...next };
    renderForm();
    drawPreview();
  }

  function setField(slot, column) {
    const next = { [slot]: column };
    if (slot === "measure") next.aggregation = aggregationOf(column);
    if (slot === "dimension") {
      next.grain = columns.dates.includes(column) ? defaultGrain(column) : "";
      if (draft.series === column) next.series = "";
    }
    update(next);
  }

  function accepts(slot, column) {
    if (["measure", "x", "y"].includes(slot)) return columns.numbers.includes(column);
    if (slot === "dimension") return dimensions().includes(column);
    return slot === "series" && columns.categories.includes(column) && column !== draft.dimension;
  }

  function dropField(slot, column) {
    if (accepts(slot, column)) setField(slot, column);
    else UI.toast(t("visual.invalidField", { field: column }), "error");
  }

  /* A clicked chip goes where its type belongs; numbers fill Y first in a scatter chart. */
  function placeField(column) {
    if (draft.chartType === "scatter") dropField("y", column);
    else setField(columns.numbers.includes(column) ? "measure" : "dimension", column);
  }

  function renderChoices() {
    const chip = (column, type) => `<button type="button" draggable="true" data-field="${escape(column)}">${UI.icon(type)}${escape(column)}</button>`;
    el("dataFields").innerHTML = [...columns.dates.map((column) => chip(column, "date")), ...columns.categories.map((column) => chip(column, "text")), ...columns.numbers.map((column) => chip(column, "number"))].join("");
    const ideas = suggestions();
    el("suggestions").hidden = ideas.length === 0;
    el("suggestionList").innerHTML = ideas.map((idea, index) => {
      const words = { measure: idea.measure || idea.y, dimension: idea.dimension || idea.x, series: idea.series };
      return `<button type="button" class="button-secondary" data-idea="${index}">${UI.icon(idea.chartType)}${escape(t(`idea.${idea.chartType}`, words))}</button>`;
    }).join("");
  }

  // ---------- saved charts ----------
  function renderDashboard() {
    Object.keys(saved).forEach((id) => Charts.unmount(`saved-chart-${id}`));
    saved = {};
    const { dashboard, dataset } = state();
    const button = (action, id, icon, label, disabled = false) => `<button type="button" class="icon-button" data-action="${action}" data-visual-id="${id}" ${disabled ? "disabled" : ""} title="${escape(t(label))}" aria-label="${escape(t(label))}">${UI.icon(icon)}</button>`;
    el("savedVisuals").innerHTML = dashboard.map((visual, index) => {
      const { title, detail } = Charts.describe(visual);
      return `<article class="card"><div class="card-head"><div><h3>${escape(title)}</h3><p>${escape(detail)}</p></div><div class="card-tools">
        ${button("left", visual.id, "left", "visual.moveUp", index === 0)}${button("right", visual.id, "right", "visual.moveDown", index === dashboard.length - 1)}${button("png", visual.id, "download", "chart.png")}${button("remove", visual.id, "trash", "visual.removeVisual")}</div></div>
        <div class="chart-wrap small"><canvas id="saved-chart-${visual.id}" role="img" aria-label="${escape(title)}"></canvas></div></article>`;
    }).join("") || `<p class="dashboard-empty">${escape(t("visual.dashboardEmpty"))}</p>`;
    dashboard.forEach((visual) => {
      saved[visual.id] = Charts.describe(visual).title;
      try {
        Charts.mount(`saved-chart-${visual.id}`, Charts.visual(visual, dataset).build);
      } catch (error) {
        // The data may have changed since; say why this card is empty and keep it removable.
        el(`saved-chart-${visual.id}`).parentElement.innerHTML = `<p class="message warning">${escape(error.message)}</p>`;
      }
    });
  }

  async function saveVisual() {
    if (!ready) return;
    el("addToDashboard").disabled = true;
    try {
      await AppState.addVisual(ready.visual);
      renderDashboard();
      UI.toast(t("visual.visualAdded"));
    } catch (error) {
      UI.toast(t("visual.saveError", { error: error.message }), "error");
    } finally {
      el("addToDashboard").disabled = !ready;
    }
  }

  async function onSavedAction(event) {
    const button = event.target.closest("[data-action]");
    if (!button) return;
    const { action, visualId } = button.dataset;
    if (action === "png") {
      Charts.downloadPng(`saved-chart-${visualId}`, saved[visualId]);
      return;
    }
    if (action === "remove" && !(await UI.confirm({ title: t("visual.removeVisual"), text: saved[visualId], action: t("forecast.historyDelete") }))) return;
    try {
      if (action === "remove") await AppState.removeVisual(visualId);
      else await AppState.moveVisual(visualId, action === "left" ? -1 : 1);
    } catch (error) {
      UI.toast(t("visual.saveError", { error: error.message }), "error");
    }
    renderDashboard();
  }

  // ---------- events ----------
  function bindEvents() {
    window.addEventListener("dashboardchange", renderDashboard); // saved from the assistant
    el("chartTypes").addEventListener("click", (event) => {
      const type = event.target.closest("[data-chart-type]")?.dataset.chartType;
      if (type) update({ chartType: type });
    });
    el("suggestionList").addEventListener("click", (event) => {
      const index = event.target.closest("[data-idea]")?.dataset.idea;
      if (index !== undefined) update(freshDraft(suggestions()[index]));
    });
    const wells = el("fieldWells");
    wells.addEventListener("change", (event) => {
      const slot = event.target.dataset.wellSelect;
      if (["dimension", "measure", "x", "y", "series"].includes(slot)) setField(slot, event.target.value);
      else update({ [slot]: event.target.value });
      wells.querySelector(`[data-well-select="${slot}"]`)?.focus();
    });
    el("dataFields").addEventListener("click", (event) => {
      const field = event.target.closest("[data-field]")?.dataset.field;
      if (field) placeField(field);
    });
    el("dataFields").addEventListener("dragstart", (event) => {
      const field = event.target.closest("[data-field]");
      if (field) event.dataTransfer.setData("text/plain", field.dataset.field);
    });
    wells.addEventListener("dragover", (event) => {
      const slot = event.target.closest("[data-slot]");
      if (!slot) return;
      event.preventDefault();
      slot.classList.add("drag-over");
    });
    wells.addEventListener("dragleave", (event) => event.target.closest("[data-slot]")?.classList.remove("drag-over"));
    wells.addEventListener("drop", (event) => {
      const slot = event.target.closest("[data-slot]");
      if (!slot) return;
      event.preventDefault();
      slot.classList.remove("drag-over");
      dropField(slot.dataset.slot, event.dataTransfer.getData("text/plain"));
    });
    [["startDate", "start", "min"], ["endDate", "end", "max"]].forEach(([id, key, limit]) => el(id).addEventListener("change", (event) => {
      const value = event.target.value;
      const next = { [key]: value && value !== dates[limit] ? value : "" };
      const start = next.start ?? draft.start;
      const end = next.end ?? draft.end;
      if (start && end && start > end) next.start = next.end = value;
      update(next);
    }));
    el("addToDashboard").addEventListener("click", saveVisual);
    el("previewPng").addEventListener("click", () => Charts.downloadPng(PREVIEW, ready.title));
    el("previewCsv").addEventListener("click", () => Charts.downloadCsv(ready.table, ready.title));
    el("savedVisuals").addEventListener("click", onSavedAction);
  }

  async function initialise() {
    if (!(await UI.openWorkspace("visualize", "main"))) return;
    el("visualizeApp").hidden = false;
    readColumns();
    draft = freshDraft(suggestions()[0]);
    dates = draft.dateColumn ? dateRange(draft.dateColumn) : null;
    bindEvents();
    renderChoices();
    renderForm();
    drawPreview();
    renderDashboard();
  }

  return { initialise };
})();

window.addEventListener("DOMContentLoaded", VisualizeWorkspace.initialise);
