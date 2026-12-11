import { useEffect, useRef } from "react";
import { useRoomStore } from "../../app/useRoomStore";
import { useLatest } from "../../ui/useLatest";

/** How long an optimistic lock may wait for the server's answer. */
export const ACTION_LOCK_MS = 5000;

export type LockWatch = {
  /** feed it the current lock + link state (every time either changes) */
  update(locked: boolean, linkLost: boolean): void;
  dispose(): void;
};

/* An optimistic lock ("busy", a pending move) normally ends when the server
   answers: the state moves, or an error arrives (errorSeq). A message that was
   LOST answers with neither, and the lock would freeze input for good. So the
   lock is also released
     - when the link comes back after a drop (whatever was in flight is gone,
       and the reconnect just delivered the authoritative state), and
     - after ACTION_LOCK_MS without any answer.
   Pure (no React) so the release logic can be tested with fake timers. */
export const createLockWatch = (release: () => void, ms: number = ACTION_LOCK_MS): LockWatch => {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let wasLost = false;
  const stop = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  return {
    update(locked, linkLost) {
      const recovered = wasLost && !linkLost;
      wasLost = linkLost;
      if (!locked) {
        stop();
        return;
      }
      if (recovered) {
        stop();
        release();
        return;
      }
      if (timer === null) {
        timer = setTimeout(() => {
          timer = null;
          release();
        }, ms);
      }
    },
    dispose: stop,
  };
};

/** Releases `locked` on link recovery and after ACTION_LOCK_MS (see above).
    State change and errorSeq releases stay with the caller. */
export const useLockRelease = (locked: boolean, release: () => void): void => {
  const linkLost = useRoomStore((s) => s.linkLost);
  const releaseRef = useLatest(release);
  const watch = useRef<LockWatch | null>(null);
  useEffect(() => {
    const created = createLockWatch(() => releaseRef.current());
    watch.current = created;
    return () => {
      created.dispose();
      watch.current = null;
    };
  }, [releaseRef]);
  useEffect(() => {
    watch.current?.update(locked, linkLost);
  }, [locked, linkLost]);
};
