import { createContext, useContext, useEffect, useId, useState } from "react";
import type { ReactNode } from "react";
import type { GameId, PartyRoomState } from "@oneshot/shared";
import { useRoomStore } from "../../app/useRoomStore";
import { ADULT_GAMES } from "../../design/games";
import { fmt, gameRules, gameRulesLink, gameTitle, lookup, useLangStore, useT } from "../../i18n";
import { gameHowto } from "../../room/gameInfo";
import { isWatching, memberOf } from "../../room/members";
import { leaveBodyFor } from "../../room/RoomMenu";
import { useBackGuard } from "../../ui/useBackGuard";
import { Banner, Button, Chip, ExternalLink, Icon, IconButton, Sheet } from "../../ui/kit";
import type { IconName } from "../../ui/kit";
import { SettingsModal } from "../../ui/SettingsSheet";
import { useCountdown } from "../../ui/useCountdown";
import {
  isRailVariant,
  normalizeSeats,
  playerVariantFor,
  seatsFromRoom,
  useSizeBand,
} from "./layout";
import type { FrameSeat, PlayerVariant, SizeBand } from "./layout";
import { PlayerDisplay, Seat } from "./PlayerDisplay";
import type { SeatPress } from "./PlayerDisplay";

const cx = (...parts: Array<string | false | null | undefined>): string =>
  parts.filter(Boolean).join(" ");

/* =========================================================
   GameFrame — the one screen shell every game renders into.
   Slots, top to bottom: TopBar · PlayerDisplay · StatusLine ·
   Stage (children) · PrivateZone · ActionDock, plus the
   overlays every game shares. A game draws only its stage and
   private zone and describes the rest as data.
   See README.md in this folder.
   ========================================================= */

export type FrameRound = {
  current: number;
  /** omit for games that only count up ("턴 14") */
  total?: number | null;
  /** word in front of the number: R1/3 · 판 2/5 · 턴 14 */
  unit?: "round" | "game" | "turn";
};

export type FrameStatus = {
  /** first line: whose turn / what I must do. Always visible. A node lets a
      screen keep the fixed part whole and shorten only a long name. */
  title: ReactNode;
  /** second line: only a lock reason or how to fix it */
  detail?: string | null;
  /** deadline (epoch ms) shown as a timer chip at the end of the line */
  timerUntil?: number | null;
  /** "굴림 2/6"-style progress chip */
  progress?: string | null;
  /** anything else for the end of the line (e.g. a host "skip" chip) */
  end?: ReactNode;
};

export type FramePlayers = {
  /** "auto": the frame picks by size band and head count.
      "stage": the game draws the players inside its stage (grid, wheel, ring).
      "none": nobody is shown. A PlayerVariant forces that variant. */
  display?: "auto" | "stage" | "none" | PlayerVariant;
  /** defaults to seatsFromRoom(roomState, currentPlayerId) */
  seats?: FrameSeat[];
  /** a single-turn game: 13+ on a phone uses the turn window */
  turnBased?: boolean;
  /** turn order in play direction, for the turn window and the "+n" sheet */
  order?: string[];
  /** a game without turns (co-op): seats are not numbered "1번째 …" */
  unordered?: boolean;
  /** a step that takes a seat as input (exchange target …) */
  select?: {
    candidates: string[];
    onPick: (playerId: string) => void;
    reasonFor?: (seat: FrameSeat) => string | undefined;
  } | null;
};

export type FrameEndVote = {
  /** yes votes among CONNECTED seats */
  agree: number;
  /** connected seats — the denominator */
  connected: number;
  /** votes needed to pass */
  needed: number;
  /** this viewer already voted */
  voted: boolean;
  /** omit for viewers who may not vote (spectators) */
  onVote?: (agree: boolean) => void;
};

export type FrameMenuItem = {
  id: string;
  label: string;
  /** second line, e.g. why it is locked */
  sub?: string;
  icon?: IconName;
  disabled?: boolean;
  danger?: boolean;
  onSelect: () => void;
};

