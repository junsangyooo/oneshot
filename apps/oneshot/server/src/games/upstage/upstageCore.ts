import type {
  ErrorCode,
  ErrorDetail,
  GameResult,
  PublicPlayerState,
  TurnSecondsOption,
  UpstageCard,
  UpstageDeclareKind,
  UpstageLastAuto,
  UpstagePhase,
  UpstagePlay,
  UpstagePlayerPublic,
  UpstagePrivateState,
  UpstagePublicState,
} from "@oneshot/shared";
import {
  DEFAULT_TURN_SECONDS,
  END_VOTE_COOLDOWN_MS,
  TURN_SECONDS_OPTIONS,
  UPSTAGE_AUTO_PASS_MS,
  UPSTAGE_DEAL_WINDOW_MS,
  upstageCardStrength,
  upstageMaxRank,
  UPSTAGE_HANDS_MAX,
  UPSTAGE_HANDS_MIN,
} from "@oneshot/shared";
import { Randomizer } from "../../core/Randomizer";
import { endVoteTally } from "../endVote";
import type { ActionResult } from "../GameModule";

const ok = (): ActionResult => ({ ok: true });
// Accepted, but nothing the table may see changed (a secret answer).
const okPrivate = (): ActionResult => ({ ok: true, privateOnly: true });
const fail = (code: ErrorCode, message: string, detail?: ErrorDetail): ActionResult => ({
  ok: false,
  code,
  message,
  ...(detail ? { detail } : {}),
});

// Sort a hand strongest-first (lowest value), stars last.
const sortHand = (cards: UpstageCard[], maxRank: number): UpstageCard[] =>
  [...cards].sort((a, b) => upstageCardStrength(a, maxRank) - upstageCardStrength(b, maxRank));

// Upstage rules engine. Authoritative; secrets (hands, star ownership) leave only
// through getStateFor(). All randomness flows through the injected seed.
export class UpstageCore {
  private players: PublicPlayerState[] = [];
  private randomizer = new Randomizer("upstage");
  private minPlayers = 3;

  private phase: UpstagePhase = "setup";
  private penalty = false;
  private totalHands = 5;
  private handNumber = 0;
  private maxRank = 12;

  private hands = new Map<string, UpstageCard[]>();
  private order: string[] = []; // current ranking order, top first
  private cumulative = new Map<string, number>();

  private drawnCards: Map<string, UpstageCard> | null = null;

  // play state
  private currentTurnId: string | null = null;
  private leadId: string | null = null;
  private currentPlay: UpstagePlay | null = null;
  private passed = new Set<string>();
  private finished: string[] = []; // finishing order this hand
  private lastHandRanking: string[] | null = null;

  // dealing window (phase "declare"). The holder is a SECRET: it never reaches
  // getPublicState(), and the window runs its full length whatever they answer,
  // so nobody can tell from timing whether anyone holds both stars.
  private declareHolderId: string | null = null;
  private declareAnswer: boolean | null = null;
  private declareDeadline: number | null = null;
  private lastDeclare: { handNumber: number; playerId: string; kind: UpstageDeclareKind } | null = null;

  // timers (server-authoritative; driven by tick())
  private turnSeconds: TurnSecondsOption = DEFAULT_TURN_SECONDS;
  private turnDeadline: number | null = null; // play: current turn · tax: all receivers
  private autoPassAt: number | null = null; // current player cannot beat the pile
  private lastAuto: UpstageLastAuto | null = null;
  private autoSeq = 0;
  private tickNow: number | null = null;

  private taxReturnCount = new Map<string, number>(); // receiver -> cards still to return
  // Snapshot of the giver↔receiver pairs taken at beginTax. We must NOT recompute
  // these from `this.order` later: a mid-tax removal mutates `order` and would
  // corrupt the mapping (orphaning a receiver's debt and hanging the hand).
  private taxPairsSnapshot: Array<{ giver: string; receiver: string; count: number }> = [];

  // Temporarily disconnected (reconnectable) players. They stay seated but cannot
  // vote, so the early-end vote is resolved against the CONNECTED base only.
  private disconnected = new Set<string>();

  // early end
  private endVote: { proposedBy: string; votes: Map<string, boolean> } | null = null;
  private voteCooldownUntil = 0;

  private result: GameResult | null = null;

