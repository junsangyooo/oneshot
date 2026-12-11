import type { AlloutCard, AlloutColor, AlloutPublicState } from "@oneshot/shared";

/* Client-side legality mirror — UI gating only; the server is authoritative. */

type Top = AlloutPublicState["top"];

const COLORLESS: AlloutCard["kind"][] = ["plus4", "plus7", "exchange", "reflect", "wild"];
export const isColorless = (kind: AlloutCard["kind"]): boolean => COLORLESS.includes(kind);

/** the colour a card is drawn in (colourless cards are "wild") */
export const cardColor = (card: AlloutCard): AlloutColor | "wild" => ("color" in card ? card.color : "wild");

/** Can `card` open a play on this table? */
export const canStart = (card: AlloutCard, top: Top, activeColor: AlloutColor, pending: number): boolean => {
  if (!top) return false;
  const k = card.kind;
  const colorMatch = "color" in card && card.color === activeColor;
  if (pending > 0) {
    if (k === "plus4" || k === "plus7" || k === "reflect") return true;
    if (k === "plus2") return top.card.kind === "plus2" || colorMatch;
    if (k === "shield") return colorMatch;
    return false;
  }
  if (k === "plus4" || k === "plus7" || k === "exchange" || k === "wild") return true;
  if (k === "reflect" || k === "shield") return false;
  if (k === "number") return (top.card.kind === "number" && top.card.value === card.value) || colorMatch;
  return top.card.kind === k || colorMatch;
};

/** Can `card` join a set whose first card is `first`? (same number, or same kind) */
export const compatible = (card: AlloutCard, first: AlloutCard): boolean => {
  if (first.kind === "number") return card.kind === "number" && card.value === first.value;
  return card.kind === first.kind;
};

/** After a draw the played set must include the drawn card; a same-value /
    same-kind sibling may supply the colour match. */
export const drawnCardPlayable = (
  drawn: AlloutCard,
  hand: AlloutCard[],
  top: Top,
  activeColor: AlloutColor,
): boolean => {
  if (!top) return false;
  const k = drawn.kind;
  if (k === "plus4" || k === "plus7" || k === "exchange" || k === "wild") return true;
  if (k === "shield" || k === "reflect") return false;
  const colorMatch = hand.filter((c) => compatible(c, drawn)).some((c) => "color" in c && c.color === activeColor);
  if (k === "number") return (top.card.kind === "number" && top.card.value === drawn.value) || colorMatch;
  return top.card.kind === k || colorMatch;
};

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
