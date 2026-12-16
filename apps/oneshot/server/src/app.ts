import { createServer } from "node:http";
import type { Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Server, matchMaker } from "@colyseus/core";
import { WebSocketTransport } from "@colyseus/ws-transport";
import compression from "compression";
import cors from "cors";
import type { CorsOptions } from "cors";
import express from "express";
import type { Express, Request } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import helmet from "helmet";
import { RATE_LIMITED_BODY } from "@oneshot/shared";
import type { ServerConfig } from "./config/env";
import { createClientIpResolver, EXPRESS_TRUST_PROXY, parseCidrList } from "./core/clientIp";
import { installMatchmakeGuard } from "./rooms/matchmakeGuard";
import {
  getRoomSummaryByCode,
  PartyRoom,
  releaseReservedRoomCode,
  reserveAvailableRoomCode,
  serverCreateOptions,
} from "./rooms/PartyRoom";

export type OneshotServerOptions = {
  config: ServerConfig;
  /** Room creations per client address per minute. */
  createRoomLimitPerMin?: number;
  /** Room preview lookups per client address per minute. */
  summaryLimitPerMin?: number;
  /** Matchmake requests (joins, reconnects) per client address per minute. */
  joinLimitPerMin?: number;
  /** Lookups of rooms that do not exist (a join by a wrong code, or a 404
   * preview) per client address per minute — the room-code scan budget. */
  roomMissLimitPerMin?: number;
  clientDistPath?: string;
};

export type OneshotServer = {
  app: Express;
  httpServer: HttpServer;
  gameServer: Server;
  /** Resolves with the bound port (pass 0 for a free one). */
  listen(port?: number, host?: string): Promise<number>;
  /** Closes every room and the listener. Does not exit the process. */
  shutdown(): Promise<void>;
};

// Third-party origins the page may talk to. Cloudflare injects its Web
// Analytics beacon at the edge (script from static.cloudflareinsights.com,
// reports to cloudflareinsights.com); without these two the CSP blocks it and
// every page load logs a console error.
const CF_INSIGHTS_SCRIPT = "https://static.cloudflareinsights.com";
const CF_INSIGHTS_REPORT = "https://cloudflareinsights.com";

// Unhashed public files (theme art, favicons): short cache + revalidation, so
// a replaced file is picked up. Only Vite's content-hashed /assets/* may be
// cached forever.
const HASHED_ASSET_CACHE = "public, max-age=31536000, immutable";
const PUBLIC_FILE_CACHE = "public, max-age=3600, stale-while-revalidate=86400";

export const cacheControlFor = (relativePath: string): string => {
  const normalized = relativePath.split(path.sep).join("/").replace(/^\/+/, "");
  if (normalized === "index.html" || normalized.endsWith("/index.html")) {
    return "no-cache";
  }
  return normalized.startsWith("assets/") ? HASHED_ASSET_CACHE : PUBLIC_FILE_CACHE;
};

