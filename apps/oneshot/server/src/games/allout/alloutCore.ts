import type {
  AlloutCard,
  AlloutColor,
  AlloutKind,
  AlloutLastAuto,
  AlloutPlayerPublic,
  AlloutPrivateState,
  AlloutPublicState,
  AlloutPhase,
  AlloutSet,
  AlloutTable,
  ErrorCode,
  ErrorDetail,
  GameResult,
  PublicPlayerState,
  TurnSecondsOption,
} from "@oneshot/shared";
import {
  DEFAULT_TURN_SECONDS,
  TURN_SECONDS_OPTIONS,
  ALLOUT_BANKRUPT_MAX,
  ALLOUT_BANKRUPT_MIN,
  ALLOUT_COLORS,
  ALLOUT_ROUNDS_DEFAULT,
  ALLOUT_ROUNDS_MAX,
  ALLOUT_ROUNDS_MIN,
  ALLOUT_BANKRUPT_DEFAULT,
  ALLOUT_START_HAND,
  alloutAttackAmount,
  alloutColorOf,
  alloutDeckCopies,
  alloutIsColorless,
  alloutParseSet,
  alloutHasLegalPlay,
  alloutSetRefusal,
} from "@oneshot/shared";
import { Randomizer } from "../../core/Randomizer";
import { type EndVoteHooks, voteRefusal } from "../endVote";
import type { ActionResult } from "../GameModule";

const ok = (): ActionResult => ({ ok: true });
const fail = (code: ErrorCode, message: string, detail?: ErrorDetail): ActionResult => ({
  ok: false,
  code,
  message,
  ...(detail ? { detail } : {}),
});

const colorOf = alloutColorOf;

// Sort key for stable hand display: number(by color,value) → plus2 → reverse →
// shield → plus4 → plus7 → exchange → reflect → wild.
const KIND_GROUP: Record<AlloutKind, number> = {
  number: 0,
  plus2: 1,
  reverse: 2,
  shield: 3,
  plus4: 4,
  plus7: 5,
  exchange: 6,
  reflect: 7,
  wild: 8,
};
const sortHand = (cards: AlloutCard[]): AlloutCard[] =>
  [...cards].sort((a, b) => {
    if (KIND_GROUP[a.kind] !== KIND_GROUP[b.kind]) return KIND_GROUP[a.kind] - KIND_GROUP[b.kind];
    const ca = colorOf(a);
    const cb = colorOf(b);
    if (ca && cb && ca !== cb) return ALLOUT_COLORS.indexOf(ca) - ALLOUT_COLORS.indexOf(cb);
    const va = a.kind === "number" ? a.value : 0;
    const vb = b.kind === "number" ? b.value : 0;
    return va - vb;
  });

// ALL OUT rules engine. Authoritative; hands (and the just-drawn card) leave only
// through getStateFor(). All randomness flows through the injected seed.
export class AlloutCore {
  private players: PublicPlayerState[] = [];
  private randomizer = new Randomizer("allout");

  private phase: AlloutPhase = "setup";
  private totalRounds = ALLOUT_ROUNDS_DEFAULT;
  private bankruptcyOn = false;
  private bankruptcyLimit = ALLOUT_BANKRUPT_DEFAULT;
  private roundNumber = 0;
  private doubleDeck = false;

  private hands = new Map<string, AlloutCard[]>();
  private drawPile: AlloutCard[] = [];
  private discardPile: AlloutCard[] = []; // top = last element
  private activeColor: AlloutColor = "red";

  private order: string[] = []; // seat/turn order (reseated by finishing order each round)
  private direction: 1 | -1 = 1;
  private currentTurnId: string | null = null;
  private pendingAttack = 0;
  private attackFromId: string | null = null;
  private drawnPending: { playerId: string; cardId: string } | null = null;
  // played an Exchange, now naming the next colour with the new hand in view
  private colorPending: string | null = null;

  private finishedNormal: string[] = []; // emptied hand, chronological (best ranks)
  private bankruptOrder: string[] = []; // bankrupt, chronological (earlier = worse)
  private roundRank = new Map<string, number>();
  private cumulative = new Map<string, number>();
  private lastRoundRanking: string[] | null = null;
  // Turns in a row that ended with no card moved while nothing could be drawn
  // (draw pile empty, discard not reshufflable). Once every active seat has
  // passed like that the round cannot progress → it ends by hand count.
  private stallPasses = 0;
  private roundEndReason: "stall" | null = null;

  private disconnected = new Set<string>();
  private result: GameResult | null = null;

  // Animation triggers (see AlloutPublicState). One monotonic counter stamps both.
  private lastPlay: { byPlayerId: string; cardIds: string[]; seq: number } | null = null;
  private lastDraw: AlloutPublicState["lastDraw"] = null;
  private moveSeq = 0;

