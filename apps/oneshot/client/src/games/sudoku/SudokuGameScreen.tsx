import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { SudokuBoardState, SudokuPlayerPublic, SudokuPrivateState, SudokuPublicState, SudokuWatchBoard } from "@oneshot/shared";
import {
  SUDOKU_ACTIONS,
  SUDOKU_PEERS,
  sudokuCol,
  sudokuRemainingCounts,
  sudokuConflicts,
  sudokuHasNote,
  sudokuNoteBit,
  sudokuRow,
} from "@oneshot/shared";
import { useRoomStore } from "../../app/useRoomStore";
import { fmt, useT } from "../../i18n";
import { Button, Chip, ConfirmDialog, Segmented } from "../../ui/kit";
import { useLatest } from "../../ui/useLatest";
import { useCountdown } from "../../ui/useCountdown";
import { GameFrame, WatchView, seatsFromRoom, useFrame, useLockRelease } from "../frame";
import type { FrameMenuItem, FrameStatus, WatchEntry } from "../frame";
import type { GameScreenProps } from "../registry";
import { formatElapsed } from "./options";

const REDUCED_MOTION =
  typeof window !== "undefined" &&
  (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false);

/* feedback timings (ms) */
const WRONG_MS = 900; // a wrong digit stays in its cell, shaking, this long
const FRESH_MS = 700; // the "just placed" ring on a correct cell
const NOTE_OUT_MS = 420; // a note digit fading away after an auto-clear
const PENDING_MAX_MS = 5000; // an optimistic digit nobody answered for
const OVERLAY_MAX_MS = 2500; // optimistic notes the server never confirmed

const DIGITS = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const;
const ROWS = [0, 1, 2, 3, 4, 5, 6, 7, 8] as const;
const EMPTY_NOTES: number[] = Array<number>(81).fill(0);

type Mode = "digit" | "note";
type Flash = { index: number; value: number; key: number };

const without = <T,>(record: Record<number, T>, index: number): Record<number, T> => {
  if (!(index in record)) return record;
  const next = { ...record };
  delete next[index];
  return next;
};

/* Elapsed-time chip (counts up from the server's start time). */
const Elapsed = ({ from }: { from: number }) => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <Chip kind="timer" icon="clock" className="su-timer">
      {formatElapsed(now - from)}
    </Chip>
  );
};

/* The 3×3 pencil-mark grid of one empty cell. `out` digits are on their way
   out (auto-cleared by a correct placement nearby). */
const Notes = ({ mask, out, hot }: { mask: number; out: number; hot: number | null }) => (
  <span className="su-notes" aria-hidden="true">
    {DIGITS.map((d) => {
      const on = sudokuHasNote(mask, d);
      const leaving = !on && sudokuHasNote(out, d);
      return (
        <span
          key={d}
          className={`su-note${leaving ? " is-out" : ""}${on && hot === d ? " is-hot" : ""}`}
          data-n={on || leaving ? d : undefined}
        >
          {on || leaving ? d : ""}
        </span>
      );
    })}
  </span>
);

type BoardProps = {
  pub: SudokuPublicState;
  /** my own board (a spectator gets a read-only copy of the givens) */
  board: SudokuBoardState;
  notes: number[];
  /** finished, knocked out or watching: the board can be looked at, not changed */
  readOnly: boolean;
};

/* Board + number pad. Everything here is input convenience on top of the
   server's state: the server alone decides whether a digit is right. */
