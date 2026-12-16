import type { AlloutCard, AlloutColor, AlloutKind } from "./allout";
import { ALLOUT_COLORLESS } from "./allout";

/* ALL OUT legality, one copy for both sides: the server decides with it, the
   client only gates its taps and its "nothing to play" fallbacks with it. */

export const alloutIsColorless = (kind: AlloutKind): boolean => ALLOUT_COLORLESS.includes(kind);
export const alloutColorOf = (card: AlloutCard): AlloutColor | null => ("color" in card ? card.color : null);

/** A parsed set: same number, or same kind; the last card names the colour. */
export type AlloutSet = { kind: AlloutKind; value: number | null; count: number; lastColor: AlloutColor | null };
export type AlloutRefusal = { ok: false; message: string; key: string };
/** What a set is played onto. */
export type AlloutTable = { top: AlloutCard; activeColor: AlloutColor; pendingAttack: number };

/** May `card` join a set that starts with `first`? (same number / same kind) */
export const alloutSameSet = (card: AlloutCard, first: AlloutCard): boolean =>
  first.kind === "number" ? card.kind === "number" && card.value === first.value : card.kind === first.kind;

export const alloutParseSet = (cards: AlloutCard[]): ({ ok: true } & AlloutSet) | AlloutRefusal => {
  if (cards.length === 0) return { ok: false, message: "낼 카드 선택 필요", key: "cards.pick" };
  const first = cards[0]!;
  const lastColor = alloutColorOf(cards[cards.length - 1]!);
  if (first.kind === "number") {
    if (!cards.every((c) => alloutSameSet(c, first))) {
      const kinds = new Set(cards.map((c) => c.kind));
      return kinds.size > 1
        ? { ok: false, message: "같은 숫자나 같은 기능 카드만 함께 가능", key: "allout.sameKind" }
        : { ok: false, message: "같은 숫자만 함께 가능", key: "cards.sameNumber" };
    }
    return { ok: true, kind: "number", value: first.value, count: cards.length, lastColor };
  }
  if (!cards.every((c) => c.kind === first.kind)) {
    return { ok: false, message: "같은 숫자나 같은 기능 카드만 함께 가능", key: "allout.sameKind" };
  }
  return { ok: true, kind: first.kind, value: null, count: cards.length, lastColor };
};

/** Why this set cannot go onto the table now (null = it can). */
export const alloutSetRefusal = (set: AlloutSet, cards: AlloutCard[], table: AlloutTable): AlloutRefusal | null => {
  const { kind } = set;
  const { top } = table;
  const colorMatch = cards.some((c) => alloutColorOf(c) === table.activeColor);
  const refuse = (message: string, key: string): AlloutRefusal => ({ ok: false, message, key });

  if (table.pendingAttack > 0) {
    // Under attack: only attacks / shield / reflect may be played.
    if (kind === "plus4" || kind === "plus7" || kind === "reflect") return null;
    if (kind === "plus2") return top.kind === "plus2" || colorMatch ? null : refuse("+2는 같은 색이나 +2 위에만 가능", "allout.plus2");
    if (kind === "shield") return colorMatch ? null : refuse("현재 색 실드만 가능", "allout.shieldColor");
    return refuse("공격·실드·리플렉트만 가능", "allout.underAttack");
  }
  if (kind === "plus4" || kind === "plus7" || kind === "exchange" || kind === "wild") return null;
  if (kind === "reflect") return refuse("리플렉트는 공격받을 때만 가능", "allout.reflectIdle");
  if (kind === "shield") return refuse("실드는 공격받을 때만 가능", "allout.shieldIdle");
  if (kind === "number") {
    const numMatch = top.kind === "number" && top.value === set.value;
    return numMatch || colorMatch ? null : refuse("색이나 숫자 일치 필요", "allout.matchNumber");
  }
  // plus2 / reverse as an opener
  return top.kind === kind || colorMatch ? null : refuse("색이나 종류 일치 필요", "allout.matchKind");
};

/** Is there ANY legal set in this hand right now? Legality only improves by
 * adding same-number / same-kind cards (a colour match on any one of them is
 * enough), so testing each maximal group is exhaustive. `mustInclude`: the
 * card just drawn (a play after a draw must contain it). `exchangePartner`:
 * someone else is still in the round — an exchange needs a target. */
export const alloutHasLegalPlay = (
  hand: AlloutCard[],
  table: AlloutTable,
  options: { mustInclude: string | null; exchangePartner: boolean },
): boolean => {
  const groups = new Map<string, AlloutCard[]>();
  for (const card of hand) {
    const key = card.kind === "number" ? `n${card.value}` : card.kind;
    groups.set(key, [...(groups.get(key) ?? []), card]);
  }
  for (const group of groups.values()) {
    if (options.mustInclude && !group.some((c) => c.id === options.mustInclude)) continue;
    const parsed = alloutParseSet(group);
    if (!parsed.ok || alloutSetRefusal(parsed, group, table)) continue;
    if (parsed.kind === "exchange" && !options.exchangePartner) continue;
    return true;
  }
  return false;
};