  // timers (server-authoritative; driven by tick())
  private turnSeconds: TurnSecondsOption = DEFAULT_TURN_SECONDS;
  private turnDeadline: number | null = null;
  private lastAuto: AlloutLastAuto | null = null;
  private autoSeq = 0;
  private tickNow: number | null = null;

  start(input: { players: PublicPlayerState[]; randomSeed: string }): void {
    this.players = [...input.players].sort((l, r) => l.seatIndex - r.seatIndex);
    this.randomizer = new Randomizer(input.randomSeed);
    this.doubleDeck = alloutDeckCopies(this.players.length) > 1;
    this.phase = "setup";
    this.totalRounds = ALLOUT_ROUNDS_DEFAULT;
    this.bankruptcyOn = false;
    this.bankruptcyLimit = ALLOUT_BANKRUPT_DEFAULT;
    this.roundNumber = 0;
    this.hands.clear();
    this.drawPile = [];
    this.discardPile = [];
    this.order = this.players.map((p) => p.id);
    this.direction = 1;
    this.currentTurnId = null;
    this.pendingAttack = 0;
    this.attackFromId = null;
    this.drawnPending = null;
    this.colorPending = null;
    this.finishedNormal = [];
    this.bankruptOrder = [];
    this.roundRank.clear();
    this.cumulative = new Map(this.players.map((p) => [p.id, 0]));
    this.lastRoundRanking = null;
    this.disconnected.clear();
    this.result = null;
    this.turnSeconds = DEFAULT_TURN_SECONDS;
    this.turnDeadline = null;
    this.lastAuto = null;
    this.autoSeq = 0;
  }

  // ---- host: configure (setup -> play round 1) ----
  configure(isHost: boolean, payload: unknown): ActionResult {
    // A second tap on [시작] crossing the first on the wire: the game did start, so
    // this is a late duplicate, not an error (the client swallows STALE_ACTION).
    if (this.phase !== "setup") return fail("STALE_ACTION", "이미 시작된 게임");
    if (!isHost) return fail("HOST_ONLY", "방장만 설정 가능");
    if (typeof payload !== "object" || payload === null) return fail("INVALID_ACTION", "설정 오류");
    const rec = payload as {
      totalRounds?: unknown;
      bankruptcyOn?: unknown;
      bankruptcyLimit?: unknown;
      turnSeconds?: unknown;
    };
    if (typeof rec.totalRounds !== "number" || !Number.isInteger(rec.totalRounds)) {
      return fail("INVALID_ACTION", "판 수 오류");
    }
    if (typeof rec.bankruptcyOn !== "boolean") return fail("INVALID_ACTION", "파산 설정 오류");
    if (typeof rec.bankruptcyLimit !== "number" || !Number.isInteger(rec.bankruptcyLimit)) {
      return fail("INVALID_ACTION", "파산 한도 오류");
    }
    // turnSeconds is optional (older clients): omitted = the 60s default.
    if (rec.turnSeconds !== undefined) {
      if (typeof rec.turnSeconds !== "number" || !TURN_SECONDS_OPTIONS.includes(rec.turnSeconds as TurnSecondsOption)) {
        return fail("INVALID_ACTION", "제한 시간 오류");
      }
      this.turnSeconds = rec.turnSeconds as TurnSecondsOption;
    }
    this.totalRounds = Math.min(ALLOUT_ROUNDS_MAX, Math.max(ALLOUT_ROUNDS_MIN, rec.totalRounds));
    this.bankruptcyOn = rec.bankruptcyOn;
    this.bankruptcyLimit = Math.min(ALLOUT_BANKRUPT_MAX, Math.max(ALLOUT_BANKRUPT_MIN, rec.bankruptcyLimit));
    this.beginRound();
    return ok();
  }

