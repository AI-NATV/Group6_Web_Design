const DataWorkspace = (() => {
  const ROWS_PER_PAGE = 20;
  // Mirrors the server default (MAX_FILE_SIZE_BYTES). The server still re-validates every upload.
  const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024;
  let currentPage = 1;
  let library = [];

  function datasetState() {
    return AppState.read();
  }

  function renderWorkspace() {
    const state = datasetState();
    UI.renderDatasetPicker(library);
    const hasDataset = Boolean(state.dataset);
    document.getElementById("datasetWorkspace").hidden = !hasDataset;
    if (!hasDataset) return;
    document.getElementById("datasetName").textContent = state.dataset.filename;
    document.getElementById("datasetShape").textContent = I18n.t("data.shape", {
      rows: UI.formatNumber(state.dataset.rows), columns: UI.formatNumber(state.dataset.columns.length),
    });
    renderPreview(state.dataset);
    renderSemanticReview(state.dataset, state.semanticModel);
    renderQualityReport(state.dataset);
  }

  async function refreshLibrary() {
    try {
      library = await UI.loadLibrary();
    } catch (error) {
      library = [];
      UI.setMessage("uploadMessage", I18n.t("data.libraryError", { error: error.message }), "error");
    }
  }

  function renderPreview(dataset) {
    const pageCount = Math.max(1, Math.ceil(dataset.data.length / ROWS_PER_PAGE));
    currentPage = Math.min(Math.max(currentPage, 1), pageCount);
    const start = (currentPage - 1) * ROWS_PER_PAGE;
    const rows = (dataset.rawData || dataset.data).slice(start, start + ROWS_PER_PAGE);
    const caption = I18n.t("data.previewCaption", {
      start: UI.formatNumber(rows.length ? start + 1 : 0),
      end: UI.formatNumber(start + rows.length),
      total: UI.formatNumber(dataset.data.length),
    });
    const headers = dataset.columns.map((column) => `<th scope="col">${UI.escapeHtml(column)}</th>`).join("");
    const body = rows.map((row) => `<tr>${dataset.columns.map((column) => (
      `<td>${UI.escapeHtml(row[column] ?? "")}</td>`
    )).join("")}</tr>`).join("");

    document.getElementById("datasetTable").innerHTML = `
      <div class="table-scroll"><table><caption>${UI.escapeHtml(caption)}</caption><thead><tr>${headers}</tr></thead><tbody>${body}</tbody></table></div>
      <nav class="pagination" aria-label="${UI.escapeHtml(I18n.t("data.previewTab"))}">
        <button class="button-secondary" type="button" data-preview-page="previous" ${currentPage === 1 ? "disabled" : ""}>${I18n.t("common.previous")}</button>
        <span>${I18n.t("common.page", { current: currentPage, total: pageCount })}</span>
        <button class="button-secondary" type="button" data-preview-page="next" ${currentPage === pageCount ? "disabled" : ""}>${I18n.t("common.next")}</button>
      </nav>`;
  }

  function selectOptions(values, chosen, group) {
    return values.map((value) => (
      `<option value="${UI.escapeHtml(value)}" ${value === chosen ? "selected" : ""}>${UI.escapeHtml(I18n.t(`${group}.${value}`))}</option>`
    )).join("");
  }

  const TYPE_ICONS = { date: "date", number: "number", text: "text", boolean: "check" };

  function renderSemanticReview(dataset, semanticModel) {
    const rows = dataset.columns.map((column) => {
      const model = semanticModel[column] || {};
      const name = UI.escapeHtml(column);
      const example = dataset.data.find((row) => hasValue(row[column]))?.[column] ?? "–";
      const control = (group, values, label) => `<select data-semantic="${group}" data-column="${name}" aria-label="${UI.escapeHtml(`${label}: ${column}`)}">${selectOptions(values, model[group], group)}</select>`;
      const confidence = model.confidence || "low";
      return `<tr><th scope="row">${UI.icon(TYPE_ICONS[model.type] || "text")} ${name}</th><td class="muted">${UI.escapeHtml(example)}</td>
        <td>${control("type", Semantic.TYPES, I18n.t("common.type"))}</td><td>${control("role", Semantic.ROLES, I18n.t("common.role"))}</td>
        <td><span class="badge ${UI.escapeHtml(confidence)}">${UI.escapeHtml(I18n.t(`confidence.${confidence}`))}</span></td></tr>`;
    }).join("");
    const headers = ["common.column", "data.example", "common.type", "common.role", "common.confidence"];
    document.getElementById("semanticTable").innerHTML = `<div class="table-scroll"><table><caption class="sr-only">${UI.escapeHtml(I18n.t("data.columnsTab"))}</caption><thead><tr>${headers.map((key) => `<th scope="col">${UI.escapeHtml(I18n.t(key))}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table></div>`;
  }

  function hasValue(value) {
    return value !== null && value !== undefined && String(value).trim() !== "";
  }

  function duplicateRowCount(dataset) {
    const known = new Set();
    let duplicates = 0;
    dataset.data.forEach((row) => {
      const key = JSON.stringify(dataset.columns.map((column) => row[column] ?? null));
      if (known.has(key)) duplicates += 1;
      else known.add(key);
    });
    return duplicates;
  }

  function renderQualityReport(dataset) {
    const missing = dataset.data.reduce((total, row) => (
      total + dataset.columns.filter((column) => !hasValue(row[column])).length
    ), 0);
    const duplicates = duplicateRowCount(dataset);
    const cells = Math.max(1, dataset.data.length * dataset.columns.length);
    // Share of cells that are filled in and not part of a repeated row.
    const score = Math.floor(100 * Math.max(0, 1 - (missing + duplicates * dataset.columns.length) / cells));
    const issues = (missing ? 1 : 0) + (duplicates ? 1 : 0);
    const badge = document.getElementById("qualityCount");
    badge.hidden = issues === 0;
    badge.textContent = issues;
    const line = (count, label, action, button) => `<li><span class="${count ? "is-warn" : "is-good"}">${UI.icon(count ? "alert" : "check")}<span><strong>${UI.formatNumber(count)}</strong> ${UI.escapeHtml(I18n.t(label))}</span></span>${count ? `<button class="button-secondary" type="button" data-clean="${action}">${UI.escapeHtml(I18n.t(button))}</button>` : ""}</li>`;
    const converted = Object.entries(dataset.profiles || {})
      .filter(([, profile]) => profile.normalized_count || profile.invalid_count)
      .map(([column, profile]) => [column, I18n.t(`format.${profile.detected_type}`), profile.normalized_count || 0, profile.invalid_count || 0]);
    const headers = ["common.column", "data.format", "data.converted", "data.unreadable"].map((key) => I18n.t(key));
    document.getElementById("qualityReport").innerHTML = `
      <div class="quality"><div class="quality-score"><strong>${score}%</strong><span class="muted small">${UI.escapeHtml(I18n.t("data.score"))}</span><div class="meter"><i style="width:${score}%"></i></div></div>
      <ul class="quality-list">${line(missing, "data.missingCells", "missing", "data.removeMissing")}${line(duplicates, "data.duplicateRows", "duplicates", "data.removeDuplicates")}</ul></div>
      ${converted.length ? `<details class="chart-table"><summary>${UI.escapeHtml(I18n.t("data.importTransformations"))}</summary>${Charts.tableHtml({ headers, rows: converted }, I18n.t("data.transformIntro"))}</details>` : ""}
      <div id="qualityMessage"></div>`;
  }

  async function saveCleanedRows(rows, messageKey) {
    const removed = datasetState().dataset.data.length - rows.length;
    if (!rows.length) {
      UI.toast(I18n.t("data.wouldRemoveAll"), "error");
      return;
    }
    const agreed = await UI.confirm({ title: I18n.t("data.cleanTitle", { count: UI.formatNumber(removed) }), text: I18n.t("data.cleanText"), action: I18n.t("data.cleanAction") });
    if (!agreed) return;
    document.querySelectorAll("[data-clean]").forEach((button) => { button.disabled = true; });
    try {
      await AppState.replaceRows(rows);
    } catch (error) {
      renderWorkspace();
      UI.setMessage("qualityMessage", I18n.t("data.saveError", { error: error.message }), "error");
      return;
    }
    currentPage = 1;
    renderWorkspace();
    UI.toast(I18n.t(messageKey, { count: UI.formatNumber(removed) }));
  }

  function removeDuplicates() {
    const { dataset } = datasetState();
    const known = new Set();
    const rows = dataset.data.filter((row) => {
      const key = JSON.stringify(dataset.columns.map((column) => row[column] ?? null));
      if (known.has(key)) return false;
      known.add(key);
      return true;
    });
    return saveCleanedRows(rows, "data.removedDuplicates");
  }

  function removeRowsWithMissingValues() {
    const { dataset } = datasetState();
    const rows = dataset.data.filter((row) => dataset.columns.every((column) => hasValue(row[column])));
    return saveCleanedRows(rows, "data.removedMissing");
  }

  function fileError(file) {
    if (!file) return I18n.t("data.chooseFile");
    if (!file.name.toLowerCase().endsWith(".csv")) return I18n.t("data.notCsv");
    if (file.size === 0) return I18n.t("data.emptyFile");
    if (file.size > MAX_FILE_SIZE_BYTES) {
      const toMegabytes = (bytes) => UI.formatNumber(bytes / (1024 * 1024));
      return I18n.t("data.tooLarge", { size: toMegabytes(file.size), max: toMegabytes(MAX_FILE_SIZE_BYTES) });
    }
    return "";
  }

  /* Choosing or dropping a file uploads it at once: there is nothing else to decide first. */
  async function upload(file) {
    const error = fileError(file);
    if (error) {
      UI.setMessage("uploadMessage", error, "error");
      return;
    }
    const input = document.getElementById("fileInput");
    input.disabled = true;
    UI.setMessage("uploadMessage", I18n.t("data.analysing"), "info");
    try {
      await AppState.create(file);
      await refreshLibrary();
      currentPage = 1;
      renderWorkspace();
      UI.setMessage("uploadMessage", "");
      UI.toast(I18n.t("data.saved"));
    } catch (error_) {
      UI.setMessage("uploadMessage", error_.message || I18n.t("data.uploadError"), "error");
    } finally {
      input.disabled = false;
      input.value = ""; // the same file can be chosen again
    }
  }

  function bindUpload() {
    const zone = document.getElementById("dropzone");
    document.getElementById("fileInput").addEventListener("change", (event) => upload(event.target.files?.[0]));
    ["dragenter", "dragover"].forEach((name) => zone.addEventListener(name, (event) => {
      event.preventDefault();
      zone.classList.add("drag-over");
    }));
    zone.addEventListener("dragleave", (event) => {
      if (!zone.contains(event.relatedTarget)) zone.classList.remove("drag-over");
    });
    zone.addEventListener("drop", (event) => {
      event.preventDefault();
      zone.classList.remove("drag-over");
      if (event.dataTransfer.files.length) upload(event.dataTransfer.files[0]);
    });
    document.getElementById("sampleButton").addEventListener("click", (event) => UI.useSample(event.currentTarget));
  }

  function bindEvents() {
    bindUpload();
    document.getElementById("deleteDataset").addEventListener("click", async () => {
      const { dataset } = datasetState();
      const agreed = await UI.confirm({ title: I18n.t("data.deleteDataset"), text: I18n.t("data.confirmDelete", { name: dataset.filename }), action: I18n.t("data.deleteDataset") });
      if (!agreed) return;
      try {
        await AppState.deleteDataset(dataset.id);
        await refreshLibrary();
        currentPage = 1;
        UI.toast(I18n.t("data.deleted", { name: dataset.filename }));
      } catch (error) {
        UI.toast(error.message, "error");
      }
      renderWorkspace();
    });
    document.getElementById("datasetTable").addEventListener("click", (event) => {
      const button = event.target.closest("[data-preview-page]");
      if (!button) return;
      currentPage += button.dataset.previewPage === "next" ? 1 : -1;
      renderPreview(datasetState().dataset);
    });
    document.getElementById("semanticTable").addEventListener("change", async (event) => {
      const select = event.target.closest("[data-semantic]");
      if (!select) return;
      select.disabled = true;
      try {
        await AppState.updateSemantic(select.dataset.column, select.dataset.semantic, select.value);
        UI.setMessage("semanticMessage", "");
      } catch (error) {
        // Re-rendering below restores the last saved value.
        UI.setMessage("semanticMessage", I18n.t("data.saveError", { error: error.message }), "error");
      }
      renderSemanticReview(datasetState().dataset, datasetState().semanticModel);
    });
    document.getElementById("qualityReport").addEventListener("click", (event) => {
      const button = event.target.closest("[data-clean]");
      if (!button) return;
      if (button.dataset.clean === "duplicates") removeDuplicates();
      if (button.dataset.clean === "missing") removeRowsWithMissingValues();
    });
  }

  async function initialise() {
    if (!UI.initialiseShell("data")) return;
    bindEvents();
    renderWorkspace();
    await refreshLibrary();
    renderWorkspace();
  }

  return { initialise };
})();

window.addEventListener("DOMContentLoaded", DataWorkspace.initialise);
