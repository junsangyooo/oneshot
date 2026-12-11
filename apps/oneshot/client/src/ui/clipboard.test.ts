import { describe, expect, it, vi } from "vitest";
import { copyText } from "./clipboard";

describe("copyText", () => {
  it("uses the async clipboard when it works", async () => {
    const write = vi.fn(() => Promise.resolve());
    const legacy = vi.fn(() => true);
    expect(await copyText("ABCD", { write, legacy })).toBe(true);
    expect(write).toHaveBeenCalledWith("ABCD");
    expect(legacy).not.toHaveBeenCalled();
  });

  it("a rejected writeText falls back to the legacy copy instead of throwing", async () => {
    const write = vi.fn(() => Promise.reject(new DOMException("denied", "NotAllowedError")));
    const legacy = vi.fn(() => true);
    expect(await copyText("ABCD", { write, legacy })).toBe(true);
    expect(legacy).toHaveBeenCalledWith("ABCD");
  });

  it("no clipboard API at all (insecure origin / in-app browser): legacy copy", async () => {
    expect(await copyText("ABCD", { legacy: () => true })).toBe(true);
  });

  it("reports failure (never rejects) when nothing can copy", async () => {
    const write = () => Promise.reject(new Error("nope"));
    expect(await copyText("ABCD", { write, legacy: () => false })).toBe(false);
    expect(
      await copyText("ABCD", {
        write,
        legacy: () => {
          throw new Error("execCommand gone");
        },
      }),
    ).toBe(false);
  });
});
