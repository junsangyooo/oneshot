import { useEffect, useState } from "react";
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
import { Button, Toggle } from "../../ui/kit";
import { ActionDock, GameFrame, useFrame, useSizeBand } from "../frame";
import { useActionPending } from "../frame/useGameAction";
import type { GameScreenProps } from "../manifest";
import {
  DuelActions,
  DuelPlayerBar,
  NameTitle,
  Offers,
  SpectatorCount,
  useDuelRequests,
  useGameAction,
  watcherCount,
} from "../duel/duel";
import { gomokuResultText, gomokuSeat } from "./results";
import { GomokuBoard, GomokuStone } from "./GomokuBoard";

const cx = (...parts: Array<string | false | null | undefined>): string => parts.filter(Boolean).join(" ");

const FINE_POINTER =
  typeof window !== "undefined" && (window.matchMedia?.("(hover: hover) and (pointer: fine)").matches ?? false);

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
  return (
    <DuelPlayerBar
      place={place}
      side={color}
      sideLabel={t(`gomoku.color.${color}`)}
      token={<GomokuStone color={color} />}
      roomState={roomState}
      playerId={gomokuSeat(pub, color)}
      isMe={isMe}
      turn={turn}
    >
      {children}
    </DuelPlayerBar>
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
  const linkLost = useRoomStore((s) => s.linkLost);
  const pub = roomState.activeGame?.publicState as GomokuPublicState | undefined;
  const myColor: GomokuColor | null =
    (privateState as GomokuPrivateState | null | undefined)?.color ??
    (currentPlayerId && pub?.blackId === currentPlayerId
      ? "black"
      : currentPlayerId && pub?.whiteId === currentPlayerId
        ? "white"
        : null);
  const [numbers, setNumbers] = useState(false);
  const [preview, setPreview] = useState<GomokuPoint | null>(null);
  // my stone, shown at once until the server answers it (ack / refusal / silence)
  const [held, setHeld] = useState<(GomokuPoint & { turnNumber: number; id: string }) | null>(null);
  const heldLive = useActionPending(held?.id ?? null);

  const turnNumber = pub?.turnNumber ?? 0;
  const ended = !pub || pub.phase === "ended";
  const myTurn = !ended && !!myColor && pub.turn === myColor;
  // a new turn (or a refusal) clears whatever I was holding
  useEffect(() => {
    setPreview(null);
  }, [turnNumber, myTurn]);
  const pending = held && heldLive && held.turnNumber === turnNumber ? held : null;

  // the move clock running out is the room clock's to end (nothing is sent
  // from here; the timer chip in the status line ticks on its own)
  const deadline = !ended ? (pub?.turnDeadline ?? null) : null;

  const nameOf = (color: GomokuColor): string => {
    const id = pub ? gomokuSeat(pub, color) : null;
    return (id && roomState.players[id]?.nickname) || t(`gomoku.color.${color}`);
  };
  // takeback · draw (menu / side panel) and the offer chips, and the claim when the opponent is gone
  const { menu: actions, offers } = useDuelRequests({
    pub,
    myColor,
    opponentOf: gomokuOpponent,
    ended,
    actions: GOMOKU_ACTIONS,
    claimAfterMs: pub?.claimAfterMs ?? null,
    nameOf,
  });

  const frame = { gameId: "gomoku" as const, roomState, currentPlayerId };
  if (!pub) return <GameFrame {...frame} className="scr--gomoku" status={{ title: "" }} loading />;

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
    const id = act(GOMOKU_ACTIONS.place, point);
    if (id) setHeld({ ...point, turnNumber, id });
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
        timerUntil: deadline,
        end: <SpectatorCount count={watcherCount(roomState, [pub.blackId, pub.whiteId])} />,
      }}
      players={{ display: "none" }}
      stageBare
      spectator={!myColor}
      menu={band === "wide" ? [] : actions}
      leaveNote={playing ? t("duel.leave.note") : undefined}
      // 기권 = the room's forfeit (room:forfeit → this game's resignation)
      forfeit={{
        available: playing,
        inMenu: band !== "wide",
        label: t("duel.resign"),
        title: t("duel.resign.title"),
        body: t("duel.resign.body"),
        confirmLabel: t("duel.resign"),
        cancelLabel: t("duel.cancel"),
      }}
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
        {band === "wide" ? <DuelActions items={actions} /> : null}
      </div>
    </GameFrame>
  );
};
