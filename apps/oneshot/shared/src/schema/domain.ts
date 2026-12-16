export type PlayerId = string;
export type SessionId = string;
export type GameId =
  | "kinggame"
  | "upstage"
  | "liar"
  | "fool-liar"
  | "arithmetic"
  | "allout"
  | "dice"
  | "roulette"
  | "rummikub"
  | "chess"
  | "gomoku"
  | "sudoku"
  | "stopwatch"
  | "loop";

/** The character avatars (client art: themes/<theme>/avatars/<id>.png; "00" is
 * the empty seat). The server hands these out so that no two members of a room
 * share a character while the room has at most this many members. */
export const AVATAR_IDS: readonly string[] = ["01", "02", "03", "04", "05", "06", "07", "08", "09", "10"];

export type RoomPhase = "lobby" | "game" | "results";
export type ConnectionStatus = "online" | "reconnecting";

export type PublicPlayerState = {
  id: PlayerId;
  nickname: string;
  avatarKey: string;
  themeId: string;
  seatIndex: number;
  isHost: boolean;
  connectionStatus: ConnectionStatus;
  joinedAt: number;
  lastSeenAt: number;
  // --- added (optional so older fixtures keep compiling) ---
  /** Chose to sit out the next game (stays in the room, watches). */
  sittingOut?: boolean;
  /** Epoch ms the socket dropped; null/undefined while online. */
  disconnectedAt?: number | null;
};

export type GameCatalogItem = {
  id: GameId;
  title: string;
  minPlayers: number;
  maxPlayers: number | null;
  complexity: 1 | 2 | 3;
  supportsJoinInProgress: boolean;
  defaultOptions: Record<string, unknown>;
  status: "available" | "coming_soon";
  /** Two-seat board games: with more people in the room the first `maxPlayers`
   * (host first, then seat order) play and everyone else watches — the room is
   * never "too many" for the game. */
  extraWatch?: boolean;
  /** What room:forfeit (기권) does in this game (absent = "none"):
   * - "module": the game's own give-up / resign (sudoku·loop give up and watch,
   *   chess·gomoku resign) — the player stays seated;
   * - "remove": the player leaves the table, watches as a spectator, and is
   *   ranked below everyone who stayed (a later forfeit ranks higher);
   * - "none": no forfeit (party games without a ranking). */
  forfeit?: ForfeitPolicy;
};

export type ForfeitPolicy = "module" | "remove" | "none";

/** A member who forfeited ("remove" policy) during the current game. */
export type ForfeitRecord = {
  id: PlayerId;
  nickname: string;
  avatarKey: string;
  at: number; // epoch ms
};

export type GameResult = {
  ranking: Array<{
    playerId: PlayerId;
    rank: number;
    scoreDelta?: number;
    /** Forfeited (room:forfeit, "remove" policy): ranked below everyone who
     * stayed, a later forfeit above an earlier one. No score. */
    forfeited?: boolean;
  }>;
  winnerPlayerIds: PlayerId[];
  summary: string;
  /** True when the game was stopped early by a vote (cancel) rather than
   * finishing naturally. The room returns straight to the lobby (team kept)
   * instead of showing the results/ranking screen. */
  canceled?: boolean;
};

export type ActiveGameState = {
  gameId: GameId;
  startedAt: number;
  publicState: unknown;
  result: GameResult | null;
  // --- added ---
  /** Who is actually playing this game (== keys of PartyRoomState.players
   * while phase is "game"). */
  playerIds?: string[];
  /** Bumps on every accepted game state change (actions, timers, removals).
   * Echo it as GameAction.basedOnSeq so late actions come back STALE_ACTION. */
  actionSeq?: number;
  /** Members who forfeited this game ("remove" policy), oldest first. They
   * watch as spectators until the game is over. */
  forfeits?: ForfeitRecord[];
  /** Results screen: members of the ranking who are no longer in the room
   * (kicked / left after the game ended) — their row keeps a name and face. */
  departed?: Record<PlayerId, { nickname: string; avatarKey: string }>;
  /** Games with an early-end vote (room:proposeEnd / room:voteEnd), while
   * the game runs: the open vote (null = none). Absent for games without one. */
  endVote?: EndVoteView | null;
  /** Re-propose blocked until (epoch ms) after a rejected vote (null = none). */
  endVoteCooldownUntil?: number | null;
};

