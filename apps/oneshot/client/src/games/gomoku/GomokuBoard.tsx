import { useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import type { GomokuCell, GomokuColor, GomokuMove, GomokuPoint } from "@oneshot/shared";
import { GOMOKU_SIZE } from "@oneshot/shared";
import { fmt, useT } from "../../i18n";
import { useTheme } from "../../theme";
import { gridArrow } from "../duel/duel";

const cx = (...parts: Array<string | false | null | undefined>): string => parts.filter(Boolean).join(" ");

const N = GOMOKU_SIZE;
const STARS: Array<[number, number]> = [
  [3, 3],
  [11, 3],
  [7, 7],
  [3, 11],
  [11, 11],
];

/* arcade stones are pixel circles (not diamonds): a 16×16 bitmap disc, plus a
   smaller disc for the hollow centre of the black stone */
const disc = (radius: number): string => {
  let d = "";
  for (let y = 0; y < 16; y += 1) {
    let start = -1;
    for (let x = 0; x <= 16; x += 1) {
      const inside = x < 16 && (x + 0.5 - 8) ** 2 + (y + 0.5 - 8) ** 2 <= radius ** 2;
      if (inside && start < 0) start = x;
      if (!inside && start >= 0) {
        d += `M${start} ${y}h${x - start}v1h-${x - start}z`;
        start = -1;
      }
    }
  }
  return d;
};
const PIXEL_OUTER = disc(7.3);
const PIXEL_INNER = disc(5.2);

export const GomokuStone = ({ color, className }: { color: GomokuColor; className?: string }) => {
  const theme = useTheme((s) => s.theme);
  const cls = cx("go-stone", `go-stone--${color}`, className);
  if (theme === "arcade") {
    return (
      <svg className={cx(cls, "go-stone--px")} viewBox="0 0 16 16" shapeRendering="crispEdges" aria-hidden="true" focusable="false">
        <path className="go-stone__line" d={PIXEL_OUTER} />
        <path className="go-stone__fill" d={PIXEL_INNER} />
      </svg>
    );
  }
  return (
    <svg className={cx(cls, "go-stone--round")} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <circle className="go-stone__disc" cx="8" cy="8" r="7" />
    </svg>
  );
};

const key = (x: number, y: number): number => y * N + x;

/* 15×15 line board; stones sit on the intersections (each cell button is
   centred on one). A tap marks a point (preview + crosshair) and the dock
   confirms it; with `direct` (wide screen + mouse) a click places at once. */
export const GomokuBoard = ({
  board,
  moves,
  myColor,
  canPlace,
  direct,
  preview,
  previewBad,
  forbidden,
  pending,
  winLine,
  showNumbers,
  onPick,
  onPlace,
}: {
  board: GomokuCell[];
  moves: GomokuMove[];
  myColor: GomokuColor | null;
  canPlace: boolean;
  direct: boolean;
  preview: GomokuPoint | null;
  previewBad: boolean;
  forbidden: GomokuPoint[];
  /** my stone, shown before the server answers */
  pending: GomokuPoint | null;
  winLine: GomokuPoint[] | null;
  showNumbers: boolean;
  onPick: (point: GomokuPoint) => void;
  onPlace: (point: GomokuPoint) => void;
}) => {
  const t = useT();
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const [cursor, setCursor] = useState<GomokuPoint>({ x: 7, y: 7 });
  const [hover, setHover] = useState<GomokuPoint | null>(null);

  /* Touch: points are small, so the mark also follows a finger that slides
     across the board — the crosshair shows where it is, the dock confirms. */
  const sliding = useRef<number | null>(null);
  const pointAt = (clientX: number, clientY: number): GomokuPoint | null => {
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    const x = Math.floor(((clientX - rect.left) / rect.width) * N);
    const y = Math.floor(((clientY - rect.top) / rect.height) * N);
    return x < 0 || y < 0 || x >= N || y >= N ? null : { x, y };
  };
  const slideTo = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (sliding.current !== e.pointerId || !canPlace || direct) return;
    const point = pointAt(e.clientX, e.clientY);
    if (!point || board[key(point.x, point.y)] !== 0) return;
    if (preview && preview.x === point.x && preview.y === point.y) return;
    onPick(point);
  };

  const numberAt = new Map<number, number>();
  for (const move of moves) numberAt.set(key(move.x, move.y), move.n);
  const last = moves[moves.length - 1] ?? null;
  const banned = new Set(forbidden.map((p) => key(p.x, p.y)));
  const winning = new Set((winLine ?? []).map((p) => key(p.x, p.y)));
  const hovering = direct && canPlace && hover && board[key(hover.x, hover.y)] === 0 ? hover : null;
  const cross = preview ?? hovering;
  const crossBad = preview ? previewBad : !!hovering && banned.has(key(hovering.x, hovering.y));

  return (
    <div
      ref={setEl}
      className={cx("go-board", canPlace && "is-live", winLine && "is-won")}
      data-gf-main=""
      role="grid"
      aria-label={t("gomoku.board")}
      onPointerLeave={() => setHover(null)}
      onPointerDown={(e) => {
        sliding.current = canPlace && !direct ? e.pointerId : null;
      }}
      onPointerMove={slideTo}
      onPointerUp={() => {
        sliding.current = null;
      }}
      onPointerCancel={() => {
        sliding.current = null;
      }}
    >
      <svg className="go-lines" viewBox={`0 0 ${N} ${N}`} aria-hidden="true" focusable="false">
        {Array.from({ length: N }, (_, i) => (
          <g key={i}>
            <line x1={0.5} x2={N - 0.5} y1={i + 0.5} y2={i + 0.5} />
            <line y1={0.5} y2={N - 0.5} x1={i + 0.5} x2={i + 0.5} />
          </g>
        ))}
        {STARS.map(([x, y]) => (
          <circle key={`${x}-${y}`} className="go-lines__star" cx={x + 0.5} cy={y + 0.5} r={0.13} />
        ))}
        {cross ? (
          <g className={cx("go-cross", crossBad && "is-bad")}>
            <line x1={0.5} x2={N - 0.5} y1={cross.y + 0.5} y2={cross.y + 0.5} />
            <line y1={0.5} y2={N - 0.5} x1={cross.x + 0.5} x2={cross.x + 0.5} />
          </g>
        ) : null}
      </svg>

      {Array.from({ length: N * N }, (_, i) => {
        const x = i % N;
        const y = Math.floor(i / N);
        const cell = board[i] ?? 0;
        const isPending = !!pending && pending.x === x && pending.y === y && cell === 0;
        const stone: GomokuColor | null = cell === 1 ? "black" : cell === 2 ? "white" : isPending ? myColor : null;
        const isPreview = !stone && !!cross && cross.x === x && cross.y === y;
        const isBanned = !stone && banned.has(i);
        const n = numberAt.get(i);
        const isLast = !!last && last.x === x && last.y === y && cell !== 0;
        const label = stone
          ? fmt(t("gomoku.pt.stone"), { x: x + 1, y: y + 1, color: t(`gomoku.color.${stone}`) })
          : isBanned
            ? fmt(t("gomoku.pt.banned"), { x: x + 1, y: y + 1 })
            : fmt(t("gomoku.pt.empty"), { x: x + 1, y: y + 1 });
        return (
          <button
            key={i}
            type="button"
            role="gridcell"
            className={cx(
              "go-pt",
              stone && "has-stone",
              isLast && "is-last",
              isBanned && "is-banned",
              isPreview && "is-preview",
              winLine && stone && (winning.has(i) ? "is-win" : "is-dim"),
            )}
            data-x={x}
            data-y={y}
            data-stone={stone ?? undefined}
            tabIndex={cursor.x === x && cursor.y === y ? 0 : -1}
            aria-label={label}
            onFocus={() => setCursor({ x, y })}
            onPointerEnter={(e) => {
              if (e.pointerType === "mouse") setHover({ x, y });
            }}
            onClick={() => {
              if (!canPlace || stone) return;
              if (direct && !isBanned) onPlace({ x, y });
              else onPick({ x, y });
            }}
            onKeyDown={(e) => {
              const next = gridArrow(e, x, y, N);
              if (!next) return;
              setCursor({ x: next.col, y: next.row });
              el?.querySelector<HTMLElement>(`[data-x="${next.col}"][data-y="${next.row}"]`)?.focus();
            }}
          >
            {stone ? <GomokuStone color={stone} className={isPending ? "is-pending" : undefined} /> : null}
            {stone && showNumbers && n ? <span className="go-pt__n">{n}</span> : null}
            {stone && isLast && !showNumbers ? <span className="go-pt__last" aria-hidden="true" /> : null}
            {isPreview && myColor && !isBanned ? <GomokuStone color={myColor} className="is-ghost" /> : null}
            {isBanned ? <span className="go-pt__ban" aria-hidden="true" /> : null}
          </button>
        );
      })}
    </div>
  );
};
