import type {
  ErrorCode,
  ErrorDetail,
  GameAction,
  GameResult,
  PublicPlayerState,
  SudokuActionFeedbackKind,
  SudokuBoardState,
  SudokuCellEvent,
  SudokuDifficulty,
  SudokuOptions,
  SudokuPhase,
  SudokuPlayerStatus,
  SudokuPrivateState,
  SudokuPublicState,
  SudokuSpectatorState,
  SudokuWatch,
  RaceFinish,
} from "@oneshot/shared";
import {
  END_VOTE_COOLDOWN_MS,
  SUDOKU_ACTIONS,
  SUDOKU_DIFFICULTIES,
  SUDOKU_HINTS_MAX,
  SUDOKU_MISTAKE_LIMIT_MAX,
  defaultSudokuOptions,
  isRaceFinish,
  isSudokuCellPayload,
  isSudokuNotePayload,
  isSudokuPlacePayload,
  sudokuCol,
  sudokuIndex,
  sudokuPeers,
  sudokuRemainingCounts,
  sudokuRow,
} from "@oneshot/shared";
import { Randomizer } from "../../core/Randomizer";
import type { ActionResult, GameEvent, GameModule } from "../GameModule";
import { endVoteTally } from "../endVote";
import { generateSudoku } from "./sudokuGenerator";

const ok = (events?: GameEvent[]): ActionResult => (events ? { ok: true, events } : { ok: true });
// Pencil notes are private: only the sender's private state changes, so the
// room answers the sender alone instead of re-broadcasting the whole board.
const okPrivate = (): ActionResult => ({ ok: true, privateOnly: true });
const fail = (code: ErrorCode, message: string, detail?: ErrorDetail): ActionResult => ({
  ok: false,
  code,
  message,
  ...(detail ? { detail } : {}),
});

const clampInt = (value: unknown, min: number, max: number, fallback: number): number =>
  typeof value === "number" && Number.isInteger(value) ? Math.min(max, Math.max(min, value)) : fallback;

// Out of range is not "close enough": -1 must not become 0 (= unlimited).
const intInRange = (value: unknown, min: number, max: number, fallback: number): number =>
  typeof value === "number" && Number.isInteger(value) && value >= min && value <= max ? value : fallback;

/** One player's own copy of the puzzle. */
type Board = {
  cells: number[];
  wrongMasks: number[];
  hintCells: Set<number>;
  notes: number[];
  mistakes: number;
  placed: number; // correct digits typed (hints excluded)
  hints: number; // hints spent
  hintsLeft: number;
  status: SudokuPlayerStatus;
  finishedAt: number | null;
  place: number | null; // finishing order among completers
  lastPlacement: (SudokuCellEvent & { hint: boolean }) | null;
  lastResult: SudokuPrivateState["lastResult"];
};

// Sudoku(스도쿠) — race: everyone gets the SAME puzzle and solves it on their
// own board. No turns.
//
// Authoritative: the puzzle is generated from the injected seed and the
// solution never leaves this module while the game is in play (it is revealed
// in public state only after the game ended). Every board is private
// (getStateFor only); the public state carries progress counts, never cells.
//
// Ranking: completers by finishing order; then everyone else (knocked out by
// the mistake limit, or still solving when the end vote passed) by cells
// filled — equal counts share a rank.
//
// finish "all": the game ends when nobody is still solving (done, out or gave
// up), or by the end vote; whoever is no longer solving watches every board.
// finish "first": it ends the moment someone completes the board. Nothing
// waits on one player's ACTION, but "nobody is still solving" does wait on a
// slow or dropped solver: the end vote (connected players only, AGENTS §4-B)
// is the way out, and finished players are still seated and can vote.
export class SudokuModule implements GameModule<SudokuOptions, SudokuPublicState, SudokuPrivateState> {
  readonly id = "sudoku" as const;
  readonly minPlayers = 1;

  private players: PublicPlayerState[] = [];
  private randomizer = new Randomizer("sudoku");

