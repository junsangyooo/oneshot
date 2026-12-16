import type { PartyRoomState, UpstagePublicState } from "@oneshot/shared";
import type { Lang } from "../../i18n";
import type { GameResultView } from "../manifest";
import { endedEarlyLine, scoreValueOf } from "../scoreResults";

/* Final-results copy: only an early end by vote needs saying. */
export const upstageResultView = (roomState: PartyRoomState, lang: Lang): GameResultView | null => {
  const pub = roomState.activeGame?.publicState as UpstagePublicState | undefined;
  if (!pub || typeof pub.totalHands !== "number") return null;
  const summary = endedEarlyLine(lang, pub.handNumber, pub.totalHands);
  return summary ? { summary, valueOf: scoreValueOf(roomState) } : null;
};
