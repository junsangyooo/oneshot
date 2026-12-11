import { useEffect, useState } from "react";
import { useT } from "../../i18n";

const cx = (...parts: Array<string | false | null | undefined>): string => parts.filter(Boolean).join(" ");

/* how long a one-shot secret stays open before it covers itself again */
const SECRET_OPEN_MS = 5000;
const RING_LENGTH = 100.5; // 2πr for r = 16

/* Card back (geometry: product/_work/codex/cards4 generate.py `back`):
   three waves for pop, three pixel steps for arcade. Decoration only. */
const CardBack = () => (
  <svg className="sc-card__back" viewBox="10 4 32 36" preserveAspectRatio="none" aria-hidden="true">
    <g className="sc-card__back-pop">
      {[13, 22, 31].map((y) => (
        <path key={y} d={`M10 ${y}Q15.6 ${y - 12} 26 ${y}T42 ${y}`} />
      ))}
    </g>
    <g className="sc-card__back-arcade">
      {[13, 22, 31].map((y) => (
        <path key={y} d={`M10 ${y + 4}H21V${y - 4}H42`} />
      ))}
    </g>
  </svg>
);

/* A one-shot secret (liar word, king-game number).
   Covered it is a card back and the whole card is the tap target. Open it
   shows only the value, then covers itself after 5 s; it also covers itself
   whenever the page is hidden or shown again and whenever `resetKey` changes.
   The markup never depends on WHAT the secret is: every role renders the same
   elements and classes, and the value is not in the DOM while covered. */
export const SecretCard = ({
  value,
  resetKey,
  pinned = false,
}: {
  value: string;
  /** a new deal: cover again */
  resetKey?: string | number;
  /** the secret is public now (a named king-game target): stays open */
  pinned?: boolean;
}) => {
  const t = useT();
  const [openUntil, setOpenUntil] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const open = openUntil > now;

  useEffect(() => {
    setOpenUntil(0);
  }, [resetKey]);

  // back from another app / tab (or leaving): never come back to an open card
  useEffect(() => {
    const cover = () => setOpenUntil(0);
    document.addEventListener("visibilitychange", cover);
    window.addEventListener("pagehide", cover);
    return () => {
      document.removeEventListener("visibilitychange", cover);
      window.removeEventListener("pagehide", cover);
    };
  }, []);

  useEffect(() => {
    if (openUntil <= Date.now()) return;
    const timer = setInterval(() => setNow(Date.now()), 200);
    return () => clearInterval(timer);
  }, [openUntil]);

  const shown = pinned || open;
  const left = Math.max(1, Math.ceil((openUntil - now) / 1000));
  const toggle = () => {
    if (pinned) return;
    const at = Date.now();
    setNow(at);
    setOpenUntil(open ? 0 : at + SECRET_OPEN_MS);
  };

  return (
    <button
      type="button"
      className={cx("sc-card", shown ? "is-open" : "is-covered", pinned && "is-pinned")}
      aria-pressed={shown}
      aria-label={shown ? undefined : t("secret.show")}
      title={pinned ? undefined : shown ? t("secret.hide") : t("secret.show")}
      onClick={toggle}
    >
      {shown ? <span className="sc-card__value">{value}</span> : <CardBack />}
      {open && !pinned ? (
        <span className="sc-card__ring" aria-hidden="true">
          <svg viewBox="0 0 40 40">
            <circle className="sc-card__ring-track" cx="20" cy="20" r="16" />
            <circle
              key={openUntil}
              className="sc-card__ring-left"
              cx="20"
              cy="20"
              r="16"
              strokeDasharray={RING_LENGTH}
              transform="rotate(-90 20 20)"
            />
          </svg>
          <b>{left}</b>
        </span>
      ) : null}
    </button>
  );
};

/* A public fact in the secret card's place ("나는 왕"): same surface, short, not a button. */
export const OpenCard = ({ children }: { children: string }) => (
  <div className="sc-card sc-card--bar is-open">
    <span className="sc-card__value">{children}</span>
  </div>
);

/* Nothing to show here (a seat that joined after the deal). */
export const NoCard = ({ children }: { children: string }) => (
  <div className="sc-card sc-card--none">
    <span className="sc-card__note">{children}</span>
  </div>
);

/** Korean subject particle (이/가) for a name; "" for names that do not end in Hangul. */
export const subjectParticle = (word: string): string => {
  const code = word.charCodeAt(word.length - 1);
  if (Number.isNaN(code) || code < 0xac00 || code > 0xd7a3) return "";
  return (code - 0xac00) % 28 === 0 ? "가" : "이";
};
