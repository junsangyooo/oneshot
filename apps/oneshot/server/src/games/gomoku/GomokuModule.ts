import type {
  ErrorCode,
  ErrorDetail,
  GameAction,
  GameResult,
  GomokuBoard,
  GomokuColor,
  GomokuEndReason,
  GomokuMove,
  GomokuOptions,
  GomokuPoint,
  GomokuPrivateState,
  GomokuPublicState,
  GomokuResult,
  PublicPlayerState,
} from "@oneshot/shared";
import {
  GOMOKU_ACTIONS,
  GOMOKU_BLACK_CHOICES,
  GOMOKU_CLAIM_AFTER_MS,
  GOMOKU_RULES,
  GOMOKU_SIZE,
  GOMOKU_TURN_SECONDS,
  checkGomokuMove,
  createGomokuBoard,
  defaultGomokuOptions,
  forbiddenPoints,
  gomokuCellOf,
  gomokuIndex,
  gomokuOpponent,
  isGomokuBoardFull,
} from "@oneshot/shared";
import { Randomizer } from "../../core/Randomizer";
import type { ActionResult, GameModule } from "../GameModule";

const ok = (): ActionResult => ({ ok: true });
const fail = (code: ErrorCode, message: string, detail?: ErrorDetail): ActionResult => ({
  ok: false,
  code,
  message,
  ...(detail ? { detail } : {}),
});

const FORBIDDEN_MESSAGES = {
  "double-three": "흑은 삼삼(3-3) 금지",
  "double-four": "흑은 사사(4-4) 금지",
  overline: "흑은 장목(6목 이상) 금지",
} as const;

const sanitizeOptions = (raw: unknown): GomokuOptions => {
  const o = (raw ?? {}) as Partial<Record<keyof GomokuOptions, unknown>>;
  const pick = <T,>(allowed: readonly T[], value: unknown, fallback: T): T =>
    allowed.includes(value as T) ? (value as T) : fallback;
  return {
    rule: pick(GOMOKU_RULES, o.rule, defaultGomokuOptions.rule),
    turnSeconds: pick(GOMOKU_TURN_SECONDS, o.turnSeconds, defaultGomokuOptions.turnSeconds),
    black: pick(GOMOKU_BLACK_CHOICES, o.black, defaultGomokuOptions.black),
  };
};

// 오목 — two seats (black / white); everyone else in the room spectates.
//
// Robustness notes (AGENTS §4-B):
//  * The room only sweeps isOver() after an action that returned ok, so every
//    path that ENDS the game (including a late action that discovers the move
//    clock already ran out) returns ok — never a failure.
//  * Seats are snapshotted at start; a kick ends the game for the other seat
//    and nulls the id so no ghost reference survives in the public state.
//  * A disconnected player cannot stall an untimed game: after
//    GOMOKU_CLAIM_AFTER_MS the opponent may claim the win.
export class GomokuModule implements GameModule<GomokuOptions, GomokuPublicState, GomokuPrivateState> {
  readonly id = "gomoku" as const;
  readonly minPlayers = 2;

  private options: GomokuOptions = { ...defaultGomokuOptions };
  private seats: Record<GomokuColor, string | null> = { black: null, white: null };
  private board: GomokuBoard = createGomokuBoard();
  private moves: GomokuMove[] = [];
  private turn: GomokuColor = "black";
  private turnNumber = 1;
  private turnDeadline: number | null = null;
  private forbidden: GomokuPoint[] = [];
  private winLine: GomokuPoint[] | null = null;
  private takebackRequest: { from: GomokuColor } | null = null;
  private drawOffer: { from: GomokuColor } | null = null;
  // One draw offer / takeback request per side per position (move count), as
  // in chess: a declined one cannot be re-sent until a stone is placed.
  private lastDrawOfferAt: Record<GomokuColor, number> = { black: -1, white: -1 };
  private lastTakebackAt: Record<GomokuColor, number> = { black: -1, white: -1 };
  private disconnectedSince: Record<GomokuColor, number | null> = { black: null, white: null };
  private result: GomokuResult | null = null;

