import type { RoomSummary } from "@oneshot/shared";
import { clientConfig } from "../config/env";

/* GET /api/rooms/:code/summary — a cheap "does this room exist, what is it
   doing" lookup used before joining (home code field, invite page preview).
   The shape is the server's (shared RoomSummary). */
export type { RoomSummary };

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
