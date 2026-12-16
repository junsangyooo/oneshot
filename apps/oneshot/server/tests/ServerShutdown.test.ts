import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "colyseus.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PartyRoomState, ServerEvent } from "@oneshot/shared";
import { CLOSE_CODES, ROOM_PROTOCOL_VERSION } from "@oneshot/shared";
import type { OneshotServer } from "../src/app";

// A file of its own: shutting a server down stops the process-wide Colyseus
// matchmaker, which every other boundary test needs (vitest runs each test
// file in its own worker).

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

let server: OneshotServer;
let base = "";
let distDir = "";

beforeAll(async () => {
  Object.assign(process.env, {
    NODE_ENV: "test",
    SERVER_HOST: "127.0.0.1",
    SERVER_PORT: "2567",
    PUBLIC_ORIGIN: "http://localhost:5173",
    ROOM_CODE_LENGTH: "4",
    ROOM_CODE_ALPHABET: "ABCDEFGHJKLMNPQRSTUVWXYZ23456789",
    SESSION_SECRET: "test-secret-value",
    EMPTY_ROOM_TTL_SECONDS: "3600",
  });
  distDir = mkdtempSync(path.join(tmpdir(), "oneshot-dist-"));
  writeFileSync(path.join(distDir, "index.html"), "<!doctype html><title>t</title>");
  const { createOneshotServer } = await import("../src/app");
  const { getServerConfig } = await import("../src/config/env");
  server = createOneshotServer({ config: getServerConfig(), clientDistPath: distDir });
  const port = await server.listen(0, "127.0.0.1");
  base = `http://127.0.0.1:${port}`;
});

afterAll(() => {
  rmSync(distDir, { recursive: true, force: true });
});

type Seen = { closed: number | null; states: PartyRoomState[]; playerId: string | null };

const seat = async (roomCode: string, nickname: string): Promise<Seen> => {
  const client = new Client(base.replace(/^http/, "ws"));
  const room = await client.join("party", { roomCode, nickname, protocol: ROOM_PROTOCOL_VERSION });
  const seen: Seen = { closed: null, states: [], playerId: null };
  room.onMessage("event", (event: ServerEvent) => {
    if (event.type === "room:state") seen.states.push(event.state);
    if (event.type === "room:joined") seen.playerId = event.result.playerId;
  });
  room.onMessage("*", () => {});
  room.onLeave((code) => {
    seen.closed = code;
  });
  room.send("hello");
  return seen;
};

describe("N1 a deploy closes every socket with serverRestart, never 4000", () => {
  it("onBeforeShutdown: every client gets CLOSE_CODES.serverRestart; nobody is broadcast as disconnected", async () => {
    const response = await fetch(`${base}/api/rooms`, { method: "POST" });
    const { roomCode } = (await response.json()) as { roomCode: string };
    const a = await seat(roomCode, "a");
    const b = await seat(roomCode, "b");
    const started = Date.now();
    while ((!a.playerId || !b.playerId || a.states.length < 2) && Date.now() - started < 4000) await sleep(10);
    const statesBefore = a.states.length;

    // was: Colyseus' default 4000 — the client's "already explained refusal",
    // so a deploy froze every open screen without a banner
    await server.shutdown();
    while ((a.closed === null || b.closed === null) && Date.now() - started < 8000) await sleep(10);
    expect(a.closed).toBe(CLOSE_CODES.serverRestart);
    expect(b.closed).toBe(CLOSE_CODES.serverRestart);
    // the stopping room told nobody that b "dropped" on the way down
    expect(
      a.states.slice(statesBefore).some((state) => state.players[b.playerId!]?.connectionStatus === "reconnecting"),
    ).toBe(false);
  });
});
