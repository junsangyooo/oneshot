import { describe, expect, it } from "vitest";
import { fitLabel, sliceLabelRoom, textEm } from "./slices";

describe("roulette slice labels", () => {
  it("leaves a name that fits alone", () => {
    expect(fitLabel("민수", 4)).toBe("민수");
    expect(fitLabel("Sam", 4)).toBe("Sam");
  });

  it("cuts a long name to the room it has, with an ellipsis", () => {
    const cut = fitLabel("가나다라마바사아자차카타", 4);
    expect(cut).toBe("가나다…");
    expect(textEm(cut)).toBeLessThanOrEqual(4);
    const wide = fitLabel("WWWWWWWWWWWW", 4);
    expect(wide.endsWith("…")).toBe(true);
    expect(textEm(wide)).toBeLessThanOrEqual(4);
  });

  it("never splits an emoji (ZWJ family, flags, skin tones)", () => {
    const family = "👨‍👩‍👧‍👦";
    expect(fitLabel(`${family}${family}${family}${family}`, 2.5)).toBe(`${family}…`);
    expect(fitLabel("🍺민수🍺와친구들", 3.2)).toBe("🍺민…");
  });

  it("always keeps at least one grapheme", () => {
    expect(fitLabel("가나다", 0.5)).toBe("가…");
  });

  it("gives less room as the wheel fills up", () => {
    const room = [2, 4, 8].map((count) => sliceLabelRoom(count, count === 2 ? 52 : 62, 100));
    expect(room[0]!).toBeGreaterThan(room[1]!);
    expect(room[1]!).toBeGreaterThan(room[2]!);
    expect(room[2]!).toBeGreaterThan(30); // 8 players: still three Hangul syllables + …
  });
});
