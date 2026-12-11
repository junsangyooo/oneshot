import type { GameCatalogItem, GameId } from "@oneshot/shared";
import { gameCatalog } from "@oneshot/shared";
import { ADULT_GAMES, GAME_ORDER } from "../design/games";
import { fmt, gameTitle, lookup } from "../i18n";
import type { Lang } from "../i18n";

/* Display helpers shared by every place a game is listed (home preview,
   lobby picker, detail sheet, selected-game card). */

type Range = Pick<GameCatalogItem, "minPlayers" | "maxPlayers" | "extraWatch">;

export const playersLabel = (lang: Lang, game: Range): string => {
  const vars = { min: game.minPlayers, max: game.maxPlayers ?? 0 };
  if (game.maxPlayers === null) return fmt(lookup(lang, "players.min") ?? "", vars);
  if (game.maxPlayers === game.minPlayers) return fmt(lookup(lang, "players.exact") ?? "", vars);
  return fmt(lookup(lang, "players.range") ?? "", vars);
};

/** two-seat games with more people in the room: "2명 대국 · 1명 관전" */
export const watchNote = (lang: Lang, game: Range, count: number): string | null =>
  game.extraWatch && game.maxPlayers !== null && count > game.maxPlayers
    ? fmt(lookup(lang, "picker.watch") ?? "", { max: game.maxPlayers, n: count - game.maxPlayers })
    : null;

/** "2명~ · 10~30분" — player range and rough play time. With `count` (the
 * room's size) a two-seat game says who watches instead of its range. */
export const gameMetaLine = (lang: Lang, game: GameCatalogItem, count?: number): string =>
  [
    (count === undefined ? null : watchNote(lang, game, count)) ?? playersLabel(lang, game),
    lookup(lang, `gametime.${game.id}`),
  ]
    .filter(Boolean)
    .join(" · ");

export const gameStyle = (lang: Lang, id: GameId): string =>
  lookup(lang, `gamestyle.${id}`) ?? "";

export const isAdultGame = (id: GameId): boolean => ADULT_GAMES.has(id);

/** The three "how to play" lines; `keyLine` is the counter-intuitive rule shown bold. */
const KEY_LINE: Partial<Record<GameId, number>> = {
  kinggame: 2,
  upstage: 2,
  liar: 3,
  "fool-liar": 3,
  allout: 3,
  dice: 3,
  roulette: 2,
  rummikub: 2,
};
export const gameHowto = (lang: Lang, id: GameId): { lines: string[]; keyLine: number } => ({
  lines: [1, 2, 3].map((n) => lookup(lang, `howto.${id}.${n}`)).filter((l): l is string => !!l),
  keyLine: KEY_LINE[id] ?? 0,
});

/** why a game cannot start with `count` players (null when it fits) */
export const fitReason = (lang: Lang, game: Range, count: number): string | null => {
  if (count < game.minPlayers) {
    return fmt(lookup(lang, "picker.reason.min") ?? "", { min: game.minPlayers, need: game.minPlayers - count });
  }
  // two play and the rest watch: never "too many"
  if (game.maxPlayers !== null && count > game.maxPlayers && !game.extraWatch) {
    return fmt(lookup(lang, "picker.reason.max") ?? "", { max: game.maxPlayers, over: count - game.maxPlayers });
  }
  return null;
};

/* Catalog order for lists: GAME_ORDER first, then anything else the catalog
   marks available. Only "available" games are ever listed. */
export const listedGames = (catalog: GameCatalogItem[] = gameCatalog): GameCatalogItem[] => {
  const rank = (id: GameId) => {
    const i = GAME_ORDER.indexOf(id);
    return i < 0 ? GAME_ORDER.length : i;
  };
  return catalog
    .filter((game) => game.status === "available")
    .map((game, index) => ({ game, index }))
    .sort((a, b) => rank(a.game.id) - rank(b.game.id) || a.index - b.index)
    .map((entry) => entry.game);
};

export const titleOf = (lang: Lang, game: GameCatalogItem): string => gameTitle(lang, game.id, game.title);
