import type {
  ClientToServerMessage,
  ErrorCode,
  ErrorDetail,
  ForfeitRecord,
  GameCancelReason,
  GameCatalogItem,
  GameId,
  GameResult,
  JoinResult,
  PartyRoomState,
  PublicPlayerState,
  RoomNotice,
  RoomSummary,
  StartBlock,
  TurnWait,
} from "@oneshot/shared";
import {
  AVATAR_IDS,
  clipText,
  gameCatalog,
  NICKNAME_MAX,
  normalizeNickname,
  NUDGE_COOLDOWN_MS,
  SKIP_DISCONNECTED_GRACE_MS,
  SKIP_UNRESPONSIVE_GRACE_MS,
} from "@oneshot/shared";
import { createRandomSeed } from "../core/Randomizer";
import {
  createReconnectSecret,
  decodeReconnectToken,
  encodeReconnectToken,
  hashReconnectSecret,
  verifyReconnectSecret,
} from "../core/ReconnectToken";
import { TableEndVote, type VoteAnswer } from "../games/endVote";
import type { GameModule } from "../games/GameModule";
import { getGameModule, isGameAvailable } from "../games/registry";
import { rematchOptions } from "../games/rematch";

type SessionRecord = {
  playerId: string;
  /** The token that holds the seat now. */
  reconnectTokenHash: string;
  /** Tokens this seat was resumed away from, oldest first. Only the seat's
   * ORIGINAL token (reclaimHashes[0]) may take the seat back (join option
   * reclaim: true) — a resumer that was itself resumed away never can, so a
   * name thief can't re-take the seat from the owner's new device. Once the
   * original reclaims, every later token is dead (SEAT_TAKEN_OVER). */
  reclaimHashes: string[];
  createdAt: number;
  lastSeenAt: number;
};

export type PartyRoomCoreCallbacks = {
  broadcastRoomState(state: PartyRoomState): void;
  sendPrivateState(playerId: string, state: unknown): void;
  /** clientActionId is set when the error answers a specific game:action. */
  sendError(
    playerId: string,
    code: ErrorCode,
    devMessage: string,
    clientActionId?: string,
    detail?: ErrorDetail,
  ): void;
  kickPlayer(playerId: string): void;
  closeRoom(): void;
  /** One-shot toast for the whole room. */
  broadcastNotice(notice: RoomNotice): void;
  /** Buzz one player (host nudge). */
  sendNudge(playerId: string, fromPlayerId: string): void;
  /** Close this member's current socket for good: they left, or the seat was
   * resumed on another device. Called BEFORE any new socket is bound. */
  dropConnection(playerId: string, reason: "left" | "taken_over"): void;
  /** An accepted game action (or forfeit): tell only the sender, after the
   * state it caused went out. */
  sendAck(playerId: string, clientActionId: string, actionSeq: number): void;
};

export type JoinFailure = {
  ok: false;
  code: ErrorCode;
  message: string;
};

export type JoinOutcome = {
  ok: true;
  result: JoinResult;
};

type PartyRoomCoreOptions = {
  roomId: string;
  roomCode: string;
  sessionSecret: string;
  now?: () => number;
};

const noopCallbacks: PartyRoomCoreCallbacks = {
  broadcastRoomState: () => {},
  sendPrivateState: () => {},
  sendError: () => {},
  kickPlayer: () => {},
  closeRoom: () => {},
  broadcastNotice: () => {},
  sendNudge: () => {},
  dropConnection: () => {},
  sendAck: () => {},
};

// How long after the server acted for a player (timeout / skip) their own late
// action is answered STALE_ACTION instead of a scary error.
const STALE_AFTER_AUTO_MS = 3000;
/** A host whose socket drops is replaced at once (the room is never without
 * someone to run it), but the room is only TOLD after this long: a page
 * refresh reconnects in a blink and must not fire two toasts at everyone. */
export const HOST_NOTICE_GRACE_MS = 3000;
const RECENT_ACTION_IDS = 64;
/** New members a room takes (a resume / reconnect / reclaim always gets in).
 * Every state change is broadcast to every member, so the cost grows with
 * the square of the room — far above any real party. */
export const MAX_ROOM_MEMBERS = 40;
/** A member whose socket has been gone this long when a game starts sits it
 * out (they keep their seat in the room and can resume; the sit-out ends with
 * the game like any other). A table must not wait on a phone left in a bag. */
export const LONG_DISCONNECTED_MS = 60_000;

// Member maps are plain objects keyed by player id, and ids arrive from
// clients (kick / sitOut / transferHost targets). Only OWN keys count —
// "__proto__" / "constructor" must never resolve to Object.prototype.
const ownEntry = <T>(record: Record<string, T>, key: string): T | undefined =>
  typeof key === "string" && Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;

type HostChangeReason = Extract<RoomNotice, { kind: "host_changed" }>["reason"];

export class PartyRoomCore {
  private readonly sessionSecret: string;
  private readonly now: () => number;
  private readonly roomState: PartyRoomState;
  private selectedGameOptions: Record<string, unknown> = {};
  private activeGame: GameModule<unknown, unknown, unknown> | null = null;
  private readonly sessionsByPlayerId = new Map<string, SessionRecord>();
  private callbacks = noopCallbacks;

  // Members watching the running game (late joiners + sat-out). They are moved
  // back into roomState.players the moment the game is over.
  private spectators: Record<string, PublicPlayerState> = {};
  // Token hashes voided by a seat takeover → their device gets SEAT_TAKEN_OVER.
  private readonly supersededTokenHashes = new Set<string>();
  private readonly recentActionIds = new Map<string, string[]>();
  private actionSeq = 0;
  // Who the game waits on, and since when (drives the host skip / nudge).
  private waitActorId: string | null = null;
  private waitTurnKey: string | number | null = null;
  private waitSince = 0;
  private lastAutoActed: { playerId: string; at: number } | null = null;
  private lastNudgeAt = 0;
  private lastEffectiveHostId = "";
  private hostChangeReason: HostChangeReason | null = null;
  private pendingNotices: RoomNotice[] = [];
  /** "the host dropped, X stands in" — held back for HOST_NOTICE_GRACE_MS */
  private heldHostNotice: { notice: Extract<RoomNotice, { kind: "host_changed" }>; dueAt: number } | null = null;
  /** Members who forfeited the running game ("remove" policy), oldest first. */
  private forfeits: ForfeitRecord[] = [];
  /** Why the game about to settle as canceled stopped (null = a vote), and
   * who forfeited when their own room:forfeit is what left too few seats. */
  private cancelCause: { reason: GameCancelReason; playerId?: string } | null = null;
  /** A race game's watched boards changed since they were last sent. */
  private watchDirty = false;
  /** Two-seat games: who played the last one (a rematch keeps the table). */
  private lastTableIds: string[] = [];
  /** The running game's early-end vote (games with GameModule.endVote). */
  private readonly endVote = new TableEndVote({
    game: () => (this.roomState.phase === "game" ? this.activeGame : null),
    // the base: seated AND connected (a dropped seat cannot vote, AGENTS §4-B)
    voters: () =>
      this.roomState.phase === "game"
        ? this.getPlayers().filter((player) => player.connectionStatus === "online").map((player) => player.id)
        : [],
    seated: (playerId) => this.isParticipant(playerId),
    now: () => this.now(),
  });

  constructor(options: PartyRoomCoreOptions) {
    const now = options.now?.() ?? Date.now();
    this.sessionSecret = options.sessionSecret;
    this.now = options.now ?? Date.now;
    this.roomState = {
      roomId: options.roomId,
      roomCode: options.roomCode,
      phase: "lobby",
      hostPlayerId: "",
      temporaryHostPlayerId: null,
      // nothing until the host picks (a default could be a game the room
      // cannot play — the lobby leads with the picker instead)
      selectedGameId: null,
      players: {},
      activeGame: null,
      createdAt: now,
      updatedAt: now,
    };
  }

  setCallbacks(callbacks: Partial<PartyRoomCoreCallbacks>): void {
    this.callbacks = { ...noopCallbacks, ...callbacks };
  }

