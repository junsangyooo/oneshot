import type { GameId } from "@oneshot/shared";
import { GAME_MANIFESTS, manifestOf } from "../games/manifests";
import type { ThemeId } from "../theme";

/* Display facts about the games, read from their manifests
   (games/<dir>/manifest.ts, listed in games/manifests.ts). */

/** the fallback glyph character drawn when a game has neither a thumbnail nor a generated glyph icon */
export const gameMeta = (id: GameId): { glyph: string } => ({ glyph: manifestOf(id)?.glyph ?? "▣" });

/** the order every game list shows */
export const GAME_ORDER: readonly GameId[] = GAME_MANIFESTS.map((m) => m.id);

/* Games rated 19+ by default content (the chip on their card). */
export const ADULT_GAMES: ReadonlySet<GameId> = new Set(GAME_MANIFESTS.filter((m) => m.adult).map((m) => m.id));

/* themed game thumbnail (WebP, used at 48px and up). Small spots use the
   inline glyph from ui/icons.generated.ts. */
export const gameThumb = (id: GameId, theme: ThemeId): string => `/themes/${theme}/games/${id}.webp`;

/* Games whose thumbnails exist in BOTH themes
   (public/themes/{pop,arcade}/games/<id>.webp): their manifest says `thumb`.
   Only these request an image, so a game without art never produces a 404.
   To add art for a new game: drop the two 512×512 PNGs at
   public/themes/pop/games/<id>.png and public/themes/arcade/games/<id>.png,
   run `node scripts/optimize-images.mjs` (PNG → WebP), then set `thumb: true`.
   `design.test.ts` fails if the manifests and the files on disk disagree. */
export const GAME_THUMB_IDS: ReadonlySet<GameId> = new Set(GAME_MANIFESTS.filter((m) => m.thumb).map((m) => m.id));
