import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent, ReactElement } from "react";
import type { LoopPrivateState, LoopPublicState, LoopWatch } from "@oneshot/shared";
import {
  LOOP_ACTIONS,
  LOOP_CROSS,
  LOOP_EMPTY,
  LOOP_LINE,
  loopCellCounts,
  loopEdgeBetween,
  loopEdgeCount,
  loopEdgeDots,
  loopHEdge,
  loopVEdge,
} from "@oneshot/shared";
import { useRoomStore } from "../../app/useRoomStore";
import { fmt, useT } from "../../i18n";
import { Button, Chip, ConfirmDialog } from "../../ui/kit";
import { useCountdown } from "../../ui/useCountdown";
import { ActionDock, GameFrame, WatchView, seatsFromRoom } from "../frame";
import type { FrameMenuItem, FrameStatus, WatchEntry } from "../frame";
import type { GameScreenProps } from "../registry";
import { formatElapsed } from "../sudoku/options";

/* Loop(루프) — draw one closed loop on your own board.
   Input: tap a side to cycle line → ✕ → empty; drag from dot to dot to draw
   (or, starting on a line, to erase); right-click toggles ✕; keyboard: arrows
   move a dot cursor, Shift+arrow draws, Alt+arrow crosses, Z undoes.
   The board is optimistic: my marks show at once; the server echoes my board
   (private) and alone decides when it is the loop. */

type Change = { e: number; v: number };
type Stroke = { changes: Change[]; before: Change[] };

const DRAG_START = 0.25; // cell units the pointer moves before a press becomes a drag
const DOT_SNAP = 0.38; // how close to a dot a drag must come to reach it
const EDGE_REACH = 0.5; // a tap farther than this from every side hits nothing

const cycle = (v: number): number => (v === LOOP_EMPTY ? LOOP_LINE : v === LOOP_LINE ? LOOP_CROSS : LOOP_EMPTY);

/** the side nearest to a point (cell units, dots at integers), or −1 */
const nearestEdge = (n: number, x: number, y: number): number => {
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const hr = Math.round(y);
  const hc = clamp(Math.floor(x), 0, n - 1);
  const vc = Math.round(x);
  const vr = clamp(Math.floor(y), 0, n - 1);
  let best = -1;
  let dist = EDGE_REACH;
  if (hr >= 0 && hr <= n) {
    const d = Math.abs(y - hr) + Math.max(0, hc - x, x - hc - 1);
    if (d < dist) {
      dist = d;
      best = loopHEdge(n, hr, hc);
    }
  }
  if (vc >= 0 && vc <= n) {
    const d = Math.abs(x - vc) + Math.max(0, vr - y, y - vr - 1);
    if (d < dist) best = loopVEdge(n, vr, vc);
  }
  return best;
};

const dotAt = (n: number, x: number, y: number, snap: number): number => {
  const r = Math.round(y);
  const c = Math.round(x);
  if (r < 0 || c < 0 || r > n || c > n) return -1;
  return Math.hypot(x - c, y - r) <= snap ? r * (n + 1) + c : -1;
};

/** the dots from a to b along a row or column (excluding a), or null */
const straightPath = (n: number, a: number, b: number): number[] | null => {
  const ar = Math.floor(a / (n + 1));
  const ac = a % (n + 1);
  const br = Math.floor(b / (n + 1));
  const bc = b % (n + 1);
  if (ar !== br && ac !== bc) return null;
  const out: number[] = [];
  const dr = Math.sign(br - ar);
  const dc = Math.sign(bc - ac);
  for (let r = ar + dr, c = ac + dc; ; r += dr, c += dc) {
    out.push(r * (n + 1) + c);
    if (r === br && c === bc) break;
  }
  return out;
};

const Elapsed = ({ from }: { from: number }) => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <Chip kind="timer" icon="clock" className="lp-timer">
      {formatElapsed(now - from)}
    </Chip>
  );
};

type BoardProps = {
  n: number;
  clues: number[];
  marks: number[];
  readOnly: boolean;
  done: boolean;
  onStroke: (changes: Change[]) => void;
  onUndo: () => void;
};

