import { useEffect, useRef, useState } from "react";
import type { ReactElement } from "react";
import type {
  GomokuColor,
  GomokuPoint,
  GomokuPrivateState,
  GomokuPublicState,
  PartyRoomState,
} from "@oneshot/shared";
import { GOMOKU_ACTIONS, gomokuForbiddenReason, gomokuOpponent } from "@oneshot/shared";
import { useRoomStore } from "../../app/useRoomStore";
import { fmt, useT } from "../../i18n";
import { Avatar, Button, Chip, Toggle } from "../../ui/kit";
import { ActionDock, GameFrame, useFrame, useSizeBand } from "../frame";
import type { FrameMenuItem } from "../frame";
import { useLockRelease } from "../frame/useLockRelease";
import type { GameScreenProps } from "../registry";
import {
  ClaimChip,
  NameTitle,
  OfferChip,
  Offers,
  ResignConfirm,
  SpectatorCount,
  useGameAction,
  useNow,
  useOfferAnswers,
  useServerSkew,
  watcherCount,
} from "../chess/duel";
import { GomokuBoard, GomokuStone } from "./GomokuBoard";

const cx = (...parts: Array<string | false | null | undefined>): string => parts.filter(Boolean).join(" ");

const FINE_POINTER =
  typeof window !== "undefined" && (window.matchMedia?.("(hover: hover) and (pointer: fine)").matches ?? false);

export const gomokuSeat = (pub: GomokuPublicState, color: GomokuColor): string | null =>
  color === "black" ? pub.blackId : pub.whiteId;

export const gomokuResultText = (
  t: (key: string) => string,
  pub: GomokuPublicState,
  roomState: PartyRoomState,
): { headline: string; reason: string } => {
  const result = pub.result;
  if (!result) return { headline: "", reason: "" };
  const reason = t(`gomoku.reason.${result.reason}`);
  if (!result.winner) return { headline: t("duel.draw"), reason };
  const id = gomokuSeat(pub, result.winner);
  const name = (id && roomState.players[id]?.nickname) || t(`gomoku.color.${result.winner}`);
  return { headline: fmt(t("duel.wins"), { name }), reason };
};

const PlayerBar = ({
  place,
  color,
  roomState,
  pub,
  isMe,
  turn,
  children,
}: {
  place: "top" | "bottom";
  color: GomokuColor;
  roomState: PartyRoomState;
  pub: GomokuPublicState;
  isMe: boolean;
  turn: boolean;
  children?: ReactElement | null;
}) => {
  const t = useT();
  const id = gomokuSeat(pub, color);
  const player = id ? roomState.players[id] : null;
  const offline = !!player && player.connectionStatus !== "online";
  return (
    <div className={cx("du-bar", `du-bar--${place}`, turn && "is-turn", isMe && "is-me")} data-color={color}>
      <Avatar avatarKey={player?.avatarKey} size="sm" empty={!player} />
      <div className="du-bar__id">
        <span className="du-bar__who">
          <span className="du-bar__side" title={t(`gomoku.color.${color}`)}>
            <GomokuStone color={color} />
          </span>
          {isMe ? <Chip kind="me">{t("seat.me")}</Chip> : null}
          <span className="du-bar__name">{player?.nickname ?? t("duel.seat.empty")}</span>
          {offline ? <span className="du-bar__off">{t("frame.seat.offline")}</span> : null}
        </span>
      </div>
      {children}
    </div>
  );
};

/* the confirm buttons, drawn in the stage on a landscape phone (the frame's
   own dock column would squeeze the board) */
const StageDock = ({ children }: { children: ReactElement }) => {
  const { locked } = useFrame();
  return (
    <div className={cx("go-stagedock", locked && "is-locked")} {...(locked ? { inert: true } : {})}>
      {children}
    </div>
  );
};

/* =========================================================
   Gomoku (오목). Two seats; everyone else watches.
   Also draws the final board in the room's results phase
   (`onShowResult` is passed then).
   ========================================================= */
