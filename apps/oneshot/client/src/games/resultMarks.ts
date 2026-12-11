/* Which rows of a final ranking are "first" and "last".

   Ranks are competition ranks (1, 1, 3): tied players share one. So:
   - first = everyone on the best rank, plus anyone the server names a winner;
   - last  = called out only when ONE player of three or more holds the bottom
     rank alone — and never a winner. Three people tied on 4 points are three
     winners, not a winner, a runner-up and a "꼴찌". */
export type RankedRow = { playerId: string; rank: number };

export type ResultMarks<Row extends RankedRow = RankedRow> = {
  /** rows by rank, best first (ties keep the server's order) */
  ordered: Row[];
  first: ReadonlySet<string>;
  last: ReadonlySet<string>;
};

export const resultMarks = <Row extends RankedRow>(
  ranking: readonly Row[],
  winnerPlayerIds: readonly string[] = [],
): ResultMarks<Row> => {
  const ordered = [...ranking].sort((a, b) => a.rank - b.rank);
  const first = new Set<string>();
  const last = new Set<string>();
  if (ordered.length === 0) {
    return { ordered, first, last };
  }
  const bestRank = ordered[0]!.rank;
  for (const row of ordered) {
    if (row.rank === bestRank || winnerPlayerIds.includes(row.playerId)) {
      first.add(row.playerId);
    }
  }
  const bottom = ordered[ordered.length - 1]!;
  const aloneAtBottom = ordered.filter((row) => row.rank === bottom.rank).length === 1;
  if (ordered.length > 2 && aloneAtBottom && bottom.rank > bestRank && !first.has(bottom.playerId)) {
    last.add(bottom.playerId);
  }
  return { ordered, first, last };
};
