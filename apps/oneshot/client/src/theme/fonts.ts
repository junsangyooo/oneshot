import type { ThemeId } from "./index";

/* Body and numeral faces differ per theme (pop: Gothic A1 + Archivo Black,
   arcade: IBM Plex Sans KR + Press Start 2P), and each Korean face is ~100
   @font-face slices per weight. Only the theme on screen gets its stylesheet;
   the display face (Do Hyeon) is shared and ships with the main CSS.

   In a production build the active theme's stylesheet is already linked from
   <head> by the boot script (vite.config.ts `themeFontBoot`) before anything
   paints; the import below then finds that <link> and adds nothing. In dev,
   and for the theme that is not active, it is what loads the stylesheet. */
const LOADERS: Record<ThemeId, () => Promise<unknown>> = {
  pop: () => import("./fonts.pop"),
  arcade: () => import("./fonts.arcade"),
};

export const loadThemeFonts = (theme: ThemeId): void => {
  void LOADERS[theme]().catch(() => {
    /* offline / chunk gone after a deploy: the system fallback face stays */
  });
};