  // ---- play a set ----
  play(playerId: string, payload: unknown): ActionResult {
    if (this.phase !== "play") return fail("INVALID_ACTION", "지금은 내기 불가");
    if (playerId !== this.currentTurnId) return fail("NOT_YOUR_TURN", "내 차례 아님");
    if (this.colorPending === playerId) return fail("INVALID_ACTION", "색 선택 필요", { key: "allout.pickColor" });
    if (typeof payload !== "object" || payload === null) return fail("INVALID_ACTION", "카드 선택 오류");
    const rec = payload as { cards?: unknown; chosenColor?: unknown; exchangeTargetId?: unknown };
    const ids = rec.cards;
    if (!Array.isArray(ids) || ids.length === 0 || !ids.every((id) => typeof id === "string")) {
      return fail("INVALID_ACTION", "낼 카드 선택 필요", { key: "cards.pick" });
    }
    const hand = this.hands.get(playerId) ?? [];
    const chosen: AlloutCard[] = [];
    for (const id of ids) {
      const card = hand.find((c) => c.id === id && !chosen.includes(c));
      if (!card) return fail("INVALID_ACTION", "없는 카드");
      chosen.push(card);
    }

    // After drawing, the play must include the just-drawn card.
    if (this.drawnPending?.playerId === playerId) {
      if (!chosen.some((c) => c.id === this.drawnPending!.cardId)) {
        return fail("INVALID_ACTION", "뽑은 카드 포함 필수", { key: "allout.needDrawn" });
      }
    }

    const parsed = alloutParseSet(chosen);
    if (!parsed.ok) return fail("INVALID_ACTION", parsed.message, { key: parsed.key });

    const kind = parsed.kind;
    const chosenColor = ALLOUT_COLORS.includes(rec.chosenColor as AlloutColor)
      ? (rec.chosenColor as AlloutColor)
      : null;
    // an Exchange names its colour after the swap (allout:color), the rest with the play
    if (alloutIsColorless(kind) && kind !== "exchange" && chosenColor === null) {
      return fail("INVALID_ACTION", "색 선택 필요", { key: "allout.pickColor" });
    }

    const refusal = alloutSetRefusal(parsed, chosen, this.table());
    if (refusal) return fail("INVALID_ACTION", refusal.message, { key: refusal.key });

    // exchange target validation
    let target: string | null = null;
    if (kind === "exchange") {
      const tid = rec.exchangeTargetId;
      if (typeof tid !== "string" || tid === playerId || !this.players.some((p) => p.id === tid) || !this.isActive(tid)) {
        return fail("INVALID_ACTION", "교환 상대 선택 필요", { key: "allout.pickTarget" });
      }
      target = tid;
    }

    // Commit: remove cards, update discard/active color.
    this.hands.set(
      playerId,
      hand.filter((c) => !chosen.includes(c)),
    );
    for (const c of chosen) this.discardPile.push(c);
    this.activeColor = parsed.lastColor ?? chosenColor ?? this.activeColor;
    this.lastPlay = { byPlayerId: playerId, cardIds: chosen.map((c) => c.id), seq: ++this.moveSeq };
    this.stallPasses = 0;

    this.applyEffect(playerId, parsed, target);

    // Empty hand = finished (rank); else check bankruptcy. Exchange can empty the
    // TARGET too (they received the player's now-empty hand), so check both seats.
    const affected = target ? [playerId, target] : [playerId];
    for (const id of affected) {
      if ((this.hands.get(id) ?? []).length === 0) this.markFinished(id, false);
      else this.checkBankrupt(id);
    }
    this.drawnPending = null;

    if (kind === "exchange" && chosenColor === null) {
      // the turn stays here, on a fresh clock, until the colour is named with the new hand in view
      this.colorPending = playerId;
      if (!this.isActive(playerId)) this.resolveColor(this.autoColor(playerId));
      else {
        this.checkRoundOver();
        this.armTurn(); // a fresh clock to look at the new hand
      }
      return ok();
    }
    this.advanceAfterEffect(playerId, parsed);
    this.checkRoundOver();
    this.armTurn();
    return ok();
  }

  // ---- after an Exchange: name the next colour ----
  chooseColor(playerId: string, payload: unknown): ActionResult {
    if (this.phase !== "play" || this.colorPending !== playerId) return fail("STALE_ACTION", "고를 색 없음");
    const color = (payload as { color?: unknown } | null)?.color;
    if (!ALLOUT_COLORS.includes(color as AlloutColor)) return fail("INVALID_ACTION", "색 선택 필요", { key: "allout.pickColor" });
    this.resolveColor(color as AlloutColor);
    return ok();
  }

  private resolveColor(color: AlloutColor): void {
    const id = this.colorPending;
    if (!id) return;
    this.colorPending = null;
    this.activeColor = color;
    this.currentTurnId = this.nextActiveAfter(id, this.direction);
    this.checkRoundOver();
    this.armTurn();
  }

  /** the colour a seat that cannot answer is given: the one it holds most of */
  private autoColor(playerId: string): AlloutColor {
    const counts = new Map<AlloutColor, number>();
    for (const card of this.hands.get(playerId) ?? []) {
      const c = colorOf(card);
      if (c) counts.set(c, (counts.get(c) ?? 0) + 1);
    }
    let best = this.activeColor;
    for (const c of ALLOUT_COLORS) if ((counts.get(c) ?? 0) > (counts.get(best) ?? 0)) best = c;
    return best;
  }

