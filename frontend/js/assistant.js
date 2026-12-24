/* The assistant panel, on every workspace page.
 * Suggestions come from rules on the server and run through the normal endpoints, so they
 * work without an AI key. Typed questions go to an AI model through our server, which holds the key. */
const Assistant = (() => {
  const KEY = "revenue-analytics-assistant-v1"; // cleared on log out, see auth.js
  const MAX_ENTRIES = 24;
  const MAX_HISTORY = 12;
  const t = (key, variables) => I18n.t(key, variables);
  const el = (id) => document.getElementById(id);
  const escape = (value) => UI.escapeHtml(value);
  let entries = []; // { role, text, results: [...] }
  let info = null;
  let datasetId = null;
  let busy = false;

  function restore(id) {
    try {
      const stored = JSON.parse(sessionStorage.getItem(KEY));
      return stored?.datasetId === id ? stored.entries : [];
    } catch {
      return [];
    }
  }

  function remember() {
    entries = entries.slice(-MAX_ENTRIES);
    try {
      sessionStorage.setItem(KEY, JSON.stringify({ datasetId, entries }));
    } catch {
      // Too large or blocked: the conversation then lasts until the page is left.
    }
  }

  // ---------- wording ----------
  function suggestionText(item) {
    const { measure, dimension, label, count } = item.params;
    const chart = item.visual && t(`agg.${item.visual.aggregation}`, { field: measure });
    return t(`chat.suggest.${item.code}`, { measure: chart || measure, dimension, label, count });
  }

  function forecastText(result) {
    const mean = (points, key) => points.reduce((sum, point) => sum + point[key], 0) / points.length;
    const additive = Semantic.defaultAggregation(result.target_column, AppState.activeDataset().profiles[result.target_column]) === "sum";
    const average = mean(result.forecast, "predicted");
    return [t(additive ? "chat.forecastTotal" : "chat.forecastAverage", { target: result.target_column, count: result.horizon, value: UI.formatCompact(additive ? average * result.horizon : average) }),
      result.reliability ? Charts.reliabilityText(result) : ""].filter(Boolean).join(" ");
  }

  // ---------- drawing ----------
  const definitionOf = (visual) => ({ chartType: visual.chart_type, fields: visual.fields, aggregation: visual.aggregation, dateFilter: visual.date_filter });

  function resultHtml(item, id) {
    if (item.type === "chart") {
      const { title, detail } = Charts.describe(definitionOf(item.visual));
      return `<section class="chat-result"><h3>${escape(title)}</h3><p class="muted small">${escape(detail)}</p><div class="chart-wrap small"><canvas id="${id}" role="img" aria-label="${escape(title)}"></canvas></div>
        <div id="${id}-table"></div><button type="button" class="button-secondary" data-save-chart="${id}" ${item.saved ? "disabled" : ""}>${UI.icon(item.saved ? "check" : "pin")}${escape(t(item.saved ? "chat.saved" : "chat.saveChart"))}</button></section>`;
    }
    const title = t("forecast.resultTitle", { target: item.result.target_column, count: item.result.horizon });
    return `<section class="chat-result"><h3>${escape(title)}</h3><div class="chart-wrap small"><canvas id="${id}" role="img" aria-label="${escape(title)}"></canvas></div>
      <a class="button-link button-secondary" href="forecast.html?run=${encodeURIComponent(item.result.run_id)}">${UI.icon("forecast")}${escape(t("chat.openForecast"))}</a></section>`;
  }

  const idOf = (entry, index) => `chat-${entries.indexOf(entry)}-${index}`;

  function draw(entry) {
    (entry.results || []).forEach((item, index) => {
      const id = idOf(entry, index);
      try {
        if (item.type === "forecast") {
          Charts.mount(id, () => Charts.forecast(item.result, true));
          return;
        }
        const chart = Charts.visual(definitionOf(item.visual), AppState.activeDataset());
        Charts.mount(id, chart.build);
        el(`${id}-table`).innerHTML = `<details class="chart-table"><summary>${escape(t("chart.showTable"))}</summary>${Charts.tableHtml(chart.table, t("chart.showTable"))}</details>`;
      } catch (error) {
        el(id).closest(".chart-wrap").innerHTML = `<p class="message warning">${escape(error.message)}</p>`;
      }
    });
  }

  function render() {
    entries.forEach((entry) => (entry.results || []).forEach((_, index) => Charts.unmount(idOf(entry, index))));
    el("chatLog").innerHTML = entries.map((entry) => `<div class="chat-entry ${entry.role}${entry.error ? " error" : ""}">${entry.text ? `<p class="chat-text">${escape(entry.text)}</p>` : ""}${(entry.results || []).map((item, index) => resultHtml(item, idOf(entry, index))).join("")}</div>`).join("")
      + (busy ? `<div class="chat-entry assistant" role="status"><p class="chat-text chat-wait">${escape(t("chat.working"))}</p></div>` : "");
    entries.forEach(draw);
    el("chatIntro").hidden = entries.length > 0;
    el("chatClear").hidden = entries.length === 0;
    el("chatSuggestions").innerHTML = (info?.suggestions || []).map((item, index) => `<button type="button" class="chat-suggestion" data-suggestion="${index}" ${busy ? "disabled" : ""}>${UI.icon(item.forecast ? "forecast" : item.visual.chart_type)}<span>${escape(suggestionText(item))}</span></button>`).join("");
    if (el("chatSend")) el("chatSend").disabled = busy;
    const last = el("chatLog").lastElementChild;
    if (last && entries.length) el("chatBody").scrollTop = last.offsetTop - 12;
  }

  // ---------- actions ----------
  async function exchange(question, work) {
    if (busy) return;
    entries.push({ role: "user", text: question });
    busy = true;
    render();
    try {
      entries.push({ role: "assistant", ...(await work()) });
    } catch (error) {
      entries.push({ role: "assistant", text: error.message, error: true });
    } finally {
      busy = false;
      remember();
      render();
    }
  }

  const runSuggestion = (item) => exchange(suggestionText(item), async () => {
    if (item.visual) return { text: "", results: [{ type: "chart", visual: item.visual }] };
    const result = await Api.forecastDataset(datasetId, item.forecast);
    return { text: forecastText(result), results: [{ type: "forecast", result }] };
  });

  function ask(event) {
    event.preventDefault();
    const question = el("chatInput").value.trim();
    if (!question || busy) return;
    // Only finished exchanges go back as context; failed ones would confuse the next answer.
    const history = entries.filter((entry) => entry.text && !entry.error).slice(-MAX_HISTORY).map((entry) => ({ role: entry.role, content: entry.text.slice(0, 4000) }));
    el("chatInput").value = "";
    exchange(question, async () => {
      const answer = await Api.askAssistant(datasetId, { message: question, history });
      return { text: answer.reply, results: answer.results };
    });
  }

  async function saveChart(button) {
    const [, entry, index] = button.dataset.saveChart.split("-");
    const item = entries[entry].results[index];
    button.disabled = true;
    try {
      await AppState.addVisual(definitionOf(item.visual));
      item.saved = true;
      remember();
      button.innerHTML = `${UI.icon("check")}${escape(t("chat.saved"))}`;
      window.dispatchEvent(new Event("dashboardchange"));
    } catch (error) {
      button.disabled = false;
      UI.toast(error.message, "error");
    }
  }

  // ---------- panel ----------
  function mount() {
    const button = document.createElement("button");
    button.id = "chatOpen";
    button.type = "button";
    button.setAttribute("aria-expanded", "false");
    button.setAttribute("aria-controls", "chatPanel");
    button.innerHTML = `${UI.icon("sparkles")}<span>${escape(t("chat.title"))}</span>`;
    const panel = document.createElement("aside");
    panel.id = "chatPanel";
    panel.hidden = true;
    panel.setAttribute("aria-labelledby", "chatTitle");
    panel.innerHTML = `<div class="chat-head"><h2 id="chatTitle">${escape(t("chat.title"))}</h2><button id="chatClear" type="button" class="icon-button" title="${escape(t("chat.clear"))}" aria-label="${escape(t("chat.clear"))}">${UI.icon("trash")}</button><button id="chatClose" type="button" class="icon-button" title="${escape(t("account.close"))}" aria-label="${escape(t("account.close"))}">${UI.icon("close")}</button></div>
      <div id="chatBody" tabindex="-1"><p id="chatIntro" class="muted">${escape(t("chat.intro"))}</p><div id="chatLog" aria-live="polite"></div><div id="chatSuggestions"></div></div><div id="chatFoot"></div>`;
    document.body.append(button, panel);
    button.addEventListener("click", open);
    el("chatClose").addEventListener("click", close);
    el("chatClear").addEventListener("click", () => { if (!busy) { entries.forEach((entry) => (entry.results || []).forEach((_, index) => Charts.unmount(idOf(entry, index)))); entries = []; remember(); render(); } });
    panel.addEventListener("keydown", (event) => event.key === "Escape" && close());
    panel.addEventListener("click", (event) => {
      const suggestion = event.target.closest("[data-suggestion]");
      const save = event.target.closest("[data-save-chart]");
      if (suggestion) runSuggestion(info.suggestions[suggestion.dataset.suggestion]);
      if (save) saveChart(save);
    });
  }

  function footer() {
    el("chatFoot").innerHTML = info.enabled
      ? `<form id="chatForm"><label class="sr-only" for="chatInput">${escape(t("chat.placeholder"))}</label><textarea id="chatInput" rows="2" maxlength="1000" placeholder="${escape(t("chat.placeholder"))}"></textarea><button id="chatSend" type="submit">${escape(t("chat.send"))}</button></form><p class="muted small">${escape(t(`chat.privacy.${info.provider}`))}</p>`
      : `<p class="muted small">${escape(t("chat.off"))}</p>`;
    if (!info.enabled) return;
    el("chatForm").addEventListener("submit", ask);
    el("chatInput").addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) ask(event); // isComposing: still typing a Vietnamese accent
    });
  }

  async function open() {
    const dataset = AppState.activeDataset();
    if (!dataset) {
      UI.toast(t("chat.noDataset"), "error");
      return;
    }
    el("chatPanel").hidden = false;
    el("chatOpen").hidden = true;
    el("chatOpen").setAttribute("aria-expanded", "true");
    try {
      // Read again each time: cleaning rows or changing a column type changes what is possible.
      const current = await Api.assistantInfo(dataset.id);
      if (datasetId !== dataset.id) entries = restore(dataset.id);
      datasetId = dataset.id;
      info = current;
      footer();
      render();
      (el("chatInput") || el("chatClose")).focus();
    } catch (error) {
      el("chatFoot").innerHTML = `<p class="message error">${escape(error.message)}</p>`;
    }
  }

  function close() {
    el("chatPanel").hidden = true;
    el("chatOpen").hidden = false;
    el("chatOpen").setAttribute("aria-expanded", "false");
    el("chatOpen").focus();
  }

  return { mount };
})();

window.addEventListener("DOMContentLoaded", () => { if (Auth.token()) Assistant.mount(); });