  start(input: { players: PublicPlayerState[]; randomSeed: string }): void {
    if (input.players.length < this.minPlayers) {
      throw new Error(`Upstage requires at least ${this.minPlayers} players`);
    }
    this.players = [...input.players].sort((l, r) => l.seatIndex - r.seatIndex);
    this.randomizer = new Randomizer(input.randomSeed);
    this.maxRank = upstageMaxRank(this.players.length);
    this.phase = "setup";
    this.penalty = false;
    this.totalHands = 5;
    this.handNumber = 0;
    this.hands.clear();
    this.order = this.players.map((p) => p.id);
    this.cumulative = new Map(this.players.map((p) => [p.id, 0]));
    this.drawnCards = null;
    this.resetPlayState();
    this.declareHolderId = null;
    this.declareAnswer = null;
    this.declareDeadline = null;
    this.lastDeclare = null;
    this.turnSeconds = DEFAULT_TURN_SECONDS;
    this.turnDeadline = null;
    this.autoPassAt = null;
    this.lastAuto = null;
    this.autoSeq = 0;
    this.taxReturnCount.clear();
    this.taxPairsSnapshot = [];
    this.disconnected.clear();
    this.endVote = null;
    this.lastHandRanking = null;
    this.result = null;
  }

  // ---- host: configure (setup -> draw) ----
  configure(isHost: boolean, payload: unknown): ActionResult {
    // A second tap on [시작] crossing the first on the wire: the game did start, so
    // this is a late duplicate, not an error (the client swallows STALE_ACTION).
    if (this.phase !== "setup") return fail("STALE_ACTION", "이미 시작된 게임");
    if (!isHost) return fail("HOST_ONLY", "방장만 설정 가능");
    if (typeof payload !== "object" || payload === null) return fail("INVALID_ACTION", "설정 오류");
    const record = payload as { penalty?: unknown; totalHands?: unknown; turnSeconds?: unknown };
    if (typeof record.penalty !== "boolean") return fail("INVALID_ACTION", "페널티 설정 오류");
    if (typeof record.totalHands !== "number" || !Number.isInteger(record.totalHands)) {
      return fail("INVALID_ACTION", "판 수 오류");
    }
    // turnSeconds is optional (older clients): omitted = the 60s default.
    if (record.turnSeconds !== undefined) {
      if (
        typeof record.turnSeconds !== "number" ||
        !TURN_SECONDS_OPTIONS.includes(record.turnSeconds as TurnSecondsOption)
      ) {
        return fail("INVALID_ACTION", "제한 시간 오류");
      }
      this.turnSeconds = record.turnSeconds as TurnSecondsOption;
    }
    this.penalty = record.penalty;
    this.totalHands = Math.min(UPSTAGE_HANDS_MAX, Math.max(UPSTAGE_HANDS_MIN, record.totalHands));
    this.runDraw();
    return ok();
  }

  // ---- anyone: leave the draw reveal and begin hand 1 ----
  startHand(playerId: string): ActionResult {
    // Anyone may press it, so two people often do at once — the loser is late, not wrong.
    if (this.phase !== "draw") return fail("STALE_ACTION", "이미 시작된 판");
    if (!this.players.some((p) => p.id === playerId)) return fail("INVALID_ACTION", "참가자 아님");
    this.beginHand();
    return ok();
  }

  // ---- anyone: handEnd -> next hand ----
  nextHand(playerId: string): ActionResult {
    if (this.phase !== "handEnd") return fail("INVALID_ACTION", "지금은 다음 판 불가");
    if (!this.players.some((p) => p.id === playerId)) return fail("INVALID_ACTION", "참가자 아님");
    if (this.handNumber >= this.totalHands) {
      this.finish("모든 판이 끝났어요.");
      return ok();
    }
    this.beginHand();
    return ok();
  }

  // ---- star-pair holder: answer inside the dealing window ----
  // The answer is only RECORDED here. The window always runs to its deadline
  // (tick → resolveDeclare), so an early answer changes nothing anyone can see.
  declare(playerId: string, payload: unknown): ActionResult {
    if (this.phase !== "declare") return fail("INVALID_ACTION", "지금은 선언 불가");
    if (playerId !== this.declareHolderId) return fail("INVALID_ACTION", "선언 권한 없음");
    if (typeof payload !== "object" || payload === null) return fail("INVALID_ACTION", "선언 오류");
    const revolt = (payload as { revolt?: unknown }).revolt;
    if (typeof revolt !== "boolean") return fail("INVALID_ACTION", "선언 오류");
    if (this.declareAnswer !== null) return fail("INVALID_ACTION", "이미 선택함");
    this.declareAnswer = revolt;
    return okPrivate();
  }