/** Why the host cannot start the selected game right now (null = can start). */
export type StartBlock = {
  reason: "NOT_ENOUGH_PLAYERS" | "TOO_MANY_PLAYERS";
  seated: number; // members who would play (not sitting out)
  minPlayers: number;
  maxPlayers: number | null;
};

/** Who the game is waiting on, and when the host may step in. All epoch ms. */
export type TurnWait = {
  actorId: string;
  since: number; // became the actor, or last did something
  disconnectedSince: number | null; // actor's socket dropped at (null = connected)
  timed: boolean; // a server turn timer is running → no host skip
  skipAllowedAt: number | null; // host room:skipTurn accepted from here (null = never)
  nudgeAllowedAt: number | null; // host room:nudge accepted from here (null = actor offline)
};

export type PartyRoomState = {
  roomId: string;
  roomCode: string;
  phase: RoomPhase;
  hostPlayerId: string;
  temporaryHostPlayerId: string | null;
  /** The game the host picked for the next start. null in a new room until
   * the host picks one (the lobby shows "게임 선택" and locks [게임 시작]). */
  selectedGameId: GameId | null;
  players: Record<PlayerId, PublicPlayerState>;
  activeGame: ActiveGameState | null;
  /** The constant game catalog. Only sent to clients that did not announce
   * ROOM_PROTOCOL_VERSION >= 2 in their join options — newer clients read
   * `gameCatalog` from the shared bundle instead of every room:state. */
  catalog?: GameCatalogItem[];
  createdAt: number;
  updatedAt: number;
  // --- added ---
  /** Members watching the running game: late joiners + those sitting out.
   * They get public state only. Empty outside phase "game" (everyone is moved
   * back into `players` when the game ends / before the next one starts). */
  spectators?: Record<PlayerId, PublicPlayerState>;
  spectatorCount?: number;
  /** Options the host chose for the selected game (sent with room:selectGame).
   * Never secret: every member's lobby shows them. */
  selectedGameOptions?: Record<string, unknown>;
  /** Lobby/results: why room:startGame would be refused for the selected game. */
  startBlock?: StartBlock | null;
  /** Game: the single actor the game is waiting on (null = nobody / everyone). */
  turnWait?: TurnWait | null;
  /** Lobby/results: who would play the selected game if it started now (the
   * server's rule — two-seat games keep the last table on a rematch, then the
   * host, then seat order). Two-seat (`extraWatch`) games only — null for
   * every other game and during a game. */
  tableIds?: PlayerId[] | null;
};

// Host skip / nudge grace (D-skip-grace). Server-enforced.
export const SKIP_DISCONNECTED_GRACE_MS = 10_000;
export const SKIP_UNRESPONSIVE_GRACE_MS = 60_000;
export const NUDGE_COOLDOWN_MS = 5_000;

// Turn timer choices shared by every turn-based game (D-turn-timer). 0 = 무제한.
export type TurnSecondsOption = 15 | 30 | 60 | 90 | 120 | 0;
export const TURN_SECONDS_OPTIONS: readonly TurnSecondsOption[] = [15, 30, 60, 90, 120, 0];
export const DEFAULT_TURN_SECONDS: TurnSecondsOption = 60;

/** Vote-chip numbers every end vote carries: "찬성 n / 접속 N · 과반 m". */
export type EndVoteTally = {
  agreeCount: number;
  rejectCount: number;
  connectedCount: number; // the base: connected players only
  needed: number; // agrees required to pass (strict majority of connectedCount)
};

/** The open early-end vote of the running game (ActiveGameState.endVote). */
export type EndVoteView = {
  proposedBy: string; // always a seated player (a kicked proposer closes the vote)
  votes: Record<string, boolean>; // playerId -> agree
} & EndVoteTally;

export type PrivatePlayerSession = {
  playerId: PlayerId;
  sessionId: SessionId;
  reconnectTokenHash: string;
  roomId: string;
  createdAt: number;
  lastSeenAt: number;
};

// After an early-end vote is REJECTED, nobody may re-propose for this long.
// Server-enforced; clients render a countdown from the public-state deadline.
export const END_VOTE_COOLDOWN_MS = 30_000;