  // ---- draw: take the attack pile (under attack) or draw one (normal) ----
  draw(playerId: string): ActionResult {
    if (this.phase !== "play") return fail("INVALID_ACTION", "지금은 뽑기 불가");
    if (playerId !== this.currentTurnId) return fail("NOT_YOUR_TURN", "내 차례 아님");
    if (this.colorPending === playerId) return fail("INVALID_ACTION", "색 선택 필요", { key: "allout.pickColor" });
    if (this.drawnPending?.playerId === playerId) return fail("INVALID_ACTION", "이미 뽑음 · 내거나 패스", { key: "allout.alreadyDrew" });

    if (this.pendingAttack > 0) {
      const taken = this.drawFromPile(this.pendingAttack);
      this.hands.set(playerId, sortHand([...(this.hands.get(playerId) ?? []), ...taken]));
      if (taken.length > 0) this.lastDraw = { playerId, count: taken.length, seq: ++this.moveSeq };
      this.pendingAttack = 0;
      this.attackFromId = null;
      this.checkBankrupt(playerId);
      if (this.isActive(playerId)) this.currentTurnId = this.nextActiveAfter(playerId, this.direction);
      else this.currentTurnId = this.nextActiveAfter(playerId, this.direction);
      this.checkRoundOver();
      this.armTurn();
      return ok();
    }

    const [card] = this.drawFromPile(1);
    if (!card) {
      // No cards anywhere to draw — just pass the turn.
      this.passWithoutCard(playerId);
      return ok();
    }
    this.hands.set(playerId, sortHand([...(this.hands.get(playerId) ?? []), card]));
    this.drawnPending = { playerId, cardId: card.id };
    this.lastDraw = { playerId, count: 1, seq: ++this.moveSeq };
    this.checkBankrupt(playerId);
    if (!this.isActive(playerId)) {
      this.drawnPending = null;
      this.currentTurnId = this.nextActiveAfter(playerId, this.direction);
      this.checkRoundOver();
      this.armTurn();
      return ok();
    }
    if (!this.hasLegalPlay(playerId)) {
      // the drawn card cannot be played: the turn moves on at once
      this.drawnPending = null;
      this.lastDraw = { playerId, count: 1, seq: this.moveSeq, passed: true };
      this.currentTurnId = this.nextActiveAfter(playerId, this.direction);
      this.checkRoundOver();
      this.armTurn();
      return ok();
    }
    // Same turn, same deadline: play the drawn card (with its same-number / same-kind
    // siblings) or pass.
    return ok();
  }

  // ---- pass: only after drawing (kept the drawn card) ----
  pass(playerId: string): ActionResult {
    if (this.phase !== "play") return fail("INVALID_ACTION", "지금은 패스 불가");
    if (playerId !== this.currentTurnId) return fail("NOT_YOUR_TURN", "내 차례 아님");
    if (this.drawnPending?.playerId !== playerId) {
      return fail("INVALID_ACTION", "뽑은 뒤에만 패스 가능", { key: "allout.passAfterDraw" });
    }
    this.drawnPending = null;
    this.currentTurnId = this.nextActiveAfter(playerId, this.direction);
    this.checkRoundOver();
    this.armTurn();
    return ok();
  }

  // ---- timers ----
  // Any client may report an expired deadline (rummikub pattern); the server
  // trusts only its own clock and also runs the same check on its tick.
  timeout(): ActionResult {
    // Nothing expired → a no-op: STALE_ACTION (no broadcast, no actionSeq bump).
    // The room's tick runs the same deadlines, so this is only a nudge.
    return this.tick(Date.now()) ? ok() : fail("STALE_ACTION", "만료된 제한 시간 없음");
  }

  /** Run every expired deadline. Returns true when the state changed. */
  tick(now: number): boolean {
    if (this.result || this.phase !== "play" || !this.currentTurnId) return false;
    this.tickNow = now;
    try {
      if (this.turnDeadline !== null && now >= this.turnDeadline) {
        this.forcedMove("timeout");
        return true;
      }
      return false;
    } finally {
      this.tickNow = null;
    }
  }

  isInSetup(): boolean {
    return this.phase === "setup";
  }

  /** Fewer seats than the game needs (kicks / forfeits): end it now with the
   * scores so far — or as canceled when nothing was scored yet. */
  finishEarly(): void {
    if (this.result) return;
    this.finish("인원이 부족해 게임을 마쳤어요.", !this.hasScores());
  }

  getCurrentActorId(): string | null {
    return this.phase === "play" ? this.currentTurnId : null;
  }

  isTurnTimed(): boolean {
    return this.turnSeconds !== 0;
  }

  // Host skip (untimed games only — the room checks the grace).
  skipActor(): ActionResult {
    if (this.phase !== "play" || !this.currentTurnId) return fail("INVALID_ACTION", "건너뛸 차례 없음");
    this.forcedMove("skip");
    return ok();
  }

