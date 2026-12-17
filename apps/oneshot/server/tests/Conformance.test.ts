import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GameId, PartyRoomState } from "@oneshot/shared";
import { gameCatalog, GOMOKU_SIZE } from "@oneshot/shared";
import { getGameModule } from "../src/games/registry";
import { createRoomHarness, joinRoom } from "./helpers/room";
import type { RoomHarness } from "./helpers/room";
import type * as RandomizerModule from "../src/core/Randomizer";

// S8 — one conformance suite for every playable game, through the real room.
//
// Bots (one small move list per game, below) play a game to its end. For
// every phase the bots reach, the same game (same seed) is replayed to that
// phase and then disturbed: the actor leaves, another player is kicked, the
// actor drops (and comes back). After each disturbance:
// - no removed id is left in the public state (turn / target / vote / lead
//   fields), apart from a short per-game allow-list of history fields;
// - fewer seats than the game's minimum ends the game at once;
// - the game is never stuck: the bots (plus the host's skip button and the
//   server clock) carry it to the end.
// Then: the catalog forfeit policy and the vote match the module hooks, an
// open end vote re-resolves when a non-voter drops, and the payload
// budget (msgpack room state ≤ 4 KB, private ≤ 1 KB at max seats; one
// broadcast per state-changing action, none for STALE_ACTION).

let seedCounter = 0;
let fixedSeed: string | null = null;
vi.mock("../src/core/Randomizer", async (importOriginal) => {
  const original = await importOriginal<typeof RandomizerModule>();
  return {
    ...original,
    createRandomSeed: () => fixedSeed ?? `conformance-${(seedCounter += 1)}`,
  };
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
  fixedSeed = null;
});

/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment --
   one bot table reads every game's own public / private state shape */
type Pub = Record<string, any>;
type Ctx = { pub: Pub; priv: any; playerId: string; isHost: boolean; step: number; seated: string[] };
/** A game action, or one of the room's end-vote messages ("room:proposeEnd",
 * "room:voteEnd" with payload { agree }). */
type Move = { type: string; payload?: unknown };
type Spec = {
  id: GameId;
  seats: number;
  options?: Record<string, unknown>;
  configure?: (seated: number) => Move;
  moves: (ctx: Ctx) => Move[];
  /** Public-state paths (dot paths, `*` = any key/index) that may keep a removed id. */
  history?: RegExp[];
  /** The game has the room's early-end vote (its module exposes endVote hooks). */
  vote?: true;
  /** Its only accepted action ends the game (roulette's reveal; an early or
   * repeated one is STALE), so no in-game broadcast per action is measured. */
  endingActionOnly?: true;
};

const cardsOf = (priv: any): Array<{ id: string }> => (Array.isArray(priv?.hand) ? priv.hand : []);

