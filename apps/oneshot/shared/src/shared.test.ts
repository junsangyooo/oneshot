import { describe, expect, it } from "vitest";
import {
  CLOSE_CODES,
  encodeReconnectToken,
  gameCatalog,
  isValidNickname,
  normalizeNickname,
  readReconnectTokenEnvelope,
} from "./index";

describe("nickname helpers", () => {
  it("normalizes whitespace and caps nickname length", () => {
    expect(normalizeNickname("  hello   world  ")).toBe("hello world");
    expect(normalizeNickname("a".repeat(40))).toHaveLength(16);
  });

  it("validates non-empty nicknames", () => {
    expect(isValidNickname("   ")).toBe(false);
    expect(isValidNickname("준상")).toBe(true);
  });
});

describe("shared catalog", () => {
  it("contains kinggame as an available catalog item", () => {
    expect(gameCatalog.find((game) => game.id === "kinggame")?.status).toBe("available");
  });
});

describe("close codes", () => {
  it("outdated stays 4010 (bundles in the wild compare it); every other code of ours is 41xx", () => {
    expect(CLOSE_CODES.outdated).toBe(4010);
    const ours = Object.entries(CLOSE_CODES).filter(([name]) => name !== "outdated");
    for (const [, code] of ours) {
      expect(code).toBeGreaterThanOrEqual(4100);
      expect(code).toBeLessThan(4200);
    }
    // no two reasons share a code
    expect(new Set(Object.values(CLOSE_CODES)).size).toBe(Object.keys(CLOSE_CODES).length);
  });
});

describe("reconnect token", () => {
  it("round-trips the room code and secret (base64url, no padding)", () => {
    const token = encodeReconnectToken("ABCD", "0123456789abcdef");
    expect(token).not.toMatch(/[+/=]/);
    expect(readReconnectTokenEnvelope(token)).toEqual({ v: 1, roomCode: "ABCD", secret: "0123456789abcdef" });
    expect(readReconnectTokenEnvelope("not a token")).toBeNull();
  });
});