  start(input: { players: PublicPlayerState[]; options: GomokuOptions; randomSeed: string }): void {
    this.options = sanitizeOptions(input.options);
    const players = [...input.players].sort((a, b) => a.seatIndex - b.seatIndex);
    const host = players.find((p) => p.isHost) ?? players[0];
    const guest = players.find((p) => p.id !== host?.id);
    if (!host || !guest) throw new Error("Gomoku requires 2 players");

    const hostIsBlack =
      this.options.black === "host"
        ? true
        : this.options.black === "guest"
          ? false
          : new Randomizer(input.randomSeed).next() < 0.5;
    this.seats = hostIsBlack ? { black: host.id, white: guest.id } : { black: guest.id, white: host.id };

    const now = Date.now();
    this.disconnectedSince = {
      black: this.isOnline(players, this.seats.black) ? null : now,
      white: this.isOnline(players, this.seats.white) ? null : now,
    };
    this.board = createGomokuBoard();
    this.moves = [];
    this.turn = "black";
    this.turnNumber = 1;
    this.forbidden = [];
    this.winLine = null;
    this.takebackRequest = null;
    this.drawOffer = null;
    this.lastDrawOfferAt = { black: -1, white: -1 };
    this.lastTakebackAt = { black: -1, white: -1 };
    this.result = null;
    this.resetDeadline();
  }

  handleAction(input: { playerId: string; action: GameAction; isHost: boolean }): ActionResult {
    const { playerId, action } = input;
    const isTimeout = action.type === GOMOKU_ACTIONS.timeout;
    if (this.result) {
      // A late input that crossed the end of the game: stale, not an error.
      return fail("STALE_ACTION", "이미 끝난 게임");
    }
    if (isTimeout) return this.timeout(action.payload);
    // The clock already ran out: whatever arrived late, the game is over.
    // Returns ok so the room sweeps the result (a failure would not).
    if (this.expireIfLate()) return ok();

    const color = this.colorOf(playerId);
    if (!color) return fail("INVALID_ACTION", "관전 중 불가", { key: "watching" });

    switch (action.type) {
      case GOMOKU_ACTIONS.place:
        return this.place(color, action.payload);
      case GOMOKU_ACTIONS.resign:
        this.end(gomokuOpponent(color), "resign");
        return ok();
      case GOMOKU_ACTIONS.requestTakeback:
        return this.requestTakeback(color);
      case GOMOKU_ACTIONS.acceptTakeback:
        return this.acceptTakeback(color);
      case GOMOKU_ACTIONS.declineTakeback:
        if (!this.takebackRequest) return fail("INVALID_ACTION", "무르기 요청 없음", { key: "duel.noTakeback" });
        this.takebackRequest = null; // opponent declines / requester withdraws
        return ok();
      case GOMOKU_ACTIONS.offerDraw:
        if (this.drawOffer) return fail("INVALID_ACTION", "이미 무승부 제안 있음", { key: "duel.drawOpen" });
        if (this.lastDrawOfferAt[color] === this.moves.length) {
          return fail("INVALID_ACTION", "한 수 둔 뒤 다시 제안 가능", { key: "duel.drawOnce" });
        }
        this.drawOffer = { from: color };
        this.lastDrawOfferAt[color] = this.moves.length;
        return ok();
      case GOMOKU_ACTIONS.acceptDraw:
        if (!this.drawOffer) return fail("INVALID_ACTION", "무승부 제안 없음", { key: "duel.noDrawOffer" });
        if (this.drawOffer.from === color) return fail("INVALID_ACTION", "상대 응답 대기 중", { key: "duel.waiting" });
        this.end(null, "draw-agreed");
        return ok();
      case GOMOKU_ACTIONS.declineDraw:
        if (!this.drawOffer) return fail("INVALID_ACTION", "무승부 제안 없음", { key: "duel.noDrawOffer" });
        this.drawOffer = null; // opponent declines / offerer withdraws
        return ok();
      case GOMOKU_ACTIONS.claimWin:
        return this.claimWin(color);
      default:
        return fail("INVALID_ACTION", "지원하지 않는 동작");
    }
  }

  getPublicState(): GomokuPublicState {
    const playing = this.result === null;
    return {
      phase: playing ? "play" : "ended",
      rule: this.options.rule,
      boardSize: GOMOKU_SIZE,
      turnSeconds: this.options.turnSeconds,
      blackId: this.seats.black,
      whiteId: this.seats.white,
      board: [...this.board],
      turn: this.turn,
      turnPlayerId: playing ? this.seats[this.turn] : null,
      turnNumber: this.turnNumber,
      turnDeadline: this.turnDeadline,
      moves: this.moves.map((m) => ({ ...m })),
      lastMove: this.lastMove ? { ...this.lastMove } : null,
      winLine: this.winLine ? this.winLine.map((p) => ({ ...p })) : null,
      forbidden: playing ? this.forbidden.map((p) => ({ ...p })) : [],
      takebackRequest: this.takebackRequest ? { ...this.takebackRequest } : null,
      drawOffer: this.drawOffer ? { ...this.drawOffer } : null,
      asked: {
        takeback: (["black", "white"] as const).filter((c) => this.lastTakebackAt[c] === this.moves.length),
        draw: (["black", "white"] as const).filter((c) => this.lastDrawOfferAt[c] === this.moves.length),
      },
      disconnectedSince: { ...this.disconnectedSince },
      claimAfterMs: GOMOKU_CLAIM_AFTER_MS,
      result: this.result ? { ...this.result } : null,
    };
  }

