import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, PointerEvent as ReactPointerEvent } from "react";
import type { ChessColor, ChessPiece, ChessPosition, ChessPromotion, ChessSquare } from "@oneshot/shared";
import { legalChessMoves } from "@oneshot/shared";
import { fmt, useT } from "../../i18n";
import { useLatest } from "../../ui/useLatest";
import { ChessPieceArt } from "./ChessPieces";
import { gridArrow } from "../duel/duel";

const cx = (...parts: Array<string | false | null | undefined>): string => parts.filter(Boolean).join(" ");

const FILES = "abcdefgh";
const DRAG_START_PX = 6;
const SNAP_MS = 170;
const PROMOTIONS: ChessPromotion[] = ["q", "r", "b", "n"];

/** display cell (col,row from the top-left) → square, for either orientation */
const squareAt = (col: number, row: number, flipped: boolean): ChessSquare =>
  flipped ? `${FILES[7 - col]}${row + 1}` : `${FILES[col]}${8 - row}`;
const cellOf = (square: ChessSquare, flipped: boolean): { col: number; row: number } => {
  const file = FILES.indexOf(square[0]!);
  const rank = Number(square[1]);
  return flipped ? { col: 7 - file, row: rank - 1 } : { col: file, row: 8 - rank };
};

type Target = { capture: boolean; promotion: boolean };
type Press = { square: ChessSquare; x: number; y: number; pointerId: number; dragging: boolean; wasSelected: boolean };
type Drag = { square: ChessSquare; x: number; y: number; over: ChessSquare | null; returning: boolean };

/* The 8×8 board. Moving a piece:
   - tap a piece, then tap a marked square (tap again to put it down)
   - or drag it; letting go anywhere else flies it back (also Esc / pointercancel)
   - or keyboard: arrows move the focus, Enter/Space picks up and drops
   Legal squares come from the shared engine; the server checks again. */
