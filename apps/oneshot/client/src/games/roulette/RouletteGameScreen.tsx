import { useEffect, useMemo, useRef, useState } from "react";
import type { RoulettePublicState, RouletteSlot } from "@oneshot/shared";
import { ROULETTE_ACTIONS, ROULETTE_SPIN_MS } from "@oneshot/shared";
import { fmt, useT } from "../../i18n";
import { faceOf, isActingHost, isWatching } from "../../room/members";
import { Avatar, Button, Chip, Icon, Sheet } from "../../ui/kit";
import { useLatest } from "../../ui/useLatest";
import { GameFrame, StageSeat, useFrame, useSendGameAction, useServerSkew } from "../frame";
import type { FrameSeat, FrameStatus, SizeBand } from "../frame";
import type { GameScreenProps } from "../manifest";
import { fitLabel, shortName, sliceColors, sliceLabelMode, sliceLabelRoom } from "./slices";
import type { SliceLabelMode } from "./slices";

const REDUCED_MOTION =
  typeof window !== "undefined" && (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false);

// extra full turns so the deceleration into the winner's slice reads as one
// long spin rather than a short flick
const FULL_SPINS = 6;
// after the wheel stops, the winner stays on screen this long before this
// client asks the server to move on to the results
const LANDED_HOLD_MS = 1800;

const R = 100; // wheel radius in SVG units
const polar = (deg: number, r: number): [number, number] => {
  const rad = ((deg - 90) * Math.PI) / 180; // 0° = 12 o'clock, clockwise
  return [Math.cos(rad) * r, Math.sin(rad) * r];
};
const slicePath = (start: number, end: number): string => {
  const [x1, y1] = polar(start, R);
  const [x2, y2] = polar(end, R);
  return `M0 0 L${x1.toFixed(3)} ${y1.toFixed(3)} A${R} ${R} 0 ${end - start > 180 ? 1 : 0} 1 ${x2.toFixed(3)} ${y2.toFixed(3)} Z`;
};

/* The side list sits beside the wheel where there is room for whole rows:
   landscape phone up to 12, landscape tablet / wide up to 24. Elsewhere (and
   beyond that) the same list opens as a sheet from "번호 목록". */
const sideListColumns = (band: SizeBand, count: number, landscapeTablet: boolean): number => {
  if (count <= 1) return 0;
  if (band === "landscape") return count <= 6 ? 1 : count <= 12 ? 2 : 0;
  if (band === "wide" || landscapeTablet) return count <= 12 ? 1 : count <= 24 ? 2 : 0;
  return 0;
};
/* A portrait phone / tablet has no room beside the wheel, but it has room under
   it: the same numbered list goes there (a slice label may be shortened, the
   list never is). Past these counts it would squeeze the wheel — the sheet takes over. */
const belowListColumns = (band: SizeBand, count: number, landscapeTablet: boolean): number => {
  if (count <= 1 || landscapeTablet) return 0;
  if (band === "phone") return count <= 12 ? 2 : 0;
  if (band === "tablet") return count <= 12 ? 3 : count <= 24 ? 4 : 0;
  return 0;
};

/* "나 · 지은" when it fits; otherwise the name alone, cut to the slice (my slice
   keeps its outline, so "나" is the part that can go). */
const meLabel = (entry: { name: string; me: boolean }, room: number, template: string): string => {
  if (!entry.me) return fitLabel(entry.name, room);
  const full = fmt(template, { name: entry.name });
  return fitLabel(full, room) === full ? full : fitLabel(entry.name, room);
};

/* `seat`: the slice's owner as the frame draws a seat (flag, '임시', 끊김, 나,
   the host's seat menu) — the list rows are this game's stage seats. */
type Entry = { slot: RouletteSlot; index: number; name: string; avatarKey: string | undefined; me: boolean; seat: FrameSeat };

