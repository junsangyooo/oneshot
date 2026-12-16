import { describe, expect, it } from "vitest";
import { attemptFailure, isRateLimited, isRoomGone } from "./joinErrors";

const serverError = (code: number, message: string) => Object.assign(new Error(message), { code });

describe("join errors", () => {
  it("C3: a 429 from the matchmaker or POST /api/rooms is RATE_LIMITED", () => {
    expect(isRateLimited(serverError(429, "RATE_LIMITED"))).toBe(true);
    expect(isRateLimited(serverError(500, "boom"))).toBe(false);
    expect(isRateLimited(null)).toBe(false);
  });

  it("a failed attempt is the room gone, a rate limit, or nothing to go on", () => {
    expect(isRoomGone(new Error("no rooms found with provided criteria"))).toBe(true);
    expect(attemptFailure(new Error("no rooms found with provided criteria"))).toBe("gone");
    expect(attemptFailure(serverError(429, "RATE_LIMITED"))).toBe("limited");
    expect(attemptFailure(new Error("closed before join (1006)"))).toBe("failed");
    expect(attemptFailure(undefined)).toBe("failed");
  });
});
