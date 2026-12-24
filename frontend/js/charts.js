/* One place for every chart: colours, number formats, tooltips, table views and
 * exports. Colours come from the CSS variables --series-1..6, a palette checked
 * for colour-blind separation in both themes. */
const Charts = (() => {
  const MAX_CATEGORIES = 12; // bars; the rest is folded into "Other"
  const MAX_SLICES = 6;
  const MAX_SERIES = 5;
  const mounted = new Map(); // canvas id -> { chart, build }
  const t = (key, variables) => I18n.t(key, variables);
  const available = () => typeof Chart !== "undefined";
  const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const series = (index) => css(`--series-${(index % 6) + 1}`);

  function alpha(hex, opacity) {
    const number = parseInt(hex.slice(1), 16);
    return `rgba(${number >> 16}, ${(number >> 8) & 255}, ${number & 255}, ${opacity})`;
  }

  // ---------- drawing ----------
  function options({ horizontal = false, legend = false, xTitle = "", yTitle = "", zero = true, stacked = false, round = false, dates = null } = {}) {
    const ink = css("--muted");
    const base = {
      responsive: true, maintainAspectRatio: false,
      animation: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? false : { duration: 350 },
      interaction: round ? { mode: "nearest", intersect: true } : { mode: "index", intersect: false, axis: horizontal ? "y" : "x" },
      plugins: {
        legend: { display: legend, position: round ? "right" : "top", align: round ? "center" : "end", labels: { color: css("--ink-soft"), usePointStyle: true, pointStyle: "rectRounded", boxWidth: 9, boxHeight: 9 } },
        tooltip: {
          backgroundColor: css("--tooltip"), titleColor: "#ffffff", bodyColor: "#ffffff", padding: 10, cornerRadius: 8, boxPadding: 4, usePointStyle: true,
          filter: (item) => item.raw !== null && !item.dataset.hiddenInTooltip,
          callbacks: {
            title: (items) => (dates && items[0] ? UI.formatDate(dates[items[0].dataIndex], "long") : items[0]?.label ?? ""),
            label: (item) => {
              if (item.dataset.tooltip) return item.dataset.tooltip(item.dataIndex);
              const value = round ? item.raw : horizontal ? item.parsed.x : item.parsed.y;
              const total = round ? item.dataset.data.reduce((sum, number) => sum + number, 0) : 0;
              const share = total ? ` (${UI.formatNumber((100 * value) / total, 1)}%)` : "";
              return ` ${round ? item.label : item.dataset.label}: ${UI.formatNumber(value)}${share}`;
            },
          },
        },
      },
    };
    if (round) return { ...base, cutout: "62%" };
    const value = {
      beginAtZero: zero, stacked, border: { display: false }, grid: { color: css("--grid") },
      ticks: { color: ink, maxTicksLimit: 6, callback: (number) => UI.formatCompact(number) },
      title: { display: Boolean(horizontal ? xTitle : yTitle), text: horizontal ? xTitle : yTitle, color: ink },
    };
    const category = {
      stacked, border: { color: css("--line") }, grid: { display: false },
      ticks: { color: ink, maxRotation: 0, autoSkip: !horizontal, autoSkipPadding: 14 },
      title: { display: Boolean(horizontal ? yTitle : xTitle), text: horizontal ? yTitle : xTitle, color: ink },
    };
    return { ...base, indexAxis: horizontal ? "y" : "x", scales: horizontal ? { x: value, y: category } : { x: category, y: value } };
  }

  const lineStyle = (index, area, points) => ({
    borderColor: series(index), backgroundColor: area ? alpha(series(index), 0.12) : series(index), fill: area ? "origin" : false,
    borderWidth: 2, tension: 0.25, pointRadius: points > 45 ? 0 : 3, pointHoverRadius: 5, pointBackgroundColor: series(index), pointBorderColor: css("--surface"),
  });
  const barStyle = (index, stacked, horizontal) => ({
    backgroundColor: series(index), maxBarThickness: horizontal ? 22 : 34, borderRadius: stacked ? 0 : 4,
    borderColor: css("--surface"), borderWidth: stacked ? { top: 2 } : 0,
  });

  /* "build" returns the configuration; it runs again when the theme changes. */
  function mount(id, build) {
    const canvas = document.getElementById(id);
    if (!canvas || !available()) return null;
    mounted.get(id)?.chart.destroy();
    const chart = new Chart(canvas, build());
    mounted.set(id, { chart, build });
    return chart;
  }

  function unmount(id) {
    mounted.get(id)?.chart.destroy();
    mounted.delete(id);
  }

  window.addEventListener("themechange", () => {
    [...mounted].forEach(([id, { build }]) => (document.getElementById(id) ? mount(id, build) : unmount(id)));
  });

  // ---------- grouping rows for user-built visuals ----------
  const isDate = (value) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value));

  function bucket(value, grain) {
    if (!isDate(value) || !grain || grain === "day") return value;
    if (grain === "month") return `${value.slice(0, 7)}-01`;
    const day = new Date(`${value}T00:00:00Z`);
    day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7)); // Monday of that week
    return day.toISOString().slice(0, 10);
  }

  function reduce(numbers, operation) {
    if (operation === "count") return numbers.length;
    if (!numbers.length) return null;
    const sum = numbers.reduce((total, number) => total + number, 0);
    if (operation === "average") return sum / numbers.length;
    if (operation === "min") return numbers.reduce((low, number) => Math.min(low, number));
    if (operation === "max") return numbers.reduce((high, number) => Math.max(high, number));
    return sum;
  }

  function filterRows(rows, filter) {
    if (!filter) return rows;
    if (filter.dates) {
      const dates = new Set(filter.dates);
      return rows.filter((row) => dates.has(row[filter.column]));
    }
    return rows.filter((row) => isDate(row[filter.column]) && row[filter.column] >= filter.start && row[filter.column] <= filter.end);
  }

  /* Rows -> { labels, sets: [{ name, values }], isTime }. */
  function group(visual, rows) {
    const { dimension, measure, series: split, grain } = visual.fields;
    const isTime = rows.some((row) => isDate(row[dimension])) && rows.every((row) => row[dimension] == null || isDate(row[dimension]));
    const blank = t("chart.blank");
    const other = t("chart.other");
    const cells = new Map();
    const totals = new Map();
    const seriesTotals = new Map();
    rows.forEach((row) => {
      const value = Semantic.toNumber(row[measure]);
      if (row[measure] === null || row[measure] === "" || !Number.isFinite(value)) return;
      if (isTime && row[dimension] == null) return;
      const key = isTime ? bucket(row[dimension], grain) : String(row[dimension] ?? blank);
      const name = split ? String(row[split] ?? blank) : "";
      if (!cells.has(key)) cells.set(key, new Map());
      if (!cells.get(key).has(name)) cells.get(key).set(name, []);
      cells.get(key).get(name).push(value);
      if (!totals.has(key)) totals.set(key, []);
      totals.get(key).push(value);
      seriesTotals.set(name, (seriesTotals.get(name) || 0) + Math.abs(value));
    });

    let labels = [...cells.keys()];
    let hidden = [];
    if (isTime) labels.sort();
    else {
      const rank = new Map(labels.map((label) => [label, reduce(totals.get(label), visual.aggregation)]));
      labels.sort((left, right) => rank.get(right) - rank.get(left));
      const limit = ["donut", "pie"].includes(visual.chartType) ? MAX_SLICES : MAX_CATEGORIES;
      if (labels.length > limit) {
        hidden = labels.slice(limit - 1);
        labels = [...labels.slice(0, limit - 1), other];
      }
    }
    const names = [...seriesTotals].sort((left, right) => right[1] - left[1]).map(([name]) => name);
    const shown = names.length > MAX_SERIES + 1 ? names.slice(0, MAX_SERIES) : names;
    const rest = names.slice(shown.length);
    const numbersFor = (label, wanted) => (label === other && hidden.length ? hidden : [label])
      .flatMap((key) => wanted.flatMap((name) => cells.get(key)?.get(name) || []));
    const sets = [...shown.map((name) => ({ name, members: [name] })), ...(rest.length ? [{ name: other, members: rest }] : [])]
      .map(({ name, members }) => ({ name, values: labels.map((label) => {
        const numbers = numbersFor(label, members);
        return numbers.length ? reduce(numbers, visual.aggregation) : null;
      }) }));
    return { labels, sets, isTime };
  }

  function describe(visual) {
    const { x, y, dimension, measure, series: split, grain } = visual.fields;
    let title = visual.chartType === "scatter" ? t("chart.scatterTitle", { x, y })
      : t("chart.title", { measure: t(`agg.${visual.aggregation}`, { field: measure }), dimension });
    if (split) title += t("chart.bySeries", { field: split });
    const filter = visual.dateFilter;
    const detail = [t(`visual.${visual.chartType}`)];
    if (grain) detail.push(t(`grain.${grain}`));
    if (filter?.dates) detail.push(t("visual.filteredDates", { count: filter.dates.length }));
    else if (filter) detail.push(`${UI.formatDate(filter.start)} – ${UI.formatDate(filter.end)}`);
    return { title, detail: detail.join(" · ") };
  }

  /* A saved visual as { build, table }; throws a readable error when there is nothing to draw. */
  function visual(definition, dataset) {
    const rows = filterRows(dataset.data, definition.dateFilter);
    const { chartType, fields } = definition;
    if (chartType === "scatter") {
      const points = rows.filter((row) => row[fields.x] != null && row[fields.y] != null)
        .map((row) => ({ x: Semantic.toNumber(row[fields.x]), y: Semantic.toNumber(row[fields.y]) }))
        .filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y));
      if (!points.length) throw new Error(t("visual.noPaired"));
      return {
        build: () => {
          const setup = options({ xTitle: fields.x, yTitle: fields.y, zero: false });
          setup.interaction = { mode: "nearest", intersect: false, axis: "xy" };
          setup.scales.x = { ...setup.scales.y, title: { display: true, text: fields.x, color: css("--muted") } };
          setup.plugins.tooltip.callbacks = { title: () => "", label: (item) => ` ${fields.x}: ${UI.formatNumber(item.parsed.x)} · ${fields.y}: ${UI.formatNumber(item.parsed.y)}` };
          return { type: "scatter", data: { datasets: [{ label: `${fields.y} / ${fields.x}`, data: points, backgroundColor: alpha(series(0), 0.55), pointRadius: 4, pointHoverRadius: 6 }] }, options: setup };
        },
        table: { headers: [fields.x, fields.y], rows: points.map((point) => [point.x, point.y]) },
      };
    }

    const data = group(definition, rows);
    if (!data.labels.length) throw new Error(t("visual.noData"));
    const round = chartType === "donut" || chartType === "pie";
    if (round && data.sets[0].values.some((value) => value < 0)) throw new Error(t("visual.noNegativeShare"));
    const measureLabel = t(`agg.${definition.aggregation}`, { field: fields.measure });
    const dates = data.isTime ? data.labels : null;
    const labels = dates ? dates.map((label) => UI.formatDate(label, fields.grain === "month" ? "month" : "short")) : data.labels;
    const table = { headers: [fields.dimension, ...data.sets.map((set) => set.name || measureLabel)],
      rows: data.labels.map((label, index) => [label, ...data.sets.map((set) => set.values[index])]) };
    const build = () => {
      if (round) {
        const setup = options({ round: true, legend: true });
        if (chartType === "pie") setup.cutout = 0;
        return { type: "doughnut", data: { labels, datasets: [{ data: data.sets[0].values, backgroundColor: labels.map((_, index) => series(index)), borderColor: css("--surface"), borderWidth: 2 }] }, options: setup };
      }
      const horizontal = chartType === "hbar";
      const many = data.sets.length > 1;
      const bars = horizontal || chartType === "bar";
      // Only totals can be stacked: a pile of averages or minimums has no meaning.
      const stacked = bars && many && ["sum", "count"].includes(definition.aggregation);
      return {
        type: bars ? "bar" : "line",
        data: { labels, datasets: data.sets.map((set, index) => ({ label: set.name || measureLabel, data: set.values,
          ...(bars ? barStyle(index, stacked, horizontal) : lineStyle(index, chartType === "area" && !many, labels.length)) })) },
        options: options({ horizontal, legend: many, stacked, dates, zero: bars || chartType === "area", xTitle: horizontal ? measureLabel : "", yTitle: horizontal ? "" : measureLabel }),
      };
    };
    return { build, table };
  }

  // ---------- forecasts ----------
  const modelNames = {
    naive: "forecast.naive", moving_average: "forecast.average", holt_damped: "forecast.holt", theta: "forecast.theta",
    ridge_history: "forecast.ridgeHistory", seasonal_naive: "forecast.seasonal", holt_winters: "forecast.holtWinters",
    holt_winters_log: "forecast.holtWintersLog", ridge_lagged: "assistant.ridge", combination: "forecast.combination",
  };
  const modelName = (model) => t(modelNames[model] || "forecast.naive");
  const pointLabel = (point) => (point.date ? UI.formatDate(point.date, "short") : t("forecast.observation", { step: point.step }));

  function reliabilityText({ reliability }) {
    return t(`forecast.reliability.${reliability.level}`, { won: reliability.rounds_won, count: reliability.rounds });
  }

  /* Recent values, the prediction and its likely range. */
  function forecast(result, compact = false) {
    const history = (result.history || []).slice(-Math.max(compact ? 30 : 60, result.horizon * (compact ? 1 : 3)));
    const labels = [...history.map((point) => point.date), ...result.forecast.map((point) => point.date || "")];
    const gap = history.map(() => null);
    const last = history[history.length - 1].actual;
    const join = (values) => [...gap.slice(1), last, ...values]; // the forecast line starts at the last real point
    const hasRange = result.forecast.every((point) => typeof point.lower === "number");
    const range = (key, fill) => ({ label: key, data: join(result.forecast.map((point) => point[key])), hiddenInTooltip: true, borderWidth: 0, pointRadius: 0, pointHoverRadius: 0, fill, backgroundColor: alpha(series(1), 0.16) });
    const setup = options({ legend: true, zero: false, yTitle: compact ? "" : result.target_column });
    setup.plugins.legend.labels.filter = (item) => !["lower", "upper"].includes(item.text);
    setup.plugins.tooltip.filter = (item) => item.raw !== null && !item.dataset.hiddenInTooltip && !(item.datasetIndex === 1 && item.dataIndex === history.length - 1);
    setup.plugins.tooltip.callbacks.title = (items) => (items[0] ? (labels[items[0].dataIndex] ? UI.formatDate(labels[items[0].dataIndex], "long") : t("forecast.observation", { step: items[0].dataIndex - history.length + 1 })) : "");
    setup.plugins.tooltip.callbacks.afterLabel = (item) => {
      const point = result.forecast[item.dataIndex - history.length];
      return hasRange && item.datasetIndex === 1 && point ? `   ${t("forecast.range")}: ${UI.formatNumber(point.lower)} – ${UI.formatNumber(point.upper)}` : "";
    };
    return {
      type: "line",
      data: {
        labels: [...history.map((point) => UI.formatDate(point.date, "short")), ...result.forecast.map(pointLabel)],
        datasets: [
          { label: t("forecast.actual"), data: [...history.map((point) => point.actual), ...result.forecast.map(() => null)], ...lineStyle(0, false, labels.length) },
          { label: t("forecast.futurePoint"), data: join(result.forecast.map((point) => point.predicted)), ...lineStyle(1, false, labels.length), borderDash: [6, 3] },
          ...(hasRange ? [range("lower", false), range("upper", "-1")] : []),
        ],
      },
      options: setup,
    };
  }

  // ---------- table view and exports ----------
  function tableHtml({ headers, rows }, caption, limit = 100) {
    const cell = (value) => (typeof value === "number" ? `<td class="number">${UI.formatNumber(value)}</td>` : `<td>${UI.escapeHtml(value ?? "–")}</td>`);
    const note = rows.length > limit ? ` · ${t("chart.firstRows", { count: limit, total: UI.formatNumber(rows.length) })}` : "";
    return `<div class="table-scroll"><table><caption>${UI.escapeHtml(caption + note)}</caption><thead><tr>${headers.map((header) => `<th scope="col">${UI.escapeHtml(header)}</th>`).join("")}</tr></thead><tbody>${rows.slice(0, limit).map((row) => `<tr>${row.map(cell).join("")}</tr>`).join("")}</tbody></table></div>`;
  }

  const fileName = (name, extension) => `${name.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replaceAll("đ", "d").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "chart"}.${extension}`;

  function toCsv({ headers, rows }) {
    const cell = (value) => {
      let text = String(value ?? "");
      // A text cell starting with = + - @ would run as a formula in a spreadsheet.
      if (typeof value === "string" && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
      return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
    };
    return `\ufeff${[headers, ...rows].map((row) => row.map(cell).join(",")).join("\r\n")}`;
  }

  function downloadCsv(table, name) {
    UI.download(new Blob([toCsv(table)], { type: "text/csv;charset=utf-8" }), fileName(name, "csv"));
  }

  function downloadPng(id, name) {
    const source = document.getElementById(id);
    // Paint the card colour first; a transparent PNG is unreadable on a dark page.
    const copy = Object.assign(document.createElement("canvas"), { width: source.width, height: source.height });
    const context = copy.getContext("2d");
    context.fillStyle = css("--surface");
    context.fillRect(0, 0, copy.width, copy.height);
    context.drawImage(source, 0, 0);
    copy.toBlob((blob) => UI.download(blob, fileName(name, "png")));
  }

  return { available, series, alpha, css, options, lineStyle, barStyle, mount, unmount, isDate, visual, describe, forecast, modelName, reliabilityText, tableHtml, toCsv, downloadCsv, downloadPng };
})();