const SliceList = ({
  entries,
  winnerId,
  columns,
  dense,
  numbered,
}: {
  entries: Entry[];
  winnerId: string | null;
  columns: number;
  dense: boolean;
  /** the wheel shows slice numbers (17+): the rows carry the same "n번" */
  numbered: boolean;
}) => {
  const t = useT();
  return (
    <ol
      className={`rl-list${dense ? " rl-list--dense" : ""}`}
      style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${Math.ceil(entries.length / columns)}, auto)` }}
    >
      {entries.map((entry) => {
        const won = winnerId === entry.slot.playerId;
        return (
          <li
            key={entry.slot.playerId}
            className={`rl-list__row${entry.me ? " is-me" : ""}${won ? " is-winner" : ""}`}
            data-player={entry.slot.playerId}
          >
            {/* a bare 1·2·3 beside the trophy read as a ranking: the number shows
                only when the wheel is numbered, and then as a slice name ("3번") */}
            {won ? (
              <span className="rl-list__num">
                <Icon name="trophy" />
              </span>
            ) : numbered ? (
              <span className="rl-list__num">{fmt(t("roulette.num"), { n: entry.index + 1 })}</span>
            ) : null}
            <StageSeat seat={entry.seat} shape="row" size="sm" dense />
          </li>
        );
      })}
    </ol>
  );
};

const Wheel = ({
  entries,
  rotation,
  spinning,
  winnerId,
  mode,
}: {
  entries: Entry[];
  rotation: number;
  spinning: boolean;
  /** set once the wheel has landed */
  winnerId: string | null;
  mode: SliceLabelMode;
}) => {
  const t = useT();
  const count = entries.length;
  const colors = sliceColors(entries.map((e) => e.avatarKey));
  const landed = winnerId != null;
  // two halves: the label sits nearer the middle of its half, where it has the most room
  const labelRadius = count === 1 ? 0 : mode === "number" ? 82 : mode === "short" ? 74 : count === 2 ? 52 : 62;
  // font sizes mirror roulette.css (.rl-label): 14 alone, 10 names
  const nameEm = sliceLabelRoom(count, labelRadius, R) / (count === 1 ? 14 : 10);
  return (
    <div className={`rl-wheel${landed ? " is-landed" : ""}`} data-slices={count} data-mode={mode} data-gf-main="">
      <svg className="rl-wheel__svg" viewBox="-112 -112 224 224" role="img" aria-label={t("game.roulette")}>
        <circle className="rl-wheel__ring" r={108} />
        <g
          className="rl-wheel__disc"
          style={{
            transform: `rotate(${rotation}deg)`,
            transitionDuration: spinning ? `${ROULETTE_SPIN_MS}ms` : "0ms",
          }}
        >
          {entries.map((entry, i) => {
            const { slot } = entry;
            const winner = winnerId === slot.playerId;
            const cls = `rl-slice${entry.me ? " is-me" : ""}${winner ? " is-winner" : ""}${landed && !winner ? " is-dim" : ""}`;
            return count === 1 ? (
              <circle key={slot.playerId} className={cls} r={R} fill={colors[i]!.color} data-player={slot.playerId} />
            ) : (
              <path
                key={slot.playerId}
                className={cls}
                d={slicePath(slot.angleStart, slot.angleEnd)}
                fill={colors[i]!.color}
                data-player={slot.playerId}
              />
            );
          })}
          {/* dividers: thicker where both neighbours share a colour */}
          {count > 1
            ? entries.map((entry, i) => {
                const [x, y] = polar(entry.slot.angleEnd, R);
                return (
                  <line
                    key={entry.slot.playerId}
                    className={`rl-divider${colors[i]!.thickAfter ? " is-thick" : ""}`}
                    x1={0}
                    y1={0}
                    x2={x}
                    y2={y}
                  />
                );
              })
            : null}
          {/* my slice and the winning slice get an outline above the dividers */}
          {count > 1
            ? entries
                .filter((entry) => entry.me || winnerId === entry.slot.playerId)
                .map((entry) => (
                  <path
                    key={entry.slot.playerId}
                    className={`rl-outline${winnerId === entry.slot.playerId ? " is-winner" : " is-me"}`}
                    d={slicePath(entry.slot.angleStart, entry.slot.angleEnd)}
                  />
                ))
            : null}
          {entries.map((entry) => {
            const { slot } = entry;
            const mid = (slot.angleStart + slot.angleEnd) / 2;
            const [x, y] = polar(mid, labelRadius);
            const winner = winnerId === slot.playerId;
            const text =
              mode === "number"
                ? String(entry.index + 1)
                : mode === "short"
                  ? shortName(entry.name)
                  : meLabel(entry, nameEm, t("roulette.slice.me"));
            return (
              <text
                key={slot.playerId}
                className={`rl-label${entry.me ? " is-me" : ""}${landed && !winner ? " is-dim" : ""}`}
                x={x}
                y={y}
                // labels stay upright: undo the disc's rotation around the label itself
                style={{
                  transform: `rotate(${-rotation}deg)`,
                  transformOrigin: `${x}px ${y}px`,
                  transitionDuration: spinning ? `${ROULETTE_SPIN_MS}ms` : "0ms",
                }}
              >
                {text}
              </text>
            );
          })}
        </g>
        <circle className="rl-hub" r={count === 1 ? 0 : 15} />
        <polygon className="rl-pin" points="-9,-110 9,-110 0,-92" />
      </svg>
    </div>
  );
};

/* Stage content. Lives inside the frame so it can read the size band. */
const RouletteStage = ({
  entries,
  rotation,
  spinning,
  landedWinnerId,
}: {
  entries: Entry[];
  rotation: number;
  spinning: boolean;
  landedWinnerId: string | null;
}) => {
  const t = useT();
  const { band } = useFrame();
  const [listOpen, setListOpen] = useState(false);
  const [landscapeTablet, setLandscapeTablet] = useState(() => window.innerWidth > window.innerHeight);
  useEffect(() => {
    const onResize = () => setLandscapeTablet(window.innerWidth > window.innerHeight);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const count = entries.length;
  const mode = sliceLabelMode(count);
  const columns = sideListColumns(band, count, band === "tablet" && landscapeTablet);
  const below = columns > 0 ? 0 : belowListColumns(band, count, band === "tablet" && landscapeTablet);
  const mine = entries.find((e) => e.me) ?? null;
  const winner = landedWinnerId ? (entries.find((e) => e.slot.playerId === landedWinnerId) ?? null) : null;
  const numbered = mode === "number";

  return (
    <div className={`rl-stage${columns > 0 ? " has-side" : ""}${below > 0 ? " has-below" : ""}`} data-mode={mode}>
      <div className="rl-main">
        <Wheel entries={entries} rotation={rotation} spinning={spinning} winnerId={landedWinnerId} mode={mode} />
        <div className="rl-under">
          {winner ? (
            <div className="rl-winner" data-player={winner.slot.playerId}>
              {numbered ? <b className="rl-winner__num">{fmt(t("roulette.num"), { n: winner.index + 1 })}</b> : null}
              <Avatar avatarKey={winner.avatarKey} size="sm" />
              {winner.me ? <Chip kind="me">{t("seat.me")}</Chip> : null}
              <span className="rl-winner__text">
                {winner.me ? t("roulette.pill.me") : fmt(t("roulette.pill"), { name: winner.name })}
              </span>
            </div>
          ) : null}
          {numbered && mine ? (
            <span className={`rl-mine${winner ? " is-plain" : ""}`}>
              {fmt(t(winner ? "roulette.mySliceWas" : "roulette.mySlice"), { n: mine.index + 1 })}
            </span>
          ) : null}
          {columns === 0 && below === 0 && count > 1 && !winner ? (
            <Button size="sm" icon="users" className="rl-list-open" onClick={() => setListOpen(true)}>
              {t("roulette.list")}
            </Button>
          ) : null}
        </div>
      </div>
      {columns > 0 ? (
        <aside className="rl-side">
          <SliceList entries={entries} winnerId={landedWinnerId} numbered={numbered} columns={columns} dense={band === "landscape" || count > 12} />
        </aside>
      ) : below > 0 ? (
        <aside className="rl-below">
          <SliceList entries={entries} winnerId={landedWinnerId} numbered={numbered} columns={Math.min(below, count)} dense />
        </aside>
      ) : null}
      <Sheet
        open={listOpen}
        onClose={() => setListOpen(false)}
        title={t("roulette.list")}
        className="rl-list-sheet"
        foot={
          <Button kind="primary" size="lg" block onClick={() => setListOpen(false)}>
            {t("action.close")}
          </Button>
        }
      >
        <SliceList entries={entries} winnerId={landedWinnerId} numbered={numbered} columns={2} dense />
      </Sheet>
    </div>
  );
};

export const RouletteGameScreen = ({ roomState, privateState, currentPlayerId }: GameScreenProps) => {
  void privateState; // roulette has no secrets — everything is public
  const t = useT();
  const sendGameAction = useSendGameAction();

  const pub = roomState.activeGame?.publicState as RoulettePublicState | undefined;

  const sliceCount = pub?.slots.length ?? 0;
  const sliceSize = sliceCount > 0 ? 360 / sliceCount : 360;
  const winnerSlot = pub ? (pub.slots.find((s) => s.playerId === pub.winnerId) ?? null) : null;

  // Tiny cosmetic jitter within the winning slice so the pin doesn't always
  // rest at the exact geometric center. Purely decorative — the outcome is
  // already fixed server-side — and stable per round (keyed by spinStartedAt).
  // It stays well inside the slice, so the pin and the announced winner agree.
  const jitterRef = useRef<{ key: number; value: number } | null>(null);
  if (pub && jitterRef.current?.key !== pub.spinStartedAt) {
    jitterRef.current = { key: pub.spinStartedAt, value: (Math.random() - 0.5) * 0.7 };
  }
  const jitter = jitterRef.current?.value ?? 0;

  const targetRotation = useMemo(() => {
    if (!winnerSlot) return 0;
    const center = winnerSlot.angleStart + sliceSize / 2 + jitter * sliceSize;
    return FULL_SPINS * 360 - center;
  }, [winnerSlot, sliceSize, jitter]);

  const [rotation, setRotation] = useState(0);
  const [spinning, setSpinning] = useState(false);
  // reveal hold: the winner is in the state from the start, but nothing on
  // screen (status line, slices, list) names them until the wheel has landed
  const [landed, setLanded] = useState(false);
  // Which round (by spinStartedAt) this mount has already armed the
  // animation/reveal timers for — guards against re-arming on every render
  // and against replaying the spin on a reconnect/late mount.
  const armedFor = useRef<number | null>(null);
  const revealSent = useRef<number | null>(null);

  // Keyed on the round (spinStartedAt) and the phase only. The public state
  // object is new on every broadcast, and re-running this would restart the
  // wheel; the landing angle is read as of the moment the round is armed.
  // the spin's start is the server's clock: moved onto this device's once, so
  // the wheel lands when the server says it has (useServerSkew)
  const skew = useServerSkew();
  const skewRef = useLatest(skew);
  const spinStartedAt = pub?.spinStartedAt;
  const spinPhase = pub?.phase;
  const targetRef = useLatest(targetRotation);
  useEffect(() => {
    if (spinStartedAt === undefined || armedFor.current === spinStartedAt) return;
    armedFor.current = spinStartedAt;
    const targetRotation = targetRef.current;
    const wait = spinStartedAt + skewRef.current + ROULETTE_SPIN_MS - Date.now();
    const settled = wait <= 0 || spinPhase === "ended" || REDUCED_MOTION;

    if (settled) {
      setRotation(targetRotation);
      setSpinning(false);
      if (wait <= 0 || spinPhase === "ended") {
        setLanded(true);
        return;
      }
      // reduced motion: no spin, but the result still waits for the server's clock
      setLanded(false);
      const settle = setTimeout(() => setLanded(true), wait);
      return () => {
        armedFor.current = null;
        clearTimeout(settle);
      };
    }
    setLanded(false);
    setRotation(0);
    setSpinning(true);
    // one tick so the browser paints rotation:0 before animating to target
    const raf = requestAnimationFrame(() => setRotation(targetRotation));
    const settle = setTimeout(() => {
      setSpinning(false);
      setLanded(true);
    }, wait);
    return () => {
      // a torn-down run (StrictMode's mount check, a phase change) must be
      // free to arm again, or the wheel would never land
      armedFor.current = null;
      cancelAnimationFrame(raf);
      clearTimeout(settle);
    };
  }, [spinStartedAt, spinPhase, targetRef, skewRef]);

  // Tell the server once THIS client's wheel has landed and the winner has
  // been on screen for a moment — the engine only re-checks isOver() after an
  // action, and this game has no other input (see RouletteModule for why the
  // server also time-gates it). Any one client's signal moves the room on.
  // (a watcher's signal would only be answered STALE_ACTION; the room clock covers them)
  const maySignal = !isWatching(roomState, currentPlayerId) || isActingHost(roomState, currentPlayerId);
  useEffect(() => {
    if (!maySignal || spinStartedAt === undefined || spinPhase === "ended" || revealSent.current === spinStartedAt) return;
    const wait = spinStartedAt + skewRef.current + ROULETTE_SPIN_MS + LANDED_HOLD_MS - Date.now();
    const fire = () => {
      revealSent.current = spinStartedAt;
      // a timing signal anyone may send: nothing waits on it
      sendGameAction(ROULETTE_ACTIONS.reveal, undefined, { track: false });
    };
    if (wait <= 0) {
      fire();
      return;
    }
    const timer = setTimeout(fire, wait + 80);
    return () => clearTimeout(timer);
  }, [maySignal, spinStartedAt, spinPhase, sendGameAction, skewRef]);

  const frame = { gameId: "roulette" as const, roomState, currentPlayerId, className: "scr--roulette" };
  if (!pub) {
    return <GameFrame {...frame} status={{ title: t("frame.loading") }} players={{ display: "stage" }} loading />;
  }

  const entries: Entry[] = pub.slots.map((slot, index) => {
    // a slice keeps its owner while the wheel turns, even one who left mid-spin
    const face = faceOf(roomState, slot.playerId);
    const me = slot.playerId === currentPlayerId;
    return {
      slot,
      index,
      name: face?.nickname ?? "—",
      avatarKey: face?.avatarKey ?? undefined,
      me,
      seat: {
        id: slot.playerId,
        nickname: face?.nickname ?? "—",
        avatarKey: face?.avatarKey ?? "",
        me,
        host: slot.playerId === roomState.hostPlayerId,
        tempHost: slot.playerId === roomState.temporaryHostPlayerId,
        offline: face?.offline ?? false,
      },
    };
  });
  const winner = entries.find((e) => e.slot.playerId === pub.winnerId) ?? null;
  const numbered = sliceLabelMode(sliceCount) === "number";

  const status: FrameStatus =
    landed && winner
      ? {
          title: winner.me
            ? t("roulette.status.me")
            : numbered
              ? fmt(t("roulette.status.winnerNum"), { n: winner.index + 1, name: winner.name })
              : fmt(t("roulette.status.winner"), { name: winner.name }),
        }
      : { title: t("roulette.status.spinning"), detail: sliceCount === 1 ? t("roulette.status.solo") : null };

  return (
    <GameFrame {...frame} status={status} players={{ display: "stage" }} dock={null}>
      <RouletteStage
        entries={entries}
        rotation={rotation}
        spinning={spinning}
        landedWinnerId={landed ? pub.winnerId : null}
      />
    </GameFrame>
  );
};
