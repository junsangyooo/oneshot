import type { PartyRoomState, PublicPlayerState } from "@oneshot/shared";

/* Room membership helpers. While a game runs, `players` holds only the table;
   late joiners and members sitting out are in `spectators`. */

/** everyone in the room: the table plus whoever is watching */
export const allMembers = (roomState: PartyRoomState): PublicPlayerState[] =>
  [...Object.values(roomState.players), ...Object.values(roomState.spectators ?? {})].sort(
    (a, b) => a.seatIndex - b.seatIndex,
  );

/** this device's member record, seated or watching */
export const memberOf = (roomState: PartyRoomState, playerId: string | null): PublicPlayerState | null =>
  playerId ? (roomState.players[playerId] ?? roomState.spectators?.[playerId] ?? null) : null;

/** watching the running game (late joiner / sitting out), not seated in it */
export const isWatching = (roomState: PartyRoomState, playerId: string | null): boolean =>
  !!playerId && roomState.phase === "game" && !(playerId in roomState.players);

/** runs the room right now (the host, or whoever stands in for a dropped host) */
export const isActingHost = (roomState: PartyRoomState, playerId: string | null): boolean =>
  memberOf(roomState, playerId)?.isHost ?? false;

/** who gets the room when `playerId` leaves: next in join order, wrapping (server rule) */
export const successorOf = (roomState: PartyRoomState, playerId: string | null): PublicPlayerState | null => {
  const ordered = allMembers(roomState).sort((a, b) => a.joinedAt - b.joinedAt);
  const index = ordered.findIndex((p) => p.id === playerId);
  const others = ordered.filter((p) => p.id !== playerId);
  if (others.length === 0) return null;
  return (index >= 0 ? ordered.slice(index + 1)[0] : undefined) ?? others[0] ?? null;
};

/** A name and a face for anyone a game names: a seat, a watcher (forfeited
    or sitting out), someone who left after the game (`activeGame.departed`),
    else a forfeit record. `offline` = the seat's link is down right now. */
export type PlayerFace = { nickname: string; avatarKey: string | null; offline: boolean };

export const faceOf = (roomState: PartyRoomState, playerId: string): PlayerFace | null => {
  const live = memberOf(roomState, playerId);
  if (live) return { nickname: live.nickname, avatarKey: live.avatarKey ?? null, offline: live.connectionStatus !== "online" };
  const gone =
    roomState.activeGame?.departed?.[playerId] ?? roomState.activeGame?.forfeits?.find((f) => f.id === playerId);
  return gone ? { nickname: gone.nickname, avatarKey: gone.avatarKey ?? null, offline: false } : null;
};

/** the player's nickname, "—" when the room has nobody by that id */
export const playerName = (roomState: PartyRoomState, playerId: string): string =>
  faceOf(roomState, playerId)?.nickname ?? "—";

/** the face part of a result row (frame ResultRowData / ResultsScreen) */
export const rowFace = (
  roomState: PartyRoomState,
  playerId: string,
  currentPlayerId: string | null,
): { id: string; nickname: string; avatarKey: string | null; me: boolean; offline: boolean } => {
  const face = faceOf(roomState, playerId);
  return {
    id: playerId,
    nickname: face?.nickname ?? "—",
    avatarKey: face?.avatarKey ?? null,
    me: playerId === currentPlayerId,
    offline: face?.offline ?? false,
  };
};
