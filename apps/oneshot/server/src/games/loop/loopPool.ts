import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { Worker } from "node:worker_threads";
import type { LoopDifficulty } from "@oneshot/shared";
import type { GeneratedLoop } from "./loopGenerator";

// Puzzles made ahead of time, off the event loop, for the sizes whose
// generation is slow enough to stall every room on this process (10×10 hard:
// 60–400 ms, 7×7 hard up to ~40 ms; the rest stay under 10 ms and are made
// in start()). One worker thread fills POOL_DEPTH puzzles per kind, one job at
// a time, and refills after each take.
//
// A pooled puzzle carries its seed: the module records it, so the board is
// still exactly generateLoop(seed, n, difficulty). Empty pool (server just
// booted, a burst of games, tests, worker gone) → start() generates in place
// as before. The worker is unref'd: it never keeps the process alive.

export type PooledLoop = { seed: string; puzzle: GeneratedLoop };

/** Kinds worth pre-generating (measured > 40 ms at the tail). */
export const POOLED_KINDS: ReadonlyArray<{ n: number; difficulty: LoopDifficulty }> = [
  { n: 10, difficulty: "hard" },
  { n: 7, difficulty: "hard" },
];
const POOL_DEPTH = 2;

const keyOf = (n: number, difficulty: LoopDifficulty): string => `${n}:${difficulty}`;
const ready = new Map<string, PooledLoop[]>();
let worker: Worker | null = null;
let working = false;

/** A ready puzzle of this kind, or null (the caller generates in place). */
export const takePooledLoop = (n: number, difficulty: LoopDifficulty): PooledLoop | null => {
  const item = ready.get(keyOf(n, difficulty))?.shift() ?? null;
  if (item) refill();
  return item;
};

/** Puts a puzzle in the pool (the worker's answers; tests). */
export const putPooledLoop = (item: PooledLoop): void => {
  const key = keyOf(item.puzzle.n, item.puzzle.difficulty);
  const list = ready.get(key) ?? [];
  list.push(item);
  ready.set(key, list);
};

/** Empties the pool (tests). */
export const clearLoopPool = (): void => ready.clear();

const nextJob = (): { seed: string; n: number; difficulty: LoopDifficulty } | null => {
  for (const kind of POOLED_KINDS) {
    if ((ready.get(keyOf(kind.n, kind.difficulty))?.length ?? 0) < POOL_DEPTH) {
      return { seed: randomUUID(), ...kind };
    }
  }
  return null;
};

const refill = (): void => {
  if (!worker || working) return;
  const job = nextJob();
  if (!job) return;
  working = true;
  worker.postMessage(job);
};

/**
 * Starts the worker (server boot only — never on import, so unit tests and
 * scripts get the in-place path). Built server: dist/loopWorker.js next to the
 * bundle (tsup entry `loopWorker`). Sources run by tsx (dev): a thread does
 * not inherit tsx's loader, so a small boot script loads the .ts worker
 * through tsx's own API.
 */
export const startLoopPool = (): void => {
  if (worker) return;
  const here = import.meta.url;
  const fromSource = here.endsWith(".ts");
  try {
    worker = fromSource
      ? new Worker(
          `require(${JSON.stringify(createRequire(here).resolve("tsx/esm/api"))})` +
            `.tsImport(${JSON.stringify(new URL("./loopWorker.ts", here).href)}, ${JSON.stringify(here)});`,
          { eval: true },
        )
      : new Worker(new URL("./loopWorker.js", here));
  } catch (error) {
    console.error("[loop-pool] worker did not start; puzzles are made in place", error);
    worker = null;
    return;
  }
  worker.on("message", (item: PooledLoop & { n: number; difficulty: LoopDifficulty }) => {
    working = false;
    putPooledLoop({ seed: item.seed, puzzle: item.puzzle });
    refill();
  });
  // A dead worker only costs the head start: start() falls back to in place.
  worker.on("error", (error) => console.error("[loop-pool] worker failed; puzzles are made in place", error));
  worker.on("exit", () => {
    worker = null;
    working = false;
  });
  // after the listeners: never keeps the process alive
  worker.unref();
  refill();
};

/** Stops the worker (shutdown). Ready puzzles stay usable. */
export const stopLoopPool = async (): Promise<void> => {
  const current = worker;
  worker = null;
  working = false;
  if (current) await current.terminate();
};
