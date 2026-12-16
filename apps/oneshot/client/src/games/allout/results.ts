import type { AlloutPublicState, PartyRoomState } from "@oneshot/shared";
import type { Lang } from "../../i18n";
import type { GameResultView } from "../manifest";
import { endedEarlyLine, scoreValueOf } from "../scoreResults";

/* Final-results copy: only an early end by vote needs saying. */
export const alloutResultView = (roomState: PartyRoomState, lang: Lang): GameResultView | null => {
  const pub = roomState.activeGame?.publicState as AlloutPublicState | undefined;
  if (!pub || typeof pub.totalRounds !== "number") return null;
  const summary = endedEarlyLine(lang, pub.roundNumber, pub.totalRounds);
  return summary ? { summary, valueOf: scoreValueOf(roomState) } : null;
};
