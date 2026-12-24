/* Overview: the server computes KPIs, trend, breakdowns and findings; this page
 * draws them. One filter bar controls everything, and it is kept in the page
 * address, so a refreshed or bookmarked page shows the same view. */
const Overview = (() => {
  const ROWS = "__rows__";
  const PRESETS = [30, 90, 180, 365];
  const t = (key, variables) => I18n.t(key, variables);
  const el = (id) => document.getElementById(id);
  const escape = UI.escapeHtml;
  let filters = {};
  let data = null;
  let requestNumber = 0;

  const measureName = (measure) => (measure === ROWS ? t("overview.rows") : measure);
  const measureLabel = (measure, aggregation) => (measure === ROWS ? t("overview.rows") : t(`agg.${aggregation}`, { field: measure }));

  // ---------- filters ----------
  function shiftDays(day, amount) {
    const date = new Date(`${day}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + amount);
    return date.toISOString().slice(0, 10);
  }

  const presetRange = (days) => ({ start: shiftDays(data.available.end, 1 - days), end: data.available.end });

  function availableDays() {
    return Math.round((Date.parse(data.available.end) - Date.parse(data.available.start)) / 86400000) + 1;
  }

  function readAddress() {
    const query = new URLSearchParams(window.location.search);
    return Object.fromEntries(["start", "end", "measure", "dimension", "value"].map((key) => [key, query.get(key)]).filter(([, value]) => value !== null));
  }

  function writeAddress() {
    const query = new URLSearchParams(filters).toString();
    window.history.replaceState(null, "", `${window.location.pathname}${query ? `?${query}` : ""}`);
  }

  function renderFilters() {
    const options = (items, chosen, label = (item) => item) => items.map((item) => `<option value="${escape(item)}" ${item === chosen ? "selected" : ""}>${escape(label(item))}</option>`).join("");
    el("measureFilter").innerHTML = options(data.measures, data.measure, measureName);
    const dimensions = Object.keys(data.dimensions);
    el("categoryField").hidden = dimensions.length === 0;
    el("categoryFilter").innerHTML = `<option value="">${escape(t("overview.allCategories"))}</option>${dimensions.map((dimension) => `<optgroup label="${escape(dimension)}">${data.dimensions[dimension].map((value) => {
      const chosen = filters.dimension === dimension && filters.value === value;
      return `<option value="${escape(JSON.stringify([dimension, value]))}" ${chosen ? "selected" : ""}>${escape(value)}</option>`;
    }).join("")}</optgroup>`).join("")}`;
    ["presets", "startField", "endField"].forEach((id) => { el(id).hidden = !data.range; });
    if (!data.range) return;
    const span = availableDays();
    const isAll = data.range.start === data.available.start && data.range.end === data.available.end;
    el("presets").innerHTML = [...PRESETS.filter((days) => days < span).map((days) => {
      const range = presetRange(days);
      const active = !isAll && data.range.start === range.start && data.range.end === range.end;
      return `<button type="button" data-days="${days}" aria-pressed="${active}">${escape(t("overview.days", { count: days }))}</button>`;
    }), `<button type="button" data-days="all" aria-pressed="${isAll}">${escape(t("overview.allTime"))}</button>`].join("");
    [["startFilter", data.range.start], ["endFilter", data.range.end]].forEach(([id, value]) => {
      Object.assign(el(id), { min: data.available.start, max: data.available.end, value });
    });
  }

  function change(next) {
    filters = Object.fromEntries(Object.entries({ ...filters, ...next }).filter(([, value]) => value));
    load();
  }

  // ---------- tiles and findings ----------
  function delta(change_) {
    if (change_ === null || change_ === undefined) return `<span class="muted small">${escape(t("overview.noComparison"))}</span>`;
    const direction = change_ > 0.05 ? "up" : change_ < -0.05 ? "down" : "flat";
    return `<span class="delta ${direction}">${direction === "flat" ? "" : UI.icon(direction)}${UI.formatPercent(change_)}</span>`;
  }

  function sparkline(values) {
    const points = values.filter((value) => value !== null);
    if (points.length < 3) return "";
    const low = Math.min(...points);
    const range = Math.max(...points) - low || 1;
    const path = points.map((value, index) => `${index ? "L" : "M"}${((index / (points.length - 1)) * 100).toFixed(1)} ${(28 - ((value - low) / range) * 26).toFixed(1)}`).join("");
    return `<svg class="spark" viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true"><path d="${path}"/></svg>`;
  }

  function renderKpis() {
    el("kpis").innerHTML = data.kpis.map((kpi) => {
      const label = measureLabel(kpi.measure, kpi.aggregation);
      const value = kpi.value === null ? "–" : UI.formatCompact(kpi.value);
      return `<article class="kpi"><p class="kpi-label" title="${escape(label)}">${escape(label)}</p><p class="kpi-value" title="${kpi.value === null ? "" : UI.formatNumber(kpi.value)}">${value}</p><div class="kpi-foot">${delta(kpi.change_pct)}${sparkline(kpi.trend)}</div></article>`;
    }).join("");
    el("comparison").textContent = data.compared_with ? t("overview.comparedWith", { start: UI.formatDate(data.compared_with.start), end: UI.formatDate(data.compared_with.end) }) : "";
  }

  function renderInsights() {
    const icons = { change: null, top_share: "share", decline: "down", growth: "up", peak: "peak" };
    el("insights").hidden = data.insights.length === 0;
    el("insights").innerHTML = data.insights.map((item) => {
      const words = {
        measure: measureName(item.measure ?? data.measure), label: item.label, dimension: item.dimension,
        percent: item.percent === undefined ? "" : `${UI.formatNumber(Math.abs(item.percent), 1)}%`,
        value: item.value === undefined ? "" : UI.formatCompact(item.value),
        date: item.date ? UI.formatDate(item.date, item.grain === "month" ? "month" : "medium") : "",
      };
      const key = item.code === "change" ? `change_${item.tone}` : item.code === "peak" ? `peak_${item.grain}` : item.code;
      return `<li class="${item.tone}">${UI.icon(icons[item.code] || item.tone)}<span>${escape(t(`insight.${key}`, words))}</span></li>`;
    }).join("");
  }

  // ---------- charts ----------
  function card({ id, title, note = "", span = "", height = "", body }) {
    return `<section class="card ${span}" aria-labelledby="${id}-title"><div class="card-head"><div><h2 id="${id}-title">${escape(title)}</h2>${note ? `<p>${escape(note)}</p>` : ""}</div>
      ${body ? "" : `<div class="card-tools"><button type="button" class="icon-button" data-png="${id}" title="${escape(t("chart.png"))}" aria-label="${escape(`${t("chart.png")}: ${title}`)}">${UI.icon("download")}</button><button type="button" class="icon-button" data-csv="${id}" title="${escape(t("chart.csv"))}" aria-label="${escape(`${t("chart.csv")}: ${title}`)}">${UI.icon("data")}</button></div>`}</div>
      ${body || `<div class="chart-wrap ${height}"><canvas id="${id}" role="img" aria-label="${escape(title)}"></canvas></div><details class="chart-table"><summary>${escape(t("chart.showTable"))}</summary><div data-table="${id}"></div></details>`}</section>`;
  }

  function trendChart() {
    const { grain, points } = data.trend;
    const label = measureLabel(data.measure, data.aggregation);
    return {
      title: t(`overview.trend_${grain}`, { measure: label }),
      note: points.some((point) => point.partial) ? t("overview.partial") : "",
      table: { headers: [data.date_column, label], rows: points.map((point) => [point.date, point.value]) },
      build: () => ({
        type: "line",
        data: { labels: points.map((point) => UI.formatDate(point.date, grain === "month" ? "month" : "short")), datasets: [{ label, data: points.map((point) => point.value), ...Charts.lineStyle(0, true, points.length),
          // A period the filter cuts short looks like a drop; it is drawn dashed.
          segment: { borderDash: (context) => (points[context.p0DataIndex].partial || points[context.p1DataIndex].partial ? [5, 4] : undefined) } }] },
        options: Charts.options({ dates: grain === "month" ? null : points.map((point) => point.date), zero: data.aggregation === "sum" }),
      }),
    };
  }

  function breakdownChart(breakdown, round) {
    const items = breakdown.other === null ? breakdown.items : [...breakdown.items, { label: t("chart.other"), value: breakdown.other }];
    const label = measureLabel(data.measure, data.aggregation);
    const labels = items.map((item) => item.label);
    const values = items.map((item) => item.value);
    const dimension = breakdown.dimension;
    const canFilter = (index) => index < breakdown.items.length;
    return {
      title: t(round ? "overview.shareBy" : "overview.byDimension", { measure: measureName(data.measure), dimension }),
      note: breakdown.other === null && breakdown.hidden ? t("overview.topOnly", { shown: items.length, total: items.length + breakdown.hidden }) : "",
      table: { headers: [dimension, label, t("overview.changeColumn")], rows: items.map((item) => [item.label, item.value, item.change_pct == null ? null : UI.formatPercent(item.change_pct)]) },
      build: () => {
        const setup = Charts.options(round ? { round: true, legend: true } : { horizontal: true });
        // Clicking a slice or bar filters the page; the "Category" list does the same from the keyboard.
        setup.onClick = (event, hits) => hits.length && canFilter(hits[0].index) && change(filters.value === labels[hits[0].index] && filters.dimension === dimension ? { dimension: null, value: null } : { dimension, value: labels[hits[0].index] });
        setup.onHover = (event, hits) => { event.native.target.style.cursor = hits.length && canFilter(hits[0].index) ? "pointer" : "default"; };
        return round
          ? { type: "doughnut", data: { labels, datasets: [{ data: values, backgroundColor: values.map((_, index) => Charts.series(index)), borderColor: Charts.css("--surface"), borderWidth: 2 }] }, options: setup }
          : { type: "bar", data: { labels, datasets: [{ label, data: values, ...Charts.barStyle(0, false, true) }] }, options: setup };
      },
    };
  }

  function heatmap(span) {
    const { dimension, rows } = data.weekdays;
    const weekday = new Intl.DateTimeFormat(I18n.language() === "vi" ? "vi-VN" : "en-US", { weekday: "short", timeZone: "UTC" });
    const days = Array.from({ length: 7 }, (_, index) => weekday.format(new Date(Date.UTC(2024, 0, 1 + index)))); // 1 January 2024 was a Monday
    const body = rows.map((row) => {
      const known = row.values.filter((value) => value !== null);
      const low = Math.min(...known);
      const range = Math.max(...known) - low;
      return `<tr>${dimension ? `<th scope="row">${escape(row.label)}</th>` : ""}${row.values.map((value) => {
        if (value === null) return "<td>–</td>";
        const strength = range ? Math.round(8 + (82 * (value - low)) / range) : 30;
        return `<td style="background: color-mix(in srgb, var(--heat) ${strength}%, var(--surface))" title="${UI.formatNumber(value)}">${UI.formatCompact(value)}</td>`;
      }).join("")}</tr>`;
    }).join("");
    return card({ id: "weekdays", span, title: t("overview.weekdays", { measure: measureName(data.measure) }), note: t("overview.weekdaysNote"),
      body: `<div class="heatmap-scroll"><table class="heatmap"><caption class="sr-only">${escape(t("overview.weekdaysNote"))}</caption><thead><tr>${dimension ? `<td></td>` : ""}${days.map((day) => `<th scope="col">${escape(day)}</th>`).join("")}</tr></thead><tbody>${body}</tbody></table></div>` });
  }

  let shown = {};

  function renderCharts() {
    Object.keys(shown).forEach(Charts.unmount);
    shown = {};
    const cards = [];
    if (data.trend.points.length) {
      shown.trend = trendChart();
      cards.push(card({ id: "trend", span: "span-8", ...shown.trend }));
    }
    // A category that is filtered down to one value has nothing left to compare.
    const breakdowns = data.breakdowns.filter((item) => item.items.length > 1);
    const roundIndex = breakdowns.findIndex((item) => item.additive);
    const ordered = roundIndex > 0 ? [breakdowns[roundIndex], ...breakdowns.filter((_, index) => index !== roundIndex)] : breakdowns;
    // The first card sits beside the trend; the others share full rows, so no cell stays empty.
    const others = ordered.length - (shown.trend ? 1 : 0);
    ordered.forEach((item, index) => {
      const id = `breakdown${index}`;
      const span = others === 2 && index >= ordered.length - 2 ? "span-6" : "";
      shown[id] = breakdownChart(item, index === 0 && roundIndex >= 0);
      cards.push(card({ id, span, ...shown[id] }));
    });
    if (data.weekdays?.rows.length) cards.push(heatmap(others === 1 ? "span-8" : "span-12"));
    el("charts").innerHTML = cards.join("") || `<p class="dashboard-empty">${escape(t("overview.nothing"))}</p>`;
    Object.entries(shown).forEach(([id, chart]) => {
      Charts.mount(id, chart.build);
      document.querySelector(`[data-table="${id}"]`).innerHTML = Charts.tableHtml(chart.table, chart.title);
    });
    if (!Charts.available()) UI.setMessage("overviewMessage", t("chart.unavailable"), "warning");
  }

  // ---------- loading ----------
  async function load() {
    const dataset = AppState.activeDataset();
    const current = (requestNumber += 1);
    el("overviewApp").classList.add("is-loading");
    try {
      let result = await Api.overview(dataset.id, filters);
      if (current !== requestNumber) return; // a newer filter was chosen meanwhile
      const firstVisit = data === null && !Object.keys(filters).length;
      data = result;
      // Start with the latest 90 days when there is an earlier period to compare them with.
      if (firstVisit && data.range && availableDays() >= 180) {
        const range = presetRange(90);
        result = await Api.overview(dataset.id, range);
        if (current !== requestNumber) return;
        filters = range;
        data = result;
      }
      UI.setMessage("overviewMessage", "");
      writeAddress();
      renderFilters();
      renderKpis();
      renderInsights();
      el("overviewContent").hidden = false; // first, because a chart drawn in a hidden area has no size
      renderCharts();
    } catch (error) {
      if (current !== requestNumber) return;
      if (data === null && Object.keys(filters).length) {
        filters = {}; // the address belongs to another dataset
        load();
        return;
      }
      UI.setMessage("overviewMessage", error.message, "error");
    } finally {
      if (current === requestNumber) el("overviewApp").classList.remove("is-loading");
    }
  }

  function bindEvents() {
    el("presets").addEventListener("click", (event) => {
      const days = event.target.closest("[data-days]")?.dataset.days;
      if (days) change(days === "all" ? { start: data.available.start, end: data.available.end } : presetRange(Number(days)));
    });
    [["startFilter", "start"], ["endFilter", "end"]].forEach(([id, key]) => el(id).addEventListener("change", (event) => {
      const value = event.target.value;
      if (!value) return;
      const range = { ...data.range, [key]: value };
      if (range.start > range.end) range.start = range.end = value;
      change(range);
    }));
    el("measureFilter").addEventListener("change", (event) => change({ measure: event.target.value }));
    el("categoryFilter").addEventListener("change", (event) => {
      const [dimension, value] = event.target.value ? JSON.parse(event.target.value) : [null, null];
      change({ dimension, value });
    });
    el("charts").addEventListener("click", (event) => {
      const png = event.target.closest("[data-png]")?.dataset.png;
      const csv = event.target.closest("[data-csv]")?.dataset.csv;
      if (png) Charts.downloadPng(png, shown[png].title);
      if (csv) Charts.downloadCsv(shown[csv].table, shown[csv].title);
    });
    el("printPage").addEventListener("click", () => window.print());
    // Paper is white: draw the charts in the light theme while printing.
    let theme;
    const setTheme = (value) => {
      document.documentElement.dataset.theme = value;
      window.dispatchEvent(new Event("themechange"));
    };
    window.addEventListener("beforeprint", () => { theme = document.documentElement.dataset.theme; if (theme === "dark") setTheme("light"); });
    window.addEventListener("afterprint", () => { if (theme === "dark") setTheme("dark"); });
  }

  async function initialise() {
    if (!(await UI.openWorkspace("overview", "main"))) return;
    el("overviewApp").hidden = false;
    el("datasetName").textContent = AppState.activeDataset().filename.replace(/\.csv$/i, "").replaceAll("_", " ");
    filters = readAddress();
    bindEvents();
    await load();
  }

  return { initialise };
})();

window.addEventListener("DOMContentLoaded", Overview.initialise);