  /** New member. During a running game they come in as a SPECTATOR (public
   * state only) and are seated when the game is over — i.e. before the next
   * game's first random decision (D-watch-seat). `resume: true` instead takes
   * over the disconnected seat that has this nickname. */
  join(input: {
    nickname?: string;
    avatarKey?: string;
    themeId?: string;
    resume?: boolean;
  }): JoinOutcome | JoinFailure {
    if (input.resume) {
      return this.resume({ nickname: input.nickname });
    }
    // A game still in its setup step seats a newcomer (nothing is dealt yet);
    // past it, a join watches until the game is over.
    const intoSetup = this.setupTakesNewcomer();
    const asSpectator = this.roomState.phase === "game" && !intoSetup;

    const requested = this.parseNickname(input.nickname);
    if (!requested) {
      return { ok: false, code: "INVALID_NICKNAME", message: "닉네임을 입력해주세요." };
    }
    if (this.allMembers().length >= MAX_ROOM_MEMBERS && !this.pruneOneDisconnected()) {
      return { ok: false, code: "ROOM_FULL", message: "방이 가득 찼습니다." };
    }
    // Nicknames are unique in a room ("민수" → "민수2"): the resume offer and
    // every "누구 차례" line rely on a name pointing at exactly one seat.
    const nickname = this.uniqueNickname(requested);

    const playerId = crypto.randomUUID();
    const secret = createReconnectSecret();
    const reconnectToken = encodeReconnectToken(this.roomState.roomCode, secret);
    const now = this.now();
    const firstPlayer = this.allMembers().length === 0;

    const target = asSpectator ? this.spectators : this.roomState.players;
    target[playerId] = {
      id: playerId,
      nickname,
      avatarKey: this.assignAvatarKey(this.parseAvatarKey(input.avatarKey), playerId),
      themeId: this.parseThemeId(input.themeId),
      seatIndex: this.nextSeatIndex(),
      isHost: firstPlayer,
      connectionStatus: "online",
      joinedAt: now,
      lastSeenAt: now,
    };

    if (firstPlayer) {
      this.roomState.hostPlayerId = playerId;
    }
    if (intoSetup && !this.restartSetup()) {
      // the game would not take the bigger table: watch it like any late join
      this.spectators[playerId] = this.roomState.players[playerId]!;
      delete this.roomState.players[playerId];
    }

    this.sessionsByPlayerId.set(playerId, {
      playerId,
      reconnectTokenHash: hashReconnectSecret(secret, this.sessionSecret),
      reclaimHashes: [],
      createdAt: now,
      lastSeenAt: now,
    });

    this.reconcileHost();
    this.touch();
    this.broadcastEverything();
    return {
      ok: true,
      result: {
        roomId: this.roomState.roomId,
        roomCode: this.roomState.roomCode,
        playerId,
        reconnectToken,
      },
    };
  }

  /** JOIN.resume: take over a currently DISCONNECTED seat by its nickname from
   * another device. The old device's token stops holding the seat (it gets
   * SEAT_TAKEN_OVER on a plain reconnect, and any socket it still holds is
   * closed) but stays a RECLAIM token: with `reclaim: true` it can take the
   * seat back. A fresh token is issued, and the room is told. One live
   * connection per seat. */
  resume(input: { nickname?: string }): JoinOutcome | JoinFailure {
    const nickname = this.parseNickname(input.nickname);
    const player = nickname ? this.findResumeCandidate(nickname) : null;
    const session = player ? this.sessionsByPlayerId.get(player.id) : undefined;
    if (!player || !session) {
      return { ok: false, code: "RESUME_UNAVAILABLE", message: "이어받을 수 있는 자리가 없습니다." };
    }

    this.callbacks.dropConnection(player.id, "taken_over");
    this.supersededTokenHashes.add(session.reconnectTokenHash);
    session.reclaimHashes.push(session.reconnectTokenHash);
    const secret = createReconnectSecret();
    session.reconnectTokenHash = hashReconnectSecret(secret, this.sessionSecret);
    this.bringOnline(player, session);
    this.pendingNotices.push({ kind: "seat_resumed", playerId: player.id, nickname: player.nickname });

    this.reconcileHost();
    this.touch();
    this.broadcastEverything();
    return {
      ok: true,
      result: {
        roomId: this.roomState.roomId,
        roomCode: this.roomState.roomCode,
        playerId: player.id,
        reconnectToken: encodeReconnectToken(this.roomState.roomCode, secret),
      },
    };
  }

  /** Would joining with this nickname be offered "이어하기"? */
  isResumeCandidate(nickname: string): boolean {
    const parsed = this.parseNickname(nickname);
    return parsed ? this.findResumeCandidate(parsed) !== null : false;
  }

  /** reclaim: the seat's ORIGINAL token, pushed out by a resume, takes the
   * seat back from whoever holds it now. No other pushed-out token reclaims. */
  reconnect(input: { reconnectToken: string; reclaim?: boolean }): JoinOutcome | JoinFailure {
    const envelope = decodeReconnectToken(input.reconnectToken);
    if (!envelope || envelope.roomCode !== this.roomState.roomCode) {
      return {
        ok: false,
        code: "RECONNECT_FAILED",
        message: "재접속 정보를 확인할 수 없습니다.",
      };
    }

    const session = [...this.sessionsByPlayerId.values()].find((candidate) =>
      verifyReconnectSecret(envelope.secret, this.sessionSecret, candidate.reconnectTokenHash),
    );
    if (!session && input.reclaim === true) {
      for (const candidate of this.sessionsByPlayerId.values()) {
        const original = candidate.reclaimHashes[0];
        if (original !== undefined && verifyReconnectSecret(envelope.secret, this.sessionSecret, original)) {
          return this.reclaim(candidate, input.reconnectToken);
        }
      }
    }
    if (!session) {
      const takenOver = [...this.supersededTokenHashes].some((hash) =>
        verifyReconnectSecret(envelope.secret, this.sessionSecret, hash),
      );
      return takenOver
        ? { ok: false, code: "SEAT_TAKEN_OVER", message: "다른 기기에서 이어하고 있습니다." }
        : { ok: false, code: "RECONNECT_FAILED", message: "재접속 세션이 만료됐습니다." };
    }

    const player = this.member(session.playerId);
    if (!player) {
      return { ok: false, code: "RECONNECT_FAILED", message: "플레이어를 복원할 수 없습니다." };
    }

    // One live connection per seat. If this seat still has a socket (the same
    // token opened in a second tab), that socket is told and closed exactly
    // like a seat resumed elsewhere — never left behind as a silent zombie
    // whose every action is ignored. A no-op when the seat is disconnected.
    this.callbacks.dropConnection(player.id, "taken_over");
    this.bringOnline(player, session);

    this.reconcileHost();
    this.touch();
    this.broadcastEverything();
    return {
      ok: true,
      result: {
        roomId: this.roomState.roomId,
        roomCode: this.roomState.roomCode,
        playerId: session.playerId,
        reconnectToken: input.reconnectToken,
      },
    };
  }

  /** JOIN.leave: a [방 나가기] made while this device's link was down. The
   * seat is given up for good WITHOUT coming back online first — the room
   * hears player_left (and a host change if the host left), never a "back
   * again" in between. Whatever socket the seat still has is closed. */
  leaveWithToken(reconnectToken: string): { ok: true } | JoinFailure {
    const envelope = decodeReconnectToken(reconnectToken);
    const session =
      envelope && envelope.roomCode === this.roomState.roomCode
        ? [...this.sessionsByPlayerId.values()].find((candidate) =>
            verifyReconnectSecret(envelope.secret, this.sessionSecret, candidate.reconnectTokenHash),
          )
        : undefined;
    if (!envelope || !session || !this.member(session.playerId)) {
      const takenOver =
        !!envelope &&
        [...this.supersededTokenHashes].some((hash) => verifyReconnectSecret(envelope.secret, this.sessionSecret, hash));
      return takenOver
        ? { ok: false, code: "SEAT_TAKEN_OVER", message: "다른 기기에서 이어하고 있습니다." }
        : { ok: false, code: "RECONNECT_FAILED", message: "재접속 세션이 만료됐습니다." };
    }
    this.leave(session.playerId);
    return { ok: true };
  }

  /** The seat goes back to its original token: the device holding it now is
   * told and closed (room:takenOver), every token issued after the original
   * is dead for good, and the room is told. */
  private reclaim(session: SessionRecord, reconnectToken: string): JoinOutcome | JoinFailure {
    const player = this.member(session.playerId);
    const hash = session.reclaimHashes[0];
    if (!player || hash === undefined) {
      return { ok: false, code: "RECONNECT_FAILED", message: "플레이어를 복원할 수 없습니다." };
    }
    this.callbacks.dropConnection(player.id, "taken_over");
    this.supersededTokenHashes.add(session.reconnectTokenHash);
    session.reconnectTokenHash = hash;
    session.reclaimHashes = [];
    this.bringOnline(player, session);
    this.pendingNotices.push({ kind: "seat_reclaimed", playerId: player.id, nickname: player.nickname });

    this.reconcileHost();
    this.touch();
    this.broadcastEverything();
    return {
      ok: true,
      result: {
        roomId: this.roomState.roomId,
        roomCode: this.roomState.roomCode,
        playerId: player.id,
        reconnectToken,
      },
    };
  }

  private bringOnline(player: PublicPlayerState, session: SessionRecord): void {
    session.lastSeenAt = this.now();
    player.connectionStatus = "online";
    player.lastSeenAt = session.lastSeenAt;
    player.disconnectedAt = null;
    if (this.isParticipant(player.id)) {
      this.activeGame?.onPlayerReturn(player.id);
      // A return re-resolves quorums (rolls, votes) and may end the game.
      this.endVote.recount();
      this.afterGameChange();
    }
  }

