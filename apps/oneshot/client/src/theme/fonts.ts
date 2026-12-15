import type { ThemeId } from "./index";

/* Body and numeral faces differ per theme (pop: Gothic A1 + Archivo Black,
   arcade: IBM Plex Sans KR + Press Start 2P), and each Korean face is ~100
   @font-face slices per weight. Only the theme on screen gets its stylesheet;
   the display face (Do Hyeon) is shared and ships with the main CSS.

   In a production build the active theme's regular stylesheet is already
   linked from <head> by the boot script (vite.config.ts `themeFontBoot`)
   before anything paints; the import below then finds that <link> and adds
   nothing. In dev, and for the theme that is not active, it is what loads it.

   The body's bold weight waits until this device is in a room
   (`loadBoldFonts`, from App): the home and join screens show only two bold button labels,
   which the browser draws from the regular face in the meantime. That keeps
   the first visit's font download and the render-blocking font stylesheet at
   about half. */
const REGULAR: Record<ThemeId, () => Promise<unknown>> = {
  pop: () => import("./fonts.pop"),
  arcade: () => import("./fonts.arcade"),
};
const BOLD: Record<ThemeId, () => Promise<unknown>> = {
  pop: () => import("./fonts.pop.bold"),
  arcade: () => import("./fonts.arcade.bold"),
};

let boldWanted = false;
const quiet = (load: Promise<unknown>) =>
  void load.catch(() => {
    /* offline / chunk gone after a deploy: the system fallback face stays */
  });

export const loadThemeFonts = (theme: ThemeId): void => {
  quiet(REGULAR[theme]());
  if (boldWanted) quiet(BOLD[theme]());
};

/** from now on every theme's fonts include the bold weight (called once in a room) */
export const loadBoldFonts = (theme: ThemeId): void => {
  boldWanted = true;
  quiet(BOLD[theme]());
};
