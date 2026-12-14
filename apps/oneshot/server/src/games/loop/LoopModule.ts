import type {
  ErrorCode,
  ErrorDetail,
  GameAction,
  GameResult,
  LoopDifficulty,
  LoopOptions,
  LoopPhase,
  LoopPlayerStatus,
  LoopPrivateState,
  LoopPublicState,
  LoopSpectatorState,
  LoopWatch,
  PublicPlayerState,
  RaceFinish,
} from "@oneshot/shared";
import { END_VOTE_COOLDOWN_MS, LOOP_ACTIONS, LOOP_LINE, isLoopSetPayload, sanitizeLoopOptions } from "@oneshot/shared";
import type { ActionResult, GameModule } from "../GameModule";
import { endVoteTally } from "../endVote";
import { generateLoop } from "./loopGenerator";

const ok = (): ActionResult => ({ ok: true });
// A mark only changes the sender's own board: answer the sender alone.
const okPrivate = (): ActionResult => ({ ok: true, privateOnly: true });
const fail = (code: ErrorCode, message: string, detail?: ErrorDetail): ActionResult => ({
  ok: false,
  code,
  message,
  ...(detail ? { detail } : {}),
});

type Board = {
  marks: number[];
  seq: number;
  status: LoopPlayerStatus;
  finishedAt: number | null;
  place: number | null;
};

// Loop(루프) — race: everyone gets the SAME puzzle (seeded, exactly one
// solution) and draws on their own board. No turns, no mistake judging: the
// server only notices the moment a board's lines ARE the loop.
//
// Authoritative: the solution never leaves this module while the game is in
// play, and nothing public changes when a line is right or wrong — the public
// state says only who has finished. (A live progress number would let a
// player probe each line.)
//
// Ranking: completers by finishing order; everyone else by how close they got
// (right lines − wrong lines).
// finish "all": the game ends when everyone finished or gave up (or by the
// end vote); whoever is no longer solving watches every board live.
// finish "first": it ends the moment someone finishes.
export class LoopModule implements GameModule<LoopOptions, LoopPublicState, LoopPrivateState> {
  readonly id = "loop" as const;
  readonly minPlayers = 1;

  private players: PublicPlayerState[] = [];
  private phase: LoopPhase = "play";
  private size = 7;
  private difficulty: LoopDifficulty = "normal";
  private finishRule: RaceFinish = "all";
  private clues: number[] = [];
  private solution = new Set<number>(); // SECRET while phase === "play"
  private startedAt = 0;
  private endedAt: number | null = null;
  private finishers = 0;
  private boards = new Map<string, Board>();
  private result: GameResult | null = null;

  private endVote: { proposedBy: string; votes: Map<string, boolean> } | null = null;
  private voteCooldownUntil = 0;
  private disconnected = new Set<string>();
  private stopped = false;

  start(input: { players: PublicPlayerState[]; options: LoopOptions; randomSeed: string }): void {
    if (input.players.length < this.minPlayers) throw new Error(`Loop requires at least ${this.minPlayers} player`);
    // options arrive from the client (merged over catalog defaults) — sanitize
    const options = sanitizeLoopOptions(input.options);
    this.size = options.size;
    this.difficulty = options.difficulty;
    this.finishRule = options.finish;
    const puzzle = generateLoop(input.randomSeed, this.size, this.difficulty);
    this.clues = puzzle.clues;
    this.solution = new Set(puzzle.solution);
    this.players = [...input.players].sort((l, r) => l.seatIndex - r.seatIndex);
    this.boards = new Map(this.players.map((p) => [p.id, this.freshBoard()]));
    this.phase = "play";
    this.startedAt = Date.now();
    this.endedAt = null;
    this.finishers = 0;
    this.result = null;
    this.endVote = null;
    this.voteCooldownUntil = 0;
    this.disconnected = new Set();
    this.stopped = false;
  }

  private freshBoard(): Board {
    return { marks: Array<number>(2 * this.size * (this.size + 1)).fill(0), seq: 0, status: "playing", finishedAt: null, place: null };
  }