  markReconnecting(playerId: string): void {
    const player = this.member(playerId);
    if (!player) {
      return;
    }

    player.connectionStatus = "reconnecting";
    player.lastSeenAt = this.now();
    player.disconnectedAt = player.lastSeenAt;
    const session = this.sessionsByPlayerId.get(playerId);
    if (session) {
      session.lastSeenAt = player.lastSeenAt;
    }
    if (this.isParticipant(playerId)) {
      this.activeGame?.onPlayerLeave(playerId);
      // The shrunken connected base may have just passed an open end vote.
      this.endVote.recount();
      this.afterGameChange();
    }
    this.reconcileHost();
    this.touch();
    this.broadcastEverything();
  }

  /** Room-level timer. PartyRoom calls this a few times a second; the game
   * runs any expired deadline (turn timer, dealing window, forced move). */
  tick(): void {
    this.flushHeldHostNotice();
    this.flushWatchStates();
    const game = this.activeGame;
    if (!game?.tick || this.roomState.phase !== "game") {
      return;
    }
    const now = this.now();
    const actorBefore = game.getCurrentActorId?.() ?? null;
    if (!game.tick(now)) {
      return;
    }
    if (actorBefore) {
      // Their own tap may be crossing this on the wire → answer it STALE_ACTION.
      // (What exactly happened is in the game's public lastAuto / lastEvent.)
      this.lastAutoActed = { playerId: actorBefore, at: now };
    }
    this.afterGameChange();
    this.touch();
    this.broadcastEverything();
  }

  handleMessage(playerId: string, message: ClientToServerMessage): void {
    if (!this.member(playerId)) {
      return;
    }

    switch (message.type) {
      case "room:leave":
        this.leave(playerId);
        return;
      case "room:transferHost":
        this.transferHost(playerId, message.playerId);
        return;
      case "room:sitOut":
        this.setSitOut(playerId, message.playerId ?? playerId, message.sitOut);
        return;
      case "room:skipTurn":
        this.skipTurn(playerId);
        return;
      case "room:nudge":
        this.nudge(playerId);
        return;
      case "room:forfeit":
        this.forfeit(playerId, typeof message.clientActionId === "string" ? message.clientActionId : undefined);
        return;
      case "room:proposeEnd":
        this.voteAction(playerId, message.clientActionId, () => this.endVote.propose(playerId));
        return;
      case "room:voteEnd":
        this.voteAction(playerId, message.clientActionId, () => this.endVote.cast(playerId, message.agree === true));
        return;
      case "room:updateProfile":
        this.updateProfile(playerId, message);
        return;
      case "room:selectGame":
        this.selectGame(playerId, message.gameId, message.options ?? {});
        return;
      case "room:startGame":
        this.startGame(playerId);
        return;
      case "room:replay":
        this.replay(playerId);
        return;
      case "room:returnToLobby":
        this.returnToLobby(playerId);
        return;
      case "room:close":
        this.closeRoom(playerId);
        return;
      case "room:kickPlayer":
        this.kickPlayer(playerId, message.playerId);
        return;
      case "game:action":
        this.handleGameAction(playerId, message.action);
        return;
    }
  }

  toState(): PartyRoomState {
    return this.publicState();
  }

  /** nickname (optional): the name the visitor typed, to answer whether the
   * join screen should offer "이어하기" for it. */
  toSummary(nickname?: string): RoomSummary {
    return {
      roomCode: this.roomState.roomCode,
      phase: this.roomState.phase,
      playerCount: this.allMembers().length,
      selectedGameId: this.roomState.selectedGameId,
      activeGameId: this.roomState.activeGame?.gameId ?? null,
      hostNickname: this.member(this.effectiveHostPlayerId())?.nickname ?? "",
      spectatorCount: Object.keys(this.spectators).length,
      // A new join right now would watch until the running game is over
      // (a game still in its setup step seats them instead).
      joinsAsSpectator: this.roomState.phase === "game" && !this.setupTakesNewcomer(),
      resumeCandidate: nickname ? this.isResumeCandidate(nickname) : false,
    };
  }

  /** Seated players get their own state (games with secrets only).
   * Spectators get nothing private — except a race game's watch state (every
   * board), which it offers to them. */
  getPrivateStateFor(playerId: string): unknown {
    if (this.isParticipant(playerId)) return this.activeGame?.getStateFor?.(playerId);
    if (this.roomState.phase === "game" && this.spectators[playerId]) return this.activeGame?.getSpectatorState?.();
    return undefined;
  }

  /** Race games: the actor's private change also reaches whoever is watching
   * boards — but coalesced: marked here, sent on the next room tick (≤ 4/s per
   * room, always the latest state). One note toggle used to fan out to every
   * watcher at once (11 messages, 36 KB with 4 done + 6 spectators). */
  private markWatchDirty(): void {
    const game = this.activeGame;
    if (!game || this.roomState.phase !== "game") return;
    if ((game.getWatchers?.().length ?? 0) > 0 || (game.getSpectatorState && Object.keys(this.spectators).length > 0)) {
      this.watchDirty = true;
    }
  }

  private flushWatchStates(): void {
    if (!this.watchDirty) return;
    this.watchDirty = false;
    const game = this.activeGame;
    // the game ended (or a full broadcast went out) since: nothing to send
    if (!game || this.roomState.phase !== "game") return;
    for (const watcherId of game.getWatchers?.() ?? []) {
      if (this.isParticipant(watcherId) && game.getStateFor) {
        this.callbacks.sendPrivateState(watcherId, game.getStateFor(watcherId));
      }
    }
    this.sendSpectatorStates();
  }

  private sendSpectatorStates(): void {
    const state = this.activeGame?.getSpectatorState?.();
    if (state === undefined || this.roomState.phase !== "game") return;
    for (const spectatorId of Object.keys(this.spectators)) this.callbacks.sendPrivateState(spectatorId, state);
  }

  hasOnlinePlayers(): boolean {
    return this.allMembers().some((player) => player.connectionStatus === "online");
  }

  private updateProfile(
    playerId: string,
    input: { nickname?: string; avatarKey?: string; themeId?: string },
  ): void {
    const player = this.member(playerId);
    if (!player) {
      return;
    }
    if (input.nickname !== undefined) {
      const nickname = this.parseNickname(input.nickname);
      if (nickname) {
        player.nickname = this.uniqueNickname(nickname, playerId);
      }
    }
    // Avatar (character icon) is locked once a game is in progress — a player
    // changing their icon mid-game would swap how everyone sees them at the table.
    // Only the known characters: anything else has no art and could not be
    // told apart from "taken" by the picker.
    const requestedAvatar = this.parseAvatarKey(input.avatarKey);
    const avatarKey = requestedAvatar !== null && AVATAR_IDS.includes(requestedAvatar) ? requestedAvatar : null;
    if (avatarKey && this.roomState.phase !== "game" && avatarKey !== player.avatarKey) {
      // One character per member while the room fits the set: a character
      // someone else already has is refused (the picker shows it as taken).
      if (this.avatarTakenByOther(avatarKey, playerId) && this.freeAvatarIds(playerId).length > 0) {
        this.callbacks.sendError(playerId, "INVALID_ACTION", "이미 다른 사람이 쓰는 캐릭터입니다.");
      } else {
        player.avatarKey = avatarKey;
      }
    }
    if (input.themeId !== undefined) {
      player.themeId = this.parseThemeId(input.themeId);
    }
    player.lastSeenAt = this.now();
    this.touch();
    this.broadcastEverything();
  }

  private selectGame(playerId: string, gameId: GameId, options: Record<string, unknown>): void {
    if (!this.requireHost(playerId)) {
      return;
    }
    if (this.roomState.phase !== "lobby") {
      // Only the lobby can send this, so outside it the message crossed the
      // host's own start/replay on the wire: late, not an error worth showing.
      this.callbacks.sendError(playerId, "STALE_ACTION", "게임 중에는 다른 게임을 고를 수 없습니다.");
      return;
    }
    if (!isGameAvailable(gameId)) {
      this.callbacks.sendError(playerId, "GAME_NOT_FOUND", "아직 준비 중인 게임입니다.");
      return;
    }
    const changed = this.roomState.selectedGameId !== gameId;
    this.roomState.selectedGameId = gameId;
    this.selectedGameOptions = options;
    if (changed) {
      // a sit-out left over from a capped game does not follow into the next one
      this.releaseSitOuts();
    }
    this.touch();
    this.broadcastEverything();
  }

  private startGame(playerId: string): void {
    if (!this.requireHost(playerId)) {
      return;
    }
    if (this.roomState.phase === "game") {
      // A second [시작] / [한 판 더] crossing the first on the wire: late, not wrong.
      this.callbacks.sendError(playerId, "STALE_ACTION", "이미 게임이 진행 중입니다.");
      return;
    }

    // Seat everyone who was watching BEFORE anything random happens.
    this.seatSpectators();
    this.launch(playerId);
  }

