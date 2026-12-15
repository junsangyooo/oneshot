import { useCallback, useEffect, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import type { GameId, PartyRoomState, PublicPlayerState } from "@oneshot/shared";
import { useRoomStore } from "../../app/useRoomStore";
import { fmt, gameTitle, useLangStore, useT } from "../../i18n";
import { Avatar, Button, Chip, Icon, IconButton, Sheet, TopBar } from "../../ui/kit";
import { SettingsModal } from "../../ui/SettingsSheet";
import { LinkLostBar } from "../../room/LinkLostBar";
import { RoomMenu } from "../../room/RoomMenu";
import { useFrame, useSendGameAction } from "../frame";
import type { FrameMenuItem } from "../frame";
import { useCountdown } from "../../ui/useCountdown";

/* =========================================================
   Two-seat board games (chess, gomoku): the parts both share.
   Two people play, everyone else in the room watches.
   ========================================================= */

const cx = (...parts: Array<string | false | null | undefined>): string => parts.filter(Boolean).join(" ");

/** Every duel action is turn / state gated (a move, an offer, an answer):
    it carries basedOnSeq, so one that crossed the opponent's move on the wire
    and fails comes back STALE_ACTION (silent). Returns the clientActionId. */
export const useGameAction = () => {
  const send = useSendGameAction();
  return useCallback((type: string, payload?: unknown) => send(type, payload, { gated: true }), [send]);
};

/** Calls `fire` once the wall clock reaches `at` (epoch ms, this device's clock),
    then again every `retryMs` while `at` stays the same — without re-rendering
    anything. `null` = nothing to wait for. (A clock I can see has run out: the
    server checks its own clock and ignores a report that changes nothing.) */
export const useOnDeadline = (at: number | null, fire: () => void, retryMs = 1500): void => {
  const fireRef = useRef(fire);
  fireRef.current = fire;
  useEffect(() => {
    if (at === null) return;
    let timer = 0;
    const run = () => {
      fireRef.current();
      timer = window.setTimeout(run, retryMs);
    };
    timer = window.setTimeout(run, Math.max(0, at - Date.now()));
    return () => window.clearTimeout(timer);
  }, [at, retryMs]);
};

export const formatClock = (ms: number): string => {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
};

/* A status line with a nickname in it ("{name} 승 · 기권"): a long name is the
   part that gets shortened, never the reason or "차례". `template` holds {name}. */
export const NameTitle = ({ template, name, rest = "" }: { template: string; name: string; rest?: string }) => {
  const [before = "", after = ""] = template.split("{name}");
  return (
    <span className="du-title">
      {before ? <span className="du-title__fix">{before}</span> : null}
      <span className="du-title__name">{name}</span>
      <span className="du-title__fix">{`${after}${rest}`}</span>
    </span>
  );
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
  // whole seconds, re-rendering on each boundary (only this chip)
  const left = useCountdown(since + afterMs) * 1000;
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

/* My own request vanished without me cancelling it and without being
   granted: the opponent said no, or simply played on. Say so — otherwise the
   chip just disappears. `plies` is the move count (a granted takeback lowers
   it, a move played raises it). */
export const useOfferAnswers = ({
  takebackMine,
  drawMine,
  plies,
  ended,
}: {
  takebackMine: boolean;
  drawMine: boolean;
  plies: number;
  ended: boolean;
}): ((kind: "takeback" | "draw") => void) => {
  const t = useT();
  const prev = useRef({ takebackMine, drawMine, plies });
  const withdrawn = useRef<{ takeback: boolean; draw: boolean }>({ takeback: false, draw: false });
  useEffect(() => {
    const before = prev.current;
    prev.current = { takebackMine, drawMine, plies };
    for (const kind of ["takeback", "draw"] as const) {
      const was = kind === "takeback" ? before.takebackMine : before.drawMine;
      const is = kind === "takeback" ? takebackMine : drawMine;
      if (!was || is) continue;
      const mine = withdrawn.current[kind];
      withdrawn.current[kind] = false;
      if (mine || ended || plies < before.plies) continue;
      useRoomStore.setState({
        toast: `${t(`duel.answer.${kind}`)} · ${t(plies > before.plies ? "duel.answer.moved" : "duel.answer.declined")}`,
      });
    }
  }, [takebackMine, drawMine, plies, ended, t]);
  return useCallback((kind) => {
    withdrawn.current[kind] = true;
  }, []);
};

/* Wide screens: the game's actions as a column of buttons beside the board
   (narrower screens keep them in the ⋯ menu), then 기권 — the frame's own
   forfeit confirm (room:forfeit), so there is one way to resign. */
export const DuelActions = ({ items }: { items: FrameMenuItem[] }) => {
  const t = useT();
  const { locked, openForfeit } = useFrame();
  if (items.length === 0 && !openForfeit) return null;
  return (
    <div className="du-actions">
      {items.map((item) => (
        <Button
          key={item.id}
          className="du-actions__btn"
          data-item={item.id}
          disabled={item.disabled || locked}
          title={typeof item.sub === "string" ? item.sub : undefined}
          onClick={item.onSelect}
        >
          {item.label}
          {item.sub ? <small className="du-actions__why">{item.sub}</small> : null}
        </Button>
      ))}
      {openForfeit ? (
        <Button className="du-actions__btn" data-item="forfeit" onClick={openForfeit}>
          {t("duel.resign")}
        </Button>
      ) : null}
    </div>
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

/** Who would play if the game started now. The server says so in
 * `roomState.tableIds` (its own rule: a rematch keeps the last two, then the
 * host, then seat order); an older server without it falls back to that rule
 * without the rematch memory. */
export const useSeated = (): { members: PublicPlayerState[]; seated: PublicPlayerState[] } => {
  const roomPlayers = useRoomStore((s) => s.roomState?.players);
  const tableIds = useRoomStore((s) => s.roomState?.tableIds);
  const members = Object.values(roomPlayers ?? {}).sort((a, b) => a.seatIndex - b.seatIndex);
  if (Array.isArray(tableIds)) {
    return { members, seated: members.filter((p) => tableIds.includes(p.id)) };
  }
  const willing = members.filter((p) => !p.sittingOut);
  if (willing.length <= 2) return { members, seated: willing };
  const chosen = [...willing].sort((a, b) => Number(b.isHost) - Number(a.isHost)).slice(0, 2);
  return { members, seated: willing.filter((p) => chosen.includes(p)) };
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

/** Props of a lobby setup card (GAME_LOBBY_SETUP). */
export type LobbySetupProps = {
  /** a guest's card: the host's choices, nothing to press */
  readOnly?: boolean;
  /** the host just picked this game on a narrow screen: open the options sheet now */
  autoOpen?: boolean;
  /** told once the sheet was opened for that pick (so it opens once per pick) */
  onAutoOpened?: () => void;
};

/** Open the card's options sheet once when the lobby asks for it: on a phone
 * the card sits below the fold and a host who just picked the game pressed
 * start without seeing it. One open per pick — the lobby clears the request. */
export const useAutoOpen = (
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
export const useLobbySync = (gameId: GameId, options: object, readOnly: boolean): void => {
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

export const LobbySetupCard = ({
  gameId,
  options,
  chips,
  sheetTitle,
  readOnly = false,
  autoOpen,
  onAutoOpened,
  children,
}: LobbySetupProps & {
  gameId: GameId;
  /** what the server should hold; sent whenever the room has something else */
  options: Record<string, unknown>;
  chips: ReactNode;
  sheetTitle: string;
  children: ReactNode;
}) => {
  const t = useT();
  const send = useRoomStore((s) => s.send);
  const { members, seated } = useSeated();
  const [open, setOpen] = useState(false);
  useLobbySync(gameId, options, readOnly);
  useAutoOpen({ autoOpen, readOnly, onAutoOpened }, () => setOpen(true));

  // two play, the rest watch: with more than two in the room the host may say who plays
  const choosePlayers = members.length > 2 || seated.length !== members.length;
  const playing = new Set(seated.map((p) => p.id));
  /* Make exactly `ids` the table: everyone else sits out, so nobody slides
     into a seat the host just emptied. */
  const setTable = (ids: string[]) => {
    for (const p of members) {
      const sitOut = !ids.includes(p.id);
      if (!!p.sittingOut !== sitOut) send({ type: "room:sitOut", playerId: p.id, sitOut });
    }
  };
  const toggle = (p: PublicPlayerState) => {
    const table = seated.map((x) => x.id);
    if (playing.has(p.id)) setTable(table.filter((id) => id !== p.id));
    else if (table.length < 2) setTable([...table, p.id]);
    // both seats taken: the newcomer takes the second one
    else setTable([table[0]!, p.id]);
  };
  return (
    <section className="du-lobby" data-game={gameId} data-readonly={readOnly ? "1" : undefined}>
      <div className="du-lobby__head">
        <h2 className="du-lobby__title">
          <Icon name="gear" />
          <span>{t("frame.setup.title")}</span>
        </h2>
        {readOnly ? null : (
          <Button size="sm" className="du-lobby__edit" onClick={() => setOpen(true)}>
            {t("duel.setup.edit")}
          </Button>
        )}
      </div>
      <div className="du-lobby__chips">{chips}</div>
      {choosePlayers ? (
        <div className="du-lobby__who" role="group" aria-label={t("duel.setup.who")}>
          <p className={cx("du-lobby__seats", seated.length !== 2 && "is-bad")}>
            <Icon name="eye" />
            <span>
              {seated.length === 2
                ? fmt(t("duel.setup.watchN"), { n: members.length - 2 })
                : fmt(t("duel.setup.pick2"), { n: seated.length })}
            </span>
          </p>
          <div className="du-lobby__members">
            {members.map((p) => {
              const on = playing.has(p.id);
              const body = (
                <>
                  <Avatar avatarKey={p.avatarKey} size="sm" />
                  <span className="du-member__name">{p.nickname}</span>
                  <span className="du-member__role">{on ? t("duel.setup.playing") : t("duel.setup.watching")}</span>
                </>
              );
              return readOnly ? (
                <div key={p.id} className={cx("du-member is-static", on && "is-on")} data-member={p.nickname}>
                  {body}
                </div>
              ) : (
                <button
                  key={p.id}
                  type="button"
                  className={cx("du-member", on && "is-on")}
                  data-member={p.nickname}
                  aria-pressed={on}
                  onClick={() => toggle(p)}
                >
                  {body}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
      {readOnly ? null : (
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
      )}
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
  rematchOptions = null,
  onShowBoard,
}: {
  /** "한 판 더" with these options instead of the same ones (picked sides swap) */
  rematchOptions?: Record<string, unknown> | null;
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
  const [menuOpen, setMenuOpen] = useState(false);
  // one leave question for the whole screen: RoomMenu's (in the store, like ResultsScreen)
  const setLeaveOpen = useRoomStore((s) => s.setLeaveAsk);
  // the socket is being recovered: nothing can be sent, the top bar says so
  const linkLost = useRoomStore((s) => s.linkLost);
  // the host may be one of the watchers
  const me = currentPlayerId ? (roomState.players[currentPlayerId] ?? roomState.spectators?.[currentPlayerId]) : null;
  const isHost = me?.isHost ?? false;
  const canReplay = roomState.startBlock == null;

  return (
    <main className={cx("scr du-result", `scr--${gameId}-result`)}>
      {linkLost ? (
        <LinkLostBar />
      ) : (
        <TopBar
          title={`${gameTitle(lang, gameId, gameId)} · ${t("duel.result")}`}
          sub={`#${roomState.roomCode}`}
          actions={
            <>
              <IconButton icon="gear" label={t("settings.title")} onClick={() => setSettingsOpen(true)} />
              <IconButton icon="dots" label={t("results.menu")} onClick={() => setMenuOpen(true)} />
            </>
          }
        />
      )}
      <div className="du-result__body">
        <div className="du-result__lead">
          <h1 className="du-result__headline">{headline}</h1>
          <p className="du-result__detail">{detail}</p>
        </div>
        <div className="du-result__cards">
          {cards.map((card, i) => {
            // a player who left after the game keeps a name and face (departed)
            const p = card.playerId
              ? (roomState.players[card.playerId] ??
                roomState.spectators?.[card.playerId] ??
                (roomState.activeGame?.departed?.[card.playerId]
                  ? { id: card.playerId, ...roomState.activeGame.departed[card.playerId]! }
                  : null))
              : null;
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
                disabled={linkLost}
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
                disabled={!canReplay || linkLost}
                onClick={() => {
                  send({ type: "room:returnToLobby" });
                  if (rematchOptions) send({ type: "room:selectGame", gameId, options: rematchOptions });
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
              disabled={linkLost}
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
      <RoomMenu
        roomState={roomState}
        currentPlayerId={currentPlayerId}
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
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