  // ---- tax receiver: choose cards to return ----
  taxReturn(playerId: string, payload: unknown): ActionResult {
    if (this.phase !== "tax") return fail("INVALID_ACTION", "지금은 돌려주기 불가");
    const owed = this.taxReturnCount.get(playerId);
    if (owed == null) return fail("INVALID_ACTION", "돌려줄 카드 없음");
    if (typeof payload !== "object" || payload === null) return fail("INVALID_ACTION", "선택 오류");
    const ids = (payload as { cards?: unknown }).cards;
    if (!Array.isArray(ids) || ids.length !== owed || !ids.every((id) => typeof id === "string")) {
      return fail("INVALID_ACTION", `${owed}장 선택 필요`, { key: "upstage.taxCount", params: { count: owed } });
    }
    const hand = this.hands.get(playerId) ?? [];
    const chosen: UpstageCard[] = [];
    for (const id of ids) {
      const card = hand.find((c) => c.id === id && !chosen.includes(c));
      if (!card) return fail("INVALID_ACTION", "없는 카드");
      chosen.push(card);
    }
    // Move chosen cards back to the matched giver.
    if (!this.taxGiverFor(playerId)) return fail("INVALID_ACTION", "상대 없음");
    this.moveTaxCards(playerId, chosen);
    this.settleTaxIfReady();
    return ok();
  }

  // ---- play a set ----
  play(playerId: string, payload: unknown): ActionResult {
    if (this.phase !== "play") return fail("INVALID_ACTION", "지금은 내기 불가");
    if (playerId !== this.currentTurnId) return fail("NOT_YOUR_TURN", "내 차례 아님");
    if (typeof payload !== "object" || payload === null) return fail("INVALID_ACTION", "카드 선택 오류");
    const ids = (payload as { cards?: unknown }).cards;
    if (!Array.isArray(ids) || ids.length === 0 || !ids.every((id) => typeof id === "string")) {
      return fail("INVALID_ACTION", "낼 카드 선택 필요", { key: "cards.pick" });
    }
    const hand = this.hands.get(playerId) ?? [];
    const chosen: UpstageCard[] = [];
    for (const id of ids) {
      const card = hand.find((c) => c.id === id && !chosen.includes(c));
      if (!card) return fail("INVALID_ACTION", "없는 카드");
      chosen.push(card);
    }
    const parsed = this.parseSet(chosen);
    if (!parsed.ok) return fail("INVALID_ACTION", parsed.message, { key: parsed.key });

    if (this.currentPlay) {
      if (parsed.count !== this.currentPlay.count) {
        return fail("INVALID_ACTION", `${this.currentPlay.count}장 필수`, {
          key: "upstage.needCount",
          params: { count: this.currentPlay.count },
        });
      }
      if (parsed.value >= this.currentPlay.value) {
        return fail("INVALID_ACTION", "더 낮은 숫자만 가능", { key: "upstage.needLower" });
      }
    }

    this.commitPlay(playerId, chosen, parsed.value);
    return ok();
  }

  private commitPlay(playerId: string, chosen: UpstageCard[], value: number): void {
    const hand = this.hands.get(playerId) ?? [];
    this.hands.set(
      playerId,
      hand.filter((c) => !chosen.includes(c)),
    );
    this.currentPlay = { playerId, cards: chosen, value, count: chosen.length };
    this.leadId = playerId;
    this.passed.clear();

    const empty = (this.hands.get(playerId) ?? []).length === 0;
    if (empty) {
      this.finished.push(playerId);
    }
    this.advanceAfterPlay(playerId);
    this.armTurn();
  }

