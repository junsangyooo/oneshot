import { describe, expect, it } from "vitest";
import { bootReconnectStep, isRateLimited, isRoomGone } from "./joinErrors";

const serverError = (code: number, message: string) => Object.assign(new Error(message), { code });

describe("join errors", () => {
  it("C3: a 429 from the matchmaker or POST /api/rooms is RATE_LIMITED", () => {
    expect(isRateLimited(serverError(429, "RATE_LIMITED"))).toBe(true);
    expect(isRateLimited(serverError(500, "boom"))).toBe(false);
    expect(isRateLimited(null)).toBe(false);
  });

  it("C4: a boot reconnect retries a pre-join drop before giving the token up", () => {
    const drop = new Error("closed before join (1006)");
    expect(bootReconnectStep(drop, 0, 4)).toBe("retry");
    expect(bootReconnectStep(drop, 3, 4)).toBe("retry");
    expect(bootReconnectStep(drop, 4, 4)).toBe("giveUp");
    // the room is gone: no point waiting
    const gone = new Error('no rooms found with provided criteria');
    expect(isRoomGone(gone)).toBe(true);
    expect(bootReconnectStep(gone, 0, 4)).toBe("giveUp");
    // rate limited to the end: the seat token is kept
    expect(bootReconnectStep(serverError(429, "RATE_LIMITED"), 4, 4)).toBe("keep");
  });
});
