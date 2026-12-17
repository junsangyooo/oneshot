import type { ButtonHTMLAttributes } from "react";
import type { AlloutCard as TCard, AlloutColor } from "@oneshot/shared";
import { useT } from "../../i18n";
import { cardColor } from "./rules";

const cx = (...parts: Array<string | false | null | undefined>): string => parts.filter(Boolean).join(" ");

/* Skill pictograms on a 24-unit grid (product/_work/codex/cards4/generate.py).
   They draw in the card's ink (currentColor); only the colour wheel carries
   the four game colours (in the card's ink once a colour was named). No name
   text on the card: the pictogram says it, aria-label names it. */
const Pictogram = ({ kind }: { kind: "shield" | "reflect" | "exchange" | "reverse" | "wild" }) => (
  <svg className={`ao-pic ao-pic--${kind}`} viewBox="0 0 24 24" aria-hidden="true">
    {kind === "shield" ? (
      <path d="M3 3L12 1L21 3V12L18 18L12 23L6 18L3 12Z" fill="currentColor" />
    ) : kind === "reflect" ? (
      <>
        <path d="M15 3L23 5V12L21.5 17L15 21L8.5 17L7 12V5Z" fill="currentColor" />
        <path d="M0 7H5Q10 7 10 12Q10 17 5 17H1.5" fill="none" stroke="currentColor" strokeWidth="2.4" />
        <path d="M4.5 13.5L1 17L4.5 20.5" fill="none" stroke="currentColor" strokeWidth="2.4" />
      </>
    ) : kind === "exchange" ? (
      <g fill="none" stroke="currentColor" strokeWidth="2">
        <rect x="1" y="3" width="8" height="12" rx="1.5" />
        <rect x="15" y="9" width="8" height="12" rx="1.5" />
        <path d="M10 6Q15 4 18 8M18 8L18 4M18 8L14 8" />
        <path d="M14 18Q9 20 6 16M6 16L6 20M6 16L10 16" />
      </g>
    ) : kind === "reverse" ? (
      <g fill="none" stroke="currentColor" strokeWidth="2.6">
        <path d="M19 9A8 8 0 0 0 5 8M5 8V3M5 8H10" />
        <path d="M5 15A8 8 0 0 0 19 16M19 16V21M19 16H14" />
      </g>
    ) : (
      <>
        <path className="ao-pic__red" d="M12 12L12 1A11 11 0 0 1 23 12Z" />
        <path className="ao-pic__yellow" d="M12 12L23 12A11 11 0 0 1 12 23Z" />
        <path className="ao-pic__green" d="M12 12L12 23A11 11 0 0 1 1 12Z" />
        <path className="ao-pic__blue" d="M12 12L1 12A11 11 0 0 1 12 1Z" />
        <circle cx="12" cy="12" r="11" fill="none" stroke="currentColor" strokeWidth="1.5" />
      </>
    )}
  </svg>
);

/** what the card says, once: a number, "+n", or (null) a pictogram alone */
const faceText = (card: TCard): string | null =>
  card.kind === "number"
    ? String(card.value)
    : card.kind === "plus2"
      ? "+2"
      : card.kind === "plus4"
        ? "+4"
        : card.kind === "plus7"
          ? "+7"
          : null;

export type AlloutCardState = "normal" | "dim";

type Props = {
  card: TCard;
  size?: "hand" | "table";
  selected?: boolean;
  /** unplayable right now: dimmed face, the colour stays on the edge */
  state?: AlloutCardState;
  /** the card just drawn */
  drawn?: boolean;
  /** on the table: the colour named for a colourless card — the card takes it */
  chosen?: AlloutColor;
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type" | "children">;

export const AlloutCardFace = ({ card, size = "hand", selected, state = "normal", drawn, chosen, onClick, className, ...rest }: Props) => {
  const t = useT();
  const text = faceText(card);
  const own = cardColor(card);
  const named = own === "wild" && chosen ? chosen : null;
  const color = named ?? own;
  const name =
    card.kind === "number"
      ? `${t(`allout.color.${card.color}`)} ${card.value}`
      : color !== "wild"
        ? `${t(`allout.color.${color}`)} ${t(`allout.card.${card.kind}`)}`
        : t(`allout.card.${card.kind}`);
  const cls = cx(
    "ao-card",
    `ao-card--${size}`,
    `ao-card--${color}`,
    named && "is-named",
    selected && "is-sel",
    state === "dim" && "is-dim",
    drawn && "is-drawn",
    className,
  );
  const body =
    text !== null ? (
      <span className="ao-card__v">{text}</span>
    ) : (
      <Pictogram kind={card.kind as "shield" | "reflect" | "exchange" | "reverse" | "wild"} />
    );
  const data = { "data-card": card.id, "data-kind": card.kind, "data-color": color };
  return onClick ? (
    <button
      {...rest}
      {...data}
      type="button"
      className={cls}
      aria-label={name}
      aria-pressed={!!selected}
      aria-disabled={state === "dim" || undefined}
      onClick={onClick}
    >
      {body}
    </button>
  ) : (
    <span {...data} className={cls} role="img" aria-label={name}>
      {body}
    </span>
  );
};

/** the shape that always goes with a colour NAME (chips, the colour picker) */
export const ColorShape = ({ color }: { color: "red" | "yellow" | "blue" | "green" }) => (
  <svg className="ao-shape" viewBox="0 0 16 16" aria-hidden="true">
    {color === "red" ? (
      <circle cx="8" cy="8" r="7" />
    ) : color === "yellow" ? (
      <path d="M8 1L15 15H1Z" />
    ) : color === "blue" ? (
      <rect x="1.5" y="1.5" width="13" height="13" />
    ) : (
      <path d="M8 0.5L15.5 8L8 15.5L0.5 8Z" />
    )}
  </svg>
);

export const DirectionIcon = ({ clockwise }: { clockwise: boolean }) => (
  <svg className={`ao-dir${clockwise ? "" : " ao-dir--ccw"}`} viewBox="0 0 24 24" aria-hidden="true">
    <path d="M20 12A8 8 0 1 1 15 4.6" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
    <path d="M14 1.5L18.5 5.5L13 7.5Z" fill="currentColor" />
  </svg>
);
