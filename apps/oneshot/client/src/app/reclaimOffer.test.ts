import { describe, expect, it } from "vitest";
import { reclaimOfferFor } from "./reclaimOffer";

const token = (roomCode: string): string =>
  btoa(JSON.stringify({ v: 1, roomCode, secret: "s" })).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");

// C2: the "continue here" page comes back after a refresh — never for another room.
describe("reclaimOfferFor", () => {
  it("no reclaim token, or a broken one: nothing to offer", () => {
    expect(reclaimOfferFor(null, "/")).toBeNull();
    expect(reclaimOfferFor("not-a-token", "/")).toBeNull();
  });
  it("home page and that room's invite link offer it", () => {
    expect(reclaimOfferFor(token("ABCD"), "/")).toBe("ABCD");
    expect(reclaimOfferFor(token("ABCD"), "/r/ABCD")).toBe("ABCD");
    expect(reclaimOfferFor(token("ABCD"), "/r/abcd/")).toBe("ABCD");
  });
  it("another room's invite link (or another route) does not", () => {
    expect(reclaimOfferFor(token("ABCD"), "/r/WXYZ")).toBeNull();
    expect(reclaimOfferFor(token("ABCD"), "/_states")).toBeNull();
  });
});
