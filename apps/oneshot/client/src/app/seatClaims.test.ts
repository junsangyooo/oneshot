import { describe, expect, it } from "vitest";
import { createSeatClaims, parseSeatClaim, shouldYieldSeat } from "./seatClaims";
import type { SeatClaimEnv } from "./seatClaims";

/* QA #2: a second tab reusing the reconnect token left the first tab a silent
   zombie. The first tab must learn about it and step aside. */

describe("shouldYieldSeat", () => {
  const mine = { tabId: "tab-1", token: "T" };
  it("yields when another tab claims the seat this tab sits in", () => {
    expect(shouldYieldSeat({ tabId: "tab-2", token: "T" }, mine)).toBe(true);
  });
  it("ignores its own claim, other seats, and claims while not seated", () => {
    expect(shouldYieldSeat({ tabId: "tab-1", token: "T" }, mine)).toBe(false);
    expect(shouldYieldSeat({ tabId: "tab-2", token: "OTHER" }, mine)).toBe(false);
    expect(shouldYieldSeat({ tabId: "tab-2", token: "T" }, { tabId: "tab-1", token: null })).toBe(false);
    expect(shouldYieldSeat(null, mine)).toBe(false);
  });
});

describe("parseSeatClaim", () => {
  it("accepts an object or its JSON, rejects junk", () => {
    expect(parseSeatClaim({ tabId: "a", token: "t" })).toEqual({ tabId: "a", token: "t" });
    expect(parseSeatClaim(JSON.stringify({ tabId: "a", token: "t", at: 1 }))).toEqual({ tabId: "a", token: "t" });
    for (const junk of [null, 1, "{", "[]", {}, { tabId: "", token: "t" }, { tabId: "a", token: 3 }]) {
      expect(parseSeatClaim(junk)).toBeNull();
    }
  });
});

/** two tabs wired through a fake BroadcastChannel (a tab never hears itself) */
const channelHub = () => {
  const ports: { listeners: ((event: { data: unknown }) => void)[] }[] = [];
  return (): NonNullable<SeatClaimEnv["openChannel"]> => () => {
    const port = { listeners: [] as ((event: { data: unknown }) => void)[] };
    ports.push(port);
    return {
      postMessage: (message) => {
        for (const other of ports) if (other !== port) for (const l of other.listeners) l({ data: message });
      },
      addEventListener: (_type, listener) => void port.listeners.push(listener),
      close: () => void (port.listeners.length = 0),
    };
  };
};

/** two tabs sharing one localStorage, `storage` events delivered to the OTHER tab only */
const storageHub = () => {
  const data = new Map<string, string>();
  const tabs: ((event: { key: string | null; newValue: string | null }) => void)[][] = [];
  return (): SeatClaimEnv => {
    const mine: (typeof tabs)[number] = [];
    tabs.push(mine);
    return {
      localStorage: {
        getItem: (key) => data.get(key) ?? null,
        setItem: (key, value) => {
          data.set(key, value);
          for (const tab of tabs) if (tab !== mine) for (const l of tab) l({ key, newValue: value });
        },
        removeItem: (key) => void data.delete(key),
      },
      onStorage: (listener) => {
        mine.push(listener);
        return () => void mine.splice(mine.indexOf(listener), 1);
      },
    };
  };
};

describe("createSeatClaims", () => {
  it("delivers a claim to the other tab over BroadcastChannel, never to the sender", () => {
    const open = channelHub();
    const first = createSeatClaims("tab-1", { openChannel: open() });
    const second = createSeatClaims("tab-2", { openChannel: open() });
    const heardByFirst: unknown[] = [];
    const heardBySecond: unknown[] = [];
    first.listen((claim) => heardByFirst.push(claim));
    second.listen((claim) => heardBySecond.push(claim));

    second.announce("T");

    expect(heardByFirst).toEqual([{ tabId: "tab-2", token: "T" }]);
    expect(heardBySecond).toEqual([]);
    expect(shouldYieldSeat(heardByFirst[0] as never, { tabId: "tab-1", token: "T" })).toBe(true);
  });

  it("falls back to the storage event where BroadcastChannel is missing", () => {
    const env = storageHub();
    const first = createSeatClaims("tab-1", env());
    const second = createSeatClaims("tab-2", env());
    const heard: unknown[] = [];
    first.listen((claim) => heard.push(claim));

    second.announce("T");
    second.announce("T"); // same seat again still reaches the other tab (value carries a timestamp)

    expect(heard.length).toBeGreaterThanOrEqual(1);
    expect(heard[0]).toEqual({ tabId: "tab-2", token: "T" });
  });

  it("stops listening when unsubscribed and survives a broken channel", () => {
    const env = storageHub();
    const first = createSeatClaims("tab-1", env());
    const second = createSeatClaims("tab-2", env());
    const heard: unknown[] = [];
    const off = first.listen((claim) => heard.push(claim));
    off();
    second.announce("T");
    expect(heard).toEqual([]);

    const broken = createSeatClaims("tab-3", {
      openChannel: () => {
        throw new Error("blocked");
      },
    });
    expect(() => broken.announce("T")).not.toThrow();
    expect(() => broken.listen(() => undefined)()).not.toThrow();
  });
});