  // ---- pass ----
  pass(playerId: string): ActionResult {
    if (this.phase !== "play") return fail("INVALID_ACTION", "지금은 패스 불가");
    if (playerId !== this.currentTurnId) return fail("NOT_YOUR_TURN", "내 차례 아님");
    if (!this.currentPlay) return fail("INVALID_ACTION", "리드는 패스 불가", { key: "upstage.leadNoPass" });
    this.passed.add(playerId);
    this.advanceTurn(playerId);
    this.armTurn();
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
    if (this.result) return false;
    this.tickNow = now;
    try {
      if (this.phase === "declare") {
        if (this.declareDeadline === null || now < this.declareDeadline) return false;
        this.resolveDeclare();
        return true;
      }
      if (this.phase === "tax") {
        if (this.turnDeadline === null || now < this.turnDeadline) return false;
        for (const receiver of [...this.taxReturnCount.keys()]) this.autoTaxReturn(receiver, "timeout");
        this.settleTaxIfReady();
        return true;
      }
      if (this.phase === "play" && this.currentTurnId) {
        if (this.autoPassAt !== null && now >= this.autoPassAt) {
          this.autoMove("noMove");
          return true;
        }
        if (this.turnDeadline !== null && now >= this.turnDeadline) {
          this.autoMove("timeout");
          return true;
        }
      }
      return false;
    } finally {
      this.tickNow = null;
    }
  }

  /** The one player the hand is waiting on (play turn, or a tax receiver). */
  getCurrentActorId(): string | null {
    if (this.phase === "play") return this.currentTurnId;
    if (this.phase === "tax") {
      const pending = [...this.taxReturnCount.keys()];
      return pending.find((id) => this.disconnected.has(id)) ?? pending[0] ?? null;
    }
    return null;
  }

  isTurnTimed(): boolean {
    if (this.phase === "declare") return true; // the dealing window always runs out
    return this.turnSeconds !== 0;
  }