  private phase: SudokuPhase = "play";
  private difficulty: SudokuDifficulty = defaultSudokuOptions.difficulty;
  private grade: SudokuDifficulty = defaultSudokuOptions.difficulty;
  private mistakeLimit = defaultSudokuOptions.mistakeLimit;
  private hintsTotal = defaultSudokuOptions.hints;
  private showTimer = defaultSudokuOptions.showTimer;
  private finishRule: RaceFinish = defaultSudokuOptions.finish;

  private solution: number[] = []; // SECRET while phase === "play"
  private givens: number[] = [];
  private startedAt = 0;
  private endedAt: number | null = null;
  private finishers = 0;

  private boards = new Map<string, Board>();
  private seq = 0;

  private result: GameResult | null = null;

  // "Stop here" vote. The base is the CONNECTED players only (AGENTS §4-B):
  // a dropped player cannot vote and must not deadlock it.
  private endVote: { proposedBy: string; votes: Map<string, boolean> } | null = null;
  private voteCooldownUntil = 0;
  private disconnected = new Set<string>();
  private stopped = false;

  start(input: { players: PublicPlayerState[]; options: SudokuOptions; randomSeed: string }): void {
    if (input.players.length < this.minPlayers) {
      throw new Error(`Sudoku requires at least ${this.minPlayers} player`);
    }
    // Options arrive from the client (merged over catalog defaults) — sanitize.
    const raw = (input.options ?? {}) as Partial<Record<keyof SudokuOptions, unknown>>;
    this.difficulty = SUDOKU_DIFFICULTIES.includes(raw.difficulty as SudokuDifficulty)
      ? (raw.difficulty as SudokuDifficulty)
      : defaultSudokuOptions.difficulty;
    this.mistakeLimit = intInRange(raw.mistakeLimit, 0, SUDOKU_MISTAKE_LIMIT_MAX, defaultSudokuOptions.mistakeLimit);
    this.hintsTotal = clampInt(raw.hints, 0, SUDOKU_HINTS_MAX, defaultSudokuOptions.hints);
    this.showTimer = typeof raw.showTimer === "boolean" ? raw.showTimer : defaultSudokuOptions.showTimer;
    this.finishRule = isRaceFinish(raw.finish) ? raw.finish : defaultSudokuOptions.finish;

    this.players = [...input.players].sort((l, r) => l.seatIndex - r.seatIndex);
    this.randomizer = new Randomizer(`${input.randomSeed}:play`);

    const generated = generateSudoku(input.randomSeed, this.difficulty);
    this.solution = generated.solution;
    this.grade = generated.grade;
    this.givens = [...generated.puzzle];
    this.boards = new Map(this.players.map((p) => [p.id, this.freshBoard()]));
    this.phase = "play";
    this.startedAt = Date.now();
    this.endedAt = null;
    this.finishers = 0;
    this.seq = 0;
    this.result = null;
    this.endVote = null;
    this.voteCooldownUntil = 0;
    this.disconnected = new Set();
    this.stopped = false;
  }

  private freshBoard(): Board {
    return {
      cells: [...this.givens],
      wrongMasks: Array<number>(81).fill(0),
      hintCells: new Set(),
      notes: Array<number>(81).fill(0),
      mistakes: 0,
      placed: 0,
      hints: 0,
      hintsLeft: this.hintsTotal,
      status: "playing",
      finishedAt: null,
      place: null,
      lastPlacement: null,
      lastResult: null,
    };
  }

