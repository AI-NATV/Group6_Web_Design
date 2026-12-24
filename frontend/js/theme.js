/* Theme preference (system, light, dark). Loaded without "defer" in <head>, so
 * the page never flashes the wrong colours. CSS only needs html[data-theme]. */
const Theme = (() => {
  const KEY = "revenue-analytics-theme";
  const ORDER = ["system", "light", "dark"];
  const systemDark = window.matchMedia("(prefers-color-scheme: dark)");

  function choice() {
    try {
      const stored = localStorage.getItem(KEY);
      return ORDER.includes(stored) ? stored : "system";
    } catch {
      return "system";
    }
  }

  function apply(value = choice()) {
    document.documentElement.dataset.theme = value === "system" ? (systemDark.matches ? "dark" : "light") : value;
    // Canvas charts cannot follow CSS variables by themselves; charts.js redraws on this event.
    window.dispatchEvent(new Event("themechange"));
  }

  function next() {
    const value = ORDER[(ORDER.indexOf(choice()) + 1) % ORDER.length];
    try {
      localStorage.setItem(KEY, value);
    } catch {
      // Storage may be blocked; the theme still changes for this page view.
    }
    apply(value);
    return value;
  }

  systemDark.addEventListener("change", () => apply());
  apply();
  return { choice, next };
})();
