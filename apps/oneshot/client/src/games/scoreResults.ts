import type { AlloutPublicState, DicePublicState, PartyRoomState, UpstagePublicState } from "@oneshot/shared";
import { fmt, lookup } from "../i18n";
import type { Lang } from "../i18n";
import type { GameResultView } from "./registry";

/* Final-results copy for the scored party games (주사위 · 업스테이지 · 올아웃).
   The default screen already names the winner and lists the totals; these add
   the two things it could not say:
   - the game was stopped by an end vote before its last round, and
   - (dice) why one of two equal totals ranks above the other, and whether a
     throw counted by its sum or its product. */

const scoreOf = (roomState: PartyRoomState) => {
  const ranking = roomState.activeGame?.result?.ranking ?? [];
  const scores = new Map(ranking.map((row) => [row.playerId, row.scoreDelta]));
  return (playerId: string): string | undefined => scores.get(playerId)?.toLocaleString();
};

const earlyLine = (lang: Lang, played: number, total: number): string | undefined =>
  played < total ? (lookup(lang, "results.endedByVote") ?? undefined) : undefined;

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
    summary: [modeLine, earlyLine(lang, played, pub.totalRounds)].filter(Boolean).join(" · "),
    valueOf: scoreOf(roomState),
    subOf: (playerId) =>
      split.has(playerId) ? fmt(lookup(lang, "dice.result.pips") ?? "", { n: pips.get(playerId) ?? 0 }) : undefined,
  };
};

export const upstageResultView = (roomState: PartyRoomState, lang: Lang): GameResultView | null => {
  const pub = roomState.activeGame?.publicState as UpstagePublicState | undefined;
  if (!pub || typeof pub.totalHands !== "number") return null;
  const summary = earlyLine(lang, pub.handNumber, pub.totalHands);
  return summary ? { summary, valueOf: scoreOf(roomState) } : null;
};

export const alloutResultView = (roomState: PartyRoomState, lang: Lang): GameResultView | null => {
  const pub = roomState.activeGame?.publicState as AlloutPublicState | undefined;
  if (!pub || typeof pub.totalRounds !== "number") return null;
  const summary = earlyLine(lang, pub.roundNumber, pub.totalRounds);
  return summary ? { summary, valueOf: scoreOf(roomState) } : null;
};