  /** room:replay — [한 판 더] in one step: the finished game again with the
   * same options (a two-seat game with picked colours swaps them), straight
   * from the results screen. Nobody sees the lobby in between. */
  private replay(playerId: string): void {
    if (!this.requireHost(playerId)) {
      return;
    }
    const finished = this.roomState.activeGame;
    if (this.roomState.phase !== "results" || !finished) {
      // a second [한 판 더] (double tap, or crossing the first on the wire)
      this.callbacks.sendError(playerId, "STALE_ACTION", "결과 화면에서만 한 판 더 할 수 있습니다.");
      return;
    }
    const game = this.findCatalogItem(finished.gameId);
    if (!game || !isGameAvailable(game.id)) {
      this.callbacks.sendError(playerId, "GAME_NOT_FOUND", "선택한 게임을 시작할 수 없습니다.");
      return;
    }
    // Refused here, the room stays on the results screen (its button says why).
    const block = this.computeStartBlock(game);
    if (block) {
      this.refuseStart(playerId, game, block);
      return;
    }
    this.roomState.selectedGameId = game.id;
    this.selectedGameOptions = rematchOptions(game.id, this.selectedGameOptions);
    this.backToLobby();
    if (!this.launch(playerId)) {
      // the module refused to start: everyone is in the lobby now
      this.touch();
      this.broadcastEverything();
    }
  }

  private refuseStart(playerId: string, game: GameCatalogItem, block: StartBlock): void {
    if (block.reason === "NOT_ENOUGH_PLAYERS") {
      this.callbacks.sendError(playerId, "NOT_ENOUGH_PLAYERS", `${game.minPlayers}명 이상 필요합니다.`);
    } else {
      this.callbacks.sendError(
        playerId,
        "TOO_MANY_PLAYERS",
        `${game.maxPlayers}명까지 할 수 있습니다. 쉬는 사람을 정해주세요.`,
      );
    }
  }

  /** Members gone ≥ LONG_DISCONNECTED_MS sit this game out — unless that
   * would leave too few to start it (then they are seated, as before). Returns
   * who was sat out, so a refused start can put them back. */
  private sitOutLongDisconnected(game: GameCatalogItem): PublicPlayerState[] {
    const now = this.now();
    const gone = this.allMembers().filter((player) => !player.sittingOut && this.isLongGone(player, now));
    for (const player of gone) player.sittingOut = true;
    if (gone.length > 0 && this.computeStartBlock(game)?.reason === "NOT_ENOUGH_PLAYERS") {
      for (const player of gone) player.sittingOut = false;
      return [];
    }
    return gone;
  }

  /** Disconnected long enough to sit the next game out on its own. */
  private isLongGone(player: PublicPlayerState, now = this.now()): boolean {
    return player.connectionStatus !== "online" && now - (player.disconnectedAt ?? player.lastSeenAt) >= LONG_DISCONNECTED_MS;
  }

  /** The 40-member cap is hit: the member gone longest (not seated in a
   * running game) gives up their seat so a newcomer gets in. False = nobody to
   * let go. */
  private pruneOneDisconnected(): boolean {
    const since = (player: PublicPlayerState): number => player.disconnectedAt ?? player.lastSeenAt;
    const gone = this.allMembers()
      .filter((player) => player.connectionStatus !== "online" && !this.isParticipant(player.id))
      .sort((left, right) => since(left) - since(right))[0];
    if (!gone) {
      return false;
    }
    this.pendingNotices.push({ kind: "player_left", playerId: gone.id, nickname: gone.nickname });
    this.removeMember(gone.id, "left");
    return true;
  }

  /** Starts the selected game. False = refused (the host was told why). */
  private launch(playerId: string): boolean {
    const selectedGame = this.findCatalogItem(this.roomState.selectedGameId);
    if (!selectedGame || !isGameAvailable(selectedGame.id)) {
      this.callbacks.sendError(playerId, "GAME_NOT_FOUND", "선택한 게임을 시작할 수 없습니다.");
      return false;
    }
    const satOut = this.sitOutLongDisconnected(selectedGame);
    const block = this.computeStartBlock(selectedGame);
    if (block) {
      for (const player of satOut) player.sittingOut = false;
      this.refuseStart(playerId, selectedGame, block);
      return false;
    }

    const module = getGameModule(selectedGame.id);
    if (!module) {
      for (const player of satOut) player.sittingOut = false;
      this.callbacks.sendError(playerId, "GAME_NOT_FOUND", "게임 모듈을 찾지 못했습니다.");
      return false;
    }

    const seated = this.tableFor(selectedGame);
    const options = { ...selectedGame.defaultOptions, ...this.selectedGameOptions };
    try {
      module.start({ players: seated, options, randomSeed: createRandomSeed() });
    } catch {
      for (const player of satOut) player.sittingOut = false;
      this.callbacks.sendError(playerId, "INVALID_ACTION", "게임을 시작할 수 없습니다.");
      return false;
    }

    // Whoever sits this one out watches it: `players` is exactly the table.
    const atTable = new Set(seated.map((player) => player.id));
    for (const player of this.getPlayers()) {
      if (!atTable.has(player.id)) {
        delete this.roomState.players[player.id];
        this.spectators[player.id] = player;
      }
    }
    // A disconnected seat still plays, but the game must know it cannot vote.
    for (const player of seated) {
      if (player.connectionStatus !== "online") {
        module.onPlayerLeave(player.id);
      }
    }

    this.activeGame = module;
    this.actionSeq = 0;
    this.recentActionIds.clear();
    this.lastAutoActed = null;
    this.waitActorId = null;
    this.waitTurnKey = null;
    this.forfeits = [];
    this.cancelCause = null;
    this.watchDirty = false;
    this.endVote.reset();
    if (selectedGame.extraWatch) {
      this.lastTableIds = seated.map((player) => player.id);
    }
    this.roomState.phase = "game";
    this.roomState.activeGame = {
      gameId: module.id,
      startedAt: this.now(),
      publicState: module.getPublicState(),
      result: null,
      playerIds: seated.map((player) => player.id),
      actionSeq: 0,
    };
    this.refreshTurnWait(null);
    this.touch();
    this.broadcastEverything();
    // Whoever watches this game starts with no secret: a seat's private state
    // from the LAST game must not linger on their screen (D1).
    if (!module.getSpectatorState) {
      for (const spectatorId of Object.keys(this.spectators)) {
        this.callbacks.sendPrivateState(spectatorId, null);
      }
    }
    return true;
  }

  private handleGameAction(
    playerId: string,
    action: { type: string; payload?: unknown; clientActionId: string; basedOnSeq?: number },
  ): void {
    const actionId = typeof action?.clientActionId === "string" ? action.clientActionId : undefined;
    if (!this.activeGame || !this.roomState.activeGame) {
      // A late tap after the game already went back to the lobby is not an
      // error worth showing — the client swallows STALE_ACTION.
      this.callbacks.sendError(playerId, "STALE_ACTION", "진행 중인 게임이 없습니다.", actionId);
      return;
    }

    if (this.roomState.phase !== "game") {
      // The game is over (results screen): a move that crossed the ending on
      // the wire is late, not wrong — and must not change the finished state.
      this.callbacks.sendError(playerId, "STALE_ACTION", "이미 끝난 게임입니다.", actionId);
      return;
    }

    const isHost = playerId === this.effectiveHostPlayerId();
    // Spectators only watch. A spectating HOST keeps the host controls
    // (configure, next round…); every module still checks turn/seat itself.
    // A spectator's game action is a tap from a seat they no longer hold
    // (forfeited, sat out) or a clock-driven send (chess flag, roulette
    // reveal): late, not wrong — STALE_ACTION, which clients swallow.
    const watching = this.roomState.phase === "game" && !ownEntry(this.roomState.players, playerId);
    if (watching && !isHost) {
      this.callbacks.sendError(playerId, "STALE_ACTION", "관전 중에는 할 수 없습니다.", actionId);
      return;
    }

    // The same clientActionId twice = a double send. Swallow it.
    if (actionId !== undefined) {
      const recent = this.recentActionIds.get(playerId) ?? [];
      if (recent.includes(actionId)) {
        this.callbacks.sendError(playerId, "STALE_ACTION", "이미 처리된 동작입니다.", actionId);
        return;
      }
      recent.push(actionId);
      if (recent.length > RECENT_ACTION_IDS) recent.shift();
      this.recentActionIds.set(playerId, recent);
    }

    const result = this.activeGame.handleAction({ playerId, action, isHost });
    if (!result.ok) {
      this.callbacks.sendError(
        playerId,
        // a spectating host's seat-only tap is as late as anyone's
        watching || this.isStaleAction(playerId, action.basedOnSeq) ? "STALE_ACTION" : result.code,
        result.message,
        actionId,
        result.detail,
      );
      return;
    }

    if (result.privateOnly) {
      // Nothing public changed: update only the actor, so the table cannot
      // even tell that someone acted (no broadcast, no actionSeq bump).
      const secret = this.activeGame.getStateFor?.(playerId);
      if (secret !== undefined) this.callbacks.sendPrivateState(playerId, secret);
      this.markWatchDirty();
      this.ack(playerId, actionId);
      return;
    }

    this.afterGameChange(playerId);
    this.touch();
    this.broadcastEverything();
    this.ack(playerId, actionId);
  }

  /** game:ack to the sender of an accepted action, after the state it caused. */
  private ack(playerId: string, clientActionId: string | undefined): void {
    if (clientActionId !== undefined) {
      this.callbacks.sendAck(playerId, clientActionId, this.actionSeq);
    }
  }

