const UI = (() => {
  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (character) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;",
    }[character]));
  }

  function setMessage(target, text = "", type = "success") {
    const element = typeof target === "string" ? document.getElementById(target) : target;
    if (!element) return;
    element.innerHTML = text ? `<div class="message ${type}" role="alert">${escapeHtml(text)}</div>` : "";
  }

  const locale = () => (I18n.language() === "vi" ? "vi-VN" : "en-US");

  function formatNumber(value, digits = 2) {
    return new Intl.NumberFormat(locale(), { maximumFractionDigits: digits }).format(value);
  }

  /* 12,500 stays as it is; 1,250,000 becomes 1.3M, so tiles and axes stay readable. */
  function formatCompact(value) {
    if (Math.abs(value) < 100000) return formatNumber(value, Math.abs(value) < 100 ? 2 : 0);
    return new Intl.NumberFormat(locale(), { notation: "compact", maximumFractionDigits: 1 }).format(value);
  }

  function formatPercent(value) {
    return `${value > 0 ? "+" : ""}${formatNumber(value, 1)}%`;
  }

  const DATE_STYLES = {
    short: { day: "numeric", month: "short" }, month: { month: "short", year: "numeric" },
    medium: { day: "numeric", month: "short", year: "numeric" }, long: { weekday: "short", day: "numeric", month: "short", year: "numeric" },
  };

  /* Calendar dates (YYYY-MM-DD) have no time zone; formatting in UTC keeps the day unchanged. */
  function formatDate(value, style = "medium") {
    const date = new Date(`${value}T00:00:00Z`);
    return Number.isNaN(date.getTime()) ? String(value) : new Intl.DateTimeFormat(locale(), { ...DATE_STYLES[style], timeZone: "UTC" }).format(date);
  }

  function formatWhen(value) {
    return new Intl.DateTimeFormat(locale(), { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
  }

  function icon(name) {
    return `<svg class="icon" aria-hidden="true"><use href="img/icons.svg#${name}"></use></svg>`;
  }

  /* Short confirmation in the corner, for actions whose result is already visible on the page. */
  function toast(text, type = "success") {
    let region = document.getElementById("toasts");
    if (!region) {
      region = document.createElement("div");
      region.id = "toasts";
      region.setAttribute("role", "status");
      document.body.append(region);
    }
    const item = document.createElement("div");
    item.className = `toast ${type}`;
    item.innerHTML = `${icon(type === "error" ? "alert" : "check")}<span>${escapeHtml(text)}</span>`;
    region.append(item);
    window.setTimeout(() => item.remove(), type === "error" ? 7000 : 3500);
  }

  /* Replaces window.confirm(): resolves to true only when the user presses the action button. */
  function confirm({ title, text, action }) {
    return new Promise((resolve) => {
      const dialog = document.createElement("dialog");
      dialog.className = "confirm-dialog";
      dialog.setAttribute("aria-labelledby", "confirmTitle");
      dialog.innerHTML = `<form method="dialog"><h2 id="confirmTitle">${escapeHtml(title)}</h2><p class="muted">${escapeHtml(text)}</p>
        <div class="dialog-actions"><button class="button-secondary" value="cancel" autofocus>${escapeHtml(I18n.t("account.cancel"))}</button><button class="button-danger" value="ok">${escapeHtml(action)}</button></div></form>`;
      dialog.addEventListener("close", () => {
        dialog.remove();
        resolve(dialog.returnValue === "ok");
      });
      document.body.append(dialog);
      dialog.showModal();
    });
  }

  function download(blob, name) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /* Tabs: buttons with aria-controls inside [role=tablist]; arrow keys move between them. */
  function initialiseTabs(root = document) {
    root.querySelectorAll('[role="tablist"]').forEach((list) => {
      const tabs = [...list.querySelectorAll('[role="tab"]')];
      const select = (tab, focus = false) => {
        tabs.forEach((item) => {
          const active = item === tab;
          item.setAttribute("aria-selected", String(active));
          item.tabIndex = active ? 0 : -1;
          document.getElementById(item.getAttribute("aria-controls")).hidden = !active;
        });
        if (focus) tab.focus();
      };
      list.addEventListener("click", (event) => {
        const tab = event.target.closest('[role="tab"]');
        if (tab) select(tab);
      });
      list.addEventListener("keydown", (event) => {
        const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
        if (!step) return;
        event.preventDefault();
        select(tabs[(tabs.indexOf(document.activeElement) + step + tabs.length) % tabs.length], true);
      });
      select(tabs.find((tab) => tab.getAttribute("aria-selected") === "true") || tabs[0]);
    });
  }

  // ---------- header ----------
  /* Only a problem is worth showing: the badge stays hidden while the server answers. */
  async function checkApiStatus() {
    const element = document.getElementById("apiStatus");
    if (!element) return;
    try {
      await Api.health();
      element.hidden = true;
    } catch {
      element.textContent = I18n.t("status.offline");
      element.hidden = false;
    }
  }

  function renderUser() {
    const button = document.getElementById("accountButton");
    const account = Auth.user();
    if (!button || !account) return;
    const name = account.display_name || account.email;
    button.innerHTML = account.avatar ? `<img src="${escapeHtml(account.avatar)}" alt="">` : escapeHtml(name.trim().charAt(0).toUpperCase());
    button.title = `${I18n.t("auth.signedInAs", { name })}${account.role === "admin" ? ` · ${I18n.t("auth.admin")}` : ""}`;
    button.setAttribute("aria-label", `${I18n.t("account.open")}: ${name}`);
  }

  async function refreshUser() {
    try {
      // Also confirms the token is still valid; a 401 sends the user to the login page.
      Auth.setUser(await Api.me());
      renderUser();
    } catch {
      // Offline: keep the stored name; the API status badge already reports the problem.
    }
  }

  function renderDatasetPicker(library) {
    const select = document.getElementById("datasetSelect");
    if (!select) return;
    const activeId = AppState.read().activeDatasetId;
    select.innerHTML = library.map((dataset) => `<option value="${escapeHtml(dataset.id)}" ${String(dataset.id) === String(activeId) ? "selected" : ""}>${escapeHtml(dataset.filename)} · ${escapeHtml(I18n.t("common.rows", { count: formatNumber(dataset.rows) }))}</option>`).join("");
    select.closest(".dataset-picker").hidden = library.length === 0;
  }

  /* Loads the list of datasets and makes sure one is open (the newest by default). */
  async function loadLibrary() {
    const library = await Api.listDatasets();
    const { activeDatasetId } = AppState.read();
    // A dataset deleted elsewhere (another tab or teammate) must not stay active here.
    if (activeDatasetId !== null && library.length < 100 && !library.some((dataset) => String(dataset.id) === String(activeDatasetId))) AppState.clear();
    if (!AppState.activeDataset() && library.length) await AppState.load(library[0].id);
    renderDatasetPicker(library);
    return library;
  }

  function bindDatasetPicker() {
    document.getElementById("datasetSelect")?.addEventListener("change", async (event) => {
      event.target.disabled = true;
      try {
        await AppState.load(event.target.value);
        window.location.assign(window.location.pathname); // the old page address may hold filters of the other dataset
      } catch (error) {
        toast(error.message, "error");
        event.target.disabled = false;
      }
    });
  }

  /* Returns false (and redirects to the login page) when nobody is logged in. */
  function initialiseShell(activePage) {
    if (!Auth.requireLogin()) return false;
    document.querySelectorAll("[data-page]").forEach((link) => {
      const isActive = link.dataset.page === activePage;
      link.classList.toggle("active", isActive);
      if (isActive) link.setAttribute("aria-current", "page");
    });
    bindDatasetPicker();
    initialiseTabs();
    renderUser();
    checkApiStatus();
    refreshUser();
    return true;
  }

  /* Start of an analysis page: true when a dataset is open, otherwise shows the first-run panel. */
  async function openWorkspace(activePage, rootId) {
    if (!initialiseShell(activePage)) return false;
    try {
      await loadLibrary();
    } catch (error) {
      toast(error.message, "error");
    }
    if (AppState.activeDataset()) return true;
    showFirstRun(rootId);
    return false;
  }

  function showFirstRun(rootId) {
    const root = document.getElementById(rootId);
    root.innerHTML = `<section class="empty-state">${icon("overview")}<h1>${escapeHtml(I18n.t("empty.title"))}</h1><p>${escapeHtml(I18n.t("empty.body"))}</p>
      <div class="empty-actions"><button id="useSample" type="button">${icon("play")}${escapeHtml(I18n.t("data.useSample"))}</button><a class="button-link button-secondary" href="index.html">${icon("upload")}${escapeHtml(I18n.t("data.upload"))}</a></div></section>`;
    document.getElementById("useSample").addEventListener("click", (event) => useSample(event.currentTarget));
  }

  async function useSample(button) {
    button.disabled = true;
    try {
      await AppState.createSample();
      window.location.assign("overview.html");
    } catch (error) {
      toast(error.message, "error");
      button.disabled = false;
    }
  }

  function isRequiredValueMissing(control) {
    if (control.type === "file") return control.files.length === 0;
    if (control.type === "checkbox" || control.type === "radio") return !control.checked;
    return control.value.trim() === "";
  }

  function setRequiredError(control, missing) {
    const error = document.getElementById(control.dataset.requiredErrorId);
    if (!error) return;
    error.hidden = !missing;
    error.textContent = missing ? I18n.t("validation.required") : "";
    if (missing) {
      control.setAttribute("aria-invalid", "true");
    } else {
      control.removeAttribute("aria-invalid");
    }
  }

  function initializeRequiredFields(root = document) {
    root.querySelectorAll("form").forEach((form) => {
      if (form.dataset.requiredValidationInitialized) return;
      form.dataset.requiredValidationInitialized = "true";
      form.dataset.nativeValidation = String(!form.noValidate);
      form.noValidate = true;

      const requiredControls = Array.from(form.querySelectorAll("input[required], select[required], textarea[required]"));
      requiredControls.forEach((control, index) => {
        const label = control.labels?.[0] || control.closest("label");
        if (label && !label.querySelector(".required-indicator")) {
          const labelText = label.querySelector(":scope > span") || label;
          const indicator = document.createElement("span");
          indicator.className = "required-indicator";
          indicator.setAttribute("aria-hidden", "true");
          indicator.textContent = "*";
          labelText.append(indicator);
        }

        const error = document.createElement("span");
        error.className = "field-error";
        error.id = `${control.id || `required-field-${index}`}-required-error`;
        error.hidden = true;
        error.setAttribute("role", "alert");
        control.dataset.requiredErrorId = error.id;
        if (control.type === "file" && label?.classList.contains("file-picker")) {
          label.after(error);
        } else {
          control.after(error);
        }
        const descriptions = (control.getAttribute("aria-describedby") || "").split(/\s+/).filter(Boolean);
        if (!descriptions.includes(error.id)) descriptions.push(error.id);
        control.setAttribute("aria-describedby", descriptions.join(" "));

        ["input", "change"].forEach((eventName) => {
          control.addEventListener(eventName, () => {
            if (!isRequiredValueMissing(control)) setRequiredError(control, false);
          });
        });
      });

      form.addEventListener("submit", (event) => {
        const missing = requiredControls.filter(isRequiredValueMissing);
        requiredControls.forEach((control) => setRequiredError(control, missing.includes(control)));
        if (missing.length) {
          event.preventDefault();
          event.stopImmediatePropagation();
          missing[0].focus();
          return;
        }

        if (form.dataset.nativeValidation === "true") {
          const invalidControl = Array.from(form.elements).find((control) => control.willValidate && !control.validity.valid);
          if (invalidControl) {
            event.preventDefault();
            event.stopImmediatePropagation();
            invalidControl.reportValidity();
          }
        }
      }, true);

      form.addEventListener("reset", () => {
        window.setTimeout(() => requiredControls.forEach((control) => setRequiredError(control, false)));
      });
    });
  }

  window.addEventListener("DOMContentLoaded", () => initializeRequiredFields());

  return {
    escapeHtml, setMessage, formatNumber, formatCompact, formatPercent, formatDate, formatWhen, icon, toast, confirm, download,
    initialiseTabs, checkApiStatus, renderUser, renderDatasetPicker, loadLibrary, initialiseShell, openWorkspace, useSample, initializeRequiredFields,
  };
})();
