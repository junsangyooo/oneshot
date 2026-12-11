import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACTION_LOCK_MS, createLockWatch } from "./useLockRelease";

describe("optimistic lock release (lost message cannot freeze input)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("releases a lock nobody answered after ACTION_LOCK_MS", () => {
    const release = vi.fn();
    const watch = createLockWatch(release);
    watch.update(true, false);
    vi.advanceTimersByTime(ACTION_LOCK_MS - 1);
    expect(release).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("an answered lock (unlocked in time) never fires, and the next lock gets a full window", () => {
    const release = vi.fn();
    const watch = createLockWatch(release);
    watch.update(true, false);
    vi.advanceTimersByTime(3000);
    watch.update(false, false); // the server answered
    watch.update(true, false); // next action
    vi.advanceTimersByTime(ACTION_LOCK_MS - 1);
    expect(release).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("re-feeding the same locked state does not restart the window", () => {
    const release = vi.fn();
    const watch = createLockWatch(release);
    watch.update(true, false);
    vi.advanceTimersByTime(4000);
    watch.update(true, false);
    vi.advanceTimersByTime(1000);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("releases at once when the link comes back after a drop", () => {
    const release = vi.fn();
    const watch = createLockWatch(release);
    watch.update(true, false);
    watch.update(true, true); // socket dropped with the action in flight
    expect(release).not.toHaveBeenCalled();
    watch.update(true, false); // reconnected
    expect(release).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(ACTION_LOCK_MS * 2);
    expect(release).toHaveBeenCalledTimes(1); // the timer died with the release
  });

  it("a link recovery with nothing locked releases nothing", () => {
    const release = vi.fn();
    const watch = createLockWatch(release);
    watch.update(false, true);
    watch.update(false, false);
    vi.advanceTimersByTime(ACTION_LOCK_MS * 2);
    expect(release).not.toHaveBeenCalled();
  });

  it("dispose cancels a running window", () => {
    const release = vi.fn();
    const watch = createLockWatch(release);
    watch.update(true, false);
    watch.dispose();
    vi.advanceTimersByTime(ACTION_LOCK_MS * 2);
    expect(release).not.toHaveBeenCalled();
  });
});
