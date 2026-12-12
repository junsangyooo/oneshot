import { isActingHost } from "../../room/members";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type {
  RummikubPrivateState,
  RummikubPublicState,
  Tile,
  TileColor,
  TurnSeconds,
} from "@oneshot/shared";
import {
  RUMMIKUB_ACTIONS,
  RUMMIKUB_DEFAULT_TURN_SECONDS,
  RUMMIKUB_TURN_SECONDS,
} from "@oneshot/shared";
import { useRoomStore } from "../../app/useRoomStore";
import { fmt, gameRules, useLangStore, useT } from "../../i18n";
import { Button, Icon, IconButton, Segmented } from "../../ui/kit";
import { useCountdown } from "../../ui/useCountdown";
import { useAutoFullscreen, useFullscreenPref } from "../../ui/useFullscreen";
import { useLatest } from "../../ui/useLatest";
import {
  ActionDock,
  GameFrame,
  HandCover,
  Seat,
  SetupRow,
  SetupStage,
  seatsFromRoom,
  useFrame,
  useHandCover,
  useLockRelease,
  useSizeBand,
} from "../frame";
import type { FrameMenuItem, FrameSeat, FrameStatus } from "../frame";
import { isBool, isIntIn, isOneOf, useSetupMemory } from "../frame/useSetupMemory";

import type { GameScreenProps } from "../registry";
import {
  checkCommit,
  invalidMeldIds,
  jokerInfo,
  place,
  playedTileIds,
  stageFromServer,
  toCommitPayload,
  type DropTarget,
  type JokerInfo,
  type Stage,
  type StageMeld,
} from "./staging";
import { grabChain, sort777, sort789 } from "./tileSort";
import { useFitBoard, useFitHand, useFitRail, useFitTarget } from "./fit";

const isSortMode = isOneOf<"none" | "777" | "789">(["none", "777", "789"]);

const cx = (...parts: Array<string | false | null | undefined>): string =>
  parts.filter(Boolean).join(" ");

// ---------------------------- tile face ----------------------------
// One number, centred, in one of four inks; the joker is a star. No shape
// marks. Size (regular / small / dense) comes from the container's data-tile,
// which the fit hooks set from the real tile width.

const TileFace = ({ tile, cls, joker }: { tile: Tile; cls?: string; joker?: JokerInfo }) => {
  if (tile.kind === "joker") {
    return (
      <span className={cx("rk-tile rk-tile--joker", cls)}>
        <svg className="rk-tile__star" viewBox="0 0 24 24" aria-hidden="true">
          <path
            fill="currentColor"
            d="M12 1.5l3.1 6.9 7.4.8-5.5 5 1.6 7.3L12 17.7l-6.6 3.8L7 14.2l-5.5-5 7.4-.8z"
          />
        </svg>
        {joker ? (
          <b className={cx("rk-tile__jokerval", joker.color && `rk-tile--${joker.color}`)}>
            {joker.num}
          </b>
        ) : null}
      </span>
    );
  }
  return (
    <span className={cx("rk-tile", `rk-tile--${tile.color}`, cls)}>
      <b className={cx("rk-tile__num", tile.num >= 10 && "is-wide")}>{tile.num}</b>
    </span>
  );
};

// The grab is progressive: hold this long and the tile next to the pressed one
// joins it, then one more every GRAB_STEP_MS. Start dragging and it stops
// where it is — how long you hold is how much you pick up.
const GRAB_FIRST_MS = 750;
const GRAB_STEP_MS = 250;

// ---------------------------- orientation ----------------------------

// The rotate prompt is for phones held upright — never for a desktop window that
// simply happens to be taller than it is wide (there is nothing to rotate there,
// and the old orientation-only check walled those users out of the game).
// Requires a coarse pointer AND portrait AND a phone-sized width.
const ROTATE_MAX_WIDTH = 720;
const useNeedsRotate = (): boolean => {
  const query = `(orientation: portrait) and (pointer: coarse) and (max-width: ${ROTATE_MAX_WIDTH}px)`;
  const [needs, setNeeds] = useState(
    () => typeof window !== "undefined" && window.matchMedia(query).matches,
  );
  useEffect(() => {
    const mq = window.matchMedia(query);
    const handler = () => setNeeds(mq.matches);
    mq.addEventListener("change", handler);
    return () => mq.removeEventListener("change", handler);
  }, [query]);
  return needs;
};

/** wider than tall — with the size band this decides immersive vs folded */
const useLandscape = (): boolean => {
  const read = () => window.innerWidth > window.innerHeight;
  const [wide, setWide] = useState(read);
  useEffect(() => {
    const onResize = () => setWide(read());
    window.addEventListener("resize", onResize);
    window.addEventListener("orientationchange", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("orientationchange", onResize);
    };
  }, []);
  return wide;
};

// ---------------------------- rail ----------------------------
// Immersive layouts draw the seats beside the board with the frame's own Seat
// part, but sized by this game's fit (useFitRail) and folded by the board's fit
// (data-rail="compact" on the stage keeps me · turn · "+n").

const TileRail = ({
  seats,
  shape,
  isHost,
  railRef,
}: {
  seats: FrameSeat[];
  shape: "col" | "row";
  isHost: boolean;
  railRef: (node: HTMLDivElement | null) => void;
}) => {
  const t = useT();
  const { openPlayers } = useFrame();
  const kept = seats.filter((seat) => seat.me || seat.state === "turn").length;
  return (
    <div
      className="rk-rail"
      ref={railRef}
      data-shape={shape}
      data-cols={Math.min(3, Math.ceil(seats.length / 3))}
    >
      <div
        className="rk-rail__seats"
        role="group"
        aria-label={fmt(t("frame.players.all"), { n: seats.length })}
      >
        {seats.map((seat) => (
          <Seat
            key={seat.id}
            seat={seat}
            shape={shape}
            size="sm"
            onPress={isHost && !seat.me ? openPlayers : undefined}
          />
        ))}
        <button
          type="button"
          className="gf-more rk-rail__more"
          aria-label={fmt(t("frame.players.moreLabel"), { n: seats.length })}
          onClick={openPlayers}
        >
          +{seats.length - kept}
        </button>
      </div>
    </div>
  );
};

