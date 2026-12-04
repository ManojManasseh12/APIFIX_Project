/**
 * Light / dark theme, stored per browser.
 *
 * The choice is "system", "light" or "dark". "system" follows the OS and
 * keeps following it while the page is open; the resolved value is written to
 * `<html data-theme="...">`, which is what index.css keys every dark override
 * off. index.html has a tiny copy of the resolution logic so the correct
 * theme is painted on the very first frame (no white flash).
 */

export type ThemeChoice = "system" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";

export const THEME_STORAGE_KEY = "apifix.theme";

const DARK_QUERY = "(prefers-color-scheme: dark)";
const DARK_CHROME = "#070d19";
const LIGHT_CHROME = "#f5f7fb";

function isChoice(value: unknown): value is ThemeChoice {
  return value === "system" || value === "light" || value === "dark";
}

/** The saved choice, or "system" when nothing valid is stored. */
export function readThemeChoice(): ThemeChoice {
  try {
    const raw = localStorage.getItem(THEME_STORAGE_KEY);
    if (isChoice(raw)) return raw;
  } catch {
    // Private mode / storage disabled — fall back to the OS setting.
  }
  return "system";
}

/** Turn a choice into the theme that should actually be painted. */
export function resolveTheme(choice: ThemeChoice): ResolvedTheme {
  if (choice === "light" || choice === "dark") return choice;
  try {
    return window.matchMedia(DARK_QUERY).matches ? "dark" : "light";
  } catch {
    return "light";
  }
}

/** Paint the theme and keep the mobile browser chrome in sync. */
export function applyTheme(choice: ThemeChoice): ResolvedTheme {
  const resolved = resolveTheme(choice);
  const root = document.documentElement;
  root.dataset.theme = resolved;
  root.style.colorScheme = resolved;

  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute("content", resolved === "dark" ? DARK_CHROME : LIGHT_CHROME);
  }
  return resolved;
}

/** Save the choice, then paint it. */
export function writeThemeChoice(choice: ThemeChoice): ResolvedTheme {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, choice);
  } catch {
    // The choice still applies to this page even if it cannot be saved.
  }
  return applyTheme(choice);
}

/**
 * Apply the saved choice and keep "system" live. Returns a cleanup function.
 * Called once from main.tsx; the inline index.html script has already painted
 * the first frame by the time this runs.
 */
export function initTheme(): () => void {
  applyTheme(readThemeChoice());

  const media = window.matchMedia(DARK_QUERY);
  const onSystemChange = () => {
    if (readThemeChoice() === "system") applyTheme("system");
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key === THEME_STORAGE_KEY) applyTheme(readThemeChoice());
  };

  media.addEventListener("change", onSystemChange);
  window.addEventListener("storage", onStorage);

  return () => {
    media.removeEventListener("change", onSystemChange);
    window.removeEventListener("storage", onStorage);
  };
}
