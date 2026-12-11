import type { GameId, RoomPhase } from "@oneshot/shared";
import { clientConfig } from "../config/env";

/* GET /api/rooms/:code/summary — a cheap "does this room exist, what is it
   doing" lookup used before joining (home code field, invite page preview). */
export type RoomSummary = {
  roomCode: string;
  phase: RoomPhase;
  playerCount: number;
  selectedGameId: GameId;
  activeGameId: GameId | null;
  /** who runs the room right now (acting host included) */
  hostNickname?: string;
  spectatorCount?: number;
  /** a new join right now would watch until the running game ends */
  joinsAsSpectator?: boolean;
  /** with ?nickname=: that name is a disconnected seat this visitor may resume */
  resumeCandidate?: boolean;
};

/** the summary, `null` when the room does not exist, `undefined` when the lookup itself failed */
export const fetchRoomSummary = async (
  roomCode: string,
  nickname?: string,
): Promise<RoomSummary | null | undefined> => {
  try {
    const query = nickname ? `?nickname=${encodeURIComponent(nickname)}` : "";
    const response = await fetch(`${clientConfig.apiUrl}/api/rooms/${encodeURIComponent(roomCode)}/summary${query}`);
    if (response.status === 404) return null;
    if (!response.ok) return undefined;
    return (await response.json()) as RoomSummary;
  } catch {
    return undefined;
  }
};
