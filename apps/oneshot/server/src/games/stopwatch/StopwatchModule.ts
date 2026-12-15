import type {
  ErrorCode,
  ErrorDetail,
  GameAction,
  GameResult,
  PublicPlayerState,
  StopwatchClock,
  StopwatchMode,
  StopwatchOptions,
  StopwatchPhase,
  StopwatchPlayerPublic,
  StopwatchPrivateState,
  StopwatchPublicState,
} from "@oneshot/shared";
import {
  STOPWATCH_ACTIONS,
  STOPWATCH_MAX_RUN_MS,
  STOPWATCH_TOLERANCE_MS,
  defaultStopwatchSettings,
  isStopwatchSettings,
  stopwatchBetter,
  stopwatchRunsNeeded,
  stopwatchScore,
} from "@oneshot/shared";
import { EndVote, type EndVoteOutcome } from "../endVote";
import type { ActionResult, GameModule } from "../GameModule";

const ok = (): ActionResult => ({ ok: true });
const fail = (code: ErrorCode, message: string, detail?: ErrorDetail): ActionResult => ({
  ok: false,
  code,
  message,
  ...(detail ? { detail } : {}),
});

type Seat = {
  runs: number[];
  runningSince: number | null; // server clock when the current run started
  skipped: boolean;
};

// Stopwatch(스톱워치) — everyone runs their own stopwatch at once.
//
// Authoritative: the server decides every score and the ranking. The time of a
// run is the client's own measurement, accepted only within
// STOPWATCH_TOLERANCE_MS of the server's start→stop measurement (otherwise the
// server's own is used) — network delay must not decide a target-time race,
// and a tampered client cannot move a time by more than the tolerance.
//
// The game waits for every seated player. A dropped or idle straggler never
// stalls it: when ONE player is left the room offers the host its skip
// (getCurrentActorId / skipActor), and the end vote (connected players only,
// AGENTS §4-B) stops it at any time.
export class StopwatchModule implements GameModule<StopwatchOptions, StopwatchPublicState, StopwatchPrivateState> {
  readonly id = "stopwatch" as const;
  readonly minPlayers = 1;

  private players: PublicPlayerState[] = [];
  private phase: StopwatchPhase = "setup";
  private mode: StopwatchMode = defaultStopwatchSettings.mode;
  private targetMs = defaultStopwatchSettings.targetS * 1000;
  private clock: StopwatchClock = defaultStopwatchSettings.clock;
  private seats = new Map<string, Seat>();
  private disconnected = new Set<string>();
  private readonly endVote = new EndVote(() => this.connectedIds(), () => this.now());
  private stopped = false;
  private result: GameResult | null = null;
  /** injectable clock for tests */
  now: () => number = () => Date.now();

  start(input: { players: PublicPlayerState[]; options: StopwatchOptions; randomSeed: string }): void {
    if (input.players.length < this.minPlayers) throw new Error("Stopwatch requires a player");
    this.players = [...input.players].sort((l, r) => l.seatIndex - r.seatIndex);
    this.phase = "setup";
    this.mode = defaultStopwatchSettings.mode;
    this.targetMs = defaultStopwatchSettings.targetS * 1000;
    this.clock = defaultStopwatchSettings.clock;
    this.seats = new Map(this.players.map((p) => [p.id, { runs: [], runningSince: null, skipped: false }]));
    this.disconnected = new Set();
    this.endVote.reset();
    this.stopped = false;
    this.result = null;
  }

  handleAction(input: { playerId: string; action: GameAction; isHost: boolean }): ActionResult {
    const { playerId, action, isHost } = input;
    if (action.type === STOPWATCH_ACTIONS.configure) return this.configure(isHost, action.payload);
    const seat = this.seats.get(playerId);
    if (!seat) return fail("INVALID_ACTION", "참가자 아님");
    if (this.phase === "over") return fail("STALE_ACTION", "이미 끝난 게임");
    if (this.phase !== "play") return fail("INVALID_ACTION", "아직 시작 전");
    switch (action.type) {
      case STOPWATCH_ACTIONS.start:
        return this.startRun(seat);
      case STOPWATCH_ACTIONS.stop:
        return this.stopRun(seat, action.payload);
      case STOPWATCH_ACTIONS.proposeEnd:
        return this.proposeEnd(playerId);
      case STOPWATCH_ACTIONS.voteEnd:
        return this.voteEnd(playerId, action.payload);
      default:
        return fail("INVALID_ACTION", "지원하지 않는 동작");
    }
  }

