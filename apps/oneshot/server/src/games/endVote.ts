import type { EndVoteTally } from "@oneshot/shared";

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