  // Late action: the client was looking at an older game state than the one
  // the action hit (it says so via basedOnSeq), or the server acted for this
  // player a moment ago (turn timer / skip) and their own tap crossed it.
  private isStaleAction(playerId: string, basedOnSeq: unknown): boolean {
    if (typeof basedOnSeq === "number" && basedOnSeq < this.actionSeq) {
      return true;
    }
    const auto = this.lastAutoActed;
    return auto !== null && auto.playerId === playerId && this.now() - auto.at <= STALE_AFTER_AUTO_MS;
  }

  /** Every path that may have changed the game funnels through here: bump the
   * sequence, re-derive who we wait on, and sweep for a finished game. */
  private afterGameChange(actedPlayerId: string | null = null): void {
    if (!this.activeGame || !this.roomState.activeGame) {
      return;
    }
    this.actionSeq += 1;
    if (!this.settleGameOutcome()) {
      this.roomState.activeGame = {
        ...this.roomState.activeGame,
        publicState: this.activeGame.getPublicState(),
        result: null,
        actionSeq: this.actionSeq,
      };
    }
    this.refreshTurnWait(actedPlayerId);
  }

  private refreshTurnWait(actedPlayerId: string | null): void {
    const actor =
      this.roomState.phase === "game" ? (this.activeGame?.getCurrentActorId?.() ?? null) : null;
    // A new turn restarts the clock even when the same player acts again.
    const turnKey = actor !== null ? (this.activeGame?.getTurnKey?.() ?? null) : null;
    if (
      actor !== this.waitActorId ||
      turnKey !== this.waitTurnKey ||
      (actor !== null && actor === actedPlayerId)
    ) {
      this.waitActorId = actor;
      this.waitTurnKey = turnKey;
      this.waitSince = this.now();
    }
  }

  private computeTurnWait(): TurnWait | null {
    const actorId = this.waitActorId;
    const actor = actorId ? ownEntry(this.roomState.players, actorId) : undefined;
    if (!actorId || !actor || this.roomState.phase !== "game" || !this.activeGame) {
      return null;
    }
    const timed = this.activeGame.isTurnTimed?.() ?? false;
    const offline = actor.connectionStatus !== "online";
    const disconnectedSince = offline ? (actor.disconnectedAt ?? actor.lastSeenAt) : null;
    const canSkip = !timed && typeof this.activeGame.skipActor === "function";
    return {
      actorId,
      since: this.waitSince,
      disconnectedSince,
      timed,
      skipAllowedAt: !canSkip
        ? null
        : disconnectedSince !== null
          ? disconnectedSince + SKIP_DISCONNECTED_GRACE_MS
          : this.waitSince + SKIP_UNRESPONSIVE_GRACE_MS,
      // A dropped device cannot buzz.
      nudgeAllowedAt: offline ? null : this.waitSince + SKIP_UNRESPONSIVE_GRACE_MS,
    };
  }

  /** Host skip: only untimed turns (turnSeconds 0, king game), and only once
   * the actor has been disconnected 10s or unresponsive 60s. */
  private skipTurn(playerId: string): void {
    if (!this.requireHost(playerId)) {
      return;
    }
    const wait = this.computeTurnWait();
    const game = this.activeGame;
    if (!wait || !game?.skipActor || wait.skipAllowedAt === null) {
      this.callbacks.sendError(playerId, "INVALID_ACTION", "지금은 건너뛸 수 없습니다.");
      return;
    }
    if (this.now() < wait.skipAllowedAt) {
      this.callbacks.sendError(playerId, "INVALID_ACTION", "조금 더 기다린 뒤 건너뛸 수 있습니다.");
      return;
    }
    const result = game.skipActor();
    if (!result.ok) {
      this.callbacks.sendError(playerId, result.code, result.message);
      return;
    }
    this.lastAutoActed = { playerId: wait.actorId, at: this.now() };
    this.pendingNotices.push({ kind: "turn_auto", playerId: wait.actorId, reason: "skip" });
    this.afterGameChange();
    this.touch();
    this.broadcastEverything();
  }

  /** Host nudge: buzz a connected actor who has not moved for 60s. */
  private nudge(playerId: string): void {
    if (!this.requireHost(playerId)) {
      return;
    }
    const wait = this.computeTurnWait();
    const now = this.now();
    if (!wait || wait.nudgeAllowedAt === null || now < wait.nudgeAllowedAt || wait.actorId === playerId) {
      this.callbacks.sendError(playerId, "INVALID_ACTION", "지금은 재촉할 수 없습니다.");
      return;
    }
    if (now - this.lastNudgeAt < NUDGE_COOLDOWN_MS) {
      this.callbacks.sendError(playerId, "STALE_ACTION", "방금 재촉했습니다.");
      return;
    }
    this.lastNudgeAt = now;
    this.callbacks.sendNudge(wait.actorId, playerId);
  }

  /** Sweep the active game for a finished result and transition the room.
   * Returns true when the game ended (room moved to lobby or results).
   *
   * Actions reach this via afterGameChange, but lifecycle hooks can ALSO end
   * a game — e.g. an open end vote passes the connected-majority the moment a
   * voter is kicked or drops (the hook shrinks the base). Every hook call site
   * (markReconnecting / reconnect / removal / tick) must sweep afterwards, or
   * the room would sit in phase "game" with an ended module that rejects every
   * action — a permanent stall with no way back to the lobby. */
  private settleGameOutcome(): boolean {
    if (!this.activeGame || !this.roomState.activeGame) {
      return false;
    }
    const gameResult = this.activeGame.isOver();
    if (!gameResult) {
      return false;
    }
    this.endVote.close();
    if (gameResult.canceled) {
      // Stopped early (a vote, or too few seats) before anything was scored —
      // go straight back to the (team-preserving) lobby, no results screen.
      const cause = this.cancelCause ?? { reason: "vote" as const };
      this.backToLobby();
      this.releaseSitOuts();
      // Never silent: everyone is told why they are suddenly in the lobby.
      this.pendingNotices.push({ kind: "game_canceled", ...cause });
      return true;
    }
    this.roomState.activeGame = {
      ...this.roomState.activeGame,
      publicState: this.activeGame.getPublicState(),
      result: this.withForfeits(gameResult),
      actionSeq: this.actionSeq,
      ...(this.forfeits.length > 0 ? { forfeits: [...this.forfeits] } : {}),
    };
    this.roomState.phase = "results";
    this.seatSpectators();
    this.releaseSitOuts();
    return true;
  }

  /** Forfeiters ("remove" policy) rank below everyone who stayed; a later
   * forfeit ranks above an earlier one (they held out longer). */
  private withForfeits(result: GameResult): GameResult {
    if (this.forfeits.length === 0) return result;
    const gone = new Set(this.forfeits.map((record) => record.id));
    const ranking = result.ranking.filter((entry) => !gone.has(entry.playerId));
    const latestFirst = [...this.forfeits].sort((left, right) => right.at - left.at);
    for (const record of latestFirst) {
      ranking.push({ playerId: record.id, rank: ranking.length + 1, forfeited: true });
    }
    return { ...result, ranking, winnerPlayerIds: result.winnerPlayerIds.filter((id) => !gone.has(id)) };
  }

  /** The running game is still in its setup step (the host picking options,
   * nothing dealt) and has a seat for one more. Then a friend who arrives a
   * moment after [게임 시작] plays this game instead of watching all of it.
   * Two-seat games pick their own table; a full capped game keeps them
   * watching. */
  private setupTakesNewcomer(): boolean {
    const active = this.roomState.activeGame;
    if (this.roomState.phase !== "game" || !this.activeGame || !active) {
      return false;
    }
    if (!this.inSetup()) {
      return false;
    }
    const game = this.findCatalogItem(active.gameId);
    if (!game || game.extraWatch) {
      return false;
    }
    return game.maxPlayers === null || this.getPlayers().length < game.maxPlayers;
  }

  /** Start the game in setup again with everyone now seated. Every game keeps
   * its setup choices on the host's device until the one action that leaves
   * setup, so restarting loses nothing anyone chose. False = not restarted. */
  private restartSetup(): boolean {
    const active = this.roomState.activeGame;
    const game = active ? this.findCatalogItem(active.gameId) : null;
    const module = game ? getGameModule(game.id) : null;
    if (!active || !game || !module) {
      return false;
    }
    const seated = this.getPlayers().sort((left, right) => left.seatIndex - right.seatIndex);
    try {
      module.start({
        players: seated,
        options: { ...game.defaultOptions, ...this.selectedGameOptions },
        randomSeed: createRandomSeed(),
      });
    } catch {
      return false;
    }
    for (const player of seated) {
      if (player.connectionStatus !== "online") {
        module.onPlayerLeave(player.id);
      }
    }
    this.activeGame = module;
    this.actionSeq = 0;
    this.recentActionIds.clear();
    this.lastAutoActed = null;
    this.waitActorId = null;
    this.waitTurnKey = null;
    this.forfeits = [];
    this.cancelCause = null;
    this.endVote.reset();
    this.roomState.activeGame = {
      ...active,
      publicState: module.getPublicState(),
      result: null,
      playerIds: seated.map((player) => player.id),
      actionSeq: 0,
    };
    this.refreshTurnWait(null);
    return true;
  }

