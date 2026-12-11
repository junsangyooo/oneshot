import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "colyseus.js";
import type { Room } from "colyseus.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ClientToServerMessage, JoinResult, PartyRoomState, ServerEvent } from "@oneshot/shared";
import { CLOSE_CODES, gameCatalog, ROOM_PROTOCOL_VERSION } from "@oneshot/shared";
import type { OneshotServer } from "../src/app";
import { HELLO_BURST } from "../src/rooms/MessageRateLimiter";

// The real thing: an actual Colyseus server on a real port, driven by real
// colyseus.js sockets. These are the regressions a fake emitter cannot catch —
// the crash, the zombie tab and the room-creation holes all live in the glue
// between the socket and PartyRoomCore. Based on the QA repro scripts
// (adv-channel-proto-crash, core-dup-token, adv-client-create, adv-nocode-join,
// adv-hello-flood).

const CREATE_LIMIT = 3;
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

let server: OneshotServer;
let base = "";
let distDir = "";
const uncaught: unknown[] = [];
const onUncaught = (error: unknown): void => {
  uncaught.push(error);
};
const rateLimitComplaints: string[] = [];
const realConsoleError = console.error;
const realConsoleWarn = console.warn;
const watchLog =
  (real: typeof console.error) =>
  (...args: unknown[]): void => {
    const text = args.map((arg) => (arg instanceof Error ? `${arg.name} ${arg.message}` : String(arg))).join(" ");
    if (/ERR_ERL_|ValidationError/.test(text)) rateLimitComplaints.push(text);
    real(...args);
  };
let exceptionListenersBefore = 0;
let exceptionListenersAfter = 0;

class Bot {
  readonly events: ServerEvent[] = [];
  state: PartyRoomState | null = null;
  joined: JoinResult | null = null;
  closed: number | null = null;
  room!: Room;
  private readonly client = new Client(base.replace(/^http/, "ws"));

  async join(options: Record<string, unknown>): Promise<this> {
    this.room = await this.client.join("party", options);
    this.room.onMessage("event", (event: ServerEvent) => {
      this.events.push(event);
      if (event.type === "room:state") this.state = event.state;
      if (event.type === "room:joined") this.joined = event.result;
    });
    this.room.onMessage("*", () => {});
    this.room.onLeave((code) => {
      this.closed = code;
    });
    this.room.onError(() => {});
    this.room.send("hello");
    await this.until(() => this.joined !== null && this.state !== null, "joined");
    return this;
  }

  get playerId(): string {
    return this.joined!.playerId;
  }

  send(message: ClientToServerMessage): void {
    this.room.send("message", message);
  }

  /** A frame exactly as given — no protocol framing at all. */
  bytes(frame: number[]): void {
    (this.room.connection as unknown as { send(data: Uint8Array): void }).send(new Uint8Array(frame));
  }

  drop(): void {
    this.room.connection.close();
  }

  errorCodes(): string[] {
    return this.events.flatMap((event) => (event.type === "error" ? [event.code] : []));
  }

  async until(predicate: () => boolean, label: string, ms = 4000): Promise<void> {
    const started = Date.now();
    while (Date.now() - started < ms) {
      if (predicate()) return;
      await sleep(10);
    }
    throw new Error(`timeout waiting for ${label}`);
  }
}

let ipCounter = 0;
/** Each caller is its own client address (the limiter is per address). */
const freshIp = (): string => {
  ipCounter += 1;
  return `198.51.100.${ipCounter}`;
};

const createRoom = async (headers: Record<string, string> = { "x-forwarded-for": freshIp() }) =>
  fetch(`${base}/api/rooms`, { method: "POST", headers });

const newRoomCode = async (): Promise<string> => {
  const response = await createRoom();
  expect(response.status).toBe(201);
  return ((await response.json()) as { roomCode: string }).roomCode;
};

const alive = async (): Promise<boolean> => {
  try {
    return (await fetch(`${base}/healthz`, { signal: AbortSignal.timeout(2000) })).ok;
  } catch {
    return false;
  }
};

const summaryStatus = async (roomCode: string): Promise<number> =>
  (await fetch(`${base}/api/rooms/${encodeURIComponent(roomCode)}/summary`)).status;