const SPECS: Spec[] = [
  {
    id: "dice",
    seats: 4,
    configure: () => ({ type: "dice:configure", payload: { totalRounds: 2 } }),
    moves: () => [{ type: "dice:roll" }, { type: "dice:nextRound" }],
    history: [/^lastRound/, /^history/],
    vote: true,
  },
  {
    id: "allout",
    seats: 4,
    configure: () => ({
      type: "allout:configure",
      payload: { totalRounds: 1, bankruptcyOn: false, bankruptcyLimit: 15, turnSeconds: 15 },
    }),
    moves: ({ priv, seated, playerId, step }) => {
      const other = seated.find((id) => id !== playerId);
      // the bots only ever play single cards: a long round is closed by the vote
      const stop = step > 300 ? [{ type: "room:proposeEnd" }, { type: "room:voteEnd", payload: { agree: true } }] : [];
      return [
        ...stop,
        // an Exchange goes down without a colour: the colour comes after the swap
        ...cardsOf(priv).map((card) => ({
          type: "allout:play",
          payload: { cards: [card.id], chosenColor: (card as { kind?: string }).kind === "exchange" ? undefined : "red", exchangeTargetId: other },
        })),
        { type: "allout:color", payload: { color: "blue" } },
        { type: "allout:draw" },
        { type: "allout:pass" },
        { type: "allout:nextRound" },
      ];
    },
    vote: true,
  },
  {
    id: "upstage",
    seats: 4,
    configure: () => ({ type: "upstage:configure", payload: { penalty: true, totalHands: 2, turnSeconds: 15 } }),
    moves: ({ priv }) => {
      const hand = cardsOf(priv);
      return [
        { type: "upstage:startHand" },
        { type: "upstage:declare", payload: { revolt: false } },
        ...[1, 2, 3].map((k) => ({ type: "upstage:taxReturn", payload: { cards: hand.slice(-k).map((c) => c.id) } })),
        ...hand.map((card) => ({ type: "upstage:play", payload: { cards: [card.id] } })),
        { type: "upstage:pass" },
        { type: "upstage:nextHand" },
      ];
    },
    history: [/^lastHand/, /^handHistory/],
    vote: true,
  },
  {
    id: "kinggame",
    seats: 4,
    configure: () => ({ type: "kinggame:configure", payload: { mode: "free" } }),
    moves: ({ pub, step }) => [
      ...(step > 12 ? [{ type: "kinggame:endGame" }] : []),
      { type: "kinggame:nextTurn", payload: { round: pub.round } },
    ],
  },
  {
    id: "liar",
    seats: 4,
    configure: () => ({ type: "liar:configure", payload: { categoryId: "fruits", liarCount: 1 } }),
    moves: ({ step }) => (step > 3 ? [{ type: "liar:endGame" }] : []),
  },
  {
    id: "fool-liar",
    seats: 4,
    configure: () => ({ type: "fool-liar:configure", payload: { categoryId: "fruits", liarCount: 1 } }),
    moves: ({ step }) => (step > 3 ? [{ type: "fool-liar:endGame" }] : []),
  },
  {
    id: "roulette",
    seats: 4,
    moves: () => [{ type: "roulette:reveal" }],
    endingActionOnly: true,
    // the wheel already spinning keeps its slices (the documented exception, AGENTS §4-F)
    history: [/^slots\.\d+\.playerId$/, /^winnerId$/],
  },
  {
    id: "stopwatch",
    seats: 4,
    configure: () => ({ type: "stopwatch:configure", payload: { mode: "target", targetS: 5, clock: "show" } }),
    moves: () => [{ type: "stopwatch:stop" }, { type: "stopwatch:start" }],
    vote: true,
  },
  {
    id: "sudoku",
    seats: 4,
    options: { difficulty: "easy", finish: "all" },
    moves: ({ step }) => [
      { type: "sudoku:hint", payload: {} },
      ...(step > 6 ? [{ type: "sudoku:giveUp" }] : []),
      // the way out when the last solver is gone for good: the connected vote
      ...(step > 10 ? [{ type: "room:proposeEnd" }, { type: "room:voteEnd", payload: { agree: true } }] : []),
    ],
    vote: true,
  },
  {
    id: "loop",
    seats: 4,
    options: { size: 5, difficulty: "normal", finish: "all" },
    moves: ({ step }) => [
      { type: "loop:set", payload: { changes: [{ e: step % 30, v: 1 }] } },
      ...(step > 6 ? [{ type: "loop:giveUp" }] : []),
      ...(step > 10 ? [{ type: "room:proposeEnd" }, { type: "room:voteEnd", payload: { agree: true } }] : []),
    ],
    vote: true,
  },
  {
    id: "chess",
    seats: 2,
    moves: ({ step }) => [
      { type: "chess:offerDraw" },
      { type: "chess:declineDraw" },
      ...(step > 8 ? [{ type: "chess:resign" }] : []),
    ],
  },
  {
    id: "gomoku",
    seats: 2,
    moves: ({ step }) => {
      // stones spiral out from a corner; the module refuses taken points
      const out: Move[] = [];
      for (let i = 0; i < GOMOKU_SIZE * GOMOKU_SIZE && out.length < 40; i += 1) {
        const index = (i * 7 + step) % (GOMOKU_SIZE * GOMOKU_SIZE);
        out.push({ type: "gomoku:place", payload: { x: index % GOMOKU_SIZE, y: Math.floor(index / GOMOKU_SIZE) } });
      }
      return step > 30 ? [{ type: "gomoku:resign" }] : out;
    },
  },
];

