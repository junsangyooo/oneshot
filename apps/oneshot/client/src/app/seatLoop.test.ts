import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JoinResult } from "@oneshot/shared";
import { runSeatLoop } from "./seatLoop";
import type { AttemptOutcome, SeatLoopResult } from "./seatLoop";

const seat: JoinResult = { roomId: "r", roomCode: "ABCD", playerId: "p", reconnectToken: "t" };

/** an attempt the test answers by hand */
const scripted = () => {
  const pending: Array<(outcome: AttemptOutcome) => void> = [];
  let running = 0;
  let maxRunning = 0;
  const attempt = vi.fn(
    () =>
      new Promise<AttemptOutcome>((resolve) => {
        running += 1;
        maxRunning = Math.max(maxRunning, running);
        pending.push((outcome) => {
          running -= 1;
          resolve(outcome);
        });
      }),
  );
  return {
    attempt,
    answer: async (outcome: AttemptOutcome) => {
      pending.shift()!(outcome);
      await vi.advanceTimersByTimeAsync(0);
    },
    get maxRunning() {
      return maxRunning;
    },
    get waiting() {
      return pending.length;
    },
  };
};

const settled = (done: Promise<SeatLoopResult>) => {
  let value: SeatLoopResult | null = null;
  void done.then((result) => {
    value = result;
  });
  return () => value;
};

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("seat loop (boot and relink alike)", () => {
  it("retries a failed attempt every 2 s, one at a time, until seated", async () => {
    const s = scripted();
    const loop = runSeatLoop({ attempt: s.attempt, onLateSeat: vi.fn() }, { giveUpMs: 30_000 });
    const result = settled(loop.done);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.attempt).toHaveBeenCalledTimes(1);
    await s.answer({ kind: "failed" });
    await vi.advanceTimersByTimeAsync(1999);
    expect(s.attempt).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(s.attempt).toHaveBeenCalledTimes(2);
    await s.answer({ kind: "seated", result: seat });
    expect(result()).toEqual({ kind: "seated", result: seat });
    expect(s.maxRunning).toBe(1);
  });

  it("N2: a hung attempt cannot keep the banner up — the loop gives up at 30 s, and a late seat is left quietly", async () => {
    const s = scripted();
    const onLateSeat = vi.fn();
    const loop = runSeatLoop({ attempt: s.attempt, onLateSeat }, { giveUpMs: 30_000 });
    const result = settled(loop.done);
    await vi.advanceTimersByTimeAsync(0);
    // the one attempt never answers…
    await vi.advanceTimersByTimeAsync(29_999);
    expect(result()).toBeNull();
    // …no second attempt was started beside it (never two sockets with one token)
    expect(s.attempt).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(result()).toEqual({ kind: "gaveUp", limited: false });
    // the hung attempt lands after all: handed over to be left, never yields the seat
    await s.answer({ kind: "seated", result: seat });
    expect(onLateSeat).toHaveBeenCalledWith(seat);
    expect(s.attempt).toHaveBeenCalledTimes(1);
  });

  it("N3: a room that is gone stops at once (no 30 s of misses on the address's budget)", async () => {
    const s = scripted();
    const loop = runSeatLoop({ attempt: s.attempt, onLateSeat: vi.fn() }, { giveUpMs: 30_000 });
    const result = settled(loop.done);
    await vi.advanceTimersByTimeAsync(0);
    await s.answer({ kind: "gone" });
    expect(result()).toEqual({ kind: "gone" });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(s.attempt).toHaveBeenCalledTimes(1);
  });

  it("a refusal is final", async () => {
    const s = scripted();
    const loop = runSeatLoop({ attempt: s.attempt, onLateSeat: vi.fn() }, { giveUpMs: 30_000 });
    const result = settled(loop.done);
    await vi.advanceTimersByTimeAsync(0);
    await s.answer({ kind: "refused", code: "SEAT_TAKEN_OVER" });
    expect(result()).toEqual({ kind: "refused", code: "SEAT_TAKEN_OVER" });
  });

  it("N3: 429 backs off (10 s) and, given up while limited, says so (the token is kept)", async () => {
    const s = scripted();
    const loop = runSeatLoop({ attempt: s.attempt, onLateSeat: vi.fn() }, { giveUpMs: 15_000 });
    const result = settled(loop.done);
    await vi.advanceTimersByTimeAsync(0);
    await s.answer({ kind: "limited" });
    await vi.advanceTimersByTimeAsync(9_999);
    expect(s.attempt).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(s.attempt).toHaveBeenCalledTimes(2);
    await s.answer({ kind: "limited" });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(result()).toEqual({ kind: "gaveUp", limited: true });
  });

  it("N6: attempts never overlap across loops — a new loop waits for the old loop's attempt", async () => {
    const s = scripted();
    const first = runSeatLoop({ attempt: s.attempt, onLateSeat: vi.fn() }, { giveUpMs: 30_000 });
    await vi.advanceTimersByTimeAsync(0);
    first.cancel();
    expect(await first.done).toEqual({ kind: "canceled" });
    const onLateSeat = vi.fn();
    const second = runSeatLoop({ attempt: s.attempt, onLateSeat }, { giveUpMs: 30_000 });
    const result = settled(second.done);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.waiting).toBe(1); // only the first loop's attempt is out
    await s.answer({ kind: "failed" });
    expect(s.waiting).toBe(1); // now the second loop's own attempt
    await s.answer({ kind: "seated", result: seat });
    expect(result()).toEqual({ kind: "seated", result: seat });
    expect(s.maxRunning).toBe(1);
    expect(onLateSeat).not.toHaveBeenCalled();
  });
});
