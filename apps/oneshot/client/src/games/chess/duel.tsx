import { useCallback, useEffect, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import type { GameId, PartyRoomState, PublicPlayerState } from "@oneshot/shared";
import { useRoomStore } from "../../app/useRoomStore";
import { fmt, gameTitle, useLangStore, useT } from "../../i18n";
import { Avatar, Button, Chip, ConfirmDialog, Icon, IconButton, Sheet, TopBar } from "../../ui/kit";
import { SettingsModal } from "../../ui/SettingsSheet";
import { leaveBodyFor } from "../../room/RoomMenu";
import { useFrame } from "../frame";

/* =========================================================
   Two-seat board games (chess, gomoku): the parts both share.
   Two people play, everyone else in the room watches.
   ========================================================= */

const cx = (...parts: Array<string | false | null | undefined>): string => parts.filter(Boolean).join(" ");

export const useGameAction = () => {
  const send = useRoomStore((s) => s.send);
  return useCallback(
    (type: string, payload?: unknown) =>
      send({ type: "game:action", action: { type, payload, clientActionId: crypto.randomUUID() } }),
    [send],
  );
};

/** wall clock that re-renders every `ms` while `active` */
export const useNow = (active: boolean, ms = 250): number => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(timer);
  }, [active, ms]);
  // the state only schedules re-renders; the value is read fresh so a render
  // caused by something else (a new room state) never sees a stale clock
  void now;
  return Date.now();
};

export const formatClock = (ms: number): string => {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
};

/* ---------- spectators ---------- */
export const SpectatorCount = ({ count }: { count: number }) => {
  const t = useT();
  if (count <= 0) return null;
  return (
    <span className="du-watchers" title={fmt(t("duel.watchers"), { n: count })}>
      <Chip icon="eye">
        <span className="du-sr">{t("duel.watchers.label")} </span>
        {count}
      </Chip>
    </span>
  );
};

/* ---------- offers: non-blocking chips above the board ---------- */
export const Offers = ({ children }: { children: ReactNode }) => <div className="du-offers">{children}</div>;

export const OfferChip = ({
  kind,
  text,
  onAccept,
  onDecline,
  onCancel,
}: {
  /** e2e hook: draw · takeback · claim */
  kind: string;
  text: string;
  onAccept?: () => void;
  onDecline?: () => void;
  onCancel?: () => void;
}) => {
  const t = useT();
  const { locked } = useFrame();
  return (
    <div className="du-offer" data-offer={kind} role="group" aria-label={text}>
      <span className="du-offer__text">{text}</span>
      {onAccept ? (
        <Button kind="primary" size="sm" className="du-offer__yes" disabled={locked} onClick={onAccept}>
          {t("duel.accept")}
        </Button>
      ) : null}
      {onDecline ? (
        <Button size="sm" className="du-offer__no" disabled={locked} onClick={onDecline}>
          {t("duel.decline")}
        </Button>
      ) : null}
      {onCancel ? (
        <Button size="sm" className="du-offer__cancel" disabled={locked} onClick={onCancel}>
          {t("duel.cancel")}
        </Button>
      ) : null}
    </div>
  );
};

/** opponent has been gone: a countdown, then "승리 선언" */
export const ClaimChip = ({
  name,
  since,
  afterMs,
  onClaim,
}: {
  name: string;
  since: number;
  afterMs: number;
  onClaim: () => void;
}) => {
  const t = useT();
  const { locked } = useFrame();
  const now = useNow(true, 500);
  const left = since + afterMs - now;
  return (
    <div className="du-offer" data-offer="claim" role="group">
      <span className="du-offer__text">
        {left > 0
          ? fmt(t("duel.claim.wait"), { name, time: formatClock(left) })
          : fmt(t("duel.claim.ready"), { name })}
      </span>
      <Button kind="primary" size="sm" className="du-offer__yes" disabled={left > 0 || locked} onClick={onClaim}>
        {t("duel.claim")}
      </Button>
    </div>
  );
};

export const ResignConfirm = ({
  open,
  onClose,
  onConfirm,
}: {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) => {
  const t = useT();
  return (
    <ConfirmDialog
      open={open}
      onClose={onClose}
      onConfirm={onConfirm}
      title={t("duel.resign.title")}
      body={t("duel.resign.body")}
      confirmLabel={t("duel.resign")}
      cancelLabel={t("duel.cancel")}
    />
  );
};

/* ---------- board keyboard: arrows move a roving focus ---------- */
export const gridArrow = (
  e: KeyboardEvent<HTMLElement>,
  col: number,
  row: number,
  size: number,
): { col: number; row: number } | null => {
  const delta: Record<string, [number, number]> = {
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0],
    ArrowUp: [0, -1],
    ArrowDown: [0, 1],
  };
  const d = delta[e.key];
  if (!d) return null;
  e.preventDefault();
  return {
    col: Math.min(size - 1, Math.max(0, col + d[0])),
    row: Math.min(size - 1, Math.max(0, row + d[1])),
  };
};