  // D-turn-timer: take what must be taken, otherwise draw one, and move on.
  private forcedMove(reason: AlloutLastAuto["reason"]): void {
    const id = this.currentTurnId;
    if (!id) return;
    let kind: AlloutLastAuto["kind"];
    if (this.colorPending === id) {
      kind = "color";
      this.resolveColor(this.autoColor(id));
    } else if (this.drawnPending?.playerId === id) {
      kind = "pass";
      this.pass(id);
    } else if (this.pendingAttack > 0) {
      kind = "take";
      this.draw(id);
    } else if (this.disconnected.has(id)) {
      // An away seat is moved on WITHOUT drawing. Drawing for it on every
      // skip / timeout let the absent hand soak up the whole deck, after which
      // nobody else could draw and the round never ended.
      kind = "pass";
      this.passWithoutCard(id);
    } else {
      kind = "draw";
      this.draw(id);
      if (this.phase === "play" && this.drawnPending?.playerId === id) this.pass(id);
    }
    this.autoSeq += 1;
    this.lastAuto = { playerId: id, kind, reason, seq: this.autoSeq };
  }

  // The turn ends with no card drawn or played. While nothing is drawable this
  // counts toward the stall; a full lap of such passes ends the round.
  private passWithoutCard(playerId: string): void {
    if (!this.canDrawAny()) this.stallPasses += 1;
    this.currentTurnId = this.nextActiveAfter(playerId, this.direction);
    if (!this.checkRoundOver() && this.stallPasses >= this.activeCount()) {
      this.endRoundByStall();
    }
    this.armTurn();
  }

  private canDrawAny(): boolean {
    return this.drawPile.length > 0 || this.discardPile.length > 1;
  }

  private now(): number {
    return this.tickNow ?? Date.now();
  }

  // Start the turn clock for whoever holds the turn now.
  private armTurn(): void {
    const turn = this.phase === "play" ? this.currentTurnId : null;
    this.turnDeadline = turn && this.turnSeconds !== 0 ? this.now() + this.turnSeconds * 1000 : null;
  }

  // Is there ANY legal set in this hand right now? (shared rule; after a draw it must hold the drawn card)
  private hasLegalPlay(playerId: string): boolean {
    return alloutHasLegalPlay(this.hands.get(playerId) ?? [], this.table(), {
      mustInclude: this.drawnPending?.playerId === playerId ? this.drawnPending.cardId : null,
      exchangePartner: this.order.some((id) => id !== playerId && this.isActive(id)),
    });
  }

  private table(): AlloutTable {
    return { top: this.topCard(), activeColor: this.activeColor, pendingAttack: this.pendingAttack };
  }

  // ---- anyone: roundEnd -> next round ----
  nextRound(playerId: string): ActionResult {
    // A second [다음 라운드] crossing the first on the wire is late, not wrong.
    if (this.phase === "setup") return fail("INVALID_ACTION", "지금은 다음 라운드 불가");
    if (this.phase !== "roundEnd") return fail("STALE_ACTION", "이미 다음 라운드");
    if (!this.players.some((p) => p.id === playerId)) return fail("INVALID_ACTION", "참가자 아님");
    if (this.roundNumber >= this.totalRounds) {
      this.finish("모든 라운드가 끝났어요.");
      return ok();
    }
    this.beginRound();
    return ok();
  }

  // ---- the room's early-end vote: any time past setup ----
  // A passed vote ends the game: on the results screen when something was
  // scored, otherwise "canceled" (the room goes back to the lobby with a notice).
  readonly endVote: EndVoteHooks = {
    canPropose: () => (this.phase === "setup" || this.phase === "ended" ? voteRefusal("지금은 발의 불가") : null),
    finish: () => this.finish("투표로 게임을 종료했어요.", !this.hasScores()),
  };

  // ---- lifecycle hooks ----
  onPlayerLeave(playerId: string): void {
    this.disconnected.add(playerId);
  }

  onPlayerReturn(playerId: string): void {
    this.disconnected.delete(playerId);
  }

