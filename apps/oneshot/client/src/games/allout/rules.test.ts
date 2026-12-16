import { describe, expect, it } from "vitest";
import type { AlloutCard, AlloutTop } from "@oneshot/shared";
import { aroundSeats, canStart, compatible, drawnCardPlayable, handStep } from "./rules";

const num = (color: "red" | "yellow" | "blue" | "green", value: number): AlloutCard => ({
  id: `${color}${value}`,
  kind: "number",
  color,
  value,
});
const top = (card: AlloutCard, color: AlloutTop["color"]): AlloutTop => ({ card, color });

describe("allout client rules", () => {
  it("matches by colour or number, and only defence answers an attack", () => {
    const table = top(num("red", 5), "red");
    expect(canStart(num("red", 9), table, "red", 0)).toBe(true);
    expect(canStart(num("blue", 5), table, "red", 0)).toBe(true);
    expect(canStart(num("blue", 9), table, "red", 0)).toBe(false);
    expect(canStart({ id: "s", kind: "shield", color: "red" }, table, "red", 0)).toBe(false);
    expect(canStart({ id: "s", kind: "shield", color: "red" }, table, "red", 4)).toBe(true);
    expect(canStart({ id: "r", kind: "reflect" }, table, "red", 4)).toBe(true);
    expect(canStart(num("red", 9), table, "red", 4)).toBe(false);
  });

  it("sets are same number or same kind", () => {
    expect(compatible(num("blue", 5), num("red", 5))).toBe(true);
    expect(compatible(num("blue", 6), num("red", 5))).toBe(false);
    expect(compatible({ id: "a", kind: "plus4" }, { id: "b", kind: "plus4" })).toBe(true);
  });

  it("a drawn card may borrow the colour match from a sibling", () => {
    const table = top(num("red", 5), "red");
    const drawn = num("blue", 9);
    expect(drawnCardPlayable(drawn, [drawn], table, "red", 0, true)).toBe(false);
    expect(drawnCardPlayable(drawn, [drawn, num("red", 9)], table, "red", 0, true)).toBe(true);
  });

  it("a drawn exchange with nobody left to swap with is not playable (the server's rule)", () => {
    const table = top(num("red", 5), "red");
    const exchange: AlloutCard = { id: "x", kind: "exchange" };
    expect(drawnCardPlayable(exchange, [exchange], table, "red", 0, true)).toBe(true);
    expect(drawnCardPlayable(exchange, [exchange], table, "red", 0, false)).toBe(false);
  });

  it("seats me at the bottom and keeps every seat on the ring", () => {
    const seats = aroundSeats(["a", "b", "c", "d"], "c");
    expect(seats[0]).toEqual({ id: "c", x: 0, y: 1 });
    expect(seats.map((s) => s.id)).toEqual(["c", "d", "a", "b"]);
    expect(seats[2]).toEqual({ id: "a", x: 0, y: -1 });
  });

  it("hand overlap never shows less than 44px of a card", () => {
    expect(handStep(358, 52, 7)).toBeCloseTo(51);
    expect(handStep(358, 52, 22)).toBe(44);
    expect(handStep(1000, 52, 3)).toBe(58);
  });
});