beforeAll(async () => {
  Object.assign(process.env, {
    NODE_ENV: "test",
    SERVER_HOST: "127.0.0.1",
    SERVER_PORT: "2567",
    PUBLIC_ORIGIN: "http://localhost:5173",
    ROOM_CODE_LENGTH: "4",
    ROOM_CODE_ALPHABET: "ABCDEFGHJKLMNPQRSTUVWXYZ23456789",
    SESSION_SECRET: "test-secret-value",
    COLYSEUS_RECONNECT_WINDOW_SECONDS: "86400",
    EMPTY_ROOM_TTL_SECONDS: "3600",
  });
  console.error = watchLog(realConsoleError);
  console.warn = watchLog(realConsoleWarn);
  distDir = mkdtempSync(path.join(tmpdir(), "oneshot-dist-"));
  mkdirSync(path.join(distDir, "assets"));
  mkdirSync(path.join(distDir, "themes", "pop", "avatars"), { recursive: true });
  writeFileSync(path.join(distDir, "index.html"), "<!doctype html><title>t</title>");
  writeFileSync(path.join(distDir, "assets", "index-abc123.js"), "export {};");
  writeFileSync(path.join(distDir, "themes", "pop", "avatars", "01.webp"), "x");
  writeFileSync(path.join(distDir, "favicon.svg"), "<svg/>");

  const { createOneshotServer } = await import("../src/app");
  const { getServerConfig } = await import("../src/config/env");
  exceptionListenersBefore = process.listenerCount("uncaughtException");
  server = createOneshotServer({
    config: getServerConfig(),
    createRoomLimitPerMin: CREATE_LIMIT,
    clientDistPath: distDir,
  });
  exceptionListenersAfter = process.listenerCount("uncaughtException");
  process.on("uncaughtException", onUncaught);
  const port = await server.listen(0, "127.0.0.1");
  base = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  process.off("uncaughtException", onUncaught);
  console.error = realConsoleError;
  console.warn = realConsoleWarn;
  await server.shutdown();
  rmSync(distDir, { recursive: true, force: true });
});