  private configure(isHost: boolean, payload: unknown): ActionResult {
    // a second tap on [시작] crossing the first: a late duplicate, not an error
    if (this.phase !== "setup") return fail("STALE_ACTION", "이미 시작된 게임");
    if (!isHost) return fail("HOST_ONLY", "방장만 설정 가능");
    if (!isStopwatchSettings(payload)) return fail("INVALID_ACTION", "설정 오류");
    this.mode = payload.mode;
    this.targetMs = payload.targetS * 1000;
    this.clock = payload.clock;
    this.phase = "play";
    return ok();
  }

  private done(seat: Seat): boolean {
    return seat.skipped || seat.runs.length >= stopwatchRunsNeeded(this.mode);
  }

  private startRun(seat: Seat): ActionResult {
    // a double tap / a run already going / all runs used: a late tap, swallowed
    if (this.done(seat) || seat.runningSince !== null) return fail("STALE_ACTION", "이미 측정 중");
    seat.runningSince = this.now();
    return ok();
  }

  private stopRun(seat: Seat, payload: unknown): ActionResult {
    if (seat.runningSince === null) return fail("STALE_ACTION", "측정 중 아님");
    const server = this.now() - seat.runningSince;
    const claimed = (payload as { elapsedMs?: unknown } | null | undefined)?.elapsedMs;
    let elapsed = server;
    if (claimed !== undefined) {
      if (typeof claimed !== "number" || !Number.isFinite(claimed) || claimed < 0) {
        return fail("INVALID_ACTION", "시간 오류");
      }
      if (Math.abs(claimed - server) <= STOPWATCH_TOLERANCE_MS) elapsed = claimed;
    }
    seat.runningSince = null;
    seat.runs.push(Math.min(STOPWATCH_MAX_RUN_MS, Math.max(0, Math.round(elapsed))));
    this.checkAllDone();
    return ok();
  }

  // ---- end vote: anyone seated, majority of the connected ----
  private proposeEnd(playerId: string): ActionResult {
    const refusal = this.endVote.proposeRefusal();
    if (refusal) return refusal;
    this.applyVote(this.endVote.propose(playerId));
    return ok();
  }

  private voteEnd(playerId: string, payload: unknown): ActionResult {
    if (!this.endVote.isOpen()) return fail("INVALID_ACTION", "진행 중인 투표 없음", { key: "noVote" });
    const agree = (payload as { agree?: unknown } | null | undefined)?.agree;
    if (typeof agree !== "boolean") return fail("INVALID_ACTION", "투표 오류");
    this.applyVote(this.endVote.vote(playerId, agree));
    return ok();
  }

  private connectedIds(): string[] {
    return this.players.filter((p) => !this.disconnected.has(p.id)).map((p) => p.id);
  }

  // A passed vote stops the game: everyone still solving is ranked as they stand.
  private applyVote(outcome: EndVoteOutcome): void {
    if (outcome === "passed" && this.phase === "play") {
      this.stopped = true;
      this.finish();
    }
  }

  private checkAllDone(): void {
    if (this.phase !== "play" || this.players.length === 0) return;
    if (this.players.every((p) => this.done(this.seats.get(p.id)!))) this.finish();
  }

  private scoreOf(id: string): number | null {
    const seat = this.seats.get(id);
    if (!seat || seat.skipped) return null;
    return stopwatchScore(this.mode, seat.runs, this.targetMs);
  }

  /** standard competition ranks among the scored; unscored share the last rank */
  private ranks(): Map<string, number> {
    const scored = this.players.map((p) => ({ id: p.id, score: this.scoreOf(p.id) }));
    const ranks = new Map<string, number>();
    const withScore = scored.filter((e): e is { id: string; score: number } => e.score !== null);
    for (const e of withScore) {
      ranks.set(e.id, 1 + withScore.filter((o) => stopwatchBetter(this.mode, o.score, e.score)).length);
    }
    return ranks;
  }