  handleAction(input: { playerId: string; action: GameAction; isHost: boolean }): ActionResult {
    const { playerId, action } = input;
    const board = this.boards.get(playerId);
    if (!board) return fail("INVALID_ACTION", "참가자 아님");
    if (this.phase !== "play") return fail("STALE_ACTION", "이미 끝난 게임");
    switch (action.type) {
      case LOOP_ACTIONS.proposeEnd:
        return this.proposeEnd(playerId);
      case LOOP_ACTIONS.voteEnd:
        return this.voteEnd(playerId, action.payload);
      case LOOP_ACTIONS.set:
        return this.set(board, action.payload);
      case LOOP_ACTIONS.giveUp:
        if (board.status !== "playing") return fail("STALE_ACTION", "이미 끝난 판");
        board.status = "gaveUp";
        board.finishedAt = Date.now();
        this.checkAllFinished();
        return ok();
      default:
        return fail("INVALID_ACTION", "지원하지 않는 동작");
    }
  }

  private set(board: Board, payload: unknown): ActionResult {
    // my board is finished: a late stroke is stale, not an error
    if (board.status !== "playing") return fail("STALE_ACTION", "이미 끝난 판");
    if (!isLoopSetPayload(payload, this.size)) return fail("INVALID_ACTION", "선 오류");
    for (const { e, v } of payload.changes) board.marks[e] = v;
    board.seq += 1;
    if (!this.isSolved(board)) return okPrivate();
    board.status = "done";
    board.finishedAt = Date.now();
    this.finishers += 1;
    board.place = this.finishers;
    if (this.finishRule === "first") this.finish();
    else this.checkAllFinished();
    return ok();
  }

  /** my lines are exactly the loop (crosses don't matter) */
  private isSolved(board: Board): boolean {
    let lines = 0;
    for (let e = 0; e < board.marks.length; e += 1) {
      if (board.marks[e] !== LOOP_LINE) continue;
      if (!this.solution.has(e)) return false;
      lines += 1;
    }
    return lines === this.solution.size;
  }

  /** right lines − wrong lines, as a share of the loop (0–100) */
  private progressOf(board: Board): number {
    if (board.status === "done") return 100;
    let score = 0;
    board.marks.forEach((mark, e) => {
      if (mark === LOOP_LINE) score += this.solution.has(e) ? 1 : -1;
    });
    return Math.max(0, Math.min(99, Math.floor((score * 100) / Math.max(1, this.solution.size))));
  }

  private proposeEnd(playerId: string): ActionResult {
    if (this.endVote) return fail("INVALID_ACTION", "이미 투표 진행 중", { key: "voteOpen" });
    if (Date.now() < this.voteCooldownUntil) {
      const seconds = Math.ceil((this.voteCooldownUntil - Date.now()) / 1000);
      return fail("INVALID_ACTION", `부결 직후 · ${seconds}초 뒤 재발의 가능`, { key: "voteCooldown", params: { seconds } });
    }
    this.endVote = { proposedBy: playerId, votes: new Map([[playerId, true]]) };
    this.resolveEndVote();
    return ok();
  }

  private voteEnd(playerId: string, payload: unknown): ActionResult {
    if (!this.endVote) return fail("INVALID_ACTION", "진행 중인 투표 없음", { key: "noVote" });
    const agree = (payload as { agree?: unknown } | null | undefined)?.agree;
    if (typeof agree !== "boolean") return fail("INVALID_ACTION", "투표 오류");
    this.endVote.votes.set(playerId, agree);
    this.resolveEndVote();
    return ok();
  }

  private connectedIds(): string[] {
    return this.players.filter((p) => !this.disconnected.has(p.id)).map((p) => p.id);
  }

  private resolveEndVote(): void {
    if (!this.endVote || this.phase !== "play") {
      this.endVote = null;
      return;
    }
    const tally = endVoteTally(this.endVote.votes, this.connectedIds());
    if (tally.connectedCount === 0) {
      this.endVote = null;
      return;
    }
    if (tally.agreeCount >= tally.needed) {
      this.endVote = null;
      this.stopped = true;
      this.finish();
      return;
    }
    const undecided = tally.connectedCount - tally.agreeCount - tally.rejectCount;
    if (tally.agreeCount + undecided < tally.needed) {
      this.endVote = null;
      this.voteCooldownUntil = Date.now() + END_VOTE_COOLDOWN_MS;
    }
  }

  private checkAllFinished(): void {
    if (this.phase !== "play") return;
    if (this.players.length > 0 && this.players.every((p) => this.boards.get(p.id)?.status !== "playing")) this.finish();
  }

  private finish(): void {
    this.phase = "over";
    this.endVote = null;
    this.endedAt = Date.now();
    this.result = this.buildResult();
  }

