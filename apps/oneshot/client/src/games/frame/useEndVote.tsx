import type { EndVoteView } from "@oneshot/shared";
import { fmt, useT } from "../../i18n";
import { useCountdown, useReached } from "../../ui/useCountdown";
import type { FrameEndVote, FrameMenuItem } from "./GameFrame";
import { useSendGameAction } from "./useGameAction";

/** "다시 제안 · 12초": ticks in this leaf only, and only while the menu is open */
const CooldownLeft = ({ until }: { until: number }) => {
  const t = useT();
  return <>{fmt(t("frame.vote.cooldown"), { s: useCountdown(until) })}</>;
};

export type EndVoteInput = {
  /** the game's public `endVote` (null / undefined = no vote open) */
  vote: EndVoteView | null | undefined;
  /** the game's public `endVoteCooldownUntil` (epoch ms) */
  cooldownUntil?: number | null;
  /** this viewer holds a seat that votes (spectators only watch the tally) */
  seated: boolean;
  /** a vote can be proposed in this phase at all (play, not setup / ended) */
  open: boolean;
  /** the game's own reason a vote cannot be proposed yet ("2라운드부터") */
  lockedReason?: string | null;
  /** the game's action names */
  proposeType: string;
  voteType: string;
  currentPlayerId: string | null;
};

/* The early-end vote every scored game shares: one ⋯ menu item to propose it,
   and the frame's non-blocking vote band. The tally is the server's
   (agreeCount / connectedCount / needed — connected seats only); the screen
   never recounts it from the room state. */
export const useEndVote = ({
  vote,
  cooldownUntil,
  seated,
  open,
  lockedReason,
  proposeType,
  voteType,
  currentPlayerId,
}: EndVoteInput): { menu: FrameMenuItem[]; endVote: FrameEndVote | null } => {
  const t = useT();
  const send = useSendGameAction();
  // flips once when the cooldown is over (the seconds tick in CooldownLeft)
  const cooled = useReached(cooldownUntil ?? null);
  const coolingDown = cooldownUntil != null && !cooled;
  const voteOpen = vote != null;
  const menu: FrameMenuItem[] =
    seated && open && !voteOpen
      ? [
          {
            id: "endVote",
            label: t("frame.menu.endVote"),
            icon: "flag",
            disabled: !!lockedReason || coolingDown,
            sub: lockedReason ? lockedReason : coolingDown && cooldownUntil != null ? <CooldownLeft until={cooldownUntil} /> : undefined,
            onSelect: () => send(proposeType, undefined, { gated: true }),
          },
        ]
      : [];
  const endVote: FrameEndVote | null = vote
    ? {
        agree: vote.agreeCount,
        connected: vote.connectedCount,
        needed: vote.needed,
        voted: currentPlayerId != null && currentPlayerId in vote.votes,
        onVote: seated ? (agree) => send(voteType, { agree }, { gated: true }) : undefined,
      }
    : null;
  return { menu, endVote };
};
