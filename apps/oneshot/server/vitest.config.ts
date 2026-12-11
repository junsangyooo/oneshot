import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Worker threads, not forked processes: tests/ServerBoundary.test.ts boots a
    // real Colyseus server, and its @pm2/io dependency calls process.send()
    // when it finds an IPC channel — which is vitest's own channel in a fork.
    pool: "threads",
  },
});
