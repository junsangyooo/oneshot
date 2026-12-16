import type { ErrorDetail } from "@oneshot/shared";

/* The 1:1 games' table talk, one copy for chess and gomoku: a draw offer, a
   takeback request (each at most once per side per position, at most one
   open), and the win claim after the opponent has been gone for a while.
   - Both sides offering a draw is an agreement (offerDraw → "agreed").
   - Only the other side may accept; either side may decline / withdraw.
   The game keeps its own board, clocks and end reasons; it only asks here. */

export type DuelRefusal = { ok: false; code: "INVALID_ACTION"; message: string; detail?: ErrorDetail };

const refuse = (message: string, key: string, params?: Record<string, number>): DuelRefusal => ({
  ok: false,
  code: "INVALID_ACTION",
  message,
  detail: params ? { key, params } : { key },
});

export class DuelOffers<C extends string, Takeback extends object = Record<never, never>> {
  drawOffer: { from: C } | null = null;
  takebackRequest: ({ from: C } & Takeback) | null = null;
  private lastDrawAt = {} as Record<C, number>;
  private lastTakebackAt = {} as Record<C, number>;
  private gone = {} as Record<C, number | null>;

  constructor(
    private readonly sides: readonly [C, C],
    private readonly claimAfterMs: number,
  ) {
    this.reset();
  }

  /** A new game: nothing open, nothing asked, nobody gone. */
  reset(): void {
    this.drawOffer = null;
    this.takebackRequest = null;
    this.forgetAsked();
    for (const side of this.sides) this.gone[side] = null;
  }

  /** "Once per position" starts over (a takeback shortened the move list). */
  forgetAsked(): void {
    for (const side of this.sides) {
      this.lastDrawAt[side] = -1;
      this.lastTakebackAt[side] = -1;
    }
  }

  /** The game ended: nothing stays open. */
  closeAll(): void {
    this.drawOffer = null;
    this.takebackRequest = null;
  }

  /** `ply` = moves played so far (the position the offer is made at). */
  offerDraw(color: C, ply: number): DuelRefusal | "agreed" | "open" {
    if (this.drawOffer?.from === color) return refuse("이미 무승부 제안함", "duel.drawOpen");
    if (this.drawOffer) return "agreed"; // both sides want it
    if (this.lastDrawAt[color] === ply) return refuse("한 수 둔 뒤 다시 제안 가능", "duel.drawOnce");
    this.drawOffer = { from: color };
    this.lastDrawAt[color] = ply;
    return "open";
  }

  acceptDraw(color: C): DuelRefusal | null {
    if (!this.drawOffer) return refuse("무승부 제안 없음", "duel.noDrawOffer");
    if (this.drawOffer.from === color) return refuse("상대 응답 대기 중", "duel.waiting");
    return null;
  }

  /** The opponent declines, or the offerer withdraws. */
  declineDraw(): DuelRefusal | null {
    if (!this.drawOffer) return refuse("무승부 제안 없음", "duel.noDrawOffer");
    this.drawOffer = null;
    return null;
  }

  /** `possible` = the requester has a move of their own to take back. */
  requestTakeback(color: C, ply: number, possible: boolean, extra: Takeback): DuelRefusal | null {
    if (this.takebackRequest) return refuse("이미 무르기 요청 있음", "duel.takebackOpen");
    if (!possible) return refuse("무를 수 없음", "duel.nothingToTakeBack");
    if (this.lastTakebackAt[color] === ply) return refuse("한 수 둔 뒤 다시 요청 가능", "duel.takebackOnce");
    this.takebackRequest = { ...extra, from: color };
    this.lastTakebackAt[color] = ply;
    return null;
  }

  /** The request the opponent accepts (the game rewinds), or why not. */
  acceptTakeback(color: C): DuelRefusal | ({ from: C } & Takeback) {
    const request = this.takebackRequest;
    if (!request) return refuse("무르기 요청 없음", "duel.noTakeback");
    if (request.from === color) return refuse("상대 응답 대기 중", "duel.waiting");
    this.takebackRequest = null;
    this.drawOffer = null;
    return request;
  }

  declineTakeback(): DuelRefusal | null {
    if (!this.takebackRequest) return refuse("무르기 요청 없음", "duel.noTakeback");
    this.takebackRequest = null;
    return null;
  }

  /** A move was played: an open takeback is stale, and the mover has
   * answered the opponent's draw offer with "no". `keepOwnDraw`: the mover's
   * own offer stands (chess: offer, then move). */
  afterMove(mover: C, keepOwnDraw: boolean): void {
    this.takebackRequest = null;
    if (this.drawOffer && (this.drawOffer.from !== mover || !keepOwnDraw)) this.drawOffer = null;
  }

  /** Sides that already asked at this position (the button locks). */
  asked(ply: number): { takeback: C[]; draw: C[] } {
    return {
      takeback: this.sides.filter((side) => this.lastTakebackAt[side] === ply),
      draw: this.sides.filter((side) => this.lastDrawAt[side] === ply),
    };
  }

  // ---- the claim after a long disconnect ----
  left(color: C, now: number): void {
    if (this.gone[color] === null) this.gone[color] = now;
  }

  back(color: C): void {
    this.gone[color] = null;
  }

  disconnectedSince(): Record<C, number | null> {
    return { ...this.gone };
  }

  /** Why `color` may not claim the win yet (null = they may). */
  claimRefusal(color: C, now: number): DuelRefusal | null {
    const other = this.sides[0] === color ? this.sides[1] : this.sides[0];
    const since = this.gone[other];
    if (since === null) return refuse("상대 접속 중", "duel.opponentOnline");
    const left = this.claimAfterMs - (now - since);
    if (left <= 0) return null;
    const seconds = Math.ceil(left / 1000);
    return refuse(`${seconds}초 뒤 승리 선언 가능`, "claimWait", { seconds });
  }
}