  onPlayerRemoved(playerId: string): void {
    const wasCurrent = this.currentTurnId === playerId;
    const replacement = wasCurrent ? this.nextActiveAfter(playerId, this.direction) : null;

    this.players = this.players.filter((p) => p.id !== playerId);
    // The leaver's cards stay in the game: back into the draw pile, reshuffled.
    const leftBehind = this.hands.get(playerId) ?? [];
    if (leftBehind.length > 0 && this.phase === "play") {
      this.drawPile = this.randomizer.shuffle([...this.drawPile, ...leftBehind]);
      this.stallPasses = 0;
    }
    this.hands.delete(playerId);
    this.cumulative.delete(playerId);
    this.roundRank.delete(playerId);
    this.order = this.order.filter((id) => id !== playerId);
    this.finishedNormal = this.finishedNormal.filter((id) => id !== playerId);
    this.bankruptOrder = this.bankruptOrder.filter((id) => id !== playerId);
    if (this.lastRoundRanking) this.lastRoundRanking = this.lastRoundRanking.filter((id) => id !== playerId);
    this.disconnected.delete(playerId);
    if (this.attackFromId === playerId) this.attackFromId = null;
    if (this.drawnPending?.playerId === playerId) this.drawnPending = null;
    if (this.colorPending === playerId) this.colorPending = null; // the colour stays as it was
    // animation triggers pointing at the leaver would be ghosts
    if (this.lastPlay?.byPlayerId === playerId) this.lastPlay = null;
    if (this.lastDraw?.playerId === playerId) this.lastDraw = null;
    if (this.lastAuto?.playerId === playerId) this.lastAuto = null;

    if (this.phase === "play") {
      if (wasCurrent) {
        // Hand the turn (and any pending attack) to the next active seat so the
        // game doesn't freeze waiting on a player who is gone.
        this.currentTurnId = replacement && replacement !== playerId ? replacement : this.nextActiveAfter2();
      }
      if (!this.checkRoundOver() && this.stallPasses > 0 && this.stallPasses >= this.activeCount()) {
        // The seat everyone was still waiting on left mid-stall.
        this.endRoundByStall();
      }
      if (wasCurrent || this.phase !== "play") this.armTurn();
    }
  }

  isOver(): GameResult | null {
    return this.result;
  }

  getPublicState(): AlloutPublicState {
    const players: AlloutPlayerPublic[] = this.players.map((p) => ({
      playerId: p.id,
      handCount: (this.hands.get(p.id) ?? []).length,
      rank: this.roundRank.get(p.id) ?? null,
      cumulativeScore: this.cumulative.get(p.id) ?? 0,
      finished: !this.isActive(p.id) && (this.phase === "play" || this.phase === "roundEnd"),
      bankrupt: this.bankruptOrder.includes(p.id),
    }));
    const top = this.discardPile.length > 0 && this.phase !== "setup"
      ? { card: this.discardPile[this.discardPile.length - 1]!, color: this.activeColor }
      : null;
    return {
      phase: this.phase,
      roundNumber: this.roundNumber,
      totalRounds: this.totalRounds,
      bankruptcyOn: this.bankruptcyOn,
      bankruptcyLimit: this.bankruptcyLimit,
      doubleDeck: this.doubleDeck,
      drawPileCount: this.drawPile.length,
      order: [...this.order],
      players,
      currentTurnPlayerId: this.currentTurnId,
      direction: this.direction,
      top,
      pendingAttack: this.pendingAttack,
      attackFromId: this.attackFromId,
      drawnPendingPlayerId: this.drawnPending?.playerId ?? null,
      colorPendingPlayerId: this.phase === "play" ? this.colorPending : null,
      lastRoundRanking: this.lastRoundRanking,
      roundEndReason: this.phase === "roundEnd" || this.phase === "ended" ? this.roundEndReason : null,
      lastPlay: this.lastPlay,
      lastDraw: this.lastDraw,
      turnSeconds: this.turnSeconds,
      turnDeadline: this.phase === "play" ? this.turnDeadline : null,
      lastAuto: this.lastAuto,
    };
  }

  getStateFor(playerId: string): AlloutPrivateState {
    return {
      hand: sortHand(this.hands.get(playerId) ?? []),
      drawnCardId: this.drawnPending?.playerId === playerId ? this.drawnPending.cardId : null,
    };
  }

  // ============================ internals ============================

  private buildDeck(): AlloutCard[] {
    const copies = alloutDeckCopies(this.players.length);
    const deck: AlloutCard[] = [];
    for (let c = 0; c < copies; c += 1) {
      for (const color of ALLOUT_COLORS) {
        for (let v = 1; v <= 13; v += 1) deck.push({ id: `num-${color}-${v}-${c}`, kind: "number", color, value: v });
        for (let i = 0; i < 2; i += 1) deck.push({ id: `p2-${color}-${c}-${i}`, kind: "plus2", color });
        deck.push({ id: `rv-${color}-${c}`, kind: "reverse", color });
        deck.push({ id: `sh-${color}-${c}`, kind: "shield", color });
      }
      for (let i = 0; i < 4; i += 1) deck.push({ id: `p4-${c}-${i}`, kind: "plus4" });
      deck.push({ id: `p7-${c}`, kind: "plus7" });
      deck.push({ id: `xc-${c}`, kind: "exchange" });
      for (let i = 0; i < 2; i += 1) deck.push({ id: `rf-${c}-${i}`, kind: "reflect" });
      for (let i = 0; i < 4; i += 1) deck.push({ id: `wd-${c}-${i}`, kind: "wild" });
    }
    return deck;
  }