// ---------------------------- zoom view ----------------------------
// Board tiles may shrink below a comfortable tap size (the documented 44px
// exception). The zoom view pages through the sets at full size; its sets and
// tiles are the same drop targets and buttons as the board's.

const ZOOM_W = 44;
const ZOOM_GAP = 12;

const zoomPages = (
  board: StageMeld[],
  tileW: number,
  width: number,
  rows: number,
  reserve: number,
): StageMeld[][] => {
  const pages: StageMeld[][] = [];
  let page: StageMeld[] = [];
  let row = 1;
  let x = 0;
  for (const meld of board) {
    const need = Math.min(width - reserve, meld.tiles.length * (tileW + 2)) + ZOOM_GAP;
    const room = width - (row === rows ? reserve : 0);
    if (x > 0 && x + need > room) {
      if (row < rows) {
        row += 1;
      } else {
        pages.push(page);
        page = [];
        row = 1;
      }
      x = 0;
    }
    page.push(meld);
    x += need;
  }
  if (page.length > 0 || pages.length === 0) pages.push(page);
  return pages;
};

// ---------------------------- main ----------------------------

export const RummikubGameScreen = ({
  roomState,
  privateState,
  currentPlayerId,
}: GameScreenProps) => {
  const t = useT();
  const lang = useLangStore((s) => s.lang);
  const send = useRoomStore((s) => s.send);
  const pub = roomState.activeGame?.publicState as RummikubPublicState | undefined;
  const me = privateState as RummikubPrivateState | null;
  const isHost = isActingHost(roomState, currentPlayerId);
  const [covered, uncover] = useHandCover();
  const needsRotate = useNeedsRotate();
  // dismissed once per tab: a refresh mid-turn must not put the gate back in
  // front of a running clock
  const [rotateDismissed, setRotateDismissed] = useSetupMemory<boolean>(
    "rummikub.rotateDismissed",
    false,
    isBool,
  );
  const band = useSizeBand();
  const landscape = useLandscape();
  // Immersive = rail · board · action column side by side. A portrait screen
  // folds to the hand-type layout (players on top, dock row at the bottom).
  const immersive = band === "landscape" || ((band === "wide" || band === "tablet") && landscape);

  const [turnIdx, setTurnIdx] = useSetupMemory<number>(
    "rummikub.turnIdx",
    Math.max(0, RUMMIKUB_TURN_SECONDS.indexOf(RUMMIKUB_DEFAULT_TURN_SECONDS)),
    isIntIn(0, RUMMIKUB_TURN_SECONDS.length - 1),
  );
  const [sortMode, setSortMode] = useSetupMemory<"none" | "777" | "789">(
    "rummikub.sort",
    "none",
    isSortMode,
  );
  const [sel, setSel] = useState<string[]>([]);
  const [stage, setStage] = useState<Stage>(() =>
    stageFromServer(pub?.board ?? [], me?.hand ?? []),
  );
  const [glowMelds, setGlowMelds] = useState<string[]>([]);
  // Tiles currently being dragged — kept in state (not just a ref) so their
  // origin slot can render a translucent placeholder while they travel.
  const [dragIds, setDragIds] = useState<string[]>([]);
  // The drop zone under the pointer, and whether dropping there is legal.
  const [hover, setHover] = useState<{ key: string; ok: boolean } | null>(null);
  // The tile under the finger right now. Purely visual, and set on pointerdown
  // so a press reacts instantly instead of looking dead until the grab fires.
  const [pressedId, setPressedId] = useState<string | null>(null);
  // Transient "that move isn't allowed" flash on a meld.
  const [denyMeld, setDenyMeld] = useState<string | null>(null);
  // Why the player can't touch the board yet (shown once they try), and the
  // set they tried it on ("" = no particular set).
  const [lockHint, setLockHint] = useState<string | null>(null);
  // The main button fires exactly once per turn: a second tap before the server
  // answers would draw twice / commit twice. Cleared when the server state moves.
  const [busy, setBusy] = useState(false);
  const [zoomOpen, setZoomOpen] = useState(false);
  const [zoomPage, setZoomPage] = useState(0);
  const [zoomBox, setZoomBox] = useState({ w: 0, h: 0 });

  // Games are played sideways on a phone; browser chrome eats a third of the
  // board. Ask for fullscreen as soon as the game screen is up (the hook retries
  // on the next tap when the browser wants a gesture first).
  const autoFullscreen = useFullscreenPref((s) => s.auto);
  useAutoFullscreen(autoFullscreen && pub != null);

  const sendAction = (type: string, payload?: unknown) =>
    send({ type: "game:action", action: { type, payload, clientActionId: crypto.randomUUID() } });

  const isMyTurn = pub?.phase === "play" && pub.currentTurnPlayerId === currentPlayerId;
  const meState = pub?.players.find((p) => p.playerId === currentPlayerId);
  const didInitial = meState?.hasDoneInitialMeld ?? false;

  // Resync the working copy whenever the server's authoritative view for THIS
  // player changes — deal, my commit's turn-advance, an opponent's commit, a
  // draw, AND the private hand arriving a beat after the public state on game
  // start (it lands via a separate game:privateState event). Keyed on a
  // signature of my hand + the board + the turn so a late hand still populates.
  // We never clobber in-progress staged plays on my own turn.
  const turnNumber = pub?.turnNumber ?? 0;
  const handSig = (me?.hand ?? []).map((x) => x.id).join(",");
  const serverSig =
    `${turnNumber}|${pub?.phase}|${handSig}` +
    `|${(pub?.board ?? []).map((m) => m.tiles.map((x) => x.id).join("-")).join("_")}`;
  // The effects below fire on a SIGNATURE (serverSig, an event seq) and read
  // the rest as of that moment: the state objects are new on every broadcast.
  const live = useLatest({ pub, me, currentPlayerId });
  useEffect(() => {
    const { pub, me, currentPlayerId } = live.current;
    setStage((prev) => {
      const midEdit =
        playedTileIds(prev).length > 0 && pub?.currentTurnPlayerId === currentPlayerId;
      return midEdit ? prev : stageFromServer(pub?.board ?? [], me?.hand ?? []);
    });
    setSel([]);
    setDragIds([]);
    setHover(null);
    setLockHint(null);
    setBusy(false);
  }, [serverSig, live]);

  // set when I press "draw": a draw of mine that I did not ask for is a timeout
  const drawAskedRef = useRef(false);

  // A rejected action leaves the server state untouched, so serverSig never
  // moves and `busy` would stay latched for the whole turn (forever, with an
  // unlimited clock). Any server error releases the button again.
  const errorSeq = useRoomStore((s) => s.errorSeq);
  useEffect(() => {
    setBusy(false);
    drawAskedRef.current = false;
  }, [errorSeq]);
  // …and a message that got no answer at all (lost on a dropped link) must not
  // latch it either: released on reconnect and after a few seconds.
  useLockRelease(busy, () => {
    setBusy(false);
    drawAskedRef.current = false;
  });

  // Opponent commit glow.
  const eventSeq = pub?.lastEvent?.seq ?? 0;
  useEffect(() => {
    const { pub, currentPlayerId } = live.current;
    if (pub?.lastEvent?.kind === "commit" && pub.lastEvent.playerId !== currentPlayerId) {
      setGlowMelds(pub.lastEvent.meldIds ?? []);
      const timer = setTimeout(() => setGlowMelds([]), 900);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [eventSeq, live]);

  const tileName = (tile: Tile): string =>
    tile.kind === "joker"
      ? t("rummikub.tile.joker")
      : `${t(`rummikub.tile.${tile.color}`)} ${tile.num}`;

  // My clock ran out: the server threw my staging away and dealt me one tile.
  // Say so, and say which tile. The hand and the event arrive in either order,
  // so remember the last single tile gained and match it to the event.
  const gainRef = useRef<{ tile: Tile; at: number } | null>(null);
  const playersLatest = useLatest(roomState.players);
  const handRef = useRef<Set<string> | null>(null);
  const toldSeqRef = useRef(0);
  const waitSeqRef = useRef(0);
  const primedRef = useRef(false);
  const tellLive = useLatest({ t, tileName });
  useEffect(() => {
    const { pub, me, currentPlayerId } = live.current;
    const { t, tileName } = tellLive.current;
    const hand = me?.hand ?? [];
    const before = handRef.current;
    handRef.current = new Set(hand.map((x) => x.id));
    if (!primedRef.current) {
      // first state after (re)load: whatever happened before is old news
      if (pub) {
        primedRef.current = true;
        toldSeqRef.current = pub.lastEvent?.seq ?? 0;
      }
      return;
    }
    if (before) {
      const gained = hand.filter((x) => !before.has(x.id));
      if (gained.length === 1) gainRef.current = { tile: gained[0]!, at: Date.now() };
    }
    const event = pub?.lastEvent;
    if (!event || toldSeqRef.current === event.seq) return;
    // someone else's clock ran out: the table sees why their turn just ended
    if (event.playerId !== currentPlayerId) {
      if (event.kind !== "timeout") return;
      toldSeqRef.current = event.seq;
      useRoomStore.setState({
        toast: fmt(t("hand.feed.timeout"), {
          name: playersLatest.current[event.playerId]?.nickname ?? "—",
        }),
      });
      return;
    }
    // The server's timeout draws in the same tick, so the event that reaches
    // us says "draw" either way: a draw of mine that I did not ask for IS the
    // timeout. ("timeout" is honoured too, should the server ever send it.)
    if (event.kind === "draw" && drawAskedRef.current) {
      drawAskedRef.current = false;
      toldSeqRef.current = event.seq;
      return;
    }
    if (event.kind !== "timeout" && event.kind !== "draw") return;
    const gain =
      gainRef.current && Date.now() - gainRef.current.at < 3000 ? gainRef.current.tile : null;
    if (!gain && (pub?.poolCount ?? 0) > 0 && waitSeqRef.current !== event.seq) {
      waitSeqRef.current = event.seq; // the event beat the hand: the hand's own run tells
      return;
    }
    toldSeqRef.current = event.seq;
    useRoomStore.setState({
      toast: gain
        ? fmt(t("rummikub.toast.timeoutTile"), { tile: tileName(gain) })
        : t("rummikub.toast.timeout"),
    });
  }, [eventSeq, handSig, live, tellLive, playersLatest]);

  // Ticks for every seat, not just the active one — spectators need to feel the
  // clock too, and it makes a stalled turn obvious.
  const timeLeft = useCountdown(pub?.turnDeadline);
  const voteCooldown = useCountdown(pub?.endVoteCooldownUntil);
  // The server runs the turn clock itself (RummikubModule.tick); nothing to send here.
  const amSeatedNow =
    currentPlayerId != null && (pub?.players.some((p) => p.playerId === currentPlayerId) ?? false);

  // ---- drag state ----
  // `origin` is where the drag started, so a cancelled or illegal drop can send
  // the tiles visibly back to the slot they came from instead of just vanishing.
  const dragRef = useRef<{ ids: string[]; origin: { x: number; y: number } } | null>(null);
  const pressRef = useRef<{
    id: string;
    x: number;
    y: number;
    timer: number | null;
    from: "hand" | "board";
    autoSelected: boolean; // the long-press already picked a set — don't toggle on release
  } | null>(null);
  const [ghost, setGhost] = useState<{
    x: number;
    y: number;
    tiles: Tile[];
    snapping?: boolean;
  } | null>(null);

  // Nothing in this game scrolls: each region shrinks its contents to fit
  // instead. Declared here (before any early return) so hook order is stable.
  const [railEl, railRef] = useFitTarget<HTMLDivElement>();
  const [boardEl, boardRef] = useFitTarget<HTMLDivElement>();
  const [rackEl, rackRef] = useFitTarget<HTMLDivElement>();
  const [zoomEl, zoomRef] = useFitTarget<HTMLDivElement>();
  useFitRail(railEl, pub?.order.length ?? 0);
  useFitBoard(boardEl, stage.board.map((m) => m.tiles.map((x) => x.id).join("-")).join("_"));
  useFitHand(rackEl, stage.hand.length);
  useLayoutEffect(() => {
    if (!zoomEl) return undefined;
    const read = () => setZoomBox({ w: zoomEl.clientWidth, h: zoomEl.clientHeight });
    read();
    const ro = new ResizeObserver(read);
    ro.observe(zoomEl);
    return () => ro.disconnect();
  }, [zoomEl]);

  // Escape (or the browser stealing the pointer) cancels the drag and flies the
  // tiles home. Refs, so no stale closure.
  useEffect(() => {
    const cancel = () => {
      // Always kill a pending grab step, or it fires after the gesture is gone.
      if (pressRef.current?.timer) window.clearTimeout(pressRef.current.timer);
      // a long-press grab that is cancelled leaves you holding nothing
      if (pressRef.current?.autoSelected) setSel([]);
      const drag = dragRef.current;
      if (!drag) {
        pressRef.current = null;
        setPressedId(null);
        return;
      }
      dragRef.current = null;
      pressRef.current = null;
      setDragIds([]);
      setHover(null);
      setPressedId(null);
      setGhost((g) => (g ? { ...g, x: drag.origin.x, y: drag.origin.y, snapping: true } : null));
      window.setTimeout(() => setGhost(null), 220);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") cancel();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointercancel", cancel);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointercancel", cancel);
    };
  }, []);

  const frame = { gameId: "rummikub" as const, roomState, currentPlayerId };

  if (!pub) {
    return (
      <GameFrame
        {...frame}
        className="scr--rummikub"
        status={{ title: t("frame.loading") }}
        loading
      />
    );
  }

  const nameOf = (id: string): string => roomState.players[id]?.nickname ?? "—";

  // ---- setup phase ----
  if (pub.phase === "setup") {
    const secs: TurnSeconds = RUMMIKUB_TURN_SECONDS[turnIdx]!;
    return (
      <GameFrame
        {...frame}
        className="scr--rummikub scr--rummikub-setup"
        subtitle={t("frame.setup.sub")}
        status={{ title: isHost ? t("frame.setup.title") : t("frame.setup.hostSetting") }}
        dock={
          isHost ? (
            <ActionDock>
              <Button
                kind="primary"
                size="lg"
                className="rk-start"
                onClick={() => sendAction(RUMMIKUB_ACTIONS.configure, { turnSeconds: secs })}
              >
                {t("frame.setup.start")}
              </Button>
            </ActionDock>
          ) : null
        }
      >
        <SetupStage
          gameId="rummikub"
          isHost={isHost}
          summary={[
            { icon: "users", label: fmt(t("frame.setup.players"), { n: pub.players.length }) },
          ]}
        >
          {/* the same control and the same 무제한 hint as the hand games' turn row */}
          <SetupRow
            label={t("rummikub.setup.turnTime")}
            hint={`${t("rummikub.setup.turnUnit")} · ${t("hand.setup.turnHint")}`}
          >
            <Segmented
              label={t("rummikub.setup.turnTime")}
              value={String(turnIdx)}
              options={RUMMIKUB_TURN_SECONDS.map((s, i) => ({
                value: String(i),
                label: s === 0 ? t("rummikub.setup.unlimited") : String(s),
              }))}
              onChange={(value) => setTurnIdx(Number(value))}
            />
          </SetupRow>
        </SetupStage>
      </GameFrame>
    );
  }

  // ---- results handled by the room; here we render play / ended-play ----

  const tileById = (id: string): Tile | null => {
    const inHand = stage.hand.find((x) => x.id === id);
    if (inHand) return inHand;
    for (const m of stage.board) {
      const found = m.tiles.find((x) => x.id === id);
      if (found) return found;
    }
    return null;
  };

  const sortedHand =
    sortMode === "777"
      ? sort777(stage.hand)
      : sortMode === "789"
        ? sort789(stage.hand)
        : stage.hand;
  const invalidIds = invalidMeldIds(stage);
  const played = playedTileIds(stage);
  const playedSet = new Set(played);
  const commit = checkCommit(stage, didInitial);
  const canManip = didInitial;

  const canDrop = (ids: string[], target: DropTarget): boolean =>
    place(stage, ids, target, canManip) !== null;

  const applyPlace = (ids: string[], target: DropTarget): boolean => {
    const next = place(stage, ids, target, canManip);
    if (!next) return false;
    setStage(next);
    setSel([]);
    return true;
  };

  const flashDeny = (meldId?: string) => {
    setDenyMeld(meldId ?? null);
    window.setTimeout(() => setDenyMeld(null), 400);
  };

  const meldOf = (tileId: string): string | undefined =>
    stage.board.find((m) => m.tiles.some((x) => x.id === tileId))?.id;

  // Trying to touch the board before your initial meld used to be a silent
  // no-op; surface the reason instead (status line + a tag on that set).
  const refuseBoard = (meldId?: string): boolean => {
    if (canManip) return false;
    setLockHint(meldId ?? "");
    flashDeny(meldId);
    window.setTimeout(() => setLockHint(null), 2200);
    return true;
  };

  // Before the first meld the table is locked — but tiles I laid down THIS turn
  // are still mine to pick back up or add to.
  const refuseTile = (id: string): boolean =>
    canManip || playedSet.has(id) ? false : refuseBoard(meldOf(id));

  const toggleSel = (id: string, from: "hand" | "board") => {
    if (from === "board" && refuseTile(id)) return;
    setSel((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  };

  // Single refresh: throw away everything staged this turn and start over.
  const resetAll = () => {
    setStage(stageFromServer(pub.board, me?.hand ?? []));
    setSel([]);
  };

  // Fly the ghost back to where the drag started, then clear it.
  const snapBack = (origin: { x: number; y: number }) => {
    setGhost((g) => (g ? { ...g, x: origin.x, y: origin.y, snapping: true } : null));
    window.setTimeout(() => setGhost(null), 220);
  };

  const endDrag = () => {
    dragRef.current = null;
    setDragIds([]);
    setHover(null);
    setPressedId(null);
  };

  // Resolve the drop zone under a point into a target + a stable hover key.
  const zoneAt = (x: number, y: number): { target: DropTarget; key: string } | null => {
    const el = document.elementFromPoint(x, y);
    const zone = el?.closest("[data-drop]") as HTMLElement | null;
    if (!zone) return null;
    const kind = zone.dataset.drop;
    // the open table itself is a "new set" target, same as the ＋ slot
    if (kind === "new" || kind === "board") return { target: { zone: "new" }, key: "new" };
    if (kind === "hand") return { target: { zone: "hand" }, key: "hand" };
    if (kind === "meld") {
      const meldId = zone.dataset.meldId!;
      return {
        target: { zone: "meld", meldId, index: computeInsertIndex(zone, x) },
        key: `meld:${meldId}`,
      };
    }
    return null;
  };

  // Keyboard path: Enter/Space on a focused tile arrives as a click with
  // detail === 0 (no pointer events fire at all), so the tap gestures are
  // mirrored here. Mouse/touch clicks (detail >= 1) are already fully handled
  // by pointerup and must NOT run this too, or every tap would double-toggle.
  const onTileKeyActivate = (id: string, from: "hand" | "board") => {
    if (!isMyTurn) return;
    if (from === "board" && sel.length > 0 && !sel.includes(id)) {
      const meld = stage.board.find((m) => m.tiles.some((x) => x.id === id));
      if (refuseTile(id)) return;
      if (meld && applyPlace(sel, { zone: "meld", meldId: meld.id })) return;
      flashDeny(meld?.id);
      return;
    }
    toggleSel(id, from);
  };

  // ---- pointer handlers (tap-select + long-press + drag) ----
  const onTilePointerDown = (e: React.PointerEvent, id: string, from: "hand" | "board") => {
    if (!isMyTurn) return;
    if (from === "board" && refuseTile(id)) return;
    setPressedId(id); // instant feedback, before the grab timer even starts
    // Walk the chain rightwards from the pressed tile, one tile per step, until
    // the player drags (which freezes it) or lets go (which drops it all).
    const chain = from === "hand" ? grabChain(sortedHand, id) : [id];
    let take = Math.min(2, chain.length); // first step picks up the neighbour
    const step = () => {
      setSel(chain.slice(0, take));
      // Mark it instead of dropping the press: pointerup must know the grab
      // already ran, or it would toggle this very tile back off.
      if (pressRef.current) {
        pressRef.current.autoSelected = true;
        pressRef.current.timer = take < chain.length ? window.setTimeout(step, GRAB_STEP_MS) : null;
      }
      take += 1;
    };
    const timer = from === "hand" ? window.setTimeout(step, GRAB_FIRST_MS) : null;
    pressRef.current = { id, x: e.clientX, y: e.clientY, timer, from, autoSelected: false };
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
  };

  const onTilePointerMove = (e: React.PointerEvent) => {
    const press = pressRef.current;
    if (!press) return;
    const dx = e.clientX - press.x;
    const dy = e.clientY - press.y;
    if (!dragRef.current && Math.hypot(dx, dy) > 8) {
      if (press.timer) window.clearTimeout(press.timer);
      const ids = sel.includes(press.id) && sel.length > 0 ? sel : [press.id];
      dragRef.current = { ids, origin: { x: press.x, y: press.y } };
      setDragIds(ids);
    }
    const drag = dragRef.current;
    if (drag) {
      const tiles = drag.ids.map(tileById).filter(Boolean) as Tile[];
      setGhost({ x: e.clientX, y: e.clientY, tiles });
      const zone = zoneAt(e.clientX, e.clientY);
      setHover(zone ? { key: zone.key, ok: canDrop(drag.ids, zone.target) } : null);
    }
  };

  const onTilePointerUp = (e: React.PointerEvent, id: string, from: "hand" | "board") => {
    const press = pressRef.current;
    if (press?.timer) window.clearTimeout(press.timer);
    pressRef.current = null;
    setPressedId(null);
    const drag = dragRef.current;
    endDrag();

    if (!drag) {
      setGhost(null);
      if (!press) return; // the press was refused (not my turn / locked board)
      // Long-press is a GRAB: it lights up the whole set so you can drag it to
      // the field. Letting go without dragging drops the set entirely — you end
      // up holding nothing, not a stray tile or a half-selection.
      if (press.autoSelected) {
        setSel([]);
        return;
      }
      // Tap-to-place: with tiles picked, tapping another set drops them there,
      // so a touch-only player never has to drag.
      if (from === "board" && sel.length > 0 && !sel.includes(id)) {
        if (refuseTile(id)) return;
        const zone = zoneAt(e.clientX, e.clientY);
        if (zone && applyPlace(sel, zone.target)) return;
        flashDeny(
          (e.target as HTMLElement).closest("[data-meld-id]")?.getAttribute("data-meld-id") ??
            undefined,
        );
        return;
      }
      toggleSel(id, from);
      return;
    }

    // Drop: anything that isn't a legal landing sends the tiles home.
    const zone = zoneAt(e.clientX, e.clientY);
    if (!zone || !applyPlace(drag.ids, zone.target)) {
      if (zone) flashDeny(zone.key.startsWith("meld:") ? zone.key.slice(5) : undefined);
      snapBack(drag.origin);
      return;
    }
    setGhost(null);
  };

  // ---- seats ----
  const turnId = pub.currentTurnPlayerId;
  const turnPlayer = pub.players.find((p) => p.playerId === turnId);
  const currentDisconnected = turnId != null && !turnPlayer?.connected;
  // Folded layouts hand these to the frame (column seats: a ✓ pin marks a done
  // first meld). Immersive layouts draw them in the rail below.
  const seatsFor = (shape: "col" | "row"): FrameSeat[] =>
    seatsFromRoom(roomState, currentPlayerId, (p) => {
      const seated = pub.players.find((x) => x.playerId === p.id);
      if (!seated) return { state: "out" };
      const first = seated.hasDoneInitialMeld;
      return {
        state: p.id === turnId ? "turn" : first && shape === "col" ? "done" : null,
        count:
          shape === "col"
            ? String(seated.handCount)
            : fmt(t("rummikub.seat.tiles"), { n: seated.handCount }),
        note: first && shape === "row" ? t("rummikub.seat.first") : null,
        offline: !seated.connected || p.connectionStatus !== "online",
      };
    });
  const railShape: "col" | "row" = band === "landscape" ? "col" : "row";

  // "Has this turn touched anything?" — compares the working board to the
  // server's. Covers both tiles played from hand and pure board rearrangement,
  // which is exactly what Undo has to be able to throw away.
  const boardSig = (melds: { tiles: { id: string }[] }[]): string =>
    melds.map((m) => m.tiles.map((x) => x.id).join("-")).join("_");
  const dirty = boardSig(stage.board) !== boardSig(pub.board);
  const canUndo = isMyTurn && dirty;

  // The one primary button. It is DRAW until the staged play is legal, then it
  // becomes a check that ends the turn. Same spot, one tap, never both.
  const canCommit = isMyTurn && commit.ok;
  const poolEmpty = pub.poolCount === 0;
  const mainDisabled = !isMyTurn || busy;
  const onMain = () => {
    if (mainDisabled) return;
    setBusy(true);
    if (canCommit) {
      sendAction(RUMMIKUB_ACTIONS.commit, toCommitPayload(stage));
      return;
    }
    // Drawing means "I'm playing nothing this turn": drop whatever was staged,
    // take one tile, turn over.
    resetAll();
    drawAskedRef.current = true;
    sendAction(RUMMIKUB_ACTIONS.draw);
  };

  // ---- status line: my next move, or why I can't move ----
  const urgent = isMyTurn && pub.turnDeadline != null && timeLeft > 0 && timeLeft <= 10;
  const reason = commit.ok ? null : commit.reason;
  const statusTitle =
    pub.phase !== "play"
      ? t("rummikub.status.ended")
      : !isMyTurn
        ? currentDisconnected
          ? fmt(t("rummikub.status.offline"), { name: nameOf(turnId ?? "") })
          : amSeatedNow
            ? fmt(t("rummikub.status.other"), { name: nameOf(turnId ?? "") })
            : fmt(t("rummikub.status.watch"), { name: nameOf(turnId ?? "") })
        : lockHint != null || reason === "lockedTouched"
          ? t("rummikub.status.locked")
          : dragIds.length > 0
            ? t("rummikub.status.dragging")
            : sel.length > 0
              ? fmt(t(zoomOpen ? "rummikub.status.zoomPick" : "rummikub.status.picked"), {
                  n: sel.length,
                })
              : urgent && !poolEmpty
                ? t("rummikub.status.urgent")
                : commit.ok
                  ? t("rummikub.status.ready")
                  : reason === "invalidMeld"
                    ? t("rummikub.status.invalid")
                    : reason === "initialLow"
                      ? fmt(t("rummikub.status.initialLow"), {
                          n: commit.ok ? 0 : (commit.points ?? 0),
                        })
                      : poolEmpty
                        ? t("rummikub.status.poolEmpty")
                        : !didInitial
                          ? t("rummikub.status.first")
                          : t("rummikub.status.idle");
  const status: FrameStatus = {
    title: statusTitle,
    timerUntil: pub.phase === "play" ? pub.turnDeadline : null,
    // Skipping a dropped seat is the frame's (room:skipTurn): it appears once
    // the room's grace has passed, the same as in every other game.
  };

  // what pressing the primary button costs — always under it (irreversible)
  const mainSub = !isMyTurn
    ? null
    : canCommit
      ? urgent
        ? t("rummikub.sub.urgent")
        : null
      : poolEmpty
        ? t("rummikub.sub.pass")
        : reason === "initialLow"
          ? t("rummikub.sub.initialLow")
          : dirty
            ? t("rummikub.sub.discard")
            : t("rummikub.sub.draw");

  // ---- early-end vote (frame chip + ⋯ menu) ----
  const amSeated = amSeatedNow;
  const voteOpen = pub.endVote != null;
  const iVoted =
    voteOpen && currentPlayerId != null && currentPlayerId in (pub.endVote?.votes ?? {});
  // Mirror the server's quorum: only CONNECTED players count, both sides.
  const connectedIds = pub.players.filter((p) => p.connected).map((p) => p.playerId);
  const menu: FrameMenuItem[] =
    amSeated && pub.phase === "play"
      ? [
          {
            id: "endVote",
            label: t("frame.menu.endVote"),
            icon: "flag",
            disabled: voteOpen || voteCooldown > 0,
            sub: voteOpen
              ? t("rummikub.vote.inProgress")
              : voteCooldown > 0
                ? fmt(t("frame.vote.cooldown"), { s: voteCooldown })
                : undefined,
            onSelect: () => sendAction(RUMMIKUB_ACTIONS.proposeEnd),
          },
        ]
      : [];
  const endVote = voteOpen
    ? {
        agree: connectedIds.filter((id) => pub.endVote!.votes[id] === true).length,
        connected: connectedIds.length,
        needed: Math.floor(connectedIds.length / 2) + 1,
        voted: iVoted,
        onVote: amSeated
          ? (agree: boolean) => sendAction(RUMMIKUB_ACTIONS.voteEnd, { agree })
          : undefined,
      }
    : null;

  // the two set examples sit right after the paragraph that defines groups and runs (p2)
  const ruleLines = gameRules(lang, "rummikub");
  const rules = {
    paragraphs: [
      ...ruleLines.slice(0, 2),
      <RulesExample
        key="ex-group"
        label={t("rummikub.rules.exGroup")}
        tiles={[ex("red", 7, 0), ex("blue", 7, 1), ex("black", 7, 2)]}
      />,
      <RulesExample
        key="ex-run"
        label={t("rummikub.rules.exRun")}
        tiles={[ex("orange", 5, 0), ex("orange", 6, 1), ex("orange", 7, 2)]}
      />,
      ...ruleLines.slice(2),
    ],
  };

  const shared = {
    ...frame,
    status,
    menu,
    endVote,
    rules,
    spectator: !amSeated,
    // tile has its own skip for a dropped player (a game action)
    hostWait: false,
    leaveNote: dirty ? t("rummikub.leaveNote") : undefined,
  };

  // ---- portrait phone: offer the rotation, never force it ----
  if (needsRotate && !rotateDismissed) {
    return (
      <GameFrame
        {...shared}
        className="scr--rummikub scr--rummikub-rotate"
        players={{ display: "none" }}
        stageBare
      >
        <div className="rk-rotate" role="alert">
          <div className="rk-rotate__art" aria-hidden="true">
            <i className="rk-rotate__phone" />
            <Icon name="replay" />
            <i className="rk-rotate__wide" />
          </div>
          <p className="rk-rotate__title">{t("rummikub.rotate")}</p>
          <Button kind="primary" size="lg" block onClick={() => setRotateDismissed(true)}>
            {t("rummikub.rotateContinue")}
          </Button>
        </div>
      </GameFrame>
    );
  }

  // ---- pieces ----
  const tileButton = (tile: Tile, from: "hand" | "board", joker?: JokerInfo) => (
    <button
      key={tile.id}
      type="button"
      className={cx("rk-tilebtn", from === "hand" && "rk-tilebtn--hand")}
      aria-label={tileName(tile)}
      aria-pressed={isMyTurn ? sel.includes(tile.id) : undefined}
      onPointerDown={(e) => onTilePointerDown(e, tile.id, from)}
      onPointerMove={onTilePointerMove}
      onPointerUp={(e) => onTilePointerUp(e, tile.id, from)}
      onClick={(e) => {
        if (e.detail === 0) onTileKeyActivate(tile.id, from);
      }}
    >
      <TileFace
        tile={tile}
        joker={joker}
        cls={cx(
          sel.includes(tile.id) && "is-sel",
          dragIds.includes(tile.id) && "is-dragging",
          pressedId === tile.id && "is-press",
        )}
      />
    </button>
  );

  const picking = sel.length > 0 && dragIds.length === 0;
  const meldNode = (m: StageMeld, wide?: number) => {
    const jokers = jokerInfo(m.tiles);
    const invalid = invalidIds.has(m.id);
    const staged = m.tiles.some((x) => playedSet.has(x.id));
    const locked = lockHint === m.id;
    return (
      <div
        key={m.id}
        data-drop="meld"
        data-meld-id={m.id}
        style={wide ? ({ "--rk-w": `${wide}px` } as React.CSSProperties) : undefined}
        className={cx(
          "rk-meld",
          invalid && "is-invalid",
          staged && !invalid && "is-staged",
          glowMelds.includes(m.id) && "is-glow",
          hover?.key === `meld:${m.id}` && (hover.ok ? "is-dropover" : "is-dropdeny"),
          denyMeld === m.id && "is-deny",
          // With tiles picked up, every set they may join is a tap target.
          picking && canDrop(sel, { zone: "meld", meldId: m.id }) && "is-droppable",
        )}
      >
        {m.tiles.map((tile) => tileButton(tile, "board", jokers[tile.id]))}
        {invalid || locked ? (
          <span className="rk-meld__tag">
            {t(invalid ? "rummikub.tag.invalid" : "rummikub.tag.locked")}
          </span>
        ) : null}
      </div>
    );
  };

  // Drop target for dragging, and also tappable: with tiles picked it lays them
  // down as a new set, so a touch-only player is never stuck.
  const newSlot = (big: boolean) =>
    isMyTurn ? (
      <button
        type="button"
        data-drop="new"
        aria-label={t("rummikub.dropHere")}
        className={cx(
          "rk-meld rk-meld--new",
          big && "rk-meld--first",
          hover?.key === "new" && (hover.ok ? "is-dropover" : "is-dropdeny"),
          sel.length > 0 && "is-droppable",
        )}
        onClick={() => {
          if (sel.length > 0) applyPlace(sel, { zone: "new" });
        }}
      >
        {big ? (
          <span className="rk-meld--new__label">
            {t(didInitial ? "rummikub.emptyBoard" : "rummikub.emptyFirst")}
          </span>
        ) : (
          <span className="rk-meld--new__label">{t("rummikub.newSet")}</span>
        )}
      </button>
    ) : null;

  const sorts = (
    <div className="rk-sorts" role="group" aria-label={t("rummikub.sort")}>
      <Button
        size="sm"
        aria-pressed={sortMode === "777"}
        className={cx("rk-sort", sortMode === "777" && "is-on")}
        onClick={() => setSortMode((m) => (m === "777" ? "none" : "777"))}
      >
        {t("rummikub.sort.number")}
      </Button>
      <Button
        size="sm"
        aria-pressed={sortMode === "789"}
        className={cx("rk-sort", sortMode === "789" && "is-on")}
        onClick={() => setSortMode((m) => (m === "789" ? "none" : "789"))}
      >
        {t("rummikub.sort.color")}
      </Button>
    </div>
  );
  const pool = <span className="rk-pool">{fmt(t("rummikub.pool"), { n: pub.poolCount })}</span>;
  const zoomButton = (
    <Button
      size="sm"
      icon="eye"
      aria-pressed={zoomOpen}
      className={cx("rk-zoombtn", zoomOpen && "is-on")}
      disabled={stage.board.length === 0}
      title={stage.board.length === 0 ? t("rummikub.emptyBoard") : undefined}
      onClick={() => setZoomOpen((open) => !open)}
    >
      {t("rummikub.zoom")}
    </Button>
  );
  const undoButton = (
    <Button
      size="sm"
      icon="replay"
      className="rk-undo"
      disabled={!canUndo}
      title={canUndo ? t("rummikub.reset") : t("rummikub.resetNone")}
      onClick={resetAll}
    >
      {t("rummikub.undo")}
    </Button>
  );
  const mainButton = (
    <div className="rk-maincol">
      <Button
        kind="primary"
        size="lg"
        icon={canCommit ? "check" : poolEmpty ? undefined : "plus"}
        className={cx("rk-main", canCommit && "is-commit")}
        disabled={mainDisabled}
        onClick={onMain}
      >
        {canCommit
          ? t("rummikub.endTurn")
          : poolEmpty
            ? `▶ ${t("rummikub.pass")}`
            : t("rummikub.draw")}
      </Button>
      {/* never empty-collapsing: the column keeps its height when the note goes */}
      <span className="rk-mainsub">{mainSub ?? " "}</span>
    </div>
  );

  // ---- zoom view ----
  // a short landscape phone gets slightly narrower zoom tiles so two sets share a page
  const zoomW = zoomBox.w > 0 && zoomBox.w < 430 ? 38 : ZOOM_W;
  const zoomWidth = Math.max(zoomW * 3, zoomBox.w);
  const zoomReserve = isMyTurn ? zoomW + ZOOM_GAP + 8 : 0;
  const zoomRows = Math.max(1, Math.floor((zoomBox.h + 8) / (zoomW * 1.364 + 8)));
  const pages = zoomPages(stage.board, zoomW, zoomWidth, zoomRows, zoomReserve);
  const pageIdx = Math.min(zoomPage, pages.length - 1);
  const page = pages[pageIdx] ?? [];
  const firstIdx = page.length > 0 ? stage.board.indexOf(page[0]!) + 1 : 0;
  const zoomShown = zoomOpen && stage.board.length > 0;
  const selTile = sel.length === 1 ? tileById(sel[0]!) : null;
  const zoomRoom = zoomWidth - zoomReserve - ZOOM_GAP;

  const board = (
    <div
      className={cx("rk-board", stage.board.length === 0 && "is-empty")}
      ref={boardRef}
      data-drop={isMyTurn ? "board" : undefined}
    >
      <div className="rk-board__inner">
        {stage.board.map((m) => meldNode(m))}
        {newSlot(stage.board.length === 0)}
        {stage.board.length === 0 && !isMyTurn ? (
          <div className="rk-board__empty">{t("rummikub.emptyBoard")}</div>
        ) : null}
      </div>
    </div>
  );

  const zoomView = zoomShown ? (
    <section className="rk-zoom" aria-label={t("rummikub.zoom")}>
      <header className="rk-zoom__head">
        <b className="rk-zoom__title">
          {fmt(t(page.length > 1 ? "rummikub.zoom.title" : "rummikub.zoom.titleOne"), {
            a: firstIdx,
            b: firstIdx + page.length - 1,
            n: stage.board.length,
          })}
        </b>
        <span className="rk-zoom__nav">
          <IconButton
            icon="chevron"
            className="rk-zoom__prev"
            label={t("rummikub.zoom.prev")}
            disabled={pageIdx <= 0}
            onClick={() => setZoomPage(pageIdx - 1)}
          />
          <IconButton
            icon="chevron"
            className="rk-zoom__next"
            label={t("rummikub.zoom.next")}
            disabled={pageIdx >= pages.length - 1}
            onClick={() => setZoomPage(pageIdx + 1)}
          />
          <IconButton
            icon="close"
            className="rk-zoom__close"
            label={t("action.close")}
            onClick={() => setZoomOpen(false)}
          />
        </span>
      </header>
      <div
        className="rk-zoom__body"
        ref={zoomRef}
        style={{ "--rk-w": `${zoomW}px` } as React.CSSProperties}
      >
        {page.map((m) =>
          meldNode(
            m,
            m.tiles.length * (zoomW + 2) > zoomRoom
              ? Math.max(20, Math.floor(zoomRoom / m.tiles.length) - 2)
              : undefined,
          ),
        )}
        {newSlot(false)}
      </div>
      <p className="rk-zoom__note">
        {isMyTurn
          ? selTile
            ? fmt(t("rummikub.zoom.one"), { tile: tileName(selTile) })
            : sel.length > 0
              ? fmt(t("rummikub.zoom.many"), { n: sel.length })
              : t("rummikub.zoom.hint")
          : " "}
      </p>
    </section>
  ) : null;

  const hand = (
    <div className="rk-hand">
      {immersive ? null : (
        <div className="rk-handbar">
          {pool}
          {sorts}
        </div>
      )}
      <div
        ref={rackRef}
        data-drop="hand"
        className={cx(
          "rk-rack",
          hover?.key === "hand" && (hover.ok ? "is-dropover" : "is-dropdeny"),
        )}
      >
        {sortedHand.map((tile) => tileButton(tile, "hand"))}
        {sortedHand.length === 0 ? <span className="rk-rack__empty">—</span> : null}
      </div>
    </div>
  );

  return (
    <GameFrame
      {...shared}
      className={cx(
        "scr--rummikub",
        immersive ? "rk-immersive" : "rk-folded",
        isMyTurn && "is-myturn",
        voteOpen && "has-vote",
      )}
      players={
        immersive
          ? { display: "stage", seats: seatsFor("row") }
          : { seats: seatsFor("col"), turnBased: true, order: pub.order }
      }
      stageBare
      privateZone={hand}
      privateCover={covered ? <HandCover label={t("rummikub.cover")} onOpen={uncover} /> : null}
      dock={
        <ActionDock>
          <div className="rk-acts">
            {immersive ? sorts : null}
            {undoButton}
            {immersive ? zoomButton : null}
            {immersive ? pool : null}
            {mainButton}
          </div>
        </ActionDock>
      }
    >
      <div className="rk-stage">
        {immersive ? (
          <TileRail
            seats={seatsFor(railShape)}
            shape={railShape}
            isHost={isHost}
            railRef={railRef}
          />
        ) : null}
        <div className="rk-table">
          {immersive ? null : <div className="rk-tablebar">{zoomButton}</div>}
          {board}
        </div>
        {zoomView}
      </div>

      {ghost ? (
        <div
          className={cx("rk-ghost", ghost.snapping && "is-snap", hover && !hover.ok && "is-deny")}
          style={{ left: ghost.x, top: ghost.y }}
        >
          {ghost.tiles.slice(0, 6).map((tile, i) => (
            <TileFace key={tile.id + i} tile={tile} cls="is-sel" />
          ))}
        </div>
      ) : null}
    </GameFrame>
  );
};

// insertion index in a meld from the pointer x position
const computeInsertIndex = (meldEl: HTMLElement, clientX: number): number => {
  const tiles = Array.from(meldEl.querySelectorAll(".rk-tilebtn"));
  for (let i = 0; i < tiles.length; i += 1) {
    const rect = tiles[i]!.getBoundingClientRect();
    if (clientX < rect.left + rect.width / 2) return i;
  }
  return tiles.length;
};

// Rules examples drawn with the real tile faces — "same number, different
// colours" is far easier to see than to read, especially for a first-timer.
const ex = (color: TileColor, num: number, i: number): Tile => ({
  id: `ex-${color}-${num}-${i}`,
  kind: "num",
  color,
  num,
});

const RulesExample = ({ label, tiles }: { label: string; tiles: Tile[] }) => (
  <div className="rk-ex">
    <span className="rk-ex__label">{label}</span>
    <span className="rk-ex__tiles">
      {tiles.map((tile) => (
        <TileFace key={tile.id} tile={tile} />
      ))}
    </span>
  </div>
);
