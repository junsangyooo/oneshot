import type { EndVoteTally, EndVoteView, ErrorCode, ErrorDetail } from "@oneshot/shared";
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
 * The early-end vote every ranked game shares (dice, allout, upstage, tile,
 * stopwatch, sudoku, loop). Strict majority of the CONNECTED seated players
 * passes it; once it can no longer pass it is rejected and nobody may
 * re-propose for END_VOTE_COOLDOWN_MS.
 *
 * The game owns WHO may propose/vote (seated, phase, "from round 2"…) and
 * what "passed" does (finish / cancel). The vote owns the counting and every
 * lifecycle rule that used to be copied seven times:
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
