import type { PublicPlayerState } from "@oneshot/shared";

/** `count` seated, connected players: ids player-1…, seat order = index,
 * player-1 is the host. The one roster fixture for module tests. */
export const makePlayers = (count: number, prefix = "player"): PublicPlayerState[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `${prefix}-${index + 1}`,
    nickname: `P${index + 1}`,
    avatarKey: String((index % 10) + 1).padStart(2, "0"),
    themeId: index % 2 === 0 ? "arcade" : "pop",
    seatIndex: index,
    isHost: index === 0,
    connectionStatus: "online" as const,
    joinedAt: index,
    lastSeenAt: index,
  }));
