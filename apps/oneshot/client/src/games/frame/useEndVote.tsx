import type { PartyRoomState } from "@oneshot/shared";
import { useRoomStore } from "../../app/useRoomStore";
import { fmt, useT } from "../../i18n";
import { useCountdown, useReached } from "../../ui/useCountdown";
import type { FrameEndVote, FrameMenuItem } from "./GameFrame";
import { useServerSkew } from "./useServerSkew";

/** "다시 제안 · 12초": ticks in this leaf only, and only while the menu is open */
const CooldownLeft = ({ until }: { until: number }) => {
  const t = useT();
  return <>{fmt(t("frame.vote.cooldown"), { s: useCountdown(until) })}</>;
};

export type EndVoteInput = {
  roomState: PartyRoomState;
  currentPlayerId: string | null;
  /** a vote can be proposed in this phase at all (play, not setup / ended) */
  open: boolean;
  /** the game's own reason a vote cannot be proposed yet ("2라운드부터") */
  lockedReason?: string | null;
};

/* The early-end vote every scored game shares: one ⋯ menu item to propose it,
   and the frame's non-blocking vote band. The room runs it (room:proposeEnd /
   room:voteEnd) and lays it onto activeGame (endVote, endVoteCooldownUntil);
   the tally is the server's (agreeCount / connectedCount / needed — connected
   seats only), never recounted here. Seats vote; spectators watch the tally. */
export const useEndVote = ({
  roomState,
  currentPlayerId,
  open,
  lockedReason,
}: EndVoteInput): { menu: FrameMenuItem[]; endVote: FrameEndVote | null } => {
  const t = useT();
  const active = roomState.activeGame;
  const vote = roomState.phase === "game" ? (active?.endVote ?? null) : null;
  // server clock → this device's (useServerSkew)
  const skew = useServerSkew();
  const serverCooldown = active?.endVoteCooldownUntil ?? null;
  const cooldownUntil = serverCooldown == null ? null : serverCooldown + skew;
  const seated = currentPlayerId != null && currentPlayerId in roomState.players;
  // flips once when the cooldown is over (the seconds tick in CooldownLeft)
  const cooled = useReached(cooldownUntil);
  const coolingDown = cooldownUntil != null && !cooled;
  const send = useRoomStore((s) => s.sendRoomAction);
  const menu: FrameMenuItem[] =
    seated && open && vote == null
      ? [
          {
            id: "endVote",
            label: t("frame.menu.endVote"),
            icon: "flag",
            disabled: !!lockedReason || coolingDown,
            sub: lockedReason ? lockedReason : coolingDown && cooldownUntil != null ? <CooldownLeft until={cooldownUntil} /> : undefined,
            onSelect: () => void send({ type: "room:proposeEnd" }),
          },
        ]
      : [];
  const endVote: FrameEndVote | null = vote
    ? {
        agree: vote.agreeCount,
        reject: vote.rejectCount,
        connected: vote.connectedCount,
        needed: vote.needed,
        voted: currentPlayerId != null && currentPlayerId in vote.votes,
        onVote: seated ? (agree) => void send({ type: "room:voteEnd", agree }) : undefined,
      }
    : null;
  return { menu, endVote };
};
