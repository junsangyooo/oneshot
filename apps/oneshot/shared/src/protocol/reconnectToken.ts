/* The reconnect token a seat is held with: base64url of
   {"v":1,"roomCode":"ABCD","secret":"<hex>"}. The server checks the secret
   against its hash; the client only reads the room code out of it. */
export type ReconnectTokenEnvelope = {
  v: 1;
  roomCode: string;
  secret: string;
};

const toBase64Url = (text: string): string =>
  globalThis.btoa(text).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");

/** roomCode and secret are ASCII (code alphabet, hex). */
export const encodeReconnectToken = (roomCode: string, secret: string): string =>
  toBase64Url(JSON.stringify({ v: 1, roomCode, secret } satisfies ReconnectTokenEnvelope));

export const readReconnectTokenEnvelope = (token: string): ReconnectTokenEnvelope | null => {
  try {
    const base64 = token.replaceAll("-", "+").replaceAll("_", "/");
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
    const json = globalThis.atob(padded);
    const parsed = JSON.parse(json) as unknown;
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "v" in parsed &&
      "roomCode" in parsed &&
      "secret" in parsed &&
      parsed.v === 1 &&
      typeof parsed.roomCode === "string" &&
      typeof parsed.secret === "string"
    ) {
      return {
        v: 1,
        roomCode: parsed.roomCode,
        secret: parsed.secret,
      };
    }
    return null;
  } catch {
    return null;
  }
};

export const readRoomCodeFromReconnectToken = (token: string): string | null =>
  readReconnectTokenEnvelope(token)?.roomCode ?? null;
