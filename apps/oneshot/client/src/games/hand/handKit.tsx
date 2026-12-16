import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { TurnSecondsOption } from "@oneshot/shared";
import { TURN_SECONDS_OPTIONS } from "@oneshot/shared";
import { fmt, lookup, useT } from "../../i18n";
import type { Lang } from "../../i18n";
import { Segmented } from "../../ui/kit";
import { useLatest } from "../../ui/useLatest";
import { HandCover as FrameHandCover } from "../frame/cover";

/* Small parts the two hand games (upstage, allout) share: the card back, the
   hand cover, the one-line stage feed, the turn-time setup row and the rank
   label. Styles: hand.css (`.hk-*`, not game-scoped — both screens use them). */

/** "2등" / "2nd" — the wording lives in i18n (`rank.nth`); only the English
 * ordinal suffix is computed here. */
export const rankLabel = (lang: Lang, n: number): string => {
  const ord = n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th");
  return fmt(lookup(lang, "rank.nth") ?? "{n}", { n, ord });
};

const cx = (...parts: Array<string | false | null | undefined>): string => parts.filter(Boolean).join(" ");

/** A face-down card. Decoration only: three waves (pop) / stepped lines (arcade). */
export const CardBack = ({ className }: { className?: string }) => (
  <span className={cx("hk-back", className)} aria-hidden="true">
    <svg viewBox="0 0 52 76" preserveAspectRatio="xMidYMid meet">
      <g className="hk-back__pop" fill="none" strokeWidth="3" strokeLinecap="round">
        <path d="M10 29Q15.6 17 26 29T42 29" />
        <path d="M10 38Q15.6 26 26 38T42 38" />
        <path d="M10 47Q15.6 35 26 47T42 47" />
      </g>
      <g className="hk-back__arcade" fill="none" strokeWidth="2">
        <path d="M10 33H21V25H42" />
        <path d="M10 42H21V34H42" />
        <path d="M10 51H21V43H42" />
      </g>
    </svg>
  </span>
);

/* The hand cover lives in the frame (tile uses it too); these keep the
   hand games' imports and the card-back art in one place. */
export { useHandCover } from "../frame/cover";
export const HandCover = ({ label, onOpen }: { label: string; onOpen: () => void }) => (
  <FrameHandCover label={label} onOpen={onOpen} art={<CardBack />} />
);

/** Why the private zone is empty ("2등으로 다 털었어요"). */
export const HandNote = ({ title, sub }: { title: string; sub?: string | null }) => (
  <div className="hk-note">
    <p className="hk-note__title">{title}</p>
    {sub ? <p className="hk-note__sub">{sub}</p> : null}
  </div>
);

/** One-line stage feed ("모두 패스"): shows the latest line for a few seconds. */
export const useFeed = (ms = 3600): readonly [{ id: number; text: string } | null, (text: string) => void] => {
  const [feed, setFeed] = useState<{ id: number; text: string } | null>(null);
  const seq = useRef(0);
  useEffect(() => {
    if (!feed) return;
    const timer = setTimeout(() => setFeed((now) => (now?.id === feed.id ? null : now)), ms);
    return () => clearTimeout(timer);
  }, [feed, ms]);
  const push = useCallback((text: string) => {
    seq.current += 1;
    setFeed({ id: seq.current, text });
  }, []);
  return [feed, push] as const;
};

export const StageFeed = ({ feed, icon }: { feed: { id: number; text: string } | null; icon?: ReactNode }) =>
  feed ? (
    <div className="hk-feed" role="status" key={feed.id}>
      {icon}
      <span>{feed.text}</span>
    </div>
  ) : null;

/** Setup row both hand games share: seconds per turn (0 = no limit). */
export const TurnSecondsRow = ({ value, onChange }: { value: TurnSecondsOption; onChange: (v: TurnSecondsOption) => void }) => {
  const t = useT();
  return (
    <div className="hk-turnrow">
      <div className="hk-turnrow__label">
        <span>{t("hand.setup.turn")}</span>
        <small>{t("hand.setup.turnUnit")}</small>
      </div>
      <Segmented
        label={t("hand.setup.turn")}
        options={TURN_SECONDS_OPTIONS.map((sec) => ({ value: String(sec), label: sec === 0 ? t("hand.setup.unlimited") : String(sec) }))}
        value={String(value)}
        onChange={(v) => onChange(Number(v) as TurnSecondsOption)}
      />
      <small className="hk-turnrow__hint">{t("hand.setup.turnHint")}</small>
    </div>
  );
};

/** Fires once per new `lastAuto.seq` (never for the one present at mount). */
export const useAutoNotice = <T extends { seq: number }>(last: T | null | undefined, onNew: (last: T) => void): void => {
  const seen = useRef<number | null>(null);
  // keyed on the sequence alone: `last` and `onNew` change identity on every
  // broadcast / render, and the notice must fire once per seq
  const live = useLatest({ last, onNew });
  const seq = last?.seq ?? 0;
  useEffect(() => {
    const now = live.current;
    if (seen.current !== null && now.last && seq !== seen.current) now.onNew(now.last);
    seen.current = seq;
  }, [seq, live]);
};
