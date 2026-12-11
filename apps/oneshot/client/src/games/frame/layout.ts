import { useEffect, useState } from "react";
import type { PartyRoomState, PublicPlayerState } from "@oneshot/shared";

/* =========================================================
   Game frame — layout decisions as pure functions.
   The size band picks the base layout; the head count picks
   the player-display variant inside that band
   (product/frame-contract.md, last section).
   ========================================================= */

/** phone = portrait phone (<600w) · landscape = short landscape phone (h<500)
    · tablet = 600–1199 · wide = ≥1200 */
export type SizeBand = "phone" | "landscape" | "tablet" | "wide";

export const bandFor = (width: number, height: number): SizeBand => {
  if (height < 500 && width > height) return "landscape";
  if (width < 600) return "phone";
  if (width < 1200) return "tablet";
  return "wide";
};

export const useSizeBand = (): SizeBand => {
  const read = () => bandFor(window.innerWidth, window.innerHeight);
  const [band, setBand] = useState<SizeBand>(read);
  useEffect(() => {
    const onResize = () => setBand(read());
    window.addEventListener("resize", onResize);
    window.addEventListener("orientationchange", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("orientationchange", onResize);
    };
  }, []);
  return band;
};

/* How the frame draws the players.
   none      nobody to show (solo)
   duo       2 players: the other one above the stage, me below it
   strip     one row, avatar over name (3–6 on a phone)
   rows2     two full rows of small seats (7–12 on a phone)
   window    turn window: previous · current · next two | me | +n (13+ on a phone, turn games)
   compact   me + whoever must act, then "+n" (13+ on a phone, other games)
   grid      72px cells, wrapping, everyone visible (tablet, up to 30)
   rail      one-column list beside the stage (landscape phone ≤6, wide ≤8)
   rail2     two-column rail of small seats (landscape 7–8, wide 9–24)
   railCompact  rail that keeps me / turn / must-act and adds "+n" */
export type PlayerVariant =
  | "none"
  | "duo"
  | "strip"
  | "rows2"
  | "window"
  | "compact"
  | "grid"
  | "rail"
  | "rail2"
  | "railCompact";

export const playerVariantFor = (band: SizeBand, count: number, turnBased: boolean): PlayerVariant => {
  if (count <= 1) return "none";
  if (band === "landscape") return count <= 6 ? "rail" : count <= 8 ? "rail2" : "railCompact";
  if (count === 2) return "duo";
  if (band === "phone") return count <= 6 ? "strip" : count <= 12 ? "rows2" : turnBased ? "window" : "compact";
  if (band === "tablet") return count <= 30 ? "grid" : "compact";
  return count <= 8 ? "rail" : count <= 24 ? "rail2" : "railCompact";
};

export const isRailVariant = (variant: PlayerVariant): boolean =>
  variant === "rail" || variant === "rail2" || variant === "railCompact";

/* ---------- seats ---------- */

/** what a seat is doing right now. At most ONE seat may be "turn". */
export type SeatState = "turn" | "must" | "done" | "pass" | "out";

export type FrameSeat = {
  id: string;
  nickname: string;
  avatarKey: string;
  me?: boolean;
  /** room host: a flag (the frame fills this in from the room state) */
  host?: boolean;
  tempHost?: boolean;
  /** disconnected / unresponsive: a badge over the avatar — `count` stays visible */
  offline?: boolean;
  state?: SeatState | null;
  /** hand size / score, already formatted ("7장") */
  count?: string | null;
  /** short word such as a rank ("1등") */
  note?: string | null;
  /** the king game's king: a crown. Reserved for that game. */
  king?: boolean;
};

/** Seats in seat order with the room-level facts filled in (me, host, acting
    host, offline). A game adds its own facts per player through `extra`. */
export const seatsFromRoom = (
  roomState: PartyRoomState,
  currentPlayerId: string | null,
  extra?: (player: PublicPlayerState) => Partial<FrameSeat> | null | undefined,
): FrameSeat[] =>
  Object.values(roomState.players)
    .sort((a, b) => a.seatIndex - b.seatIndex)
    .map((p) => ({
      id: p.id,
      nickname: p.nickname,
      avatarKey: p.avatarKey,
      me: p.id === currentPlayerId,
      host: p.id === roomState.hostPlayerId,
      tempHost: roomState.temporaryHostPlayerId === p.id,
      offline: p.connectionStatus !== "online",
      ...(extra?.(p) ?? {}),
    }));

/** only the first "turn" survives: the frame never shows two turn markers */
export const normalizeSeats = (seats: FrameSeat[]): FrameSeat[] => {
  let seen = false;
  return seats.map((seat) => {
    if (seat.state !== "turn") return seat;
    if (!seen) {
      seen = true;
      return seat;
    }
    return { ...seat, state: null };
  });
};

/* Turn window: [previous 1] [current] [next 2] | [me] (+n).
   `order` is the turn order in play direction (the game already skips anyone
   who is out of the trick). Me is dropped from the tail when already inside. */
export const turnWindow = (
  order: string[],
  turnId: string | null,
  meId: string | null,
): { prev: string | null; current: string | null; next: string[]; me: string | null; hidden: number } => {
  const n = order.length;
  const at = turnId ? order.indexOf(turnId) : -1;
  if (n === 0 || at < 0) {
    const shown = order.slice(0, 4);
    const me = meId && order.includes(meId) && !shown.includes(meId) ? meId : null;
    return { prev: null, current: null, next: shown, me, hidden: n - shown.length - (me ? 1 : 0) };
  }
  const pick = (offset: number) => order[(((at + offset) % n) + n) % n]!;
  const ids: string[] = [pick(0)];
  const next: string[] = [];
  for (const offset of [1, 2]) {
    const id = pick(offset);
    if (!ids.includes(id)) {
      ids.push(id);
      next.push(id);
    }
  }
  const before = pick(-1);
  const prev = ids.includes(before) ? null : before;
  if (prev) ids.push(prev);
  const me = meId && order.includes(meId) && !ids.includes(meId) ? meId : null;
  return { prev, current: pick(0), next, me, hidden: n - ids.length - (me ? 1 : 0) };
};

/* Compact display: me, then the turn seat, then everyone who must act, then
   seat order — cut at `capacity`. The rest sit behind "+n". */
export const compactSeats = (seats: FrameSeat[], capacity: number): { shown: FrameSeat[]; hidden: number } => {
  const weight = (seat: FrameSeat) => (seat.me ? 0 : seat.state === "turn" ? 1 : seat.state === "must" ? 2 : 3);
  const shown = seats
    .map((seat, index) => ({ seat, index }))
    .sort((a, b) => weight(a.seat) - weight(b.seat) || a.index - b.index)
    .slice(0, capacity)
    .sort((a, b) => a.index - b.index)
    .map((entry) => entry.seat);
  return { shown, hidden: seats.length - shown.length };
};
