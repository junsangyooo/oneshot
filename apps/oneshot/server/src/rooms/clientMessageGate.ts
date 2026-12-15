import type { ClientToServerMessage, ErrorCode, ErrorDetail, ServerEvent } from "@oneshot/shared";
import { ERROR_MESSAGES, RETRYABLE_ERRORS } from "@oneshot/shared";
import { parseClientMessage, peekClientActionId } from "./clientMessageSchema";
import type { MessageRateLimiter } from "./MessageRateLimiter";

type GateInput = {
  raw: unknown;
  now: number;
  limiter: MessageRateLimiter;
  /** Runs the validated message (PartyRoomCore.handleMessage). */
  handle: (message: ClientToServerMessage) => void;
  /** Answers only the sender. */
  reply: (code: ErrorCode, devMessage: string, clientActionId?: string) => void;
  log?: (label: string, error: unknown) => void;
};

/** The single entry for everything a socket sends: rate limit → validate →
 * handle. Nothing a client sends may throw out of here — a throw inside a
 * WebSocket message listener is an uncaught exception, i.e. the whole process
 * (every room on it) goes down. */
export const receiveClientMessage = (input: GateInput): void => {
  const log = input.log ?? ((label, error) => console.error(label, error));
  try {
    const verdict = input.limiter.take(input.now);
    if (verdict !== "allow") {
      if (verdict === "drop_and_warn") {
        input.reply("RATE_LIMITED", "");
      }
      return;
    }
    const message = parseClientMessage(input.raw);
    if (!message) {
      input.reply("INVALID_ACTION", "요청이 올바르지 않습니다.", peekClientActionId(input.raw));
      return;
    }
    try {
      input.handle(message);
    } catch (error) {
      log("[party-room] message handler failed", error);
      input.reply(
        "INVALID_ACTION",
        "",
        message.type === "game:action"
          ? message.action.clientActionId
          : message.type === "room:forfeit"
            ? message.clientActionId
            : undefined,
      );
    }
  } catch (error) {
    // Even the reply path failing must not escape.
    log("[party-room] message gate failed", error);
  }
};

/** The error event a client receives. The specific reason (a game's own
 * message) wins; the generic line for the code is only the fallback. Clients
 * localize by `detail`, then `code`. */
export const buildErrorEvent = (
  code: ErrorCode,
  devMessage: string,
  clientActionId?: string,
  detail?: ErrorDetail,
): Extract<ServerEvent, { type: "error" }> => ({
  type: "error",
  code,
  message: devMessage.trim().length > 0 ? devMessage : ERROR_MESSAGES[code],
  retryable: RETRYABLE_ERRORS.has(code),
  ...(clientActionId !== undefined ? { clientActionId } : {}),
  ...(detail !== undefined ? { detail } : {}),
});