  /** The running game is in its setup step (GameModule.isInSetup). */
  private inSetup(): boolean {
    return this.activeGame?.isInSetup?.() ?? false;
  }

  private backToLobby(): void {
    this.endVote.close();
    this.activeGame = null;
    this.roomState.phase = "lobby";
    this.roomState.activeGame = null;
    this.waitActorId = null;
    this.forfeits = [];
    this.cancelCause = null;
    this.watchDirty = false;
    this.seatSpectators();
  }

  /** "Sit THIS one out" ends with the game. The choice only survives while
   * the selected game cannot seat everyone and someone HAS to sit out for it
   * to start (a capped game over its cap): there a rematch must stay one tap.
   * Two-seat games pick their own table (`extraWatch`), so nothing is kept. */
  private releaseSitOuts(): void {
    const game = this.findCatalogItem(this.roomState.selectedGameId);
    const members = this.allMembers();
    if (game && !game.extraWatch && game.maxPlayers !== null && members.length > game.maxPlayers) {
      return;
    }
    for (const player of members) {
      player.sittingOut = false;
    }
  }

  /** Watchers become seated members again (keeping their sit-out choice). */
  private seatSpectators(): void {
    for (const player of Object.values(this.spectators)) {
      this.roomState.players[player.id] = player;
    }
    this.spectators = {};
  }

  private returnToLobby(playerId: string): void {
    if (!this.requireHost(playerId)) {
      return;
    }
    // From the results screen, or out of a game that is still in its SETUP
    // step (nothing dealt yet — the host picked the wrong game / options).
    const inSetup = this.roomState.phase === "game" && this.inSetup();
    if (this.roomState.phase !== "results" && !inSetup) {
      this.callbacks.sendError(playerId, "INVALID_ACTION", "결과 화면이나 게임 설정 단계에서만 방으로 돌아갈 수 있습니다.");
      return;
    }
    this.backToLobby();
    this.touch();
    this.broadcastEverything();
  }

  private closeRoom(playerId: string): void {
    if (!this.requireHost(playerId)) {
      return;
    }
    // Standing in for a dropped host is for keeping the game moving, not for
    // ending the room under them.
    if (!this.requireRealHost(playerId)) {
      return;
    }
    this.callbacks.closeRoom();
  }

  private kickPlayer(playerId: string, targetPlayerId: string): void {
    if (!this.requireHost(playerId)) {
      return;
    }
    if (playerId === targetPlayerId) {
      this.callbacks.sendError(playerId, "INVALID_ACTION", "자기 자신은 내보낼 수 없습니다.");
      return;
    }
    if (!this.member(targetPlayerId)) {
      this.callbacks.sendError(playerId, "INVALID_ACTION", "없는 참가자입니다.");
      return;
    }
    // A temporary host may not throw the real (disconnected) host out and
    // keep the room: their token would be void when they come back.
    if (targetPlayerId === this.roomState.hostPlayerId && !this.requireRealHost(playerId)) {
      return;
    }

    this.removeMember(targetPlayerId, "kicked");
    this.callbacks.kickPlayer(targetPlayerId);
    this.reconcileHost();
    this.touch();
    this.broadcastEverything();
  }

  /** room:leave — the member gives the seat up for good (≠ a dropped socket,
   * which keeps it). A leaving host hands the room to the next in join order. */
  private leave(playerId: string): void {
    const player = this.member(playerId);
    if (!player) {
      return;
    }
    this.removeMember(playerId, "left");
    this.callbacks.dropConnection(playerId, "left");
    if (this.allMembers().length === 0) {
      // Nobody left to own the room.
      this.callbacks.closeRoom();
      return;
    }
    this.pendingNotices.push({ kind: "player_left", playerId, nickname: player.nickname });
    this.reconcileHost();
    this.touch();
    this.broadcastEverything();
  }

  // Shared by kick and leave: drop the seat, its session, and its game seat.
  private removeMember(targetPlayerId: string, reason: "kicked" | "left"): void {
    const wasParticipant = this.isParticipant(targetPlayerId);
    const successor = this.nextInJoinOrder(targetPlayerId);
    this.rememberDeparted(targetPlayerId);

    delete this.roomState.players[targetPlayerId];
    delete this.spectators[targetPlayerId];
    this.sessionsByPlayerId.delete(targetPlayerId);
    this.recentActionIds.delete(targetPlayerId);
    if (wasParticipant) {
      // Permanent (vs. a temporary disconnect → onPlayerLeave), so the game
      // must drop the player from its roster, not just pause them. The roster
      // goes first, the end vote after: a vote this removal passes must end a
      // game the removed seat is no longer part of (else the result still ranks
      // a nameless departed seat and can lose its winner).
      this.activeGame?.onPlayerRemoved(targetPlayerId);
      this.endVote.removePlayer(targetPlayerId);
      if (this.roomState.activeGame?.playerIds) {
        this.roomState.activeGame = {
          ...this.roomState.activeGame,
          playerIds: this.roomState.activeGame.playerIds.filter((id) => id !== targetPlayerId),
        };
      }
      // Removing a seat shrinks quorums — an open end vote may pass right here,
      // or the module may cancel itself for too few seats: say which. Fewer
      // seats than the game needs ends it rather than play on short-handed.
      this.afterSeatLoss(null);
    }

    if (this.roomState.hostPlayerId === targetPlayerId) {
      this.roomState.hostPlayerId = successor ?? "";
      this.hostChangeReason = reason;
    }
  }

  /** Results screen: a ranked member who leaves / is kicked keeps their row
   * (name and face) — the module is not told, the ranking stays as it was. */
  private rememberDeparted(playerId: string): void {
    const active = this.roomState.activeGame;
    const player = this.member(playerId);
    if (this.roomState.phase !== "results" || !active?.result || !player) return;
    if (!active.result.ranking.some((entry) => entry.playerId === playerId)) return;
    this.roomState.activeGame = {
      ...active,
      departed: { ...active.departed, [playerId]: { nickname: player.nickname, avatarKey: player.avatarKey } },
    };
  }

  /** A game left with fewer seats than its catalog minimum (kicks, forfeits)
   * ends now: with the scores so far when the game can (finishEarly), else
   * canceled back to the lobby — "notEnoughPlayers", or "forfeit" naming the
   * player whose own forfeit left the table short. */
  private enforceMinPlayers(forfeitedBy: string | null): void {
    if (!this.belowSeatFloor()) return;
    const cause = this.seatLossCause(forfeitedBy);
    this.cancelCause = cause;
    if (this.getPlayers().length > 0 && !this.inSetup() && this.activeGame?.finishEarly) {
      this.activeGame.finishEarly("notEnoughPlayers");
      this.afterGameChange();
    }
    if (this.roomState.phase === "game") {
      this.backToLobby();
      this.releaseSitOuts();
      this.pendingNotices.push({ kind: "game_canceled", ...cause });
    }
    this.cancelCause = null;
  }

  private seatLossCause(forfeitedBy: string | null): { reason: GameCancelReason; playerId?: string } {
    return forfeitedBy ? { reason: "forfeit", playerId: forfeitedBy } : { reason: "notEnoughPlayers" };
  }

  /** The running game has fewer seats than its catalog minimum. */
  private belowSeatFloor(): boolean {
    const active = this.roomState.activeGame;
    const game = active ? this.findCatalogItem(active.gameId) : null;
    if (this.roomState.phase !== "game" || !this.activeGame || !game) return false;
    return this.getPlayers().length < game.minPlayers;
  }

  /** A seat just left the running game (kick, leave, forfeit). The module may
   * cancel itself right in afterGameChange — that is "notEnoughPlayers" when
   * the table is now below the floor ("forfeit" with the forfeiter's id when
   * it was their own forfeit), else the shrunken quorum passed an end vote. Then the
   * floor ends a game the module kept running. */
  private afterSeatLoss(forfeitedBy: string | null): void {
    this.cancelCause = this.belowSeatFloor() ? this.seatLossCause(forfeitedBy) : null;
    this.afterGameChange();
    this.cancelCause = null;
    this.enforceMinPlayers(forfeitedBy);
  }

