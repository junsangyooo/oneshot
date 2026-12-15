import { randomInt } from "node:crypto";
import type { ServerConfig } from "../config/env";

export class RoomCodeGenerator {
  private readonly alphabet: string[];
  private readonly codeLength: number;

  constructor(config: Pick<ServerConfig, "ROOM_CODE_ALPHABET" | "ROOM_CODE_LENGTH">) {
    this.alphabet = Array.from(new Set(config.ROOM_CODE_ALPHABET.split("")));
    this.codeLength = config.ROOM_CODE_LENGTH;
  }

  /** Codes come straight from the OS CSPRNG: a code that was just handed out
   * says nothing about the next one. */
  generate(existingCodes: ReadonlySet<string> = new Set()): string {
    const maxAttempts = 1000;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const code = Array.from({ length: this.codeLength }, () => this.alphabet[randomInt(this.alphabet.length)]!).join(
        "",
      );
      if (!existingCodes.has(code)) {
        return code;
      }
    }
    throw new Error("Unable to allocate a room code");
  }
}
