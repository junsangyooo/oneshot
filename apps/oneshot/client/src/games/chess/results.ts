import type { ChessPublicState, PartyRoomState } from "@oneshot/shared";
import { fmt } from "../../i18n";

/* How a chess game ended, in words: the results card headline ("민수 승") and
   the reason ("체크메이트"). */
export const chessResultText = (
  t: (key: string) => string,
  pub: ChessPublicState,
  roomState: PartyRoomState,
): { headline: string; reason: string } => {
  const result = pub.result;
  if (!result) return { headline: "", reason: "" };
  const reason = t(`chess.reason.${result.reason}`);
  if (!result.winner) return { headline: t("duel.draw"), reason };
  const id = pub.players[result.winner];
  const name = (id && roomState.players[id]?.nickname) || t(`chess.color.${result.winner}`);
  return { headline: fmt(t("duel.wins"), { name }), reason };
};
