/* A new build replaced the files this tab was started from: the chunk of the
   screen on display can no longer be fetched, or the server refuses this
   bundle's room protocol (CLIENT_OUTDATED). One reload picks up the new build;
   the reconnect token brings the player back to the same seat. Never more than
   once a minute, so an offline phone (or a stale cache) does not loop.
   Returns false when it did not reload (throttled or storage blocked) — the
   caller then shows its page with a manual reload button.

   Only a chunk the CURRENT screen needs may reload the page (games/registry
   `useGameScreen` via `loadNeededChunk`). Background work — preloading every
   game screen on entering a room, the theme's bold font stylesheet — fails
   silently: a reload there would throw the player out of a screen that works. */
const RELOAD_KEY = "oneshot.chunkReloadAt";

export const reloadForFreshBuild = (): boolean => {
  try {
    const last = Number(sessionStorage.getItem(RELOAD_KEY) ?? 0);
    if (Date.now() - last < 60_000) return false;
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  } catch {
    return false;
  }
  window.location.reload();
  return true;
};

/** Load a chunk the screen on display needs. A failure is tried once more
 * after `retryMs` (a network blip is not a new build); a second failure means
 * the file is gone → `reload` (reloadForFreshBuild). Resolves true once loaded. */
export const loadNeededChunk = async (
  load: () => Promise<boolean>,
  options: { reload?: () => unknown; retryMs?: number; wait?: (ms: number) => Promise<void> } = {},
): Promise<boolean> => {
  const { reload = reloadForFreshBuild, retryMs = 1500 } = options;
  const wait = options.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  if (await load()) return true;
  await wait(retryMs);
  if (await load()) return true;
  reload();
  return false;
};
