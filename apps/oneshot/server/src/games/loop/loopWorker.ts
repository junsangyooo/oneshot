import { parentPort } from "node:worker_threads";
import type { LoopDifficulty } from "@oneshot/shared";
import { generateLoop } from "./loopGenerator";

// The loop pool's worker thread (loopPool.ts): makes one puzzle per job, off
// the room's event loop. Same seeded generator, so a pooled puzzle is exactly
// generateLoop(seed, n, difficulty).
type Job = { seed: string; n: number; difficulty: LoopDifficulty };

parentPort?.on("message", (job: Job) => {
  parentPort?.postMessage({ ...job, puzzle: generateLoop(job.seed, job.n, job.difficulty) });
});
