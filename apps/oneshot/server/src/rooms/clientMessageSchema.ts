import type { ClientToServerMessage } from "@oneshot/shared";
import { z } from "zod";

// Everything a socket may send on MESSAGE_CHANNEL.clientToServer. The wire is
// untrusted: a message that does not match is answered INVALID_ACTION and
// never reaches PartyRoomCore or a game module.
//
// Object schemas strip unknown keys, so nothing but the fields below gets
// through. Game payloads stay `unknown` here — each module parses its own.

const memberId = z.string().min(1).max(64);
const shortText = z.string().max(200);
const actionId = z.string().min(1).max(64);

const gameAction = z.object({
  type: z.string().min(1).max(64),
  payload: z.unknown().optional(),
  clientActionId: actionId,
  basedOnSeq: z.number().finite().optional(),
});

const clientMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("room:updateProfile"),
    nickname: shortText.optional(),
    avatarKey: shortText.optional(),
    themeId: shortText.optional(),
  }),
  z.object({
    type: z.literal("room:selectGame"),
    gameId: z.string().min(1).max(64),
    options: z.record(z.unknown()).optional(),
  }),
  z.object({ type: z.literal("room:startGame") }),
  z.object({ type: z.literal("room:replay") }),
  z.object({ type: z.literal("room:returnToLobby") }),
  z.object({ type: z.literal("room:close") }),
  z.object({ type: z.literal("room:kickPlayer"), playerId: memberId }),
  z.object({ type: z.literal("room:leave") }),
  z.object({ type: z.literal("room:transferHost"), playerId: memberId }),
  z.object({ type: z.literal("room:sitOut"), sitOut: z.boolean(), playerId: memberId.optional() }),
  z.object({ type: z.literal("room:skipTurn") }),
  z.object({ type: z.literal("room:nudge") }),
  z.object({ type: z.literal("room:forfeit"), clientActionId: actionId.optional() }),
  z.object({ type: z.literal("room:proposeEnd"), clientActionId: actionId.optional() }),
  z.object({ type: z.literal("room:voteEnd"), agree: z.boolean(), clientActionId: actionId.optional() }),
  z.object({ type: z.literal("game:action"), action: gameAction }),
]);

/** The validated message, or null when the input is not a protocol message. */
export const parseClientMessage = (raw: unknown): ClientToServerMessage | null => {
  const parsed = clientMessageSchema.safeParse(raw);
  // gameId is checked against the registry by the core (GAME_NOT_FOUND).
  return parsed.success ? (parsed.data as ClientToServerMessage) : null;
};

/** Best effort: the clientActionId of a rejected game:action, so the sender's
 * in-flight lock for that action is released by the error. */
export const peekClientActionId = (raw: unknown): string | undefined => {
  if (typeof raw !== "object" || raw === null) {
    return undefined;
  }
  // game:action carries it in `action`, room:forfeit / room:*End at the top level
  const action: unknown = (raw as { action?: unknown }).action;
  const holder: unknown = typeof action === "object" && action !== null ? action : raw;
  const id: unknown = (holder as { clientActionId?: unknown }).clientActionId;
  return typeof id === "string" && id.length > 0 && id.length <= 64 ? id : undefined;
};
