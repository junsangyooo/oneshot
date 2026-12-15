import { useCallback, useState } from "react";
import { useRoomStore } from "../../app/useRoomStore";

export type GameActionOptions = {
  /** basedOnSeq: a refusal after the game moved on comes back STALE_ACTION
      (silent). For turn / phase actions — never race inputs. */
  gated?: boolean;
  /** false: nothing waits on this one (high-rate inputs) */
  track?: boolean;
};
export type SendGameAction = (type: string, payload?: unknown, options?: GameActionOptions) => string | null;

/** The store's sendGameAction (a stable function). */
export const useSendGameAction = (): SendGameAction => useRoomStore((s) => s.sendGameAction);

/** true while the action with this clientActionId waits for the server. */
export const useActionPending = (id: string | null): boolean =>
  useRoomStore((s) => id !== null && id in s.pendingActions);

/** An in-flight lock ("busy", a spinner on the pressed button) for the last
    action sent through `run`. It ends when the server answers that action —
    game:ack (after the state it caused), its refusal, STALE_ACTION — or after
    ACTION_LOCK_MS / a reconnect when the message was lost. AGENTS §7-5. */
export const useActionLock = (): { busy: boolean; run: SendGameAction; release: () => void } => {
  const send = useSendGameAction();
  const [id, setId] = useState<string | null>(null);
  const busy = useActionPending(id);
  const run = useCallback<SendGameAction>(
    (type, payload, options) => {
      const sent = send(type, payload, options);
      setId(sent);
      return sent;
    },
    [send],
  );
  const release = useCallback(() => setId(null), []);
  return { busy, run, release };
};
