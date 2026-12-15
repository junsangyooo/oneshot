import { memo, useRef } from "react";
import type { ReactNode } from "react";
import { fmt, useT } from "../../i18n";
import { Avatar, Chip, Icon, NickText } from "../../ui/kit";
import type { AvatarSize } from "../../ui/kit";
import { compactSeats, turnWindow } from "./layout";
import type { FrameSeat, PlayerVariant, SizeBand } from "./layout";

const cx = (...parts: Array<string | false | null | undefined>): string => parts.filter(Boolean).join(" ");

/* ---------- one seat ----------
   shape "col" = avatar over name (strip, rows, grid, turn window)
   shape "row" = avatar beside name + one sub line (rail, all-players sheet)
   `dense` seats keep only the two most important marks:
   offline > turn / must-act > count > pass / done / note > host. */
export type SeatShape = "col" | "row";
export type SeatSize = "lg" | "md" | "sm";

type Mark = "offline" | "turn" | "must" | "count" | "pass" | "done" | "note" | "host";

const marksOf = (seat: FrameSeat, dense: boolean): Set<Mark> => {
  const marks: Mark[] = [];
  if (seat.offline) marks.push("offline");
  if (seat.state === "turn") marks.push("turn");
  if (seat.state === "must") marks.push("must");
  if (seat.count) marks.push("count");
  if (seat.state === "pass") marks.push("pass");
  if (seat.state === "done") marks.push("done");
  if (seat.note) marks.push("note");
  if (seat.host || seat.tempHost) marks.push("host");
  return new Set(dense ? marks.slice(0, 2) : marks);
};

export type SeatProps = {
  seat: FrameSeat;
  shape?: SeatShape;
  size?: SeatSize;
  dense?: boolean;
  /** extra words for the row shape ("3번째") */
  sub?: string;
  onPress?: () => void;
  disabled?: boolean;
  disabledReason?: string;
};

/* Seats are rebuilt as new objects on every frame render (seatsFromRoom), so
   they compare by their fields: a room update that changes one seat re-renders
   that seat only. A press handler compares by identity — the frame's displays
   hand stable ones down; a game that passes an inline one simply re-renders. */
const sameFields = <T extends object>(a: T, b: T): boolean => {
  if (a === b) return true;
  const ka = Object.keys(a) as Array<keyof T>;
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every((k) => Object.is(a[k], b[k]));
};
const sameSeatProps = (a: SeatProps, b: SeatProps): boolean => {
  const { seat: sa, ...ra } = a;
  const { seat: sb, ...rb } = b;
  return sameFields(sa, sb) && sameFields(ra, rb);
};

