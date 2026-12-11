import type {
  ErrorCode,
  ErrorDetail,
  GameAction,
  GameResult,
  PublicPlayerState,
  SudokuActionFeedbackKind,
  SudokuCellEvent,
  SudokuDifficulty,
  SudokuOptions,
  SudokuPhase,
  SudokuPrivateState,
  SudokuPublicState,
} from "@oneshot/shared";
import {
  END_VOTE_COOLDOWN_MS,
  SUDOKU_ACTIONS,
  SUDOKU_DIFFICULTIES,
  SUDOKU_HINTS_MAX,
  SUDOKU_MISTAKE_LIMIT_MAX,
  defaultSudokuOptions,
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

type Tally = { placed: number; mistakes: number; hints: number };

// Sudoku(스도쿠) — cooperative: everyone fills ONE shared board, no turns.
//
// Authoritative: the puzzle is generated from the injected seed and the
// solution never leaves this module while the game is in play (it is revealed
// in public state only after the game ended). Pencil notes are per player and
// private (getStateFor only).
//
// There is no phase that waits on a specific player, so a disconnect or a kick
// can never stall the game: onPlayerLeave/Return are no-ops and
// onPlayerRemoved only scrubs that player's id (their filled cells stay).
//
// The room does not forward ActionResult.events, so everything the UI needs is
// mirrored into state: `lastMistake` / `lastPlacement` (public, seq-stamped)
// and `lastResult` (private — soft outcomes like "already filled").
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
  private hintsLeft = defaultSudokuOptions.hints;
  private showTimer = defaultSudokuOptions.showTimer;

  private solution: number[] = []; // SECRET while phase === "play"
  private givens: number[] = [];
  private cells: number[] = [];
  private filledBy: Array<string | null> = [];
  private hintCells = new Set<number>();
  private wrongMasks: number[] = [];
  private mistakes = 0;
  private startedAt = 0;
  private endedAt: number | null = null;

  private tallies = new Map<string, Tally>();
  private notes = new Map<string, number[]>();
  private lastResults = new Map<string, NonNullable<SudokuPrivateState["lastResult"]>>();
  private lastMistake: SudokuCellEvent | null = null;
  private lastPlacement: (SudokuCellEvent & { hint: boolean }) | null = null;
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
    this.hintsLeft = this.hintsTotal;
    this.showTimer = typeof raw.showTimer === "boolean" ? raw.showTimer : defaultSudokuOptions.showTimer;

    this.players = [...input.players].sort((l, r) => l.seatIndex - r.seatIndex);
    this.randomizer = new Randomizer(`${input.randomSeed}:play`);

    const generated = generateSudoku(input.randomSeed, this.difficulty);
    this.solution = generated.solution;
    this.grade = generated.grade;
    this.givens = [...generated.puzzle];
    this.cells = [...generated.puzzle];
    this.filledBy = Array<string | null>(81).fill(null);
    this.hintCells = new Set();
    this.wrongMasks = Array<number>(81).fill(0);
    this.mistakes = 0;
    this.phase = "play";
    this.startedAt = Date.now();
    this.endedAt = null;

    this.tallies = new Map(this.players.map((p) => [p.id, { placed: 0, mistakes: 0, hints: 0 }]));
    this.notes = new Map(this.players.map((p) => [p.id, Array<number>(81).fill(0)]));
    this.lastResults = new Map();
    this.lastMistake = null;
    this.lastPlacement = null;
    this.seq = 0;
    this.result = null;
    this.endVote = null;
    this.voteCooldownUntil = 0;
    this.disconnected = new Set();
    this.stopped = false;
  }

  handleAction(input: { playerId: string; action: GameAction; isHost: boolean }): ActionResult {
    const { playerId, action } = input;
    if (!this.tallies.has(playerId)) return fail("INVALID_ACTION", "참가자 아님");
    // A late input that crossed the end of the game: stale, not an error.
    if (this.phase !== "play") return fail("STALE_ACTION", "이미 끝난 게임");
    switch (action.type) {
      case SUDOKU_ACTIONS.place:
        return this.place(playerId, action.payload);
      case SUDOKU_ACTIONS.note:
        return this.note(playerId, action.payload);
      case SUDOKU_ACTIONS.clearNotes:
        return this.clearNotes(playerId, action.payload);
      case SUDOKU_ACTIONS.hint:
        return this.hint(playerId, action.payload);
      case SUDOKU_ACTIONS.proposeEnd:
        return this.proposeEnd(playerId);
      case SUDOKU_ACTIONS.voteEnd:
        return this.voteEnd(playerId, action.payload);
      default:
        return fail("INVALID_ACTION", "지원하지 않는 동작");
    }
  }

  // ---- place a digit: right = permanent + credited, wrong = shared mistake ----
  private place(playerId: string, payload: unknown): ActionResult {
    if (!isSudokuPlacePayload(payload)) return fail("INVALID_ACTION", "칸 또는 숫자 오류");
    const { row, col, value } = payload;
    const index = sudokuIndex(row, col);

    // Someone got there first — soft result, never a mistake.
    if (this.cells[index] !== 0) {
      this.feedback(playerId, "alreadyFilled", index, value);
      return ok([{ type: "sudoku:alreadyFilled", payload: { playerId, row, col, value } }]);
    }

    if (this.solution[index] !== value) {
      const bit = 1 << (value - 1);
      // Already proven wrong for this cell — everyone can see it, so a repeat costs nothing.
      if ((this.wrongMasks[index] ?? 0) & bit) {
        this.feedback(playerId, "knownWrong", index, value);
        return ok([{ type: "sudoku:knownWrong", payload: { playerId, row, col, value } }]);
      }
      this.wrongMasks[index] = (this.wrongMasks[index] ?? 0) | bit;
      this.mistakes += 1;
      this.tally(playerId).mistakes += 1;
      this.lastMistake = { seq: this.nextSeq(), playerId, row, col, value, at: Date.now() };
      this.feedback(playerId, "wrong", index, value);
      if (this.mistakeLimit > 0 && this.mistakes >= this.mistakeLimit) this.finish("lost");
      return ok([
        { type: "sudoku:mistake", payload: { playerId, row, col, value, mistakes: this.mistakes } },
      ]);
    }

    this.tally(playerId).placed += 1;
    this.fill(index, playerId, false);
    this.feedback(playerId, "placed", index, value);
    return ok([{ type: "sudoku:placed", payload: { playerId, row, col, value } }]);
  }

  // ---- private pencil notes ----
  private note(playerId: string, payload: unknown): ActionResult {
    if (!isSudokuNotePayload(payload)) return fail("INVALID_ACTION", "칸 또는 숫자 오류");
    const index = sudokuIndex(payload.row, payload.col);
    if (this.cells[index] !== 0) return fail("INVALID_ACTION", "채워진 칸은 메모 불가", { key: "sudoku.noteFilled" });
    const mine = this.notesOf(playerId);
    const bit = 1 << (payload.value - 1);
    const current = mine[index] ?? 0;
    const on = payload.on ?? (current & bit) === 0;
    mine[index] = on ? current | bit : current & ~bit;
    return okPrivate();
  }

  private clearNotes(playerId: string, payload: unknown): ActionResult {
    if (!isSudokuCellPayload(payload)) return fail("INVALID_ACTION", "칸 오류");
    this.notesOf(playerId)[sudokuIndex(payload.row, payload.col)] = 0;
    return okPrivate();
  }

  // ---- shared hint: reveal one correct cell (the asked one, else a random empty one) ----
  private hint(playerId: string, payload: unknown): ActionResult {
    if (this.hintsLeft <= 0) return fail("INVALID_ACTION", "남은 힌트 없음", { key: "sudoku.noHints" });
    let index: number;
    if (payload === undefined || payload === null) {
      const empty: number[] = [];
      for (let i = 0; i < 81; i += 1) if (this.cells[i] === 0) empty.push(i);
      if (empty.length === 0) return fail("INVALID_ACTION", "빈 칸 없음");
      index = this.randomizer.pick(empty);
    } else {
      if (!isSudokuCellPayload(payload)) return fail("INVALID_ACTION", "칸 오류");
      index = sudokuIndex(payload.row, payload.col);
      if (this.cells[index] !== 0) return fail("INVALID_ACTION", "이미 채워진 칸", { key: "sudoku.filled" });
    }
    this.hintsLeft -= 1;
    this.tally(playerId).hints += 1;
    this.fill(index, playerId, true);
    const value = this.cells[index] ?? 0;
    this.feedback(playerId, "hint", index, value);
    return ok([
      { type: "sudoku:hint", payload: { playerId, row: sudokuRow(index), col: sudokuCol(index), value } },
    ]);
  }

  // ---- anyone: vote to stop a puzzle nobody wants to finish ----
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
      this.finish("lost");
      return;
    }
    // Cannot pass any more even if everyone still undecided says yes → rejected.
    const undecided = tally.connectedCount - tally.agreeCount - tally.rejectCount;
    if (tally.agreeCount + undecided < tally.needed) {
      this.endVote = null;
      this.voteCooldownUntil = Date.now() + END_VOTE_COOLDOWN_MS;
    }
  }

  /** Write the correct digit into a cell and run the note auto-clear for everyone. */
  private fill(index: number, playerId: string, hint: boolean): void {
    const value = this.solution[index] ?? 0;
    this.cells[index] = value;
    this.wrongMasks[index] = 0;
    // Hint cells are nobody's contribution.
    this.filledBy[index] = hint ? null : playerId;
    if (hint) this.hintCells.add(index);

    // Convenience rule: the placed digit disappears from EVERY player's notes
    // in the same row / column / box, and the filled cell loses all its notes.
    const bit = 1 << (value - 1);
    const peers = sudokuPeers(index);
    for (const mine of this.notes.values()) {
      mine[index] = 0;
      for (const peer of peers) mine[peer] = (mine[peer] ?? 0) & ~bit;
    }

    this.lastPlacement = {
      seq: this.nextSeq(),
      playerId,
      row: sudokuRow(index),
      col: sudokuCol(index),
      value,
      at: Date.now(),
      hint,
    };
    if (this.cells.every((cell) => cell !== 0)) this.finish("won");
  }

  private finish(phase: "won" | "lost"): void {
    this.phase = phase;
    this.endVote = null;
    this.endedAt = Date.now();
    this.result = this.buildResult();
  }

  /** Cooperative outcome; the ranking is by contribution (cells placed − mistakes). */
  private buildResult(): GameResult {
    const scored = this.players.map((p) => {
      const t = this.tally(p.id);
      return { playerId: p.id, score: t.placed - t.mistakes, placed: t.placed, seat: p.seatIndex };
    });
    scored.sort((l, r) => r.score - l.score || r.placed - l.placed || l.seat - r.seat);
    let rank = 0;
    let previous: number | null = null;
    const ranking = scored.map((entry, position) => {
      if (previous === null || entry.score !== previous) {
        rank = position + 1;
        previous = entry.score;
      }
      return { playerId: entry.playerId, rank, scoreDelta: entry.score };
    });
    return {
      ranking,
      winnerPlayerIds: this.phase === "won" ? this.players.map((p) => p.id) : [],
      summary:
        this.phase === "won"
          ? "스도쿠를 함께 완성했어요!"
          : this.stopped
            ? "투표로 그만뒀어요."
            : "실수 한도를 넘어 실패했어요.",
    };
  }

  private nextSeq(): number {
    this.seq += 1;
    return this.seq;
  }

  private tally(playerId: string): Tally {
    let tally = this.tallies.get(playerId);
    if (!tally) {
      tally = { placed: 0, mistakes: 0, hints: 0 };
      this.tallies.set(playerId, tally);
    }
    return tally;
  }

  private notesOf(playerId: string): number[] {
    let mine = this.notes.get(playerId);
    if (!mine) {
      mine = Array<number>(81).fill(0);
      this.notes.set(playerId, mine);
    }
    return mine;
  }

  private feedback(playerId: string, kind: SudokuActionFeedbackKind, index: number, value: number): void {
    this.lastResults.set(playerId, {
      seq: this.nextSeq(),
      kind,
      row: sudokuRow(index),
      col: sudokuCol(index),
      value,
    });
  }

  getPublicState(): SudokuPublicState {
    return {
      phase: this.phase,
      difficulty: this.difficulty,
      grade: this.grade,
      givens: [...this.givens],
      cells: [...this.cells],
      filledBy: [...this.filledBy],
      hintCells: [...this.hintCells].sort((l, r) => l - r),
      wrongMasks: [...this.wrongMasks],
      mistakes: this.mistakes,
      mistakeLimit: this.mistakeLimit,
      hintsLeft: this.hintsLeft,
      hintsTotal: this.hintsTotal,
      remaining: sudokuRemainingCounts(this.cells),
      emptyCount: this.cells.filter((cell) => cell === 0).length,
      showTimer: this.showTimer,
      startedAt: this.startedAt,
      endedAt: this.endedAt,
      players: this.players.map((p) => ({ playerId: p.id, ...this.tally(p.id) })),
      lastMistake: this.lastMistake ? { ...this.lastMistake } : null,
      lastPlacement: this.lastPlacement ? { ...this.lastPlacement } : null,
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
    const mine = this.notes.get(playerId);
    const last = this.lastResults.get(playerId);
    return {
      notes: mine ? [...mine] : Array<number>(81).fill(0),
      lastResult: last ? { ...last } : null,
    };
  }

  // No phase waits on a specific player; a temporary drop only changes who
  // can vote, so an open vote is re-counted against the connected players.
  onPlayerLeave(playerId: string): void {
    this.disconnected.add(playerId);
    if (this.endVote) this.resolveEndVote();
  }

  onPlayerReturn(playerId: string): void {
    this.disconnected.delete(playerId);
    if (this.endVote) this.resolveEndVote();
  }

  // Permanent removal: the cells they filled STAY on the board, but every
  // reference to their id is scrubbed so no ghost remains in public state.
  onPlayerRemoved(playerId: string): void {
    this.players = this.players.filter((p) => p.id !== playerId);
    this.tallies.delete(playerId);
    this.notes.delete(playerId);
    this.lastResults.delete(playerId);
    this.disconnected.delete(playerId);
    if (this.endVote) {
      this.endVote.votes.delete(playerId);
      // the proposer is gone: nobody is left behind the proposal as a ghost
      if (this.endVote.proposedBy === playerId) this.endVote = null;
      else this.resolveEndVote();
    }
    this.filledBy = this.filledBy.map((by) => (by === playerId ? null : by));
    if (this.lastMistake?.playerId === playerId) this.lastMistake = { ...this.lastMistake, playerId: null };
    if (this.lastPlacement?.playerId === playerId) this.lastPlacement = { ...this.lastPlacement, playerId: null };
    // A finished game's ranking must not list the removed player either.
    if (this.result) this.result = this.buildResult();
  }

  isOver(): GameResult | null {
    return this.result;
  }
}
