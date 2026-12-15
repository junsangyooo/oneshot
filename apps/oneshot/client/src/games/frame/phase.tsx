import type { CSSProperties, ReactNode } from "react";
import type { GameId } from "@oneshot/shared";
import { gameTitle, lookup, useLangStore, useT } from "../../i18n";
import { gameHowto } from "../../room/gameInfo";
import { Avatar, Chip, Icon, IconButton, NickText } from "../../ui/kit";
import type { IconName } from "../../ui/kit";
import { useRoomStore } from "../../app/useRoomStore";
import { useFrame } from "./GameFrame";

const cx = (...parts: Array<string | false | null | undefined>): string => parts.filter(Boolean).join(" ");

/* =========================================================
   Shared phase kit: the setup step, and result rows for a
   round result (inside the frame's stage) and the final
   results screen. Games fill these with data; they do not
   draw their own setup panel or ranking table.
   ========================================================= */

/* ---------- setup ---------- */

/** One option: label (+ range / lock reason) on the left, a kit control
    (Stepper · Segmented · Toggle) on the right. `disabledReason` dims the row. */
export const SetupRow = ({
  label,
  hint,
  disabledReason,
  children,
}: {
  label: string;
  hint?: string;
  disabledReason?: string | null;
  children: ReactNode;
}) => (
  <div className={cx("gf-setrow", disabledReason && "is-disabled")}>
    <div className="gf-setrow__label">
      <span>{label}</span>
      {disabledReason || hint ? <small>{disabledReason ?? hint}</small> : null}
    </div>
    <div className="gf-setrow__control">{children}</div>
  </div>
);

/** A pick-one option drawn as a card (mode, deck, topic …). */
export const ChoiceCard = ({
  title,
  sub,
  icon,
  selected,
  adult = false,
  disabled = false,
  onSelect,
}: {
  title: string;
  sub?: string;
  icon?: IconName;
  selected: boolean;
  adult?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}) => (
  <button
    type="button"
    role="radio"
    aria-checked={selected}
    className={cx("gf-choice", selected && "is-on")}
    disabled={disabled}
    onClick={onSelect}
  >
    {icon ? <Icon name={icon} /> : null}
    <span className="gf-choice__text">
      <span className="gf-choice__title">
        {title}
        {adult ? <Chip kind="adult">19+</Chip> : null}
      </span>
      {sub ? <span className="gf-choice__sub">{sub}</span> : null}
    </span>
    {selected ? <Icon name="check" className="gf-choice__check" /> : null}
  </button>
);

export const ChoiceGroup = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="gf-choices" role="radiogroup" aria-label={label}>
    {children}
  </div>
);

/** The three-line rules preview everyone sees during setup. The full rules
    are the top bar's ? (always one tap away), so the preview links nowhere. */