  private finish(): void {
    const ranks = this.ranks();
    const seatOf = new Map(this.players.map((p, i) => [p.id, i]));
    const scoredCount = ranks.size;
    const ranking = this.players
      .map((p) => ({
        playerId: p.id,
        rank: ranks.get(p.id) ?? scoredCount + 1,
        scoreDelta: this.scoreOf(p.id) ?? 0,
      }))
      .sort((l, r) => l.rank - r.rank || seatOf.get(l.playerId)! - seatOf.get(r.playerId)!);
    this.phase = "over";
    this.endVote.close();
    for (const seat of this.seats.values()) seat.runningSince = null;
    this.result = {
      ranking,
      winnerPlayerIds: scoredCount > 0 ? ranking.filter((r) => r.rank === 1).map((r) => r.playerId) : [],
      summary: this.stopped ? "투표로 끝났어요." : "모두 멈췄어요.",
      // stopped before anyone finished: back to the lobby with a notice
      canceled: scoredCount === 0,
    };
  }

  getPublicState(): StopwatchPublicState {
    const ranks = this.ranks();
    const players: StopwatchPlayerPublic[] = this.players.map((p) => {
      const seat = this.seats.get(p.id)!;
      return {
        playerId: p.id,
        runs: [...seat.runs],
        running: seat.runningSince !== null,
        done: this.done(seat),
        score: this.scoreOf(p.id),
        rank: ranks.get(p.id) ?? null,
        skipped: seat.skipped,
      };
    });
    return {
      phase: this.phase,
      mode: this.mode,
      targetMs: this.targetMs,
      clock: this.clock,
      runsNeeded: stopwatchRunsNeeded(this.mode),
      players,
      endVote: this.endVote.view(),
      endVoteCooldownUntil: this.endVote.cooldownView(),
      stopped: this.stopped,
    };
  }

  getStateFor(): StopwatchPrivateState {
    return {};
  }

  // ---- the room's host skip / nudge ----
  // Offered for ONE remaining player at a time: a disconnected one first (so a
  // dropped seat plus an idle one cannot stall the game — the vote may never
  // reach a majority without the idle player), else the last one left.
  getCurrentActorId(): string | null {
    if (this.phase !== "play") return null;
    const left = this.players.filter((p) => !this.done(this.seats.get(p.id)!));
    const away = left.find((p) => this.disconnected.has(p.id));
    if (away) return away.id;
    return left.length === 1 ? left[0]!.id : null;
  }

  isTurnTimed(): boolean {
    return false;
  }

  skipActor(): ActionResult {
    const actor = this.getCurrentActorId();
    if (!actor) return fail("STALE_ACTION", "건너뛸 사람 없음");
    const seat = this.seats.get(actor)!;
    seat.skipped = true;
    seat.runningSince = null;
    this.checkAllDone();
    return ok();
  }

  onPlayerLeave(playerId: string): void {
    this.disconnected.add(playerId);
    this.applyVote(this.endVote.recount());
  }

  onPlayerReturn(playerId: string): void {
    this.disconnected.delete(playerId);
    this.applyVote(this.endVote.recount());
  }

  onPlayerRemoved(playerId: string): void {
    this.players = this.players.filter((p) => p.id !== playerId);
    this.seats.delete(playerId);
    this.disconnected.delete(playerId);
    // (a removed proposer closes the vote: no ghost id behind the proposal)
    this.applyVote(this.endVote.removePlayer(playerId));
    // they may have been the last one we were waiting on
    this.checkAllDone();
    if (this.result) this.finishAgain();
  }

  /** a finished game's ranking must not list a removed player */
  private finishAgain(): void {
    const stopped = this.stopped;
    this.phase = "play";
    this.stopped = stopped;
    this.finish();
  }

  isInSetup(): boolean {
    return this.phase === "setup";
  }

  isOver(): GameResult | null {
    return this.result;
  }
}