const SeatView = ({
  seat,
  shape = "col",
  size = "md",
  dense = false,
  sub,
  onPress,
  disabled = false,
  disabledReason,
}: SeatProps) => {
  const t = useT();
  const marks = marksOf(seat, dense);
  const avatarSize: AvatarSize = size === "lg" ? "lg" : size === "md" ? "md" : "sm";
  const words: string[] = [];
  if (seat.count && marks.has("count")) words.push(seat.count);
  if (marks.has("note") && seat.note) words.push(seat.note);
  if (marks.has("pass")) words.push(t("frame.seat.pass"));
  if (marks.has("done")) words.push(t("frame.seat.done"));

  const face = (
    <span className="gf-seat__face">
      <Avatar avatarKey={seat.avatarKey} size={avatarSize} />
      {seat.king ? (
        <span className="gf-seat__pin gf-seat__pin--crown" title={t("frame.seat.king")}>
          <Icon name="crown" />
        </span>
      ) : marks.has("host") ? (
        <span
          className="gf-seat__pin gf-seat__pin--flag"
          title={t(seat.tempHost && !seat.host ? "role.temp" : "role.host")}
        >
          <Icon name="flag" />
        </span>
      ) : null}
      {marks.has("turn") ? (
        <span className="gf-seat__pin gf-seat__pin--turn" title={t("frame.seat.turn")}>
          <span className="gf-seat__play" aria-hidden="true" />
        </span>
      ) : marks.has("must") ? (
        <span className="gf-seat__pin gf-seat__pin--must" title={t("frame.seat.must")}>
          <Icon name="clock" />
        </span>
      ) : marks.has("done") && shape === "col" ? (
        <span className="gf-seat__pin gf-seat__pin--done" title={t("frame.seat.done")}>
          <Icon name="check" />
        </span>
      ) : null}
      {marks.has("offline") ? <span className="gf-seat__tag gf-seat__tag--off">{t("frame.seat.offline")}</span> : null}
      {/* acting host: the word sits on the avatar, so it never costs the seat
          its hand count (dense seats drop the flag pin first, not this) */}
      {seat.tempHost && !seat.host && !marks.has("offline") ? (
        <span className="gf-seat__tag gf-seat__tag--temp">{t("frame.seat.temp")}</span>
      ) : null}
    </span>
  );
  const name = (
    <span className="gf-seat__name">
      {seat.me ? <Chip kind="me">{t("seat.me")}</Chip> : null}
      <NickText className="gf-seat__nick" name={seat.nickname} />
    </span>
  );
  const body: ReactNode =
    shape === "row" ? (
      <>
        {face}
        <span className="gf-seat__text">
          {name}
          {sub || words.length > 0 || disabledReason ? (
            <span className="gf-seat__sub">
              {[sub, ...words, marks.has("offline") ? t("frame.seat.offline") : null, disabledReason]
                .filter(Boolean)
                .join(" · ")}
            </span>
          ) : null}
        </span>
      </>
    ) : (
      <>
        {face}
        {name}
        {words.length > 0 ? <span className="gf-seat__count">{words[0]}</span> : null}
      </>
    );
  const className = cx(
    "gf-seat",
    `gf-seat--${shape}`,
    `gf-seat--${size}`,
    seat.me && "is-me",
    seat.state === "turn" && "is-turn",
    seat.state === "must" && "is-must",
    seat.state === "done" && "is-done",
    seat.state === "pass" && "is-pass",
    seat.state === "out" && "is-out",
    seat.offline && "is-off",
    disabled && "is-unpickable",
  );
  return onPress ? (
    <button
      type="button"
      className={cx(className, "is-pressable")}
      data-seat={seat.id}
      aria-disabled={disabled || undefined}
      title={disabledReason}
      onClick={disabled ? undefined : onPress}
    >
      {body}
    </button>
  ) : (
    <div className={className} data-seat={seat.id}>
      {body}
    </div>
  );
};

export const Seat = memo(SeatView, sameSeatProps);

/* ---------- "+n" ---------- */
const MoreButton = ({ hidden, total, onPress }: { hidden: number; total: number; onPress: () => void }) => {
  const t = useT();
  return (
    <button
      type="button"
      className="gf-more"
      aria-label={fmt(t("frame.players.moreLabel"), { n: total })}
      onClick={onPress}
    >
      +{hidden}
    </button>
  );
};

/* how many seats a compact display keeps before "+n" */
const COMPACT_CAPACITY: Record<SizeBand, number> = { phone: 5, landscape: 4, tablet: 9, wide: 22 };

/* ---------- the display ---------- */
export type SeatPress = {
  /** every seat becomes a button (host seat menu, or picking a target) */
  onPress: (seat: FrameSeat) => void;
  /** when set, only these seats can be pressed */
  candidates?: string[];
  /** picking a target: seats outside `candidates` are dimmed (with a reason).
      Otherwise they are simply not buttons. */
  picking?: boolean;
  reasonFor?: (seat: FrameSeat) => string | undefined;
};

type PlayerDisplayProps = {
  seats: FrameSeat[];
  variant: PlayerVariant;
  band: SizeBand;
  /** no turns (co-op): the rail does not number the seats */
  unordered?: boolean;
  /** turn order in play direction (defaults to seat order); used by the turn window */
  order?: string[];
  press?: SeatPress;
  onMore: () => void;
};

const sameList = <T,>(a: readonly T[] | undefined, b: readonly T[] | undefined, same: (x: T, y: T) => boolean): boolean =>
  a === b || (!!a && !!b && a.length === b.length && a.every((x, i) => same(x, b[i]!)));

/* Re-render only when what it shows changed: seats by their fields, the press
   by its parts (the frame keeps `onPress` / `onMore` stable). */
const samePlayerDisplay = (a: PlayerDisplayProps, b: PlayerDisplayProps): boolean =>
  a.variant === b.variant &&
  a.band === b.band &&
  a.unordered === b.unordered &&
  a.onMore === b.onMore &&
  sameList(a.seats, b.seats, sameFields) &&
  sameList(a.order, b.order, Object.is) &&
  (a.press === b.press ||
    (!!a.press &&
      !!b.press &&
      a.press.onPress === b.press.onPress &&
      a.press.picking === b.press.picking &&
      a.press.reasonFor === b.press.reasonFor &&
      sameList(a.press.candidates, b.press.candidates, Object.is)));

