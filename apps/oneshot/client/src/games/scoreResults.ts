import type { PartyRoomState } from "@oneshot/shared";
import { lookup } from "../i18n";
import type { Lang } from "../i18n";

/* Shared by the scored party games' results copy (dice · upstage · allout,
   each in its own results.ts). The default screen already names the winner
   and lists the totals; these say the two things it could not:
   - the game was stopped by an end vote before its last round, and
   - (dice) why one of two equal totals ranks above the other. */

/** a row's value: the server's total for that player */
export const scoreValueOf = (roomState: PartyRoomState) => {
  const ranking = roomState.activeGame?.result?.ranking ?? [];
  const scores = new Map(ranking.map((row) => [row.playerId, row.scoreDelta]));
  return (playerId: string): string | undefined => scores.get(playerId)?.toLocaleString();
};

/** "투표로 종료" when fewer rounds were played than set */
export const endedEarlyLine = (lang: Lang, played: number, total: number): string | undefined =>
  played < total ? (lookup(lang, "results.endedByVote") ?? undefined) : undefined;
