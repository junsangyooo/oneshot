import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";
import type {
  ChessColor,
  ChessMoveRecord,
  ChessPiece,
  ChessPieceType,
  ChessPrivateState,
  ChessPromotion,
  ChessPublicState,
  ChessSquare,
  PartyRoomState,
} from "@oneshot/shared";
import {
  CHESS_ACTIONS,
  CHESS_CLAIM_AFTER_MS,
  chessOpponent,
  chessPieceMap,
  parseChessFen,
  playChessMove,
} from "@oneshot/shared";
import { useRoomStore } from "../../app/useRoomStore";
import { fmt, useT } from "../../i18n";
import { Avatar, Button, Chip, Sheet } from "../../ui/kit";
import { ActionDock, GameFrame, useSizeBand } from "../frame";
import type { FrameMenuItem } from "../frame";
import { useLockRelease } from "../frame/useLockRelease";
import type { GameScreenProps } from "../registry";
import { ChessBoard } from "./ChessBoard";
import { ChessPieceArt } from "./ChessPieces";
import {
  ClaimChip,
  NameTitle,
  OfferChip,
  Offers,
  ResignConfirm,
  SpectatorCount,
  formatClock,
  useGameAction,
  useNow,
  useOfferAnswers,
  useServerSkew,
  watcherCount,
} from "./duel";

const cx = (...parts: Array<string | false | null | undefined>): string => parts.filter(Boolean).join(" ");

const VALUE: Record<ChessPieceType, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const TAKEN_ORDER: ChessPieceType[] = ["q", "r", "b", "n", "p"];
const URGENT_MS = 30_000;
const STRIP_PLIES = 10;

const chessMaterial = (pieces: Record<ChessSquare, ChessPiece>): Record<ChessColor, number> => {
  const sum = { w: 0, b: 0 };
  for (const piece of Object.values(pieces)) sum[piece.color] += VALUE[piece.type];
  return sum;
};

export const chessResultText = (
  t: (key: string) => string,
  pub: ChessPublicState,
  roomState: PartyRoomState,
): { headline: string; reason: string } => {
  const result = pub.result;
  if (!result) return { headline: "", reason: "" };
  const reason = t(`chess.reason.${result.reason}`);
  if (!result.winner) return { headline: t("duel.draw"), reason };
  const id = pub.players[result.winner];
  const name = (id && roomState.players[id]?.nickname) || t(`chess.color.${result.winner}`);
  return { headline: fmt(t("duel.wins"), { name }), reason };
};

/* ---------- player bar: who, what they took, their clock ---------- */
const PlayerBar = ({
  place,
  color,
  roomState,
  pub,
  isMe,
  turn,
  lead,
  clockMs,
}: {
  place: "top" | "bottom";
  color: ChessColor;
  roomState: PartyRoomState;
  pub: ChessPublicState;
  isMe: boolean;
  turn: boolean;
  /** material this side is ahead by (0 = not ahead) */
  lead: number;
  clockMs: number | null;
}) => {
  const t = useT();
  const id = pub.players[color];
  const player = id ? roomState.players[id] : null;
  const offline = !!player && player.connectionStatus !== "online";
  const taken = [...pub.capturedBy[color]].sort((a, b) => TAKEN_ORDER.indexOf(a) - TAKEN_ORDER.indexOf(b));
  const other = chessOpponent(color);
  return (
    <div className={cx("du-bar", `du-bar--${place}`, turn && "is-turn", isMe && "is-me")} data-color={color}>
      <Avatar avatarKey={player?.avatarKey} size="sm" empty={!player} />
      <div className="du-bar__id">
        <span className="du-bar__who">
          <span className="du-bar__side" title={t(`chess.color.${color}`)}>
            <ChessPieceArt color={color} type="k" />
          </span>
          {isMe ? <Chip kind="me">{t("seat.me")}</Chip> : null}
          <span className="du-bar__name">{player?.nickname ?? t("duel.seat.empty")}</span>
          {offline ? <span className="du-bar__off">{t("frame.seat.offline")}</span> : null}
        </span>
        {taken.length > 0 || lead > 0 ? (
          <span className="du-bar__taken" aria-label={fmt(t("chess.taken"), { n: taken.length })}>
            {taken.map((type, i) => (
              <ChessPieceArt key={i} color={other} type={type} />
            ))}
            {lead > 0 ? <b className="du-bar__lead">+{lead}</b> : null}
          </span>
        ) : null}
      </div>
      {clockMs !== null ? (
        <span
          className={cx("ch-clock", turn && "is-run", clockMs <= URGENT_MS && "is-urgent")}
          data-clock={color}
          role="timer"
        >
          {formatClock(clockMs)}
        </span>
      ) : null}
    </div>
  );
};

