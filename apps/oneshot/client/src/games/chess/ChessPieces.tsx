import type { ReactElement } from "react";
import type { ChessColor, ChessPieceType } from "@oneshot/shared";
import { useTheme } from "../../theme";

/* Chess piece set, one per theme, drawn inline so the colours come from the
   theme tokens (see chess.css: --ch-w-fill / --ch-w-line / --ch-b-fill / --ch-b-line).
   pop    : bold sticker pieces, flat fill + thick outline
   arcade : 12×12 pixel pieces; white is solid, black is dark with a bright outline */

/* ---------- pop: vector stickers on a 48 box ---------- */
const BASE = <rect x="10.5" y="38" width="27" height="6" rx="1.5" />;

const POP: Record<ChessPieceType, ReactElement> = {
  p: (
    <>
      <path d="M19.5 25h9l4.5 13h-18z" />
      <rect x="16.5" y="21" width="15" height="4.5" rx="1.5" />
      <circle cx="24" cy="14" r="7" />
      {BASE}
    </>
  ),
  r: (
    <>
      <rect x="15.5" y="18" width="17" height="20" />
      <path d="M12 6h6v4.5h3.5V6h5v4.5H30V6h6v12.5H12z" />
      {BASE}
    </>
  ),
  n: (
    <>
      <path d="M35 38V25c0-10-5-16-13-17.5L19.5 4 17 9.5C12.500 12.500 10 17 9 23.500l4 4 6.500-4.500 3 1C17 30 15 34 14.500 38z" />
      <circle className="ch-pc__mark" cx="19" cy="15.500" r="1.600" />
      {BASE}
    </>
  ),
  b: (
    <>
      <path d="M19.500 28h9l3.500 10h-16z" />
      <rect x="16.500" y="24" width="15" height="4.500" rx="1.500" />
      <ellipse cx="24" cy="15.500" rx="7" ry="9" />
      <circle cx="24" cy="5" r="2.600" />
      <path className="ch-pc__mark ch-pc__mark--line" d="M25.500 10.500l3.500 4" />
      {BASE}
    </>
  ),
  q: (
    <>
      <path d="M10.500 15l5.500 10 1.500-12.500 4 12L24 11l2.500 13.500 4-12L32 25l5.500-10L34 38H14z" />
      <circle cx="10.500" cy="13.500" r="2.700" />
      <circle cx="17.500" cy="10.500" r="2.700" />
      <circle cx="24" cy="8.500" r="2.700" />
      <circle cx="30.500" cy="10.500" r="2.700" />
      <circle cx="37.500" cy="13.500" r="2.700" />
      {BASE}
    </>
  ),
  k: (
    <>
      <path d="M13 22c0-4 3-6.500 7-6.500h8c4 0 7 2.500 7 6.500l-2.500 16h-17z" />
      <path d="M22 3h4v3.500h3.500v4H26V16h-4v-5.500h-3.500v-4H22z" />
      {BASE}
    </>
  ),
};

/* ---------- arcade: pixel bitmaps ---------- */
const PIXELS: Record<ChessPieceType, string[]> = {
  p: [
    "............",
    ".....XX.....",
    "....XXXX....",
    "....XXXX....",
    ".....XX.....",
    "....XXXX....",
    ".....XX.....",
    ".....XX.....",
    "....XXXX....",
    "...XXXXXX...",
    "..XXXXXXXX..",
    "..XXXXXXXX..",
  ],
  r: [
    "............",
    "..XX.XX.XX..",
    "..XX.XX.XX..",
    "..XXXXXXXX..",
    "...XXXXXX...",
    "...XXXXXX...",
    "...XXXXXX...",
    "...XXXXXX...",
    "...XXXXXX...",
    "..XXXXXXXX..",
    ".XXXXXXXXXX.",
    ".XXXXXXXXXX.",
  ],
  n: [
    "............",
    "....X.X.....",
    "...XXXXX....",
    "..XXXXXXX...",
    ".XXX.XXXXX..",
    ".XXXXXXXXX..",
    "..XX..XXXX..",
    ".....XXXXX..",
    "....XXXXX...",
    "...XXXXXXX..",
    "..XXXXXXXX..",
    "..XXXXXXXX..",
  ],
  b: [
    ".....XX.....",
    "....XXXX....",
    "...XXX.XX...",
    "...XX.XXX...",
    "...XXXXXX...",
    "....XXXX....",
    ".....XX.....",
    "....XXXX....",
    ".....XX.....",
    "....XXXX....",
    "..XXXXXXXX..",
    "..XXXXXXXX..",
  ],
  q: [
    "............",
    "X..X.XX.X..X",
    "X..X.XX.X..X",
    "XX.XXXXXX.XX",
    "XXXXXXXXXXXX",
    ".XXXXXXXXXX.",
    ".XXXXXXXXXX.",
    "..XXXXXXXX..",
    "..XXXXXXXX..",
    "..XXXXXXXX..",
    ".XXXXXXXXXX.",
    ".XXXXXXXXXX.",
  ],
  k: [
    ".....XX.....",
    "...XXXXXX...",
    ".....XX.....",
    "..XX.XX.XX..",
    ".XXXXXXXXXX.",
    ".XXXXXXXXXX.",
    ".XXXXXXXXXX.",
    "..XXXXXXXX..",
    "...XXXXXX...",
    "..XXXXXXXX..",
    ".XXXXXXXXXX.",
    ".XXXXXXXXXX.",
  ],
};

/* one path for the whole silhouette (horizontal runs merged) */
const pixelPath = (rows: string[]): string => {
  let d = "";
  rows.forEach((row, y) => {
    let start = -1;
    for (let x = 0; x <= row.length; x += 1) {
      const on = row[x] === "X";
      if (on && start < 0) start = x;
      if (!on && start >= 0) {
        d += `M${start} ${y}h${x - start}v1h-${x - start}z`;
        start = -1;
      }
    }
  });
  return d;
};
const ARCADE = Object.fromEntries(
  (Object.keys(PIXELS) as ChessPieceType[]).map((type) => [type, pixelPath(PIXELS[type])]),
) as Record<ChessPieceType, string>;

export const ChessPieceArt = ({
  color,
  type,
  className,
}: {
  color: ChessColor;
  type: ChessPieceType;
  className?: string;
}) => {
  const theme = useTheme((s) => s.theme);
  const cls = `ch-pc ch-pc--${color}${className ? ` ${className}` : ""}`;
  if (theme === "arcade") {
    const art = ARCADE[type];
    return (
      <svg className={`${cls} ch-pc--px`} viewBox="0 0 12 12" shapeRendering="crispEdges" aria-hidden="true" focusable="false">
        {/* the same silhouette twice: a stroked copy underneath is the outline */}
        <path className="ch-pc__line" d={art} />
        <path className="ch-pc__fill" d={art} />
      </svg>
    );
  }
  return (
    <svg className={`${cls} ch-pc--vec`} viewBox="3 2 42 42" aria-hidden="true" focusable="false">
      {POP[type]}
    </svg>
  );
};
