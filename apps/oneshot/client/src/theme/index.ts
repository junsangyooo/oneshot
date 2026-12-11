import { create } from "zustand";
import { loadThemeFonts } from "./fonts";

/* =========================================================
   Theme system — the top-level visual identity.
   Two themes share every semantic token name and every
   component; only primitive values and the icon set differ.
   Tokens: design/tokens.generated.css ([data-theme="<id>"]),
   generated from product/project.json by scripts/gen-tokens.mjs.
   Art: /public/themes/<id>/{avatars,games}/.
   ========================================================= */
export const THEMES = ["pop", "arcade"] as const;
export type ThemeId = (typeof THEMES)[number];

/** i18n key of the label shown in the theme picker */
export const THEME_LABEL_KEY: Record<ThemeId, string> = {
  pop: "theme.pop",
  arcade: "theme.arcade",
};

export const isThemeId = (value: string | undefined | null): value is ThemeId =>
  !!value && (THEMES as readonly string[]).includes(value);

/* The previous themes map onto the new ones by lightness: cyber was the dark
   one, cozy the light one. Stored values and other players' themeId may still
   carry the old ids. */
const LEGACY_THEME: Record<string, ThemeId> = { cyber: "arcade", cozy: "pop" };

export const DEFAULT_THEME: ThemeId = "pop";

export const normalizeThemeId = (value: string | undefined | null): ThemeId => {
  if (isThemeId(value)) return value;
  return (value && LEGACY_THEME[value]) || DEFAULT_THEME;
};

const STORAGE_KEY = "oneshot.theme";

const loadTheme = (): ThemeId => {
  const saved = globalThis.localStorage?.getItem(STORAGE_KEY);
  const theme = normalizeThemeId(saved);
  // migrate a stored legacy id (cyber/cozy) in place
  if (saved && saved !== theme) globalThis.localStorage?.setItem(STORAGE_KEY, theme);
  return theme;
};

const THEME_COLOR: Record<ThemeId, string> = { pop: "#E6E0FF", arcade: "#07071A" };

const applyTheme = (theme: ThemeId): void => {
  const doc = globalThis.document;
  if (!doc) return;
  doc.documentElement.dataset.theme = theme;
  loadThemeFonts(theme);
  doc.querySelector('meta[name="theme-color"]')?.setAttribute("content", THEME_COLOR[theme]);
};

type ThemeStore = {
  theme: ThemeId;
  setTheme: (theme: ThemeId) => void;
};

export const useTheme = create<ThemeStore>((set) => ({
  theme: loadTheme(),
  setTheme: (theme) => {
    globalThis.localStorage?.setItem(STORAGE_KEY, theme);
    applyTheme(theme);
    set({ theme });
  },
}));

// apply on first load so there is no unthemed flash
applyTheme(loadTheme());