  getStateFor(playerId: string): GomokuPrivateState {
    return { color: this.colorOf(playerId) };
  }

  /** Room clock: the turn limit ends the game by itself, even if no client
   * ever reports the timeout. */
  tick(now: number): boolean {
    return this.expireIfLate(now);
  }

  onPlayerLeave(playerId: string): void {
    const color = this.colorOf(playerId);
    if (color && this.disconnectedSince[color] === null) this.disconnectedSince[color] = Date.now();
  }

  onPlayerReturn(playerId: string): void {
    const color = this.colorOf(playerId);
    if (color) this.disconnectedSince[color] = null;
  }

  onPlayerRemoved(playerId: string): void {
    const color = this.colorOf(playerId);
    if (!color) return; // a spectator left — nothing to do
    if (!this.result) this.end(gomokuOpponent(color), "kicked");
    // No ghost: the seat is vacated in the public state and the ranking.
    this.seats[color] = null;
    this.disconnectedSince[color] = null;
  }

  /** room:forfeit (catalog "module"): the game's own GOMOKU_ACTIONS.resign. */
  forfeit(playerId: string): ActionResult {
    return this.handleAction({ playerId, action: { type: GOMOKU_ACTIONS.resign, clientActionId: "room:forfeit" }, isHost: false });
  }

  isOver(): GameResult | null {
    if (!this.result) return null;
    const { winner, reason } = this.result;
    const present = (["black", "white"] as const).filter((c) => this.seats[c] !== null);
    const idOf = (c: GomokuColor) => this.seats[c] as string;
    const reasonText: Record<GomokuEndReason, string> = {
      five: "오목 완성",
      resign: "기권",
      timeout: "시간 초과",
      abandoned: "상대 접속 끊김",
      kicked: "상대 퇴장",
      "draw-agreed": "합의 무승부",
      "board-full": "판이 가득 차 무승부",
      "no-legal-move": "둘 곳이 없어 무승부",
    };
    if (winner === null) {
      return {
        ranking: present.map((c) => ({ playerId: idOf(c), rank: 1 })),
        winnerPlayerIds: [],
        summary: reasonText[reason],
      };
    }
    return {
      ranking: present.map((c) => ({ playerId: idOf(c), rank: c === winner ? 1 : 2 })).sort((a, b) => a.rank - b.rank),
      winnerPlayerIds: this.seats[winner] ? [idOf(winner)] : [],
      summary: `${winner === "black" ? "흑" : "백"} 승 — ${reasonText[reason]}`,
    };
  }

  // ------------------------------------------------------------ actions

  private place(color: GomokuColor, payload: unknown): ActionResult {
    if (color !== this.turn) return fail("NOT_YOUR_TURN", "내 차례 아님");
    const { x, y } = (payload ?? {}) as { x?: unknown; y?: unknown };
    if (typeof x !== "number" || typeof y !== "number") {
      return fail("INVALID_ACTION", "좌표 오류");
    }
    const check = checkGomokuMove(this.board, x, y, color, this.options.rule);
    if (!check.ok) {
      if (check.reason === "forbidden") {
        return fail("INVALID_ACTION", FORBIDDEN_MESSAGES[check.forbidden], {
          key: `gomoku.forbidden.${check.forbidden}`,
        });
      }
      return check.reason === "occupied"
        ? fail("INVALID_ACTION", "이미 돌이 있는 자리", { key: "gomoku.occupied" })
        : fail("INVALID_ACTION", "판 밖은 불가");
    }

    this.board[gomokuIndex(x, y)] = gomokuCellOf(color);
    this.moves.push({ n: this.moves.length + 1, x, y, color });
    // Playing on is an implicit "no" to anything still on the table.
    this.takebackRequest = null;
    this.drawOffer = null;

    if (check.winLine) {
      this.winLine = check.winLine;
      this.end(color, "five");
      return ok();
    }
    if (isGomokuBoardFull(this.board)) {
      this.end(null, "board-full");
      return ok();
    }
    this.beginTurn(gomokuOpponent(color));
    return ok();
  }

