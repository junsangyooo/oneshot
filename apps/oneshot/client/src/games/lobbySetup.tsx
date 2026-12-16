import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { GameId } from "@oneshot/shared";
import { useRoomStore } from "../app/useRoomStore";
import { useT } from "../i18n";
import { Button, Icon, Sheet } from "../ui/kit";

/* =========================================================
   The lobby card of a game that takes its options BEFORE it
   starts (sudoku · loop · chess · gomoku): the current options
   as chips, and for the host a sheet to change them. The
   server reads the options sent with room:selectGame when the
   game starts; guests see the same card read-only.
   One shell for every such game — a game fills the chips and
   the sheet's groups. Styles: lobbySetup.css (`.ls-*`).
   ========================================================= */

const cx = (...parts: Array<string | false | null | undefined>): string => parts.filter(Boolean).join(" ");

/** Props of a lobby setup card (a game manifest's `lobbySetup`). */
export type LobbySetupProps = {
  /** a guest's card: the host's choices, nothing to press */
  readOnly?: boolean;
  /** the host just picked this game on a narrow screen: open the options sheet now */
  autoOpen?: boolean;
  /** told once the sheet was opened for that pick (so it opens once per pick) */
  onAutoOpened?: () => void;
};

/* The options of the selected game live in the room state (the server keeps
   what the host last sent with room:selectGame), so every lobby — the host's
   after a reload, a new host's, a guest's read-only card — shows the same
   thing. `draft` is the host's edit until the server echoes it. */
export const useLobbyOptions = <T,>(
  gameId: GameId,
  parse: (raw: Record<string, unknown>) => T | null,
  fallback: () => T,
): [T, (next: T) => void] => {
  const raw = useRoomStore((s) =>
    s.roomState?.selectedGameId === gameId ? (s.roomState.selectedGameOptions ?? null) : null,
  );
  const fromRoom = raw && Object.keys(raw).length > 0 ? parse(raw) : null;
  const [draft, setDraft] = useState<T | null>(null);
  const roomKey = fromRoom ? JSON.stringify(fromRoom) : "";
  const draftKey = draft ? JSON.stringify(draft) : "";
  useEffect(() => {
    if (!draftKey) return;
    if (draftKey === roomKey) {
      setDraft(null);
      return;
    }
    // an edit the server never took must not hide the room's real options
    const timer = window.setTimeout(() => setDraft(null), 2000);
    return () => window.clearTimeout(timer);
  }, [draftKey, roomKey]);
  return [draft ?? fromRoom ?? fallback(), setDraft];
};

/** Open the card's options sheet once when the lobby asks for it: on a phone
 * the card sits below the fold and a host who just picked the game pressed
 * start without seeing it. One open per pick — the lobby clears the request. */
const useAutoOpen = (
  { autoOpen = false, readOnly = false, onAutoOpened }: LobbySetupProps,
  open: () => void,
): void => {
  const latest = useRef({ open, onAutoOpened });
  latest.current = { open, onAutoOpened };
  useEffect(() => {
    if (!autoOpen || readOnly) return;
    latest.current.onAutoOpened?.();
    latest.current.open();
  }, [autoOpen, readOnly]);
};

/** Host: keep the room's stored options equal to `options`. Sent only when
 * the room holds something else — a card that mounts on the way through the
 * lobby ("한 판 더") must not send a selectGame that lands after the game has
 * started. */
const useLobbySync = (gameId: GameId, options: object, readOnly: boolean): void => {
  const send = useRoomStore((s) => s.send);
  const wire = JSON.stringify(options);
  const roomWire = useRoomStore((s) =>
    s.roomState?.phase === "lobby" && s.roomState.selectedGameId === gameId
      ? JSON.stringify(s.roomState.selectedGameOptions ?? null)
      : null,
  );
  useEffect(() => {
    if (readOnly || roomWire === null || roomWire === wire) return;
    send({ type: "room:selectGame", gameId, options: JSON.parse(wire) as Record<string, unknown> });
  }, [wire, roomWire, gameId, send, readOnly]);
};

/** One option group in the sheet: a label, the control(s), an optional hint. */
export const SetupGroup = ({ label, hint, children }: { label: string; hint?: string | null; children: ReactNode }) => (
  <section className="ls-group">
    <h3 className="ls-group__label">{label}</h3>
    {children}
    {hint ? <p className="ls-hint">{hint}</p> : null}
  </section>
);

/** One option on a line: label (+ why it is off) left, a Stepper / Toggle right. */
export const SetupLine = ({
  label,
  off = null,
  children,
}: {
  label: string;
  /** why the control does nothing now ("시간 제한 없음") — dims it */
  off?: string | null;
  children: ReactNode;
}) => (
  <div className={cx("ls-line", off && "is-off")}>
    <span className="ls-line__label">
      {label}
      {off ? <small>{off}</small> : null}
    </span>
    {children}
  </div>
);

export const LobbySetupCard = ({
  gameId,
  options,
  chips,
  sheetTitle,
  extra,
  readOnly = false,
  autoOpen,
  onAutoOpened,
  children,
}: LobbySetupProps & {
  gameId: GameId;
  /** what the server should hold; sent whenever the room has something else */
  options: object;
  chips: ReactNode;
  sheetTitle: string;
  /** more on the card under the chips (a duel's who-plays picker) */
  extra?: ReactNode;
  /** the sheet's SetupGroup / SetupLine elements (host only) */
  children: ReactNode;
}) => {
  const t = useT();
  const [open, setOpen] = useState(false);
  useLobbySync(gameId, options, readOnly);
  useAutoOpen({ autoOpen, readOnly, onAutoOpened }, () => setOpen(true));
  return (
    <section className="ls-card" data-game={gameId} data-readonly={readOnly ? "1" : undefined}>
      <div className="ls-card__head">
        <h2 className="ls-card__title">
          <Icon name="gear" />
          <span>{t("frame.setup.title")}</span>
        </h2>
        {readOnly ? null : (
          <Button size="sm" className="ls-card__edit" onClick={() => setOpen(true)}>
            {t("lobby.setup.edit")}
          </Button>
        )}
      </div>
      <div className="ls-card__chips">{chips}</div>
      {extra}
      {readOnly ? null : (
        <Sheet
          open={open}
          onClose={() => setOpen(false)}
          title={sheetTitle}
          className="ls-sheet"
          foot={
            <Button kind="primary" size="lg" block onClick={() => setOpen(false)}>
              {t("action.close")}
            </Button>
          }
        >
          <div className="ls-sheet__body">{children}</div>
        </Sheet>
      )}
    </section>
  );
};
