import type { CSSProperties, ReactNode } from "react";
import type { GameId } from "@oneshot/shared";
import { gameTitle, lookup, useLangStore, useT } from "../../i18n";
import { gameHowto } from "../../room/gameInfo";
import { Chip, Icon, IconButton } from "../../ui/kit";
import type { IconName } from "../../ui/kit";
import { useRoomStore } from "../../app/useRoomStore";
import { useFrame } from "./GameFrame";
import { ResultRow } from "./resultRow";
import type { ResultRowData } from "./resultRow";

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
  // (the same step as the ⋯ menu's 게임 변경)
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
