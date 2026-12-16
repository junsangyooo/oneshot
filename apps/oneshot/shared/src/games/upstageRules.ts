import type { UpstageCard } from "./upstage";

/* Upstage legality, one copy for both sides: the server decides with it, the
   client only gates its taps with it. A set is one number (stars join it and
   take its value); stars alone count as maxRank + 1. A follow must match the
   table's count with a strictly lower number. */

export type UpstageSet = { value: number; count: number };
export type UpstageRefusal = { ok: false; message: string; key: string; params?: Record<string, number> };

export const upstageParseSet = (cards: UpstageCard[], maxRank: number): ({ ok: true } & UpstageSet) | UpstageRefusal => {
  const numbers = cards.filter((c) => c.value !== "star").map((c) => c.value as number);
  if (numbers.length === 0) return { ok: true, value: maxRank + 1, count: cards.length };
  const value = numbers[0]!;
  if (!numbers.every((v) => v === value)) return { ok: false, message: "같은 숫자만 함께 가능", key: "cards.sameNumber" };
  return { ok: true, value, count: cards.length };
};

/** Why this set cannot follow the table (null = it can; a fresh lead always can). */
export const upstageFollowRefusal = (set: UpstageSet, table: UpstageSet | null): UpstageRefusal | null => {
  if (!table) return null;
  if (set.count !== table.count) {
    return { ok: false, message: `${table.count}장 필수`, key: "upstage.needCount", params: { count: table.count } };
  }
  if (set.value >= table.value) return { ok: false, message: "더 낮은 숫자만 가능", key: "upstage.needLower" };
  return null;
};

/** `have` cards of number `value` plus `stars` can follow the table. */
export const upstageNumberFollows = (value: number, have: number, stars: number, table: UpstageSet): boolean =>
  value < table.value && have + stars >= table.count;

/** Can this hand follow the table at all? (Stars alone never follow.) */
export const upstageCanFollow = (hand: UpstageCard[], table: UpstageSet | null): boolean => {
  if (!table) return true;
  const stars = hand.filter((c) => c.value === "star").length;
  const counts = new Map<number, number>();
  for (const c of hand) if (c.value !== "star") counts.set(c.value, (counts.get(c.value) ?? 0) + 1);
  return [...counts].some(([value, have]) => upstageNumberFollows(value, have, stars, table));
};