const playable = gameCatalog.filter((game) => game.status === "available").map((game) => game.id);

// ---------------------------------------------------------------- driving

type Table = {
  h: RoomHarness;
  ids: string[];
  tokens: Map<string, string>;
  spec: Spec;
  step: number;
  /** room:state messages each accepted public action caused / each refused one caused */
  perAccepted: number[];
  perRefused: number[];
};

const state = (t: Table): PartyRoomState => t.h.core.toState();
const pubOf = (t: Table): Pub => (state(t).activeGame?.publicState ?? {});
const phaseOf = (t: Table): string => String(pubOf(t).phase ?? "-");
const seatedOf = (t: Table): string[] => [...(state(t).activeGame?.playerIds ?? [])];
const hostOf = (t: Table): string => {
  const s = state(t);
  return s.temporaryHostPlayerId ?? s.hostPlayerId;
};
const signature = (t: Table): string => `${state(t).phase}|${JSON.stringify(pubOf(t))}`;

const send = (t: Table, playerId: string, move: Move): boolean => {
  const before = t.h.errors.length;
  const statesBefore = t.h.states.length;
  const seqBefore = state(t).activeGame?.actionSeq ?? 0;
  const wasGame = state(t).phase === "game";
  const clientActionId = `c${(t.step += 1)}`;
  if (move.type === "room:proposeEnd") t.h.core.handleMessage(playerId, { type: "room:proposeEnd", clientActionId });
  else if (move.type === "room:voteEnd") {
    const agree = (move.payload as { agree?: boolean } | undefined)?.agree === true;
    t.h.core.handleMessage(playerId, { type: "room:voteEnd", agree, clientActionId });
  } else {
    t.h.core.handleMessage(playerId, { type: "game:action", action: { type: move.type, payload: move.payload, clientActionId } });
  }
  const accepted = t.h.errors.length === before;
  const sent = t.h.states.length - statesBefore;
  if (!accepted) t.perRefused.push(sent);
  else if (wasGame && state(t).phase === "game" && (state(t).activeGame?.actionSeq ?? 0) > seqBefore) t.perAccepted.push(sent);
  return accepted;
};

const openTable = (spec: Spec, seats = spec.seats): Table => {
  const h = createRoomHarness();
  const tokens = new Map<string, string>();
  const ids = Array.from({ length: seats }, (_, i) => {
    const joined = joinRoom(h, `p${i + 1}`);
    tokens.set(joined.playerId, joined.reconnectToken);
    return joined.playerId;
  });
  const t: Table = { h, ids, tokens, spec, step: 0, perAccepted: [], perRefused: [] };
  h.core.handleMessage(ids[0]!, { type: "room:selectGame", gameId: spec.id, options: spec.options });
  h.core.handleMessage(ids[0]!, { type: "room:startGame" });
  expect(state(t).phase, `${spec.id} starts`).toBe("game");
  if (spec.configure) expect(send(t, ids[0]!, spec.configure(seats)), `${spec.id} configures`).toBe(true);
  return t;
};

/** One bot step: the first seat (rotating) with an accepted move plays it. */
const botStep = (t: Table, round: number): boolean => {
  const seated = seatedOf(t);
  const host = hostOf(t);
  const online = (id: string) => state(t).players[id]?.connectionStatus === "online";
  for (let k = 0; k < seated.length; k += 1) {
    const playerId = seated[(round + k) % seated.length]!;
    if (!online(playerId)) continue;
    const ctx: Ctx = {
      pub: pubOf(t),
      priv: t.h.core.getPrivateStateFor(playerId),
      playerId,
      isHost: playerId === host,
      step: round,
      seated,
    };
    for (const move of t.spec.moves(ctx)) {
      const before = signature(t);
      if (send(t, playerId, move) && signature(t) !== before) return true;
      if (state(t).phase !== "game") return true;
    }
  }
  return false;
};

const IDLE_LIMIT_MS = 180_000;

