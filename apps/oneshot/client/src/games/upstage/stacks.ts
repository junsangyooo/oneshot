import type { UpstageCard, UpstagePlay } from "@oneshot/shared";
import { upstageFollowRefusal, upstageNumberFollows } from "@oneshot/shared";

/* Upstage hand as stacks: one stack per number (low = strong first) and one
   for the stars. A selection is "how many from each stack". Tap gating on top
   of the shared legality (@oneshot/shared upstageRules) the server decides
   with. */

export type StackKey = number | "star";
export type Stack = { key: StackKey; cards: UpstageCard[] };
/** stack key (as a string) -> how many cards of it are picked */
export type Selection = Record<string, number>;

export const buildStacks = (hand: UpstageCard[]): Stack[] => {
  const byKey = new Map<StackKey, UpstageCard[]>();
  for (const card of hand) {
    const list = byKey.get(card.value) ?? [];
    list.push(card);
    byKey.set(card.value, list);
  }
  const numbers = [...byKey.keys()].filter((k): k is number => k !== "star").sort((a, b) => a - b);
  const stacks: Stack[] = numbers.map((key) => ({ key, cards: byKey.get(key)! }));
  const stars = byKey.get("star");
  if (stars) stacks.push({ key: "star", cards: stars });
  return stacks;
};

const starCount = (stacks: Stack[]): number => stacks.find((s) => s.key === "star")?.cards.length ?? 0;

/** Follow rule: stack X beats the table iff X is lower than the table number
    and (cards of X + stars) reach the table count. Stars alone never follow. */
export const stackPlayable = (stack: Stack, stacks: Stack[], follow: UpstagePlay | null): boolean => {
  if (!follow) return true;
  if (stack.key === "star") return false;
  return upstageNumberFollows(stack.key, stack.cards.length, starCount(stacks), follow);
};

export const canFollow = (stacks: Stack[], follow: UpstagePlay | null): boolean =>
  !follow || stacks.some((s) => stackPlayable(s, stacks, follow));

export const selectionTotal = (sel: Selection): number => Object.values(sel).reduce((a, b) => a + b, 0);
const selectedNumber = (sel: Selection): number | null => {
  const key = Object.keys(sel).find((k) => k !== "star" && (sel[k] ?? 0) > 0);
  return key === undefined ? null : Number(key);
};

export type TapResult = { selection: Selection; reason?: "notLower" | "notEnough" | "starAlone" };

/** One tap on a stack during play: one more card of that number joins the
    selection. Past the stack (or the table count) it wraps back to none.
    Picking another number replaces the number, stars stay. */
export const tapPlay = (sel: Selection, stack: Stack, stacks: Stack[], follow: UpstagePlay | null): TapResult => {
  const key = String(stack.key);
  const current = sel[key] ?? 0;
  const stars = sel.star ?? 0;
  const number = selectedNumber(sel);

  if (stack.key === "star") {
    if (follow) {
      const room = follow.count - (number === null ? 0 : (sel[String(number)] ?? 0));
      if (number === null || room <= 0) return current > 0 ? { selection: without(sel, key) } : { selection: sel, reason: "starAlone" };
      const next = current + 1 > Math.min(stack.cards.length, room) ? 0 : current + 1;
      return { selection: withCount(sel, key, next) };
    }
    return { selection: withCount(sel, key, current + 1 > stack.cards.length ? 0 : current + 1) };
  }

  if (follow && !stackPlayable(stack, stacks, follow)) {
    return { selection: sel, reason: stack.key >= follow.value ? "notLower" : "notEnough" };
  }
  const cap = follow ? Math.min(stack.cards.length, follow.count) : stack.cards.length;
  if (number !== null && number !== stack.key) {
    // another number: start over on this stack, keep the stars that still fit
    const keepStars = follow ? Math.min(stars, Math.max(0, follow.count - 1)) : stars;
    return { selection: withCount(keepStars > 0 ? { star: keepStars } : {}, key, 1) };
  }
  const next = current + 1 > cap ? 0 : current + 1;
  let out = withCount(sel, key, next);
  if (follow && next + stars > follow.count) out = withCount(out, "star", Math.max(0, follow.count - next));
  if (follow && next === 0) out = without(out, "star"); // stars never follow alone
  return { selection: out };
};

/** One tap during the tax return: any mix of stacks, `owed` cards in total. */
export const tapTax = (sel: Selection, stack: Stack, owed: number): Selection => {
  const key = String(stack.key);
  const current = sel[key] ?? 0;
  const others = selectionTotal(sel) - current;
  const cap = Math.min(stack.cards.length, owed - others);
  if (cap <= 0) return current > 0 ? without(sel, key) : sel;
  return withCount(sel, key, current + 1 > cap ? 0 : current + 1);
};

export const clearStack = (sel: Selection, key: StackKey): Selection => without(sel, String(key));

export type PlayLock = "none" | "count" | "notLower" | null;

/** Why the selection cannot be played (null = it can). */
export const playLock = (sel: Selection, follow: UpstagePlay | null, starSoloValue: number): PlayLock => {
  const total = selectionTotal(sel);
  if (total === 0) return "none";
  const refusal = upstageFollowRefusal({ value: selectedNumber(sel) ?? starSoloValue, count: total }, follow);
  if (!refusal) return null;
  return refusal.key === "upstage.needCount" ? "count" : "notLower";
};

/** Card ids for the selection, numbers first (the star adopts that number). */
export const selectionCardIds = (sel: Selection, stacks: Stack[]): string[] =>
  stacks.flatMap((stack) => stack.cards.slice(0, sel[String(stack.key)] ?? 0).map((card) => card.id));

/** Drops picks that no longer exist in the hand (after a play / exchange). */
/** Returns `sel` ITSELF when nothing had to go: this feeds a setState inside
    an effect, and a fresh object every time would re-render for nothing (and,
    together with a hand that changes identity each render, forever). */
export const pruneSelection = (sel: Selection, stacks: Stack[]): Selection => {
  const out: Selection = {};
  for (const stack of stacks) {
    const n = Math.min(sel[String(stack.key)] ?? 0, stack.cards.length);
    if (n > 0) out[String(stack.key)] = n;
  }
  const keys = Object.keys(sel);
  const same = keys.length === Object.keys(out).length && keys.every((key) => sel[key] === out[key]);
  return same ? sel : out;
};

const NO_CARDS: UpstageCard[] = [];
/** My hand, or ONE shared empty array when I have none (a spectator's private
    state is null). `mine?.hand ?? []` made a new array every render, which
    rebuilt the stacks, re-ran the prune effect, set state, rendered again… */
export const handOf = (mine: { hand: UpstageCard[] } | null | undefined): UpstageCard[] => mine?.hand ?? NO_CARDS;

const withCount = (sel: Selection, key: string, n: number): Selection => {
  const out = { ...sel };
  if (n > 0) out[key] = n;
  else delete out[key];
  return out;
};
const without = (sel: Selection, key: string): Selection => withCount(sel, key, 0);

/** Rows for a phone hand: at most `perRow` stacks a row, rows balanced. */
export const stackRows = <T,>(stacks: T[], perRow: number): T[][] => {
  if (stacks.length <= perRow) return [stacks];
  const rows = Math.ceil(stacks.length / perRow);
  const first = Math.ceil(stacks.length / rows);
  const out: T[][] = [];
  for (let i = 0; i < stacks.length; i += first) out.push(stacks.slice(i, i + first));
  return out;
};
