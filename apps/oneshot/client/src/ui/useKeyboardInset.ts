import { useEffect } from "react";

/* The on-screen keyboard covers the bottom of the page without resizing the
   layout (iOS always, Android Chrome by default), so a sheet pinned to the
   bottom or the button under a field ends up behind it.
   - `--kb-inset` on <html> = how much of the bottom the keyboard covers
     (0 when it is closed); bottom sheets lift by it.
   - when a text field takes focus (or the keyboard finishes opening) the page
     scrolls so the field AND the action that follows it are both visible. */

const isTextField = (el: Element | null): el is HTMLElement =>
  el instanceof HTMLTextAreaElement ||
  (el instanceof HTMLInputElement && !["checkbox", "radio", "button", "submit", "range"].includes(el.type));

/** the action a field leads to: the next real button after it in its form
 * (home: nickname → create, code → join), or the one marked data-kb-keep */
const actionFor = (field: HTMLElement): HTMLElement | null => {
  const scope = field.closest<HTMLElement>("[data-kb-scope], form");
  if (!scope) return null;
  const marked = scope.querySelector<HTMLElement>("[data-kb-keep]");
  if (marked) return marked;
  const buttons = scope.querySelectorAll<HTMLElement>('button:not([hidden]):not([role="radio"]):not([tabindex="-1"])');
  for (const button of buttons) {
    if (field.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING) return button;
  }
  return null;
};

/** nearest ancestor that scrolls on its own (a sheet body), else null = the page */
const scrollBox = (el: HTMLElement): HTMLElement | null => {
  for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY;
    if ((overflow === "auto" || overflow === "scroll") && node.scrollHeight > node.clientHeight + 1) return node;
  }
  return null;
};

const MARGIN = 12;

export const keepFieldVisible = (): void => {
  const field = document.activeElement;
  if (!isTextField(field)) return;
  const vv = window.visualViewport;
  const top = vv?.offsetTop ?? 0;
  const bottom = top + (vv?.height ?? window.innerHeight);
  const fieldRect = field.getBoundingClientRect();
  const action = actionFor(field);
  const actionRect = action?.getBoundingClientRect();
  // the lowest thing that has to stay in view — but never push the field itself off the top
  let low = fieldRect.bottom;
  if (actionRect && actionRect.bottom > low && actionRect.bottom - fieldRect.top <= bottom - top - MARGIN * 2) {
    low = actionRect.bottom;
  }
  const over = low + MARGIN - bottom;
  const box = scrollBox(field);
  if (over > 0) {
    if (box && (!action || box.contains(action))) box.scrollBy({ top: over });
    else window.scrollBy({ top: over });
  } else if (fieldRect.top < top + MARGIN) {
    const up = fieldRect.top - top - MARGIN;
    if (box) box.scrollBy({ top: up });
    else window.scrollBy({ top: up });
  }
};

export const useKeyboardInset = (): void => {
  useEffect(() => {
    const vv = window.visualViewport;
    const root = document.documentElement;
    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        // pinch-zoom also shrinks the visual viewport: only a keyboard-sized
        // gap under an unzoomed page with a field in focus counts
        const gap = vv ? window.innerHeight - vv.height - vv.offsetTop : 0;
        const open = !!vv && vv.scale < 1.05 && gap > 120 && isTextField(document.activeElement);
        root.style.setProperty("--kb-inset", open ? `${Math.round(gap)}px` : "0px");
        keepFieldVisible();
      });
    };
    const onFocus = () => {
      update();
      // the keyboard animates in after focus; look again once it has settled
      window.setTimeout(update, 350);
    };
    document.addEventListener("focusin", onFocus);
    document.addEventListener("focusout", update);
    vv?.addEventListener("resize", update);
    vv?.addEventListener("scroll", update);
    window.addEventListener("resize", update);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("focusin", onFocus);
      document.removeEventListener("focusout", update);
      vv?.removeEventListener("resize", update);
      vv?.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, []);
};
