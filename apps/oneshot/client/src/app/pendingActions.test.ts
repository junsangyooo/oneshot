import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACTION_LOCK_MS, createPendingActions } from "./pendingActions";
import type { PendingIds } from "./pendingActions";

describe("pending game actions (sendGameAction locks)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const make = () => {
    let last: PendingIds = {};
    const changes = vi.fn((ids: PendingIds) => {
      last = ids;
    });
    const pending = createPendingActions(changes);
    return { pending, changes, ids: () => last };
  };

  it("an action waits until its answer arrives (ack or refusal)", () => {
    const { pending, ids } = make();
    pending.add("a");
    pending.add("b");
    expect(Object.keys(ids()).sort()).toEqual(["a", "b"]);
    expect(pending.settle("a")).toBe(true);
    expect(Object.keys(ids())).toEqual(["b"]);
  });

  it("a second answer for the same id changes nothing", () => {
    const { pending, changes } = make();
    pending.add("a");
    pending.settle("a");
    const calls = changes.mock.calls.length;
    expect(pending.settle("a")).toBe(false);
    expect(changes.mock.calls.length).toBe(calls);
  });

  it("an action nobody answered settles after ACTION_LOCK_MS", () => {
    const { pending, ids } = make();
    pending.add("a");
    vi.advanceTimersByTime(ACTION_LOCK_MS - 1);
    expect("a" in ids()).toBe(true);
    vi.advanceTimersByTime(1);
    expect("a" in ids()).toBe(false);
  });

  it("an answered action never fires its timeout later", () => {
    const { pending, changes } = make();
    pending.add("a");
    pending.settle("a");
    const calls = changes.mock.calls.length;
    vi.advanceTimersByTime(ACTION_LOCK_MS * 2);
    expect(changes.mock.calls.length).toBe(calls);
  });

  it("clear (link back / room gone) drops everything and its timers", () => {
    const { pending, ids, changes } = make();
    pending.add("a");
    pending.add("b");
    pending.clear();
    expect(ids()).toEqual({});
    const calls = changes.mock.calls.length;
    vi.advanceTimersByTime(ACTION_LOCK_MS);
    expect(changes.mock.calls.length).toBe(calls);
  });

  it("every change hands out a new object (store selectors see it)", () => {
    const { pending, ids } = make();
    pending.add("a");
    const first = ids();
    pending.add("b");
    expect(ids()).not.toBe(first);
  });
});