export const GomokuGameScreen = ({
  roomState,
  privateState,
  currentPlayerId,
  onShowResult,
}: GameScreenProps & { onShowResult?: () => void }) => {
  const t = useT();
  const act = useGameAction();
  const band = useSizeBand();
  const errorSeq = useRoomStore((s) => s.errorSeq);
  const linkLost = useRoomStore((s) => s.linkLost);
  const skew = useServerSkew(roomState.updatedAt);
  const pub = roomState.activeGame?.publicState as GomokuPublicState | undefined;
  const myColor: GomokuColor | null =
    (privateState as GomokuPrivateState | null | undefined)?.color ??
    (currentPlayerId && pub?.blackId === currentPlayerId
      ? "black"
      : currentPlayerId && pub?.whiteId === currentPlayerId
        ? "white"
        : null);
  const [resignOpen, setResignOpen] = useState(false);
  const [numbers, setNumbers] = useState(false);
  const [preview, setPreview] = useState<GomokuPoint | null>(null);
  const [pending, setPending] = useState<(GomokuPoint & { turnNumber: number; errorSeq: number }) | null>(null);

  const turnNumber = pub?.turnNumber ?? 0;
  const ended = !pub || pub.phase === "ended";
  const myTurn = !ended && !!myColor && pub.turn === myColor;
  // a new turn (or a refusal) clears whatever I was holding
  useEffect(() => {
    setPreview(null);
  }, [turnNumber, myTurn]);
  useEffect(() => {
    setPending((current) =>
      current && (current.turnNumber !== turnNumber || current.errorSeq !== errorSeq) ? null : current,
    );
  }, [turnNumber, errorSeq]);
  // a stone the server never answered (lost message) must not freeze the board
  useLockRelease(pending !== null, () => setPending(null));

  // the move clock I can see ran out: tell the server (it checks its own deadline)
  const deadline = !ended ? (pub?.turnDeadline ?? null) : null;
  const now = useNow(deadline !== null, 250) - skew;
  const expired = deadline !== null && now >= deadline;
  const reportedAt = useRef(0);
  useEffect(() => {
    if (!expired || linkLost) return;
    if (Date.now() - reportedAt.current < 1500) return;
    reportedAt.current = Date.now();
    act(GOMOKU_ACTIONS.timeout, { turnNumber });
  }, [expired, linkLost, act, turnNumber, now]);

  const withdrew = useOfferAnswers({
    takebackMine: !!myColor && pub?.takebackRequest?.from === myColor,
    drawMine: !!myColor && pub?.drawOffer?.from === myColor,
    plies: pub?.moves.length ?? 0,
    ended,
  });

  const frame = { gameId: "gomoku" as const, roomState, currentPlayerId };
  if (!pub) return <GameFrame {...frame} className="scr--gomoku" status={{ title: "" }} loading />;

  const nameOf = (color: GomokuColor): string => {
    const id = gomokuSeat(pub, color);
    return (id && roomState.players[id]?.nickname) || t(`gomoku.color.${color}`);
  };
  const opp = myColor ? gomokuOpponent(myColor) : null;
  const bottom: GomokuColor = myColor ?? "black";
  const top = gomokuOpponent(bottom);
  const playing = !!myColor && !ended;
  const canPlace = myTurn && !pending && !linkLost;
  const direct = band === "wide" && FINE_POINTER;

  const banReason =
    preview && pub.forbidden.some((p) => p.x === preview.x && p.y === preview.y)
      ? (gomokuForbiddenReason(pub.board, preview.x, preview.y) ?? "double-three")
      : null;

  const place = (point: GomokuPoint) => {
    if (!canPlace) return;
    setPreview(null);
    setPending({ ...point, turnNumber, errorSeq });
    act(GOMOKU_ACTIONS.place, point);
  };

  /* status */
  const result = gomokuResultText(t, pub, roomState);
  // a long nickname is shortened, the reason / "차례" never is
  const winnerColor = pub.result?.winner ?? null;
  const title = ended
    ? winnerColor
      ? <NameTitle template={t("duel.wins")} name={nameOf(winnerColor)} rest={` · ${result.reason}`} />
      : `${result.headline} · ${result.reason}`
    : !myTurn
      ? <NameTitle template={t("duel.turn.other")} name={nameOf(pub.turn)} />
      : banReason
        ? fmt(t("gomoku.banned.status"), { reason: t(`gomoku.banned.${banReason}`) })
        : preview || direct
          ? t("duel.turn.mine")
          : t("gomoku.turn.pick");

  /* requests */
  const iMoved = !!myColor && pub.moves.some((m) => m.color === myColor);
  const asked = (kind: "takeback" | "draw") => !!myColor && !!pub.asked?.[kind].includes(myColor);
  const takebackWhy = !iMoved
    ? t("duel.takeback.none")
    : pub.takebackRequest
      ? t("duel.waiting")
      : asked("takeback")
        ? t("duel.afterMove")
        : null;
  const drawWhy = pub.drawOffer ? t("duel.waiting") : asked("draw") ? t("duel.afterMove") : null;
  const actions: FrameMenuItem[] = playing
    ? [
        {
          id: "takeback",
          label: t("duel.takeback"),
          icon: "replay",
          disabled: takebackWhy !== null,
          sub: takebackWhy ?? undefined,
          onSelect: () => act(GOMOKU_ACTIONS.requestTakeback),
        },
        {
          id: "draw",
          label: t("duel.draw.offer"),
          icon: "minus",
          disabled: drawWhy !== null,
          sub: drawWhy ?? undefined,
          onSelect: () => act(GOMOKU_ACTIONS.offerDraw),
        },
        { id: "resign", label: t("duel.resign"), icon: "close", danger: true, onSelect: () => setResignOpen(true) },
      ]
    : [];

  const offers: ReactElement[] = [];
  if (!ended && pub.drawOffer) {
    const from = pub.drawOffer.from;
    offers.push(
      from === myColor ? (
        <OfferChip
          key="draw"
          kind="draw"
          text={t("duel.draw.sent")}
          onCancel={() => {
            withdrew("draw");
            act(GOMOKU_ACTIONS.declineDraw);
          }}
        />
      ) : (
        <OfferChip
          key="draw"
          kind="draw"
          text={fmt(t("duel.draw.from"), { name: nameOf(from) })}
          onAccept={myColor ? () => act(GOMOKU_ACTIONS.acceptDraw) : undefined}
          onDecline={myColor ? () => act(GOMOKU_ACTIONS.declineDraw) : undefined}
        />
      ),
    );
  }
  if (!ended && pub.takebackRequest) {
    const from = pub.takebackRequest.from;
    offers.push(
      from === myColor ? (
        <OfferChip
          key="takeback"
          kind="takeback"
          text={t("duel.takeback.sent")}
          onCancel={() => {
            withdrew("takeback");
            act(GOMOKU_ACTIONS.declineTakeback);
          }}
        />
      ) : (
        <OfferChip
          key="takeback"
          kind="takeback"
          text={fmt(t("duel.takeback.from"), { name: nameOf(from) })}
          onAccept={myColor ? () => act(GOMOKU_ACTIONS.acceptTakeback) : undefined}
          onDecline={myColor ? () => act(GOMOKU_ACTIONS.declineTakeback) : undefined}
        />
      ),
    );
  }
  const oppGoneSince = opp ? pub.disconnectedSince[opp] : null;
  if (playing && opp && oppGoneSince !== null) {
    offers.push(
      <ClaimChip
        key="claim"
        name={nameOf(opp)}
        since={oppGoneSince + skew}
        afterMs={pub.claimAfterMs}
        onClaim={() => act(GOMOKU_ACTIONS.claimWin)}
      />,
    );
  }

  /* confirm buttons: tap a point, then 두기. Not used when a click places directly. */
  const confirm =
    playing && !direct ? (
      <ActionDock>
        {preview ? (
          <Button size="lg" className="go-cancel" onClick={() => setPreview(null)}>
            {t("duel.cancel")}
          </Button>
        ) : null}
        <Button
          kind="primary"
          size="lg"
          className="go-place"
          disabled={!preview || !!banReason || !canPlace}
          onClick={() => preview && place(preview)}
        >
          {t("gomoku.place")}
        </Button>
      </ActionDock>
    ) : null;
  const toResult = onShowResult ? (
    <ActionDock>
      <Button kind="primary" size="lg" className="du-toresult" onClick={onShowResult}>
        {t("duel.showResult")}
      </Button>
    </ActionDock>
  ) : null;
  const dock = toResult ?? confirm;
  const dockInStage = band === "landscape";

  const numberToggle = (
    <Toggle
      label={t("gomoku.numbers")}
      checked={numbers}
      onChange={setNumbers}
      onLabel={t("gomoku.numbers.short")}
      offLabel={t("gomoku.numbers.short")}
    />
  );

  return (
    <GameFrame
      {...frame}
      className={cx("scr--gomoku du-play", banReason && "is-bad", ended && "is-ended")}
      status={{
        title,
        timerUntil: deadline !== null ? deadline + skew : null,
        end: <SpectatorCount count={watcherCount(roomState, [pub.blackId, pub.whiteId])} />,
      }}
      players={{ display: "none" }}
      stageBare
      spectator={!myColor}
      menu={band === "wide" ? [] : actions}
      leaveNote={playing ? t("duel.leave.note") : undefined}
      dock={dockInStage ? null : dock}
    >
      <div className="du-stage go-stage" data-turn={pub.turn} data-moves={pub.moves.length} data-rule={pub.rule}>
        <PlayerBar
          place="top"
          color={top}
          roomState={roomState}
          pub={pub}
          isMe={myColor === top}
          turn={!ended && pub.turn === top}
        />
        <div className="du-boardwrap">
          <div className="du-boardfit">
            <GomokuBoard
              board={pub.board}
              moves={pub.moves}
              myColor={myColor}
              canPlace={canPlace}
              direct={direct}
              preview={preview}
              previewBad={!!banReason}
              forbidden={pub.forbidden}
              pending={pending}
              winLine={pub.winLine}
              showNumbers={numbers}
              onPick={setPreview}
              onPlace={place}
            />
          </div>
        </div>
        {dockInStage && dock ? <StageDock>{dock}</StageDock> : null}
        <PlayerBar
          place="bottom"
          color={bottom}
          roomState={roomState}
          pub={pub}
          isMe={myColor === bottom}
          turn={!ended && pub.turn === bottom}
        >
          {numberToggle}
        </PlayerBar>
        {/* under the board: an offer arriving mid-game must not move the points */}
        {offers.length > 0 ? <Offers>{offers}</Offers> : null}
        {band === "wide" && actions.length > 0 ? (
          <div className="du-actions">
            {actions.map((item) => (
              <Button
                key={item.id}
                className="du-actions__btn"
                data-item={item.id}
                disabled={item.disabled || linkLost}
                title={item.sub}
                onClick={item.onSelect}
              >
                {item.label}
                {item.sub ? <small className="du-actions__why">{item.sub}</small> : null}
              </Button>
            ))}
          </div>
        ) : null}
      </div>
      <ResignConfirm open={resignOpen} onClose={() => setResignOpen(false)} onConfirm={() => act(GOMOKU_ACTIONS.resign)} />
    </GameFrame>
  );
};
