import { useState } from "react";
import type { GomokuColor, GomokuPublicState } from "@oneshot/shared";
import { fmt, useT } from "../../i18n";
import type { GameScreenProps } from "../registry";
import { DuelResult } from "../chess/duel";
import type { DuelCard } from "../chess/duel";
import { GomokuStone } from "./GomokuBoard";
import { gomokuRematchOptions } from "./GomokuLobbySetup";
import { GomokuGameScreen, gomokuResultText, gomokuSeat } from "./GomokuGameScreen";

/* Results phase: the final board first (the winning line is on it), then the
   win / lose cards with the host's next actions. */
export const GomokuResultScreen = (props: GameScreenProps) => {
  const t = useT();
  const [view, setView] = useState<"board" | "result">("board");
  const pub = props.roomState.activeGame?.publicState as GomokuPublicState | undefined;
  if (view === "board" || !pub) return <GomokuGameScreen {...props} onShowResult={() => setView("result")} />;

  const { headline, reason } = gomokuResultText(t, pub, props.roomState);
  const winner = pub.result?.winner ?? null;
  const card = (color: GomokuColor): DuelCard => ({
    playerId: gomokuSeat(pub, color),
    outcome: winner === null ? "draw" : winner === color ? "win" : "lose",
    token: <GomokuStone color={color} />,
    side: t(`gomoku.color.${color}`),
  });
  const mine: GomokuColor = pub.whiteId === props.currentPlayerId ? "white" : "black";
  return (
    <DuelResult
      gameId="gomoku"
      roomState={props.roomState}
      currentPlayerId={props.currentPlayerId}
      headline={winner ? `${headline}!` : headline}
      detail={[reason, fmt(t("gomoku.result.moves"), { n: pub.moves.length }), t(`gomoku.rule.${pub.rule}`)].join(" · ")}
      cards={[card(mine), card(mine === "white" ? "black" : "white")]}
      rematchOptions={gomokuRematchOptions(props.roomState.selectedGameOptions)}
      onShowBoard={() => setView("board")}
    />
  );
};
