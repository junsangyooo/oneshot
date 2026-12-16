import type { EndVoteTally, EndVoteView, ErrorCode, ErrorDetail, GameResult } from "@oneshot/shared";
import { END_VOTE_COOLDOWN_MS } from "@oneshot/shared";

/** Vote-chip numbers ("찬성 n / 접속 N · 과반 m"). The base is the CONNECTED
 * players only (AGENTS §4-B): a dropped player cannot vote, so counting them
 * would let one disconnect deadlock the vote. */
export const endVoteTally = (
  votes: ReadonlyMap<string, boolean>,
  connectedIds: readonly string[],
): EndVoteTally => {
  let agreeCount = 0;
  let rejectCount = 0;
  for (const id of connectedIds) {
    const vote = votes.get(id);
    if (vote === true) agreeCount += 1;
    else if (vote === false) rejectCount += 1;
  }
  const connectedCount = connectedIds.length;
  return { agreeCount, rejectCount, connectedCount, needed: Math.floor(connectedCount / 2) + 1 };
};

/** What a resolve did: nothing open / still open / passed (the game must end
 * now) / rejected (closed, re-propose cooldown started). */
export type EndVoteOutcome = "none" | "open" | "passed" | "rejected";

export type EndVoteRefusal = { ok: false; code: ErrorCode; message: string; detail?: ErrorDetail };

/**
 * The early-end vote count (strict majority of the CONNECTED seated players
 * passes it; once it can no longer pass it is rejected and nobody may
 * re-propose for END_VOTE_COOLDOWN_MS). TableEndVote below runs it for the
 * room; this class only counts.
 *
 * Lifecycle rules:
 * - a drop or a return re-counts against the new connected base (one return
 *   can push an agree-majority over the line);
 * - a removed (kicked / forfeited) voter's ballot is gone, and a removed
 *   PROPOSER closes the vote — no ghost id is ever left in `proposedBy`.
 */
export class EndVote {
  private open: { proposedBy: string; votes: Map<string, boolean> } | null = null;
  private cooldownUntil = 0;

  /** voters: the seated players whose ballots count right now (connected). */
  constructor(
    private readonly voters: () => readonly string[],
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** New game: no vote, no cooldown. */
  reset(): void {
    this.open = null;
    this.cooldownUntil = 0;
  }

  /** The game ended some other way: drop any open vote. */
  close(): void {
    this.open = null;
  }

  isOpen(): boolean {
    return this.open !== null;
  }

  /** Why a new proposal is refused right now (open vote / cooldown), or null. */
  proposeRefusal(): EndVoteRefusal | null {
    if (this.open) return { ok: false, code: "INVALID_ACTION", message: "이미 투표 진행 중", detail: { key: "voteOpen" } };
    const now = this.now();
    if (now < this.cooldownUntil) {
      const seconds = Math.ceil((this.cooldownUntil - now) / 1000);
      return {
        ok: false,
        code: "INVALID_ACTION",
        message: `부결 직후 · ${seconds}초 뒤 재발의 가능`,
        detail: { key: "voteCooldown", params: { seconds } },
      };
    }
    return null;
  }

  /** Opens the vote with the proposer's agree (check proposeRefusal first). */
  propose(playerId: string): EndVoteOutcome {
    this.open = { proposedBy: playerId, votes: new Map([[playerId, true]]) };
    return this.resolve();
  }

  /** Records a ballot (the game has checked the voter may vote). */
  vote(playerId: string, agree: boolean): EndVoteOutcome {
    if (!this.open) return "none";
    this.open.votes.set(playerId, agree);
    return this.resolve();
  }

  /** A voter's socket dropped or came back: re-count. */
  recount(): EndVoteOutcome {
    return this.resolve();
  }

  /** Permanently removed from the table (kick / forfeit). */
  removePlayer(playerId: string): EndVoteOutcome {
    if (!this.open) return "none";
    if (this.open.proposedBy === playerId) {
      // Nobody stands behind the proposal any more: close it, no cooldown.
      this.open = null;
      return "none";
    }
    this.open.votes.delete(playerId);
    return this.resolve();
  }

  view(): EndVoteView | null {
    if (!this.open) return null;
    return {
      proposedBy: this.open.proposedBy,
      votes: Object.fromEntries(this.open.votes),
      ...endVoteTally(this.open.votes, this.voters()),
    };
  }

  /** Re-propose blocked until (epoch ms), or null. */
  cooldownView(): number | null {
    return this.cooldownUntil > this.now() ? this.cooldownUntil : null;
  }

  private resolve(): EndVoteOutcome {
    if (!this.open) return "none";
    const tally = endVoteTally(this.open.votes, this.voters());
    if (tally.connectedCount === 0) {
      // Nobody can vote at all: let it lapse quietly.
      this.open = null;
      return "none";
    }
    if (tally.agreeCount >= tally.needed) {
      this.open = null;
      return "passed";
    }
    // Cannot pass any more even if everyone still undecided says yes.
    const undecided = tally.connectedCount - tally.agreeCount - tally.rejectCount;
    if (tally.agreeCount + undecided < tally.needed) {
      this.open = null;
      this.cooldownUntil = this.now() + END_VOTE_COOLDOWN_MS;
      return "rejected";
    }
    return "open";
  }
}

/** A game's part of the room's end vote (GameModule.endVote). The room owns
 * the ballots, the connected base, the cooldown and every lifecycle re-count;
 * the game only says WHEN a vote may open and what "passed" does. */
export type EndVoteHooks = {
  /** Why this SEATED player may not open a vote right now (setup / ended
   * phase, dice "from round 2"…), or null. */
  canPropose(playerId: string): EndVoteRefusal | null;
  /** The vote passed: end the game now — ranked when something was scored,
   * `canceled` otherwise. Never called once isOver() has a result. */
  finish(): void;
};

type VoteGame = { endVote?: EndVoteHooks; isOver(): GameResult | null };
export type VoteAnswer = { ok: true } | EndVoteRefusal;

/**
 * The early-end vote of the running game, at room level (room:proposeEnd /
 * room:voteEnd). One copy for every game that has one — dice, allout,
 * upstage, tile, stopwatch, sudoku, loop:
 * - only seated players propose and vote (a race racer who finished or gave
 *   up still sits and votes); spectators watch the tally;
 * - the base is the CONNECTED seated players, re-counted on every drop,
 *   return, kick, leave and forfeit (`recount` / `removePlayer`);
 * - a rejected vote starts a cooldown for everyone; a removed proposer
 *   closes the vote with no cooldown;
 * - a passed vote calls the game's `finish()` once.
 * Late messages (the vote already resolved, a crossed proposal, a seat that
 * is gone) answer STALE_ACTION; the game's own refusals keep their detail.
 */
export class TableEndVote {
  private readonly vote: EndVote;

