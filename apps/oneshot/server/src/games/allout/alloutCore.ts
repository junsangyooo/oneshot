import type {
  AlloutCard,
  AlloutColor,
  AlloutKind,
  AlloutLastAuto,
  AlloutPlayerPublic,
  AlloutPrivateState,
  AlloutPublicState,
  AlloutPhase,
  ErrorCode,
  ErrorDetail,
  GameResult,
  PublicPlayerState,
  TurnSecondsOption,
} from "@oneshot/shared";
import {
  ALLOUT_AUTO_PASS_MS,
  ALLOUT_AUTO_TAKE_MS,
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
  END_VOTE_COOLDOWN_MS,
  alloutAttackAmount,
  alloutDeckCopies,
} from "@oneshot/shared";
import { Randomizer } from "../../core/Randomizer";
import { endVoteTally } from "../endVote";
import type { ActionResult } from "../GameModule";

const ok = (): ActionResult => ({ ok: true });
const fail = (code: ErrorCode, message: string, detail?: ErrorDetail): ActionResult => ({
  ok: false,
  code,
  message,
  ...(detail ? { detail } : {}),
});

const COLORLESS: AlloutKind[] = ["plus4", "plus7", "exchange", "reflect", "wild"];
const isColorless = (kind: AlloutKind): boolean => COLORLESS.includes(kind);
const colorOf = (card: AlloutCard): AlloutColor | null =>
  "color" in card ? card.color : null;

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

type ParsedSet =
  | { ok: true; kind: AlloutKind; value: number | null; count: number; lastColor: AlloutColor | null }
  | { ok: false; message: string; key: string };

// ALL OUT rules engine. Authoritative; hands (and the just-drawn card) leave only
// through getStateFor(). All randomness flows through the injected seed.
export class AlloutCore {
  private players: PublicPlayerState[] = [];
  private randomizer = new Randomizer("allout");
  readonly minPlayers = 2;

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
  private endVote: { proposedBy: string; votes: Map<string, boolean> } | null = null;
  private voteCooldownUntil = 0;
  private result: GameResult | null = null;

  // Animation triggers (see AlloutPublicState). One monotonic counter stamps both.
  private lastPlay: { byPlayerId: string; cardIds: string[]; seq: number } | null = null;
  private lastDraw: { playerId: string; count: number; seq: number } | null = null;
  private moveSeq = 0;

  // timers (server-authoritative; driven by tick())
  private turnSeconds: TurnSecondsOption = DEFAULT_TURN_SECONDS;
  private turnDeadline: number | null = null;
  private autoActAt: number | null = null; // no decision left → the server acts
  private autoActKind: "take" | "pass" | null = null;
  private lastAuto: AlloutLastAuto | null = null;
  private autoSeq = 0;
  private tickNow: number | null = null;

  start(input: { players: PublicPlayerState[]; randomSeed: string }): void {
    if (input.players.length < this.minPlayers) {
      throw new Error(`ALL OUT requires at least ${this.minPlayers} players`);
    }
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
    this.finishedNormal = [];
    this.bankruptOrder = [];
    this.roundRank.clear();
    this.cumulative = new Map(this.players.map((p) => [p.id, 0]));
    this.lastRoundRanking = null;
    this.disconnected.clear();
    this.endVote = null;
    this.result = null;
    this.turnSeconds = DEFAULT_TURN_SECONDS;
    this.turnDeadline = null;
    this.autoActAt = null;
    this.autoActKind = null;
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

    const parsed = this.parseSet(chosen);
    if (!parsed.ok) return fail("INVALID_ACTION", parsed.message, { key: parsed.key });

    const kind = parsed.kind;
    const chosenColor = ALLOUT_COLORS.includes(rec.chosenColor as AlloutColor)
      ? (rec.chosenColor as AlloutColor)
      : null;
    if (isColorless(kind) && kind !== "reflect" && chosenColor === null) {
      return fail("INVALID_ACTION", "색 선택 필요", { key: "allout.pickColor" });
    }
    if (kind === "reflect" && chosenColor === null) return fail("INVALID_ACTION", "색 선택 필요", { key: "allout.pickColor" });

    const legal = this.checkLegal(parsed, chosen);
    if (!legal.ok) return fail("INVALID_ACTION", legal.message, { key: legal.key });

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

    this.advanceAfterEffect(playerId, parsed);
    this.checkRoundOver();
    this.armTurn(true);
    return ok();
  }

