import { useEffect, useSyncExternalStore } from "react";
import type { GameId } from "@oneshot/shared";
import { loadNeededChunk, reloadForFreshBuild } from "../app/freshBuild";
import type { LobbySetupProps } from "./lobbySetup";
import type { Loader } from "./manifest";
import { GAME_MANIFESTS, manifestOf } from "./manifests";

/* The client's game parts as the app asks for them, from the manifests
   (games/manifests.ts). Screens, lobby cards and results copy are chunks: the
   home screen pays for none of them. */
export type { GameResultView, GameScreenLoader, GameScreenProps } from "./manifest";

/* ---------- loading ----------
   Loaded parts are kept here and rendered synchronously, so a part that was
   preloaded never shows a loading frame. */
const loaded = new Map<Loader<unknown>, unknown>();
const pending = new Map<Loader<unknown>, Promise<boolean>>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

const load = (loader: Loader<unknown>): Promise<boolean> => {
  const running = pending.get(loader);
  if (running) return running;
  const attempt = loader().then(
    (value) => {
      loaded.set(loader, value);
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

/* A chunk that cannot be fetched (twice) while it is needed on screen almost
   always means a new build replaced the files this tab was started from
   (app/freshBuild.ts reloads once a minute at most). This is the ONLY place a
   failed chunk reloads the page — preloads and font stylesheets stay silent. */
/** What a loader brings (a screen, a lobby card, a results view): the value
 * once loaded, null while loading (or when there is no loader). */
export const useLoaded = <T,>(loader: Loader<T> | undefined): T | null => {
  const value = useSyncExternalStore(subscribe, () =>
    loader ? ((loaded.get(loader as Loader<unknown>) as T | undefined) ?? null) : null,
  );
  useEffect(() => {
    if (!loader || loaded.has(loader)) return;
    let live = true;
    void loadNeededChunk(() => load(loader), { reload: () => live && reloadForFreshBuild() });
    return () => {
      live = false; // the screen moved on: its chunk is no longer needed
    };
  }, [loader]);
  return value;
};

/** Fetch every game's parts ahead of need (failures are silent and retried on use). */
export const preloadGameScreens = (): void => {
  for (const m of GAME_MANIFESTS) {
    for (const loader of [m.screen, m.resultScreen, m.lobbySetup, m.resultView]) if (loader) void load(loader);
  }
};

/** a game whose options are set in the lobby before it starts (it has a lobby card) */
export const hasLobbySetup = (gameId: GameId | null | undefined): boolean => !!manifestOf(gameId)?.lobbySetup;

/** room:selectGame for `gameId`, with this tab's remembered options. They
 * travel with the pick, so the room holds them from the start — guests see
 * the host's real choices at once and no second message has to fix them. */
export const selectGameMessage = (gameId: GameId) => {
  const options = manifestOf(gameId)?.rememberedOptions?.();
  return { type: "room:selectGame" as const, gameId, ...(options ? { options } : {}) };
};

/* Options a game takes BEFORE it starts (sent with `room:selectGame`, read by
   the server at start): a card the lobby shows under the selected game. The
   host edits it; everyone else gets the same card read-only, so nobody learns
   the clock or the difficulty only once the game is on. */
export const GameLobbySetup = ({ gameId, ...props }: LobbySetupProps & { gameId: GameId }) => {
  const Setup = useLoaded(manifestOf(gameId)?.lobbySetup);
  return Setup ? <Setup {...props} /> : null;
};
