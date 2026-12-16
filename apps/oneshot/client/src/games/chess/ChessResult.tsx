import { useState } from "react";
import type { ChessColor, ChessPublicState } from "@oneshot/shared";
import { fmt, useT } from "../../i18n";
import type { GameScreenProps } from "../manifest";
import { ChessGameScreen } from "./ChessGameScreen";
import { chessResultText } from "./results";
import { ChessPieceArt } from "./ChessPieces";
import { DuelResult } from "../duel/DuelResult";
import type { DuelCard } from "../duel/DuelResult";

/* Results phase: the final position first (how it ended is on the board),
   then the win / lose cards with the host's next actions. */
export const ChessResultScreen = (props: GameScreenProps) => {
  const t = useT();
  const [view, setView] = useState<"board" | "result">("board");
  const pub = props.roomState.activeGame?.publicState as ChessPublicState | undefined;
  if (view === "board" || !pub) return <ChessGameScreen {...props} onShowResult={() => setView("result")} />;

  const { headline, reason } = chessResultText(t, pub, props.roomState);
  const winner = pub.result?.winner ?? null;
  const card = (color: ChessColor): DuelCard => ({
    playerId: pub.players[color],
    outcome: winner === null ? "draw" : winner === color ? "win" : "lose",
    token: <ChessPieceArt color={color} type="k" />,
    side: t(`chess.color.${color}`),
  });
  // me first, like the board: my seat is the near one
  const mine: ChessColor = pub.players.b === props.currentPlayerId ? "b" : "w";
  return (
    <DuelResult
      gameId="chess"
      roomState={props.roomState}
      currentPlayerId={props.currentPlayerId}
      headline={winner ? `${headline}!` : headline}
      detail={[reason, fmt(t("chess.result.moves"), { n: Math.ceil(pub.moves.length / 2) })].join(" · ")}
      cards={[card(mine), card(mine === "w" ? "b" : "w")]}
      onShowBoard={() => setView("board")}
    />
  );
};