  /** completers by finishing order; then the rest by progress (ties share a rank) */
  private buildResult(): GameResult {
    const entries = this.players.map((p) => {
      const board = this.boards.get(p.id) ?? this.freshBoard();
      return { playerId: p.id, board, progress: this.progressOf(board), seat: p.seatIndex };
    });
    const done = entries.filter((e) => e.board.status === "done").sort((l, r) => (l.board.place ?? 0) - (r.board.place ?? 0));
    const rest = entries.filter((e) => e.board.status !== "done").sort((l, r) => r.progress - l.progress || l.seat - r.seat);
    const ranking: GameResult["ranking"] = done.map((e, i) => ({ playerId: e.playerId, rank: i + 1, scoreDelta: 100 }));
    let rank = done.length;
    let previous: number | null = null;
    rest.forEach((e, i) => {
      if (previous === null || e.progress !== previous) {
        rank = done.length + i + 1;
        previous = e.progress;
      }
      ranking.push({ playerId: e.playerId, rank, scoreDelta: e.progress });
    });
    return {
      ranking,
      winnerPlayerIds: raceWinners(ranking, done.length),
      summary: this.stopped ? "투표로 끝났어요." : "모두 끝났어요.",
    };
  }

  getPublicState(): LoopPublicState {
    const over = this.phase !== "play";
    return {
      phase: this.phase,
      size: this.size,
      difficulty: this.difficulty,
      finish: this.finishRule,
      clues: [...this.clues],
      startedAt: this.startedAt,
      endedAt: this.endedAt,
      // status only while playing — never anybody's lines or how right they are
      players: this.players.map((p) => {
        const board = this.boards.get(p.id) ?? this.freshBoard();
        return {
          playerId: p.id,
          status: board.status,
          finishedAt: board.finishedAt,
          place: board.place,
          progress: over ? this.progressOf(board) : null,
        };
      }),
      solution: over ? [...this.solution].sort((l, r) => l - r) : null,
      endVote: this.endVote
        ? {
            proposedBy: this.endVote.proposedBy,
            votes: Object.fromEntries(this.endVote.votes),
            ...endVoteTally(this.endVote.votes, this.connectedIds()),
          }
        : null,
      endVoteCooldownUntil: this.voteCooldownUntil > Date.now() ? this.voteCooldownUntil : null,
      stopped: this.stopped,
    };
  }

  getStateFor(playerId: string): LoopPrivateState {
    const board = this.boards.get(playerId) ?? this.freshBoard();
    return {
      // the table's boards, once I am no longer solving (never before)
      watch: this.phase === "play" && board.status !== "playing" && this.boards.has(playerId) ? this.watchView() : null,
      marks: [...board.marks],
      seq: board.seq,
    };
  }

  private watchView(): LoopWatch {
    return {
      boards: Object.fromEntries(
        this.players.map((p) => {
          const board = this.boards.get(p.id) ?? this.freshBoard();
          return [p.id, { marks: [...board.marks], progress: this.progressOf(board) }];
        }),
      ),
    };
  }

  /** seated players who may watch: anyone no longer solving */
  getWatchers(): string[] {
    if (this.phase !== "play") return [];
    return this.players.filter((p) => this.boards.get(p.id)?.status !== "playing").map((p) => p.id);
  }

  getSpectatorState(): LoopSpectatorState | undefined {
    return this.phase === "play" ? { watch: this.watchView() } : undefined;
  }

  // nobody's action is awaited; a drop only changes who can vote
  onPlayerLeave(playerId: string): void {
    this.disconnected.add(playerId);
    if (this.endVote) this.resolveEndVote();
  }

  onPlayerReturn(playerId: string): void {
    this.disconnected.delete(playerId);
    if (this.endVote) this.resolveEndVote();
  }

  onPlayerRemoved(playerId: string): void {
    this.players = this.players.filter((p) => p.id !== playerId);
    this.boards.delete(playerId);
    this.disconnected.delete(playerId);
    if (this.endVote) {
      this.endVote.votes.delete(playerId);
      if (this.endVote.proposedBy === playerId) this.endVote = null;
      else this.resolveEndVote();
    }
    this.checkAllFinished();
    if (this.result) this.result = this.buildResult();
  }

  isOver(): GameResult | null {
    return this.result;
  }
}

/** Race winners: the first finisher(s). Nobody finished → a single leader on
    progress wins; a tie at the top (e.g. everyone still at the start) has no winner. */
const raceWinners = (ranking: GameResult["ranking"], finishers: number): string[] => {
  const top = ranking.filter((r) => r.rank === 1).map((r) => r.playerId);
  return finishers > 0 || top.length === 1 ? top : [];
};