  /** room:forfeit (기권). Only seated players of a running game past its
   * setup step, and only in games whose catalog `forfeit` is not "none". */
  private forfeit(playerId: string, clientActionId: string | undefined): void {
    const refuse = (code: ErrorCode, message: string): void => {
      this.callbacks.sendError(playerId, code, message, clientActionId);
    };
    const active = this.roomState.activeGame;
    const game = active ? this.findCatalogItem(active.gameId) : null;
    if (this.roomState.phase !== "game" || !this.activeGame || !active || !game) {
      refuse("STALE_ACTION", "진행 중인 게임이 없습니다.");
      return;
    }
    if (this.inSetup()) {
      refuse("INVALID_ACTION", "설정 단계에서는 기권할 수 없습니다.");
      return;
    }
    if (this.forfeits.some((record) => record.id === playerId)) {
      // a second [기권] (double tap, crossed on the wire): already done
      refuse("STALE_ACTION", "이미 기권했습니다.");
      return;
    }
    const player = ownEntry(this.roomState.players, playerId);
    if (!player) {
      refuse("INVALID_ACTION", "관전 중에는 할 수 없습니다.");
      return;
    }
    const policy = game.forfeit ?? "none";
    if (policy === "none" || (policy === "module" && !this.activeGame.forfeit)) {
      refuse("INVALID_ACTION", "이 게임은 기권할 수 없습니다.");
      return;
    }

    if (policy === "module") {
      // The game's own give-up / resign: the player stays at the table.
      const result = this.activeGame.forfeit!(playerId);
      if (!result.ok) {
        this.callbacks.sendError(playerId, result.code, result.message, clientActionId, result.detail);
        return;
      }
      this.pendingNotices.push({ kind: "player_forfeited", playerId, nickname: player.nickname });
      // a give-up that stops the game unscored was this player's own doing
      this.cancelCause = this.seatLossCause(playerId);
      this.afterGameChange(playerId);
      this.cancelCause = null;
      this.touch();
      this.broadcastEverything();
      this.ack(playerId, clientActionId);
      return;
    }

    // "remove": off the table, into the audience, ranked last.
    this.forfeits.push({ id: playerId, nickname: player.nickname, avatarKey: player.avatarKey, at: this.now() });
    delete this.roomState.players[playerId];
    this.spectators[playerId] = player;
    this.recentActionIds.delete(playerId);
    this.activeGame.onPlayerRemoved(playerId);
    this.endVote.removePlayer(playerId); // after the roster, as in removeMember
    this.roomState.activeGame = {
      ...active,
      playerIds: (active.playerIds ?? []).filter((id) => id !== playerId),
      forfeits: [...this.forfeits],
    };
    this.pendingNotices.push({ kind: "player_forfeited", playerId, nickname: player.nickname });
    this.afterSeatLoss(playerId);
    this.reconcileHost();
    this.touch();
    this.broadcastEverything();
    // Their hand / secret is no longer theirs to see.
    const stillPlaying = this.roomState.phase === "game";
    this.callbacks.sendPrivateState(playerId, stillPlaying ? (this.activeGame?.getSpectatorState?.() ?? null) : null);
    this.ack(playerId, clientActionId);
  }

  /** room:proposeEnd / room:voteEnd: the room's end vote (TableEndVote). An
   * accepted ballot is a game change like any action (actionSeq, ack); a
   * passed vote has ended the game through its finish() hook. */
  private voteAction(playerId: string, clientActionId: string | undefined, run: () => VoteAnswer): void {
    const answer = run();
    if (!answer.ok) {
      this.callbacks.sendError(playerId, answer.code, answer.message, clientActionId, answer.detail);
      return;
    }
    this.afterGameChange(playerId);
    this.touch();
    this.broadcastEverything();
    this.ack(playerId, clientActionId);
  }

  /** The member who joined right after this one (wrapping to the earliest). */
  private nextInJoinOrder(playerId: string): string | null {
    const ordered = this.allMembers().sort((left, right) => left.joinedAt - right.joinedAt);
    const index = ordered.findIndex((player) => player.id === playerId);
    const others = ordered.filter((player) => player.id !== playerId);
    if (others.length === 0) {
      return null;
    }
    const after = index >= 0 ? ordered.slice(index + 1) : [];
    return (after[0] ?? others[0])!.id;
  }

  /** room:transferHost — the real host hands the room over (lobby/results). */
  private transferHost(playerId: string, targetPlayerId: unknown): void {
    if (playerId !== this.roomState.hostPlayerId) {
      this.callbacks.sendError(playerId, "HOST_ONLY", "방장만 할 수 있습니다.");
      return;
    }
    if (this.roomState.phase === "game") {
      this.callbacks.sendError(playerId, "INVALID_ACTION", "게임 중에는 방장을 넘길 수 없습니다.");
      return;
    }
    const target = typeof targetPlayerId === "string" ? this.member(targetPlayerId) : undefined;
    if (!target || target.id === playerId) {
      this.callbacks.sendError(playerId, "INVALID_ACTION", "방장을 넘길 사람을 골라주세요.");
      return;
    }
    if (target.connectionStatus !== "online") {
      this.callbacks.sendError(playerId, "INVALID_ACTION", "연결이 끊긴 사람에게는 넘길 수 없습니다.");
      return;
    }
    this.roomState.hostPlayerId = target.id;
    this.hostChangeReason = "transferred";
    this.reconcileHost();
    this.touch();
    this.broadcastEverything();
  }

  /** room:sitOut — "이번 게임은 쉴게요". Own seat, or anyone's for the host. */
  private setSitOut(playerId: string, targetPlayerId: unknown, sitOut: unknown): void {
    if (typeof sitOut !== "boolean" || typeof targetPlayerId !== "string") {
      this.callbacks.sendError(playerId, "INVALID_ACTION", "요청이 올바르지 않습니다.");
      return;
    }
    if (targetPlayerId !== playerId && !this.requireHost(playerId)) {
      return;
    }
    if (this.roomState.phase === "game") {
      this.callbacks.sendError(playerId, "GAME_ALREADY_RUNNING", "게임 중에는 바꿀 수 없습니다.");
      return;
    }
    const target = this.member(targetPlayerId);
    if (!target) {
      this.callbacks.sendError(playerId, "INVALID_ACTION", "없는 참가자입니다.");
      return;
    }
    target.sittingOut = sitOut;
    this.touch();
    this.broadcastEverything();
  }

  private computeStartBlock(game: GameCatalogItem | null): StartBlock | null {
    if (!game) {
      return null;
    }
    const seated = this.tableFor(game).length;
    const base = { seated, minPlayers: game.minPlayers, maxPlayers: game.maxPlayers };
    if (seated < game.minPlayers) {
      return { reason: "NOT_ENOUGH_PLAYERS", ...base };
    }
    if (game.maxPlayers !== null && seated > game.maxPlayers) {
      // members gone long enough sit out at start on their own (sitOutLongDisconnected):
      // they don't count toward "too many", so the lobby doesn't ask for watchers it won't need
      const present = this.tableFor(game).filter((player) => !this.isLongGone(player)).length;
      if (present > game.maxPlayers) return { reason: "TOO_MANY_PLAYERS", ...base, seated: present };
      if (present < game.minPlayers) return { reason: "TOO_MANY_PLAYERS", ...base };
    }
    return null;
  }

  /** Who would play `game` if it started now: everyone not sitting out, in
   * seat order. A two-seat game (`extraWatch`) with more takers keeps the last
   * table first (a rematch of B vs C stays B vs C), then the host, then seat
   * order up to its maximum — the rest watch without having to sit out.
   * PartyRoomState.tableIds publishes the answer so lobbies show the same. */
  private tableFor(game: GameCatalogItem): PublicPlayerState[] {
    const willing = this.allMembers()
      .filter((player) => !player.sittingOut)
      .sort((left, right) => left.seatIndex - right.seatIndex);
    if (!game.extraWatch || game.maxPlayers === null || willing.length <= game.maxPlayers) {
      return willing;
    }
    const host = this.effectiveHostPlayerId();
    const priority = (player: PublicPlayerState): number =>
      (this.lastTableIds.includes(player.id) ? 2 : 0) + (player.id === host ? 1 : 0);
    const chosen = [...willing]
      .sort((left, right) => priority(right) - priority(left) || left.seatIndex - right.seatIndex)
      .slice(0, game.maxPlayers);
    return chosen.sort((left, right) => left.seatIndex - right.seatIndex);
  }

  private requireHost(playerId: string): boolean {
    if (playerId !== this.effectiveHostPlayerId()) {
      this.callbacks.sendError(playerId, "HOST_ONLY", "방장만 할 수 있습니다.");
      return false;
    }
    return true;
  }

  private requireRealHost(playerId: string): boolean {
    if (playerId !== this.roomState.hostPlayerId) {
      this.callbacks.sendError(playerId, "HOST_ONLY", "임시 방장은 할 수 없습니다.");
      return false;
    }
    return true;
  }

  private effectiveHostPlayerId(): string {
    return this.roomState.temporaryHostPlayerId ?? this.roomState.hostPlayerId;
  }

