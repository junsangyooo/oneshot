import { describe, expect, it } from "vitest";
import { fitLabel, shortName, sliceColors, sliceLabelMode, sliceLabelRoom, textEm } from "./slices";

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

describe("roulette slices", () => {
  it("labels by head count: names ≤8, short names ≤16, numbers beyond", () => {
    expect(sliceLabelMode(8)).toBe("name");
    expect(sliceLabelMode(9)).toBe("short");
    expect(sliceLabelMode(16)).toBe("short");
    expect(sliceLabelMode(17)).toBe("number");
    expect(shortName("도윤이네")).toBe("도윤");
  });
  it("keeps the character colour and thickens the divider between same-coloured neighbours", () => {
    const slices = sliceColors(["01", "01", "02", "03"]);
    expect(slices[0]!.color).toBe(slices[1]!.color);
    expect(slices.map((s) => s.thickAfter)).toEqual([true, false, false, false]);
    // the wheel wraps: last and first are neighbours too
    expect(sliceColors(["04", "02", "04"]).map((s) => s.thickAfter)).toEqual([false, false, true]);
    expect(sliceColors(["04"])[0]!.thickAfter).toBe(false);
  });
});
