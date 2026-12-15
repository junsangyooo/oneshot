import type { IncomingMessage, Server as HttpServer, ServerResponse } from "node:http";
import { PassThrough } from "node:stream";
import express from "express";
import type { Request, RequestHandler } from "express";
import { EXPRESS_TRUST_PROXY } from "../core/clientIp";
import { roomRegistry } from "./RoomRegistry";

// Colyseus answers POST /matchmake/* on the raw HTTP server, BEFORE Express:
// none of the app's rate limits or body limits ever saw a join (B2/B3). A
// script could scan the whole 4-character code space for open rooms in
// minutes, or post a 30 MB body that the matchmaker buffers whole.
//
// This puts a small Express app in front of Colyseus' request listener — for
// matchmake requests only — with the same trust-proxy setting and client
// address as the main app:
// - every matchmake request: JOIN_LIMIT_PER_MIN per address (600);
// - a join naming a room that does not exist: the shared "room miss" budget
//   (ROOM_MISS_LIMIT_PER_MIN per address, 30 — also spent by 404 previews);
// - a body over MATCHMAKE_BODY_LIMIT_BYTES is refused (413) without buffering it.
//
// Refusals are HTTP errors whose JSON `{ code, error }` colyseus.js turns into
// ServerError(httpStatus, error): 429 "RATE_LIMITED", 413 "PAYLOAD_TOO_LARGE".

export const MATCHMAKE_BODY_LIMIT_BYTES = 16 * 1024;
const MATCHMAKE_PATH = "/matchmake";

type Listener = (request: IncomingMessage, response: ServerResponse) => void;

export type MatchmakeGuardOptions = {
  /** Every matchmake request, per client address. */
  joinLimiter: RequestHandler;
  /** Shared with the preview route: lookups of rooms that do not exist. */
  missLimiter: RequestHandler;
};

/** Must run AFTER `new Server({ transport })` attached Colyseus' listener. */
export const installMatchmakeGuard = (httpServer: HttpServer, options: MatchmakeGuardOptions): void => {
  const downstream = httpServer.listeners("request").slice(0) as Listener[];
  httpServer.removeAllListeners("request");
  const pass: Listener = (request, response) => {
    for (const listener of downstream) listener.call(httpServer, request, response);
  };

  const guard = express();
  guard.set("trust proxy", EXPRESS_TRUST_PROXY);
  guard.disable("x-powered-by");
  guard.use(options.joinLimiter);
  guard.use((request: Request, response) => {
    // OPTIONS (CORS preflight) / GET carry no body: Colyseus answers them as before
    if (request.method !== "POST") {
      pass(request, response);
      return;
    }
    const declared = Number(request.headers["content-length"]);
    if (Number.isFinite(declared) && declared > MATCHMAKE_BODY_LIMIT_BYTES) {
      tooLarge(request, response);
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let refused = false;
    request.on("data", (chunk: Buffer) => {
      if (refused) return;
      size += chunk.length;
      if (size > MATCHMAKE_BODY_LIMIT_BYTES) {
        refused = true;
        tooLarge(request, response);
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      if (refused) return;
      const body = Buffer.concat(chunks);
      const replay = (): void => pass(replayRequest(request, body), response);
      if (namesMissingRoom(body)) {
        options.missLimiter(request, response, replay);
      } else {
        replay();
      }
    });
  });

  httpServer.on("request", (request: IncomingMessage, response: ServerResponse) => {
    if ((request.url ?? "").includes(MATCHMAKE_PATH)) {
      guard(request, response);
    } else {
      pass(request, response);
    }
  });
};

const tooLarge = (request: IncomingMessage, response: ServerResponse): void => {
  if (!response.headersSent) {
    response.writeHead(413, { "Content-Type": "application/json", Connection: "close" });
    response.end(JSON.stringify({ code: 413, error: "PAYLOAD_TOO_LARGE" }));
  }
  // stop reading whatever is left of it
  response.on("finish", () => request.socket.destroy());
};

/** A join whose roomCode names no open room (a probe, or a typo). */
const namesMissingRoom = (body: Buffer): boolean => {
  try {
    const parsed: unknown = JSON.parse(body.toString("utf8"));
    const roomCode = (parsed as { roomCode?: unknown } | null)?.roomCode;
    return typeof roomCode === "string" && roomCode.trim().length > 0 && !roomRegistry().isActive(roomCode.trim());
  } catch {
    return false; // not JSON: Colyseus refuses it on its own
  }
};

/** The already-read body, offered again as the stream Colyseus reads. */
const replayRequest = (original: IncomingMessage, body: Buffer): IncomingMessage => {
  const stream = new PassThrough();
  const replay = Object.assign(stream, {
    url: original.url,
    method: original.method,
    headers: original.headers,
    socket: original.socket,
    connection: original.socket,
    httpVersion: original.httpVersion,
  });
  // Colyseus attaches its data/end listeners synchronously: write afterwards.
  queueMicrotask(() => stream.end(body));
  return replay as unknown as IncomingMessage;
};
