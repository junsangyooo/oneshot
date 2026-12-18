import { memo, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { fmt, useT } from "../../i18n";
import { Avatar, Icon, NickText } from "../../ui/kit";
import type { AvatarSize } from "../../ui/kit";
import { chipSeats, compactSeats, lineSeats, turnWindow } from "./layout";
import type { FrameSeat, PlayerVariant, SizeBand } from "./layout";

const cx = (...parts: Array<string | false | null | undefined>): string => parts.filter(Boolean).join(" ");

/* ---------- one seat ----------
   shape "col" = avatar over name (strip, rows, grid, turn window)
   shape "row" = avatar beside name + one sub line (rail, all-players sheet)
   shape "mini" = a 44px cell, avatar only (the opponents' line): the count rides
   on the avatar's lower edge, one state pin, the name in its label
   `dense` seats keep only the two most important marks:
   offline > turn / must-act > count > pass / done / note > host. */
export type SeatShape = "col" | "row" | "mini";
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
const sameList = <T,>(a: readonly T[] | undefined, b: readonly T[] | undefined, same: (x: T, y: T) => boolean): boolean =>
  a === b || (!!a && !!b && a.length === b.length && a.every((x, i) => same(x, b[i]!)));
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

  if (shape === "mini") return <MiniSeat seat={seat} onPress={onPress} disabled={disabled} disabledReason={disabledReason} />;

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
      {/* (the seat is lit in my colour: the word is for screen readers) */}
      {seat.me ? <span className="sr-only">{t("seat.me")}</span> : null}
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

/* what a seat is doing, in words: a mini seat's label (it shows no name) */
const seatWords = (t: (key: string) => string, seat: FrameSeat): string[] =>
  [
    seat.nickname,
    seat.me ? t("seat.me") : null,
    seat.count,
    seat.note,
    seat.state === "turn"
      ? t("frame.seat.turn")
      : seat.state === "must"
        ? t("frame.seat.must")
        : seat.state === "pass"
          ? t("frame.seat.pass")
          : seat.state === "done"
            ? t("frame.seat.done")
            : null,
    seat.offline ? t("frame.seat.offline") : null,
    seat.king ? t("frame.seat.king") : seat.host ? t("role.host") : seat.tempHost ? t("role.temp") : null,
  ].filter((word): word is string => !!word);

/* One cell of the opponents' line: 44px square, a 32px avatar, the hand count
   on its lower edge, one state pin (offline > turn > must > pass > done) and
   the host's flag. Turn = the cell takes the turn colour. */
const MiniSeat = ({
  seat,
  onPress,
  disabled = false,
  disabledReason,
}: Pick<SeatProps, "seat" | "onPress" | "disabled" | "disabledReason">) => {
  const t = useT();
  const label = [...seatWords(t, seat), disabledReason].filter(Boolean).join(" · ");
  const pill = seat.count ?? seat.note ?? null;
  const pin = seat.offline ? (
    <span className="gf-seat__pin gf-seat__pin--off">
      <Icon name="offline" />
    </span>
  ) : seat.state === "turn" ? (
    <span className="gf-seat__pin gf-seat__pin--turn">
      <span className="gf-seat__play" />
    </span>
  ) : seat.state === "must" ? (
    <span className="gf-seat__pin gf-seat__pin--must">
      <Icon name="clock" />
    </span>
  ) : seat.state === "pass" ? (
    <span className="gf-seat__pin gf-seat__pin--pass">
      <Icon name="minus" />
    </span>
  ) : seat.state === "done" ? (
    <span className="gf-seat__pin gf-seat__pin--done">
      <Icon name="check" />
    </span>
  ) : null;
  const flag = seat.king ? (
    <span className="gf-seat__pin gf-seat__pin--crown">
      <Icon name="crown" />
    </span>
  ) : seat.host ? (
    <span className="gf-seat__pin gf-seat__pin--flag">
      <Icon name="flag" />
    </span>
  ) : seat.tempHost ? (
    <span className="gf-seat__pin gf-seat__pin--flag gf-seat__pin--temp">
      <Icon name="flag" />
      {t("frame.seat.temp")}
    </span>
  ) : null;
  const body = (
    <span className="gf-seat__face" aria-hidden="true">
      <Avatar avatarKey={seat.avatarKey} size="sm" />
      {pin}
      {flag}
      {pill ? <span className="gf-seat__count">{pill}</span> : null}
    </span>
  );
  const className = cx(
    "gf-seat",
    "gf-seat--mini",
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
      aria-label={label}
      aria-disabled={disabled || undefined}
      title={label}
      onClick={disabled ? undefined : onPress}
    >
      {body}
    </button>
  ) : (
    <div className={className} data-seat={seat.id} role="img" aria-label={label} title={label}>
      {body}
    </div>
  );
};

export const Seat = memo(SeatView, sameSeatProps);

/* ---------- "+n" ---------- */
const MoreButton = ({
  hidden,
  total,
  offline = 0,
  onPress,
}: {
  hidden: number;
  total: number;
  /** offline seats among the hidden ones: a dot, so the mark never disappears */
  offline?: number;
  onPress: () => void;
}) => {
  const t = useT();
  return (
    <button
      type="button"
      className="gf-more"
      aria-label={
        offline > 0
          ? `${fmt(t("frame.players.moreLabel"), { n: total })} · ${fmt(t("frame.players.offlineN"), { n: offline })}`
          : fmt(t("frame.players.moreLabel"), { n: total })
      }
      onClick={onPress}
    >
      +{hidden}
      {offline > 0 ? (
        <span className="gf-more__off" aria-hidden="true">
          <Icon name="offline" />
        </span>
      ) : null}
    </button>
  );
};

/* ---------- the top-bar chip (board games on phones) ----------
   1 other: their face + their progress ("28/81", "1등", "포기").
   2+: up to three overlapping faces with a badge each (offline, place, ✓) + "+n".
   One 44px button; it opens the all-players sheet (progress per player, and
   the host's seat menu). My own progress is in the status line, not here. */
const ChipBadge = ({ seat }: { seat: FrameSeat }) =>
  seat.offline ? (
    <span className="gf-chip__badge gf-chip__badge--off">
      <Icon name="offline" />
    </span>
  ) : seat.place ? (
    <span className="gf-chip__badge gf-chip__badge--place">{seat.place}</span>
  ) : seat.state === "done" ? (
    <span className="gf-chip__badge gf-chip__badge--done">
      <Icon name="check" />
    </span>
  ) : null;

const PlayerChipView = ({ seats, onOpen }: { seats: FrameSeat[]; onOpen: () => void }) => {
  const t = useT();
  const { others, shown, hidden, hiddenOffline } = chipSeats(seats);
  if (others === 0) return null;
  const one = others === 1 ? shown[0]! : null;
  const value = one ? (one.count ?? one.note ?? null) : null;
  // the faces, badges and value are drawn for the eye only: the label says the same in words
  const offline = seats.filter((seat) => !seat.me && seat.offline).length;
  const finished = seats.filter((seat) => !seat.me && (seat.place || seat.state === "done")).length;
  const label = [
    fmt(t("frame.players.chip"), { n: seats.length }),
    one ? [one.nickname, value, one.offline ? t("frame.seat.offline") : null].filter(Boolean).join(" ") : null,
    !one && finished > 0 ? fmt(t("frame.players.doneN"), { n: finished }) : null,
    !one && offline > 0 ? fmt(t("frame.players.offlineN"), { n: offline }) : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <button
      type="button"
      className={cx("gf-chip", one && "gf-chip--one")}
      data-seats={seats.length}
      aria-haspopup="dialog"
      aria-label={label}
      title={label}
      onClick={onOpen}
    >
      <span className="gf-chip__faces" aria-hidden="true">
        {shown.map((seat) => (
          <span
            key={seat.id}
            className={cx(
              "gf-chip__face",
              seat.offline && "is-off",
              seat.state === "out" && "is-out",
              seat.state === "turn" && "is-turn",
            )}
            data-seat={seat.id}
          >
            <Avatar avatarKey={seat.avatarKey} size="sm" />
            {one && !one.offline ? null : <ChipBadge seat={seat} />}
          </span>
        ))}
      </span>
      {one ? (
        value ? (
          // numbers read in the numeral face; words ("푸는 중", "Solving") in the body face, which is narrower
          <span className={`gf-chip__value${typeof value === "string" && /\p{L}/u.test(value) ? " gf-chip__value--word" : ""}`} aria-hidden="true">
            {value}
          </span>
        ) : null
      ) : hidden > 0 ? (
        <span className="gf-chip__more" aria-hidden="true">
          +{hidden}
          {hiddenOffline > 0 ? (
            <span className="gf-chip__badge gf-chip__badge--off">
              <Icon name="offline" />
            </span>
          ) : null}
        </span>
      ) : null}
    </button>
  );
};

export const PlayerChip = memo(
  PlayerChipView,
  (a, b) => a.onOpen === b.onOpen && sameList(a.seats, b.seats, sameFields),
);

/* ---------- the opponents' line (table games on a portrait phone) ----------
   One row of 44px cells: everyone but me, the table as seen from my chair.
   It measures its width (never assumes a count per row, AGENTS §3-9) and keeps
   the turn seat, must-act and offline seats when they do not all fit. */
const LINE_CELL_PX = 44;
const LINE_GAP_PX = 4;

const LineDisplay = ({
  seats,
  label,
  pressProps,
  onMore,
}: {
  seats: FrameSeat[];
  label: string;
  pressProps: (seat: FrameSeat) => Partial<SeatProps>;
  onMore: () => void;
}) => {
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const [capacity, setCapacity] = useState(7);
  useLayoutEffect(() => {
    if (!el) return;
    const read = () => {
      const width = el.clientWidth;
      if (width > 0) setCapacity(Math.max(2, Math.floor((width + LINE_GAP_PX) / (LINE_CELL_PX + LINE_GAP_PX))));
    };
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  const { shown, hidden, hiddenOffline } = lineSeats(seats, capacity);
  return (
    <div ref={setEl} className="gf-players gf-players--line" role="group" aria-label={label} data-seats={seats.length}>
      {shown.map((seat) => (
        <Seat key={seat.id} seat={seat} shape="mini" {...pressProps(seat)} />
      ))}
      {hidden > 0 ? <MoreButton hidden={hidden} total={seats.length} offline={hiddenOffline} onPress={onMore} /> : null}
    </div>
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
  // the chip lives in the top bar (GameFrame draws PlayerChip there)
  if (variant === "none" || variant === "chip" || seats.length === 0) return null;
  const byId = new Map(seats.map((seat) => [seat.id, seat]));
  const pressProps = (seat: FrameSeat): Partial<SeatProps> => {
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

  if (variant === "line") {
    return <LineDisplay seats={seats} label={label} pressProps={pressProps} onMore={onMore} />;
  }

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
  const size: SeatSize = variant === "strip" || (variant === "grid" && !dense) ? "md" : "sm";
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
