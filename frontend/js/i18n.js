/* Translations: the phrases are in js/locales/en.js and vi.js. HTML uses
 * data-i18n, data-i18n-aria-label and data-i18n-alt; scripts call I18n.t(). */
const I18n = (() => {
  const STORAGE_KEY = "revenue-analytics-language";
  const dictionaries = { en: LOCALE_EN, vi: LOCALE_VI };

  function language() {
    let stored = null;
    try {
      stored = localStorage.getItem(STORAGE_KEY);
    } catch {
      // Storage can be blocked; the browser's language decides below.
    }
    if (stored in dictionaries) return stored;
    return navigator.language?.toLowerCase().startsWith("vi") ? "vi" : "en";
  }

  function t(key, variables = {}) {
    const phrase = dictionaries[language()][key] ?? dictionaries.en[key] ?? key;
    return phrase.replace(/\{(\w+)\}/g, (_, name) => String(variables[name] ?? ""));
  }

  function apply(root = document) {
    document.documentElement.lang = language();
    document.title = t(document.body.dataset.pageTitle);
    root.querySelectorAll("[data-i18n]").forEach((element) => { element.textContent = t(element.dataset.i18n); });
    root.querySelectorAll("[data-i18n-aria-label]").forEach((element) => {
      const label = t(element.dataset.i18nAriaLabel);
      element.setAttribute("aria-label", label);
      if (element.matches("button")) element.title = label; // icon buttons explain themselves on hover
    });
    root.querySelectorAll("[data-i18n-alt]").forEach((element) => { element.alt = t(element.dataset.i18nAlt); });
  }

  function initialise() {
    apply();
    const picker = document.getElementById("languageSelect");
    if (!picker) return;
    picker.value = language();
    picker.addEventListener("change", (event) => {
      localStorage.setItem(STORAGE_KEY, event.target.value);
      window.location.reload();
    });
  }

  return { language, t, apply, initialise };
})();

window.addEventListener("DOMContentLoaded", I18n.initialise);
