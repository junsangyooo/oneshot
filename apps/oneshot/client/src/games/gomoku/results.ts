import type { GomokuColor, GomokuPublicState, PartyRoomState } from "@oneshot/shared";
import { fmt } from "../../i18n";

/* Who sits on a colour, and how a gomoku game ended in words (the results
   card headline and reason). */
export const gomokuSeat = (pub: GomokuPublicState, color: GomokuColor): string | null =>
  color === "black" ? pub.blackId : pub.whiteId;

export const gomokuResultText = (
  t: (key: string) => string,
  pub: GomokuPublicState,
  roomState: PartyRoomState,
): { headline: string; reason: string } => {
  const result = pub.result;
  if (!result) return { headline: "", reason: "" };
  const reason = t(`gomoku.reason.${result.reason}`);
  if (!result.winner) return { headline: t("duel.draw"), reason };
  const id = gomokuSeat(pub, result.winner);
  const name = (id && roomState.players[id]?.nickname) || t(`gomoku.color.${result.winner}`);
  return { headline: fmt(t("duel.wins"), { name }), reason };
};