  constructor(
    private readonly table: {
      /** the running game (null = none) */
      game: () => VoteGame | null;
      /** seated players whose ballots count right now (connected) */
      voters: () => readonly string[];
      /** holds a seat at the running game */
      seated: (playerId: string) => boolean;
      now?: () => number;
    },
  ) {
    this.vote = new EndVote(table.voters, table.now);
  }

  /** New game: no vote, no cooldown. */
  reset(): void {
    this.vote.reset();
  }

  /** The game ended some other way: drop any open vote. */
  close(): void {
    this.vote.close();
  }

  propose(playerId: string): VoteAnswer {
    const hooks = this.hooksFor(playerId);
    if (!hooks.ok) return hooks;
    const refusal = hooks.hooks.canPropose(playerId);
    if (refusal) return refusal;
    // someone else's proposal crossed mine on the wire: that vote is open now
    if (this.vote.isOpen()) return stale("이미 투표 진행 중", { key: "voteOpen" });
    const cooldown = this.vote.proposeRefusal();
    if (cooldown) return cooldown;
    this.apply(this.vote.propose(playerId));
    return { ok: true };
  }

  cast(playerId: string, agree: boolean): VoteAnswer {
    const hooks = this.hooksFor(playerId);
    if (!hooks.ok) return hooks;
    // it resolved while my ballot was on the wire
    if (!this.vote.isOpen()) return stale("진행 중인 투표 없음", { key: "noVote" });
    this.apply(this.vote.vote(playerId, agree));
    return { ok: true };
  }

  /** A seated player's socket dropped or came back. */
  recount(): void {
    this.apply(this.vote.recount());
  }

  /** A seat left the table for good (kick, leave, forfeit). Call after the
   * seat is gone from `voters`. */
  removePlayer(playerId: string): void {
    this.apply(this.vote.removePlayer(playerId));
  }

  /** What the room state carries (undefined = the game has no end vote). */
  view(): { endVote: EndVoteView | null; endVoteCooldownUntil: number | null } | undefined {
    const game = this.table.game();
    if (!game?.endVote) return undefined;
    // a game that ended some other way has no vote left to answer
    if (game.isOver()) return { endVote: null, endVoteCooldownUntil: null };
    return { endVote: this.vote.view(), endVoteCooldownUntil: this.vote.cooldownView() };
  }

  private hooksFor(playerId: string): { ok: true; hooks: EndVoteHooks } | EndVoteRefusal {
    const game = this.table.game();
    if (!game || game.isOver()) return stale("진행 중인 게임 없음");
    if (!game.endVote) return { ok: false, code: "INVALID_ACTION", message: "끝내기 투표가 없는 게임" };
    if (!this.table.seated(playerId)) return stale("관전 중에는 할 수 없음", { key: "watching" });
    return { ok: true, hooks: game.endVote };
  }

  private apply(outcome: EndVoteOutcome): void {
    if (outcome !== "passed") return;
    const game = this.table.game();
    if (game?.endVote && !game.isOver()) game.endVote.finish();
  }
}

const stale = (message: string, detail?: ErrorDetail): EndVoteRefusal => ({
  ok: false,
  code: "STALE_ACTION",
  message,
  ...(detail ? { detail } : {}),
});

/** A game's "not now" for canPropose (INVALID_ACTION, localized by detail). */
export const voteRefusal = (message: string, key?: string): EndVoteRefusal => ({
  ok: false,
  code: "INVALID_ACTION",
  message,
  ...(key ? { detail: { key } } : {}),
});