const LoopBoard = ({ n, clues, marks, readOnly, done, onStroke, onUndo }: BoardProps) => {
  const t = useT();
  const svgRef = useRef<SVGSVGElement | null>(null);
  // marks drawn by the stroke in progress (shown on top of `marks`)
  const [draft, setDraft] = useState<Map<number, number> | null>(null);
  const press = useRef<{
    id: number;
    x: number;
    y: number;
    dragging: boolean;
    lastDot: number;
    mode: number | null;
    changes: Map<number, number>;
    cross: boolean;
  } | null>(null);
  const [cursor, setCursor] = useState(() => Math.floor(n / 2) * (n + 1) + Math.floor(n / 2));

  const shown = draft ? marks.map((v, e) => draft.get(e) ?? v) : marks;
  const counts = loopCellCounts(n, shown);
  const lineCount = shown.filter((v) => v === LOOP_LINE).length;

  const toBoard = (event: { clientX: number; clientY: number }) => {
    const rect = svgRef.current!.getBoundingClientRect();
    return {
      x: ((event.clientX - rect.left) / rect.width) * (n + 1) - 0.5,
      y: ((event.clientY - rect.top) / rect.height) * (n + 1) - 0.5,
    };
  };

  const finish = (commit: boolean) => {
    const p = press.current;
    press.current = null;
    setDraft(null);
    if (!p || !commit) return;
    const changes = [...p.changes].filter(([e, v]) => marks[e] !== v).map(([e, v]) => ({ e, v }));
    if (changes.length) onStroke(changes);
  };

  const onPointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (readOnly || (event.button !== 0 && event.button !== 2)) return;
    event.preventDefault();
    const { x, y } = toBoard(event);
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const r = Math.max(0, Math.min(n, Math.round(y)));
    const c = Math.max(0, Math.min(n, Math.round(x)));
    press.current = {
      id: event.pointerId,
      x,
      y,
      dragging: false,
      lastDot: r * (n + 1) + c,
      mode: null,
      changes: new Map(),
      cross: event.button === 2,
    };
  };

  const onPointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    const p = press.current;
    if (!p || p.id !== event.pointerId || p.cross) return;
    const { x, y } = toBoard(event);
    if (!p.dragging) {
      if (Math.hypot(x - p.x, y - p.y) < DRAG_START) return;
      p.dragging = true;
    }
    const dot = dotAt(n, x, y, DOT_SNAP);
    if (dot < 0 || dot === p.lastDot) return;
    const path = straightPath(n, p.lastDot, dot);
    if (!path) {
      p.lastDot = dot;
      return;
    }
    let from = p.lastDot;
    for (const next of path) {
      const e = loopEdgeBetween(n, from, next);
      if (e >= 0) {
        // the first side crossed decides: over a line erases, elsewhere draws
        if (p.mode === null) p.mode = (p.changes.get(e) ?? marks[e]) === LOOP_LINE ? LOOP_EMPTY : LOOP_LINE;
        p.changes.set(e, p.mode);
      }
      from = next;
    }
    p.lastDot = dot;
    setDraft(new Map(p.changes));
  };

  const onPointerUp = (event: ReactPointerEvent<SVGSVGElement>) => {
    const p = press.current;
    if (!p || p.id !== event.pointerId) return;
    if (!p.dragging) {
      const e = nearestEdge(n, p.x, p.y);
      if (e >= 0) {
        const now = marks[e] ?? LOOP_EMPTY;
        p.changes.set(e, p.cross ? (now === LOOP_CROSS ? LOOP_EMPTY : LOOP_CROSS) : cycle(now));
      }
    }
    finish(true);
  };

  // a stroke the browser took away (or Esc) is undone, not half-kept (§7-1)
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && press.current) finish(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (readOnly) return;
    if (event.key === "z" || event.key === "Z") {
      event.preventDefault();
      onUndo();
      return;
    }
    const step: Record<string, [number, number]> = {
      ArrowUp: [-1, 0],
      ArrowDown: [1, 0],
      ArrowLeft: [0, -1],
      ArrowRight: [0, 1],
    };
    const d = step[event.key];
    if (!d) return;
    event.preventDefault();
    const r = Math.floor(cursor / (n + 1)) + d[0];
    const c = (cursor % (n + 1)) + d[1];
    if (r < 0 || c < 0 || r > n || c > n) return;
    const next = r * (n + 1) + c;
    const e = loopEdgeBetween(n, cursor, next);
    if (event.shiftKey) onStroke([{ e, v: marks[e] === LOOP_LINE ? LOOP_EMPTY : LOOP_LINE }]);
    else if (event.altKey) {
      onStroke([{ e, v: marks[e] === LOOP_CROSS ? LOOP_EMPTY : LOOP_CROSS }]);
      return; // a cross stays put
    }
    setCursor(next);
  };

  const unit = n + 1;
  const dots: ReactElement[] = [];
  for (let r = 0; r <= n; r += 1) {
    for (let c = 0; c <= n; c += 1) dots.push(<rect key={`d${r}-${c}`} className="lp-dot" x={c - 0.07} y={r - 0.07} width={0.14} height={0.14} rx={0.07} />);
  }
  const sides: ReactElement[] = [];
  for (let e = 0; e < loopEdgeCount(n); e += 1) {
    const v = shown[e];
    if (v === LOOP_EMPTY) continue;
    const [a, b] = loopEdgeDots(n, e);
    const x1 = a % unit;
    const y1 = Math.floor(a / unit);
    const x2 = b % unit;
    const y2 = Math.floor(b / unit);
    if (v === LOOP_LINE) {
      sides.push(<line key={`l${e}`} className="lp-line" data-e={e} x1={x1} y1={y1} x2={x2} y2={y2} />);
    } else {
      const mx = (x1 + x2) / 2;
      const my = (y1 + y2) / 2;
      const s = 0.1;
      sides.push(
        <path key={`x${e}`} className="lp-cross" data-e={e} d={`M${mx - s} ${my - s}L${mx + s} ${my + s}M${mx + s} ${my - s}L${mx - s} ${my + s}`} />,
      );
    }
  }
  const cr = Math.floor(cursor / unit);
  const cc = cursor % unit;

  return (
    <div
      className="lp-boardbox"
      tabIndex={readOnly ? -1 : 0}
      role="application"
      aria-label={`${t("loop.board")} · ${fmt(t("loop.size"), { n })} · ${fmt(t("loop.status.lines"), { n: lineCount })}`}
      onKeyDown={onKeyDown}
    >
      <svg
        ref={svgRef}
        className={`lp-board${done ? " is-done" : ""}${readOnly ? " is-readonly" : ""}`}
        data-n={n}
        viewBox={`-0.5 -0.5 ${unit} ${unit}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => finish(false)}
        onContextMenu={(event) => event.preventDefault()}
      >
        <rect className="lp-paper" x={-0.5} y={-0.5} width={unit} height={unit} />
        {clues.map((clue, cell) =>
          clue < 0 ? null : (
            <text
              key={`c${cell}`}
              data-cell={cell}
              // a 0 starts out "met" (no lines yet) — only a number the lines reached steps back
              className={`lp-clue${clue > 0 && counts[cell] === clue ? " is-met" : counts[cell]! > clue ? " is-over" : ""}`}
              x={(cell % n) + 0.5}
              y={Math.floor(cell / n) + 0.5}
            >
              {clue}
            </text>
          ),
        )}
        {sides}
        {dots}
        {readOnly ? null : <circle className="lp-cursor" cx={cc} cy={cr} r={0.22} />}
      </svg>
    </div>
  );
};

/** live standings for watchers: completers by finishing order, then by progress */
const loopStandings = (
  t: (key: string) => string,
  pub: LoopPublicState,
  watch: LoopWatch,
  roomState: GameScreenProps["roomState"],
  currentPlayerId: string | null,
): WatchEntry[] => {
  const progress = (id: string) => watch.boards[id]?.progress ?? 0;
  const done = pub.players.filter((p) => p.status === "done").sort((l, r) => (l.place ?? 0) - (r.place ?? 0));
  const rest = pub.players.filter((p) => p.status !== "done").sort((l, r) => progress(r.playerId) - progress(l.playerId));
  let rank = done.length;
  let previous: number | null = null;
  return [...done, ...rest].map((p, i) => {
    if (p.status === "done") rank = p.place ?? i + 1;
    else if (previous === null || progress(p.playerId) !== previous) {
      rank = done.length + rest.indexOf(p) + 1;
      previous = progress(p.playerId);
    }
    const member = roomState.players[p.playerId];
    return {
      id: p.playerId,
      rank,
      nickname: member?.nickname ?? "",
      avatarKey: member?.avatarKey ?? null,
      me: p.playerId === currentPlayerId,
      first: p.status === "done" && p.place === 1,
      offline: member?.connectionStatus === "offline",
      value: p.status === "done" && p.finishedAt ? formatElapsed(p.finishedAt - pub.startedAt) : `${progress(p.playerId)}%`,
      sub: p.status === "done" ? null : p.status === "gaveUp" ? t("race.seat.gaveUp") : t("race.seat.solving"),
      short: p.status === "done" ? fmt(t("loop.seat.done"), { n: p.place ?? 0 }) : `${progress(p.playerId)}%`,
    };
  });
};

export const LoopGameScreen = ({ roomState, privateState, currentPlayerId }: GameScreenProps) => {
  const t = useT();
  const send = useRoomStore((s) => s.send);
  const errorSeq = useRoomStore((s) => s.errorSeq);
  const pub = roomState.activeGame?.publicState as LoopPublicState | undefined;
  const voteCooldown = useCountdown(pub?.endVoteCooldownUntil ?? null);
  const [confirmGiveUp, setConfirmGiveUp] = useState(false);
  const frame = { gameId: "loop" as const, roomState, currentPlayerId, className: "scr--loop" };

  const n = pub?.size ?? 0;
  const E = n > 0 ? loopEdgeCount(n) : 0;
  const priv = privateState as Partial<LoopPrivateState> | null | undefined;
  const serverMarks = Array.isArray(priv?.marks) && priv.marks.length === E ? priv.marks : null;
  const serverSeq = typeof priv?.seq === "number" ? priv.seq : 0;
  // the table's boards — only once I am no longer solving, or as a spectator
  const watch = priv?.watch && typeof priv.watch.boards === "object" ? priv.watch : null;

  /* optimistic layer: my strokes show at once; the server's echo replaces
     them once it has seen every stroke I sent (or rejected one) */
  const [local, setLocal] = useState<number[] | null>(null);
  const expected = useRef(0);
  const undo = useRef<Stroke[]>([]);
  const game = `${pub?.startedAt ?? 0}:${n}`;
  useEffect(() => {
    setLocal(null);
    expected.current = 0;
    undo.current = [];
  }, [game]);
  useEffect(() => {
    if (serverSeq >= expected.current) {
      expected.current = serverSeq;
      setLocal(null);
    }
  }, [serverSeq]);
  const seenError = useRef(errorSeq);
  useEffect(() => {
    if (seenError.current === errorSeq) return;
    seenError.current = errorSeq;
    expected.current = serverSeq;
    setLocal(null);
  }, [errorSeq, serverSeq]);

  if (!pub || !Array.isArray(pub.clues) || !Array.isArray(pub.players) || n === 0) {
    return <GameFrame {...frame} status={{ title: t("frame.loading") }} loading />;
  }

  const empty = Array<number>(E).fill(LOOP_EMPTY);
  const marks = local ?? serverMarks ?? empty;
  const tally = new Map(pub.players.map((p) => [p.playerId, p]));
  const me = currentPlayerId ? tally.get(currentPlayerId) : undefined;
  const seated = !!me && !!serverMarks;
  const done = me?.status === "done";
  const gaveUp = me?.status === "gaveUp";
  const readOnly = !seated || done || gaveUp || pub.phase !== "play";
  const watching = !!watch && pub.phase === "play" && (!seated || done || gaveUp);
  const solving = pub.players.filter((p) => p.status === "playing").length;

  const act = (type: string, payload?: unknown) =>
    send({ type: "game:action", action: { type, payload, clientActionId: crypto.randomUUID() } });

  const apply = (changes: Change[], record: boolean) => {
    if (changes.length === 0) return;
    const before = changes.map(({ e }) => ({ e, v: marks[e] ?? LOOP_EMPTY }));
    if (record) undo.current.push({ changes, before });
    const next = [...marks];
    for (const { e, v } of changes) next[e] = v;
    setLocal(next);
    expected.current = Math.max(expected.current, serverSeq) + 1;
    act(LOOP_ACTIONS.set, { changes });
  };
  const onUndo = () => {
    const last = undo.current.pop();
    if (last) apply(last.before, false);
  };

  const lines = marks.filter((v) => v === LOOP_LINE).length;
  const status: FrameStatus = done
    ? {
        title: fmt(t("loop.status.done"), { n: me?.place ?? 0 }),
        detail: solving > 0 ? fmt(t("loop.status.waiting"), { n: solving }) : undefined,
        end: me?.finishedAt ? (
          <Chip kind="timer" icon="clock" className="lp-timer">
            {formatElapsed(me.finishedAt - pub.startedAt)}
          </Chip>
        ) : null,
      }
    : gaveUp
      ? {
          title: t("race.status.gaveUp"),
          detail: solving > 0 ? fmt(t("loop.status.waiting"), { n: solving }) : undefined,
        }
      : seated
      ? {
          title: fmt(t("loop.status.lines"), { n: lines }),
          detail: fmt(t("loop.status.waiting"), { n: solving }),
          end: <Elapsed from={pub.startedAt} />,
        }
      : { title: fmt(t("loop.status.waiting"), { n: solving }), end: <Elapsed from={pub.startedAt} /> };

  const vote = pub.phase === "play" ? (pub.endVote ?? null) : null;
  const connectedIds = pub.players
    .map((p) => p.playerId)
    .filter((id) => roomState.players[id]?.connectionStatus === "online");
  const menu: FrameMenuItem[] =
    me && pub.phase === "play"
      ? [
          {
            id: "endVote",
            label: t("frame.menu.endVote"),
            icon: "flag",
            disabled: vote !== null || voteCooldown > 0,
            sub: vote
              ? t("error.detail.voteOpen")
              : voteCooldown > 0
                ? fmt(t("frame.vote.cooldown"), { s: voteCooldown })
                : undefined,
            onSelect: () => act(LOOP_ACTIONS.proposeEnd),
          },
          ...(!readOnly
            ? [{ id: "giveUp", label: t("race.giveUp"), icon: "close" as const, onSelect: () => setConfirmGiveUp(true) }]
            : []),
        ]
      : [];

  const seatCount = (id: string): string => {
    const p = tally.get(id);
    if (!p) return "";
    if (p.status === "done") return fmt(t("loop.seat.done"), { n: p.place ?? 0 });
    return p.status === "gaveUp" ? t("race.seat.gaveUp") : t("loop.seat.solving");
  };

  return (
    <GameFrame
      {...frame}
      menu={menu}
      endVote={
        vote
          ? {
              agree: connectedIds.filter((id) => vote.votes[id] === true).length,
              connected: connectedIds.length,
              needed: Math.floor(connectedIds.length / 2) + 1,
              voted: !!currentPlayerId && currentPlayerId in vote.votes,
              onVote: me ? (agree) => act(LOOP_ACTIONS.voteEnd, { agree }) : undefined,
            }
          : null
      }
      subtitle={[fmt(t("loop.size"), { n }), t(`loop.difficulty.${pub.difficulty}`), pub.finish === "first" ? t("race.chip.first") : null].filter(Boolean).join(" · ")}
      status={status}
      stageBare
      players={{
        unordered: true,
        seats: seatsFromRoom(roomState, currentPlayerId, (p) => ({
          count: seatCount(p.id),
          state: tally.get(p.id)?.status === "done" ? "done" : null,
        })),
      }}
      dock={
        readOnly ? null : (
          <ActionDock>
            <Button size="lg" className="lp-undo" disabled={undo.current.length === 0} onClick={onUndo}>
              {t("loop.undo")}
            </Button>
          </ActionDock>
        )
      }
    >
      {watching && watch ? (
        <WatchView
          entries={loopStandings(t, pub, watch, roomState, currentPlayerId)}
          initialPick={seated ? currentPlayerId : null}
          renderBoard={(id) => {
            const other = watch.boards[id];
            const finished = tally.get(id)?.status === "done";
            return other ? (
              <LoopBoard n={n} clues={pub.clues} marks={other.marks} readOnly done={finished} onStroke={() => {}} onUndo={() => {}} />
            ) : null;
          }}
        />
      ) : (
        <LoopBoard
          n={n}
          clues={pub.clues}
          marks={marks}
          readOnly={readOnly}
          done={done}
          onStroke={(changes) => apply(changes, true)}
          onUndo={onUndo}
        />
      )}
      <ConfirmDialog
        open={confirmGiveUp && !readOnly}
        onClose={() => setConfirmGiveUp(false)}
        onConfirm={() => {
          setConfirmGiveUp(false);
          act(LOOP_ACTIONS.giveUp);
        }}
        title={t("race.giveUp.title")}
        body={t("race.giveUp.body")}
        confirmLabel={t("race.giveUp.confirm")}
        cancelLabel={t("race.giveUp.cancel")}
      />
    </GameFrame>
  );
};
