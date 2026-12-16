import { describe, expect, it } from "vitest";
import { bandFor, chipSeats, compactSeats, lineSeats, normalizeSeats, playerVariantFor, turnWindow } from "./layout";
import type { FrameSeat } from "./layout";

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

describe("player display variant by head count (focus \"seats\": the count-driven display)", () => {
  const seats = (band: Parameters<typeof playerVariantFor>[0], n: number, turn = false) =>
    playerVariantFor(band, n, turn, "seats");
  it("follows the phone column of the contract — two players are a strip, not a duo", () => {
    expect(seats("phone", 1)).toBe("none");
    expect(seats("phone", 2)).toBe("strip");
    expect(seats("phone", 3)).toBe("strip");
    expect(seats("phone", 6)).toBe("strip");
    expect(seats("phone", 7)).toBe("rows2");
    expect(seats("phone", 12)).toBe("rows2");
    expect(seats("phone", 13, true)).toBe("window");
    expect(seats("phone", 13)).toBe("compact");
    expect(seats("phone", 30, true)).toBe("window");
  });
  it("uses rails on a landscape phone and on wide screens, a full grid on tablets", () => {
    expect(seats("landscape", 2)).toBe("rail");
    expect(seats("landscape", 6)).toBe("rail");
    expect(seats("landscape", 8)).toBe("rail2");
    expect(seats("landscape", 9)).toBe("railCompact");
    expect(seats("tablet", 2)).toBe("grid");
    expect(seats("tablet", 17)).toBe("grid");
    expect(seats("tablet", 30)).toBe("grid");
    expect(seats("tablet", 31)).toBe("compact");
    expect(seats("wide", 2)).toBe("rail");
    expect(seats("wide", 8)).toBe("rail");
    expect(seats("wide", 9)).toBe("rail2");
    expect(seats("wide", 24)).toBe("rail2");
    expect(seats("wide", 25)).toBe("railCompact");
  });
});

describe("player display variant by the game's focus", () => {
  it("board games: a top-bar chip on phones (portrait and landscape), the full display from the tablet up", () => {
    for (const n of [2, 4, 8]) {
      expect(playerVariantFor("phone", n, false, "board")).toBe("chip");
      expect(playerVariantFor("landscape", n, false, "board")).toBe("chip");
    }
    expect(playerVariantFor("phone", 1, false, "board")).toBe("none");
    expect(playerVariantFor("tablet", 2, false, "board")).toBe("grid");
    expect(playerVariantFor("wide", 2, false, "board")).toBe("rail");
    expect(playerVariantFor("wide", 8, false, "board")).toBe("rail");
  });
  it("table games: one line on a portrait phone (13+ in turns: the turn window), rails / grid elsewhere", () => {
    for (const n of [2, 3, 8, 12]) expect(playerVariantFor("phone", n, true, "table")).toBe("line");
    expect(playerVariantFor("phone", 13, true, "table")).toBe("window");
    expect(playerVariantFor("phone", 13, false, "table")).toBe("line");
    expect(playerVariantFor("landscape", 8, true, "table")).toBe("rail2");
    expect(playerVariantFor("tablet", 8, true, "table")).toBe("grid");
    expect(playerVariantFor("wide", 3, true, "table")).toBe("rail");
  });
  it("stage and duel games draw their own players", () => {
    expect(playerVariantFor("phone", 6, false, "stage")).toBe("none");
    expect(playerVariantFor("wide", 2, true, "duel")).toBe("none");
  });
  it("a game may override its focus with a density", () => {
    expect(playerVariantFor("phone", 8, true, "table", "full")).toBe("rows2");
    expect(playerVariantFor("phone", 4, false, "seats", "chip")).toBe("chip");
    expect(playerVariantFor("tablet", 4, false, "board", "chip")).toBe("grid");
  });
});

describe("the opponents' line", () => {
  const table = Array.from({ length: 8 }, (_, i) => seat(i));
  it("leaves me out and starts with the seat after mine", () => {
    const seats = table.map((s, i) => (i === 3 ? { ...s, me: true } : s));
    const { shown, hidden } = lineSeats(seats, 7);
    expect(shown.map((s) => s.id)).toEqual(["p4", "p5", "p6", "p7", "p0", "p1", "p2"]);
    expect(hidden).toBe(0);
  });
  it("keeps the turn seat, must-act and offline seats when they do not all fit; +n takes a cell", () => {
    const seats = table.map((s, i) =>
      i === 0 ? { ...s, me: true } : i === 6 ? { ...s, state: "turn" as const } : i === 7 ? { ...s, offline: true } : s,
    );
    const { shown, hidden, hiddenOffline } = lineSeats(seats, 5);
    expect(shown.map((s) => s.id)).toEqual(["p1", "p2", "p6", "p7"]);
    expect(hidden).toBe(3);
    expect(hiddenOffline).toBe(0);
    expect(shown.length + 1).toBeLessThanOrEqual(5);
  });
  it("a watcher sees everyone in seat order", () => {
    expect(lineSeats(table, 9).shown.map((s) => s.id)).toEqual(table.map((s) => s.id));
  });
});

describe("the top-bar chip", () => {
  it("one opponent: just them", () => {
    const { others, shown, hidden } = chipSeats([seat(0, { me: true }), seat(1)]);
    expect(others).toBe(1);
    expect(shown.map((s) => s.id)).toEqual(["p1"]);
    expect(hidden).toBe(0);
  });
  it("three faces at most, offline ones first, the rest behind +n", () => {
    const seats = Array.from({ length: 8 }, (_, i) => seat(i, { me: i === 0, offline: i === 6 || i === 7 }));
    const { others, shown, hidden, hiddenOffline } = chipSeats(seats);
    expect(others).toBe(7);
    expect(shown.map((s) => s.id)).toEqual(["p6", "p7", "p1"]);
    expect(hidden).toBe(4);
    expect(hiddenOffline).toBe(0);
  });
  it("the finished come first by place, whatever their seat — then the offline", () => {
    const seats = Array.from({ length: 6 }, (_, i) =>
      seat(i, { me: i === 1, offline: i === 2, place: i === 5 ? 1 : i === 4 ? 2 : undefined }),
    );
    expect(chipSeats(seats).shown.map((s) => s.id)).toEqual(["p5", "p4", "p2"]);
    expect(chipSeats(seats).hidden).toBe(2);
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
