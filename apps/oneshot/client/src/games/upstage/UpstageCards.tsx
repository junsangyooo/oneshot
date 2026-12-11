import { useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";
import type { UpstageCard } from "@oneshot/shared";
import { fmt, useT } from "../../i18n";
import type { SizeBand } from "../frame";
import type { Selection, Stack } from "./stacks";
import { stackRows } from "./stacks";

const cx = (...parts: Array<string | false | null | undefined>): string => parts.filter(Boolean).join(" ");

const Star = () => (
  <svg className="up-star" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M12 1L15 8L23 9L17 14L19 23L12 18L5 23L7 14L1 9L9 8Z" />
  </svg>
);

/** One card: the value once, centred, nothing else. */
export const UpCard = ({ value, size = "table" }: { value: UpstageCard["value"]; size?: "table" | "hand" }) => {
  const t = useT();
  return (
    <span
      className={cx("up-card", `up-card--${size}`, value === "star" && "up-card--star")}
      role="img"
      aria-label={value === "star" ? t("upstage.star") : String(value)}
      data-value={value}
    >
      {value === "star" ? <Star /> : <span className="up-card__v">{value}</span>}
    </span>
  );
};

const HOLD_MS = 480;

/* One stack of the hand. Tap = one more card of this number; long-press (or
   Backspace / Delete) clears it. Enter / Space arrive as a click, so the
   keyboard path needs nothing extra for the tap. */
const StackButton = ({
  stack,
  picked,
  dim,
  interactive,
  onTap,
  onClear,
}: {
  stack: Stack;
  picked: number;
  dim: boolean;
  interactive: boolean;
  onTap: (stack: Stack) => void;
  onClear: (stack: Stack) => void;
}) => {
  const t = useT();
  const hold = useRef<ReturnType<typeof setTimeout> | null>(null);
  const held = useRef(false);
  const count = stack.cards.length;
  const name = stack.key === "star" ? t("upstage.star") : String(stack.key);
  const label =
    `${name} ×${count}` + (picked > 0 ? ` · ${fmt(t("upstage.stack.pick"), { n: picked })}` : "");
  const body = (
    <>
      {stack.key === "star" ? <Star /> : <span className="up-card__v">{stack.key}</span>}
      {count > 1 ? <span className="up-stack__n">×{count}</span> : null}
      {picked > 0 ? <span className="up-stack__pick">{fmt(t("upstage.stack.pick"), { n: picked })}</span> : null}
    </>
  );
  const className = cx(
    "up-stack",
    stack.key === "star" && "up-stack--star",
    picked > 0 && "is-sel",
    dim && "is-dim",
  );
  if (!interactive) {
    return (
      <div className={className} role="img" aria-label={label} data-stack={stack.key} data-count={count}>
        {body}
      </div>
    );
  }
  const stop = () => {
    if (hold.current) clearTimeout(hold.current);
    hold.current = null;
  };
  const onPointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    held.current = false;
    stop();
    if (picked === 0 || (e.pointerType === "mouse" && e.button !== 0)) return;
    hold.current = setTimeout(() => {
      held.current = true; // the click that follows the release must not re-add
      hold.current = null;
      onClear(stack);
    }, HOLD_MS);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === "Backspace" || e.key === "Delete") {
      e.preventDefault();
      onClear(stack);
    }
  };
  return (
    <button
      type="button"
      className={className}
      aria-pressed={picked > 0}
      aria-disabled={dim || undefined}
      aria-label={label}
      data-stack={stack.key}
      data-count={count}
      data-picked={picked}
      onPointerDown={onPointerDown}
      onPointerUp={stop}
      onPointerLeave={stop}
      onPointerCancel={() => {
        stop();
        held.current = false;
      }}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={onKeyDown}
      onClick={() => {
        if (held.current) {
          held.current = false;
          return;
        }
        onTap(stack);
      }}
    >
      {body}
    </button>
  );
};

/** The hand as stacks. Phones: seven a row, then two rows; wider screens: one row. */
export const HandStacks = ({
  stacks,
  selection,
  dimOf,
  interactive,
  band,
  onTap,
  onClear,
}: {
  stacks: Stack[];
  selection: Selection;
  dimOf: (stack: Stack) => boolean;
  interactive: boolean;
  band: SizeBand;
  onTap: (stack: Stack) => void;
  onClear: (stack: Stack) => void;
}) => {
  /* How many 44px stacks one row really holds. Measured, not assumed: the hand
     is narrower beside a 2-column rail or the landscape dock, and a row that
     is one stack too long scrolls sideways instead of wrapping. */
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const [fits, setFits] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (!el) return;
    const measure = () => {
      const row = el.firstElementChild as HTMLElement | null;
      const cs = row ? getComputedStyle(row) : null;
      const gap = cs ? parseFloat(cs.columnGap) || 0 : 0;
      const pad = cs ? parseFloat(cs.paddingRight) || 0 : 0;
      const stack = parseFloat(getComputedStyle(el).getPropertyValue("--size-touch")) || 44;
      setFits(Math.max(1, Math.floor((el.clientWidth - pad + gap) / (stack + gap))));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [el]);
  const cap = band === "phone" || band === "landscape" ? 7 : 14;
  const rows = stackRows(stacks, Math.min(cap, fits ?? cap));
  return (
    <div className="up-hand" ref={setEl} data-stacks={stacks.length} data-rows={rows.length}>
      {rows.map((row, i) => (
        <div className="up-hand__row" key={i}>
          {row.map((stack) => (
            <StackButton
              key={stack.key}
              stack={stack}
              picked={selection[String(stack.key)] ?? 0}
              dim={dimOf(stack)}
              interactive={interactive}
              onTap={onTap}
              onClear={onClear}
            />
          ))}
        </div>
      ))}
    </div>
  );
};
