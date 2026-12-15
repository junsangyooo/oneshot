import { createCipheriv, createHash, randomUUID, type Cipher } from "node:crypto";

// Deterministic CSPRNG: the AES-256-CTR keystream under key = SHA-256(seed).
// Same seed → same sequence (tests and replays stay reproducible), but the
// outputs reveal nothing about the key: watching round-1 dice no longer lets
// anyone recover the state and predict round 2 (the old 32-bit mulberry32
// could be brute-forced in seconds).

const CHUNK_BYTES = 4096;
const ZEROS = Buffer.alloc(CHUNK_BYTES);
const UINT32 = 0x1_0000_0000;

export class Randomizer {
  private readonly cipher: Cipher;
  private buffer: Buffer = Buffer.alloc(0);
  private offset = 0;

  constructor(seed: string) {
    const key = createHash("sha256").update(seed, "utf8").digest();
    // A fixed IV is fine: every seed is its own key.
    this.cipher = createCipheriv("aes-256-ctr", key, Buffer.alloc(16));
  }

  /** A uniform 32-bit unsigned integer. */
  uint32(): number {
    if (this.offset + 4 > this.buffer.length) {
      this.buffer = this.cipher.update(ZEROS);
      this.offset = 0;
    }
    const value = this.buffer.readUInt32LE(this.offset);
    this.offset += 4;
    return value;
  }

  /** A float in [0, 1) (32 bits of resolution). */
  next(): number {
    return this.uint32() / UINT32;
  }

  /** Uniform integer in [minInclusive, maxInclusive], without modulo bias. */
  integer(minInclusive: number, maxInclusive: number): number {
    const range = Math.floor(maxInclusive) - Math.floor(minInclusive) + 1;
    if (!Number.isFinite(range) || range <= 0) {
      throw new Error("Randomizer.integer: empty range");
    }
    if (range === 1) {
      return Math.floor(minInclusive);
    }
    if (range > UINT32) {
      throw new Error("Randomizer.integer: range too large");
    }
    // Reject the top sliver that would make some values more likely.
    const limit = UINT32 - (UINT32 % range);
    let value = this.uint32();
    while (value >= limit) {
      value = this.uint32();
    }
    return Math.floor(minInclusive) + (value % range);
  }

  shuffle<T>(items: readonly T[]): T[] {
    const copy = [...items];
    for (let index = copy.length - 1; index > 0; index -= 1) {
      const swapIndex = this.integer(0, index);
      const current = copy[index];
      const next = copy[swapIndex];
      if (current !== undefined && next !== undefined) {
        copy[index] = next;
        copy[swapIndex] = current;
      }
    }
    return copy;
  }

  pick<T>(items: readonly T[]): T {
    if (items.length === 0) {
      throw new Error("Cannot pick from an empty array");
    }
    const picked = items[this.integer(0, items.length - 1)];
    if (picked === undefined) {
      throw new Error("Random pick failed");
    }
    return picked;
  }
}

/** 122 random bits from the OS (plus the time, for readable logs). */
export const createRandomSeed = (): string => `${Date.now().toString(36)}-${randomUUID()}`;