export const ChessBoard = ({
  pieces,
  position,
  flipped,
  myColor,
  canMove,
  lastMove,
  checkSquare,
  onMove,
}: {
  pieces: Record<ChessSquare, ChessPiece>;
  /** the position legal moves are computed from (null = nothing can move) */
  position: ChessPosition | null;
  flipped: boolean;
  myColor: ChessColor | null;
  canMove: boolean;
  lastMove: { from: ChessSquare; to: ChessSquare } | null;
  checkSquare: ChessSquare | null;
  onMove: (from: ChessSquare, to: ChessSquare, promotion: ChessPromotion | null) => void;
}) => {
  const t = useT();
  const [board, setBoard] = useState<HTMLDivElement | null>(null);
  const [selected, setSelected] = useState<ChessSquare | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [promo, setPromo] = useState<{ from: ChessSquare; to: ChessSquare } | null>(null);
  const [cursor, setCursor] = useState<ChessSquare>(flipped ? "e8" : "e1");
  const press = useRef<Press | null>(null);
  /* The picker opens under the finger that just chose the square. The click
     that same tap produces must not pick a piece: an option only answers a
     press that started on the picker (or the keyboard). */
  const promoPressed = useRef(false);
  const snapTimer = useRef<number | null>(null);

  const targets = useMemo(() => {
    const map = new Map<ChessSquare, Target>();
    if (!selected || !position || !canMove) return map;
    for (const move of legalChessMoves(position, selected)) {
      map.set(move.to, {
        capture: move.captured !== null || move.flag === "enpassant",
        promotion: move.promotion !== null,
      });
    }
    return map;
  }, [selected, position, canMove]);

  const clearSnap = () => {
    if (snapTimer.current !== null) window.clearTimeout(snapTimer.current);
    snapTimer.current = null;
  };
  useEffect(() => clearSnap, []);

  // the turn passed, the position changed, or the socket dropped: nothing stays in hand
  useEffect(() => {
    if (canMove) return;
    press.current = null;
    clearSnap();
    setSelected(null);
    setDrag(null);
    setPromo(null);
  }, [canMove]);

  const mine = (square: ChessSquare): boolean => !!myColor && pieces[square]?.color === myColor;

  const attempt = (from: ChessSquare, to: ChessSquare, known?: Target) => {
    const target = known ?? targets.get(to);
    if (!target) return false;
    if (target.promotion) {
      promoPressed.current = false;
      setPromo({ from, to });
      return true;
    }
    setSelected(null);
    onMove(from, to, null);
    return true;
  };

  /* one "tap" on a square — shared by pointer taps and the keyboard */
  const tap = (square: ChessSquare, wasSelected: boolean) => {
    if (!canMove) return;
    if (mine(square)) {
      setSelected(wasSelected ? null : square);
      return;
    }
    if (selected && attempt(selected, square)) return;
    setSelected(null);
  };

  const squareFromPoint = (x: number, y: number): ChessSquare | null => {
    if (!board) return null;
    const rect = board.getBoundingClientRect();
    const col = Math.floor(((x - rect.left) / rect.width) * 8);
    const row = Math.floor(((y - rect.top) / rect.height) * 8);
    if (col < 0 || col > 7 || row < 0 || row > 7) return null;
    return squareAt(col, row, flipped);
  };

  /* fly the dragged piece back to where it came from, then drop the ghost */
  const snapBack = () => {
    setDrag((current) => {
      if (!current || !board) return null;
      const rect = board.getBoundingClientRect();
      const cell = cellOf(current.square, flipped);
      return {
        ...current,
        over: null,
        returning: true,
        x: rect.left + ((cell.col + 0.5) * rect.width) / 8,
        y: rect.top + ((cell.row + 0.5) * rect.height) / 8,
      };
    });
    clearSnap();
    snapTimer.current = window.setTimeout(() => {
      snapTimer.current = null;
      setDrag(null);
    }, SNAP_MS);
  };

  const cancelGesture = () => {
    const current = press.current;
    press.current = null;
    if (current?.dragging) snapBack();
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (promo || !canMove || (e.pointerType === "mouse" && e.button !== 0)) return;
    const square = squareFromPoint(e.clientX, e.clientY);
    if (!square) return;
    setCursor(square);
    if (!mine(square)) {
      tap(square, false);
      return;
    }
    clearSnap();
    setDrag(null);
    press.current = {
      square,
      x: e.clientX,
      y: e.clientY,
      pointerId: e.pointerId,
      dragging: false,
      wasSelected: selected === square,
    };
    setSelected(square); // immediate feedback: the piece is picked up on press
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const current = press.current;
    if (!current || current.pointerId !== e.pointerId) return;
    if (!current.dragging) {
      if (Math.hypot(e.clientX - current.x, e.clientY - current.y) < DRAG_START_PX) return;
      current.dragging = true;
    }
    setDrag({
      square: current.square,
      x: e.clientX,
      y: e.clientY,
      over: squareFromPoint(e.clientX, e.clientY),
      returning: false,
    });
  };

  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const current = press.current;
    if (!current || current.pointerId !== e.pointerId) return;
    press.current = null;
    if (!current.dragging) {
      if (current.wasSelected) setSelected(null);
      return;
    }
    const to = squareFromPoint(e.clientX, e.clientY);
    const target = to ? targets.get(to) : undefined;
    if (to && target) {
      setDrag(null);
      attempt(current.square, to, target);
      return;
    }
    snapBack();
  };

  // Esc: put the piece back / close the promotion picker
  const active = !!selected || !!drag || !!promo;
  const cancelRef = useLatest(cancelGesture);
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      cancelRef.current();
      setPromo(null);
      setSelected(null);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [active, cancelRef]);

  const promoCell = promo ? cellOf(promo.to, flipped) : null;
  const rect = drag && board ? board.getBoundingClientRect() : null;
  const dragPiece = drag ? pieces[drag.square] : null;

  return (
    <div
      ref={setBoard}
      className={cx("ch-board", canMove && "is-live", drag && !drag.returning && "is-dragging")}
      data-flipped={flipped ? "1" : "0"}
      data-gf-main=""
      role="grid"
      aria-label={t("chess.board")}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={cancelGesture}
      onLostPointerCapture={() => {
        if (press.current) cancelGesture();
      }}
    >
      {Array.from({ length: 64 }, (_, i) => {
        const col = i % 8;
        const row = Math.floor(i / 8);
        const square = squareAt(col, row, flipped);
        const piece = pieces[square];
        const target = targets.get(square);
        const file = FILES.indexOf(square[0]!);
        const rank = Number(square[1]);
        const dark = (file + rank) % 2 === 1;
        const over = drag && !drag.returning && drag.over === square && drag.square !== square;
        const label = piece
          ? fmt(t("chess.sq.piece"), { sq: square, color: t(`chess.color.${piece.color}`), piece: t(`chess.piece.${piece.type}`) })
          : square;
        return (
          <button
            key={square}
            type="button"
            role="gridcell"
            className={cx(
              "ch-sq",
              dark ? "is-dark" : "is-light",
              lastMove && (lastMove.from === square || lastMove.to === square) && "is-last",
              selected === square && "is-sel",
              // picked up, but it has nowhere to go (pinned, or the king is in check)
              selected === square && canMove && !drag && targets.size === 0 && "is-stuck",
              checkSquare === square && "is-check",
              target && (target.capture ? "is-capture" : "is-target"),
              drag?.square === square && "is-origin",
              over && (target ? "is-over-ok" : "is-over-no"),
            )}
            data-sq={square}
            data-piece={piece ? `${piece.color}${piece.type}` : undefined}
            tabIndex={cursor === square ? 0 : -1}
            aria-label={target ? `${label} · ${t("chess.sq.legal")}` : label}
            aria-pressed={mine(square) ? selected === square : undefined}
            onFocus={() => setCursor(square)}
            onClick={(e) => {
              // pointer taps are handled in onPointerDown/Up; Enter/Space arrive as detail 0
              if (e.detail === 0) tap(square, selected === square);
            }}
            onKeyDown={(e) => {
              const next = gridArrow(e, col, row, 8);
              if (!next) return;
              const to = squareAt(next.col, next.row, flipped);
              setCursor(to);
              board?.querySelector<HTMLElement>(`[data-sq="${to}"]`)?.focus();
            }}
          >
            {col === 0 ? <span className="ch-sq__rank">{rank}</span> : null}
            {row === 7 ? <span className="ch-sq__file">{square[0]}</span> : null}
            {piece ? <ChessPieceArt color={piece.color} type={piece.type} /> : null}
            {target ? <span className="ch-sq__hint" aria-hidden="true" /> : null}
          </button>
        );
      })}

      {drag && dragPiece && rect ? (
        <span
          className={cx("ch-ghost", drag.returning && "is-returning")}
          style={{ left: drag.x - rect.left, top: drag.y - rect.top }}
          aria-hidden="true"
        >
          <ChessPieceArt color={dragPiece.color} type={dragPiece.type} />
        </span>
      ) : null}

      {promo && promoCell && myColor ? (
        <>
          <button
            type="button"
            className="ch-promo__scrim"
            aria-label={t("duel.cancel")}
            onPointerDown={(e) => {
              e.stopPropagation();
              promoPressed.current = true;
            }}
            onClick={(e) => {
              if (e.detail !== 0 && !promoPressed.current) return;
              setPromo(null);
              setSelected(null);
            }}
          />
          <div
            className="ch-promo"
            role="group"
            aria-label={t("chess.promo")}
            style={{ "--ch-promo-col": promoCell.col, "--ch-promo-row": promoCell.row } as CSSProperties}
            onPointerDown={(e) => {
              e.stopPropagation();
              promoPressed.current = true;
            }}
          >
            {PROMOTIONS.map((type, i) => (
              <button
                key={type}
                type="button"
                className="ch-promo__opt"
                data-promo={type}
                aria-label={t(`chess.piece.${type}`)}
                autoFocus={i === 0}
                onClick={(e) => {
                  if (e.detail !== 0 && !promoPressed.current) return;
                  const move = promo;
                  setPromo(null);
                  setSelected(null);
                  onMove(move.from, move.to, type);
                }}
              >
                <ChessPieceArt color={myColor} type={type} />
              </button>
            ))}
          </div>
        </>
      ) : null}
    </div>
  );
};