  private requestTakeback(color: GomokuColor): ActionResult {
    if (this.takebackRequest) return fail("INVALID_ACTION", "이미 무르기 요청 있음", { key: "duel.takebackOpen" });
    if (!this.moves.some((m) => m.color === color)) return fail("INVALID_ACTION", "무를 수 없음", { key: "duel.nothingToTakeBack" });
    if (this.lastTakebackAt[color] === this.moves.length) {
      return fail("INVALID_ACTION", "한 수 둔 뒤 다시 요청 가능", { key: "duel.takebackOnce" });
    }
    this.takebackRequest = { from: color };
    this.lastTakebackAt[color] = this.moves.length;
    return ok();
  }

  private acceptTakeback(color: GomokuColor): ActionResult {
    const request = this.takebackRequest;
    if (!request) return fail("INVALID_ACTION", "무르기 요청 없음", { key: "duel.noTakeback" });
    if (request.from === color) return fail("INVALID_ACTION", "상대 응답 대기 중", { key: "duel.waiting" });
    // Rewind until the requester is to move again: their own last stone, plus
    // the reply to it when the opponent has already answered.
    const count = this.turn === request.from ? 2 : 1;
    for (let i = 0; i < count; i += 1) {
      const move = this.moves.pop();
      if (move) this.board[gomokuIndex(move.x, move.y)] = 0;
    }
    this.takebackRequest = null;
    this.drawOffer = null;
    this.beginTurn(request.from);
    return ok();
  }

  private claimWin(color: GomokuColor): ActionResult {
    const since = this.disconnectedSince[gomokuOpponent(color)];
    if (since === null) return fail("INVALID_ACTION", "상대 접속 중", { key: "duel.opponentOnline" });
    const left = GOMOKU_CLAIM_AFTER_MS - (Date.now() - since);
    if (left > 0) {
      const seconds = Math.ceil(left / 1000);
      return fail("INVALID_ACTION", `${seconds}초 뒤 승리 선언 가능`, {
        key: "claimWait",
        params: { seconds },
      });
    }
    this.end(color, "abandoned");
    return ok();
  }

  /** Any client may report the clock; the server only trusts its own deadline.
   * A report that changes nothing is STALE_ACTION: no broadcast, no actionSeq
   * bump (the room's tick ends the game at the deadline anyway). */
  private timeout(payload: unknown): ActionResult {
    const stale = fail("STALE_ACTION", "시간이 남아 있음");
    if (this.turnDeadline === null) return stale; // no limit
    const turnNumber = (payload as { turnNumber?: unknown } | null | undefined)?.turnNumber;
    if (typeof turnNumber !== "number" || turnNumber !== this.turnNumber) return stale;
    return this.expireIfLate() ? ok() : stale;
  }

  // ------------------------------------------------------------ helpers

  private get lastMove(): GomokuMove | null {
    return this.moves[this.moves.length - 1] ?? null;
  }

  private colorOf(playerId: string): GomokuColor | null {
    if (this.seats.black === playerId) return "black";
    if (this.seats.white === playerId) return "white";
    return null;
  }

  private isOnline(players: PublicPlayerState[], id: string | null): boolean {
    return players.find((p) => p.id === id)?.connectionStatus === "online";
  }

  private resetDeadline(): void {
    this.turnDeadline = this.options.turnSeconds === 0 ? null : Date.now() + this.options.turnSeconds * 1000;
  }

  private expireIfLate(now: number = Date.now()): boolean {
    if (this.result || this.turnDeadline === null || now < this.turnDeadline) return false;
    this.end(gomokuOpponent(this.turn), "timeout");
    return true;
  }

  private beginTurn(color: GomokuColor): void {
    this.turn = color;
    this.turnNumber += 1;
    this.forbidden = this.options.rule === "renju" && color === "black" ? forbiddenPoints(this.board) : [];
    // Renju only: black can be left with nothing but forbidden points. Nobody
    // could ever move again, so call it a draw instead of stalling.
    if (this.forbidden.length > 0) {
      const empties = this.board.reduce<number>((n, c) => (c === 0 ? n + 1 : n), 0);
      if (this.forbidden.length >= empties) {
        this.end(null, "no-legal-move");
        return;
      }
    }
    this.resetDeadline();
  }

  private end(winner: GomokuColor | null, reason: GomokuEndReason): void {
    this.result = { winner, reason };
    this.turnDeadline = null;
    this.takebackRequest = null;
    this.drawOffer = null;
    this.forbidden = [];
  }
}