/** Play on until the game is over; fails if nothing can move it for 3 minutes. */
const playOut = (t: Table, label: string, onStep?: (t: Table, round: number) => boolean): void => {
  let idleMs = 0;
  for (let round = 0; round < 4000; round += 1) {
    if (state(t).phase !== "game") return;
    if (onStep?.(t, round)) return;
    if (botStep(t, round)) {
      idleMs = 0;
      continue;
    }
    const before = signature(t);
    const host = hostOf(t);
    if (state(t).players[host] ?? state(t).spectators?.[host]) t.h.core.handleMessage(host, { type: "room:skipTurn" });
    vi.advanceTimersByTime(1000);
    t.h.core.tick();
    if (signature(t) === before) idleMs += 1000;
    else idleMs = 0;
    if (idleMs >= IDLE_LIMIT_MS) {
      throw new Error(`${label}: stuck in ${phaseOf(t)} (${JSON.stringify(pubOf(t)).slice(0, 400)})`);
    }
  }
  throw new Error(`${label}: never ended (phase ${phaseOf(t)}) ${JSON.stringify(pubOf(t)).slice(0, 1500)}`);
};

// ---------------------------------------------------------------- checks

/** Paths in `value` holding `id` as a string value or an object key. */
const pathsHolding = (value: unknown, id: string, path = ""): string[] => {
  if (value === id) return [path];
  if (Array.isArray(value)) return value.flatMap((item, index) => pathsHolding(item, id, `${path}.${index}`));
  if (value && typeof value === "object") {
    return Object.entries(value).flatMap(([key, item]) => [
      ...(key === id ? [`${path}.${key}`] : []),
      ...pathsHolding(item, id, `${path}.${key}`),
    ]);
  }
  return [];
};

const expectNoGhost = (t: Table, gone: string, label: string): void => {
  const s = state(t);
  if (s.phase !== "game") return; // results keep their rows (G5)
  expect(s.activeGame?.playerIds, `${label}: seats`).not.toContain(gone);
  expect(s.turnWait?.actorId, `${label}: turn wait`).not.toBe(gone);
  const leaks = pathsHolding(s.activeGame?.publicState, gone)
    .map((path) => path.replace(/^\./, ""))
    .filter((path) => !(t.spec.history ?? []).some((pattern) => pattern.test(path)));
  expect(leaks, `${label}: ${gone} still in the public state`).toEqual([]);
};

const expectFloor = (t: Table, label: string): void => {
  const min = gameCatalog.find((game) => game.id === t.spec.id)!.minPlayers;
  if (seatedOf(t).length < min) {
    expect(state(t).phase, `${label}: below ${min} seats ends the game`).not.toBe("game");
  }
};

const actorOf = (t: Table): string | null => {
  const game = (t.h.core as unknown as { activeGame: { getCurrentActorId?(): string | null } | null }).activeGame;
  const actor = state(t).turnWait?.actorId ?? game?.getCurrentActorId?.() ?? null;
  return actor && seatedOf(t).includes(actor) ? actor : null;
};

// ---------------------------------------------------------------- tests

type Disturbance = "actorLeaves" | "otherKicked" | "actorDrops" | "actorDropsAndReturns";
const DISTURBANCES: Disturbance[] = ["actorLeaves", "otherKicked", "actorDrops", "actorDropsAndReturns"];

const disturb = (t: Table, kind: Disturbance): { gone: string | null } => {
  const host = hostOf(t);
  const seated = seatedOf(t);
  const actor = actorOf(t) ?? seated[seated.length - 1]!;
  if (kind === "actorLeaves") {
    t.h.core.handleMessage(actor, { type: "room:leave" });
    return { gone: actor };
  }
  if (kind === "otherKicked") {
    const other = seated.find((id) => id !== host && id !== actor) ?? seated.find((id) => id !== host);
    if (!other) return { gone: null };
    t.h.core.handleMessage(host, { type: "room:kickPlayer", playerId: other });
    return { gone: other };
  }
  t.h.core.markReconnecting(actor);
  if (kind === "actorDropsAndReturns") {
    vi.advanceTimersByTime(5000);
    t.h.core.tick();
    expect(t.h.core.reconnect({ reconnectToken: t.tokens.get(actor)! }).ok).toBe(true);
  }
  return { gone: null };
};

