import { useEffect, useState } from "react";
import type { PartyRoomState, PublicPlayerState } from "@oneshot/shared";

/* =========================================================
   Game frame — layout decisions as pure functions.
   The size band picks the base layout; the game's focus and the
   head count pick the player-display variant inside that band
   (product/frame-contract.md, last section; games/frame/README.md §3).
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

/* What a game's screen is about — it decides how much room the players get
   (manifest `layout.focus`, required for every game):
   board  each player solves their own board at once (sudoku, loop, stopwatch):
          on phones the others shrink to a chip in the top bar, the board stays solo-size
   table  turn-based hand games (upstage, allout): on a portrait phone the
          opponents are one 44px line above the table
   seats  the seats ARE the game (kinggame, liar): the count-driven display
   stage  the game draws its players in its stage (dice grid, roulette wheel)
   duel   1:1 games draw their own player bars (chess, gomoku) */
export type GameFocus = "board" | "table" | "seats" | "stage" | "duel";

/** a game's override of what its focus would pick: "full" = the count-driven display */
export type PlayerDensity = "chip" | "line" | "full";

/* How the frame draws the players.
   none      nobody to show (solo)
   chip      the others as one button in the top bar (board games on phones)
   line      the opponents in one 44px line, me left out (table games on a portrait phone)
   strip     one row, avatar over name (2–6 on a phone)
   rows2     two full rows of small seats (7–12 on a phone)
   window    turn window: previous · current · next two | me | +n (13+ on a phone, turn games)
   compact   me + whoever must act, then "+n" (13+ on a phone, other games)
   grid      72px cells, wrapping, everyone visible (tablet, up to 30)
   rail      one-column list beside the stage (landscape phone ≤6, wide ≤8)
   rail2     two-column rail of small seats (landscape 7–8, wide 9–24)
   railCompact  rail that keeps me / turn / must-act and adds "+n" */
export type PlayerVariant =
  | "none"
  | "chip"
  | "line"
  | "strip"
  | "rows2"
  | "window"
  | "compact"
  | "grid"
  | "rail"
  | "rail2"
  | "railCompact";

/** the count-driven display (focus "seats", or `density: "full"`) */
const fullVariantFor = (band: SizeBand, count: number, turnBased: boolean): PlayerVariant => {
  if (band === "landscape") return count <= 6 ? "rail" : count <= 8 ? "rail2" : "railCompact";
  if (band === "phone") return count <= 6 ? "strip" : count <= 12 ? "rows2" : turnBased ? "window" : "compact";
  if (band === "tablet") return count <= 30 ? "grid" : "compact";
  return count <= 8 ? "rail" : count <= 24 ? "rail2" : "railCompact";
};

export const playerVariantFor = (
  band: SizeBand,
  count: number,
  turnBased: boolean,
  focus: GameFocus,
  density?: PlayerDensity,
): PlayerVariant => {
  if (count <= 1) return "none";
  // stage / duel games draw their own players (they pass display "stage" / "none")
  if (!density && (focus === "stage" || focus === "duel")) return "none";
  const mode: PlayerDensity = density ?? (focus === "board" ? "chip" : focus === "table" ? "line" : "full");
  if (mode === "chip" && (band === "phone" || band === "landscape")) return "chip";
  if (mode === "line" && band === "phone") return count >= 13 && turnBased ? "window" : "line";
  return fullVariantFor(band, count, turnBased);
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
  /** finished in this place (race games): the chip's badge shows the number */
  place?: number | null;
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

/* The others, as the viewer sees the table: everyone but me, starting with the
   seat after mine (a watcher sees seat order). */
export const othersOf = (seats: FrameSeat[]): FrameSeat[] => {
  const at = seats.findIndex((seat) => seat.me);
  return at < 0 ? seats : [...seats.slice(at + 1), ...seats.slice(0, at)];
};

/* The opponents' line (table games on a portrait phone): `capacity` cells. When
   they do not all fit, the turn seat, then must-act seats, then offline ones,
   then the rest stay (in table order) and "+n" takes the last cell. The turn
   seat is never behind "+n". */
export const lineSeats = (
  seats: FrameSeat[],
  capacity: number,
): { shown: FrameSeat[]; hidden: number; hiddenOffline: number } => {
  const others = othersOf(seats);
  if (others.length <= Math.max(1, capacity)) return { shown: others, hidden: 0, hiddenOffline: 0 };
  const keep = Math.max(1, capacity - 1);
  const weight = (seat: FrameSeat) =>
    seat.state === "turn" ? 0 : seat.state === "must" ? 1 : seat.offline ? 2 : 3;
  const picked = new Set(
    others
      .map((seat, index) => ({ seat, index }))
      .sort((a, b) => weight(a.seat) - weight(b.seat) || a.index - b.index)
      .slice(0, keep)
      .map((entry) => entry.seat.id),
  );
  const shown = others.filter((seat) => picked.has(seat.id));
  const rest = others.filter((seat) => !picked.has(seat.id));
  return { shown, hidden: rest.length, hiddenOffline: rest.filter((seat) => seat.offline).length };
};

/* The top-bar chip (board games on phones): up to `max` faces of the others —
   the finished first by place (a race's news: who is done, in what order),
   then the offline (their mark must show), then table order — and "+n". */
export const chipSeats = (
  seats: FrameSeat[],
  max = 3,
): { others: number; shown: FrameSeat[]; hidden: number; hiddenOffline: number } => {
  const others = othersOf(seats);
  const finished = (seat: FrameSeat) => !!seat.place || seat.state === "done";
  const ordered = [
    ...others.filter(finished).sort((a, b) => (a.place ?? Infinity) - (b.place ?? Infinity)),
    ...others.filter((seat) => !finished(seat) && seat.offline),
    ...others.filter((seat) => !finished(seat) && !seat.offline),
  ];
  const shown = ordered.slice(0, max);
  const rest = ordered.slice(max);
  return { others: others.length, shown, hidden: rest.length, hiddenOffline: rest.filter((seat) => seat.offline).length };
};
