import type { ErrorCode } from "@oneshot/shared";
import { CLOSE_CODES } from "@oneshot/shared";

/** How a joined socket ended. Everything but "drop" is final and was the
    server's decision; "drop" (a lost network, a server restart, Colyseus'
    4000, an unknown code) means: try to get the seat back. */
export type RoomEnd = "kicked" | "closed" | "left" | "takenOver" | "outdated" | "drop";

const ENDS: ReadonlyMap<number, RoomEnd> = new Map<number, RoomEnd>([
  [CLOSE_CODES.kicked, "kicked"],
  [CLOSE_CODES.roomClosed, "closed"],
  [CLOSE_CODES.left, "left"],
  [CLOSE_CODES.takenOver, "takenOver"],
  [CLOSE_CODES.outdated, "outdated"],
]);

export const endForCloseCode = (code: number): RoomEnd => ENDS.get(code) ?? "drop";

/* Refusal codes the server names as the close reason of a refused join. */
const NAMED_REFUSALS: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  "ROOM_FULL",
  "ROOM_NOT_FOUND",
  "INVALID_NICKNAME",
  "RESUME_UNAVAILABLE",
  "RECONNECT_FAILED",
  "SEAT_TAKEN_OVER",
  "CLIENT_OUTDATED",
]);

/** A join closed (or the matchmaker answered) with `code` / `reason`: the
    room's verdict, or null when it is no verdict (network, restart → retry).
    `refusedAs` is what a refusal without a named reason means for this join. */
export const refusalFor = (code: number, reason: string | undefined, refusedAs: ErrorCode): ErrorCode | null => {
  if (code === CLOSE_CODES.outdated) return "CLIENT_OUTDATED";
  if (code === CLOSE_CODES.takenOver) return "SEAT_TAKEN_OVER";
  if (code === CLOSE_CODES.joinRejected) {
    return reason && NAMED_REFUSALS.has(reason as ErrorCode) ? (reason as ErrorCode) : refusedAs;
  }
  return null;
};
