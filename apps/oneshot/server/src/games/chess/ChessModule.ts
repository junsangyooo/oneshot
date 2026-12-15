import type {
  ChessClockState,
  ChessColor,
  ChessEndReason,
  ChessMinutes,
  ChessMoveRecord,
  ChessOptions,
  ChessPieceType,
  ChessPosition,
  ChessPrivateState,
  ChessPromotion,
  ChessPublicState,
  ChessResult,
  ErrorCode,
  ErrorDetail,
  GameAction,
  GameResult,
  PublicPlayerState,
} from "@oneshot/shared";
import {
  CHESS_ACTIONS,
  CHESS_CLAIM_AFTER_MS,
  CHESS_FIFTY_MOVE_PLIES,
  CHESS_MAX_INCREMENT_SECONDS,
  CHESS_MINUTES,
  chessBoardStatus,
  chessCannotWin,
  chessFen,
  chessOpponent,
  chessPieceMap,
  chessRepetitionKey,
  chessSquareName,
  chessStartPosition,
  isChessCheck,
  isChessInsufficientMaterial,
  isChessSquare,
  playChessMove,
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

const COLOR_LABEL: Record<ChessColor, string> = { w: "백", b: "흑" };
const REASON_LABEL: Record<ChessEndReason, string> = {
  checkmate: "체크메이트",
  resign: "기권",
  timeout: "시간 초과",
  abandoned: "상대 퇴장",
  disconnect: "상대 접속 끊김",
  stalemate: "스테일메이트",
  threefold: "3회 동형 반복",
  "fifty-move": "50수 규칙",
  insufficient: "기물 부족",
  agreement: "합의 무승부",
  "timeout-insufficient": "시간 초과 · 기물 부족",
};

// 체스 — two seated players, everyone else in the room spectates through the
// public state (nothing in chess is secret).
//
// Clocks are authoritative timestamps. The room clock (tick) flags a clock
// that ran out by itself; every action and every hook also checks first, and
// clients may still send an idempotent `chess:flag` when they see it happen.
export class ChessModule implements GameModule<ChessOptions, ChessPublicState, ChessPrivateState> {
  readonly id = "chess" as const;
  readonly minPlayers = 2;

  private seats: Record<ChessColor, string | null> = { w: null, b: null };
  /** positions[i] = position after i plies; positions.length = records.length + 1. */
  private positions: ChessPosition[] = [chessStartPosition()];
  private records: ChessMoveRecord[] = [];
  private result: ChessResult | null = null;

  private minutes: ChessMinutes = 0;
  private incrementSeconds = 0;
  private clocks: ChessClockState | null = null;

  private drawOffer: ChessColor | null = null;
  private takebackRequest: { by: ChessColor; plies: 1 | 2 } | null = null;
  /** Ply count at each side's last offer/request — one per position, so a
   * declined offer cannot be spammed back without a move in between. */
  private lastDrawOfferPly: Record<ChessColor, number> = { w: -1, b: -1 };
  private lastTakebackPly: Record<ChessColor, number> = { w: -1, b: -1 };

  private disconnectedSince: Record<ChessColor, number | null> = { w: null, b: null };

  // ------------------------------- lifecycle -------------------------------

  start(input: { players: PublicPlayerState[]; options: ChessOptions; randomSeed: string }): void {
    const players = [...input.players].sort((a, b) => a.seatIndex - b.seatIndex);
    if (players.length < 2) throw new Error("Chess needs two players");
    const options = (input.options ?? {}) as Partial<ChessOptions>;
    const has = (id: unknown): id is string => typeof id === "string" && players.some((p) => p.id === id);

    // Seat selection. The room does not cap headcount at the catalog's
    // maxPlayers, so with 3+ people the host's picks (or the first two seats)
    // play and the rest watch.
    const pickedWhite = has(options.whitePlayerId) ? options.whitePlayerId : null;
    const pickedBlack =
      has(options.blackPlayerId) && options.blackPlayerId !== pickedWhite ? options.blackPlayerId : null;
    if (pickedWhite) {
      const black = pickedBlack ?? players.find((p) => p.id !== pickedWhite)!.id;
      this.seats = { w: pickedWhite, b: black };
    } else if (pickedBlack) {
      this.seats = { w: players.find((p) => p.id !== pickedBlack)!.id, b: pickedBlack };
    } else {
      const [first, second] = [players[0]!.id, players[1]!.id];
      const swap = new Randomizer(input.randomSeed).next() < 0.5;
      this.seats = swap ? { w: second, b: first } : { w: first, b: second };
    }

    this.minutes = (CHESS_MINUTES as readonly unknown[]).includes(options.minutes)
      ? (options.minutes as ChessMinutes)
      : 0;
    const inc = options.incrementSeconds;
    this.incrementSeconds =
      this.minutes > 0 && typeof inc === "number" && Number.isFinite(inc)
        ? Math.min(CHESS_MAX_INCREMENT_SECONDS, Math.max(0, Math.floor(inc)))
        : 0;

    this.positions = [chessStartPosition()];
    this.records = [];
    this.result = null;
    this.drawOffer = null;
    this.takebackRequest = null;
    this.lastDrawOfferPly = { w: -1, b: -1 };
    this.lastTakebackPly = { w: -1, b: -1 };
    this.disconnectedSince = { w: null, b: null };
    for (const color of ["w", "b"] as const) {
      const player = players.find((p) => p.id === this.seats[color]);
      if (player && player.connectionStatus !== "online") this.disconnectedSince[color] = Date.now();
    }

    if (this.minutes > 0) {
      const initialMs = this.minutes * 60_000;
      this.clocks = {
        initialMs,
        incrementMs: this.incrementSeconds * 1000,
        remainingMs: { w: initialMs, b: initialMs },
        running: "w",
        runningSince: Date.now(),
      };
    } else {
      this.clocks = null;
    }
  }

  /** Room clock: end the game the moment the running clock hits zero, even if
   * no client ever reports it. */
  tick(now: number): boolean {
    if (this.result) return false;
    return this.checkFlag(now);
  }

  onPlayerLeave(playerId: string): void {
    this.checkFlag();
    const color = this.colorOf(playerId);
    // The clock (if any) keeps running; we only remember when they dropped so
    // the opponent can claim a clockless game after CHESS_CLAIM_AFTER_MS.
    if (color && this.disconnectedSince[color] === null) this.disconnectedSince[color] = Date.now();
  }

  onPlayerReturn(playerId: string): void {
    this.checkFlag();
    const color = this.colorOf(playerId);
    if (color) this.disconnectedSince[color] = null;
  }

  onPlayerRemoved(playerId: string): void {
    const color = this.colorOf(playerId);
    if (!color) return; // a spectator — the game is untouched
    this.checkFlag();
    this.seats[color] = null;
    this.disconnectedSince[color] = null;
    // A kick is permanent: the game ends right here for the other side, so
    // there is never a turn waiting on someone who cannot come back.
    if (!this.result) {
      const other = chessOpponent(color);
      this.finish(this.seats[other] ? other : null, "abandoned");
    }
  }

  // ------------------------------- actions -------------------------------

  handleAction(input: { playerId: string; action: GameAction; isHost: boolean }): ActionResult {
    const { playerId, action } = input;
    const type = action.type;
    if (!(Object.values(CHESS_ACTIONS) as string[]).includes(type)) {
      return fail("INVALID_ACTION", "지원하지 않는 동작");
    }

    // `flag` is a pure nudge from any client (spectators too): settle the
    // clock. When nothing fell it is a no-op → STALE_ACTION, so the room
    // neither broadcasts nor bumps actionSeq (every client sends it).
    if (type === CHESS_ACTIONS.flag) {
      return !this.result && this.checkFlag() ? ok() : fail("STALE_ACTION", "시간이 남아 있음");
    }

    // A late input that crossed the end of the game: stale, not an error.
    if (this.result) return fail("STALE_ACTION", "이미 끝난 게임");
    const color = this.colorOf(playerId);
    if (!color) return fail("INVALID_ACTION", "관전 중 불가", { key: "watching" });

    // The flag may already have fallen before this action arrived. That ends
    // the game; returning ok lets the room sweep the result out to everyone.
    if (this.checkFlag()) return ok();

    switch (type) {
      case CHESS_ACTIONS.move:
        return this.move(color, action.payload);
      case CHESS_ACTIONS.resign:
        this.finish(chessOpponent(color), "resign");
        return ok();
      case CHESS_ACTIONS.offerDraw:
        return this.offerDraw(color);
      case CHESS_ACTIONS.acceptDraw:
        if (this.drawOffer !== chessOpponent(color)) return fail("INVALID_ACTION", "받은 무승부 제안 없음", { key: "duel.noDrawOffer" });
        this.finish(null, "agreement");
        return ok();
      case CHESS_ACTIONS.declineDraw:
        if (!this.drawOffer) return fail("INVALID_ACTION", "무승부 제안 없음", { key: "duel.noDrawOffer" });
        this.drawOffer = null;
        return ok();
      case CHESS_ACTIONS.requestTakeback:
        return this.requestTakeback(color);
      case CHESS_ACTIONS.acceptTakeback:
        return this.acceptTakeback(color);
      case CHESS_ACTIONS.declineTakeback:
        if (!this.takebackRequest) return fail("INVALID_ACTION", "무르기 요청 없음", { key: "duel.noTakeback" });
        this.takebackRequest = null;
        return ok();
      case CHESS_ACTIONS.claimWin:
        return this.claimWin(color);
      default:
        return fail("INVALID_ACTION", "지원하지 않는 동작");
    }
  }

  private move(color: ChessColor, payload: unknown): ActionResult {
    const position = this.position;
    if (position.turn !== color) return fail("NOT_YOUR_TURN", "상대 차례");
    const { from, to, promotion } = (payload ?? {}) as { from?: unknown; to?: unknown; promotion?: unknown };
    if (!isChessSquare(from) || !isChessSquare(to)) return fail("INVALID_ACTION", "칸 오류");
    if (promotion !== undefined && promotion !== null && !["q", "r", "b", "n"].includes(promotion as string)) {
      return fail("INVALID_ACTION", "승급 기물 오류");
    }
    const played = playChessMove(position, { from, to, promotion: (promotion ?? null) as ChessPromotion | null });
    if (!played) return fail("INVALID_ACTION", "둘 수 없는 수", { key: "chess.illegal" });

    // Clock: checkFlag() already proved the mover still has time.
    if (this.clocks) {
      const now = Date.now();
      const spent = now - (this.clocks.runningSince ?? now);
      this.clocks.remainingMs[color] = this.clocks.remainingMs[color] - spent + this.clocks.incrementMs;
      this.clocks.running = chessOpponent(color);
      this.clocks.runningSince = now;
    }

    this.positions.push(played.position);
    this.records.push({
      san: played.san,
      from: played.move.from,
      to: played.move.to,
      color,
      piece: played.move.piece,
      captured: played.move.captured,
      promotion: played.move.promotion,
    });
    // Moving answers the opponent's open draw offer with "no", and makes any
    // open takeback request stale (its ply count no longer matches).
    if (this.drawOffer === chessOpponent(color)) this.drawOffer = null;
    this.takebackRequest = null;

    this.settleBoard();
    return ok();
  }

  /** End the game if the position on the board is terminal. */
  private settleBoard(): void {
    const position = this.position;
    const status = chessBoardStatus(position);
    if (status === "checkmate") return this.finish(chessOpponent(position.turn), "checkmate");
    if (status === "stalemate") return this.finish(null, "stalemate");
    if (isChessInsufficientMaterial(position)) return this.finish(null, "insufficient");
    if (position.halfmove >= CHESS_FIFTY_MOVE_PLIES) return this.finish(null, "fifty-move");
    // Only positions since the last irreversible move can repeat.
    const key = chessRepetitionKey(position);
    const window = this.positions.slice(-(position.halfmove + 1));
    if (window.filter((p) => chessRepetitionKey(p) === key).length >= 3) this.finish(null, "threefold");
  }

  private offerDraw(color: ChessColor): ActionResult {
    if (this.drawOffer === color) return fail("INVALID_ACTION", "이미 무승부 제안함", { key: "duel.drawOpen" });
    if (this.drawOffer === chessOpponent(color)) {
      // Both sides want it — that is an agreement.
      this.finish(null, "agreement");
      return ok();
    }
    if (this.lastDrawOfferPly[color] === this.records.length) {
      return fail("INVALID_ACTION", "한 수 둔 뒤 다시 제안 가능", { key: "duel.drawOnce" });
    }
    this.drawOffer = color;
    this.lastDrawOfferPly[color] = this.records.length;
    return ok();
  }

  private requestTakeback(color: ChessColor): ActionResult {
    if (this.takebackRequest) return fail("INVALID_ACTION", "이미 무르기 요청 있음", { key: "duel.takebackOpen" });
    // Back to the requester's own last move: one ply if they just moved, two
    // if the opponent has already replied.
    const last = this.records[this.records.length - 1];
    const plies: 1 | 2 = last?.color === color ? 1 : 2;
    if (this.records.length < plies) return fail("INVALID_ACTION", "무를 수 없음", { key: "duel.nothingToTakeBack" });
    if (this.lastTakebackPly[color] === this.records.length) {
      return fail("INVALID_ACTION", "한 수 둔 뒤 다시 요청 가능", { key: "duel.takebackOnce" });
    }
    this.takebackRequest = { by: color, plies };
    this.lastTakebackPly[color] = this.records.length;
    return ok();
  }

  private acceptTakeback(color: ChessColor): ActionResult {
    const request = this.takebackRequest;
    if (!request || request.by === color) return fail("INVALID_ACTION", "받은 무르기 요청 없음", { key: "duel.noTakeback" });
    if (this.records.length < request.plies) {
      this.takebackRequest = null;
      return fail("INVALID_ACTION", "무를 수 없음", { key: "duel.nothingToTakeBack" });
    }
    this.records.length -= request.plies;
    this.positions.length -= request.plies;
    this.takebackRequest = null;
    this.drawOffer = null;
    // The move list is shorter now, so "one per position" trackers restart.
    this.lastDrawOfferPly = { w: -1, b: -1 };
    this.lastTakebackPly = { w: -1, b: -1 };
    // Time already spent stays spent (no refund); the clock just switches to
    // whoever is to move in the restored position.
    if (this.clocks && this.clocks.running) {
      const now = Date.now();
      const running = this.clocks.running;
      this.clocks.remainingMs[running] -= now - (this.clocks.runningSince ?? now);
      this.clocks.running = this.position.turn;
      this.clocks.runningSince = now;
    }
    return ok();
  }

  private claimWin(color: ChessColor): ActionResult {
    if (this.clocks) return fail("INVALID_ACTION", "시간제 대국은 시간 초과로 종료", { key: "duel.claimTimed" });
    const since = this.disconnectedSince[chessOpponent(color)];
    if (since === null) return fail("INVALID_ACTION", "상대 접속 중", { key: "duel.opponentOnline" });
    const left = CHESS_CLAIM_AFTER_MS - (Date.now() - since);
    if (left > 0) {
      return fail("INVALID_ACTION", `${Math.ceil(left / 1000)}초 뒤 승리 선언 가능`, {
        key: "claimWait",
        params: { seconds: Math.ceil(left / 1000) },
      });
    }
    this.finish(color, "disconnect");
    return ok();
  }

  // ------------------------------- clock / end -------------------------------

  /** Ends the game when the running clock has reached zero. Returns true when
   * the game is over because of that (now or already). */
  private checkFlag(now: number = Date.now()): boolean {
    if (this.result) return this.result.reason === "timeout" || this.result.reason === "timeout-insufficient";
    const clocks = this.clocks;
    if (!clocks || !clocks.running || clocks.runningSince === null) return false;
    const flagged = clocks.running;
    if (clocks.remainingMs[flagged] - (now - clocks.runningSince) > 0) return false;
    clocks.remainingMs[flagged] = 0;
    clocks.runningSince = null; // already settled — finish() must not deduct again
    const winner = chessOpponent(flagged);
    if (chessCannotWin(this.position, winner)) this.finish(null, "timeout-insufficient");
    else this.finish(winner, "timeout");
    return true;
  }

  private finish(winner: ChessColor | null, reason: ChessEndReason): void {
    if (this.result) return;
    this.result = { winner, reason };
    this.drawOffer = null;
    this.takebackRequest = null;
    if (this.clocks) {
      // Freeze the clocks at their final values.
      const { running, runningSince } = this.clocks;
      if (running && runningSince !== null) {
        this.clocks.remainingMs[running] = Math.max(
          0,
          this.clocks.remainingMs[running] - (Date.now() - runningSince),
        );
      }
      this.clocks.running = null;
      this.clocks.runningSince = null;
    }
  }

  // ------------------------------- views -------------------------------

  private get position(): ChessPosition {
    return this.positions[this.positions.length - 1]!;
  }

  private colorOf(playerId: string): ChessColor | null {
    if (this.seats.w === playerId) return "w";
    if (this.seats.b === playerId) return "b";
    return null;
  }

  getPublicState(): ChessPublicState {
    const position = this.position;
    const inCheck = isChessCheck(position);
    const last = this.records[this.records.length - 1];
    const capturedBy: Record<ChessColor, ChessPieceType[]> = { w: [], b: [] };
    for (const record of this.records) if (record.captured) capturedBy[record.color].push(record.captured);
    return {
      phase: this.result ? "ended" : "play",
      players: { ...this.seats },
      fen: chessFen(position),
      pieces: chessPieceMap(position),
      turn: position.turn,
      inCheck,
      checkSquare: inCheck
        ? chessSquareName(position.board.indexOf(position.turn === "w" ? "K" : "k"))
        : null,
      lastMove: last ? { from: last.from, to: last.to } : null,
      moves: this.records.map((record) => ({ ...record })),
      capturedBy,
      timeControl: { minutes: this.minutes, incrementSeconds: this.incrementSeconds },
      clocks: this.clocks ? { ...this.clocks, remainingMs: { ...this.clocks.remainingMs } } : null,
      drawOffer: this.drawOffer,
      takebackRequest: this.takebackRequest ? { ...this.takebackRequest } : null,
      asked: {
        takeback: (["w", "b"] as const).filter((c) => this.lastTakebackPly[c] === this.records.length),
        draw: (["w", "b"] as const).filter((c) => this.lastDrawOfferPly[c] === this.records.length),
      },
      disconnectedSince: { ...this.disconnectedSince },
      result: this.result ? { ...this.result } : null,
    };
  }

  getStateFor(playerId: string): ChessPrivateState {
    return { color: this.colorOf(playerId) };
  }

  /** room:forfeit (catalog "module"): the game's own CHESS_ACTIONS.resign. */
  forfeit(playerId: string): ActionResult {
    return this.handleAction({ playerId, action: { type: CHESS_ACTIONS.resign, clientActionId: "room:forfeit" }, isHost: false });
  }

  isOver(): GameResult | null {
    if (!this.result) return null;
    const { winner, reason } = this.result;
    const present = (["w", "b"] as const).filter((c) => this.seats[c] !== null);
    if (winner) {
      const loser = chessOpponent(winner);
      const winnerId = this.seats[winner];
      const loserId = this.seats[loser];
      return {
        ranking: [
          ...(winnerId ? [{ playerId: winnerId, rank: 1 }] : []),
          ...(loserId ? [{ playerId: loserId, rank: 2 }] : []),
        ],
        winnerPlayerIds: winnerId ? [winnerId] : [],
        summary: `${COLOR_LABEL[winner]} 승 · ${REASON_LABEL[reason]}`,
      };
    }
    return {
      ranking: present.map((c) => ({ playerId: this.seats[c]!, rank: 1 })),
      winnerPlayerIds: [],
      summary: `무승부 · ${REASON_LABEL[reason]}`,
    };
  }
}