  private reconcileHost(): void {
    const players = this.allMembers().sort((left, right) => left.joinedAt - right.joinedAt);
    if (players.length === 0) {
      this.roomState.hostPlayerId = "";
      this.roomState.temporaryHostPlayerId = null;
      return;
    }
    if (!this.roomState.hostPlayerId || !this.member(this.roomState.hostPlayerId)) {
      this.roomState.hostPlayerId = players[0]?.id ?? "";
    }

    const originalHost = this.member(this.roomState.hostPlayerId);
    if (originalHost?.connectionStatus === "online") {
      this.roomState.temporaryHostPlayerId = null;
    } else {
      this.roomState.temporaryHostPlayerId =
        players.find((player) => player.connectionStatus === "online")?.id ?? null;
    }

    const effectiveHost = this.effectiveHostPlayerId();
    for (const player of players) {
      player.isHost = player.id === effectiveHost;
    }

    // Tell the room whenever the person running it changes (never for the
    // very first host, and never with a stale reason).
    if (effectiveHost !== this.lastEffectiveHostId) {
      if (this.lastEffectiveHostId && effectiveHost) {
        const temporary = this.roomState.temporaryHostPlayerId !== null;
        const notice: Extract<RoomNotice, { kind: "host_changed" }> = {
          kind: "host_changed",
          hostPlayerId: effectiveHost,
          previousHostPlayerId: this.member(this.lastEffectiveHostId) ? this.lastEffectiveHostId : null,
          temporary,
          reason: this.hostChangeReason ?? (temporary ? "disconnected" : "returned"),
        };
        const held = this.heldHostNotice;
        if (notice.reason === "disconnected") {
          // Not announced yet: a refresh is back before anyone needs to know.
          // (A second drop inside the grace keeps the first deadline and the
          // real host's name.)
          this.heldHostNotice = held
            ? { notice: { ...notice, previousHostPlayerId: held.notice.previousHostPlayerId }, dueAt: held.dueAt }
            : { notice, dueAt: this.now() + HOST_NOTICE_GRACE_MS };
        } else if (held && notice.reason === "returned") {
          // back within the grace: the room never heard they were gone
          this.heldHostNotice = null;
        } else {
          this.heldHostNotice = null;
          this.pendingNotices.push(notice);
        }
      }
      this.lastEffectiveHostId = effectiveHost;
    }
    this.hostChangeReason = null;
  }

  /** Sends the held "host dropped" notice once its grace has passed. */
  private flushHeldHostNotice(): void {
    const held = this.heldHostNotice;
    if (!held || this.now() < held.dueAt) {
      return;
    }
    this.heldHostNotice = null;
    // only if that stand-in is still the one running the room
    if (this.effectiveHostPlayerId() === held.notice.hostPlayerId && this.roomState.temporaryHostPlayerId !== null) {
      this.callbacks.broadcastNotice(held.notice);
    }
  }

  /** Everyone in the room: the table plus whoever is watching. */
  private allMembers(): PublicPlayerState[] {
    return [...Object.values(this.roomState.players), ...Object.values(this.spectators)];
  }

  private member(playerId: string): PublicPlayerState | undefined {
    return ownEntry(this.roomState.players, playerId) ?? ownEntry(this.spectators, playerId);
  }

  /** Seated in the running game (false for spectators and outside a game). */
  private isParticipant(playerId: string): boolean {
    return (
      this.activeGame !== null &&
      this.roomState.phase === "game" &&
      ownEntry(this.roomState.players, playerId) !== undefined
    );
  }

  private sameNickname(left: string, right: string): boolean {
    return left.toLocaleLowerCase() === right.toLocaleLowerCase();
  }

  private findResumeCandidate(nickname: string): PublicPlayerState | null {
    return (
      this.allMembers().find(
        (player) => player.connectionStatus !== "online" && this.sameNickname(player.nickname, nickname),
      ) ?? null
    );
  }

  // "민수" → "민수2" → "민수3"… (kept within the nickname length cap).
  private uniqueNickname(nickname: string, selfId?: string): string {
    const taken = (candidate: string): boolean =>
      this.allMembers().some((player) => player.id !== selfId && this.sameNickname(player.nickname, candidate));
    if (!taken(nickname)) {
      return nickname;
    }
    for (let suffix = 2; suffix < 1000; suffix += 1) {
      const tail = String(suffix);
      const candidate = `${clipText(nickname, NICKNAME_MAX - tail.length)}${tail}`;
      if (!taken(candidate)) {
        return candidate;
      }
    }
    return nickname;
  }

  private getPlayers(): PublicPlayerState[] {
    return Object.values(this.roomState.players);
  }

  private nextSeatIndex(): number {
    const used = new Set(this.allMembers().map((player) => player.seatIndex));
    let seatIndex = 0;
    while (used.has(seatIndex)) {
      seatIndex += 1;
    }
    return seatIndex;
  }

  private parseNickname(nickname: unknown): string | null {
    if (typeof nickname !== "string") {
      return null;
    }
    const normalized = normalizeNickname(nickname);
    return normalized.length >= 1 ? normalized : null;
  }

  /** Character for a new member: the one they asked for when nobody has it,
   * otherwise a free one. Only once every character is taken (11+ members)
   * may two members share. */
  private assignAvatarKey(requested: string | null, playerId: string): string {
    const known = requested !== null && AVATAR_IDS.includes(requested) ? requested : null;
    if (known && !this.avatarTakenByOther(known, playerId)) {
      return known;
    }
    const free = this.freeAvatarIds(playerId);
    const hash = Array.from(playerId).reduce((sum, char) => sum + char.charCodeAt(0), 0);
    if (free.length > 0) {
      return free[hash % free.length]!;
    }
    return known ?? AVATAR_IDS[hash % AVATAR_IDS.length]!;
  }

  private avatarTakenByOther(avatarKey: string, playerId: string): boolean {
    return this.allMembers().some((member) => member.id !== playerId && member.avatarKey === avatarKey);
  }

  private freeAvatarIds(playerId: string): string[] {
    const used = new Set(
      this.allMembers()
        .filter((member) => member.id !== playerId)
        .map((member) => member.avatarKey),
    );
    return AVATAR_IDS.filter((id) => !used.has(id));
  }

  private parseAvatarKey(avatarKey: unknown): string | null {
    if (typeof avatarKey !== "string") {
      return null;
    }
    const trimmed = avatarKey.trim().slice(0, 40);
    return /^[a-z0-9-]+$/i.test(trimmed) ? trimmed : null;
  }

  // Theme ids are "pop" | "arcade". Ids from the previous themes are mapped by
  // lightness (cyber was dark, cozy light) so older clients keep a valid value.
  private parseThemeId(themeId: unknown): string {
    if (typeof themeId !== "string") {
      return "pop";
    }
    const trimmed = themeId.trim().slice(0, 24);
    if (trimmed === "cyber") {
      return "arcade";
    }
    if (trimmed === "cozy") {
      return "pop";
    }
    return /^[a-z0-9-]+$/i.test(trimmed) ? trimmed : "pop";
  }

  private findCatalogItem(gameId: GameId | null): GameCatalogItem | null {
    return gameId === null ? null : (gameCatalog.find((item) => item.id === gameId) ?? null);
  }

  private broadcastEverything(): void {
    this.reconcileHost();
    const state = this.publicState();
    this.callbacks.broadcastRoomState(state);
    if (this.activeGame && this.roomState.phase === "game") {
      // every watched board goes out right here: nothing left to coalesce
      this.watchDirty = false;
      // Private state goes to the table (games with secrets only: dice,
      // roulette and stopwatch send none); spectators get only what a race
      // game offers them to watch (getSpectatorState), never a private board.
      const game = this.activeGame;
      if (game.getStateFor) {
        for (const playerId of Object.keys(state.players)) {
          this.callbacks.sendPrivateState(playerId, game.getStateFor(playerId));
        }
      }
      this.sendSpectatorStates();
    }
    // Notices go out after the state they talk about.
    const notices = this.pendingNotices;
    this.pendingNotices = [];
    for (const notice of notices) {
      this.callbacks.broadcastNotice(notice);
    }
  }

  private publicState(): PartyRoomState {
    const effectiveHost = this.effectiveHostPlayerId();
    const view = (players: PublicPlayerState[]): Record<string, PublicPlayerState> =>
      Object.fromEntries(
        players.map((player) => [player.id, { ...player, isHost: player.id === effectiveHost }]),
      );
    const spectators = view(Object.values(this.spectators));
    const selected = this.findCatalogItem(this.roomState.selectedGameId);
    return {
      ...this.roomState,
      players: view(this.getPlayers()),
      // Built once per change (afterGameChange / start / settle), never again
      // per broadcast or snapshot — only the vote tally is laid on top.
      activeGame: this.withEndVote(this.roomState.activeGame),
      spectators,
      // Only two-seat games pick a table; everyone else plays (state stays small).
      tableIds:
        this.roomState.phase === "game" || !selected?.extraWatch
          ? null
          : this.tableFor(selected).map((player) => player.id),
      spectatorCount: Object.keys(spectators).length,
      selectedGameOptions: this.selectedGameOptions,
      startBlock:
        this.roomState.phase === "game"
          ? null
          : this.computeStartBlock(this.findCatalogItem(this.roomState.selectedGameId)),
      turnWait: this.computeTurnWait(),
    };
  }

  /** The running game's end vote rides on activeGame (games that have one). */
  private withEndVote(active: PartyRoomState["activeGame"]): PartyRoomState["activeGame"] {
    const vote = active && this.roomState.phase === "game" ? this.endVote.view() : undefined;
    return vote ? { ...active!, ...vote } : active;
  }

  private touch(): void {
    this.roomState.updatedAt = this.now();
  }
}