const RulesPreview = ({
  gameId,
  compact = false,
}: {
  gameId: GameId;
  /** only the one hint: for the host on a phone, whose stage is already full
      of options (the full text is the top bar's ?) */
  compact?: boolean;
}) => {
  const lang = useLangStore((s) => s.lang);
  const howto = gameHowto(lang, gameId);
  const hint = lookup(lang, `gamehint.${gameId}`);
  return (
    <section className={cx("gf-preview", compact && "gf-preview--compact")}>
      {compact ? null : (
        <ol className="gf-preview__lines">
          {howto.lines.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ol>
      )}
      {hint ? (
        <Chip kind="warning" icon="warning">
          {hint}
        </Chip>
      ) : null}
    </section>
  );
};

export type SetupSummaryItem = { icon?: IconName; label: string };

/** Stage content of the setup step.
    Host: the option rows (children) in a card that works like a dialog — its
    ✕ closes the setup and goes back to the lobby's game picker (nothing is
    dealt yet) — + the rules preview.
    Guests: the current choices as chips + the rules preview. */
export const SetupStage = ({
  gameId,
  isHost,
  summary,
  children,
}: {
  gameId: GameId;
  isHost: boolean;
  /** what the host has chosen so far, as chips for everyone else */
  summary?: SetupSummaryItem[];
  /** SetupRow / ChoiceGroup elements — rendered for the host only */
  children?: ReactNode;
}) => {
  const t = useT();
  const lang = useLangStore((s) => s.lang);
  const { band } = useFrame();
  const send = useRoomStore((state) => state.send);
  // nothing is dealt yet: closing the setup goes back to the lobby, picker open
  // (the same step as the ⋯ menu's 다른 게임)
  const close = () => {
    useRoomStore.getState().setPickerRequested(true);
    send({ type: "room:returnToLobby" });
  };
  return (
  <div className={cx("gf-setup", isHost ? "gf-setup--host" : "gf-setup--guest")}>
    {isHost ? (
      <section className="gf-setup__options" aria-label={t("frame.setup.title")}>
        <div className="gf-setup__head">
          <h2 className="gf-setup__title">{gameTitle(lang, gameId, gameId)}</h2>
          <IconButton icon="close" label={t("frame.setup.close")} className="gf-setup__close" onClick={close} />
        </div>
        {children}
      </section>
    ) : summary && summary.length > 0 ? (
      <div className="gf-setup__summary">
        {summary.map((item, i) => (
          <Chip key={i} icon={item.icon}>
            {item.label}
          </Chip>
        ))}
      </div>
    ) : null}
    <RulesPreview gameId={gameId} compact={isHost && (band === "phone" || band === "landscape")} />
  </div>
  );
};

/* ---------- results ---------- */

export type ResultRowData = {
  id: string;
  /** `null` = unranked (co-op results): the rank cell stays empty */
  rank: number | null;
  nickname: string;
  avatarKey?: string | null;
  me?: boolean;
  /** top rank: trophy + accent fill */
  first?: boolean;
  /** the single bottom rank: warning fill + "꼴찌" */
  last?: boolean;
  offline?: boolean;
  /** left the game by forfeiting (기권): listed below everyone who stayed,
   * with "—" in the rank cell instead of a number */
  forfeited?: boolean;
  /** short tag after the name ("자동") */
  tag?: string | null;
  /** main value at the end of the row ("11", "5+6 = 11") */
  value?: ReactNode;
  /** small second value ("누적 3") */
  sub?: string | null;
};

/** One ranking row. Same markup for a round result and the final results. */
export const ResultRow = ({ row, as: Tag = "li" }: { row: ResultRowData; as?: "li" | "div" }) => {
  const t = useT();
  return (
    <Tag
      className={cx(
        "result-row",
        row.first && "is-first",
        row.last && "is-last",
        row.me && "is-me",
        row.offline && "is-off",
        row.forfeited && "is-forfeit",
      )}
      data-player={row.id}
      data-forfeit={row.forfeited ? "1" : undefined}
    >
      {/* a forfeiter has no place (they are listed last, "기권"): a dash, not a number */}
      <span className="result-row__rank">
        {row.forfeited ? "—" : row.first ? <Icon name="trophy" /> : (row.rank ?? "")}
      </span>
      <Avatar avatarKey={row.avatarKey} size="sm" />
      <span className="result-row__name">
        {row.me ? <Chip kind="me">{t("seat.me")}</Chip> : null}
        <NickText className="result-row__nick" name={row.nickname} />
        {row.tag ? <span className="result-row__tag">{row.tag}</span> : null}
        {row.last ? <Chip kind="last">{t("results.last")}</Chip> : null}
      </span>
      {row.value !== undefined && row.value !== null ? (
        <span className="result-row__score">
          {row.value}
          {row.sub ? <small className="result-row__sub">{row.sub}</small> : null}
        </span>
      ) : null}
    </Tag>
  );
};

/** Marks first / single-last on rows that carry only a rank. */
export const markEnds = <T extends { rank: number }>(rows: T[]): Array<T & { first: boolean; last: boolean }> => {
  const sorted = [...rows].sort((a, b) => a.rank - b.rank);
  const top = sorted[0]?.rank;
  const bottom = sorted.length > 2 ? sorted[sorted.length - 1]!.rank : null;
  const singleBottom = bottom !== null && sorted.filter((row) => row.rank === bottom).length === 1 ? bottom : null;
  return sorted.map((row) => ({
    ...row,
    first: row.rank === top,
    last: singleBottom !== null && row.rank === singleBottom && row.rank !== top,
  }));
};

/** Round result: the ranking fills the stage and shrinks to fit (rows get
    denser, then split into columns) before it ever scrolls. */
export const RoundResult = ({
  rows,
  note,
}: {
  rows: ResultRowData[];
  /** e.g. a tie-break explanation */
  note?: ReactNode;
}) => {
  const density = rows.length > 16 ? "micro" : rows.length > 8 ? "dense" : "regular";
  return (
    <div
      className={`gf-result gf-result--${density}`}
      data-rows={rows.length}
      style={
        {
          "--gf-rows-2": Math.ceil(rows.length / 2),
          "--gf-rows-3": Math.ceil(rows.length / 3),
        } as CSSProperties
      }
    >
      <ol className="gf-result__rows">
        {rows.map((row) => (
          <ResultRow key={row.id} row={row} />
        ))}
      </ol>
      {note ? <div className="gf-result__note">{note}</div> : null}
    </div>
  );
};