export type FrameRules = {
  title?: string;
  /** three short lines shown first (defaults to the game's how-to lines) */
  summary?: string[];
  /** the one counter-intuitive rule, shown as a warning chip */
  hint?: string | null;
  /** full rule text; a node renders as-is (e.g. example tiles) */
  paragraphs?: ReactNode[];
};

export type GameFrameProps = {
  gameId: GameId;
  roomState: PartyRoomState;
  currentPlayerId: string | null;
  /** extra root class, normally the game's `scr--<id>` scope */
  className?: string;
  /** appended to the game name in the top bar ("설정") */
  subtitle?: string;
  round?: FrameRound | null;
  status: FrameStatus;
  players?: FramePlayers;
  /** stage content — the game's own scene */
  children?: ReactNode;
  /** draw the stage without the framed panel (the game brings its own surface) */
  stageBare?: boolean;
  /** state has not arrived yet: the frame shows a placeholder stage */
  loading?: boolean;
  /** my secret / hand, between the stage and the dock */
  privateZone?: ReactNode;
  /** drawn over the private zone while the hand is covered (`useHandCover` +
      `HandCover`): for hands that must stay mounted (drag state, fit) */
  privateCover?: ReactNode;
  /** primary action(s). `null` folds the dock away — say why in `status`. */
  dock?: ReactNode;
  endVote?: FrameEndVote | null;
  /** game items for the ⋯ menu (e.g. "끝내기 투표") */
  menu?: FrameMenuItem[];
  rules?: FrameRules;
  /** overrides the 19+ chip (defaults to the game's catalog flag) */
  adult?: boolean;
  /** this viewer is watching, not seated */
  spectator?: boolean;
  /** host seat menu: "skip" for a seat the game is waiting on */
  onSkipSeat?: ((playerId: string) => void) | null;
  /** seats the host may skip right now */
  skippable?: string[];
  /** one line under the leave question when leaving loses something */
  leaveNote?: string;
  /** a pending offer between players (draw, takeback …): non-blocking chips
      in the band under the top bar, like the end vote */
  offer?: ReactNode;
  /** a secondary panel (move list, notes …): a column beside the stage on
      tablet / wide, a strip under the stage on phones */
  side?: ReactNode;
  /** false = the game brings its own "waiting on someone" host controls, so the
      frame does not add nudge / skip from the room's `turnWait` */
  hostWait?: boolean;
};

/* What the frame hands down to whatever is rendered inside it. */
export type FrameContextValue = {
  band: SizeBand;
  /** opens the frame's rules sheet (e.g. from a "룰 전체 보기" link) */
  openRules: () => void;
  /** opens the all-players sheet */
  openPlayers: () => void;
  /** the socket is down: the frame has locked the dock and private zone */
  locked: boolean;
  /** host only: opens the frame's seat menu (nudge · skip · kick) for a seat
      the game draws itself; `null` for everyone else */
  openSeatMenu: ((playerId: string) => void) | null;
};
const FrameContext = createContext<FrameContextValue>({
  band: "phone",
  openRules: () => undefined,
  openPlayers: () => undefined,
  locked: false,
  openSeatMenu: null,
});
export const useFrame = (): FrameContextValue => useContext(FrameContext);

/* ---------- small parts (exported for games that compose their own) ---------- */

const Timer = ({ until }: { until: number }) => {
  const seconds = useCountdown(until);
  const label = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  return (
    <Chip kind="timer" icon="clock" className={cx("gf-timer", seconds <= 10 && "is-urgent")}>
      {label}
    </Chip>
  );
};

const StatusLine = ({ status, inline = false }: { status: FrameStatus; inline?: boolean }) => (
  <div
    className={cx("gf-status", inline && "gf-status--inline", status.detail && "has-detail")}
    aria-live="polite"
  >
    <div className="gf-status__text">
      <p className="gf-status__title">{status.title}</p>
      {status.detail ? <p className="gf-status__detail">{status.detail}</p> : null}
    </div>
    {status.progress || status.timerUntil || status.end ? (
      <div className="gf-status__end">
        {status.end}
        {status.progress ? (
          <Chip kind="progress" icon="check" className="gf-progress">
            {status.progress}
          </Chip>
        ) : null}
        {status.timerUntil ? <Timer until={status.timerUntil} /> : null}
      </div>
    ) : null}
  </div>
);

