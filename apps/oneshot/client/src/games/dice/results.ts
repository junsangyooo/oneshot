import type { DicePublicState, PartyRoomState } from "@oneshot/shared";
import { lookup } from "../../i18n";
import type { Lang } from "../../i18n";
import type { GameResultView } from "../manifest";
import { endedEarlyLine, scoreValueOf } from "../scoreResults";

/* Final-results copy: how a throw counted (합 / 곱) and an early end by vote. */
export const diceResultView = (roomState: PartyRoomState, lang: Lang): GameResultView | null => {
  const pub = roomState.activeGame?.publicState as DicePublicState | undefined;
  if (!pub || !Array.isArray(pub.players)) return null;
  // rounds that were scored: the vote can stop a round that is still rolling
  const played = pub.players.every((p) => p.roundRank != null) ? pub.roundNumber : pub.roundNumber - 1;
  // how a throw counted (합 / 곱), then whether a vote cut it short
  const modeLine = lookup(lang, `dice.mode.line.${pub.mode === "product" ? "product" : "sum"}`) ?? undefined;
  return {
    summary: [modeLine, endedEarlyLine(lang, played, pub.totalRounds)].filter(Boolean).join(" · "),
    valueOf: scoreValueOf(roomState),
  };
};
