// Browser integration check using Node 22+ and an isolated Chromium debugging
// session. Usage: node scripts/check_browser.cjs [app URL] [debug port]
// Starts no processes itself and uses a new tab. Do not point at a user's tab.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const appUrl = process.argv[2] || "http://127.0.0.1:8017";
const debugPort = process.argv[3] || "9228";
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

(async () => {
  const tab = await (await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, { method: "PUT" })).json();
  const socket = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let id = 0;
  const pending = new Map();
  const exceptions = [];
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.method === "Runtime.exceptionThrown") exceptions.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    if (!message.id) return;
    const waiter = pending.get(message.id);
    if (!waiter) return;
    clearTimeout(waiter.timer);
    pending.delete(message.id);
    message.error ? waiter.reject(new Error(JSON.stringify(message.error))) : waiter.resolve(message.result);
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const next = ++id;
    const timer = setTimeout(() => { pending.delete(next); reject(new Error(`Timeout: ${method}`)); }, 30000);
    pending.set(next, { resolve, reject, timer });
    socket.send(JSON.stringify({ id: next, method, params }));
  });
  async function evaluate(expression) {
    const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  }
  async function until(expression) {
    for (let attempt = 0; attempt < 120; attempt++) {
      try { if (await evaluate(expression)) return; } catch { /* navigation replaces context */ }
      await pause(250);
    }
    throw new Error(`Browser condition timed out: ${expression}`);
  }
  const setBase = `document.querySelector('meta[name="api-base"]').content = ${JSON.stringify(appUrl)}`;
  try {
    await send("Runtime.enable");
    await send("Page.enable");
    await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    // The workspaces need an account: register a throwaway user and keep its token in this tab.
    await send("Page.navigate", { url: `${appUrl}/app/login.html` });
    await until("document.readyState === 'complete' && typeof Api !== 'undefined' && !!document.getElementById('loginForm')");
    await evaluate(setBase);
    await evaluate(`(async () => {
      const email = 'qa-' + Date.now() + '@example.com';
      await Api.register(email, 'qa-password-123');
      Auth.setToken((await Api.login(email, 'qa-password-123')).access_token);
      Auth.setUser(await Api.me());
    })()`);
    const open = async (page, ready) => {
      await send("Page.navigate", { url: `${appUrl}/app/${page}.html` });
      await until(`location.pathname.endsWith('${page}.html') && document.readyState === 'complete' && (${ready})`);
    };
    const upload = (name, csv) => evaluate(`(() => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([${JSON.stringify(csv)}], ${JSON.stringify(name)}, {type:'text/csv'}));
      const input = document.getElementById('fileInput');
      input.files = transfer.files;
      input.dispatchEvent(new Event('change', {bubbles:true}));
    })()`);
    const set = (elementId, value, event = "input") => evaluate(`(() => { const field = document.getElementById('${elementId}'); field.value = ${JSON.stringify(value)}; field.dispatchEvent(new Event('${event}', {bubbles:true})); })()`);
    const noOverflow = (label) => evaluate("document.documentElement.scrollWidth <= innerWidth").then((fits) => assert.equal(fits, true, `Page wider than the screen: ${label}`));
    await evaluate("localStorage.setItem('revenue-analytics-language', 'en')");

    // ---------- data page ----------
    // A new account has nothing yet: every other page offers a way to start.
    await open("overview", "!!document.querySelector('.empty-state')");
    await open("index", "typeof AppState !== 'undefined' && !!document.getElementById('dropzone')");
    const rows = Array.from({ length: 120 }, (_, index) => {
      const day = new Date(Date.UTC(2025, 0, index + 1)).toISOString().slice(0, 10);
      return `${day},$${(100 + index + 0.125).toFixed(3)},${50 + index * 2},A`;
    }).reverse();
    await upload("notes.txt", "hello");
    await until("!!document.querySelector('#uploadMessage .error')");
    await upload("forecast-browser-test.csv", `Date,Close,Demand,Product\n${rows.join("\n")}`);
    await until("AppState.activeDataset()?.rows === 120");
    assert.equal(await evaluate("AppState.activeDataset().data[0].Close"), 219.125);
    await upload("second-dataset.csv", "Date,Sales\n2026-01-01,10\n2026-01-01,10\n2026-01-02,");
    await until("AppState.activeDataset()?.filename === 'second-dataset.csv'");
    // Cleaning asks first, and only acts on "yes".
    await evaluate("document.getElementById('tabQuality').click(); document.querySelector('[data-clean=duplicates]').click()");
    await until("!!document.querySelector('dialog[open]')");
    await evaluate("document.querySelector('dialog[open] button[value=ok]').click()");
    await until("AppState.activeDataset().rows === 2");
    await evaluate(`(() => {
      const select = document.getElementById('datasetSelect');
      select.value = Array.from(select.options).find((option) => option.text.startsWith('forecast-browser-test.csv')).value;
      select.dispatchEvent(new Event('change', {bubbles:true}));
    })()`);
    await until("document.readyState === 'complete' && AppState.activeDataset()?.filename === 'forecast-browser-test.csv'");
    await pause(500);

    // ---------- overview ----------
    await open("overview", "document.querySelectorAll('#kpis .kpi').length > 0");
    assert.match(await evaluate("document.getElementById('kpis').textContent"), /Average Close/, "Prices are averaged, not added up");
    await evaluate("document.querySelector('#presets [data-days=\"30\"]').click()");
    await until("location.search.includes('start=2025-04-01') && !document.querySelector('.is-loading')");
    assert.match(await evaluate("document.getElementById('comparison').textContent"), /Compared with/);

    // ---------- charts ----------
    await open("visualize", "document.querySelectorAll('[data-chart-type]').length === 7");
    for (const type of ["bar", "hbar", "line", "area", "donut", "pie", "scatter"]) {
      await evaluate(`document.querySelector('[data-chart-type=${type}]').click()`);
      assert.equal(await evaluate("document.getElementById('addToDashboard').disabled"), false, `${type} chart is ready`);
    }
    await evaluate("document.querySelector('[data-chart-type=area]').click(); document.getElementById('addToDashboard').click()");
    await until("document.querySelectorAll('#savedVisuals article').length === 1");
    await open("visualize", "document.querySelectorAll('#savedVisuals article canvas').length === 1");

    // ---------- forecast ----------
    await open("forecast", "typeof ForecastWorkspace !== 'undefined' && !document.getElementById('forecastApp').hidden");
    assert.equal(await evaluate("document.getElementById('forecastTarget').value"), "Demand", "A total is suggested before a price");
    assert.equal(await evaluate("document.getElementById('forecastSeason').value"), "7", "Daily data gets a weekly season");
    await set("forecastTarget", "Close");
    await set("forecastHorizon", "7");
    const run = async () => {
      await evaluate("document.getElementById('runForecast').click()");
      await until("!document.getElementById('forecastResults').hidden && !document.getElementById('forecastControls').disabled");
    };
    const count = (selector) => evaluate(`document.querySelectorAll('${selector} tbody tr').length`);
    await run();
    assert.equal(await count("#forecastTable"), 7);
    assert.equal(await count("#forecastComparison"), 9, "Eight methods and the average of the best three");
    assert.match(await evaluate("document.getElementById('forecastReliability').textContent"), /^Reliability: good/);
    assert.equal(await count("#backtestTable"), 7);
    assert.equal(await evaluate("document.querySelectorAll('#forecastSummary > div').length"), 3);
    const chartLoaded = await evaluate("typeof Chart !== 'undefined'");
    if (chartLoaded) {
      assert.equal(await evaluate("Chart.getChart(document.getElementById('forecastChart')).data.labels.length"), 67, "60 recent days and 7 forecasts");
      await evaluate("document.getElementById('forecastEvaluationSection').open = true");
      await until("!!Chart.getChart(document.getElementById('comparisonChart')) && !!Chart.getChart(document.getElementById('backtestChart'))");
    }
    // Other columns are used only after the user confirms them.
    await evaluate("document.getElementById('reviewFeatures').click()");
    await until("!document.getElementById('featureReview').hidden && !document.getElementById('forecastControls').disabled");
    assert.equal(await evaluate("document.querySelector('#featureCandidates input[value=Demand]').checked"), true);
    assert.equal(await evaluate("document.getElementById('runForecast').disabled"), true);
    await evaluate("document.getElementById('confirmFeatures').click()");
    await run();
    assert.equal(await count("#forecastComparison"), 10);
    assert.match(await evaluate("document.getElementById('forecastFeaturePlan').textContent"), /Demand/);
    const report = await evaluate(`(async () => {
      const originalUrl = URL.createObjectURL, originalClick = HTMLAnchorElement.prototype.click;
      let captured;
      URL.createObjectURL = (blob) => { captured = blob; return originalUrl(blob); };
      HTMLAnchorElement.prototype.click = function () {}; // inspect download without writing to the user's Downloads
      try { document.getElementById('downloadForecast').click(); return JSON.parse(await captured.text()); }
      finally { URL.createObjectURL = originalUrl; HTMLAnchorElement.prototype.click = originalClick; }
    })()`);
    assert.deepEqual(report.result.feature_plan.selected_features, ["Demand"]);
    assert.equal(report.result.forecast.length, 7);
    // A saved run opens again with its chart.
    await until("document.querySelectorAll('[data-open-run]').length === 2");
    await open("forecast", "document.querySelectorAll('[data-open-run]').length === 2");
    await evaluate("document.querySelector('[data-open-run]').click()");
    await until("!document.getElementById('forecastResults').hidden");
    assert.equal(await count("#forecastTable"), 7);
    // Changing a setting removes results that no longer match it.
    await set("forecastHorizon", "90");
    assert.equal(await evaluate("document.getElementById('forecastResults').hidden && document.getElementById('runForecast').disabled"), true);
    // Invalid data on the SERVER must produce a visible, recoverable error.
    await set("forecastTarget", "Close");
    await set("forecastHorizon", "7");
    await evaluate(`(async () => {
      const dataset = AppState.activeDataset();
      dataset.data[0].Close = null;
      await Api.updateDataset(dataset.id, {data: dataset.data});
      document.getElementById('runForecast').click();
    })()`);
    await until("!document.getElementById('forecastControls').disabled && !!document.querySelector('#forecastMessage .error')");
    assert.equal(await evaluate("document.getElementById('forecastResults').hidden"), true);
    await set("forecastMissing", "drop");
    await run();
    await set("forecastSeriesColumn", "Product");
    assert.equal(await evaluate("document.getElementById('forecastSeriesValue').value"), '"A"');

    // ---------- assistant: suggestions work without an AI key ----------
    await evaluate("AppState.createSample()");
    await open("overview", "document.querySelectorAll('#kpis .kpi').length > 0 && !!document.getElementById('chatOpen')");
    await evaluate("document.getElementById('chatOpen').click()");
    await until("document.querySelectorAll('.chat-suggestion').length === 6");
    const suggest = async (icon, done) => { await evaluate(`document.querySelector('.chat-suggestion use[href$="#${icon}"]').closest('button').click()`); await until(done); };
    await suggest("hbar", "document.querySelectorAll('.chat-result canvas').length === 1");
    await suggest("forecast", "document.querySelectorAll('.chat-result canvas').length === 2 && !!document.querySelector('.chat-result a[href*=\"run=\"]')");
    assert.match(await evaluate("document.getElementById('chatLog').textContent"), /Reliability: /);
    await evaluate("document.querySelector('[data-save-chart]').click()");
    await until("AppState.read().dashboard.length === 1");
    // The conversation survives a page change, and the forecast opens on its own page.
    await open("forecast", "!document.getElementById('forecastApp').hidden");
    await evaluate("document.getElementById('chatOpen').click()");
    await until("document.querySelectorAll('.chat-result canvas').length === 2");
    const link = await evaluate("document.querySelector('.chat-result a').getAttribute('href')");
    await send("Page.navigate", { url: `${appUrl}/app/${link}` });
    await until("location.search.startsWith('?run=') && !document.getElementById('forecastResults').hidden");

    // ---------- every page: phone and desktop, light and dark, English and Vietnamese ----------
    fs.mkdirSync(path.resolve(".tmp-browser-check"), { recursive: true });
    await evaluate("AppState.createSample()");
    const ready = { overview: "document.querySelectorAll('#kpis .kpi').length > 0", index: "!document.getElementById('datasetWorkspace').hidden",
      visualize: "document.querySelectorAll('[data-chart-type]').length === 7", forecast: "!document.getElementById('forecastApp').hidden" };
    for (const [width, height, theme, language] of [[1440, 1000, "dark", "en"], [768, 1024, "light", "vi"], [390, 844, "dark", "vi"], [360, 740, "light", "en"]]) {
      await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 700 });
      await evaluate(`localStorage.setItem('revenue-analytics-theme', '${theme}'); localStorage.setItem('revenue-analytics-language', '${language}')`);
      for (const [page, condition] of Object.entries(ready)) {
        const label = `${page}, ${width}px, ${theme}, ${language}`;
        await open(page, condition);
        if (page === "forecast") await run();
        await pause(700);
        assert.equal(await evaluate("document.documentElement.lang"), language);
        assert.equal(await evaluate("document.documentElement.dataset.theme"), theme, label);
        const keys = await evaluate("[...document.querySelectorAll('body *')].filter((element) => !element.children.length && Object.hasOwn(LOCALE_EN, element.textContent.trim())).map((element) => element.textContent)");
        assert.deepEqual(keys, [], `Untranslated keys: ${label}`);
        await noOverflow(label);
        const outside = await evaluate("[...document.querySelectorAll('.card button, .card .button-link, .card canvas')].filter((element) => element.offsetWidth && !element.closest('.table-scroll') && element.getBoundingClientRect().right > element.closest('.card').getBoundingClientRect().right + 1).map((element) => element.id || element.textContent)");
        assert.deepEqual(outside, [], `Sticks out of its card: ${label}`);
        const narrow = await evaluate("[...document.querySelectorAll('.chart-wrap canvas')].filter((canvas) => Chart.getChart(canvas) && canvas.offsetWidth < canvas.parentElement.clientWidth * 0.9).map((canvas) => canvas.id)");
        assert.deepEqual(narrow, [], `Chart does not fill its card: ${label}`);
        if (page === "overview") {
          await evaluate("document.getElementById('chatOpen').click()");
          await until("document.querySelectorAll('.chat-suggestion').length > 0");
          await evaluate("document.querySelector('.chat-suggestion').click()");
          await until("!!Chart.getChart(document.querySelector('.chat-result canvas'))");
          await noOverflow(`assistant, ${label}`);
          assert.equal(await evaluate("document.getElementById('chatPanel').getBoundingClientRect().left >= 0 && [...document.querySelectorAll('#chatPanel button, #chatPanel canvas')].every((element) => element.getBoundingClientRect().right <= innerWidth)"), true, `Assistant fits: ${label}`);
          await pause(500);
          const chat = await send("Page.captureScreenshot", { format: "png" });
          fs.writeFileSync(path.resolve(`.tmp-browser-check/assistant-${width}-${theme}-${language}.png`), Buffer.from(chat.data, "base64"));
          await evaluate("document.getElementById('chatClear').click(); document.getElementById('chatClose').click()");
        }
        const { cssContentSize } = await send("Page.getLayoutMetrics");
        const shot = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: 0, y: 0, width: cssContentSize.width, height: cssContentSize.height, scale: 1 } });
        fs.writeFileSync(path.resolve(`.tmp-browser-check/${page}-${width}-${theme}-${language}.png`), Buffer.from(shot.data, "base64"));
      }
    }
    assert.deepEqual(exceptions, []);
    console.log(JSON.stringify({ passed: true, chartLoaded, screenshots: ".tmp-browser-check" }));
  } finally {
    await send("Page.close");
    socket.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
