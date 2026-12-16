import { TableEndVote } from "../../src/games/endVote";
import type { GameModule } from "../../src/games/GameModule";

/** The room's end vote (TableEndVote, as PartyRoomCore runs it) around a bare
 * module, for module tests: every seat votes unless dropped. drop / back /
 * remove tell the module AND re-count, in the room's order. */
export const tableVote = (module: GameModule<unknown, unknown, unknown>, seated: string[]) => {
  const seats = new Set(seated);
  const away = new Set<string>();
  const vote = new TableEndVote({
    game: () => module,
    voters: () => [...seats].filter((id) => !away.has(id)),
    seated: (id) => seats.has(id),
  });
  return {
    propose: (playerId: string) => vote.propose(playerId),
    vote: (playerId: string, agree: boolean) => vote.cast(playerId, agree),
    drop(playerId: string) {
      away.add(playerId);
      module.onPlayerLeave(playerId);
      vote.recount();
    },
    back(playerId: string) {
      away.delete(playerId);
      module.onPlayerReturn(playerId);
      vote.recount();
    },
    remove(playerId: string) {
      seats.delete(playerId);
      away.delete(playerId);
      vote.removePlayer(playerId);
      module.onPlayerRemoved(playerId);
    },
    /** what the room state carries: { endVote, endVoteCooldownUntil } */
    state: () => vote.view() ?? { endVote: null, endVoteCooldownUntil: null },
  };
};
