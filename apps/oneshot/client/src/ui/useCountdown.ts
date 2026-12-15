import { useEffect, useReducer } from "react";

/* Clocks that re-render only when what they show changes.

   A countdown shown in whole seconds changes once a second, so it schedules one
   timeout for the next second boundary instead of polling. The value is read
   from the wall clock at render time, so a render caused by something else
   (a new room state) never shows a stale number.

   Put a ticking clock in the smallest component that shows it: whatever calls
   one of these re-renders on every tick. */

const useTick = (): (() => void) => useReducer((n: number) => n + 1, 0)[1];

/* a timeout fires a little after the boundary, never on the wrong side of it */
const SLACK_MS = 4;

/** Seconds remaining until `until` (epoch ms), re-rendering on each whole-second
    boundary. Returns 0 for null/past deadlines. */
export const useCountdown = (until: number | null | undefined): number => {
  const target = until ?? 0;
  const tick = useTick();
  useEffect(() => {
    if (target <= Date.now()) return;
    let timer = 0;
    const schedule = () => {
      const left = target - Date.now();
      if (left <= 0) return;
      // ceil(left / 1000) drops when `left` crosses the next multiple of 1000
      timer = window.setTimeout(() => {
        tick();
        schedule();
      }, (left % 1000 || 1000) + SLACK_MS);
    };
    schedule();
    return () => window.clearTimeout(timer);
  }, [target, tick]);
  return Math.max(0, Math.ceil((target - Date.now()) / 1000));
};

/** Whole seconds since `since` (epoch ms), re-rendering on each boundary; 0 when null. */
export const useElapsedSeconds = (since: number | null | undefined): number => {
  const tick = useTick();
  useEffect(() => {
    if (since == null) return;
    let timer = 0;
    const schedule = () => {
      const passed = Math.max(0, Date.now() - since);
      timer = window.setTimeout(() => {
        tick();
        schedule();
      }, 1000 - (passed % 1000) + SLACK_MS);
    };
    schedule();
    return () => window.clearTimeout(timer);
  }, [since, tick]);
  return since == null ? 0 : Math.max(0, Math.floor((Date.now() - since) / 1000));
};

/** true once the wall clock reaches `at` (epoch ms): one re-render, at that moment.
    false for null. */
export const useReached = (at: number | null | undefined): boolean => {
  const tick = useTick();
  useEffect(() => {
    if (at == null) return;
    const left = at - Date.now();
    if (left <= 0) return;
    const timer = window.setTimeout(tick, left + SLACK_MS);
    return () => window.clearTimeout(timer);
  }, [at, tick]);
  return at != null && Date.now() >= at;
};

/** true while `until` (epoch ms) is at most `windowMs` away and not yet past —
    the "hurry" state of a deadline. Re-renders twice at most: entering and leaving. */
export const useWithin = (until: number | null | undefined, windowMs: number): boolean => {
  const entered = useReached(until == null ? null : until - windowMs);
  const passed = useReached(until);
  return until != null && entered && !passed;
};
