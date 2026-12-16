import { describe, expect, it } from "vitest";
import { createServerClock } from "./serverClock";

describe("server clock", () => {
  it("is 0 before anything arrives, then the smallest offset seen", () => {
    const clock = createServerClock(4);
    expect(clock.skew()).toBe(0);
    clock.sample(1000, 1300); // 300 = offset 250 + 50 trip
    clock.sample(2000, 2260);
    clock.sample(3000, 3900); // a slow one
    expect(clock.skew()).toBe(260);
  });

  it("follows a device clock that moved forward once the old samples age out", () => {
    const clock = createServerClock(3);
    for (let i = 0; i < 3; i += 1) clock.sample(1000 * i + 1, 1000 * i + 1 + 50);
    expect(clock.skew()).toBe(50);
    // the phone's clock jumps 60 s ahead: every new sample is ~60 s larger
    for (let i = 3; i < 6; i += 1) clock.sample(1000 * i + 1, 1000 * i + 1 + 60_050);
    expect(clock.skew()).toBe(60_050);
  });

  it("starts over on a new seat", () => {
    const clock = createServerClock();
    clock.sample(1000, 900);
    expect(clock.skew()).toBe(-100);
    clock.reset();
    expect(clock.skew()).toBe(0);
    clock.sample(5000, 5020);
    expect(clock.skew()).toBe(20);
  });

  it("ignores a missing server time", () => {
    const clock = createServerClock();
    clock.sample(0, 1234);
    clock.sample(Number.NaN, 1234);
    expect(clock.skew()).toBe(0);
  });
});
