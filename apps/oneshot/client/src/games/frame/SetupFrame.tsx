import type { ReactNode } from "react";
import { useT } from "../../i18n";
import { Button } from "../../ui/kit";
import { ActionDock, GameFrame } from "./GameFrame";
import type { FrameStatus, GameFrameProps } from "./GameFrame";
import { SetupStage } from "./phase";
import type { SetupSummaryItem } from "./phase";
import { useActionLock } from "./useGameAction";

/** The host's [시작]: the game's configure action and when it may be pressed. */
export type SetupStart = {
  /** the action that starts the game with the chosen options ("dice:configure") */
  type: string;
  /** its payload, read at the press */
  payload?: () => unknown;
  /** not ready yet (nothing picked): say why in `hostStatus` */
  disabled?: boolean;
  /** a marker class for the button ("dc-start") */
  className?: string;
};

export type SetupFrameProps = Omit<GameFrameProps, "status" | "dock" | "subtitle" | "children"> & {
  isHost: boolean;
  /** what the host has chosen, as chips for everyone else */
  summary?: SetupSummaryItem[];
  /** the host's status line (default "게임 설정"); guests always read "방장 설정 중" */
  hostStatus?: FrameStatus;
  start: SetupStart;
  /** the option rows (host only) */
  children?: ReactNode;
};

/* A game's setup step, whole: the frame with the setup subtitle, the status
   line, the stage (options for the host, chips for guests, the rules
   preview) and the host's [시작] in the dock. The button locks from the press
   until the server answers (ack, refusal or 5 s) and is sent against the
   state it was pressed on (gated) — a second press, or two hosts' taps, are
   answered STALE by the server and change nothing. */
export const SetupFrame = ({ isHost, summary, hostStatus, start, children, ...frame }: SetupFrameProps) => {
  const t = useT();
  const { busy, run } = useActionLock();
  const press = () => {
    if (start.disabled) return;
    run(start.type, start.payload?.(), { gated: true });
  };
  return (
    <GameFrame
      {...frame}
      subtitle={t("frame.setup.sub")}
      status={isHost ? (hostStatus ?? { title: t("frame.setup.title") }) : { title: t("frame.setup.hostSetting") }}
      dock={
        isHost ? (
          <ActionDock>
            <Button
              kind="primary"
              size="lg"
              className={start.className}
              disabled={start.disabled}
              loading={busy}
              onClick={press}
            >
              {t("frame.setup.start")}
            </Button>
          </ActionDock>
        ) : null
      }
    >
      <SetupStage gameId={frame.gameId} isHost={isHost} summary={summary}>
        {children}
      </SetupStage>
    </GameFrame>
  );
};
