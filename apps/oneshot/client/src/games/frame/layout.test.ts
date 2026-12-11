import { describe, expect, it } from "vitest";
import { bandFor, compactSeats, normalizeSeats, playerVariantFor, turnWindow } from "./layout";
import type { FrameSeat } from "./layout";
import { shortName, sliceColors, sliceLabelMode } from "../roulette/slices";

const seat = (i: number, extra: Partial<FrameSeat> = {}): FrameSeat => ({
  id: `p${i}`,
  nickname: `P${i}`,
  avatarKey: "01",
  ...extra,
});

describe("size bands", () => {
  it("splits by width, and by height for a landscape phone", () => {
    expect(bandFor(390, 844)).toBe("phone");
    expect(bandFor(568, 320)).toBe("landscape");
    expect(bandFor(820, 1180)).toBe("tablet");
    expect(bandFor(1180, 820)).toBe("tablet");
    expect(bandFor(1199, 900)).toBe("tablet");
    expect(bandFor(1200, 900)).toBe("wide");
    expect(bandFor(1440, 900)).toBe("wide");
  });
});

describe("player display variant by head count", () => {
  it("follows the phone column of the contract", () => {
    expect(playerVariantFor("phone", 1, false)).toBe("none");
    expect(playerVariantFor("phone", 2, false)).toBe("duo");
    expect(playerVariantFor("phone", 3, false)).toBe("strip");
    expect(playerVariantFor("phone", 6, false)).toBe("strip");
    expect(playerVariantFor("phone", 7, false)).toBe("rows2");
    expect(playerVariantFor("phone", 12, false)).toBe("rows2");
    expect(playerVariantFor("phone", 13, true)).toBe("window");
    expect(playerVariantFor("phone", 13, false)).toBe("compact");
    expect(playerVariantFor("phone", 30, true)).toBe("window");
  });
  it("uses rails on a landscape phone and on wide screens, a full grid on tablets", () => {
    expect(playerVariantFor("landscape", 2, false)).toBe("rail");
    expect(playerVariantFor("landscape", 6, false)).toBe("rail");
    expect(playerVariantFor("landscape", 8, false)).toBe("rail2");
    expect(playerVariantFor("landscape", 9, false)).toBe("railCompact");
    expect(playerVariantFor("tablet", 2, false)).toBe("duo");
    expect(playerVariantFor("tablet", 17, false)).toBe("grid");
    expect(playerVariantFor("tablet", 30, false)).toBe("grid");
    expect(playerVariantFor("tablet", 31, false)).toBe("compact");
    expect(playerVariantFor("wide", 8, false)).toBe("rail");
    expect(playerVariantFor("wide", 9, false)).toBe("rail2");
    expect(playerVariantFor("wide", 24, false)).toBe("rail2");
    expect(playerVariantFor("wide", 25, false)).toBe("railCompact");
  });
});

describe("seat vocabulary", () => {
  it("never shows two turn markers", () => {
    const seats = normalizeSeats([seat(0, { state: "turn" }), seat(1, { state: "turn" }), seat(2, { state: "must" })]);
    expect(seats.filter((s) => s.state === "turn")).toHaveLength(1);
    expect(seats[2]!.state).toBe("must");
  });
});

describe("turn window", () => {
  const order = Array.from({ length: 14 }, (_, i) => `p${i}`);
  it("shows previous, current, next two, then me and +n — seats shown + n = head count", () => {
    const win = turnWindow(order, "p5", "p11");
    expect(win).toEqual({ prev: "p4", current: "p5", next: ["p6", "p7"], me: "p11", hidden: 9 });
    expect(4 + 1 + win.hidden).toBe(order.length);
  });
  it("drops the extra me cell when I am already inside the window", () => {
    const win = turnWindow(order, "p5", "p6");
    expect(win.me).toBeNull();
    expect(win.hidden).toBe(10);
  });
  it("wraps around the table", () => {
    expect(turnWindow(order, "p13", "p0")).toMatchObject({ prev: "p12", current: "p13", next: ["p0", "p1"], me: null });
  });
  it("does not repeat a seat in a tiny table", () => {
    const win = turnWindow(["a", "b", "c"], "a", "a");
    expect([win.prev, win.current, ...win.next]).toEqual([null, "a", "b", "c"]);
    expect(win.hidden).toBe(0);
  });
});

describe("compact display", () => {
  it("keeps me, the turn seat and must-act seats, in seat order", () => {
    const seats = Array.from({ length: 20 }, (_, i) =>
      seat(i, { me: i === 17, state: i === 9 ? "turn" : i === 14 ? "must" : null }),
    );
    const { shown, hidden } = compactSeats(seats, 5);
    expect(shown.map((s) => s.id)).toEqual(["p0", "p1", "p9", "p14", "p17"]);
    expect(hidden).toBe(15);
  });
});

describe("roulette slices", () => {
  it("labels by head count: names ≤8, short names ≤16, numbers beyond", () => {
    expect(sliceLabelMode(8)).toBe("name");
    expect(sliceLabelMode(9)).toBe("short");
    expect(sliceLabelMode(16)).toBe("short");
    expect(sliceLabelMode(17)).toBe("number");
    expect(shortName("도윤이네")).toBe("도윤");
  });
  it("keeps the character colour and thickens the divider between same-coloured neighbours", () => {
    const slices = sliceColors(["01", "01", "02", "03"]);
    expect(slices[0]!.color).toBe(slices[1]!.color);
    expect(slices.map((s) => s.thickAfter)).toEqual([true, false, false, false]);
    // the wheel wraps: last and first are neighbours too
    expect(sliceColors(["04", "02", "04"]).map((s) => s.thickAfter)).toEqual([false, false, true]);
    expect(sliceColors(["04"])[0]!.thickAfter).toBe(false);
  });
});