export const createOneshotServer = (options: OneshotServerOptions): OneshotServer => {
  const { config } = options;
  const app = express();
  // Behind Cloudflare → nginx/Caddy → Docker: skip our own private hops so
  // request.ip is the address that reached the reverse proxy (see clientIp.ts).
  app.set("trust proxy", EXPRESS_TRUST_PROXY);
  const clientIp = createClientIpResolver(parseCidrList(config.TRUSTED_CDN_CIDRS) ?? undefined);
  const rateKey = (request: Request): string => ipKeyGenerator(clientIp(request) || "unknown");

  const httpServer = createServer(app);
  const gameServer = new Server({
    transport: new WebSocketTransport({ server: httpServer }),
    // Colyseus' own handler shuts the whole process down on ANY uncaught
    // exception (and exits). One bad message must never end every room, so we
    // own the process signals ourselves (index.ts) and only log exceptions.
    gracefullyShutdown: false,
    greet: false,
  });

  gameServer.define("party", PartyRoom).filterBy(["roomCode"]);

  // Colyseus answers /matchmake on the raw HTTP server, ahead of Express: give
  // joins their own per-address limits and a body cap (matchmakeGuard.ts).
  const joinLimiter = rateLimit({
    windowMs: 60_000,
    max: options.joinLimitPerMin ?? 600,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: rateKey,
    message: RATE_LIMITED_BODY,
  });
  const roomMissLimiter = rateLimit({
    windowMs: 60_000,
    max: options.roomMissLimitPerMin ?? 30,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: rateKey,
    message: RATE_LIMITED_BODY,
  });
  installMatchmakeGuard(httpServer, { joinLimiter, missLimiter: roomMissLimiter });
  // Clients may only JOIN. Rooms are created by POST /api/rooms (rate limited,
  // server-chosen code); PartyRoom.onCreate refuses anything else as well.
  matchMaker.controller.exposedMethods = ["join"];

  const corsOrigin: CorsOptions["origin"] = (origin, callback) => {
    if (!origin || origin === config.PUBLIC_ORIGIN) {
      callback(null, true);
      return;
    }
    if (config.NODE_ENV !== "production" && isLocalDevOrigin(origin)) {
      callback(null, true);
      return;
    }
    callback(null, false);
  };

  // Security + transport headers. The SPA self-hosts everything (scripts,
  // styles, fonts, icons, images); the only third party is Cloudflare's
  // analytics beacon.
  // - style-src needs 'unsafe-inline' for React `style` attributes (fit scales,
  //   board coordinates); there are no inline scripts.
  // - img-src data:/blob: covers the QR code and inline SVG.
  // - connect-src adds the explicit ws(s):// form of the public origin because
  //   older Safari does not match WebSocket schemes against 'self'.
  const publicWsOrigin = config.PUBLIC_ORIGIN.replace(/^http/, "ws").replace(/\/+$/, "");
  const contentSecurityPolicy = helmet.contentSecurityPolicy({
    useDefaults: false,
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", CF_INSIGHTS_SCRIPT],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:", "blob:"],
      fontSrc: ["'self'"],
      connectSrc: ["'self'", publicWsOrigin, CF_INSIGHTS_REPORT],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
    },
  });
  app.use(helmet({ contentSecurityPolicy: false }));
  app.use((request, response, next) => {
    // the dev-only Colyseus monitor ships inline scripts; it is not mounted in production
    if (request.path.startsWith("/colyseus")) {
      next();
      return;
    }
    contentSecurityPolicy(request, response, next);
  });
  app.use(compression());
  app.use(cors({ origin: corsOrigin, credentials: true }));
  app.use(express.json());

  // Throttle room creation PER CLIENT ADDRESS so one client cannot spin up
  // unlimited rooms — and cannot use up everyone else's budget either.
  // Test servers may lift the limit (CREATE_ROOM_LIMIT_PER_MIN); production keeps 30/min.
  const createRoomLimiter = rateLimit({
    windowMs: 60_000,
    max: options.createRoomLimitPerMin ?? 30,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: rateKey,
    message: RATE_LIMITED_BODY,
  });
  // The preview answers "is this nickname a dropped seat here?" — cap probing.
  const summaryLimiter = rateLimit({
    windowMs: 60_000,
    max: options.summaryLimitPerMin ?? 240,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: rateKey,
    message: RATE_LIMITED_BODY,
  });

  app.get("/healthz", (_request, response) => {
    response.json({ ok: true, service: "oneshot", time: new Date().toISOString() });
  });

  app.post("/api/rooms", createRoomLimiter, async (_request, response, next) => {
    let roomCode: string | null = null;
    try {
      roomCode = reserveAvailableRoomCode();
      const room = await matchMaker.createRoom("party", serverCreateOptions(roomCode));
      const metadata = room.metadata as { roomCode?: string } | undefined;
      response.status(201).json({
        roomId: room.roomId,
        roomCode: metadata?.roomCode ?? roomCode,
      });
    } catch (error) {
      if (roomCode) {
        releaseReservedRoomCode(roomCode);
      }
      next(error);
    }
  });

  app.get("/api/rooms/:roomCode/summary", summaryLimiter, (request, response) => {
    const rawCode: unknown = request.params.roomCode;
    const roomCode = typeof rawCode === "string" ? rawCode.toUpperCase() : "";
    // ?nickname= (optional) asks whether that name is a resume candidate.
    const rawNickname = request.query.nickname;
    const nickname = typeof rawNickname === "string" ? rawNickname.slice(0, 64) : undefined;
    const summary = getRoomSummaryByCode(roomCode, nickname);
    if (!summary) {
      // a miss spends the same budget as a join by a wrong code (room-code scans)
      roomMissLimiter(request, response, () => {
        response.status(404).json({ code: "ROOM_NOT_FOUND", message: "방 없음" });
      });
      return;
    }
    response.json(summary);
  });

  // The Colyseus monitor exposes room internals; only mount it outside production.
  // To use it in production, put it behind auth/an allowlist before re-enabling.
  // Imported only here, so production never loads it: the route is held in
  // place by an empty router the monitor joins once its module has loaded.
  if (config.NODE_ENV !== "production") {
    const monitorRoute = express.Router();
    app.use("/colyseus", monitorRoute);
    void import("@colyseus/monitor")
      .then(({ monitor }) => void monitorRoute.use(monitor()))
      .catch((error: unknown) => console.warn("[oneshot] Colyseus monitor unavailable", error));
  }

  const clientDistPath =
    options.clientDistPath ??
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../client/dist");
  app.use(
    express.static(clientDistPath, {
      setHeaders: (response, filePath) => {
        response.setHeader("Cache-Control", cacheControlFor(path.relative(clientDistPath, filePath)));
      },
    }),
  );
  // "/_states" is the client-side state/error gallery and "/_frame" the game
  // frame preview — every SPA route the client owns must be listed here or
  // production serves "Cannot GET".
  app.get(["/", "/r/:roomCode", "/_states", "/_frame"], (_request, response) => {
    response.setHeader("Cache-Control", "no-cache");
    response.sendFile(path.join(clientDistPath, "index.html"), (error) => {
      if (error) {
        response.status(200).json({
          ok: true,
          service: "oneshot",
          message: "Client build not found. Run pnpm --filter @oneshot/client build.",
        });
      }
    });
  });

  return {
    app,
    httpServer,
    gameServer,
    listen: (port = config.SERVER_PORT, host = config.SERVER_HOST) =>
      new Promise<number>((resolve, reject) => {
        httpServer.once("error", reject);
        httpServer.listen(port, host, () => {
          httpServer.off("error", reject);
          resolve((httpServer.address() as AddressInfo).port);
        });
      }),
    shutdown: async () => {
      await gameServer.gracefullyShutdown(false);
      await new Promise<void>((resolve) => {
        httpServer.close(() => resolve());
        httpServer.closeAllConnections?.();
      });
    },
  };
};

function isLocalDevOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return false;
    }
    if (["localhost", "127.0.0.1", "0.0.0.0", "::1"].includes(url.hostname)) {
      return true;
    }
    return /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(url.hostname);
  } catch {
    return false;
  }
}
