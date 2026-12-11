import { useEffect } from "react";
import { create } from "zustand";

/* "Keep screen on" during a game (Screen Wake Lock API). The preference is
   on by default; the settings row is hidden where the API does not exist. */
const KEY = "oneshot.wake";

export const wakeLockSupported = (): boolean =>
  typeof navigator !== "undefined" && "wakeLock" in navigator;

type WakePref = { on: boolean; setOn: (on: boolean) => void };

export const useWakePref = create<WakePref>((set) => ({
  on: globalThis.localStorage?.getItem(KEY) !== "off",
  setOn: (on) => {
    globalThis.localStorage?.setItem(KEY, on ? "on" : "off");
    set({ on });
  },
}));

type Sentinel = { release: () => Promise<void> };

/** hold a wake lock while `active` and the preference is on; re-acquire on return to the tab */
export const useWakeLock = (active: boolean): void => {
  const on = useWakePref((s) => s.on);
  useEffect(() => {
    if (!active || !on || !wakeLockSupported()) return;
    let sentinel: Sentinel | null = null;
    let cancelled = false;
    const acquire = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const lock = (await (
          navigator as Navigator & { wakeLock: { request: (type: "screen") => Promise<Sentinel> } }
        ).wakeLock.request("screen"));
        if (cancelled) void lock.release();
        else sentinel = lock;
      } catch {
        /* denied (battery saver, etc.) — the screen simply follows the system */
      }
    };
    const onVisible = () => void acquire();
    onVisible();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisible);
      void sentinel?.release().catch(() => undefined);
    };
  }, [active, on]);
};
