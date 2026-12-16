import type { DicePublicState, PartyRoomState } from "@oneshot/shared";
import { fmt, lookup } from "../../i18n";
import type { Lang } from "../../i18n";
import type { GameResultView } from "../manifest";
import { endedEarlyLine, scoreValueOf } from "../scoreResults";

/* Final-results copy: how a throw counted (합 / 곱), an early end by vote, and
   why one of two equal totals ranks above the other (the pips rolled). */
export const diceResultView = (roomState: PartyRoomState, lang: Lang): GameResultView | null => {
  const pub = roomState.activeGame?.publicState as DicePublicState | undefined;
  const ranking = roomState.activeGame?.result?.ranking ?? [];
  if (!pub || !Array.isArray(pub.players)) return null;
  const pips = new Map(pub.players.map((p) => [p.playerId, p.pipTotal]));
  const rankOf = new Map(ranking.map((row) => [row.playerId, row.rank]));
  // Equal totals with different places were split by the pips rolled: say so on
  // exactly those rows (a full tie shares the place and needs no explanation).
  const split = new Set<string>();
  for (const row of ranking) {
    const peers = ranking.filter((other) => other.scoreDelta === row.scoreDelta);
    if (new Set(peers.map((peer) => rankOf.get(peer.playerId))).size > 1) split.add(row.playerId);
  }
  // rounds that were scored: the vote can stop a round that is still rolling
  const played = pub.players.every((p) => p.roundRank != null) ? pub.roundNumber : pub.roundNumber - 1;
  // how a throw counted (합 / 곱), then whether a vote cut it short
  const modeLine = lookup(lang, `dice.mode.line.${pub.mode === "product" ? "product" : "sum"}`) ?? undefined;
  return {
    summary: [modeLine, endedEarlyLine(lang, played, pub.totalRounds)].filter(Boolean).join(" · "),
    valueOf: scoreValueOf(roomState),
    subOf: (playerId) =>
      split.has(playerId) ? fmt(lookup(lang, "dice.result.pips") ?? "", { n: pips.get(playerId) ?? 0 }) : undefined,
  };
};
