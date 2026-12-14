import { useEffect, useSyncExternalStore } from "react";
import type { ComponentType } from "react";
import type { GameId, PartyRoomState } from "@oneshot/shared";
import { ChessLobbySetup } from "./chess/ChessLobbySetup";
import { GomokuLobbySetup } from "./gomoku/GomokuLobbySetup";
import { sudokuResultView } from "./sudoku/results";
import { stopwatchResultView } from "./stopwatch/results";
import { loopResultView } from "./loop/results";
import { LoopLobbySetup } from "./loop/LoopLobbySetup";
import { alloutResultView, diceResultView, upstageResultView } from "./scoreResults";
import { SudokuLobbySetup } from "./sudoku/SudokuLobbySetup";

/* Common props every in-game screen receives. Keep this in sync with the
   individual *GameScreen components. */
export type GameScreenProps = {
  roomState: PartyRoomState;
  privateState: unknown;
  currentPlayerId: string | null;
};

/* A game screen arrives as its own chunk, so the home screen does not pay for
   eleven games up front. */
export type GameScreenLoader = () => Promise<ComponentType<GameScreenProps>>;

/* Maps a gameId to its in-game screen. To wire up a new game, add a single
   entry here — App.tsx looks the active game up in this map and renders it,
   so no routing edits are needed. */
export const GAME_SCREENS: Partial<Record<GameId, GameScreenLoader>> = {
  kinggame: () => import("./kinggame/KingGameScreen").then((m) => m.KingGameScreen),
  liar: () => import("./liar/LiarGameScreen").then((m) => m.LiarGameScreen),
  "fool-liar": () => import("./liar/LiarGameScreen").then((m) => m.LiarGameScreen),
  upstage: () => import("./upstage/UpstageGameScreen").then((m) => m.UpstageGameScreen),
  allout: () => import("./allout/AlloutGameScreen").then((m) => m.AlloutGameScreen),
  dice: () => import("./dice/DiceGameScreen").then((m) => m.DiceGameScreen),
  roulette: () => import("./roulette/RouletteGameScreen").then((m) => m.RouletteGameScreen),
  rummikub: () => import("./rummikub/RummikubGameScreen").then((m) => m.RummikubGameScreen),
  sudoku: () => import("./sudoku/SudokuGameScreen").then((m) => m.SudokuGameScreen),
  stopwatch: () => import("./stopwatch/StopwatchGameScreen").then((m) => m.StopwatchGameScreen),
  loop: () => import("./loop/LoopGameScreen").then((m) => m.LoopGameScreen),
  chess: () => import("./chess/ChessGameScreen").then((m) => m.ChessGameScreen),
  gomoku: () => import("./gomoku/GomokuGameScreen").then((m) => m.GomokuGameScreen),
};

/* A game that draws its own results phase (chess, gomoku: the final board
   first, then the two result cards) instead of the shared ranking screen. */
export const GAME_RESULT_SCREENS: Partial<Record<GameId, GameScreenLoader>> = {
  chess: () => import("./chess/ChessResult").then((m) => m.ChessResultScreen),
  gomoku: () => import("./gomoku/GomokuResult").then((m) => m.GomokuResultScreen),
};

/* ---- loading ----
   Loaded screens are kept here and rendered synchronously, so a screen that
   was preloaded never shows a loading frame. */
const loaded = new Map<GameScreenLoader, ComponentType<GameScreenProps>>();
const pending = new Map<GameScreenLoader, Promise<boolean>>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

const load = (loader: GameScreenLoader): Promise<boolean> => {
  const running = pending.get(loader);
  if (running) return running;
  const attempt = loader().then(
    (component) => {
      loaded.set(loader, component);
      listeners.forEach((listener) => listener());
      return true;
    },
    () => {
      pending.delete(loader); // the next request tries again
      return false;
    },
  );
  pending.set(loader, attempt);
  return attempt;
};

/* A chunk that cannot be fetched while its screen is needed almost always
   means a new build replaced the files this tab was started from. One reload
   picks up the new build; the reconnect token brings the player back to the
   same seat. Never more than once a minute, so an offline phone does not loop. */
const RELOAD_KEY = "oneshot.chunkReloadAt";
const reloadForFreshBuild = () => {
  try {
    const last = Number(sessionStorage.getItem(RELOAD_KEY) ?? 0);
    if (Date.now() - last < 60_000) return;
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  } catch {
    return;
  }
  window.location.reload();
};

/** The screen behind a loader: the component once loaded, null while loading
 * (or when there is no loader). */
export const useGameScreen = (loader: GameScreenLoader | undefined): ComponentType<GameScreenProps> | null => {
  const component = useSyncExternalStore(subscribe, () => (loader ? (loaded.get(loader) ?? null) : null));
  useEffect(() => {
    if (!loader || loaded.has(loader)) return;
    void load(loader).then((ok) => {
      if (!ok) reloadForFreshBuild();
    });
  }, [loader]);
  return component;
};

/** Fetch every game screen ahead of need (failures are silent and retried on use). */
export const preloadGameScreens = (): void => {
  for (const loader of [...Object.values(GAME_SCREENS), ...Object.values(GAME_RESULT_SCREENS)]) void load(loader);
};

/* Options a game takes BEFORE it starts (sent with `room:selectGame`, read by
   the server at start): a card the lobby shows under the selected game. The
   host edits it; everyone else gets the same card read-only, so nobody learns
   the clock or the difficulty only once the game is on. Games with an in-game
   setup step do not need this. */
export const GAME_LOBBY_SETUP: Partial<Record<GameId, ComponentType<{ readOnly?: boolean }>>> = {
  sudoku: SudokuLobbySetup,
  loop: LoopLobbySetup,
  chess: ChessLobbySetup,
  gomoku: GomokuLobbySetup,
};
export const GameLobbySetup = ({ gameId, readOnly = false }: { gameId: GameId; readOnly?: boolean }) => {
  const Setup = GAME_LOBBY_SETUP[gameId];
  return Setup ? <Setup readOnly={readOnly} /> : null;
};

/* Final-results copy a game overrides (co-op games have no winner line). */
export type GameResultView = {
  /** replaces the "○○ 우승!" line (co-op games) */
  headline?: string;
  /** one fact line under it */
  summary?: string;
  /** the value at the end of a player's row */
  valueOf: (playerId: string) => string | undefined;
  /** small second value under it */
  subOf?: (playerId: string) => string | undefined;
  hideChampion?: boolean;
};
export const GAME_RESULT_VIEWS: Partial<
  Record<GameId, (roomState: PartyRoomState, lang: "ko" | "en") => GameResultView | null>
> = {
  sudoku: sudokuResultView,
  stopwatch: stopwatchResultView,
  loop: loopResultView,
  dice: diceResultView,
  upstage: upstageResultView,
  allout: alloutResultView,
};