describe("#1 a client message can never end the process", () => {
  it("Colyseus' exit-on-uncaughtException handler is not installed", () => {
    // Colyseus registers a process-wide uncaughtException listener that shuts
    // the server down and exits. With it gone, an exception is only logged.
    expect(exceptionListenersAfter).toBe(exceptionListenersBefore);
  });

  it("survives a message on every Object.prototype-named channel (was: process exit)", async () => {
    const code = await newRoomCode();
    const control = await new Bot().join({ roomCode: code, nickname: "control" });

    const channels: Array<string | number> = [
      "__proto__",
      "constructor",
      "toString",
      "valueOf",
      "hasOwnProperty",
      "isPrototypeOf",
      "propertyIsEnumerable",
      "toLocaleString",
      "__defineGetter__",
      "__defineSetter__",
      "__lookupGetter__",
      "__lookupSetter__",
      "__no_message_handler",
      "*",
      "",
      "prototype",
      "callback",
      "validate",
      "x".repeat(900),
      0,
      1,
      255,
      65536,
      "message",
      "hello",
      "event",
    ];
    const payloads: unknown[] = [
      undefined,
      null,
      {},
      [],
      0,
      "text",
      true,
      { type: "game:action" },
      { type: "room:sitOut", sitOut: true, playerId: "__proto__" },
      { type: "room:kickPlayer", playerId: "constructor" },
      JSON.parse('{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}}}'),
      { type: "game:action", action: { type: "__proto__", clientActionId: "a", payload: { __proto__: null } } },
      Array.from({ length: 200 }, (_, index) => index),
      "y".repeat(2000),
    ];
    // One socket per channel, so a channel that costs the sender its
    // connection cannot hide the ones after it.
    const closedBy: string[] = [];
    for (const channel of channels) {
      const bot = await new Bot().join({ roomCode: code, nickname: "f" });
      for (const payload of payloads) {
        bot.room.send(channel, payload);
      }
      bot.send({ type: "room:updateNickname", nickname: "fuzzed" });
      try {
        await control.until(
          () => control.state?.players[bot.playerId]?.nickname.startsWith("fuzzed") === true,
          "fuzzer acts",
          700,
        );
      } catch {
        closedBy.push(String(channel).slice(0, 20));
      }
      bot.drop();
    }
    // Unknown channels are ignored — the sender keeps its socket and plays on.
    // (An over-long channel name is undecodable and only costs the sender.)
    expect(closedBy.filter((channel) => !channel.startsWith("xxxx"))).toEqual([]);
    // A frame over the transport's payload cap only costs the sender its socket.
    const big = await new Bot().join({ roomCode: code, nickname: "big" });
    big.room.send("__proto__", "z".repeat(200_000));
    await big.until(() => big.closed !== null, "oversized frame closes the sender");

    expect(await alive()).toBe(true);
    expect(uncaught).toEqual([]);
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
    // …and the room still works for everyone else.
    control.send({ type: "room:updateNickname", nickname: "still-here" });
    await control.until(() => control.state?.players[control.playerId]?.nickname === "still-here", "rename");
    expect(await summaryStatus(code)).toBe(200);
  }, 30_000);

  it("survives raw garbage frames (truncated, unknown opcodes, broken msgpack)", async () => {
    const code = await newRoomCode();
    const control = await new Bot().join({ roomCode: code, nickname: "control" });
    const ROOM_DATA = 13;
    const ROOM_DATA_BYTES = 17;
    const frames: number[][] = [
      [],
      [ROOM_DATA],
      [ROOM_DATA, 0xd9], // str8 header with no length
      [ROOM_DATA, 0xd9, 200, 0x61], // string longer than the frame
      [ROOM_DATA, 0xa9, ...Buffer.from("__proto__")],
      [ROOM_DATA, 0xa9, ...Buffer.from("__proto__"), 0xc1], // 0xc1 is never valid msgpack
      [ROOM_DATA, 0xa7, ...Buffer.from("message"), 0xdf, 0xff, 0xff, 0xff, 0xff], // map32 with a huge count
      [ROOM_DATA, 0xa7, ...Buffer.from("message"), 0x81],
      [ROOM_DATA_BYTES],
      [ROOM_DATA_BYTES, 0xab, ...Buffer.from("constructor"), 1, 2, 3],
      [ROOM_DATA, 0xcb, 0, 0, 0], // truncated float64 channel
      ...Array.from({ length: 256 }, (_, opcode) => [opcode, 0xa8, ...Buffer.from("toString"), 0x80]),
    ];
    // Some opcodes legitimately end the connection, so use one socket each.
    const fuzzers = await Promise.all(
      [0, 1, 2, 3].map((index) => new Bot().join({ roomCode: code, nickname: `fuzz${index}` })),
    );
    frames.forEach((frame, index) => {
      const fuzzer = fuzzers[index % fuzzers.length]!;
      try {
        fuzzer.bytes(frame);
      } catch {
        // that socket was already closed by an earlier frame
      }
    });
    await sleep(400);

    expect(await alive()).toBe(true);
    expect(uncaught).toEqual([]);
    control.send({ type: "room:updateNickname", nickname: "ok" });
    await control.until(() => control.state?.players[control.playerId]?.nickname === "ok", "rename");
  });
});

describe("#2 one live connection per seat (second tab)", () => {
  it("a second socket with the same token closes the first as taken over", async () => {
    const code = await newRoomCode();
    const host = await new Bot().join({ roomCode: code, nickname: "host" });
    const first = await new Bot().join({ roomCode: code, nickname: "alice" });
    const token = first.joined!.reconnectToken;

    const second = await new Bot().join({ roomCode: code, reconnectToken: token });
    expect(second.playerId).toBe(first.playerId);

    // was: the first socket stayed open, got no event, and was ignored forever
    await first.until(() => first.closed !== null, "first tab closed");
    expect(first.closed).toBe(CLOSE_CODES.takenOver);
    expect(first.events.some((event) => event.type === "room:takenOver")).toBe(true);
    expect(first.errorCodes()).toContain("SEAT_TAKEN_OVER");

    // the seat never looked disconnected to anyone, and the new tab plays it
    expect(host.events.every((event) =>
      event.type !== "room:state" || event.state.players[first.playerId]?.connectionStatus !== "reconnecting",
    )).toBe(true);
    second.send({ type: "room:updateNickname", nickname: "alice-tab2" });
    await host.until(() => host.state?.players[first.playerId]?.nickname === "alice-tab2", "tab 2 acts");

    // closing the second tab frees the seat; the token still gets it back
    second.drop();
    await host.until(() => host.state?.players[first.playerId]?.connectionStatus === "reconnecting", "dropped");
    const third = await new Bot().join({ roomCode: code, reconnectToken: token });
    await host.until(() => host.state?.players[first.playerId]?.connectionStatus === "online", "back");
    expect(third.playerId).toBe(first.playerId);
  });
});