  handleAction(input: { playerId: string; action: GameAction; isHost: boolean }): ActionResult {
    const { playerId, action } = input;
    const board = this.boards.get(playerId);
    if (!board) return fail("INVALID_ACTION", "참가자 아님");
    // A late input that crossed the end of the game: stale, not an error.
    if (this.phase !== "play") return fail("STALE_ACTION", "이미 끝난 게임");
    switch (action.type) {
      case SUDOKU_ACTIONS.proposeEnd:
        return this.proposeEnd(playerId);
      case SUDOKU_ACTIONS.voteEnd:
        return this.voteEnd(playerId, action.payload);
      default:
    }
    // My board is finished (completed, knocked out, gave up): a late tap is stale.
    if (board.status !== "playing") return fail("STALE_ACTION", "이미 끝난 판");
    switch (action.type) {
      case SUDOKU_ACTIONS.giveUp:
        board.status = "gaveUp";
        board.finishedAt = Date.now();
        this.checkAllFinished();
        return ok();
      case SUDOKU_ACTIONS.place:
        return this.place(playerId, board, action.payload);
      case SUDOKU_ACTIONS.note:
        return this.note(board, action.payload);
      case SUDOKU_ACTIONS.clearNotes:
        return this.clearNotes(board, action.payload);
      case SUDOKU_ACTIONS.hint:
        return this.hint(playerId, board, action.payload);
      default:
        return fail("INVALID_ACTION", "지원하지 않는 동작");
    }
  }

  // ---- place a digit on MY board: right = filled, wrong = one of my lives ----
  private place(playerId: string, board: Board, payload: unknown): ActionResult {
    if (!isSudokuPlacePayload(payload)) return fail("INVALID_ACTION", "칸 또는 숫자 오류");
    const { row, col, value } = payload;
    const index = sudokuIndex(row, col);

    // a repeated send for a cell I already filled — soft, never a mistake
    if (board.cells[index] !== 0) {
      this.feedback(board, "alreadyFilled", index, value);
      return okPrivate();
    }

    if (this.solution[index] !== value) {
      const bit = 1 << (value - 1);
      // Already proven wrong for this cell on my board — a repeat costs nothing.
      if ((board.wrongMasks[index] ?? 0) & bit) {
        this.feedback(board, "knownWrong", index, value);
        return okPrivate();
      }
      board.wrongMasks[index] = (board.wrongMasks[index] ?? 0) | bit;
      board.mistakes += 1;
      this.feedback(board, "wrong", index, value);
      if (this.mistakeLimit > 0 && board.mistakes >= this.mistakeLimit) {
        board.status = "out";
        board.finishedAt = Date.now();
        this.checkAllFinished();
      }
      return ok([{ type: "sudoku:mistake", payload: { playerId, row, col, value, mistakes: board.mistakes } }]);
    }

    board.placed += 1;
    this.fill(board, index, false);
    this.feedback(board, "placed", index, value);
    return ok([{ type: "sudoku:placed", payload: { playerId, row, col, value } }]);
  }

  // ---- private pencil notes ----
  private note(board: Board, payload: unknown): ActionResult {
    if (!isSudokuNotePayload(payload)) return fail("INVALID_ACTION", "칸 또는 숫자 오류");
    const index = sudokuIndex(payload.row, payload.col);
    if (board.cells[index] !== 0) return fail("INVALID_ACTION", "채워진 칸은 메모 불가", { key: "sudoku.noteFilled" });
    const bit = 1 << (payload.value - 1);
    const current = board.notes[index] ?? 0;
    const on = payload.on ?? (current & bit) === 0;
    board.notes[index] = on ? current | bit : current & ~bit;
    return okPrivate();
  }

  private clearNotes(board: Board, payload: unknown): ActionResult {
    if (!isSudokuCellPayload(payload)) return fail("INVALID_ACTION", "칸 오류");
    board.notes[sudokuIndex(payload.row, payload.col)] = 0;
    return okPrivate();
  }

  // ---- my hint: reveal one correct cell on my board (the asked one, else a random empty one) ----
  private hint(playerId: string, board: Board, payload: unknown): ActionResult {
    if (board.hintsLeft <= 0) return fail("INVALID_ACTION", "남은 힌트 없음", { key: "sudoku.noHints" });
    let index: number;
    if (payload === undefined || payload === null) {
      const empty: number[] = [];
      for (let i = 0; i < 81; i += 1) if (board.cells[i] === 0) empty.push(i);
      if (empty.length === 0) return fail("INVALID_ACTION", "빈 칸 없음");
      index = this.randomizer.pick(empty);
    } else {
      if (!isSudokuCellPayload(payload)) return fail("INVALID_ACTION", "칸 오류");
      index = sudokuIndex(payload.row, payload.col);
      if (board.cells[index] !== 0) return fail("INVALID_ACTION", "이미 채워진 칸", { key: "sudoku.filled" });
    }
    board.hintsLeft -= 1;
    board.hints += 1;
    const value = this.solution[index] ?? 0;
    this.fill(board, index, true);
    this.feedback(board, "hint", index, value);
    return ok([{ type: "sudoku:hint", payload: { playerId, row: sudokuRow(index), col: sudokuCol(index), value } }]);
  }

