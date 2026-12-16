import type { LoopOptions } from "@oneshot/shared";
import { defaultLoopOptions, sanitizeLoopOptions } from "@oneshot/shared";

/* The host's loop options, remembered on this device (they travel with
   room:selectGame; the lobby card edits them). */
const STORAGE_KEY = "oneshot.loop.options";

export const loadLoopOptions = (): LoopOptions => {
  try {
    const saved = globalThis.localStorage?.getItem(STORAGE_KEY);
    return sanitizeLoopOptions(saved ? JSON.parse(saved) : null);
  } catch {
    return { ...defaultLoopOptions };
  }
};

export const saveLoopOptions = (options: LoopOptions): void => {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(options));
  } catch {
    /* private mode: the choice just is not remembered */
  }
};