describe("#8 #9 rooms only exist through POST /api/rooms, and are joined by code", () => {
  it("refuses to create a room over the WebSocket matchmaker", async () => {
    const client = new Client(base.replace(/^http/, "ws"));
    for (const code of ["QZEW59OM", "abcd", "__proto__", "ZZZZ"]) {
      await expect(client.create("party", { roomCode: code, nickname: "qa" })).rejects.toBeTruthy();
      await expect(client.joinOrCreate("party", { roomCode: code, nickname: "qa" })).rejects.toBeTruthy();
      expect(await summaryStatus(code)).toBe(404);
    }
    for (const method of ["create", "joinOrCreate", "joinById", "reconnect"]) {
      const response = await fetch(`${base}/matchmake/${method}/party`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ roomCode: "HACK", nickname: "qa" }),
      });
      const body = (await response.json()) as { error?: string; room?: unknown };
      expect(body.room).toBeUndefined();
      expect(body.error).toBeTruthy();
    }
    expect(await summaryStatus("HACK")).toBe(404);
  });

  it("refuses a join that names no room (was: seated in somebody else's room)", async () => {
    const code = await newRoomCode();
    const host = await new Bot().join({ roomCode: code, nickname: "host" });
    const client = new Client(base.replace(/^http/, "ws"));
    await expect(client.join("party", { nickname: "intruder" })).rejects.toBeTruthy();
    await expect(client.join("party", { roomCode: "", nickname: "intruder" })).rejects.toBeTruthy();
    await expect(client.join("party", { roomCode: 7, nickname: "intruder" })).rejects.toBeTruthy();
    await sleep(150);
    expect(Object.keys(host.state!.players)).toEqual([host.playerId]);
  });

  it("still lets a normal client create by HTTP and join by code", async () => {
    const code = await newRoomCode();
    expect(code).toMatch(/^[A-Z2-9]{4}$/);
    const guest = await new Bot().join({ roomCode: code.toLowerCase().toUpperCase(), nickname: "guest" });
    expect(guest.state!.roomCode).toBe(code);
  });
});

describe("#10 hello is budgeted", () => {
  it("answers a flood of hellos with a handful of snapshots, not one each", async () => {
    const code = await newRoomCode();
    const bot = await new Bot().join({ roomCode: code, nickname: "flood" });
    const before = bot.events.filter((event) => event.type === "room:state").length;
    for (let index = 0; index < 500; index += 1) {
      bot.room.send("hello");
    }
    await sleep(400);
    const answered = bot.events.filter((event) => event.type === "room:state").length - before;
    expect(answered).toBeLessThanOrEqual(HELLO_BURST + 1);
    expect(await alive()).toBe(true);
  });
});

describe("#7 the room-creation limit is per client, behind Cloudflare → proxy → Docker", () => {
  const viaCloudflare = (clientIp: string): Record<string, string> => ({
    // what nginx forwards: the chain Cloudflare sent + the edge that connected
    "x-forwarded-for": `${clientIp}, 173.245.48.5`,
    "cf-connecting-ip": clientIp,
  });

  it("one visitor using up their budget does not block another", async () => {
    for (let index = 0; index < CREATE_LIMIT; index += 1) {
      expect((await createRoom(viaCloudflare("203.0.113.10"))).status).toBe(201);
    }
    const blocked = await createRoom(viaCloudflare("203.0.113.10"));
    expect(blocked.status).toBe(429);
    expect(((await blocked.json()) as { code: string }).code).toBe("RATE_LIMITED");
    // was: every visitor shared the Docker gateway's bucket → 429 here too
    expect((await createRoom(viaCloudflare("203.0.113.11"))).status).toBe(201);
    expect((await createRoom(viaCloudflare("2001:db8:1::7"))).status).toBe(201);
  });

  it("CF-Connecting-IP from a caller that is not Cloudflare buys no extra budget", async () => {
    const statuses: number[] = [];
    for (let index = 0; index < CREATE_LIMIT + 2; index += 1) {
      const response = await createRoom({
        "x-forwarded-for": "203.0.113.99", // connected to the proxy directly
        "cf-connecting-ip": `198.18.0.${index}`, // …and lies about who it is
      });
      statuses.push(response.status);
    }
    expect(statuses).toEqual([201, 201, 201, 429, 429]);
  });

  it("express-rate-limit has nothing to complain about (no ERR_ERL_* in the log)", () => {
    // was: ERR_ERL_UNEXPECTED_X_FORWARDED_FOR on the first proxied request
    expect(rateLimitComplaints).toEqual([]);
  });

  it("a forged X-Forwarded-For prefix does not move the key", async () => {
    const statuses: number[] = [];
    for (let index = 0; index < CREATE_LIMIT + 1; index += 1) {
      const response = await createRoom({ "x-forwarded-for": `10.9.9.${index}, 198.18.5.${index}, 203.0.113.77` });
      statuses.push(response.status);
    }
    expect(statuses).toEqual([201, 201, 201, 429]);
  });
});

