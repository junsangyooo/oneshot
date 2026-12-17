import { describe, expect, it } from "vitest";
import type { AlloutCard, UpstageCard } from "../index";
import {
  alloutHasLegalPlay,
  alloutParseSet,
  alloutSetRefusal,
  upstageCanFollow,
  upstageFollowRefusal,
  upstageParseSet,
} from "../index";

// The legality both sides import (server decides, client gates taps).

const red5: AlloutCard = { id: "r5", kind: "number", color: "red", value: 5 };
const blue9: AlloutCard = { id: "b9", kind: "number", color: "blue", value: 9 };
const red9: AlloutCard = { id: "r9", kind: "number", color: "red", value: 9 };

describe("allout rules", () => {
  const table = { top: red5, activeColor: "red" as const, pendingAttack: 0 };

  it("parses same-number / same-kind sets and refuses mixes", () => {
    expect(alloutParseSet([blue9, red9])).toMatchObject({ ok: true, kind: "number", value: 9, count: 2, lastColor: "red" });
    expect(alloutParseSet([blue9, red5])).toMatchObject({ ok: false, key: "cards.sameNumber" });
    expect(alloutParseSet([blue9, { id: "w", kind: "wild" }])).toMatchObject({ ok: false, key: "allout.sameKind" });
  });

  it("a sibling supplies the colour match; an idle shield is a plain same-colour card, an idle reflect is refused", () => {
    const set = alloutParseSet([blue9, red9]);
    expect(set.ok && alloutSetRefusal(set, [blue9, red9], table)).toBeNull();
    const shield: AlloutCard = { id: "s", kind: "shield", color: "red" };
    const one = alloutParseSet([shield]);
    expect(one.ok && alloutSetRefusal(one, [shield], table)).toBeNull();
    const other: AlloutCard = { id: "s2", kind: "shield", color: "green" };
    const two = alloutParseSet([other]);
    expect(two.ok && alloutSetRefusal(two, [other], table)).toMatchObject({ key: "allout.matchKind" });
    const reflect: AlloutCard = { id: "f", kind: "reflect" };
    const three = alloutParseSet([reflect]);
    expect(three.ok && alloutSetRefusal(three, [reflect], table)).toMatchObject({ key: "allout.reflectIdle" });
  });

  it("an exchange needs someone to swap with; a drawn card must be in the set", () => {
    const exchange: AlloutCard = { id: "x", kind: "exchange" };
    expect(alloutHasLegalPlay([exchange], table, { mustInclude: null, exchangePartner: true })).toBe(true);
    expect(alloutHasLegalPlay([exchange], table, { mustInclude: null, exchangePartner: false })).toBe(false);
    expect(alloutHasLegalPlay([blue9, red9], table, { mustInclude: "b9", exchangePartner: true })).toBe(true);
    expect(alloutHasLegalPlay([blue9, red9, exchange], table, { mustInclude: "b9", exchangePartner: false })).toBe(true);
    expect(alloutHasLegalPlay([blue9, exchange], table, { mustInclude: "b9", exchangePartner: true })).toBe(false);
  });
});

describe("upstage rules", () => {
  const n = (value: number, id = `${value}`): UpstageCard => ({ id, value });
  const star = (id: string): UpstageCard => ({ id, value: "star" });

  it("stars take the number; stars alone are maxRank + 1", () => {
    expect(upstageParseSet([n(4), star("s")], 12)).toEqual({ ok: true, value: 4, count: 2 });
    expect(upstageParseSet([star("a"), star("b")], 12)).toEqual({ ok: true, value: 13, count: 2 });
    expect(upstageParseSet([n(4), n(5)], 12)).toMatchObject({ ok: false, key: "cards.sameNumber" });
  });

  it("a follow matches the count with a strictly lower number", () => {
    const table = { value: 6, count: 2 };
    expect(upstageFollowRefusal({ value: 5, count: 2 }, table)).toBeNull();
    expect(upstageFollowRefusal({ value: 5, count: 1 }, table)).toMatchObject({ key: "upstage.needCount", params: { count: 2 } });
    expect(upstageFollowRefusal({ value: 6, count: 2 }, table)).toMatchObject({ key: "upstage.needLower" });
    expect(upstageCanFollow([n(5, "a"), star("s")], table)).toBe(true);
    expect(upstageCanFollow([star("s"), star("t")], table)).toBe(false); // stars alone never follow
  });
});