  // ---- anyone seated: vote to stop when someone takes too long ----
  private proposeEnd(playerId: string): ActionResult {
    if (this.endVote) return fail("INVALID_ACTION", "이미 투표 진행 중", { key: "voteOpen" });
    if (Date.now() < this.voteCooldownUntil) {
      const seconds = Math.ceil((this.voteCooldownUntil - Date.now()) / 1000);
      return fail("INVALID_ACTION", `부결 직후 · ${seconds}초 뒤 재발의 가능`, {
        key: "voteCooldown",
        params: { seconds },
      });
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
    // Cannot pass any more even if everyone still undecided says yes → rejected.
    const undecided = tally.connectedCount - tally.agreeCount - tally.rejectCount;
    if (tally.agreeCount + undecided < tally.needed) {
      this.endVote = null;
      this.voteCooldownUntil = Date.now() + END_VOTE_COOLDOWN_MS;
    }
  }

  /** Write the correct digit into my cell and clear my notes it makes pointless. */
  private fill(board: Board, index: number, hint: boolean): void {
    const value = this.solution[index] ?? 0;
    board.cells[index] = value;
    board.wrongMasks[index] = 0;
    if (hint) board.hintCells.add(index);
    // Convenience rule: the placed digit disappears from my notes in the same
    // row / column / box, and the filled cell loses all its notes.
    const bit = 1 << (value - 1);
    board.notes[index] = 0;
    for (const peer of sudokuPeers(index)) board.notes[peer] = (board.notes[peer] ?? 0) & ~bit;
    board.lastPlacement = {
      seq: this.nextSeq(),
      row: sudokuRow(index),
      col: sudokuCol(index),
      value,
      at: Date.now(),
      hint,
    };
    if (board.cells.every((cell) => cell !== 0)) {
      board.status = "done";
      board.finishedAt = Date.now();
      this.finishers += 1;
      board.place = this.finishers;
      if (this.finishRule === "first") this.finish();
      else this.checkAllFinished();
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

  private filledOf(board: Board): number {
    let filled = 0;
    for (let i = 0; i < 81; i += 1) if (this.givens[i] === 0 && board.cells[i] !== 0) filled += 1;
    return filled;
  }

  /** Completers by finishing order; then the rest by cells filled (ties share a rank). */
  private buildResult(): GameResult {
    const entries = this.players.map((p) => {
      const board = this.boards.get(p.id) ?? this.freshBoard();
      return { playerId: p.id, board, filled: this.filledOf(board), seat: p.seatIndex };
    });
    const done = entries
      .filter((e) => e.board.status === "done")
      .sort((l, r) => (l.board.place ?? 0) - (r.board.place ?? 0));
    const rest = entries
      .filter((e) => e.board.status !== "done")
      .sort((l, r) => r.filled - l.filled || l.board.mistakes - r.board.mistakes || l.seat - r.seat);
    const ranking: GameResult["ranking"] = done.map((e, i) => ({ playerId: e.playerId, rank: i + 1, scoreDelta: e.filled }));
    let rank = done.length;
    let previous: number | null = null;
    rest.forEach((e, i) => {
      if (previous === null || e.filled !== previous) {
        rank = done.length + i + 1;
        previous = e.filled;
      }
      ranking.push({ playerId: e.playerId, rank, scoreDelta: e.filled });
    });
    return {
      ranking,
      winnerPlayerIds: raceWinners(ranking, done.length),
      summary: this.stopped ? "투표로 끝났어요." : "모두 끝났어요.",
    };
  }

  private nextSeq(): number {
    this.seq += 1;
    return this.seq;
  }

  private feedback(board: Board, kind: SudokuActionFeedbackKind, index: number, value: number): void {
    board.lastResult = { seq: this.nextSeq(), kind, row: sudokuRow(index), col: sudokuCol(index), value };
  }

  getPublicState(): SudokuPublicState {
    return {
      phase: this.phase,
      difficulty: this.difficulty,
      grade: this.grade,
      givens: [...this.givens],
      givenCount: this.givens.filter((cell) => cell !== 0).length,
      mistakeLimit: this.mistakeLimit,
      hintsTotal: this.hintsTotal,
      showTimer: this.showTimer,
      finish: this.finishRule,
      startedAt: this.startedAt,
      endedAt: this.endedAt,
      // progress only — never anybody's cells
      players: this.players.map((p) => {
        const board = this.boards.get(p.id) ?? this.freshBoard();
        return {
          playerId: p.id,
          filled: this.filledOf(board),
          mistakes: board.mistakes,
          hints: board.hints,
          status: board.status,
          finishedAt: board.finishedAt,
          place: board.place,
        };
      }),
      // Secret while playing — revealed only once the game is over.
      solution: this.phase === "play" ? null : [...this.solution],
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

  getStateFor(playerId: string): SudokuPrivateState {
    const board = this.boards.get(playerId) ?? this.freshBoard();
    const view: SudokuBoardState = {
      cells: [...board.cells],
      hintCells: [...board.hintCells].sort((l, r) => l - r),
      wrongMasks: [...board.wrongMasks],
      mistakes: board.mistakes,
      hintsLeft: board.hintsLeft,
      remaining: sudokuRemainingCounts(board.cells),
      emptyCount: board.cells.filter((cell) => cell === 0).length,
      status: board.status,
      finishedAt: board.finishedAt,
      lastPlacement: board.lastPlacement ? { ...board.lastPlacement } : null,
    };
    return {
      // the table's boards, once I am no longer solving (never before)
      watch: this.phase === "play" && board.status !== "playing" && this.boards.has(playerId) ? this.watchView() : null,
      board: view,
      notes: [...board.notes],
      lastResult: board.lastResult ? { ...board.lastResult } : null,
    };
  }

  private watchView(): SudokuWatch {
    return {
      boards: Object.fromEntries(
        this.players.map((p) => {
          const board = this.boards.get(p.id) ?? this.freshBoard();
          return [p.id, { cells: [...board.cells], notes: [...board.notes], hintCells: [...board.hintCells].sort((l, r) => l - r) }];
        }),
      ),
    };
  }

  /** seated players who may watch: anyone no longer solving */
  getWatchers(): string[] {
    if (this.phase !== "play") return [];
    return this.players.filter((p) => this.boards.get(p.id)?.status !== "playing").map((p) => p.id);
  }

  getSpectatorState(): SudokuSpectatorState | undefined {
    return this.phase === "play" ? { watch: this.watchView() } : undefined;
  }

  // Nobody's action is awaited; a temporary drop only changes who can vote,
  // so an open vote is re-counted against the connected players.
  onPlayerLeave(playerId: string): void {
    this.disconnected.add(playerId);
    if (this.endVote) this.resolveEndVote();
  }

  onPlayerReturn(playerId: string): void {
    this.disconnected.delete(playerId);
    if (this.endVote) this.resolveEndVote();
  }

  // Permanent removal: their board goes with them, no id is left behind, and
  // if they were the last one still solving the game ends now.
  onPlayerRemoved(playerId: string): void {
    this.players = this.players.filter((p) => p.id !== playerId);
    this.boards.delete(playerId);
    this.disconnected.delete(playerId);
    if (this.endVote) {
      this.endVote.votes.delete(playerId);
      // the proposer is gone: nobody is left behind the proposal as a ghost
      if (this.endVote.proposedBy === playerId) this.endVote = null;
      else this.resolveEndVote();
    }
    this.checkAllFinished();
    // A finished game's ranking must not list the removed player either.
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
