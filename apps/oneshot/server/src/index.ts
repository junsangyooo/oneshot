import "dotenv/config";

import { createOneshotServer } from "./app";
import { getServerConfig } from "./config/env";
import { installProcessGuards } from "./core/processGuards";
import { startLoopPool, stopLoopPool } from "./games/loop/loopPool";

// A handler bug must be logged, not fatal: one bad message would otherwise
// take every room on this process down with it. (Colyseus' own
// exit-on-exception handler is switched off in app.ts.)
installProcessGuards();

const config = getServerConfig();
const server = createOneshotServer({
  config,
  // Test servers lift these (e2e makes every call from 127.0.0.1); production
  // keeps the defaults.
  createRoomLimitPerMin: Number(process.env.CREATE_ROOM_LIMIT_PER_MIN) || 30,
  joinLimitPerMin: Number(process.env.JOIN_LIMIT_PER_MIN) || 600,
  roomMissLimitPerMin: Number(process.env.ROOM_MISS_LIMIT_PER_MIN) || 30,
});

void server.listen().then((port) => {
  console.log(`OneShot server listening on http://${config.SERVER_HOST}:${port}`);
  // slow loop puzzles are made ahead on a worker thread (unref'd)
  startLoopPool();
});

// We own the stop signals (docker stop → SIGTERM): close rooms, then exit.
const SHUTDOWN_TIMEOUT_MS = 8000;
let stopping = false;
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    if (stopping) {
      return;
    }
    stopping = true;
    console.log(`[process] ${signal} — shutting down`);
    const force = setTimeout(() => process.exit(0), SHUTDOWN_TIMEOUT_MS);
    force.unref();
    void Promise.all([server.shutdown(), stopLoopPool()])
      .catch((error: unknown) => console.error("[process] shutdown failed", error))
      .finally(() => process.exit(0));
  });
}
