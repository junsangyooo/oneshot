import { useState } from "react";
import type { ChessColor, ChessPublicState } from "@oneshot/shared";
import { fmt, useT } from "../../i18n";
import type { GameScreenProps } from "../registry";
import { ChessGameScreen, chessResultText } from "./ChessGameScreen";
import { ChessPieceArt } from "./ChessPieces";
import { chessRematchOptions } from "./ChessLobbySetup";
import { DuelResult } from "./duel";
import type { DuelCard } from "./duel";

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
      rematchOptions={chessRematchOptions(props.roomState.selectedGameOptions)}
      onShowBoard={() => setView("board")}
    />
  );
};
