import type { GameId } from "@oneshot/shared";
import type { ThemeId } from "../theme";

/* display-only meta for each game: the fallback glyph character drawn when a
   game has neither a thumbnail PNG nor a generated glyph icon. */
export type GameMeta = {
  glyph: string;
};

export const GAME_META: Record<GameId, GameMeta> = {
  kinggame: { glyph: "♔" },
  upstage: { glyph: "⛁" },
  liar: { glyph: "◎" },
  "fool-liar": { glyph: "✕" },
  arithmetic: { glyph: "⌗" },
  allout: { glyph: "◆" },
  dice: { glyph: "⚄" },
  roulette: { glyph: "◉" },
  rummikub: { glyph: "▤" },
  sudoku: { glyph: "▦" },
  chess: { glyph: "♞" },
  gomoku: { glyph: "●" },
  stopwatch: { glyph: "◷" },
  loop: { glyph: "⬚" },
};

export const GAME_ORDER: GameId[] = [
  "kinggame",
  "upstage",
  "allout",
  "rummikub",
  "sudoku",
  "loop",
  "chess",
  "gomoku",
  "dice",
  "roulette",
  "stopwatch",
  "liar",
  "fool-liar",
  "arithmetic",
];

export const gameMeta = (id: GameId): GameMeta =>
  GAME_META[id] ?? { glyph: "▣" };

/* Games rated 19+ by default content (the chip on their card). */
export const ADULT_GAMES: ReadonlySet<GameId> = new Set<GameId>(["kinggame"]);

/* themed game thumbnail (WebP, used at 48px and up). Small spots use the
   inline glyph from ui/icons.generated.ts; games without art fall back to the
   `glyph` character above. */
export const gameThumb = (id: GameId, theme: ThemeId): string => `/themes/${theme}/games/${id}.webp`;

/* Games whose thumbnails exist in BOTH themes
   (public/themes/{pop,arcade}/games/<id>.webp). Only these request an image, so
   a game without art never produces a 404.
   To add art for a new game: drop the two 512×512 PNGs at
   public/themes/pop/games/<id>.png and public/themes/arcade/games/<id>.png,
   run `node scripts/optimize-images.mjs` (PNG → WebP), then add the id here.
   `design.test.ts` fails if this list and the files on disk disagree. */
export const GAME_THUMB_IDS: ReadonlySet<GameId> = new Set<GameId>([
  "kinggame",
  "upstage",
  "liar",
  "fool-liar",
  "allout",
  "dice",
  "roulette",
  "rummikub",
  "sudoku",
  "chess",
  "gomoku",
  "stopwatch",
  "loop",
]);
