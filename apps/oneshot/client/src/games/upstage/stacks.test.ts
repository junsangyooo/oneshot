import { describe, expect, it } from "vitest";
import type { UpstageCard, UpstagePlay } from "@oneshot/shared";
import {
  buildStacks,
  canFollow,
  handOf,
  playLock,
  pruneSelection,
  selectionCardIds,
  stackPlayable,
  stackRows,
  tapPlay,
  tapTax,
} from "./stacks";

let seq = 0;
const cards = (...values: Array<number | "star">): UpstageCard[] => values.map((value) => ({ id: `c${(seq += 1)}`, value }));
const follow = (value: number, count: number): UpstagePlay => ({ playerId: "p", cards: [], value, count });

describe("upstage stacks", () => {
  it("groups by number (low first) with the stars last", () => {
    const stacks = buildStacks(cards(9, "star", 3, 9, 3, 3, "star"));
    expect(stacks.map((s) => [s.key, s.cards.length])).toEqual([[3, 3], [9, 2], ["star", 2]]);
  });

  it("follow rule: lower than the table AND (count + stars) reaches the table count", () => {
    const stacks = buildStacks(cards(3, 5, 5, 8, 8, 8, "star"));
    const table = follow(7, 2);
    const by = (key: number | "star") => stacks.find((s) => s.key === key)!;
    expect(stackPlayable(by(3), stacks, table)).toBe(true); // 1 + 1 star
    expect(stackPlayable(by(5), stacks, table)).toBe(true);
    expect(stackPlayable(by(8), stacks, table)).toBe(false); // not lower
    expect(stackPlayable(by("star"), stacks, table)).toBe(false); // a star alone never follows
    expect(stackPlayable(by(3), stacks, follow(7, 3))).toBe(false); // 1 + 1 < 3
    expect(canFollow(stacks, follow(2, 1))).toBe(false);
    expect(canFollow(stacks, null)).toBe(true);
  });

  it("a tap adds one more of that number and wraps to none past the stack", () => {
    const stacks = buildStacks(cards(4, 4, 6));
    const four = stacks[0]!;
    let sel = tapPlay({}, four, stacks, null).selection;
    expect(sel).toEqual({ "4": 1 });
    sel = tapPlay(sel, four, stacks, null).selection;
    expect(sel).toEqual({ "4": 2 });
    expect(tapPlay(sel, four, stacks, null).selection).toEqual({});
    // another number replaces it
    expect(tapPlay(sel, stacks[1]!, stacks, null).selection).toEqual({ "6": 1 });
  });

  it("following: taps stop at the table count, stars only pad a picked number", () => {
    const stacks = buildStacks(cards(5, 5, 5, 9, "star"));
    const table = follow(7, 2);
    const five = stacks[0]!;
    const star = stacks[2]!;
    expect(tapPlay({}, star, stacks, table).reason).toBe("starAlone");
    expect(tapPlay({}, stacks[1]!, stacks, table).reason).toBe("notLower");
    let sel = tapPlay({}, five, stacks, table).selection;
    sel = tapPlay(sel, star, stacks, table).selection;
    expect(sel).toEqual({ "5": 1, star: 1 });
    expect(playLock(sel, table, 13)).toBeNull();
    sel = tapPlay(sel, five, stacks, table).selection; // 2 fives push the star out
    expect(sel).toEqual({ "5": 2 });
    expect(tapPlay(sel, five, stacks, table).selection).toEqual({}); // past the table count
  });

  it("says why a selection is locked", () => {
    expect(playLock({}, null, 13)).toBe("none");
    expect(playLock({ "5": 1 }, follow(7, 2), 13)).toBe("count");
    expect(playLock({ "9": 2 }, follow(7, 2), 13)).toBe("notLower");
    expect(playLock({ star: 1 }, null, 13)).toBeNull(); // a lone star may lead
    expect(playLock({ star: 1 }, follow(7, 1), 13)).toBe("notLower");
  });

  it("tax return picks any mix up to the owed count and resolves card ids", () => {
    const stacks = buildStacks(cards(2, 2, 7, "star"));
    let sel = tapTax({}, stacks[0]!, 2);
    sel = tapTax(sel, stacks[1]!, 2);
    expect(sel).toEqual({ "2": 1, "7": 1 });
    expect(tapTax(sel, stacks[2]!, 2)).toEqual(sel); // already full
    expect(selectionCardIds(sel, stacks)).toHaveLength(2);
  });

  it("phone rows: seven a row, then two balanced rows", () => {
    expect(stackRows([1, 2, 3, 4, 5, 6, 7], 7)).toHaveLength(1);
    expect(stackRows([...Array(13).keys()], 7).map((r) => r.length)).toEqual([7, 6]);
    expect(stackRows([...Array(14).keys()], 7).map((r) => r.length)).toEqual([7, 7]);
  });
});

/* Regression: a spectator has no private state. `mine?.hand ?? []` gave a new
   array each render → new stacks → the prune effect set a new selection →
   render → … an infinite render loop that froze the spectator's tab. */
describe("upstage spectator render loop", () => {
  it("no private state yields the SAME empty hand every time", () => {
    expect(handOf(null)).toBe(handOf(null));
    expect(handOf(undefined)).toBe(handOf(null));
    expect(handOf(null)).toEqual([]);
    const hand = cards(3, 4);
    expect(handOf({ hand })).toBe(hand);
  });

  it("pruning a selection that needs no change returns the same object (no state churn)", () => {
    const empty = {};
    expect(pruneSelection(empty, buildStacks(handOf(null)))).toBe(empty);
    const stacks = buildStacks(cards(3, 3, 5, "star"));
    const sel = { "3": 2, star: 1 };
    expect(pruneSelection(sel, stacks)).toBe(sel);
  });

  it("still prunes what the hand no longer holds", () => {
    const stacks = buildStacks(cards(3, 5));
    expect(pruneSelection({ "3": 2, "9": 1, star: 1 }, stacks)).toEqual({ "3": 1 });
  });

  it("the render → effect cycle settles for a spectator", () => {
    // what the screen does each render: hand → stacks (memo on hand) → prune (effect on stacks)
    let selection = {};
    let lastHand: unknown = null;
    let renders = 0;
    for (; renders < 50; renders += 1) {
      const hand = handOf(null);
      const stacksChanged = hand !== lastHand;
      lastHand = hand;
      if (!stacksChanged) break; // memo holds → effect does not run → no further render
      const next = pruneSelection(selection, buildStacks(hand));
      if (next === selection) break; // same state → React bails out
      selection = next;
    }
    expect(renders).toBeLessThan(2);
  });
});