/* ---------- lobby setup card (host) ----------
   These games have no in-game setup step: the server reads the options sent
   with room:selectGame when the host starts the game from the lobby. */
export const SetupGroup = ({ label, children }: { label: string; children: ReactNode }) => (
  <section className="du-setgroup">
    <h3 className="du-setgroup__label">{label}</h3>
    {children}
  </section>
);

/** who the server will seat: members not sitting out, in seat order */
export const useSeated = (): { members: PublicPlayerState[]; seated: PublicPlayerState[] } => {
  const roomPlayers = useRoomStore((s) => s.roomState?.players);
  const members = Object.values(roomPlayers ?? {}).sort((a, b) => a.seatIndex - b.seatIndex);
  return { members, seated: members.filter((p) => !p.sittingOut) };
};

export const LobbySetupCard = ({
  gameId,
  options,
  chips,
  sheetTitle,
  children,
}: {
  gameId: GameId;
  /** sent to the server whenever it changes (and once on mount: picking a game resets them) */
  options: Record<string, unknown>;
  chips: ReactNode;
  sheetTitle: string;
  children: ReactNode;
}) => {
  const t = useT();
  const send = useRoomStore((s) => s.send);
  const { members, seated } = useSeated();
  const [open, setOpen] = useState(false);
  const wire = JSON.stringify(options);
  useEffect(() => {
    send({ type: "room:selectGame", gameId, options: JSON.parse(wire) as Record<string, unknown> });
  }, [wire, gameId, send]);

  // two play, the rest watch: with more than two in the room the host says who plays
  const choosePlayers = members.length > 2 || seated.length !== members.length;
  return (
    <section className="du-lobby" data-game={gameId}>
      <div className="du-lobby__head">
        <h2 className="du-lobby__title">
          <Icon name="gear" />
          <span>{t("frame.setup.title")}</span>
        </h2>
        <Button size="sm" className="du-lobby__edit" onClick={() => setOpen(true)}>
          {t("duel.setup.edit")}
        </Button>
      </div>
      <div className="du-lobby__chips">{chips}</div>
      {choosePlayers ? (
        <div className="du-lobby__who" role="group" aria-label={t("duel.setup.who")}>
          <p className={cx("du-lobby__seats", seated.length !== 2 && "is-bad")}>
            <Icon name="eye" />
            <span>
              {seated.length === 2 ? t("duel.setup.watch") : fmt(t("duel.setup.pick2"), { n: seated.length })}
            </span>
          </p>
          <div className="du-lobby__members">
            {members.map((p) => (
              <button
                key={p.id}
                type="button"
                className={cx("du-member", !p.sittingOut && "is-on")}
                data-member={p.nickname}
                aria-pressed={!p.sittingOut}
                onClick={() => send({ type: "room:sitOut", playerId: p.id, sitOut: !p.sittingOut })}
              >
                <Avatar avatarKey={p.avatarKey} size="sm" />
                <span className="du-member__name">{p.nickname}</span>
                <span className="du-member__role">{p.sittingOut ? t("duel.setup.watching") : t("duel.setup.playing")}</span>
              </button>
            ))}
          </div>
        </div>
      ) : null}
      <Sheet
        open={open}
        onClose={() => setOpen(false)}
        title={sheetTitle}
        className="du-setup"
        foot={
          <Button kind="primary" size="lg" block onClick={() => setOpen(false)}>
            {t("action.close")}
          </Button>
        }
      >
        <div className="du-setup__body">{children}</div>
      </Sheet>
    </section>
  );
};

/* ---------- final result ---------- */
export type DuelCard = {
  playerId: string | null;
  outcome: "win" | "lose" | "draw";
  /** the side's token (king / stone) and its name ("백") */
  token: ReactNode;
  side: string;
};

