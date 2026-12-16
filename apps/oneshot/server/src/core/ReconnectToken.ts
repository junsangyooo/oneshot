import { createHash, timingSafeEqual } from "node:crypto";
import type { ReconnectTokenEnvelope } from "@oneshot/shared";
import { readReconnectTokenEnvelope } from "@oneshot/shared";

// The token's format (base64url JSON with the room code and a secret) lives in
// @oneshot/shared, where the client reads the room code out of it. The server
// only ever stores a hash of the secret.
export { encodeReconnectToken } from "@oneshot/shared";

export const createReconnectSecret = (): string => crypto.randomUUID().replaceAll("-", "");

export const decodeReconnectToken = (token: string): ReconnectTokenEnvelope | null => readReconnectTokenEnvelope(token);

export const hashReconnectSecret = (secret: string, sessionSecret: string): string =>
  createHash("sha256").update(`${sessionSecret}:${secret}`).digest("hex");

export const verifyReconnectSecret = (
  secret: string,
  sessionSecret: string,
  expectedHash: string,
): boolean => {
  const actual = Buffer.from(hashReconnectSecret(secret, sessionSecret), "hex");
  const expected = Buffer.from(expectedHash, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
};