/** A seat the game draws inside its stage (`players.display: "stage"`). Same
    as `Seat`, plus the host's seat menu when the game gives it no press of its
    own — so merging the players into the stage never loses nudge / skip / kick. */
export const StageSeat = (props: Parameters<typeof Seat>[0]) => {
  const { openSeatMenu } = useFrame();
  const { seat, onPress } = props;
  return (
    <Seat
      {...props}
      onPress={onPress ?? (openSeatMenu && !seat.me ? () => openSeatMenu(seat.id) : undefined)}
    />
  );
};

/** The dock: a fixed place for the primary action. Wrap buttons in it. */
export const ActionDock = ({ children }: { children: ReactNode }) => (
  <div className="gf-dock">{children}</div>
);

const VoteBand = ({ vote }: { vote: FrameEndVote }) => {
  const t = useT();
  return (
    <div className="gf-vote" role="group" aria-label={t("frame.menu.endVote")}>
      <span className="gf-vote__tally">
        {fmt(t("frame.vote.tally"), { n: vote.agree, N: vote.connected, m: vote.needed })}
      </span>
      {vote.onVote && !vote.voted ? (
        <>
          <Button
            kind="primary"
            size="sm"
            className="gf-vote__yes"
            onClick={() => vote.onVote?.(true)}
          >
            {t("frame.vote.agree")}
          </Button>
          <Button size="sm" className="gf-vote__no" onClick={() => vote.onVote?.(false)}>
            {t("frame.vote.reject")}
          </Button>
        </>
      ) : vote.voted ? (
        <Chip kind="vote" icon="check" className="gf-vote__voted">
          {t("frame.vote.voted")}
        </Chip>
      ) : null}
    </div>
  );
};

const RoundLabel = ({ round }: { round: FrameRound }) => {
  const t = useT();
  const head = fmt(t(`frame.round.${round.unit ?? "round"}`), { n: round.current });
  return <b className="gf-top__round">{round.total ? `${head}/${round.total}` : head}</b>;
};

/* ---------- rules sheet ---------- */
const RulesSheet = ({
  open,
  onClose,
  gameId,
  rules,
}: {
  open: boolean;
  onClose: () => void;
  gameId: GameId;
  rules?: FrameRules;
}) => {
  const t = useT();
  const lang = useLangStore((s) => s.lang);
  const summary = rules?.summary ?? gameHowto(lang, gameId).lines;
  const hint = rules?.hint === undefined ? lookup(lang, `gamehint.${gameId}`) : rules.hint;
  const paragraphs = rules?.paragraphs ?? gameRules(lang, gameId);
  const link = gameRulesLink(lang, gameId);
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={rules?.title ?? fmt(t("frame.rules.title"), { game: gameTitle(lang, gameId, gameId) })}
      className="gf-rules"
      foot={
        <Button kind="primary" size="lg" block onClick={onClose}>
          {t("action.close")}
        </Button>
      }
    >
      {summary.length > 0 ? (
        <ol className="gf-rules__summary">
          {summary.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ol>
      ) : null}
      {hint ? (
        <Chip kind="warning" icon="warning" className="gf-rules__hint">
          {hint}
        </Chip>
      ) : null}
      <div className="gf-rules__body">
        {paragraphs.map((p, i) =>
          typeof p === "string" ? <p key={i}>{p}</p> : <div key={i}>{p}</div>,
        )}
        {link ? <ExternalLink href={link.href}>{link.label}</ExternalLink> : null}
      </div>
    </Sheet>
  );
};

/** seconds since `since` (epoch ms), ticking; 0 when null */
const useElapsed = (since: number | null): number => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (since == null) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [since]);
  return since == null ? 0 : Math.max(0, Math.floor((now - since) / 1000));
};