const SudokuBoard = ({
  pub,
  board,
  notes: serverNotes,
  readOnly,
  lastResult,
}: BoardProps & {
  lastResult: SudokuPrivateState["lastResult"];
}) => {
  const t = useT();
  const send = useRoomStore((s) => s.send);
  const errorSeq = useRoomStore((s) => s.errorSeq);
  const { locked } = useFrame();

  const [sel, setSel] = useState<number | null>(null);
  const [armed, setArmed] = useState<number | null>(null);
  const [mode, setMode] = useState<Mode>("digit");
  // optimistic layers, reconciled against the server below
  const [pending, setPending] = useState<Record<number, number>>({});
  const [overlay, setOverlay] = useState<Record<number, number>>({});
  // feedback
  const [flash, setFlash] = useState<Flash | null>(null);
  const [clash, setClash] = useState<number[]>([]);
  const [fresh, setFresh] = useState<number | null>(null);
  const [fading, setFading] = useState<Record<number, number>>({});
  const [hintBusy, setHintBusy] = useState(false);

  const timers = useRef<{
    flash?: number;
    fresh?: number;
    fade?: number;
    pending?: number;
    overlay?: number;
  }>({});
  const cellEls = useRef<Array<HTMLButtonElement | null>>([]);
  const flashKey = useRef(0);
  const selfRemoved = useRef<Record<number, number>>({});
  useEffect(
    () => () => {
      for (const id of Object.values(timers.current)) window.clearTimeout(id);
    },
    [],
  );

  const { cells, wrongMasks, remaining } = board;
  const noteMode = mode === "note";

  const act = (type: string, payload?: unknown) =>
    send({ type: "game:action", action: { type, payload, clientActionId: crypto.randomUUID() } });

  /* notes as shown: my unconfirmed edits win over the server's copy */
  const shown = useMemo(
    () => serverNotes.map((mask, i) => (cells[i] !== 0 ? 0 : (overlay[i] ?? mask))),
    [serverNotes, overlay, cells],
  );

  /* ---------- feedback helpers ---------- */
  const showWrong = (index: number, value: number) => {
    flashKey.current += 1;
    setFlash({ index, value, key: flashKey.current });
    window.clearTimeout(timers.current.flash);
    timers.current.flash = window.setTimeout(() => {
      setFlash(null);
      setClash([]);
    }, WRONG_MS);
  };

  /* ---------- reconcile with the server ---------- */
  // a filled cell needs no optimistic digit any more
  useEffect(() => {
    setPending((prev) => {
      const stale = Object.keys(prev).filter((key) => cells[Number(key)] !== 0);
      if (stale.length === 0) return prev;
      const next = { ...prev };
      for (const key of stale) delete next[Number(key)];
      return next;
    });
  }, [cells]);

  // the server's copy caught up with an optimistic note edit
  useEffect(() => {
    setOverlay((prev) => {
      const done = Object.keys(prev).filter(
        (key) => serverNotes[Number(key)] === prev[Number(key)],
      );
      if (done.length === 0) return prev;
      const next = { ...prev };
      for (const key of done) delete next[Number(key)];
      return next;
    });
  }, [serverNotes]);

  // events below fire once per sequence number and read the rest as of then
  const live = useLatest({ lastResult, board, showWrong, cells, shown, sel });

  // a rejected action changes no state: drop every optimistic layer
  const seenError = useRef(errorSeq);
  useEffect(() => {
    if (seenError.current === errorSeq) return;
    seenError.current = errorSeq;
    setPending({});
    setOverlay({});
    setHintBusy(false);
  }, [errorSeq]);
  useEffect(() => setHintBusy(false), [board.hintsLeft]);
  // a hint request that got no answer (lost message) must not keep the button dead
  useLockRelease(hintBusy, () => setHintBusy(false));

  // my own outcome (private): wrong / already-known-wrong digits bounce back
  const seenResult = useRef(lastResult?.seq ?? 0);
  const resultSeq = lastResult?.seq;
  useEffect(() => {
    const { lastResult, showWrong } = live.current;
    if (!lastResult || lastResult.seq === seenResult.current) return;
    seenResult.current = lastResult.seq;
    const index = lastResult.row * 9 + lastResult.col;
    setPending((prev) => without(prev, index));
    if (lastResult.kind === "wrong" || lastResult.kind === "knownWrong")
      showWrong(index, lastResult.value);
  }, [resultSeq, live]);

  // a correct placement on my board (or a hint): pop the digit, and mirror the
  // server's note auto-clear onto my unconfirmed note edits
  const seenPlacement = useRef(board.lastPlacement?.seq ?? 0);
  const placementSeq = board.lastPlacement?.seq;
  useEffect(() => {
    const event = live.current.board.lastPlacement;
    if (!event || event.seq === seenPlacement.current) return;
    seenPlacement.current = event.seq;
    const index = event.row * 9 + event.col;
    const bit = sudokuNoteBit(event.value);
    setOverlay((prev) => {
      let next = without(prev, index);
      for (const peer of SUDOKU_PEERS[index] ?? []) {
        const mask = next[peer];
        if (mask !== undefined && mask & bit) {
          if (next === prev) next = { ...prev };
          next[peer] = mask & ~bit;
        }
      }
      return next;
    });
    setFresh(index);
    window.clearTimeout(timers.current.fresh);
    timers.current.fresh = window.setTimeout(() => setFresh(null), FRESH_MS);
  }, [placementSeq, live]);

  /* Note digits that vanished without me erasing them (the server strips a
     placed digit from the row / column / box) fade out instead of blinking
     away. Compared on what is SHOWN, so it does not matter whether the public
     or the private state arrives first. Runs before paint. */
  const shownKey = shown.join(",");
  const prevShown = useRef<number[] | null>(null);
  useLayoutEffect(() => {
    const { cells, shown } = live.current;
    const prev = prevShown.current;
    prevShown.current = shown;
    const mine = selfRemoved.current;
    selfRemoved.current = {};
    if (!prev || REDUCED_MOTION) return;
    const gone: Record<number, number> = {};
    let any = false;
    for (let i = 0; i < 81; i += 1) {
      if (cells[i] !== 0) continue;
      const bits = (prev[i] ?? 0) & ~(shown[i] ?? 0) & ~(mine[i] ?? 0);
      if (bits) {
        gone[i] = bits;
        any = true;
      }
    }
    if (!any) return;
    setFading((current) => ({ ...current, ...gone }));
    window.clearTimeout(timers.current.fade);
    timers.current.fade = window.setTimeout(() => setFading({}), NOTE_OUT_MS);
  }, [shownKey, live]);

  // an armed digit that got completed has nothing left to place
  useEffect(() => {
    if (armed !== null && (remaining[armed - 1] ?? 0) <= 0) setArmed(null);
  }, [armed, remaining]);

  /* ---------- actions ---------- */
  const place = (index: number, value: number) => {
    if (readOnly || cells[index] !== 0 || index in pending) return;
    // already proven wrong here: free to see, pointless to send
    if (sudokuHasNote(wrongMasks[index] ?? 0, value)) {
      showWrong(index, value);
      return;
    }
    // the same digit is already in this row / column / box: point at it
    // instead of spending a shared life on a certain mistake
    const conflicts = sudokuConflicts(cells, index, value);
    if (conflicts.length > 0) {
      setClash(conflicts);
      showWrong(index, value);
      return;
    }
    setPending((prev) => ({ ...prev, [index]: value }));
    window.clearTimeout(timers.current.pending);
    timers.current.pending = window.setTimeout(() => setPending({}), PENDING_MAX_MS);
    act(SUDOKU_ACTIONS.place, { row: sudokuRow(index), col: sudokuCol(index), value });
  };

  const armOverlayTimeout = () => {
    window.clearTimeout(timers.current.overlay);
    timers.current.overlay = window.setTimeout(() => setOverlay({}), OVERLAY_MAX_MS);
  };

  const toggleNote = (index: number, value: number) => {
    if (readOnly || cells[index] !== 0) return;
    const current = shown[index] ?? 0;
    const bit = sudokuNoteBit(value);
    const on = (current & bit) === 0;
    if (!on) selfRemoved.current[index] = (selfRemoved.current[index] ?? 0) | bit;
    setOverlay((prev) => ({ ...prev, [index]: on ? current | bit : current & ~bit }));
    armOverlayTimeout();
    act(SUDOKU_ACTIONS.note, { row: sudokuRow(index), col: sudokuCol(index), value, on });
  };

  const eraseNotes = (index: number) => {
    const current = shown[index] ?? 0;
    if (readOnly || cells[index] !== 0 || current === 0) return;
    selfRemoved.current[index] = (selfRemoved.current[index] ?? 0) | current;
    setOverlay((prev) => ({ ...prev, [index]: 0 }));
    armOverlayTimeout();
    act(SUDOKU_ACTIONS.clearNotes, { row: sudokuRow(index), col: sudokuCol(index) });
  };

  const askHint = () => {
    if (readOnly || board.hintsLeft <= 0 || hintBusy || board.emptyCount === 0) return;
    setHintBusy(true);
    // the selected empty cell if there is one; otherwise the server picks
    act(
      SUDOKU_ACTIONS.hint,
      sel !== null && cells[sel] === 0 ? { row: sudokuRow(sel), col: sudokuCol(sel) } : undefined,
    );
  };

  /* A digit from the pad or the keyboard.
     cell selected + empty → goes into that cell (digit or note).
     nothing selected (or a filled cell) → digit-first: the digit is armed and
     the NEXT cell tapped takes it (one cell, then it lets go: a forgotten
     armed digit must not turn the next tap into a shared mistake). In note
     mode it stays armed — notes cost nothing. The erase slot turns into
     "{d} 취소" while a digit is armed. */
  const inputDigit = (digit: number, asNote: boolean) => {
    if (readOnly) return;
    if ((remaining[digit - 1] ?? 0) <= 0) return; // all nine are on the board
    if (sel === null || cells[sel] !== 0) {
      setSel(null);
      setArmed((current) => (current === digit ? null : digit));
      return;
    }
    if (asNote) toggleNote(sel, digit);
    else place(sel, digit);
  };

  const pressCell = (index: number) => {
    if (armed !== null) {
      const value = cells[index] ?? 0;
      if (value !== 0) setArmed(value);
      else if (noteMode) toggleNote(index, armed);
      else {
        place(index, armed);
        setArmed(null);
      }
      return;
    }
    // a second tap keeps the cell: a double tap must not drop the selection
    // (the digit that follows would arm instead of going into the cell)
    setSel(index);
  };

  const move = (dRow: number, dCol: number) => {
    const from = sel ?? 40;
    const row = sel === null ? sudokuRow(from) : (sudokuRow(from) + dRow + 9) % 9;
    const col = sel === null ? sudokuCol(from) : (sudokuCol(from) + dCol + 9) % 9;
    const next = row * 9 + col;
    setArmed(null);
    setSel(next);
    cellEls.current[next]?.focus({ preventScroll: true });
  };

  /* ---------- keyboard: 1–9, Shift+digit / N (notes), arrows, Backspace, H ---------- */
  const keys = useRef({ inputDigit, move, eraseNotes, askHint, sel, noteMode, locked });
  keys.current = { inputDigit, move, eraseNotes, askHint, sel, noteMode, locked };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = keys.current;
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || k.locked) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)))
        return;
      // a sheet, dialog or menu is open: the board is not the target
      if (document.querySelector('[aria-modal="true"], [role="menu"]')) return;

      // e.code, not e.key: Shift and a Korean IME both change e.key
      const digit =
        /^(?:Digit|Numpad)([1-9])$/.exec(e.code)?.[1] ?? (/^[1-9]$/.test(e.key) ? e.key : null);
      if (digit) {
        e.preventDefault();
        k.inputDigit(Number(digit), e.shiftKey || k.noteMode);
        return;
      }
      switch (e.code) {
        case "ArrowUp":
          e.preventDefault();
          k.move(-1, 0);
          return;
        case "ArrowDown":
          e.preventDefault();
          k.move(1, 0);
          return;
        case "ArrowLeft":
          e.preventDefault();
          k.move(0, -1);
          return;
        case "ArrowRight":
          e.preventDefault();
          k.move(0, 1);
          return;
        case "KeyN":
          e.preventDefault();
          setMode("digit");
          return;
        case "KeyM":
          e.preventDefault();
          setMode("note");
          return;
        case "KeyH":
          e.preventDefault();
          k.askHint();
          return;
        case "Backspace":
        case "Delete":
        case "Digit0":
        case "Numpad0":
          if (k.sel !== null) {
            e.preventDefault();
            k.eraseNotes(k.sel);
          }
          return;
        case "Escape":
          setSel(null);
          setArmed(null);
          return;
        default:
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /* ---------- derived view ---------- */
  const peers = useMemo(() => new Set(sel === null ? [] : SUDOKU_PEERS[sel]), [sel]);
  const selValue = sel !== null ? (cells[sel] ?? 0) : 0;
  const focusDigit = armed ?? (selValue !== 0 ? selValue : null);
  const selEmpty = sel !== null && selValue === 0;
  const selWrong = selEmpty ? (wrongMasks[sel] ?? 0) : 0;
  const selNotes = selEmpty ? (shown[sel] ?? 0) : 0;
  const hintCells = useMemo(() => new Set(board.hintCells), [board.hintCells]);

  const cellLabel = (index: number, value: number): string => {
    const where = fmt(t("sudoku.cell"), { r: sudokuRow(index) + 1, c: sudokuCol(index) + 1 });
    return value ? `${where} · ${value}` : `${where} · ${t("sudoku.cell.empty")}`;
  };

  return (
    <div
      className={`su${noteMode ? " is-notemode" : ""}${armed !== null ? " is-armed" : ""}`}
      data-mode={mode}
      {...(locked ? { inert: true } : {})}
    >
      <div className="su-boardbox">
        <div className="su-board" role="grid" aria-label={t("sudoku.board")}>
          {ROWS.map((row) => (
            <div key={row} role="row" className="su-row">
              {DIGITS.map((n) => {
                const index = row * 9 + n - 1;
                const value = cells[index] ?? 0;
                const wrong = flash?.index === index ? flash : null;
                const optimistic = value === 0 && !wrong ? (pending[index] ?? 0) : 0;
                const digit = value || wrong?.value || optimistic;
                const given = (pub.givens[index] ?? 0) !== 0;
                const hinted = hintCells.has(index);
                const className = [
                  "su-cell",
                  given ? "is-given" : value !== 0 ? "is-placed" : "",
                  hinted ? "is-hint" : "",
                  index === sel ? "is-sel" : "",
                  peers.has(index) ? "is-peer" : "",
                  focusDigit !== null && value === focusDigit ? "is-same" : "",
                  wrong ? "is-wrong" : "",
                  optimistic ? "is-pending" : "",
                  fresh === index && value !== 0 ? "is-new" : "",
                  clash.includes(index) ? "is-clash" : "",
                ]
                  .filter(Boolean)
                  .join(" ");
                return (
                  <button
                    key={index}
                    ref={(el) => {
                      cellEls.current[index] = el;
                    }}
                    type="button"
                    role="gridcell"
                    className={className}
                    data-cell={index}
                    data-r={sudokuRow(index)}
                    data-c={sudokuCol(index)}
                    data-value={value || undefined}
                    aria-label={cellLabel(index, value)}
                    aria-selected={index === sel}
                    tabIndex={index === (sel ?? 40) ? 0 : -1}
                    onClick={() => pressCell(index)}
                  >
                    {digit ? (
                      <span key={wrong ? `w${wrong.key}` : "d"} className="su-digit">
                        {digit}
                      </span>
                    ) : (shown[index] ?? 0) !== 0 || (fading[index] ?? 0) !== 0 ? (
                      <Notes mask={shown[index] ?? 0} out={fading[index] ?? 0} hot={focusDigit} />
                    ) : null}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </div>

      {/* finished, knocked out or watching: the controls stay in place, dimmed and locked */}
      <div className="su-controls" data-locked={readOnly ? "1" : undefined}>
        <div className="su-modes">
          <Segmented<Mode>
            label={t("sudoku.mode")}
            options={[
              {
                value: "digit",
                label: (
                  <>
                    {t("sudoku.mode.digit")}
                    <kbd className="su-kbd">(N)</kbd>
                  </>
                ),
              },
              {
                value: "note",
                label: (
                  <>
                    {t("sudoku.mode.note")}
                    <kbd className="su-kbd">(M)</kbd>
                  </>
                ),
              },
            ]}
            value={mode}
            onChange={setMode}
          />
        </div>
        <div className="su-pad" role="group" aria-label={t("sudoku.pad")}>
          {DIGITS.map((d) => {
            const left = remaining[d - 1] ?? 0;
            const done = left <= 0;
            const struck = !noteMode && sudokuHasNote(selWrong, d);
            const noted = noteMode && sudokuHasNote(selNotes, d);
            return (
              <button
                key={d}
                type="button"
                className={[
                  "su-key",
                  done ? "is-done" : "",
                  struck ? "is-struck" : "",
                  noted ? "is-noted" : "",
                  armed === d ? "is-armed" : "",
                  focusDigit === d && armed !== d ? "is-focus" : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
                data-digit={d}
                aria-pressed={armed === d}
                aria-label={fmt(t("sudoku.pad.digit"), { d, n: left })}
                disabled={readOnly || struck || done}
                onClick={() => inputDigit(d, noteMode)}
              >
                <b className="su-key__digit">{d}</b>
                <small className="su-key__left" aria-hidden="true">
                  ×{left}
                </small>
              </button>
            );
          })}
        </div>
        <div className="su-tools">
          {armed !== null ? (
            /* an armed digit says so, with the way out, where erase (useless
               with no cell selected) was */
            <Button
              kind="primary"
              className="su-erase su-disarm"
              aria-label={fmt(t("sudoku.disarm.label"), { d: armed })}
              onClick={() => setArmed(null)}
            >
              {fmt(t("sudoku.disarm"), { d: armed })}
            </Button>
          ) : (
            <Button
              className="su-erase"
              disabled={readOnly || !selEmpty || selNotes === 0}
              onClick={() => (sel !== null ? eraseNotes(sel) : undefined)}
            >
              {t("sudoku.erase")}
            </Button>
          )}
          <Button
            className="su-hint"
            disabled={readOnly || board.hintsLeft <= 0 || hintBusy}
            onClick={askHint}
          >
            {fmt(t("sudoku.hint"), { n: board.hintsLeft })}
          </Button>
        </div>
      </div>
    </div>
  );
};

/* Someone else's board, as a watcher sees it: digits and pencil notes only. */
const SudokuWatchGrid = ({ givens, board }: { givens: number[]; board: SudokuWatchBoard }) => {
  const t = useT();
  const hinted = new Set(board.hintCells);
  return (
    <div className="su-boardbox su-watchbox">
      <div className="su-board su-board--watch" role="img" aria-label={t("sudoku.board")}>
        {ROWS.map((row) => (
          <div key={row} className="su-row">
            {DIGITS.map((n) => {
              const index = row * 9 + n - 1;
              const value = board.cells[index] ?? 0;
              const given = (givens[index] ?? 0) !== 0;
              return (
                <div
                  key={index}
                  className={`su-cell${given ? " is-given" : value ? " is-placed" : ""}${hinted.has(index) ? " is-hint" : ""}`}
                  data-cell={index}
                  data-r={sudokuRow(index)}
                  data-c={sudokuCol(index)}
                  data-value={value || undefined}
                >
                  {value ? (
                    <span className="su-digit">{value}</span>
                  ) : (board.notes[index] ?? 0) !== 0 ? (
                    <Notes mask={board.notes[index] ?? 0} out={0} hot={null} />
                  ) : null}
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
};

/** live standings: completers by finishing order, then by cells filled (ties share) */
const sudokuStandings = (
  t: (key: string) => string,
  pub: SudokuPublicState,
  roomState: GameScreenProps["roomState"],
  currentPlayerId: string | null,
): WatchEntry[] => {
  const done = pub.players.filter((p) => p.status === "done").sort((l, r) => (l.place ?? 0) - (r.place ?? 0));
  const rest = pub.players.filter((p) => p.status !== "done").sort((l, r) => r.filled - l.filled || l.mistakes - r.mistakes);
  const statusLabel = (p: SudokuPlayerPublic) =>
    p.status === "out" ? t("sudoku.seat.out") : p.status === "gaveUp" ? t("race.seat.gaveUp") : t("race.seat.solving");
  let rank = done.length;
  let previous: number | null = null;
  return [...done, ...rest].map((p, i) => {
    if (p.status === "done") rank = p.place ?? i + 1;
    else if (previous === null || p.filled !== previous) {
      rank = done.length + rest.indexOf(p) + 1;
      previous = p.filled;
    }
    const member = roomState.players[p.playerId];
    const cells = `${pub.givenCount + p.filled}/81`;
    return {
      id: p.playerId,
      rank,
      nickname: member?.nickname ?? "",
      avatarKey: member?.avatarKey ?? null,
      me: p.playerId === currentPlayerId,
      first: p.status === "done" && p.place === 1,
      offline: member?.connectionStatus === "offline",
      value: p.status === "done" && p.finishedAt ? formatElapsed(p.finishedAt - pub.startedAt) : cells,
      sub: p.status === "done" ? null : statusLabel(p),
      short: p.status === "done" ? fmt(t("sudoku.seat.done"), { n: p.place ?? 0 }) : String(pub.givenCount + p.filled),
    };
  });
};

/* a spectator sees the shared puzzle (the givens), never anybody's board */
const givensBoard = (pub: SudokuPublicState): SudokuBoardState => ({
  cells: [...pub.givens],
  hintCells: [],
  wrongMasks: Array<number>(81).fill(0),
  mistakes: 0,
  hintsLeft: pub.hintsTotal,
  remaining: sudokuRemainingCounts(pub.givens),
  emptyCount: 81 - pub.givenCount,
  status: "playing",
  finishedAt: null,
  lastPlacement: null,
});

export const SudokuGameScreen = ({ roomState, privateState, currentPlayerId }: GameScreenProps) => {
  const t = useT();
  const send = useRoomStore((s) => s.send);
  const pub = roomState.activeGame?.publicState as SudokuPublicState | undefined;
  const voteCooldown = useCountdown(pub?.endVoteCooldownUntil ?? null);
  const [confirmGiveUp, setConfirmGiveUp] = useState(false);
  const frame = { gameId: "sudoku" as const, roomState, currentPlayerId, className: "scr--sudoku" };

  if (!pub || !Array.isArray(pub.givens) || !Array.isArray(pub.players)) {
    return <GameFrame {...frame} status={{ title: t("frame.loading") }} loading />;
  }

  // the private slot can still hold another game's state for a moment
  const priv = privateState as Partial<SudokuPrivateState> | null | undefined;
  // the table's boards — only once I am no longer solving, or as a spectator
  const watch = priv?.watch && typeof priv.watch.boards === "object" ? priv.watch : null;
  const notes = Array.isArray(priv?.notes) && priv.notes.length === 81 ? priv.notes : EMPTY_NOTES;
  const lastResult = priv?.lastResult ?? null;
  const ownBoard =
    priv?.board && Array.isArray(priv.board.cells) && priv.board.cells.length === 81
      ? priv.board
      : null;
  const board = ownBoard ?? givensBoard(pub);

  const tally = new Map(pub.players.map((p) => [p.playerId, p]));
  const me = currentPlayerId ? tally.get(currentPlayerId) : undefined;
  const seated = !!me;
  const solving = pub.players.filter((p) => p.status === "playing").length;
  const readOnly = !ownBoard || board.status !== "playing" || pub.phase !== "play";
  const limited = pub.mistakeLimit > 0;
  const danger =
    !readOnly && limited && board.mistakes >= pub.mistakeLimit - 1 && board.mistakes > 0;

  const watching = !!watch && pub.phase === "play" && (!ownBoard || board.status !== "playing");
  const status: FrameStatus =
    ownBoard && board.status === "gaveUp"
      ? {
          title: t("race.status.gaveUp"),
          detail: solving > 0 ? fmt(t("sudoku.status.waiting"), { n: solving }) : undefined,
          progress: `${81 - board.emptyCount}/81`,
        }
      : ownBoard && board.status === "done"
      ? {
          title: fmt(t("sudoku.status.done"), { n: me?.place ?? 0 }),
          detail: solving > 0 ? fmt(t("sudoku.status.waiting"), { n: solving }) : undefined,
          end: board.finishedAt ? (
            <Chip kind="timer" icon="clock" className="su-timer">
              {formatElapsed(board.finishedAt - pub.startedAt)}
            </Chip>
          ) : null,
        }
      : ownBoard && board.status === "out"
        ? {
            title: t("sudoku.status.out"),
            detail: solving > 0 ? fmt(t("sudoku.status.waiting"), { n: solving }) : undefined,
            progress: `${81 - board.emptyCount}/81`,
          }
        : ownBoard
          ? {
              title: limited
                ? fmt(t("sudoku.status.mistakes"), { n: board.mistakes, N: pub.mistakeLimit })
                : fmt(t("sudoku.status.mistakesFree"), { n: board.mistakes }),
              progress: `${81 - board.emptyCount}/81`,
              end: pub.showTimer ? <Elapsed from={pub.startedAt} /> : null,
            }
          : {
              title: fmt(t("sudoku.status.waiting"), { n: solving }),
              end: pub.showTimer ? <Elapsed from={pub.startedAt} /> : null,
            };

  /* someone taking too long: anyone at the table (finished players too) may
     call a vote to stop (connected players only count, like every other end vote) */
  const act = (type: string, payload?: unknown) =>
    send({ type: "game:action", action: { type, payload, clientActionId: crypto.randomUUID() } });
  const vote = pub.phase === "play" ? (pub.endVote ?? null) : null;
  const connectedIds = pub.players
    .map((p) => p.playerId)
    .filter((id) => roomState.players[id]?.connectionStatus === "online");
  const menu: FrameMenuItem[] =
    seated && pub.phase === "play"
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
            onSelect: () => act(SUDOKU_ACTIONS.proposeEnd),
          },
          ...(ownBoard && board.status === "playing"
            ? [{ id: "giveUp", label: t("race.giveUp"), icon: "close" as const, onSelect: () => setConfirmGiveUp(true) }]
            : []),
        ]
      : [];

  const seatCount = (id: string): string => {
    const p = tally.get(id);
    if (!p) return "";
    if (p.status === "done") return fmt(t("sudoku.seat.done"), { n: p.place ?? 0 });
    if (p.status === "out") return t("sudoku.seat.out");
    if (p.status === "gaveUp") return t("race.seat.gaveUp");
    return `${pub.givenCount + p.filled}/81`;
  };

  return (
    <GameFrame
      {...frame}
      className={`scr--sudoku${danger ? " su-danger" : ""}`}
      menu={menu}
      endVote={
        vote
          ? {
              agree: connectedIds.filter((id) => vote.votes[id] === true).length,
              connected: connectedIds.length,
              needed: Math.floor(connectedIds.length / 2) + 1,
              voted: !!currentPlayerId && currentPlayerId in vote.votes,
              onVote: seated ? (agree) => act(SUDOKU_ACTIONS.voteEnd, { agree }) : undefined,
            }
          : null
      }
      subtitle={[t(`sudoku.difficulty.${pub.difficulty}`), pub.finish === "first" ? t("race.chip.first") : null].filter(Boolean).join(" · ")}
      status={status}
      stageBare
      players={{
        // everyone solves at once: there is no order to number
        unordered: true,
        seats: seatsFromRoom(roomState, currentPlayerId, (p) => ({ count: seatCount(p.id) })),
      }}
    >
      {watching && watch ? (
        <WatchView
          entries={sudokuStandings(t, pub, roomState, currentPlayerId)}
          initialPick={ownBoard ? currentPlayerId : null}
          renderBoard={(id) => {
            const other = watch.boards[id];
            return other ? <SudokuWatchGrid givens={pub.givens} board={other} /> : null;
          }}
        />
      ) : (
        <SudokuBoard pub={pub} board={board} notes={notes} lastResult={lastResult} readOnly={readOnly} />
      )}
      <ConfirmDialog
        open={confirmGiveUp && !readOnly}
        onClose={() => setConfirmGiveUp(false)}
        onConfirm={() => {
          setConfirmGiveUp(false);
          act(SUDOKU_ACTIONS.giveUp);
        }}
        title={t("race.giveUp.title")}
        body={t("race.giveUp.body")}
        confirmLabel={t("race.giveUp.confirm")}
        cancelLabel={t("race.giveUp.cancel")}
      />
    </GameFrame>
  );
};
