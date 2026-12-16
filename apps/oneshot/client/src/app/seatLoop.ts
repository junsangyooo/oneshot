import type { ErrorCode, JoinResult } from "@oneshot/shared";

/* The one way back into a seat — at boot (a stored token) and after a drop
   (relink) alike:
   - attempts run strictly one at a time (never two sockets with one token:
     the later one would close the earlier as "taken over");
   - a refusal is the room's verdict, a vanished room is final, both stop at once;
   - a rate limit (429) is no verdict on the seat: keep the token, wait longer;
   - anything else (network, timeout, a drop before room:joined) waits and tries again;
   - the whole thing gives up after `giveUpMs` even when an attempt hangs —
     an attempt that still succeeds after that (or after cancel) is handed to
     `onLateSeat`, which leaves quietly: it must never take the seat from
     whatever came next. */

export type AttemptOutcome =
  | { kind: "seated"; result: JoinResult }
  | { kind: "refused"; code: ErrorCode }
  | { kind: "gone" }
  | { kind: "limited" }
  | { kind: "failed" };

export type SeatLoopResult =
  | { kind: "seated"; result: JoinResult }
  | { kind: "refused"; code: ErrorCode }
  | { kind: "gone" }
  /** gave up; `limited`: the last answer was a rate limit (keep the token) */
  | { kind: "gaveUp"; limited: boolean }
  | { kind: "canceled" };

type TimerHandle = ReturnType<typeof setTimeout>;

export type SeatLoopDeps = {
  /** one join attempt with the token; must settle (it has its own time limits) */
  attempt: () => Promise<AttemptOutcome>;
  /** a seat won after the loop was over: leave it, quietly */
  onLateSeat: (result: JoinResult) => void;
  setTimer?: (run: () => void, ms: number) => TimerHandle;
  clearTimer?: (handle: TimerHandle) => void;
};

export type SeatLoopOptions = {
  giveUpMs: number;
  /** pause after a failed attempt */
  everyMs?: number;
  /** pause after a rate limit */
  limitedMs?: number;
};

export type SeatLoop = { done: Promise<SeatLoopResult>; cancel: () => void; isOver: () => boolean };

export const RELINK_EVERY_MS = 2000;
export const LIMITED_BACKOFF_MS = 10_000;

/* Attempts never overlap — not even across loops (a canceled loop's attempt
   may still be on the wire when the next loop starts). */
let tail: Promise<unknown> = Promise.resolve();
export const exclusive = <T>(run: () => Promise<T>): Promise<T> => {
  const next = tail.then(run, run);
  tail = next.catch(() => undefined);
  return next;
};

export const runSeatLoop = (deps: SeatLoopDeps, options: SeatLoopOptions): SeatLoop => {
  const setTimer = deps.setTimer ?? ((run, ms) => setTimeout(run, ms));
  const clearTimer = deps.clearTimer ?? ((handle) => clearTimeout(handle));
  const everyMs = options.everyMs ?? RELINK_EVERY_MS;
  const limitedMs = options.limitedMs ?? LIMITED_BACKOFF_MS;
  let over = false;
  let lastLimited = false;
  let pause: TimerHandle | null = null;
  let finish!: (result: SeatLoopResult) => void;
  const done = new Promise<SeatLoopResult>((resolve) => {
    finish = (result) => {
      if (over) return;
      over = true;
      clearTimer(giveUp);
      if (pause !== null) clearTimer(pause);
      resolve(result);
    };
  });
  const giveUp = setTimer(() => finish({ kind: "gaveUp", limited: lastLimited }), options.giveUpMs);

  const step = (): void => {
    if (over) return;
    void exclusive(deps.attempt).then(
      (outcome) => land(outcome),
      () => land({ kind: "failed" }),
    );
  };
  const land = (outcome: AttemptOutcome): void => {
    if (over) {
      if (outcome.kind === "seated") deps.onLateSeat(outcome.result);
      return;
    }
    switch (outcome.kind) {
      case "seated":
      case "refused":
      case "gone":
        finish(outcome);
        return;
      case "limited":
        lastLimited = true;
        pause = setTimer(step, limitedMs);
        return;
      case "failed":
        lastLimited = false;
        pause = setTimer(step, everyMs);
        return;
    }
  };

  step();
  return { done, cancel: () => finish({ kind: "canceled" }), isOver: () => over };
};