  // ---- draw: take the attack pile (under attack) or draw one (normal) ----
  draw(playerId: string): ActionResult {
    if (this.phase !== "play") return fail("INVALID_ACTION", "지금은 뽑기 불가");
    if (playerId !== this.currentTurnId) return fail("NOT_YOUR_TURN", "내 차례 아님");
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
      this.armTurn(true);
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
      this.armTurn(true);
      return ok();
    }
    // Same turn, same deadline — only the "drew an unplayable card" beat starts.
    this.armTurn(false);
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
    this.armTurn(true);
    return ok();
  }

  // ---- timers ----
  // Any client may report an expired deadline (rummikub pattern); the server
  // trusts only its own clock and also runs the same check on its tick.
  timeout(): ActionResult {
    // Nothing expired → nothing public changed → no broadcast needed.
    return this.tick(Date.now()) ? ok() : { ok: true, privateOnly: true };
  }

  /** Run every expired deadline. Returns true when the state changed. */
  tick(now: number): boolean {
    if (this.result || this.phase !== "play" || !this.currentTurnId) return false;
    this.tickNow = now;
    try {
      if (this.autoActAt !== null && now >= this.autoActAt) {
        this.forcedMove("noMove");
        return true;
      }
      if (this.turnDeadline !== null && now >= this.turnDeadline) {
        this.forcedMove("timeout");
        return true;
      }
      return false;
    } finally {
      this.tickNow = null;
    }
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
    if (this.drawnPending?.playerId === id) {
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
    this.armTurn(true);
  }

  private canDrawAny(): boolean {
    return this.drawPile.length > 0 || this.discardPile.length > 1;
  }

  private now(): number {
    return this.tickNow ?? Date.now();
  }

  // (Re)start the clocks for whoever holds the turn now. resetDeadline=false
  // keeps the running turn deadline (the same turn continues after a draw).
  private armTurn(resetDeadline: boolean): void {
    const turn = this.phase === "play" ? this.currentTurnId : null;
    if (!turn) {
      this.turnDeadline = null;
      this.autoActAt = null;
      this.autoActKind = null;
      return;
    }
    if (resetDeadline) {
      this.turnDeadline = this.turnSeconds !== 0 ? this.now() + this.turnSeconds * 1000 : null;
    }
    const drew = this.drawnPending?.playerId === turn;
    const stuck = (drew || this.pendingAttack > 0) && !this.hasLegalPlay(turn);
    if (stuck) {
      this.autoActKind = drew ? "pass" : "take";
      this.autoActAt = this.now() + (drew ? ALLOUT_AUTO_PASS_MS : ALLOUT_AUTO_TAKE_MS);
    } else {
      this.autoActAt = null;
      this.autoActKind = null;
    }
  }

  // Is there ANY legal set in this hand right now? Legality only ever improves
  // by adding same-kind cards (a color match on any one of them is enough), so
  // testing each maximal same-number / same-kind group is exhaustive.
  private hasLegalPlay(playerId: string): boolean {
    const hand = this.hands.get(playerId) ?? [];
    const mustInclude = this.drawnPending?.playerId === playerId ? this.drawnPending.cardId : null;
    const groups = new Map<string, AlloutCard[]>();
    for (const card of hand) {
      const key = card.kind === "number" ? `n${card.value}` : card.kind;
      const group = groups.get(key) ?? [];
      group.push(card);
      groups.set(key, group);
    }
    for (const group of groups.values()) {
      if (mustInclude && !group.some((c) => c.id === mustInclude)) continue;
      const parsed = this.parseSet(group);
      if (!parsed.ok || !this.checkLegal(parsed, group).ok) continue;
      if (parsed.kind === "exchange" && !this.order.some((id) => id !== playerId && this.isActive(id))) continue;
      return true;
    }
    return false;
  }

  // ---- anyone: roundEnd -> next round ----
  nextRound(playerId: string): ActionResult {
    if (this.phase !== "roundEnd") return fail("INVALID_ACTION", "지금은 다음 라운드 불가");
    if (!this.players.some((p) => p.id === playerId)) return fail("INVALID_ACTION", "참가자 아님");
    if (this.roundNumber >= this.totalRounds) {
      this.finish("모든 라운드가 끝났어요.");
      return ok();
    }
    this.beginRound();
    return ok();
  }

  // ---- anyone: early-end vote (rejected votes start a cooldown) ----
  proposeEnd(playerId: string): ActionResult {
    if (!this.players.some((p) => p.id === playerId)) return fail("INVALID_ACTION", "참가자 아님");
    if (this.phase === "setup" || this.phase === "ended") return fail("INVALID_ACTION", "지금은 발의 불가");
    if (this.endVote) return fail("INVALID_ACTION", "이미 투표 진행 중", { key: "voteOpen" });
    if (Date.now() < this.voteCooldownUntil) {
      const s = Math.ceil((this.voteCooldownUntil - Date.now()) / 1000);
      return fail("INVALID_ACTION", `부결 직후 · ${s}초 뒤 재발의 가능`, {
        key: "voteCooldown",
        params: { seconds: s },
      });
    }
    this.endVote = { proposedBy: playerId, votes: new Map([[playerId, true]]) };
    this.resolveEndVote();
    return ok();
  }

  voteEnd(playerId: string, payload: unknown): ActionResult {
    if (!this.endVote) return fail("INVALID_ACTION", "진행 중인 투표 없음", { key: "noVote" });
    if (!this.players.some((p) => p.id === playerId)) return fail("INVALID_ACTION", "참가자 아님");
    const agree = (payload as { agree?: unknown })?.agree;
    if (typeof agree !== "boolean") return fail("INVALID_ACTION", "투표 오류");
    this.endVote.votes.set(playerId, agree);
    this.resolveEndVote();
    return ok();
  }

  // ---- lifecycle hooks ----
  onPlayerLeave(playerId: string): void {
    this.disconnected.add(playerId);
    if (this.endVote) this.resolveEndVote();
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
    this.disconnected.delete(playerId);
    if (this.attackFromId === playerId) this.attackFromId = null;
    if (this.drawnPending?.playerId === playerId) this.drawnPending = null;
    if (this.endVote) {
      this.endVote.votes.delete(playerId);
      this.resolveEndVote();
    }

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
      if (wasCurrent || this.phase !== "play") this.armTurn(true);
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
      lastRoundRanking: this.lastRoundRanking,
      roundEndReason: this.phase === "roundEnd" || this.phase === "ended" ? this.roundEndReason : null,
      endVote: this.endVote
        ? {
            proposedBy: this.endVote.proposedBy,
            votes: Object.fromEntries(this.endVote.votes),
            ...endVoteTally(
              this.endVote.votes,
              this.players.filter((p) => !this.disconnected.has(p.id)).map((p) => p.id),
            ),
          }
        : null,
      endVoteCooldownUntil: this.voteCooldownUntil > Date.now() ? this.voteCooldownUntil : null,
      lastPlay: this.lastPlay,
      lastDraw: this.lastDraw,
      turnSeconds: this.turnSeconds,
      turnDeadline: this.phase === "play" ? this.turnDeadline : null,
      autoActAt: this.phase === "play" ? this.autoActAt : null,
      autoActKind: this.phase === "play" ? this.autoActKind : null,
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
    this.armTurn(true);
  }

  private parseSet(cards: AlloutCard[]): ParsedSet {
    if (cards.length === 0) return { ok: false, message: "낼 카드 선택 필요", key: "cards.pick" };
    const kinds = new Set(cards.map((c) => c.kind));
    const last = cards[cards.length - 1]!;
    if (kinds.size === 1 && cards[0]!.kind === "number") {
      const value = (cards[0] as Extract<AlloutCard, { kind: "number" }>).value;
      if (!cards.every((c) => c.kind === "number" && c.value === value)) {
        return { ok: false, message: "같은 숫자만 함께 가능", key: "cards.sameNumber" };
      }
      return { ok: true, kind: "number", value, count: cards.length, lastColor: colorOf(last) };
    }
    if (kinds.size > 1) {
      return { ok: false, message: "같은 숫자나 같은 기능 카드만 함께 가능", key: "allout.sameKind" };
    }
    const kind = cards[0]!.kind;
    return { ok: true, kind, value: null, count: cards.length, lastColor: colorOf(last) };
  }

  private topCard(): AlloutCard {
    return this.discardPile[this.discardPile.length - 1]!;
  }

  private checkLegal(
    parsed: Extract<ParsedSet, { ok: true }>,
    cards: AlloutCard[],
  ): { ok: true } | { ok: false; message: string; key: string } {
    const kind = parsed.kind;
    const top = this.topCard();
    const colorMatch = cards.some((c) => colorOf(c) === this.activeColor);

    if (this.pendingAttack > 0) {
      // Under attack: only attacks / shield / reflect may be played.
      if (kind === "plus4" || kind === "plus7" || kind === "reflect") return { ok: true };
      if (kind === "plus2") {
        if (top.kind === "plus2" || colorMatch) return { ok: true };
        return { ok: false, message: "+2는 같은 색이나 +2 위에만 가능", key: "allout.plus2" };
      }
      if (kind === "shield") {
        if (colorMatch) return { ok: true };
        return { ok: false, message: "현재 색 실드만 가능", key: "allout.shieldColor" };
      }
      return { ok: false, message: "공격·실드·리플렉트만 가능", key: "allout.underAttack" };
    }

    // Not under attack.
    if (kind === "plus4" || kind === "plus7" || kind === "exchange" || kind === "wild") return { ok: true };
    if (kind === "reflect") return { ok: false, message: "리플렉트는 공격받을 때만 가능", key: "allout.reflectIdle" };
    if (kind === "shield") return { ok: false, message: "실드는 공격받을 때만 가능", key: "allout.shieldIdle" };
    if (kind === "number") {
      const numMatch = top.kind === "number" && top.value === parsed.value;
      if (numMatch || colorMatch) return { ok: true };
      return { ok: false, message: "색이나 숫자 일치 필요", key: "allout.matchNumber" };
    }
    // plus2 / reverse as an opener
    if (top.kind === kind || colorMatch) return { ok: true };
    return { ok: false, message: "색이나 종류 일치 필요", key: "allout.matchKind" };
  }

  private applyEffect(playerId: string, parsed: Extract<ParsedSet, { ok: true }>, target: string | null): void {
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

  private advanceAfterEffect(playerId: string, parsed: Extract<ParsedSet, { ok: true }>): void {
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
    this.stallPasses = 0;
    this.phase = "roundEnd";
  }

  private resolveEndVote(): void {
    if (!this.endVote) return;
    const connected = this.players.filter((p) => !this.disconnected.has(p.id));
    const total = connected.length;
    if (total === 0) {
      this.endVote = null;
      return;
    }
    const cast = [...this.endVote.votes.entries()].filter(([id]) => connected.some((p) => p.id === id));
    const agrees = cast.filter(([, v]) => v).length;
    const rejects = cast.filter(([, v]) => !v).length;
    if (agrees * 2 > total) {
      this.endVote = null;
      // A game that already has scores ends on the results screen like any other
      // ending; only a game stopped before anything was scored is "canceled"
      // (the room goes back to the lobby and says so with a notice).
      this.finish("투표로 게임을 종료했어요.", !this.hasScores());
      return;
    }
    // A rejected vote starts a cooldown so nobody can spam re-proposals.
    const undecided = total - cast.length;
    if ((agrees + undecided) * 2 <= total || rejects * 2 >= total) {
      this.endVote = null;
      this.voteCooldownUntil = Date.now() + END_VOTE_COOLDOWN_MS;
    }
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
    this.endVote = null;
    this.turnDeadline = null;
    this.autoActAt = null;
    this.autoActKind = null;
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
    this.armTurn(true);
  }
}
