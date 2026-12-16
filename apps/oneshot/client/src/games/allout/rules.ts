import type { AlloutCard, AlloutColor, AlloutPublicState } from "@oneshot/shared";
import { alloutColorOf, alloutHasLegalPlay, alloutIsColorless, alloutParseSet, alloutSameSet, alloutSetRefusal } from "@oneshot/shared";

/* Tap gating on top of the shared legality (@oneshot/shared alloutRules) —
   the server decides with the very same functions. */

type Top = AlloutPublicState["top"];

export const isColorless = alloutIsColorless;

/** the colour a card is drawn in (colourless cards are "wild") */
export const cardColor = (card: AlloutCard): AlloutColor | "wild" => alloutColorOf(card) ?? "wild";

/** Can `card` open a play on this table? */
export const canStart = (card: AlloutCard, top: Top, activeColor: AlloutColor, pending: number): boolean => {
  if (!top) return false;
  const set = alloutParseSet([card]);
  return set.ok && alloutSetRefusal(set, [card], { top: top.card, activeColor, pendingAttack: pending }) === null;
};

/** Can `card` join a set whose first card is `first`? (same number, or same kind) */
export const compatible = alloutSameSet;

/** After a draw the played set must include the drawn card; a same-value /
    same-kind sibling may supply the colour match; an exchange needs someone
    left to swap with (`exchangePartner`) — the server's rule exactly. */
export const drawnCardPlayable = (
  drawn: AlloutCard,
  hand: AlloutCard[],
  top: Top,
  activeColor: AlloutColor,
  pending: number,
  exchangePartner: boolean,
): boolean =>
  !!top &&
  alloutHasLegalPlay(hand, { top: top.card, activeColor, pendingAttack: pending }, { mustInclude: drawn.id, exchangePartner });

/** Seat positions around the table, me at the bottom, turn order clockwise.
    Returns unit offsets (-1..1) from the centre. */
export const aroundSeats = (order: string[], meId: string | null): Array<{ id: string; x: number; y: number }> => {
  const n = order.length;
  const at = meId ? order.indexOf(meId) : -1;
  const start = at < 0 ? 0 : at;
  return order.map((_, i) => {
    const id = order[(start + i) % n]!;
    // with nobody of mine at the table the first seat still sits at the bottom
    const angle = Math.PI / 2 + (2 * Math.PI * i) / n;
    return { id, x: round(Math.cos(angle)), y: round(Math.sin(angle)) };
  });
};
const round = (v: number): number => Math.round(v * 1000) / 1000 + 0; // + 0 folds -0

/** Overlap step for a hand of `count` cards in `width` px: cards spread out
    until they touch, and never show less than `minVisible` px each. */
export const handStep = (width: number, cardWidth: number, count: number, minVisible = 44, gap = 6): number => {
  if (count <= 1) return cardWidth + gap;
  const fit = (width - cardWidth) / (count - 1);
  return Math.max(minVisible, Math.min(cardWidth + gap, fit));
};
