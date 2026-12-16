import { readRoomCodeFromReconnectToken } from "@oneshot/shared";
import { routeRoomCode } from "../lobby/roomCode";

/* A token a resume on another device pushed out of its seat is kept as
   `oneshot.reclaimToken` (it may take the seat back: join option reclaim). The
   "continuing elsewhere" page that offers [여기서 이어하기] must survive a
   refresh: when the app boots with no seat token but a reclaim token, on the
   home page or on that room's own invite link, the page comes back. Another
   room's invite link is left alone (its join page shows). Never reclaims by
   itself — only the button does. Returns the room code to offer, or null. */
export const reclaimOfferFor = (reclaimToken: string | null, pathname: string): string | null => {
  if (!reclaimToken) return null;
  const roomCode = readRoomCodeFromReconnectToken(reclaimToken)?.toUpperCase();
  if (!roomCode) return null;
  if (pathname === "/" || pathname === "") return roomCode;
  return routeRoomCode(pathname) === roomCode ? roomCode : null;
};
