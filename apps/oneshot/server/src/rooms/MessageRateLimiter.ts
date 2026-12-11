// Per-connection message budget (token bucket). Generous on purpose — real
// play (sudoku notes, tile drags, fast taps) never comes near it; it only
// stops a socket from flooding the room.
export const MESSAGE_RATE_PER_SECOND = 20;
export const MESSAGE_BURST = 40;
// The snapshot request. A client sends ONE per connection; a few spare for a
// retry. Each reply serializes the whole room, hence the tight budget.
export const HELLO_RATE_PER_SECOND = 1;
export const HELLO_BURST = 3;
const WARN_INTERVAL_MS = 1000;

export type RateVerdict = "allow" | "drop" | "drop_and_warn";

export class MessageRateLimiter {
  private tokens: number;
  private refilledAt: number;
  private warnedAt = Number.NEGATIVE_INFINITY;

  constructor(
    now: number,
    private readonly ratePerSecond = MESSAGE_RATE_PER_SECOND,
    private readonly burst = MESSAGE_BURST,
  ) {
    this.tokens = burst;
    this.refilledAt = now;
  }

  /** Spend one message. Over budget → drop, and say so at most once a second. */
  take(now: number): RateVerdict {
    const elapsed = Math.max(0, now - this.refilledAt);
    this.tokens = Math.min(this.burst, this.tokens + (elapsed / 1000) * this.ratePerSecond);
    this.refilledAt = now;
    if (this.tokens >= 1) {
      this.tokens -= 1;
      return "allow";
    }
    if (now - this.warnedAt >= WARN_INTERVAL_MS) {
      this.warnedAt = now;
      return "drop_and_warn";
    }
    return "drop";
  }
}
