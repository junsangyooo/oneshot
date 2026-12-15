/** How long a sent game action may wait for the server's answer before the
    lock that waits on it gives up (a message lost on a dropped link answers
    with nothing at all). */
export const ACTION_LOCK_MS = 5000;

export type PendingIds = Readonly<Record<string, true>>;

export type PendingActions = {
  /** a sent action now waits for its answer (game:ack, a refusal, or the timeout) */
  add(id: string): void;
  /** the answer arrived; false when the id was not waiting (already settled) */
  settle(id: string): boolean;
  /** forget everything in flight (the link came back, or the room is gone) */
  clear(): void;
};

/* The game actions this device sent and the server has not answered yet.
   Each one settles on the first of: its game:ack, an error carrying its
   clientActionId (STALE_ACTION included), or ACTION_LOCK_MS of silence.
   `onChange` gets a fresh object every time, so a store selector
   (`id in pending`) sees the change. Pure (no React, no store) so the release
   rules can be tested with fake timers. */
export const createPendingActions = (
  onChange: (ids: PendingIds) => void,
  ms: number = ACTION_LOCK_MS,
): PendingActions => {
  let ids: Record<string, true> = {};
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const settle = (id: string): boolean => {
    if (!(id in ids)) return false;
    const timer = timers.get(id);
    if (timer !== undefined) clearTimeout(timer);
    timers.delete(id);
    const next = { ...ids };
    delete next[id];
    ids = next;
    onChange(ids);
    return true;
  };
  return {
    add(id) {
      if (id in ids) return;
      ids = { ...ids, [id]: true };
      timers.set(
        id,
        setTimeout(() => settle(id), ms),
      );
      onChange(ids);
    },
    settle,
    clear() {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      if (Object.keys(ids).length === 0) return;
      ids = {};
      onChange(ids);
    },
  };
};