const clock = (seconds: number): string =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

const dockLock = (locked: boolean) => (locked ? { inert: true, "aria-disabled": true } : {});

/* =========================================================
   GameFrame
   ========================================================= */
export const GameFrame = ({
  gameId,
  roomState,
  currentPlayerId,
  className,
  subtitle,
  round,
  status,
  players,
  children,
  stageBare = false,
  loading = false,
  privateZone,
  privateCover,
  dock,
  endVote,
  menu,
  rules,
  adult,
  spectator = false,
  onSkipSeat,
  skippable,
  leaveNote,
  offer,
  side,
  hostWait = true,
}: GameFrameProps) => {
  const t = useT();
  const lang = useLangStore((s) => s.lang);
  const send = useRoomStore((s) => s.send);
  const leave = useRoomStore((s) => s.leave);
  const leaveRoom = useRoomStore((s) => s.leaveRoom);
  const linkLost = useRoomStore((s) => s.linkLost);
  const band: SizeBand = useSizeBand();
  const menuId = useId();

  const [rulesOpen, setRulesOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  // in the store: a question opened in the lobby / on the results is still
  // there when the game starts under it (and the other way round)
  const leaveOpen = useRoomStore((s) => s.leaveAsk);
  const setLeaveOpen = useRoomStore((s) => s.setLeaveAsk);
  const [allOpen, setAllOpen] = useState(false);
  const [seatMenuId, setSeatMenuId] = useState<string | null>(null);

  useBackGuard(() => setLeaveOpen(true));

  // seated or watching — a watching host still runs the room
  const me = memberOf(roomState, currentPlayerId);
  const isHost = me?.isHost ?? false;
  // late joiners and members sitting out watch: public state only, no hand, no dock
  const roomWatching = isWatching(roomState, currentPlayerId);
  // `spectator` (prop) only adds the chip: that game still decides its own dock
  const watching = spectator || roomWatching;
  // a watcher is dealt in from the next game — unless they sit out of a game
  // that cannot seat everyone (then somebody keeps watching)
  const joinsNext = !me?.sittingOut;
  const inSetup =
    (roomState.activeGame?.publicState as { phase?: unknown } | undefined)?.phase === "setup";

  /* who the game is waiting on, and what the host may do about it */
  const wait = hostWait ? (roomState.turnWait ?? null) : null;
  const waitFor = wait && isHost && !wait.timed && wait.actorId !== currentPlayerId ? wait : null;
  const skipIn = useCountdown(waitFor?.skipAllowedAt ?? null);
  const nudgeIn = useCountdown(waitFor?.nudgeAllowedAt ?? null);
  const goneFor = useElapsed(waitFor?.disconnectedSince ?? null);
  const canSkipNow = !!waitFor && waitFor.skipAllowedAt != null && skipIn <= 0;
  const canNudgeNow = !!waitFor && waitFor.nudgeAllowedAt != null && nudgeIn <= 0;
  const waitName = waitFor ? (roomState.players[waitFor.actorId]?.nickname ?? "") : "";
  const skipActor = () => {
    if (!waitFor) return;
    if (onSkipSeat && skippable?.includes(waitFor.actorId)) onSkipSeat(waitFor.actorId);
    else send({ type: "room:skipTurn" });
  };
  const seats = normalizeSeats(players?.seats ?? seatsFromRoom(roomState, currentPlayerId));
  const display = players?.display ?? "auto";
  const variant: PlayerVariant =
    display === "stage" || display === "none"
      ? "none"
      : display === "auto"
        ? playerVariantFor(band, seats.length, players?.turnBased ?? false)
        : display;
  const select = players?.select ?? null;
  const rail = isRailVariant(variant);

  /* a step that picks a seat: big displays pick in place, crowded ones
     (7+ on a phone, any landscape phone) pick from the 44px grid sheet */
  const selectInSheet =
    !!select && (band === "landscape" || (band === "phone" && seats.length >= 7));
  const selectKey = select ? select.candidates.join(",") : "";
  // (changes only together with selectKey, so it adds no extra runs)
  const singleCandidate = select?.candidates.length === 1;
  useEffect(() => {
    if (!selectKey) return;
    if (singleCandidate && selectInSheet) return;
    if (selectInSheet) setAllOpen(true);
  }, [selectKey, selectInSheet, singleCandidate]);

  const press: SeatPress | undefined = select
    ? {
        onPress: (seat) => select.onPick(seat.id),
        candidates: select.candidates,
        reasonFor: select.reasonFor,
        picking: true,
      }
    : isHost
      ? {
          onPress: (seat) => setSeatMenuId(seat.id),
          candidates: seats.filter((s) => !s.me).map((s) => s.id),
        }
      : undefined;

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [menuOpen]);

  const successorNote = isHost ? leaveBodyFor(t, roomState, currentPlayerId) : null;
  const goHome = () => {
    window.history.replaceState(null, "", "/");
    void leave();
  };

  const title = gameTitle(lang, gameId, gameId);
  const isAdult = adult ?? ADULT_GAMES.has(gameId);
  /* Host, waiting on someone with no turn timer: the status line says who is
     gone / idle and carries the one thing the host can do right now —
     a countdown, then nudge, then skip. */
  const nudgeButton = canNudgeNow ? (
    <Button size="sm" className="gf-nudge hk-nudge" onClick={() => send({ type: "room:nudge" })}>
      {t("hand.wait.nudge")}
    </Button>
  ) : null;
  const waitEnd = !waitFor ? null : canSkipNow ? (
    <>
      {nudgeButton}
      <Button size="sm" className="gf-skip hk-skip" onClick={skipActor}>
        {t("frame.seatMenu.skip")}
      </Button>
    </>
  ) : waitFor.disconnectedSince != null ? (
    <Chip kind="skip" icon="offline" className="gf-wait">
      {fmt(t("frame.wait.off"), { time: clock(goneFor) })}
    </Chip>
  ) : (
    nudgeButton
  );
  const waitStatus: FrameStatus = !waitFor
    ? status
    : {
        ...status,
        title:
          waitFor.disconnectedSince != null
            ? fmt(t("hand.wait.off"), { name: waitName })
            : canSkipNow
              ? fmt(t("hand.wait.idle"), { name: waitName })
              : status.title,
        end: waitEnd ? (
          <>
            {waitEnd}
            {status.end}
          </>
        ) : (
          status.end
        ),
      };
  const shownStatus: FrameStatus = linkLost
    ? { title: t("frame.reconnect.title"), detail: t("frame.reconnect.detail") }
    : loading
      ? { title: t("frame.loading") }
      : waitStatus;
  const statusInBar = band === "landscape";
  const voteInBar = band === "wide";
  const voteBand = endVote ? <VoteBand vote={endVote} /> : null;
  // wide screens and landscape phones carry the spectating chip in the top bar
  // (on a landscape phone a floating band would cover the board's top row)
  const chipInBar = band === "wide" || band === "landscape";
  const spectatorChip = watching ? (
    <Chip icon="eye" className="gf-spectating">
      {t("frame.spectating")}
      {roomWatching && joinsNext ? ` · ${t("frame.spectating.next")}` : null}
    </Chip>
  ) : null;

  const menuItems: FrameMenuItem[] = [
    { id: "rules", label: t("frame.rules.open"), icon: "help", onSelect: () => setRulesOpen(true) },
    {
      id: "settings",
      label: t("settings.title"),
      icon: "gear",
      onSelect: () => setSettingsOpen(true),
    },
    ...(menu ?? []),
    // setup step, nothing dealt yet: the host may still pick another game
    ...(isHost && inSetup
      ? [
          {
            id: "otherGame",
            label: t("frame.menu.otherGame"),
            icon: "cards" as const,
            onSelect: () => {
              useRoomStore.getState().setPickerRequested(true);
              send({ type: "room:returnToLobby" });
            },
          },
        ]
      : []),
    {
      id: "leave",
      label: t("frame.menu.leave"),
      icon: "leave",
      onSelect: () => setLeaveOpen(true),
    },
  ];

  const duo = variant === "duo";
  const meSeat = seats.find((s) => s.me) ?? null;
  const topSeats = duo && meSeat ? seats.filter((s) => !s.me) : seats;
  const display$ = (list: FrameSeat[], v: PlayerVariant) => (
    <PlayerDisplay
      seats={list}
      variant={v}
      band={band}
      order={players?.order}
      unordered={players?.unordered}
      press={press}
      onMore={() => setAllOpen(true)}
    />
  );

  const seatMenuSeat = seatMenuId ? (seats.find((s) => s.id === seatMenuId) ?? null) : null;
  const orderIds =
    players?.order && players.order.length > 0 ? players.order : seats.map((s) => s.id);
  const sheetSeats = orderIds
    .map((id) => seats.find((s) => s.id === id))
    .filter((s): s is FrameSeat => !!s)
    .concat(seats.filter((s) => !orderIds.includes(s.id)));
  const turnIndex = sheetSeats.findIndex((s) => s.state === "turn");

  // a watcher has no hand and nothing to press; a watching host keeps the dock
  // (setup, next round) because the room still runs through them
  const shownDock = roomWatching && !isHost ? null : dock;
  const shownPrivate = roomWatching ? null : privateZone;
  const dockNode = shownDock ? (
    <div className={cx("gf-dockwrap", linkLost && "is-locked")} {...dockLock(linkLost)}>
      {shownDock}
    </div>
  ) : null;

  const context: FrameContextValue = {
    band,
    openRules: () => setRulesOpen(true),
    openPlayers: () => setAllOpen(true),
    locked: linkLost,
    openSeatMenu: isHost ? (playerId) => setSeatMenuId(playerId) : null,
  };

  return (
    <FrameContext.Provider value={context}>
      <main
        className={cx("scr gf", className)}
        data-band={band}
        data-players={variant}
        data-count={seats.length}
        data-game={gameId}
        data-watching={watching ? "1" : undefined}
      >
        {linkLost ? (
          <div className="gf-reconnect">
            <Banner
              icon="replay"
              action={
                <Button size="sm" onClick={goHome}>
                  {t("frame.reconnect.home")}
                </Button>
              }
            >
              {t("frame.reconnect.title")}
            </Banner>
          </div>
        ) : (
          <header className="ui-topbar gf-top">
            <div className="ui-topbar__text gf-top__text">
              <span className="ui-topbar__title gf-top__title">
                {subtitle ? `${title} · ${subtitle}` : title}
              </span>
              <span className="ui-topbar__sub gf-top__sub">
                {round ? <RoundLabel round={round} /> : null}
                <span className="gf-top__code">#{roomState.roomCode}</span>
                {isAdult ? <Chip kind="adult">19+</Chip> : null}
              </span>
            </div>
            {statusInBar || (voteInBar && voteBand) || (chipInBar && spectatorChip) ? (
              <div className="gf-top__mid">
                {statusInBar ? <StatusLine status={shownStatus} inline /> : null}
                {voteInBar ? voteBand : null}
                {chipInBar ? spectatorChip : null}
              </div>
            ) : null}
            <div className="ui-topbar__actions">
              <IconButton icon="help" label={t("rules.help")} onClick={() => setRulesOpen(true)} />
              <IconButton
                icon="gear"
                label={t("settings.title")}
                onClick={() => setSettingsOpen(true)}
              />
              <IconButton
                icon="dots"
                label={t("frame.menu")}
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                aria-controls={menuOpen ? menuId : undefined}
                onClick={() => setMenuOpen((open) => !open)}
              />
            </div>
          </header>
        )}

        {menuOpen ? (
          <>
            <div className="gf-menu__scrim" onMouseDown={() => setMenuOpen(false)} />
            <div className="gf-menu" id={menuId} role="menu" aria-label={t("frame.menu")}>
              {menuItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="menuitem"
                  className={cx("gf-menu__item", item.danger && "is-danger")}
                  data-item={item.id}
                  disabled={item.disabled}
                  onClick={() => {
                    setMenuOpen(false);
                    item.onSelect();
                  }}
                >
                  {item.icon ? <Icon name={item.icon} /> : <span className="gf-menu__noicon" />}
                  <span className="gf-menu__text">
                    <span className="gf-menu__label">{item.label}</span>
                    {item.sub ? <span className="gf-menu__sub">{item.sub}</span> : null}
                  </span>
                </button>
              ))}
            </div>
          </>
        ) : null}

        <div className="gf-body">
          {rail ? <aside className="gf-rail">{display$(seats, variant)}</aside> : null}
          <div className="gf-main">
            {!voteInBar && voteBand ? <div className="gf-band">{voteBand}</div> : null}
            {!chipInBar && spectatorChip ? (
              <div className="gf-band">{spectatorChip}</div>
            ) : null}
            {offer ? <div className="gf-band gf-offer">{offer}</div> : null}
            {!rail && variant !== "none" ? display$(topSeats, duo ? "strip" : variant) : null}
            {statusInBar ? null : <StatusLine status={shownStatus} />}
            <section className={cx("gf-stage", stageBare && "gf-stage--bare")}>
              {loading ? (
                <div className="gf-skeleton" aria-hidden="true">
                  <span />
                  <span />
                  <span />
                </div>
              ) : (
                children
              )}
            </section>
            {duo && meSeat ? display$([meSeat], "strip") : null}
            {side && band !== "tablet" && band !== "wide" ? (
              <div className="gf-sidepanel gf-sidepanel--strip">{side}</div>
            ) : null}
            {shownPrivate || (dockNode && band !== "landscape") ? (
              <div className="gf-bottom">
                {shownPrivate ? (
                  <div
                    className={cx("gf-private", linkLost && "is-locked")}
                    {...dockLock(linkLost)}
                  >
                    {shownPrivate}
                    {privateCover ? <div className="gf-private__cover">{privateCover}</div> : null}
                  </div>
                ) : null}
                {band !== "landscape" ? dockNode : null}
              </div>
            ) : null}
          </div>
          {side && (band === "tablet" || band === "wide") ? (
            <aside className="gf-sidepanel">{side}</aside>
          ) : null}
          {band === "landscape" && dockNode ? <aside className="gf-side">{dockNode}</aside> : null}
        </div>

        <RulesSheet
          open={rulesOpen}
          onClose={() => setRulesOpen(false)}
          gameId={gameId}
          rules={rules}
        />
        <SettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} />

        {/* "+n": everyone, in turn order. In a seat-picking step it is the 44px pick grid. */}
        <Sheet
          open={allOpen}
          onClose={() => setAllOpen(false)}
          title={fmt(t("frame.players.all"), { n: seats.length })}
          className="gf-all"
          foot={
            <Button kind="primary" size="lg" block onClick={() => setAllOpen(false)}>
              {t("action.close")}
            </Button>
          }
        >
          <div className="gf-all__grid">
            {sheetSeats.map((seat, i) => {
              const pickable = select ? select.candidates.includes(seat.id) : false;
              const nextUp =
                turnIndex >= 0 &&
                i === (turnIndex + 1) % sheetSeats.length &&
                sheetSeats.length > 1;
              const sub = [
                players?.unordered ? null : fmt(t("frame.seat.nth"), { n: i + 1 }),
                seat.state === "turn" ? t("frame.seat.turn") : nextUp ? t("frame.seat.next") : null,
                seat.host ? t("role.host") : seat.tempHost ? t("role.temp") : null,
              ]
                .filter(Boolean)
                .join(" · ");
              return (
                <Seat
                  key={seat.id}
                  seat={seat}
                  shape="row"
                  size="sm"
                  sub={sub}
                  onPress={
                    select
                      ? () => {
                          setAllOpen(false);
                          select.onPick(seat.id);
                        }
                      : isHost && !seat.me
                        ? () => {
                            setAllOpen(false);
                            setSeatMenuId(seat.id);
                          }
                        : undefined
                  }
                  disabled={select ? !pickable : false}
                  disabledReason={select && !pickable ? select.reasonFor?.(seat) : undefined}
                />
              );
            })}
          </div>
        </Sheet>

        {/* host seat menu */}
        <Sheet
          open={!!seatMenuSeat}
          onClose={() => setSeatMenuId(null)}
          title={
            seatMenuSeat
              ? seatMenuSeat.offline
                ? waitFor &&
                  waitFor.actorId === seatMenuSeat.id &&
                  waitFor.disconnectedSince != null
                  ? `${seatMenuSeat.nickname} · ${fmt(t("frame.wait.off"), { time: clock(goneFor) })}`
                  : `${seatMenuSeat.nickname} · ${t("frame.seat.offline")}`
                : seatMenuSeat.nickname
              : ""
          }
          className="gf-seatmenu"
          foot={
            <Button size="lg" block onClick={() => setSeatMenuId(null)}>
              {t("action.close")}
            </Button>
          }
        >
          {/* the seat the game is waiting on (no turn timer): nudge, then skip —
            each shows its countdown until the server will accept it */}
          {seatMenuSeat && waitFor && waitFor.actorId === seatMenuSeat.id ? (
            <>
              {waitFor.nudgeAllowedAt != null ? (
                <Button
                  size="lg"
                  block
                  className="gf-seatmenu__nudge"
                  disabled={!canNudgeNow}
                  onClick={() => {
                    send({ type: "room:nudge" });
                    setSeatMenuId(null);
                  }}
                >
                  {canNudgeNow
                    ? t("hand.wait.nudge")
                    : `${t("hand.wait.nudge")} · ${clock(nudgeIn)}`}
                </Button>
              ) : null}
              {waitFor.skipAllowedAt != null ? (
                <Button
                  size="lg"
                  block
                  className="gf-seatmenu__skip"
                  disabled={!canSkipNow}
                  onClick={() => {
                    skipActor();
                    setSeatMenuId(null);
                  }}
                >
                  {canSkipNow
                    ? t("frame.seatMenu.skip")
                    : `${t("frame.seatMenu.skip")} · ${clock(skipIn)}`}
                </Button>
              ) : null}
            </>
          ) : seatMenuSeat && onSkipSeat && skippable?.includes(seatMenuSeat.id) ? (
            <Button
              size="lg"
              block
              className="gf-seatmenu__skip"
              onClick={() => {
                onSkipSeat(seatMenuSeat.id);
                setSeatMenuId(null);
              }}
            >
              {t("frame.seatMenu.skip")}
            </Button>
          ) : null}
          <Button
            kind="danger"
            size="lg"
            block
            icon="leave"
            className="gf-seatmenu__kick"
            onClick={() => {
              if (seatMenuSeat) send({ type: "room:kickPlayer", playerId: seatMenuSeat.id });
              setSeatMenuId(null);
            }}
          >
            {t("kick.confirm")}
          </Button>
        </Sheet>

        {/* leave confirm (⋯ menu and the browser back button) */}
        <Sheet
          open={leaveOpen}
          onClose={() => setLeaveOpen(false)}
          title={t("frame.leave.title")}
          variant="dialog"
          className="gf-leave"
          foot={
            <div className="ui-confirm__actions">
              <Button
                kind="danger-outline"
                className="gf-leave__go"
                onClick={() => {
                  setLeaveOpen(false);
                  leaveRoom();
                }}
              >
                {t("frame.leave.confirm")}
              </Button>
              <Button kind="primary" className="gf-leave__stay" onClick={() => setLeaveOpen(false)}>
                {t("frame.leave.cancel")}
              </Button>
            </div>
          }
        >
          <p className="ui-text">{leaveNote ?? t("frame.leave.body")}</p>
          {isHost && successorNote ? (
            <p className="ui-text gf-leave__host">{successorNote}</p>
          ) : null}
        </Sheet>
      </main>
    </FrameContext.Provider>
  );
};