/* ---------- move list ---------- */
const MoveTable = ({ moves }: { moves: ChessMoveRecord[] }) => {
  const rows: Array<[ChessMoveRecord, ChessMoveRecord | undefined]> = [];
  for (let i = 0; i < moves.length; i += 2) rows.push([moves[i]!, moves[i + 1]]);
  return (
    <ol className="ch-movetable">
      {rows.map(([white, black], i) => (
        <li key={i} className="ch-movetable__row">
          <span className="ch-movetable__n">{i + 1}.</span>
          <span className={cx("ch-movetable__san", i * 2 === moves.length - 1 && "is-last")}>{white.san}</span>
          <span className={cx("ch-movetable__san", !!black && i * 2 + 1 === moves.length - 1 && "is-last")}>
            {black?.san ?? ""}
          </span>
        </li>
      ))}
    </ol>
  );
};

const MovePanel = ({ moves }: { moves: ChessMoveRecord[] }) => {
  const t = useT();
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    if (el) el.scrollTop = el.scrollHeight;
  }, [el, moves.length]);
  return (
    <div ref={setEl} className="ch-moves ch-moves--panel" role="log" aria-label={t("chess.moves")} tabIndex={0}>
      {moves.length > 0 ? <MoveTable moves={moves} /> : <span className="ch-moves__empty">{t("chess.moves")}</span>}
    </div>
  );
};

const MoveStrip = ({ moves }: { moves: ChessMoveRecord[] }) => {
  const t = useT();
  const [open, setOpen] = useState(false);
  const from = Math.max(0, moves.length - STRIP_PLIES);
  // newest first in the DOM: the row is laid out right-to-left and wraps, so
  // whatever does not fit (the oldest plies) drops onto a hidden second line
  const tail = moves.slice(from).map((move, i) => ({ move, ply: from + i })).reverse();
  return (
    <>
      <div className="ch-moves ch-moves--strip">
        <span className="ch-moves__tail" role="log" aria-label={t("chess.moves")}>
          {tail.length === 0 ? <span className="ch-moves__empty">{t("chess.moves")}</span> : null}
          {tail.map(({ move, ply }) => (
            <span key={ply} className="ch-moves__ply">
              {ply % 2 === 0 ? <span className="ch-moves__n">{ply / 2 + 1}.</span> : null}
              <span className={cx("ch-moves__san", ply === moves.length - 1 && "is-last")}>{move.san}</span>
            </span>
          ))}
        </span>
        <button type="button" className="ch-moves__all" disabled={moves.length === 0} onClick={() => setOpen(true)}>
          {t("chess.moves.all")}
        </button>
      </div>
      <Sheet open={open} onClose={() => setOpen(false)} title={t("chess.moves")} className="ch-movesheet">
        <MoveTable moves={moves} />
      </Sheet>
    </>
  );
};

/* =========================================================
   Chess. Two seats; everyone else watches the same board.
   Also draws the final position in the room's results phase
   (`onShowResult` is passed then).
   ========================================================= */
