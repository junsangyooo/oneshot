import type { PublicPlayerState } from "@oneshot/shared";
import type { ActionResult, GameModule } from "../../src/games/GameModule";

/** `count` seated, connected players: ids `${prefix}1`… (player-1, player-2
 * by default; makePlayers(n, "p") gives p1, p2), seat order = index, the first
 * one is the host. `first` is the number of the first id (p0… when 0). Avatar
 * keys are distinct real characters (01…10). The one roster fixture for
 * module tests. */
export const makePlayers = (count: number, prefix = "player-", first = 1): PublicPlayerState[] =>
  Array.from({ length: count }, (_, index) => {
    const n = index + first;
    return {
      id: `${prefix}${n}`,
      nickname: `P${n}`,
      avatarKey: String((index % 10) + 1).padStart(2, "0"),
      themeId: index % 2 === 0 ? "arcade" : "pop",
      seatIndex: index,
      isHost: index === 0,
      connectionStatus: "online" as const,
      joinedAt: index,
      lastSeenAt: index,
    };
  });

type Acting = Pick<GameModule<never, unknown, unknown>, "handleAction">;

let actionCounter = 0;
/** One game action straight into a module (no room): a fresh clientActionId
 * each time, `isHost` false unless told. */
export const act = (
  module: Acting,
  playerId: string,
  type: string,
  payload?: unknown,
  isHost = false,
): ActionResult => {
  actionCounter += 1;
  return module.handleAction({ playerId, action: { type, payload, clientActionId: `t${actionCounter}` }, isHost });
};

/** `act` for games whose host is a fixed seat: `isHost` is "is this the host". */
export const actAs =
  (hostId: string) =>
  (module: Acting, playerId: string, type: string, payload?: unknown): ActionResult =>
    act(module, playerId, type, payload, playerId === hostId);