  private beginRound(): void {
    this.roundNumber += 1;
    this.finishedNormal = [];
    this.bankruptOrder = [];
    this.roundRank.clear();
    this.drawnPending = null;
    this.pendingAttack = 0;
    this.attackFromId = null;
    this.direction = 1;
    this.lastPlay = null;
    this.lastDraw = null;
    this.stallPasses = 0;
    this.roundEndReason = null;

    const deck = this.randomizer.shuffle(this.buildDeck());
    let idx = 0;
    this.hands = new Map();
    for (const id of this.order) {
      this.hands.set(id, sortHand(deck.slice(idx, idx + ALLOUT_START_HAND)));
      idx += ALLOUT_START_HAND;
    }
    const rest = deck.slice(idx);
    // Start card must be a plain number card (re-home specials to the bottom).
    const startIdx = rest.findIndex((c) => c.kind === "number");
    const start = startIdx >= 0 ? rest.splice(startIdx, 1)[0]! : rest.shift()!;
    this.drawPile = rest;
    this.discardPile = [start];
    this.activeColor = colorOf(start) ?? "red";
    this.currentTurnId = this.order[0]!;
    this.phase = "play";
    this.armTurn();
  }

  private topCard(): AlloutCard {
    return this.discardPile[this.discardPile.length - 1]!;
  }

  private applyEffect(playerId: string, parsed: AlloutSet, target: string | null): void {
    switch (parsed.kind) {
      case "plus2":
      case "plus4":
      case "plus7":
        this.pendingAttack += alloutAttackAmount(parsed.kind) * parsed.count;
        this.attackFromId = playerId;
        break;
      case "shield":
        this.pendingAttack = 0;
        this.attackFromId = null;
        break;
      case "exchange":
        if (target) {
          const mine = this.hands.get(playerId) ?? [];
          const theirs = this.hands.get(target) ?? [];
          this.hands.set(playerId, sortHand(theirs));
          this.hands.set(target, sortHand(mine));
        }
        break;
      // number / reverse / reflect / wild: no pending-attack change here
      default:
        break;
    }
  }

  private advanceAfterEffect(playerId: string, parsed: AlloutSet): void {
    if (parsed.kind === "reflect") {
      // Bounce the whole stack back along a reversed order to the last attacker.
      this.direction = (this.direction * -1) as 1 | -1;
      const tgt = this.attackFromId && this.isActive(this.attackFromId)
        ? this.attackFromId
        : this.nextActiveAfter(playerId, this.direction);
      this.attackFromId = playerId;
      this.currentTurnId = tgt;
      return;
    }
    if (parsed.kind === "reverse") {
      if (parsed.count % 2 === 1) this.direction = (this.direction * -1) as 1 | -1;
      const selfAgain = parsed.count % 2 === 0 || this.activeCount() === 2;
      if (selfAgain && this.isActive(playerId)) {
        this.currentTurnId = playerId;
        return;
      }
      this.currentTurnId = this.nextActiveAfter(playerId, this.direction);
      return;
    }
    this.currentTurnId = this.nextActiveAfter(playerId, this.direction);
  }

  private drawFromPile(n: number): AlloutCard[] {
    const out: AlloutCard[] = [];
    for (let i = 0; i < n; i += 1) {
      if (this.drawPile.length === 0) {
        if (this.discardPile.length <= 1) break; // nothing to reshuffle
        const top = this.discardPile.pop()!;
        this.drawPile = this.randomizer.shuffle(this.discardPile);
        this.discardPile = [top];
      }
      const card = this.drawPile.pop();
      if (!card) break;
      out.push(card);
    }
    if (out.length > 0) this.stallPasses = 0;
    return out;
  }

  private markFinished(id: string, bankrupt: boolean): void {
    if (this.finishedNormal.includes(id) || this.bankruptOrder.includes(id)) return;
    if (bankrupt) this.bankruptOrder.push(id);
    else this.finishedNormal.push(id);
  }

  private checkBankrupt(id: string): void {
    if (!this.bankruptcyOn) return;
    if (!this.isActive(id)) return;
    if ((this.hands.get(id) ?? []).length >= this.bankruptcyLimit) this.markFinished(id, true);
  }

  private isActive(id: string): boolean {
    return !this.finishedNormal.includes(id) && !this.bankruptOrder.includes(id);
  }

  private activeCount(): number {
    return this.order.filter((id) => this.isActive(id)).length;
  }

  private nextActiveAfter(from: string, direction: 1 | -1): string | null {
    const n = this.order.length;
    if (n === 0) return null;
    let idx = this.order.indexOf(from);
    if (idx < 0) idx = 0;
    for (let step = 1; step <= n; step += 1) {
      const cand = this.order[(((idx + step * direction) % n) + n) % n]!;
      if (this.isActive(cand)) return cand;
    }
    return null;
  }