const PlayerDisplayView = ({ seats, variant, band, order, unordered, press, onMore }: PlayerDisplayProps) => {
  const t = useT();
  // one handler per seat id for as long as this display lives, so the seats'
  // memo holds; it calls whatever press / seat is current
  const latest = useRef({ press, seats });
  latest.current = { press, seats };
  const handlers = useRef(new Map<string, () => void>());
  const handlerFor = (id: string) => {
    let handler = handlers.current.get(id);
    if (!handler) {
      handler = () => {
        const { press: now, seats: list } = latest.current;
        const seat = list.find((s) => s.id === id);
        if (now && seat) now.onPress(seat);
      };
      handlers.current.set(id, handler);
    }
    return handler;
  };
  if (variant === "none" || seats.length === 0) return null;
  const byId = new Map(seats.map((seat) => [seat.id, seat]));
  const pressProps = (seat: FrameSeat) => {
    if (!press) return {};
    const pickable = !press.candidates || press.candidates.includes(seat.id);
    if (!pickable && !press.picking) return {};
    return {
      onPress: handlerFor(seat.id),
      disabled: !pickable,
      disabledReason: pickable ? undefined : press.reasonFor?.(seat),
    };
  };
  const label = fmt(t("frame.players.all"), { n: seats.length });

  if (variant === "window") {
    const ids = order && order.length > 0 ? order.filter((id) => byId.has(id)) : seats.map((seat) => seat.id);
    const turnId = seats.find((seat) => seat.state === "turn")?.id ?? null;
    const meId = seats.find((seat) => seat.me)?.id ?? null;
    const win = turnWindow(ids, turnId, meId);
    const hidden = seats.length - [win.prev, win.current, ...win.next, win.me].filter(Boolean).length;
    const cell = (id: string | null, size: SeatSize) => {
      const seat = id ? byId.get(id) : null;
      return seat ? <Seat key={seat.id} seat={seat} size={size} dense {...pressProps(seat)} /> : null;
    };
    return (
      <div className="gf-players gf-players--window" role="group" aria-label={label} data-seats={seats.length}>
        {cell(win.prev, "sm")}
        {cell(win.current, "lg")}
        {win.next.map((id) => cell(id, "sm"))}
        {win.me ? <span className="gf-players__gap" aria-hidden="true" /> : null}
        {cell(win.me, "md")}
        {hidden > 0 ? <MoreButton hidden={hidden} total={seats.length} onPress={onMore} /> : null}
      </div>
    );
  }

  if (variant === "compact" || variant === "railCompact") {
    const { shown, hidden } = compactSeats(seats, COMPACT_CAPACITY[band]);
    return (
      <div className={`gf-players gf-players--${variant}`} role="group" aria-label={label} data-seats={seats.length}>
        {shown.map((seat) => (
          <Seat key={seat.id} seat={seat} size="sm" dense {...pressProps(seat)} />
        ))}
        {hidden > 0 ? <MoreButton hidden={hidden} total={seats.length} onPress={onMore} /> : null}
      </div>
    );
  }

  if (variant === "rail") {
    return (
      <div className="gf-players gf-players--rail" role="group" aria-label={label} data-seats={seats.length}>
        {seats.map((seat, i) =>
          band === "landscape" ? (
            <Seat key={seat.id} seat={seat} size="sm" dense {...pressProps(seat)} />
          ) : (
            <Seat
              key={seat.id}
              seat={seat}
              shape="row"
              size="sm"
              sub={unordered ? undefined : fmt(t("frame.seat.nth"), { n: i + 1 })}
              {...pressProps(seat)}
            />
          ),
        )}
      </div>
    );
  }

  const dense = variant === "rows2" || variant === "rail2" || seats.length > 12;
  const size: SeatSize = variant === "strip" || variant === "duo" || (variant === "grid" && !dense) ? "md" : "sm";
  return (
    <div
      className={`gf-players gf-players--${variant}`}
      role="group"
      aria-label={label}
      data-seats={seats.length}
      style={variant === "rows2" ? { gridTemplateColumns: `repeat(${Math.ceil(seats.length / 2)}, minmax(0, 1fr))` } : undefined}
    >
      {seats.map((seat) => (
        <Seat key={seat.id} seat={seat} size={size} dense={dense} {...pressProps(seat)} />
      ))}
    </div>
  );
};

export const PlayerDisplay = memo(PlayerDisplayView, samePlayerDisplay);