export const ChessGameScreen = ({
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
  const pub = roomState.activeGame?.publicState as ChessPublicState | undefined;
  // seats are public, so my colour does not depend on the private channel (results phase, reconnect)
  const myColor: ChessColor | null =
    (privateState as ChessPrivateState | null | undefined)?.color ??
    (currentPlayerId && pub?.players.w === currentPlayerId
      ? "w"
      : currentPlayerId && pub?.players.b === currentPlayerId
        ? "b"
        : null);
  const [resignOpen, setResignOpen] = useState(false);

  /* my move, shown at once; dropped when the server answers (new fen) or refuses (errorSeq) */
  const [pending, setPending] = useState<{
    baseFen: string;
    errorSeq: number;
    pieces: Record<ChessSquare, ChessPiece>;
    last: { from: ChessSquare; to: ChessSquare };
  } | null>(null);
  const fen = pub?.fen ?? "";
  useEffect(() => {
    setPending((current) => (current && (current.baseFen !== fen || current.errorSeq !== errorSeq) ? null : current));
  }, [fen, errorSeq]);
  // A move the server never answered (lost on a dropped link) would keep the
  // board locked on my optimistic position: back to the server's on reconnect
  // and after a few seconds.
  useLockRelease(pending !== null, () => setPending(null));

  const position = useMemo(() => (fen ? parseChessFen(fen) : null), [fen]);
  const ended = !pub || pub.phase === "ended";
  const clocks = pub?.clocks ?? null;
  const running = !ended && clocks?.running ? clocks.running : null;
  const now = useNow(running !== null, 200) - skew;
  const liveMs = (color: ChessColor): number | null => {
    if (!clocks) return null;
    const spent = running === color && clocks.runningSince !== null ? Math.max(0, now - clocks.runningSince) : 0;
    return Math.max(0, clocks.remainingMs[color] - spent);
  };

  // a clock I can see has run out: tell the server (it checks its own clock)
  const runningLeft = running ? liveMs(running) : null;
  const flaggedAt = useRef(0);
  useEffect(() => {
    if (runningLeft === null || runningLeft > 0 || linkLost) return;
    if (Date.now() - flaggedAt.current < 1500) return;
    flaggedAt.current = Date.now();
    act(CHESS_ACTIONS.flag);
  }, [runningLeft, linkLost, act, now]);

  const withdrew = useOfferAnswers({
    takebackMine: !!myColor && pub?.takebackRequest?.by === myColor,
    drawMine: !!myColor && pub?.drawOffer === myColor,
    plies: pub?.moves.length ?? 0,
    ended,
  });

  const frame = { gameId: "chess" as const, roomState, currentPlayerId };
  if (!pub) return <GameFrame {...frame} className="scr--chess" status={{ title: "" }} loading />;

  const nameOf = (color: ChessColor): string => {
    const id = pub.players[color];
    return (id && roomState.players[id]?.nickname) || t(`chess.color.${color}`);
  };
  const opp = myColor ? chessOpponent(myColor) : null;
  const bottom: ChessColor = myColor ?? "w";
  const top = chessOpponent(bottom);
  const myTurn = !ended && myColor === pub.turn;
  const canMove = myTurn && !pending && !linkLost;
  const material = chessMaterial(pub.pieces);
  const lead = (color: ChessColor) => Math.max(0, material[color] - material[chessOpponent(color)]);

  const move = (from: ChessSquare, to: ChessSquare, promotion: ChessPromotion | null) => {
    if (!position) return;
    const played = playChessMove(position, { from, to, promotion });
    if (!played) return;
    setPending({ baseFen: fen, errorSeq, pieces: chessPieceMap(played.position), last: { from, to } });
    act(CHESS_ACTIONS.move, promotion ? { from, to, promotion } : { from, to });
  };

  /* status */
  const result = chessResultText(t, pub, roomState);
  const check = !ended && pub.inCheck;
  // a long nickname is shortened, the reason / "차례" never is
  const winnerColor = pub.result?.winner ?? null;
  const title = ended ? (
    winnerColor ? (
      <NameTitle template={t("duel.wins")} name={nameOf(winnerColor)} rest={` · ${result.reason}`} />
    ) : (
      `${result.headline} · ${result.reason}`
    )
  ) : myTurn ? (
    `${check ? `${t("chess.check")} · ` : ""}${t("duel.turn.mine")}`
  ) : (
    <NameTitle template={`${check ? `${t("chess.check")} · ` : ""}${t("duel.turn.other")}`} name={nameOf(pub.turn)} />
  );

  /* requests */
  const iMoved = !!myColor && pub.moves.some((m) => m.color === myColor);
  const takebackBusy = pub.takebackRequest !== null;
  const drawMine = !!myColor && pub.drawOffer === myColor;
  const asked = (kind: "takeback" | "draw") => !!myColor && !!pub.asked?.[kind].includes(myColor);
  const takebackWhy = !iMoved
    ? t("duel.takeback.none")
    : takebackBusy
      ? t("duel.waiting")
      : asked("takeback")
        ? t("duel.afterMove")
        : null;
  const drawWhy = drawMine ? t("duel.waiting") : asked("draw") ? t("duel.afterMove") : null;
  const playing = !!myColor && !ended;
  const actions: FrameMenuItem[] = playing
    ? [
        {
          id: "takeback",
          label: t("duel.takeback"),
          icon: "replay",
          disabled: takebackWhy !== null,
          sub: takebackWhy ?? undefined,
          onSelect: () => act(CHESS_ACTIONS.requestTakeback),
        },
        {
          id: "draw",
          label: t("duel.draw.offer"),
          icon: "minus",
          disabled: drawWhy !== null,
          sub: drawWhy ?? undefined,
          onSelect: () => act(CHESS_ACTIONS.offerDraw),
        },
        { id: "resign", label: t("duel.resign"), icon: "close", danger: true, onSelect: () => setResignOpen(true) },
      ]
    : [];

  const offers: ReactElement[] = [];
  if (!ended && pub.drawOffer) {
    const from = pub.drawOffer;
    offers.push(
      from === myColor ? (
        <OfferChip
          key="draw"
          kind="draw"
          text={t("duel.draw.sent")}
          onCancel={() => {
            withdrew("draw");
            act(CHESS_ACTIONS.declineDraw);
          }}
        />
      ) : (
        <OfferChip
          key="draw"
          kind="draw"
          text={fmt(t("duel.draw.from"), { name: nameOf(from) })}
          onAccept={myColor ? () => act(CHESS_ACTIONS.acceptDraw) : undefined}
          onDecline={myColor ? () => act(CHESS_ACTIONS.declineDraw) : undefined}
        />
      ),
    );
  }
  if (!ended && pub.takebackRequest) {
    const from = pub.takebackRequest.by;
    offers.push(
      from === myColor ? (
        <OfferChip
          key="takeback"
          kind="takeback"
          text={t("duel.takeback.sent")}
          onCancel={() => {
            withdrew("takeback");
            act(CHESS_ACTIONS.declineTakeback);
          }}
        />
      ) : (
        <OfferChip
          key="takeback"
          kind="takeback"
          text={fmt(t("duel.takeback.from"), { name: nameOf(from) })}
          onAccept={myColor ? () => act(CHESS_ACTIONS.acceptTakeback) : undefined}
          onDecline={myColor ? () => act(CHESS_ACTIONS.declineTakeback) : undefined}
        />
      ),
    );
  }
  const oppGoneSince = opp ? pub.disconnectedSince[opp] : null;
  if (playing && opp && !clocks && oppGoneSince !== null) {
    offers.push(
      <ClaimChip
        key="claim"
        name={nameOf(opp)}
        since={oppGoneSince + skew}
        afterMs={CHESS_CLAIM_AFTER_MS}
        onClaim={() => act(CHESS_ACTIONS.claimWin)}
      />,
    );
  }

  const bar = (place: "top" | "bottom", color: ChessColor) => (
    <PlayerBar
      place={place}
      color={color}
      roomState={roomState}
      pub={pub}
      isMe={myColor === color}
      turn={!ended && pub.turn === color}
      lead={lead(color)}
      clockMs={liveMs(color)}
    />
  );
  const panel = band === "wide" || band === "tablet";
  /* On a landscape phone the frame's dock column would squeeze the bars under
     the board, so the button sits in the stage beside it (like gomoku's). */
  const toResult = onShowResult ? (
    <ActionDock>
      <Button kind="primary" size="lg" className="du-toresult" onClick={onShowResult}>
        {t("duel.showResult")}
      </Button>
    </ActionDock>
  ) : null;

  return (
    <GameFrame
      {...frame}
      className={cx("scr--chess du-play", check && "is-check", ended && "is-ended")}
      status={{
        title,
        end: <SpectatorCount count={watcherCount(roomState, [pub.players.w, pub.players.b])} />,
      }}
      players={{ display: "none" }}
      stageBare
      spectator={!myColor}
      menu={band === "wide" ? [] : actions}
      leaveNote={playing ? t("duel.leave.note") : undefined}
      dock={band === "landscape" ? null : toResult}
    >
      <div className="du-stage" data-turn={pub.turn} data-plies={pub.moves.length}>
        {bar("top", top)}
        <div className="du-boardwrap">
          <div className="du-boardfit">
            <ChessBoard
              pieces={pending?.pieces ?? pub.pieces}
              position={position}
              flipped={bottom === "b"}
              myColor={myColor}
              canMove={canMove}
              lastMove={pending?.last ?? pub.lastMove}
              // a game that ended some other way (time, resignation) leaves no check to answer
              checkSquare={pending || (ended && pub.result?.reason !== "checkmate") ? null : pub.checkSquare}
              onMove={move}
            />
          </div>
        </div>
        {band === "landscape" && toResult ? <div className="ch-stagedock">{toResult}</div> : null}
        {bar("bottom", bottom)}
        {/* offers cover the move list instead of pushing the board down mid-game */}
        <div className={cx("du-foot", panel && "du-foot--panel")}>
          {panel ? <MovePanel moves={pub.moves} /> : <MoveStrip moves={pub.moves} />}
          {offers.length > 0 ? <Offers>{offers}</Offers> : null}
        </div>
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
      <ResignConfirm open={resignOpen} onClose={() => setResignOpen(false)} onConfirm={() => act(CHESS_ACTIONS.resign)} />
    </GameFrame>
  );
};