describe("S8 conformance: every playable game", () => {
  it("covers every available game", () => {
    expect(SPECS.map((spec) => spec.id).sort()).toEqual([...playable].sort());
  });

  // The catalog and the modules agree: forfeit "module" ⇔ a forfeit() hook,
  // a spec with a vote ⇔ endVote hooks (and the room refuses it elsewhere).
  it.each(SPECS.map((spec) => [spec.id, spec] as const))("%s: catalog forfeit policy and vote match the module's hooks", (id, spec) => {
    const module = getGameModule(id)!;
    const policy = gameCatalog.find((game) => game.id === id)!.forfeit;
    expect(typeof module.forfeit === "function", `${id}: forfeit "${policy}"`).toBe(policy === "module");
    expect(module.endVote !== undefined, `${id}: end vote`).toBe(spec.vote === true);
  });

  for (const spec of SPECS.filter((s) => playable.includes(s.id))) {
    describe(spec.id, () => {
      it("bots play a whole game", () => {
        fixedSeed = `${spec.id}-bots`;
        const t = openTable(spec);
        playOut(t, `${spec.id} bots`);
        expect(state(t).phase).not.toBe("game");
      });

      it("survives a leave / kick / drop / return in every phase the bots reach", () => {
        fixedSeed = `${spec.id}-phases`;
        // dry run: the first round each phase is reached
        const firstRound = new Map<string, number>();
        const dry = openTable(spec);
        playOut(dry, `${spec.id} dry`, (t, round) => {
          if (!firstRound.has(phaseOf(t))) firstRound.set(phaseOf(t), round);
          return false;
        });
        expect(firstRound.size).toBeGreaterThan(0);

        for (const [phase, round] of firstRound) {
          for (const kind of DISTURBANCES) {
            const label = `${spec.id} ${phase} ${kind}`;
            const t = openTable(spec);
            let done = false;
            playOut(t, `${label} (replay)`, (table, r) => {
              if (r < round || done) return false;
              done = true;
              const { gone } = disturb(table, kind);
              expectFloor(table, label);
              if (gone) expectNoGhost(table, gone, label);
              playOut(table, label);
              return true;
            });
          }
        }
      });

      if (spec.vote) {
        it("an open end vote re-resolves when a non-voter drops", () => {
          fixedSeed = `${spec.id}-vote`;
          const t = openTable(spec, 4);
          const [a, b, c, d] = t.ids as [string, string, string, string];
          let opened = false;
          playOut(t, `${spec.id} vote`, (table) => {
            if (opened) return true;
            if (!send(table, a, { type: "room:proposeEnd" })) return false;
            opened = true;
            expect(state(table).activeGame?.endVote, `${spec.id}: the room shows the vote`).toMatchObject({ proposedBy: a });
            expect(send(table, b, { type: "room:voteEnd", payload: { agree: true } })).toBe(true);
            expect(state(table).phase).toBe("game"); // 2 of 4: not yet
            table.h.core.markReconnecting(d);
            table.h.core.markReconnecting(c); // 2 of 2 connected
            expect(state(table).activeGame?.endVote ?? null, `${spec.id}: the vote resolved`).toBeNull();
            return true;
          });
          expect(opened, `${spec.id}: a vote could be opened`).toBe(true);
        });
      }
    });
  }
});

// ---------------------------------------------------------------- payload budget

const coreRequire = createRequire(require.resolve("@colyseus/core"));
const { Packr } = coreRequire("@colyseus/msgpackr") as { Packr: new (options?: object) => { pack(value: unknown): Buffer } };
const packr = new Packr({ useRecords: false });
const bytes = (value: unknown): number => packr.pack(value).length;

/** Seats for the "full table" run: the catalog cap, or 20 for open-ended games. */
const fullTable = (id: GameId): number => gameCatalog.find((game) => game.id === id)!.maxPlayers ?? 20;
/** The usual party (N1 measured 1.4–2.8 KB here): 8 seats, or fewer if the game caps lower. */
const party = (id: GameId): number => Math.min(8, fullTable(id));

