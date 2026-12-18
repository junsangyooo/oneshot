import { createContext, memo, useCallback, useContext, useEffect, useId, useState } from "react";
import type { ReactNode } from "react";
import type { GameId, PartyRoomState, TurnWait } from "@oneshot/shared";
import { gameCatalog } from "@oneshot/shared";
import { useRoomStore } from "../../app/useRoomStore";
import { ADULT_GAMES } from "../../design/games";
import { fmt, gameRules, gameRulesLink, gameTitle, lookup, useLangStore, useT } from "../../i18n";
import { gameHowto } from "../../room/gameInfo";
import { manifestOf } from "../manifests";
import { isWatching, memberOf } from "../../room/members";
import { leaveBodyFor } from "../../room/RoomMenu";
import { useBackGuard } from "../../ui/useBackGuard";
import { useLatest } from "../../ui/useLatest";
import { Banner, Button, Chip, ConfirmDialog, ExternalLink, Icon, IconButton, Sheet } from "../../ui/kit";
import type { IconName } from "../../ui/kit";
import { SettingsModal } from "../../ui/SettingsSheet";
import { useCountdown, useElapsedSeconds, useReached } from "../../ui/useCountdown";
import {
  isRailVariant,
  normalizeSeats,
  playerVariantFor,
  seatsFromRoom,
  useSizeBand,
} from "./layout";
import type { FrameSeat, PlayerDensity, PlayerVariant, SizeBand } from "./layout";
import { useServerSkew } from "./useServerSkew";
import { PlayerChip, PlayerDisplay, Seat } from "./PlayerDisplay";
import type { SeatPress, SeatProps } from "./PlayerDisplay";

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
  /** the stage already says it (whose turn is a lit seat, what can go down is
      raised): the line is read to screen readers only and takes no room. It
      shows again when the frame has something to add (a host's wait, a lost link). */
  quiet?: boolean;
};

export type FramePlayers = {
  /** "auto": the frame picks by size band and head count.
      "stage": the game draws the players inside its stage (grid, wheel, ring).
      "none": nobody is shown. A PlayerVariant forces that variant. */
  display?: "auto" | "stage" | "none" | PlayerVariant;
  /** overrides what the game's focus (manifest `layout.focus`) picks under
      "auto": "chip" / "line" on phones, or "full" = the count-driven display */
  density?: PlayerDensity;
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
  /** no votes among connected seats */
  reject: number;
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
  /** second line, e.g. why it is locked (a node may tick, e.g. a cooldown) */
  sub?: ReactNode;
  icon?: IconName;
  disabled?: boolean;
  danger?: boolean;
  onSelect: () => void;
};

/** 기권 (room:forfeit). Every game whose catalog `forfeit` is not "none" gets
    a ⋯ item and a confirm from the frame while this viewer holds a seat past
    the setup step; the game only says when it does not apply right now and,
    if it likes, its own words for it (sudoku "포기", chess "기권"). */
export type FrameForfeit = {
  /** false = not now (already finished, out of the round, game over) */
  available?: boolean;
  /** false = no ⋯ item: the game shows its own button and calls
      `useFrame().openForfeit` (chess on wide screens) */
  inMenu?: boolean;
  label?: string;
  title?: string;
  body?: string;
  confirmLabel?: string;
  cancelLabel?: string;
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
  /** 기권: when it applies and in which words (see FrameForfeit) */
  forfeit?: FrameForfeit;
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
  /** opens the 기권 confirm; `null` when this viewer cannot forfeit now */
  openForfeit: (() => void) | null;
  /** WatchView says it is on screen: its standings list everyone, so the
      frame's own player display steps aside (WatchView calls this itself) */
  setWatchView: (shown: boolean) => void;
};
const FrameContext = createContext<FrameContextValue>({
  band: "phone",
  openRules: () => undefined,
  openPlayers: () => undefined,
  locked: false,
  openSeatMenu: null,
  openForfeit: null,
  setWatchView: () => undefined,
});
export const useFrame = (): FrameContextValue => useContext(FrameContext);

/* ---------- small parts (exported for games that compose their own) ---------- */

