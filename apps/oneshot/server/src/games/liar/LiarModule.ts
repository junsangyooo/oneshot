import type {
  GameAction,
  GameResult,
  LiarOptions,
  LiarPrivateState,
  LiarPublicState,
  PublicPlayerState,
} from "@oneshot/shared";
import { FOOL_LIAR_ACTIONS, LIAR_ACTIONS } from "@oneshot/shared";
import type { ActionResult, GameModule } from "../GameModule";
import { FOOL_DECOY_STRATEGY, LIAR_KNOWS_STRATEGY, LiarCore } from "./liarCore";

/* The two liar games differ only in the card a liar gets and their action
   names; everything else is LiarCore.
   - 라이어 (liar): liars receive a "라이어" card and know they are the liar.
   - 바보 라이어 (fool-liar): liars all receive the SAME different word from the
     same category, so they cannot tell they are the liar. */
const VARIANTS = {
  liar: { strategy: LIAR_KNOWS_STRATEGY, actions: LIAR_ACTIONS, summary: "라이어 게임을 마쳤어요." },
  "fool-liar": { strategy: FOOL_DECOY_STRATEGY, actions: FOOL_LIAR_ACTIONS, summary: "바보 라이어 게임을 마쳤어요." },
} as const;

export type LiarVariant = keyof typeof VARIANTS;

export class LiarModule implements GameModule<LiarOptions, LiarPublicState, LiarPrivateState> {
  private readonly core: LiarCore;
  private readonly actions: { configure: string; endGame: string };

  constructor(readonly id: LiarVariant = "liar") {
    const variant = VARIANTS[id];
    this.core = new LiarCore(variant.strategy, variant.summary);
    this.actions = variant.actions;
  }

  start(input: { players: PublicPlayerState[]; options: LiarOptions; randomSeed: string }): void {
    this.core.start({ players: input.players, randomSeed: input.randomSeed });
  }

  handleAction(input: { playerId: string; action: GameAction; isHost: boolean }): ActionResult {
    switch (input.action.type) {
      case this.actions.configure:
        return this.core.configure(input.isHost, input.action.payload);
      case this.actions.endGame:
        return this.core.endGame(input.isHost);
      default:
        return { ok: false, code: "INVALID_ACTION", message: "지원하지 않는 동작" };
    }
  }

  getPublicState(): LiarPublicState {
    return this.core.getPublicState();
  }

  getStateFor(playerId: string): LiarPrivateState {
    return this.core.getStateFor(playerId);
  }

  // No auto-skip; assignments live in memory and survive a drop / return.
  onPlayerLeave(_playerId: string): void {}

  onPlayerReturn(_playerId: string): void {}

  onPlayerRemoved(playerId: string): void {
    this.core.onPlayerRemoved(playerId);
  }

  isInSetup(): boolean {
    return this.core.isInSetup();
  }

  isOver(): GameResult | null {
    return this.core.isOver();
  }
}
