import { describe, expect, it } from "vitest";
import { CLOSE_CODES } from "@oneshot/shared";
import { endForCloseCode, refusalFor } from "./closeCodes";

describe("close codes → what the client does", () => {
  it("N1: a server restart, Colyseus' 4000 and a network drop all mean 'get the seat back'", () => {
    expect(endForCloseCode(CLOSE_CODES.serverRestart)).toBe("drop");
    // 4000 = Colyseus' consented close (room.disconnect() on shutdown): was read as a final refusal
    expect(endForCloseCode(4000)).toBe("drop");
    expect(endForCloseCode(1006)).toBe("drop");
    expect(endForCloseCode(4999)).toBe("drop");
  });

  it("the server's own endings are final", () => {
    expect(endForCloseCode(CLOSE_CODES.kicked)).toBe("kicked");
    expect(endForCloseCode(CLOSE_CODES.roomClosed)).toBe("closed");
    expect(endForCloseCode(CLOSE_CODES.left)).toBe("left");
    expect(endForCloseCode(CLOSE_CODES.takenOver)).toBe("takenOver");
    expect(endForCloseCode(4010)).toBe("outdated");
  });

  it("a refused join names its reason; a bare refusal means what this join was", () => {
    expect(refusalFor(CLOSE_CODES.joinRejected, "ROOM_FULL", "INVALID_NICKNAME")).toBe("ROOM_FULL");
    expect(refusalFor(CLOSE_CODES.joinRejected, undefined, "RECONNECT_FAILED")).toBe("RECONNECT_FAILED");
    expect(refusalFor(CLOSE_CODES.joinRejected, "whatever", "INVALID_NICKNAME")).toBe("INVALID_NICKNAME");
    expect(refusalFor(CLOSE_CODES.takenOver, "", "RECONNECT_FAILED")).toBe("SEAT_TAKEN_OVER");
    expect(refusalFor(4010, "CLIENT_OUTDATED", "INVALID_NICKNAME")).toBe("CLIENT_OUTDATED");
    // no verdict: retry
    expect(refusalFor(1006, undefined, "RECONNECT_FAILED")).toBeNull();
    expect(refusalFor(CLOSE_CODES.serverRestart, undefined, "RECONNECT_FAILED")).toBeNull();
    expect(refusalFor(4000, undefined, "RECONNECT_FAILED")).toBeNull();
  });
});
