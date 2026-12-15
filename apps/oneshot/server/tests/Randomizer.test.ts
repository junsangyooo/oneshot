import { createCipheriv, createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { Randomizer } from "../src/core/Randomizer";

// G1: the old Randomizer was mulberry32 over a 32-bit seed hash — round-1 dice
// recovered the state in ~30 s and predicted round 2. Now it is the AES-256-CTR
// keystream under SHA-256(seed): deterministic per seed, unpredictable without it.

const keystreamWords = (seed: string, count: number): number[] => {
  const key = createHash("sha256").update(seed, "utf8").digest();
  const bytes = createCipheriv("aes-256-ctr", key, Buffer.alloc(16)).update(Buffer.alloc(count * 4));
  return Array.from({ length: count }, (_, i) => bytes.readUInt32LE(i * 4));
};

describe("Randomizer (deterministic CSPRNG)", () => {
  it("is exactly the AES-256-CTR keystream keyed by SHA-256(seed)", () => {
    const rng = new Randomizer("dice-room-seed");
    const expected = keystreamWords("dice-room-seed", 2000); // crosses a 4 KB refill
    expect(Array.from({ length: 2000 }, () => rng.uint32())).toEqual(expected);
  });

  it("is reproducible per seed and differs across seeds", () => {
    const a = new Randomizer("same");
    const b = new Randomizer("same");
    const c = new Randomizer("other");
    const seqA = Array.from({ length: 50 }, () => a.integer(1, 6));
    expect(Array.from({ length: 50 }, () => b.integer(1, 6))).toEqual(seqA);
    expect(Array.from({ length: 50 }, () => c.integer(1, 6))).not.toEqual(seqA);
  });

  it("integer() stays in range and is close to uniform", () => {
    const rng = new Randomizer("uniform");
    const counts = Array<number>(6).fill(0);
    const draws = 60_000;
    for (let i = 0; i < draws; i += 1) {
      const value = rng.integer(1, 6);
      expect(value >= 1 && value <= 6 && Number.isInteger(value)).toBe(true);
      counts[value - 1]! += 1;
    }
    for (const count of counts) expect(Math.abs(count - draws / 6)).toBeLessThan(draws * 0.01);
    expect(rng.integer(7, 7)).toBe(7);
    expect(() => rng.integer(3, 2)).toThrow();
  });

  it("next() is in [0, 1) and shuffle() is a permutation", () => {
    const rng = new Randomizer("shuffle");
    for (let i = 0; i < 1000; i += 1) {
      const x = rng.next();
      expect(x >= 0 && x < 1).toBe(true);
    }
    const items = Array.from({ length: 30 }, (_, i) => i);
    const shuffled = rng.shuffle(items);
    expect([...shuffled].sort((l, r) => l - r)).toEqual(items);
    expect(shuffled).not.toEqual(items);
    expect(() => rng.pick([])).toThrow();
  });
});