/** the room's wait with its server times moved onto this device's clock (skew: useServerSkew) */
const toLocalWait = (wait: TurnWait, skew: number): TurnWait => ({
  ...wait,
  since: wait.since + skew,
  disconnectedSince: wait.disconnectedSince == null ? null : wait.disconnectedSince + skew,
  skipAllowedAt: wait.skipAllowedAt == null ? null : wait.skipAllowedAt + skew,
  nudgeAllowedAt: wait.nudgeAllowedAt == null ? null : wait.nudgeAllowedAt + skew,
});

/** 0:42 */
const clock = (seconds: number): string =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

/* The chip re-renders once, when the last 10 s begin; only the text below it
   re-renders every second. */
const TimerText = ({ until }: { until: number }) => <>{clock(useCountdown(until))}</>;

/** the turn clock chip; `until` is on this device's clock (add `useServerSkew()`) */
export const Timer = ({ until }: { until: number }) => {
  const urgent = useReached(until - 10_000);
  return (
    <Chip kind="timer" icon="clock" className={cx("gf-timer", urgent && "is-urgent")}>
      <TimerText until={until} />
    </Chip>
  );
};

const StatusLine = ({ status, inline = false }: { status: FrameStatus; inline?: boolean }) =>
  status.quiet ? (
    <div className="sr-only" aria-live="polite">
      <p className="gf-status__title">{status.title}</p>
      {status.detail ? <p className="gf-status__detail">{status.detail}</p> : null}
    </div>
  ) : (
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
export const StageSeat = (props: SeatProps) => {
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

/* The end vote, read at a glance like a surrender vote: one box per connected
   seat — yes fills from the left, no from the right, the rest wait. */
const VoteBand = ({ vote }: { vote: FrameEndVote }) => {
  const t = useT();
  const agree = Math.min(vote.agree, vote.connected);
  const reject = Math.min(vote.reject, vote.connected - agree);
  const boxes = Array.from({ length: vote.connected }, (_, i) =>
    i < agree ? "yes" : i >= vote.connected - reject ? "no" : "wait",
  );
  return (
    <div className="gf-vote" role="group" aria-label={t("frame.menu.endVote")}>
      <span
        className="gf-vote__tally"
        role="img"
        aria-label={fmt(t("frame.vote.tally"), { n: vote.agree, r: vote.reject, N: vote.connected, m: vote.needed })}
        data-agree={vote.agree}
        data-reject={vote.reject}
        data-connected={vote.connected}
        data-needed={vote.needed}
      >
        <span className="gf-vote__title" aria-hidden="true">
          {t("frame.menu.endVote")}
        </span>
        <span className="gf-vote__boxes" aria-hidden="true">
          {boxes.map((v, i) => (
            <span key={i} className="gf-vote__box" data-v={v} data-need={i === vote.needed - 1 ? "1" : undefined} />
          ))}
        </span>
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
const RulesSheetView = ({
  open,
  onClose,
  gameId,
  rules,
  subtitle,
}: {
  open: boolean;
  onClose: () => void;
  gameId: GameId;
  rules?: FrameRules;
  /** this game's options (difficulty…): a narrow top bar may cut them, here they are whole */
  subtitle?: string;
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
      {subtitle ? <p className="gf-rules__setup">{subtitle}</p> : null}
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
/* closed, it shows nothing whatever its props: skip the work (rule text lookups) */
const RulesSheet = memo(RulesSheetView, (a, b) => !a.open && !b.open);

/* The waiting clocks tick in these leaves, so a host who is waiting on someone
   does not re-render the whole frame every second. */

/** "끊김 0:07": how long the actor has been gone */
const GoneFor = ({ since }: { since: number }) => {
  const t = useT();
  return <>{fmt(t("frame.wait.off"), { time: clock(useElapsedSeconds(since)) })}</>;
};

/** "건너뛰기 · 0:42" until `until`, then just the label */
const LabelUntil = ({ label, until }: { label: string; until: number }) => {
  const left = useCountdown(until);
  return <>{left > 0 ? `${label} · ${clock(left)}` : label}</>;
};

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
  leaveNote,
  offer,
  side,
  hostWait = true,
  forfeit,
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
  const [forfeitOpen, setForfeitOpen] = useState(false);
  // a WatchView is on the stage (it lists every player itself)
  const [watchView, setWatchView] = useState(false);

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
  /* 기권: the game's catalog policy says whether it exists at all; a seat
     (not a watcher) of a running game past setup; the game may say "not now" */
  const forfeitPolicy = gameCatalog.find((g) => g.id === gameId)?.forfeit ?? "none";
  const seatedNow = !!currentPlayerId && Object.prototype.hasOwnProperty.call(roomState.players, currentPlayerId);
  const canForfeit =
    forfeitPolicy !== "none" &&
    seatedNow &&
    roomState.phase === "game" &&
    !inSetup &&
    !loading &&
    forfeit?.available !== false;
  // closes by itself once it no longer applies (finished, removed, game over)
  // or can't be sent (link lost: the reconnect banner says why; the ⋯ item
  // stays, disabled, until the seat is back) — never a confirm that does nothing
  useEffect(() => {
    if (!canForfeit || linkLost) setForfeitOpen(false);
  }, [canForfeit, linkLost]);
  const openForfeit = useCallback(() => setForfeitOpen(true), []);

  /* who the game is waiting on, and what the host may do about it */
  // the wait's times are the server's clock: shifted onto this device's once, here
  const skew = useServerSkew();
  const serverWait = hostWait ? (roomState.turnWait ?? null) : null;
  const wait = serverWait ? toLocalWait(serverWait, skew) : null;
  const waitFor = wait && isHost && !wait.timed && wait.actorId !== currentPlayerId ? wait : null;
  // each flips once; the countdowns themselves tick in leaves (LabelUntil, GoneFor)
  const skipReached = useReached(waitFor?.skipAllowedAt ?? null);
  const nudgeReached = useReached(waitFor?.nudgeAllowedAt ?? null);
  const canSkipNow = !!waitFor && waitFor.skipAllowedAt != null && skipReached;
  const canNudgeNow = !!waitFor && waitFor.nudgeAllowedAt != null && nudgeReached;
  const waitName = waitFor ? (roomState.players[waitFor.actorId]?.nickname ?? "") : "";
  const skipActor = () => {
    if (waitFor) send({ type: "room:skipTurn" });
  };
  const seats = normalizeSeats(players?.seats ?? seatsFromRoom(roomState, currentPlayerId));
  const display = players?.display ?? "auto";
  // what the game is about decides how much room the players get (manifest)
  const focus = manifestOf(gameId)?.layout.focus ?? "seats";
  const variant: PlayerVariant =
    display === "stage" || display === "none" || watchView
      ? "none"
      : display === "auto"
        ? playerVariantFor(band, seats.length, players?.turnBased ?? false, focus, players?.density)
        : display;
  // the display stepped aside for a WatchView: the list is one ⋯ item away
  const playersInMenu = watchView && display !== "stage" && display !== "none" && seats.length > 1;
  const select = players?.select ?? null;
  const rail = isRailVariant(variant);

  /* a step that picks a seat: big displays pick in place, crowded ones
     (7+ on a phone, any landscape phone, the top-bar chip) pick from the 44px grid sheet */
  const selectInSheet =
    !!select &&
    (band === "landscape" || (band === "phone" && seats.length >= 7) || variant === "chip" || watchView);
  const selectKey = select ? select.candidates.join(",") : "";
  // (changes only together with selectKey, so it adds no extra runs)
  const singleCandidate = select?.candidates.length === 1;
  useEffect(() => {
    if (!selectKey) return;
    if (singleCandidate && selectInSheet) return;
    if (selectInSheet) setAllOpen(true);
  }, [selectKey, selectInSheet, singleCandidate]);

  // one stable press handler (reads the current pick step), so the player
  // display and its seats skip renders that change nothing they show
  const selectLatest = useLatest(select);
  const onSeatPress = useCallback(
    (seat: FrameSeat) => {
      const pick = selectLatest.current;
      if (pick) pick.onPick(seat.id);
      else setSeatMenuId(seat.id);
    },
    [selectLatest],
  );
  const openAll = useCallback(() => setAllOpen(true), []);
  const press: SeatPress | undefined = select
    ? {
        onPress: onSeatPress,
        candidates: select.candidates,
        reasonFor: select.reasonFor,
        picking: true,
      }
    : isHost
      ? {
          onPress: onSeatPress,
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
      <GoneFor since={waitFor.disconnectedSince} />
    </Chip>
  ) : (
    nudgeButton
  );
  const waitStatus: FrameStatus = !waitFor
    ? status
    : {
        ...status,
        quiet: false,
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
  // `timerUntil` is the server's clock (a turn deadline): shown on this device's
  const shownStatus: FrameStatus = linkLost
    ? { title: t("frame.reconnect.title"), detail: t("frame.reconnect.detail") }
    : loading
      ? { title: t("frame.loading") }
      : waitStatus.timerUntil
        ? { ...waitStatus, timerUntil: waitStatus.timerUntil + skew }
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
    ...(playersInMenu
      ? [
          {
            id: "players",
            label: fmt(t("frame.players.all"), { n: seats.length }),
            icon: "users" as const,
            onSelect: () => setAllOpen(true),
          },
        ]
      : []),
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
    ...(canForfeit && forfeit?.inMenu !== false
      ? [
          {
            id: "forfeit",
            label: forfeit?.label ?? t("frame.forfeit"),
            icon: "close" as const,
            danger: true,
            disabled: linkLost,
            onSelect: openForfeit,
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

  const chip = variant === "chip" ? <PlayerChip seats={seats} onOpen={openAll} /> : null;
  const display$ = (list: FrameSeat[], v: PlayerVariant) => (
    <PlayerDisplay
      seats={list}
      variant={v}
      band={band}
      order={players?.order}
      unordered={players?.unordered}
      press={press}
      onMore={openAll}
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
    openForfeit: canForfeit && !linkLost ? openForfeit : null,
    setWatchView,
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
          <header className={cx("ui-topbar gf-top", chip && "gf-top--chip")}>
            <div className="ui-topbar__text gf-top__text">
              <span className="ui-topbar__title gf-top__title" title={subtitle ? `${title} · ${subtitle}` : title}>
                {subtitle ? `${title} · ${subtitle}` : title}
              </span>
              <span className="ui-topbar__sub gf-top__sub">
                {round ? <RoundLabel round={round} /> : null}
                <span className="gf-top__code">#{roomState.roomCode}</span>
                {isAdult ? <Chip kind="adult">19+</Chip> : null}
              </span>
            </div>
            {statusInBar || (voteInBar && voteBand) || (chipInBar && spectatorChip) || chip ? (
              <div className="gf-top__mid">
                {statusInBar ? <StatusLine status={shownStatus} inline /> : null}
                {voteInBar ? voteBand : null}
                {chipInBar ? spectatorChip : null}
                {chip}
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
            {!rail && variant !== "none" && variant !== "chip" ? display$(seats, variant) : null}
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
          subtitle={subtitle}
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
                  ? (
                    <>
                      {seatMenuSeat.nickname} · <GoneFor since={waitFor.disconnectedSince} />
                    </>
                  )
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
                  <LabelUntil label={t("hand.wait.nudge")} until={waitFor.nudgeAllowedAt} />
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
                  <LabelUntil label={t("frame.seatMenu.skip")} until={waitFor.skipAllowedAt} />
                </Button>
              ) : null}
            </>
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

        {/* 기권 confirm (⋯ menu, or the game's own button via openForfeit) */}
        <ConfirmDialog
          open={forfeitOpen}
          onClose={() => setForfeitOpen(false)}
          onConfirm={() => void useRoomStore.getState().sendRoomAction({ type: "room:forfeit" })}
          title={forfeit?.title ?? t("frame.forfeit.title")}
          body={forfeit?.body ?? t("frame.forfeit.body")}
          confirmLabel={forfeit?.confirmLabel ?? t("frame.forfeit.confirm")}
          cancelLabel={forfeit?.cancelLabel ?? t("frame.forfeit.cancel")}
        />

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
          {leaveNote ? <p className="ui-text">{leaveNote}</p> : null}
          {isHost && successorNote ? (
            <p className="ui-text gf-leave__host">{successorNote}</p>
          ) : null}
        </Sheet>
      </main>
    </FrameContext.Provider>
  );
};