export const DuelResult = ({
  gameId,
  roomState,
  currentPlayerId,
  headline,
  detail,
  cards,
  onShowBoard,
}: {
  gameId: GameId;
  roomState: PartyRoomState;
  currentPlayerId: string | null;
  headline: string;
  detail: string;
  cards: DuelCard[];
  onShowBoard: () => void;
}) => {
  const t = useT();
  const lang = useLangStore((s) => s.lang);
  const send = useRoomStore((s) => s.send);
  const setPickerRequested = useRoomStore((s) => s.setPickerRequested);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const leaveRoom = useRoomStore((s) => s.leaveRoom);
  // the host may be one of the watchers
  const me = currentPlayerId ? (roomState.players[currentPlayerId] ?? roomState.spectators?.[currentPlayerId]) : null;
  const isHost = me?.isHost ?? false;
  const canReplay = roomState.startBlock == null;

  return (
    <main className={cx("scr du-result", `scr--${gameId}-result`)}>
      <TopBar
        title={`${gameTitle(lang, gameId, gameId)} · ${t("duel.result")}`}
        sub={`#${roomState.roomCode}`}
        actions={<IconButton icon="gear" label={t("settings.title")} onClick={() => setSettingsOpen(true)} />}
      />
      <div className="du-result__body">
        <div className="du-result__lead">
          <h1 className="du-result__headline">{headline}</h1>
          <p className="du-result__detail">{detail}</p>
        </div>
        <div className="du-result__cards">
          {cards.map((card, i) => {
            const p = card.playerId ? roomState.players[card.playerId] : null;
            return (
              <div key={card.playerId ?? i} className={cx("du-card", `is-${card.outcome}`)} data-outcome={card.outcome}>
                <Chip kind={card.outcome === "win" ? "turn" : "info"} className="du-card__tag">
                  {t(`duel.outcome.${card.outcome}`)}
                </Chip>
                <Avatar avatarKey={p?.avatarKey} size="lg" empty={!p} />
                <span className="du-card__name">
                  {p && p.id === currentPlayerId ? <Chip kind="me">{t("seat.me")}</Chip> : null}
                  <span className="du-card__nick">{p?.nickname ?? "—"}</span>
                </span>
                <span className="du-card__token">{card.token}</span>
                <span className="du-card__side">{card.side}</span>
              </div>
            );
          })}
        </div>
        <Button kind="ghost" size="sm" className="du-result__board" onClick={onShowBoard}>
          {t("duel.showBoard")}
        </Button>
      </div>

      <footer className="du-result__dock">
        {isHost ? (
          <>
            <div className="du-result__row">
              <Button
                size="lg"
                className="du-result__next"
                onClick={() => {
                  setPickerRequested(true);
                  send({ type: "room:returnToLobby" });
                }}
              >
                {t("results.other")}
              </Button>
              <Button
                kind="primary"
                icon="replay"
                size="lg"
                className="du-result__replay"
                disabled={!canReplay}
                onClick={() => {
                  send({ type: "room:returnToLobby" });
                  send({ type: "room:startGame" });
                }}
              >
                {t("results.replay")}
              </Button>
            </div>
            <Button
              kind="ghost"
              size="sm"
              className="du-result__lobby"
              onClick={() => send({ type: "room:returnToLobby" })}
            >
              {t("results.toLobby")}
            </Button>
          </>
        ) : (
          <>
            <p className="du-result__note">
              <Icon name="flag" />
              <span>{t("results.hostPicking")}</span>
            </p>
            <Button kind="ghost" icon="leave" className="du-result__leave results-leave" onClick={() => setLeaveOpen(true)}>
              {t("frame.menu.leave")}
            </Button>
          </>
        )}
      </footer>
      <ConfirmDialog
        open={leaveOpen}
        onClose={() => setLeaveOpen(false)}
        onConfirm={leaveRoom}
        title={t("frame.leave.title")}
        body={leaveBodyFor(t, roomState, currentPlayerId)}
        confirmLabel={t("frame.leave.confirm")}
        cancelLabel={t("kick.cancel")}
      />
      <SettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </main>
  );
};

/* ---------- server time ----------
   Clocks and deadlines are server epoch ms. Every room broadcast carries
   `updatedAt` (server "now"), so the smallest (receive time − updatedAt) seen
   is this device's clock offset plus the fastest network trip. */
let skewMs: number | null = null;
export const useServerSkew = (updatedAt: number): number => {
  const observed = Date.now() - updatedAt;
  if (skewMs === null || observed < skewMs) skewMs = observed;
  return skewMs;
};

/** how many people are watching: room members who are not one of the two seats */
export const watcherCount = (roomState: PartyRoomState, seated: Array<string | null>): number => {
  const inGame = Object.keys(roomState.players).filter((id) => !seated.includes(id)).length;
  return inGame + Object.keys(roomState.spectators ?? {}).length;
};
