/* Copy with a way out. `navigator.clipboard` is missing on insecure origins
   and rejects in in-app browsers / without focus or permission; an unhandled
   rejection there used to leave the button looking dead. */

export type CopyDeps = {
  /** async Clipboard API (undefined where the browser has none) */
  write?: (text: string) => Promise<void>;
  /** hidden-textarea + execCommand path; false when it did not copy */
  legacy: (text: string) => boolean;
};

const legacyCopy = (text: string): boolean => {
  if (typeof document === "undefined") return false;
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  area.style.pointerEvents = "none";
  document.body.appendChild(area);
  try {
    area.select();
    area.setSelectionRange(0, text.length);
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    area.remove();
  }
};

const browserDeps = (): CopyDeps => {
  const clipboard = typeof navigator === "undefined" ? undefined : (navigator.clipboard as Clipboard | undefined);
  return {
    write: clipboard?.writeText ? (text) => clipboard.writeText(text) : undefined,
    legacy: legacyCopy,
  };
};

/** true when the text reached the clipboard. Never rejects. */
export const copyText = async (text: string, deps: CopyDeps = browserDeps()): Promise<boolean> => {
  if (deps.write) {
    try {
      await deps.write(text);
      return true;
    } catch {
      // fall through to the legacy path
    }
  }
  try {
    return deps.legacy(text);
  } catch {
    return false;
  }
};

/** Last resort when nothing could copy: select the text where it is shown, so
    the OS copy gesture is one step away. Returns whether something was selected. */
export const selectShownText = (text: string, selector = ".room-code"): boolean => {
  if (typeof document === "undefined") return false;
  const shown = [...document.querySelectorAll<HTMLElement>(selector)].find((el) => el.textContent?.trim() === text);
  const selection = window.getSelection();
  if (!shown || !selection) return false;
  const range = document.createRange();
  range.selectNodeContents(shown);
  selection.removeAllRanges();
  selection.addRange(range);
  return true;
};
