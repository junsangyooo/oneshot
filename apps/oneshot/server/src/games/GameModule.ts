import type {
  ErrorCode,
  ErrorDetail,
  GameAction,
  GameId,
  GameResult,
  PublicPlayerState,
} from "@oneshot/shared";
import type { EndVoteHooks } from "./endVote";

export type ActionResult =
  // privateOnly: accepted, but nothing public changed (a secret answer). The
  // room then updates only the actor — no broadcast, no actionSeq bump — so the
  // rest of the table cannot even tell that someone acted.
  | { ok: true; privateOnly?: boolean }
  // detail: a stable sub-code + params so clients can localize the reason.
  | { ok: false; code: ErrorCode; message: string; detail?: ErrorDetail };

/* The seat count a game needs lives in the catalog only (gameCatalog
   minPlayers / maxPlayers): the room checks it before start() and after every
   seat loss, so a module never re-checks it. */
export interface GameModule<TOptions, TPublicState, TPrivateState> {
  readonly id: GameId;

  start(input: {
    players: PublicPlayerState[];
    options: TOptions;
    randomSeed: string;
  }): void;

  handleAction(input: { playerId: string; action: GameAction; isHost: boolean }): ActionResult;
  getPublicState(): TPublicState;
  /** This seated player's secret view. A game with nothing secret (dice,
   * roulette, stopwatch) leaves it out: the room then sends no private
   * messages at all. */
  getStateFor?(playerId: string): TPrivateState;
  onPlayerLeave(playerId: string): void;
  onPlayerReturn(playerId: string): void;
  /** A player was permanently removed (kicked). Drop them from the roster. */
  onPlayerRemoved(playerId: string): void;
  isOver(): GameResult | null;

  // ---- optional hooks (race games: watching other boards) ----
  /** Seated players who may see everyone's board right now (they finished,
   * were knocked out or gave up). After a private-only action the room also
   * re-sends THEIR private state, so they watch live. Never someone still solving. */
  getWatchers?(): string[];
  /** What spectators receive as their private state (every board to watch).
   * Without this hook spectators get no private state at all. */
  getSpectatorState?(): unknown;

  // ---- optional hooks (room-level timer, host skip) ----
  /** Called by the room a few times a second with the server clock. Run any
   * expired deadline (turn timer, dealing window, forced move) and return true
   * when the state changed so the room re-broadcasts. */
  tick?(now: number): boolean;
  /** The ONE player the game is waiting on right now, or null (nobody, or
   * several at once). Drives PartyRoomState.turnWait. */
  getCurrentActorId?(): string | null;
  /** Identity of the current turn (round / turn number). When it changes the
   * room restarts the turnWait clock even if the SAME player acts again (the
   * king who is king twice in a row), so skip / nudge grace starts over. */
  getTurnKey?(): string | number | null;
  /** True while a server deadline will move the current actor on by itself
   * (then the host skip is not offered). */
  isTurnTimed?(): boolean;
  /** Host skip of the current actor. The room has already checked host-ness
   * and the disconnect/unresponsive grace. */
  skipActor?(): ActionResult;

  // ---- optional hooks (room lifecycle) ----
  /** True while the game is in its setup step (the host picking options,
   * nothing dealt). The room then seats a newcomer by restarting the game,
   * lets the host go back to the lobby, and refuses forfeits. Without this
   * hook the game never has a setup step. */
  isInSetup?(): boolean;
  /** Kicks / forfeits left fewer seats than the catalog minimum. End the game
   * now so isOver() returns a result: ranked with the scores so far, or
   * `canceled` when nothing was scored. Without this hook the room cancels
   * the game itself (back to the lobby, game_canceled "notEnoughPlayers"). */
  finishEarly?(reason: "notEnoughPlayers"): void;
  /** Catalog `forfeit: "module"`: the game's own give-up / resign for this
   * seated player (room:forfeit). The player stays at the table. */
  forfeit?(playerId: string): ActionResult;

  // ---- optional hook (the room's early-end vote) ----
  /** The game has an early-end vote (room:proposeEnd / room:voteEnd). The
   * room counts the ballots (connected seats, cooldown, re-counts on every
   * drop / return / kick / forfeit); the game says when a vote may open and
   * ends itself when it passes. */
  readonly endVote?: EndVoteHooks;
}

export type GameModuleFactory = () => GameModule<unknown, unknown, unknown>;