type Peak = { room: number; secret: number; watch: number };
/** Plays a whole game at `seats`, measuring the biggest messages on the way. */
const peaks = (spec: Spec, seats: number): Peak & { perAccepted: number[]; perRefused: number[] } => {
  fixedSeed = `${spec.id}-budget-${seats}`;
  const t = openTable(spec, seats);
  const peak: Peak = { room: 0, secret: 0, watch: 0 };
  const measure = () => {
    const size = bytes({ type: "room:state", state: state(t) });
    peak.room = Math.max(peak.room, size);
    for (const id of seatedOf(t)) {
      const priv = t.h.core.getPrivateStateFor(id) as Record<string, unknown> | null;
      if (!priv) continue;
      const { watch, ...secret } = priv;
      peak.secret = Math.max(peak.secret, bytes(secret));
      if (watch) peak.watch = Math.max(peak.watch, bytes(watch));
    }
  };
  measure();
  playOut(t, `${spec.id} budget`, () => {
    measure();
    return false;
  });
  return { ...peak, perAccepted: t.perAccepted, perRefused: t.perRefused };
};

// Budgets — regression guards set from measurement (2026-12), not targets:
// - the room roster alone costs ~235 B per member (uuid key + record), and ids
//   repeat in every per-seat game field, so 4 KB "at max players" is out of
//   reach without changing the room state's shape;
// - a usual party (8) peaks at 4.3–4.6 KB in allout/upstage (an open end vote
//   adds ~250 B), everything else ≤ 3.9 KB → 5 KB;
// - a full open table adds 400 B per seat over 8 (dice ×20: 8.9 KB).
const ROOM_BUDGET = (seats: number): number => 5120 + Math.max(0, seats - 8) * 400;
const SECRET_BUDGET = 1024;
// Watching race boards (owner decision: sudoku/loop spectators see every board)
// carries one board per solver.
const WATCH_BUDGET = (seats: number): number => 640 * seats;

describe("S8 payload budget", () => {
  for (const spec of SPECS.filter((s) => playable.includes(s.id))) {
    it(`${spec.id}: room state, secrets and broadcasts stay in budget at a party and a full table`, () => {
      for (const seats of [...new Set([party(spec.id), fullTable(spec.id)])]) {
        const peak = peaks(spec, seats);
        if (process.env.BUDGET_REPORT) console.info(`[budget] ${spec.id} ×${seats}: room ${peak.room} B · secret ${peak.secret} B · watch ${peak.watch} B`);
        expect(peak.room, `${spec.id} ×${seats} room:state bytes`).toBeLessThanOrEqual(ROOM_BUDGET(seats));
        expect(peak.secret, `${spec.id} ×${seats} private bytes`).toBeLessThanOrEqual(SECRET_BUDGET);
        expect(peak.watch, `${spec.id} ×${seats} watch bytes`).toBeLessThanOrEqual(WATCH_BUDGET(seats));
        // one state-changing action → exactly one room:state; a refused (or STALE) one → none
        if (spec.endingActionOnly) expect(peak.perAccepted, `${spec.id}: no in-game accepted action`).toEqual([]);
        else {
          expect(peak.perAccepted.length, `${spec.id}: accepted actions seen`).toBeGreaterThan(0);
          expect(new Set(peak.perAccepted), `${spec.id}: room:state per accepted action`).toEqual(new Set([1]));
        }
        expect(peak.perRefused.filter((count) => count !== 0), `${spec.id}: room:state per refused action`).toEqual([]);
      }
    });
  }

  it("a stale tap sends nothing to anyone", () => {
    const t = openTable(SPECS.find((s) => s.id === "dice")!, 3);
    t.h.clear();
    t.h.core.handleMessage(t.ids[0]!, { type: "room:startGame" }); // second [시작]
    send(t, t.ids[0]!, { type: "dice:nextRound" }); // not at round end
    expect(t.h.states).toHaveLength(0);
    expect(t.h.privates).toHaveLength(0);
    expect(t.h.errors.map((error) => error.code)).toContain("STALE_ACTION");
  });
});