describe("perf: catalog off the wire, cache headers, CSP", () => {
  it("sends the game catalog only to clients that predate protocol 2", async () => {
    const code = await newRoomCode();
    const legacy = await new Bot().join({ roomCode: code, nickname: "old" });
    const current = await new Bot().join({ roomCode: code, nickname: "new", protocol: ROOM_PROTOCOL_VERSION });
    legacy.send({ type: "room:updateNickname", nickname: "old2" });
    await current.until(() => current.state?.players[legacy.playerId]?.nickname === "old2", "broadcast");
    await legacy.until(() => legacy.state?.players[legacy.playerId]?.nickname === "old2", "broadcast");

    const states = (bot: Bot): PartyRoomState[] =>
      bot.events.flatMap((event) => (event.type === "room:state" ? [event.state] : []));
    expect(states(current).length).toBeGreaterThan(1);
    expect(states(current).every((state) => state.catalog === undefined)).toBe(true);
    expect(states(legacy).every((state) => state.catalog?.length === gameCatalog.length)).toBe(true);
  });

  it("caches only content-hashed /assets/* forever", async () => {
    const cache = async (url: string): Promise<string | null> =>
      (await fetch(`${base}${url}`)).headers.get("cache-control");
    expect(await cache("/assets/index-abc123.js")).toBe("public, max-age=31536000, immutable");
    // was: a year + immutable for files whose name never changes
    expect(await cache("/themes/pop/avatars/01.webp")).toBe("public, max-age=3600, stale-while-revalidate=86400");
    expect(await cache("/favicon.svg")).not.toContain("immutable");
    expect(await cache("/")).toBe("no-cache");
    expect(await cache("/index.html")).toBe("no-cache");
    expect(await cache("/r/ABCD")).toBe("no-cache");
  });

  it("lets the Cloudflare analytics beacon through the CSP, and nothing else", async () => {
    const csp = (await fetch(`${base}/`)).headers.get("content-security-policy") ?? "";
    expect(csp).toContain("script-src 'self' https://static.cloudflareinsights.com");
    expect(csp).toMatch(/connect-src 'self' ws:\/\/localhost:5173 https:\/\/cloudflareinsights\.com/);
    expect(csp).not.toContain("'unsafe-eval'");
    expect(csp).not.toMatch(/script-src[^;]*'unsafe-inline'/);
  });
});

describe("#1 the process owns its own stop signals", () => {
  it("the real entrypoint serves, then exits cleanly on SIGTERM (docker stop)", async () => {
    const { spawn } = await import("node:child_process");
    const { createServer } = await import("node:net");
    const port = await new Promise<number>((resolve) => {
      const probe = createServer();
      probe.listen(0, "127.0.0.1", () => {
        const free = (probe.address() as { port: number }).port;
        probe.close(() => resolve(free));
      });
    });
    const child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
      cwd: path.resolve(__dirname, ".."),
      env: { ...process.env, SERVER_PORT: String(port), SERVER_HOST: "127.0.0.1", NODE_ENV: "production" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
    const exited = new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code)));
    try {
      const started = Date.now();
      while (!output.includes("listening") && Date.now() - started < 15_000) {
        await sleep(50);
      }
      expect(output).toContain("listening");
      expect((await fetch(`http://127.0.0.1:${port}/healthz`)).ok).toBe(true);

      child.kill("SIGTERM");
      const code = await Promise.race([exited, sleep(6000).then(() => "timeout" as const)]);
      expect(code).toBe(0);
      expect(output).toContain("SIGTERM");
    } finally {
      child.kill("SIGKILL");
    }
  }, 30_000);
});