  // First active seat (fallback when the reference player is gone).
  private nextActiveAfter2(): string | null {
    return this.order.find((id) => this.isActive(id)) ?? null;
  }

  private checkRoundOver(): boolean {
    if (this.phase !== "play") return false;
    const active = this.order.filter((id) => this.isActive(id));
    if (active.length > 1) return false;

    const survivor = active[0] ?? null;
    const ranking = [...this.finishedNormal];
    if (survivor) ranking.push(survivor);
    for (const id of [...this.bankruptOrder].reverse()) ranking.push(id); // earliest bankrupt = worst
    for (const id of this.order) if (!ranking.includes(id)) ranking.push(id);

    this.closeRound(ranking, new Map(ranking.map((id, i) => [id, i + 1])));
    return true;
  }

  // Nobody can play and nothing can be drawn: rank the seats still holding
  // cards by hand count (fewer = better, equal = the same place), between the
  // seats that already finished and the bankrupt ones.
  private endRoundByStall(): void {
    if (this.phase !== "play") return;
    const count = (id: string): number => (this.hands.get(id) ?? []).length;
    const active = this.order.filter((id) => this.isActive(id)).sort((a, b) => count(a) - count(b));
    const bankrupt = [...this.bankruptOrder].reverse();
    const ranking = [...this.finishedNormal, ...active, ...bankrupt];
    const ranks = new Map<string, number>();
    this.finishedNormal.forEach((id, i) => ranks.set(id, i + 1));
    for (const id of active) {
      ranks.set(id, this.finishedNormal.length + 1 + active.filter((other) => count(other) < count(id)).length);
    }
    bankrupt.forEach((id, i) => ranks.set(id, this.finishedNormal.length + active.length + i + 1));
    this.closeRound(ranking, ranks);
    this.roundEndReason = "stall";
  }

  private closeRound(ranking: string[], ranks: Map<string, number>): void {
    this.roundRank.clear();
    for (const id of ranking) {
      const rank = ranks.get(id) ?? ranking.length;
      this.roundRank.set(id, rank);
      this.cumulative.set(id, (this.cumulative.get(id) ?? 0) + rank);
    }
    this.lastRoundRanking = ranking;
    this.order = [...ranking];
    this.currentTurnId = null;
    this.pendingAttack = 0;
    this.attackFromId = null;
    this.drawnPending = null;
    this.colorPending = null;
    this.stallPasses = 0;
    this.phase = "roundEnd";
  }

  private hasScores(): boolean {
    return [...this.cumulative.values()].some((value) => value !== 0);
  }

  private finish(summary: string, canceled = false): void {
    const ranking = this.players
      .map((p) => ({ playerId: p.id, score: this.cumulative.get(p.id) ?? 0 }))
      .sort((a, b) => a.score - b.score)
      // Equal totals share a place (1, 1, 3): rank = 1 + how many did strictly better.
      .map((entry, _index, all) => ({
        playerId: entry.playerId,
        rank: 1 + all.filter((other) => other.score < entry.score).length,
        scoreDelta: entry.score,
      }));
    const best = ranking.length > 0 ? ranking[0]!.scoreDelta : 0;
    const winners = ranking.filter((r) => r.scoreDelta === best).map((r) => r.playerId);
    this.result = { ranking, winnerPlayerIds: winners, summary, canceled };
    this.phase = "ended";
    this.turnDeadline = null;
  }

  // ----- test-only helpers (deterministic scenarios) -----
  /** @internal test-only */
  forTest_setHand(id: string, cards: AlloutCard[]): void {
    this.hands.set(id, sortHand(cards));
  }
  /** @internal test-only */
  forTest_setTop(card: AlloutCard, color: AlloutColor): void {
    this.discardPile = [card];
    this.activeColor = color;
  }
  /** @internal test-only: nothing left to draw (pair with forTest_setTop). */
  forTest_emptyDrawPile(): void {
    this.drawPile = [];
  }
  /** @internal test-only: the next draws come off these, first card first. */
  forTest_stackDraw(cards: AlloutCard[]): void {
    this.drawPile = [...this.drawPile, ...[...cards].reverse()];
  }
  /** @internal test-only */
  forTest_setTurn(id: string): void {
    this.currentTurnId = id;
  }
  /** @internal test-only */
  forTest_setPending(amount: number, fromId: string | null): void {
    this.pendingAttack = amount;
    this.attackFromId = fromId;
  }
  /** @internal test-only: re-run the clocks after rigging hands/turn. */
  forTest_rearm(): void {
    this.armTurn();
  }
}