  // Host skip (untimed games only — the room checks the grace). The hand is
  // kept: a follower passes, a leader hands the lead on without playing. Only
  // a tax debt has to be paid (weakest cards), or the hand could never start.
  skipActor(): ActionResult {
    const actor = this.getCurrentActorId();
    if (!actor) return fail("INVALID_ACTION", "건너뛸 차례 없음");
    if (this.phase === "tax") {
      this.autoTaxReturn(actor, "skip");
      this.settleTaxIfReady();
      return ok();
    }
    if (this.currentPlay) {
      this.passed.add(actor);
      this.advanceTurn(actor);
    } else {
      const next = this.nextActiveAfter(actor);
      if (!next || next === actor) return fail("INVALID_ACTION", "넘겨받을 사람 없음");
      this.leadId = next;
      this.currentTurnId = next;
      this.passed.clear();
    }
    this.markAuto(actor, "skip", "skip");
    this.armTurn();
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
  // Temporary disconnect (reconnectable). Hands persist; only the early-end vote
  // base changes, so re-resolve any open vote against the now-smaller connected set.
  onPlayerLeave(playerId: string): void {
    this.disconnected.add(playerId);
    if (this.endVote) this.resolveEndVote();
  }

  onPlayerReturn(playerId: string): void {
    this.disconnected.delete(playerId);
  }

  onPlayerRemoved(playerId: string): void {
    // Who plays after the removed seat MUST be read while that seat is still
    // in `order` — once it is filtered out, its index is -1 and "the next
    // seat" silently becomes order[0] (the turn jumped to the top player).
    const successor = this.nextActiveAfter(playerId);

    this.players = this.players.filter((p) => p.id !== playerId);
    this.hands.delete(playerId);
    this.cumulative.delete(playerId);
    this.taxReturnCount.delete(playerId);
    this.order = this.order.filter((id) => id !== playerId);
    this.finished = this.finished.filter((id) => id !== playerId);
    this.passed.delete(playerId);
    this.disconnected.delete(playerId);
    if (this.drawnCards) this.drawnCards.delete(playerId);

    // tax: a removed giver OR receiver dissolves their pending exchange so the
    // remaining receivers can still settle (otherwise the hand hangs in `tax`).
    if (this.phase === "tax") {
      for (const pair of this.taxPairsSnapshot) {
        if (pair.giver === playerId || pair.receiver === playerId) {
          this.taxReturnCount.delete(pair.receiver);
        }
      }
      this.taxPairsSnapshot = this.taxPairsSnapshot.filter(
        (p) => p.giver !== playerId && p.receiver !== playerId,
      );
    }

    // The dealing window keeps running to its deadline either way — closing
    // it early here would reveal that the removed player held both stars.
    if (this.declareHolderId === playerId) {
      this.declareHolderId = null;
      this.declareAnswer = null;
    }
    const turnBefore = this.currentTurnId;
    const playBefore = this.currentPlay;
    if (this.endVote) {
      this.endVote.votes.delete(playerId);
      this.resolveEndVote();
    }

    if (this.phase === "play") {
      if (this.leadId === playerId) {
        // The standing lead/pile belonged to the removed player — dissolve the
        // trick (no ghost currentPlay/leadId) and let the next active seat lead.
        this.currentPlay = null;
        this.passed.clear();
        this.leadId = successor;
        this.currentTurnId = successor;
      } else if (this.currentTurnId === playerId) {
        this.advanceTurn(playerId, successor);
      }
      this.checkHandOver();
      if (this.currentTurnId !== turnBefore || this.currentPlay !== playBefore) this.armTurn();
    }

    this.settleTaxIfReady();
  }

  isOver(): GameResult | null {
    return this.result;
  }

  getPublicState(): UpstagePublicState {
    const players: UpstagePlayerPublic[] = this.players.map((p) => ({
      playerId: p.id,
      handCount: (this.hands.get(p.id) ?? []).length,
      rank: this.rankOf(p.id),
      cumulativeScore: this.cumulative.get(p.id) ?? 0,
      passed: this.passed.has(p.id),
    }));
    return {
      phase: this.phase,
      handNumber: this.handNumber,
      totalHands: this.totalHands,
      penalty: this.penalty,
      maxRank: this.maxRank,
      starSoloValue: this.maxRank + 1,
      order: [...this.order],
      players,
      currentTurnPlayerId: this.currentTurnId,
      leadPlayerId: this.leadId,
      currentPlay: this.currentPlay,
      drawnCards: this.drawnCards ? Object.fromEntries(this.drawnCards) : null,
      // Deprecated and always null: who holds both stars is private.
      declarePlayerId: null,
      pendingTaxReceivers: [...this.taxReturnCount.keys()],
      lastHandRanking: this.lastHandRanking,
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
      turnSeconds: this.turnSeconds,
      turnDeadline: this.phase === "declare" ? this.declareDeadline : this.turnDeadline,
      declareDeadline: this.phase === "declare" ? this.declareDeadline : null,
      autoPassAt: this.phase === "play" ? this.autoPassAt : null,
      lastDeclare: this.lastDeclare,
      lastAuto: this.lastAuto,
    };
  }

  getStateFor(playerId: string): UpstagePrivateState {
    const hand = sortHand(this.hands.get(playerId) ?? [], this.maxRank);
    const isHolder = this.phase === "declare" && this.declareHolderId === playerId;
    return {
      hand,
      holdsBothStars: hand.filter((c) => c.value === "star").length === 2,
      canDeclare: isHolder && this.declareAnswer === null,
      declareKind: isHolder
        ? playerId === this.order[this.order.length - 1]
          ? "grandRevolt"
          : "revolt"
        : null,
      declared: isHolder ? this.declareAnswer : null,
    };
  }

  // ============================ internals ============================

  private now(): number {
    return this.tickNow ?? Date.now();
  }

  private markAuto(playerId: string, kind: UpstageLastAuto["kind"], reason: UpstageLastAuto["reason"]): void {
    this.autoSeq += 1;
    this.lastAuto = { playerId, kind, reason, seq: this.autoSeq };
  }

  // (Re)start the clocks for whoever holds the turn now.
  private armTurn(): void {
    const turn = this.phase === "play" ? this.currentTurnId : null;
    this.turnDeadline = turn && this.turnSeconds !== 0 ? this.now() + this.turnSeconds * 1000 : null;
    this.autoPassAt =
      turn && this.currentPlay && !this.canBeat(turn) ? this.now() + UPSTAGE_AUTO_PASS_MS : null;
  }

  // Can this hand beat the standing play at all? (same count, strictly lower
  // number; stars fill in. A stars-only set is the weakest and beats nothing.)
  private canBeat(playerId: string): boolean {
    const play = this.currentPlay;
    if (!play) return true;
    const hand = this.hands.get(playerId) ?? [];
    const stars = hand.filter((c) => c.value === "star").length;
    const counts = new Map<number, number>();
    for (const c of hand) {
      if (c.value !== "star") counts.set(c.value, (counts.get(c.value) ?? 0) + 1);
    }
    for (const [value, count] of counts) {
      if (value < play.value && count + stars >= play.count) return true;
    }
    return false;
  }

  // D-upstage-timeout: follow = pass, lead = every copy of the weakest number.
  private autoMove(reason: "timeout" | "noMove"): void {
    const id = this.currentTurnId;
    if (!id) return;
    if (this.currentPlay) {
      this.passed.add(id);
      this.advanceTurn(id);
      this.markAuto(id, "pass", reason);
      this.armTurn();
      return;
    }
    const hand = this.hands.get(id) ?? [];
    const numbers = hand.filter((c) => c.value !== "star");
    if (numbers.length === 0) {
      this.markAuto(id, "lead", reason);
      this.commitPlay(id, [...hand], this.maxRank + 1);
      return;
    }
    const weakest = Math.max(...numbers.map((c) => c.value as number));
    this.markAuto(id, "lead", reason);
    this.commitPlay(
      id,
      numbers.filter((c) => c.value === weakest),
      weakest,
    );
  }

  // D-upstage-timeout: give back the N weakest cards. Number cards go first;
  // the wild stars are only given up when there is nothing else to return.
  private autoTaxReturn(receiver: string, reason: "timeout" | "skip"): void {
    const owed = this.taxReturnCount.get(receiver);
    if (owed == null) return;
    const hand = sortHand(this.hands.get(receiver) ?? [], this.maxRank);
    const numbers = hand.filter((c) => c.value !== "star");
    const stars = hand.filter((c) => c.value === "star");
    const chosen = [...numbers].reverse().slice(0, owed);
    for (const star of stars) {
      if (chosen.length >= owed) break;
      chosen.push(star);
    }
    this.moveTaxCards(receiver, chosen);
    this.markAuto(receiver, "taxReturn", reason);
  }

  private moveTaxCards(receiver: string, chosen: UpstageCard[]): void {
    const giverId = this.taxGiverFor(receiver);
    const hand = this.hands.get(receiver) ?? [];
    if (giverId) {
      this.hands.set(
        receiver,
        hand.filter((c) => !chosen.includes(c)),
      );
      this.hands.set(giverId, sortHand([...(this.hands.get(giverId) ?? []), ...chosen], this.maxRank));
    }
    this.taxReturnCount.delete(receiver);
  }

  // The dealing window closed: apply the holder's answer (none = just go on).
  private resolveDeclare(): void {
    const holder = this.declareHolderId;
    const revolt = this.declareAnswer === true;
    this.declareHolderId = null;
    this.declareAnswer = null;
    this.declareDeadline = null;
    if (holder && revolt && this.order.includes(holder)) {
      // Grand revolt: the biggest penalty-payer (last place) flips the order.
      const grand = holder === this.order[this.order.length - 1];
      if (grand) this.order = [...this.order].reverse();
      this.lastDeclare = { handNumber: this.handNumber, playerId: holder, kind: grand ? "grandRevolt" : "revolt" };
      this.beginPlay(); // a revolt skips the tax exchange entirely
      return;
    }
    this.beginTax();
  }

  private resetPlayState(): void {
    this.currentTurnId = null;
    this.leadId = null;
    this.currentPlay = null;
    this.passed.clear();
    this.finished = [];
  }

  private buildDeck(): UpstageCard[] {
    const deck: UpstageCard[] = [];
    for (let value = 1; value <= this.maxRank; value += 1) {
      for (let i = 0; i < value; i += 1) deck.push({ id: `n${value}-${i}`, value });
    }
    deck.push({ id: "star-0", value: "star" });
    deck.push({ id: "star-1", value: "star" });
    return deck;
  }

  // Hand 1: each player flips one card; lower value (star worst) ranks higher.
  private runDraw(): void {
    const shuffled = this.randomizer.shuffle(this.buildDeck());
    const drawn = new Map<string, UpstageCard>();
    const rankKey = new Map<string, number>();
    this.players.forEach((p, index) => {
      const card = shuffled[index]!;
      drawn.set(p.id, card);
      // tie-break by shuffle position (already random) so equal values vary.
      rankKey.set(p.id, upstageCardStrength(card, this.maxRank) * 1000 + index);
    });
    this.drawnCards = drawn;
    this.order = [...this.players]
      .map((p) => p.id)
      .sort((a, b) => (rankKey.get(a) ?? 0) - (rankKey.get(b) ?? 0));
    this.phase = "draw";
  }

  // Deal a fresh hand to everyone (entire deck, top-of-order gets extras).
  private dealHand(): void {
    const deck = this.randomizer.shuffle(this.buildDeck());
    const fresh = new Map<string, UpstageCard[]>(this.order.map((id) => [id, []]));
    deck.forEach((card, index) => {
      const id = this.order[index % this.order.length]!;
      fresh.get(id)!.push(card);
    });
    this.hands = new Map([...fresh].map(([id, cards]) => [id, sortHand(cards, this.maxRank)]));
  }

  private beginHand(): void {
    this.handNumber += 1;
    this.resetPlayState();
    this.drawnCards = null;
    this.dealHand();
    this.lastDeclare = null;
    this.turnDeadline = null;
    this.autoPassAt = null;
    // Penalty on: EVERY hand opens with the same fixed dealing window, holder
    // or not (D-upstage-declare-window). Opening it only when someone holds
    // both stars would announce that fact to the whole table.
    if (this.penalty) {
      this.declareHolderId = this.starPairHolder();
      this.declareAnswer = null;
      this.declareDeadline = this.now() + UPSTAGE_DEAL_WINDOW_MS;
      this.phase = "declare";
      return;
    }
    this.beginPlay();
  }

  private starPairHolder(): string | null {
    for (const [id, cards] of this.hands) {
      if (cards.filter((c) => c.value === "star").length === 2) return id;
    }
    return null;
  }

  // Exchange pairs by player count: 3-5 = 1 pair, 6+ = 2 pairs.
  private taxPairs(): Array<{ giver: string; receiver: string; count: number }> {
    const n = this.order.length;
    const pairs: Array<{ giver: string; receiver: string; count: number }> = [];
    pairs.push({ giver: this.order[n - 1]!, receiver: this.order[0]!, count: 2 });
    if (n >= 6) pairs.push({ giver: this.order[n - 2]!, receiver: this.order[1]!, count: 1 });
    return pairs;
  }

  private taxGiverFor(receiver: string): string | null {
    // Read the snapshot taken at beginTax — never recompute from `this.order`.
    return this.taxPairsSnapshot.find((p) => p.receiver === receiver)?.giver ?? null;
  }

  // Tax only leaves via this check, so every path that settles a receiver's debt
  // (a normal return OR a mid-tax removal) must funnel through here.
  private settleTaxIfReady(): void {
    if (this.phase === "tax" && this.taxReturnCount.size === 0) this.beginPlay();
  }

  private beginTax(): void {
    this.taxReturnCount.clear();
    // Fewer than two seats left (removals): nobody to exchange with.
    this.taxPairsSnapshot = this.order.length >= 2 ? this.taxPairs() : [];
    for (const { giver, receiver, count } of this.taxPairsSnapshot) {
      const giverHand = sortHand(this.hands.get(giver) ?? [], this.maxRank);
      const best = giverHand.slice(0, count); // strongest cards
      this.hands.set(
        giver,
        giverHand.filter((c) => !best.includes(c)),
      );
      this.hands.set(receiver, sortHand([...(this.hands.get(receiver) ?? []), ...best], this.maxRank));
      this.taxReturnCount.set(receiver, count);
    }
    this.phase = "tax";
    this.turnDeadline = this.turnSeconds !== 0 ? this.now() + this.turnSeconds * 1000 : null;
    this.autoPassAt = null;
    this.settleTaxIfReady();
  }

  private beginPlay(): void {
    this.phase = "play";
    this.currentPlay = null;
    this.passed.clear();
    this.finished = [];
    this.leadId = this.order[0] ?? null;
    this.currentTurnId = this.order[0] ?? null;
    this.armTurn();
  }

  // Players still holding cards, in seating/turn order (== this.order).
  private activeIds(): string[] {
    return this.order.filter((id) => (this.hands.get(id) ?? []).length > 0);
  }

  // The next seat after `playerId` (never `playerId` itself) that still holds
  // cards. `playerId` must still be in `order` — see onPlayerRemoved.
  private nextActiveAfter(playerId: string): string | null {
    const active = this.activeIds().filter((id) => id !== playerId);
    if (active.length === 0) return null;
    const idx = this.order.indexOf(playerId);
    for (let step = 1; step <= this.order.length; step += 1) {
      const cand = this.order[(idx + step) % this.order.length]!;
      if (active.includes(cand)) return cand;
    }
    return active[0] ?? null;
  }

  // After a play: if it emptied someone or beat everyone, resolve; else next turn.
  private advanceAfterPlay(playerId: string): void {
    if (this.checkHandOver()) return;
    this.advanceTurn(playerId);
  }

  // `successor`: pass it when `fromId` has already left `order` (a removal),
  // where the next seat can no longer be derived from the order.
  private advanceTurn(fromId: string, successor?: string | null): void {
    // Trick ends when every other active player has passed since the last play.
    const active = this.activeIds();
    const leaderStillIn = active.includes(this.leadId ?? "");
    const others = active.filter((id) => id !== this.leadId);
    const allPassed = others.length > 0 && others.every((id) => this.passed.has(id));
    if (this.currentPlay && allPassed) {
      // Trick won by the leader (or, if they went out, the next active player).
      this.currentPlay = null;
      this.passed.clear();
      if (this.checkHandOver()) return;
      this.currentTurnId = leaderStillIn ? this.leadId : this.nextActiveAfter(this.leadId!);
      this.leadId = this.currentTurnId;
      return;
    }
    const next = successor !== undefined ? successor : this.nextActiveAfter(fromId);
    this.currentTurnId = next;
    if (next == null) this.checkHandOver();
  }

  // Returns true if the hand is now over (and transitions to handEnd).
  private checkHandOver(): boolean {
    const active = this.activeIds();
    if (active.length > 1) return false;
    // last remaining player finishes last
    for (const id of this.order) {
      if (!this.finished.includes(id)) this.finished.push(id);
    }
    // award per-hand ranks (1-based) into cumulative
    this.finished.forEach((id, index) => {
      this.cumulative.set(id, (this.cumulative.get(id) ?? 0) + index + 1);
    });
    this.lastHandRanking = [...this.finished];
    this.order = [...this.finished]; // reseat by finishing order for next hand
    this.currentTurnId = null;
    this.currentPlay = null;
    this.turnDeadline = null;
    this.autoPassAt = null;
    this.phase = "handEnd";
    return true;
  }

  private rankOf(playerId: string): number | null {
    const idx = this.finished.indexOf(playerId);
    if (idx < 0) return null;
    // ranks only meaningful once the hand ended; during play show provisional out-order
    return idx + 1;
  }

  private parseSet(cards: UpstageCard[]): { ok: true; value: number; count: number } | { ok: false; message: string; key: string } {
    const numbers = cards.filter((c) => c.value !== "star").map((c) => c.value as number);
    const stars = cards.length - numbers.length;
    if (numbers.length === 0) {
      // all stars: counts as a set of (maxRank + 1)
      return { ok: true, value: this.maxRank + 1, count: cards.length };
    }
    const value = numbers[0]!;
    if (!numbers.every((v) => v === value)) {
      return { ok: false, message: "같은 숫자만 함께 가능", key: "cards.sameNumber" };
    }
    // stars adopt the number; effective value stays `value`, count is total
    void stars;
    return { ok: true, value, count: cards.length };
  }

  private resolveEndVote(): void {
    if (!this.endVote) return;
    // Base = CONNECTED players only (spec §7). Disconnected players can't vote,
    // so counting them would let a single dropout deadlock the vote forever.
    const connected = this.players.filter((p) => !this.disconnected.has(p.id));
    const total = connected.length;
    if (total === 0) {
      this.endVote = null;
      return;
    }
    const cast = [...this.endVote.votes.entries()].filter(([id]) =>
      connected.some((p) => p.id === id),
    );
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
    // Can no longer pass even if all remaining connected players vote yes? -> fail.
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
    this.declareDeadline = null;
    this.autoPassAt = null;
  }

  // ----- test-only helpers (deterministic scenarios) -----
  /** @internal test-only */
  forTest_setHand(id: string, cards: UpstageCard[]): void {
    this.hands.set(id, sortHand(cards, this.maxRank));
  }
  /** @internal test-only: re-run the dealing-window setup after rigging hands. */
  forTest_rescanStarHolder(): void {
    this.declareHolderId = this.starPairHolder();
  }
  /** @internal test-only */
  forTest_rearm(): void {
    this.armTurn();
  }
}
