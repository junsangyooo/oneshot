import type { ComponentType } from "react";
import type { GameId, PartyRoomState } from "@oneshot/shared";
import type { Lang } from "../i18n";
import type { GameFocus } from "./frame/layout";
import type { LobbySetupProps } from "./lobbySetup";

/* =========================================================
   What the client knows about one game, in one place: its
   screens (separate chunks), its lobby card and results copy
   (lazy too), and its display facts. Each game has
   games/<dir>/manifest.ts; games/manifests.ts lists them all.
   Adding a game's client side = its folder + one line there
   (+ its CSS import in main.tsx). games/assembly.test.ts
   checks the rest (screen, glyph, art, copy, styles).
   ========================================================= */

/* Common props every in-game screen receives. */
export type GameScreenProps = {
  roomState: PartyRoomState;
  privateState: unknown;
  currentPlayerId: string | null;
};

/** Code that arrives as its own chunk (fetched ahead, games/registry.tsx). */
export type Loader<T> = () => Promise<T>;
export type GameScreenLoader = Loader<ComponentType<GameScreenProps>>;

/* Final-results copy a game overrides on the shared results screen. */
export type GameResultView = {
  /** replaces the "○○ 우승!" line (a race nobody finished) */
  headline?: string;
  /** one fact line under it */
  summary?: string;
  /** the value at the end of a player's row */
  valueOf: (playerId: string) => string | undefined;
  /** small second value under it */
  subOf?: (playerId: string) => string | undefined;
  /** co-op games: no trophy, no last, no rank */
  hideChampion?: boolean;
};
export type GameResultViewOf = (roomState: PartyRoomState, lang: Lang) => GameResultView | null;

export type GameManifest = {
  id: GameId;
  /** the in-game screen */
  screen: GameScreenLoader;
  /** a results phase the game draws itself (two-seat games: final board, then cards) */
  resultScreen?: GameScreenLoader;
  /** options taken BEFORE the start (sent with room:selectGame): the lobby card */
  lobbySetup?: Loader<ComponentType<LobbySetupProps>>;
  /** the options this tab last chose for that card — read when the game is
      picked, so it is small and not lazy (games/<dir>/options.ts) */
  rememberedOptions?: () => Record<string, unknown>;
  /** final-results copy on the shared results screen */
  resultView?: Loader<GameResultViewOf>;
  /** fallback character when neither art nor a glyph icon draws (never for a listed game) */
  glyph: string;
  /** 19+ by default content (chip on its card) */
  adult?: boolean;
  /** which of the three how-to lines (howto.<id>.N) is the counter-intuitive one, drawn bold */
  keyLine: 1 | 2 | 3;
  /** thumbnails in both themes: public/themes/{pop,arcade}/games/<id>.webp */
  thumb: boolean;
  /** what the screen is about — the frame sizes the player display by it
      (games/frame/README.md §3): "board" race games keep a solo-size board
      (the others become a top-bar chip on phones), "table" turn-based hand
      games show the opponents as one line on a portrait phone, "seats" games
      are about the seats, "stage" games draw their players in their stage,
      "duel" games draw two player bars. Required: a new game must decide. */
  layout: { focus: GameFocus };
};
