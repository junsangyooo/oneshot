/* One seat, one tab. A second tab of the same browser shares localStorage, so
   it boots with the same reconnect token and takes the seat. The server closes
   the first tab's socket (room:takenOver); this channel tells the first tab
   directly as well, so it flips to the "continuing elsewhere" page even if that
   close is slow or lost — and never fights to get the seat back on its own. */

export type SeatClaim = { tabId: string; token: string };

const CHANNEL = "oneshot.seat";
const CLAIM_KEY = "oneshot.seatClaim";
const YIELDED_KEY = "oneshot.yieldedToken";

export const parseSeatClaim = (raw: unknown): SeatClaim | null => {
  let value: unknown = raw;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (typeof value !== "object" || value === null) return null;
  const { tabId, token } = value as { tabId?: unknown; token?: unknown };
  return typeof tabId === "string" && tabId.length > 0 && typeof token === "string" && token.length > 0
    ? { tabId, token }
    : null;
};

/** Another tab now holds the seat this tab is sitting in. */
export const shouldYieldSeat = (claim: SeatClaim | null, mine: { tabId: string; token: string | null }): boolean =>
  claim !== null && mine.token !== null && claim.tabId !== mine.tabId && claim.token === mine.token;

type ChannelLike = {
  postMessage(message: unknown): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  close(): void;
};
type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type StorageEventLike = { key: string | null; newValue: string | null };

export type SeatClaimEnv = {
  /** undefined where BroadcastChannel does not exist (older in-app webviews) */
  openChannel?: (name: string) => ChannelLike;
  localStorage?: StorageLike;
  onStorage?: (listener: (event: StorageEventLike) => void) => () => void;
};

const browserEnv = (): SeatClaimEnv => {
  const g = globalThis as typeof globalThis & { BroadcastChannel?: typeof BroadcastChannel };
  const hasWindow = typeof g.addEventListener === "function";
  return {
    openChannel: typeof g.BroadcastChannel === "function" ? (name) => new g.BroadcastChannel(name) : undefined,
    localStorage: g.localStorage,
    onStorage: hasWindow
      ? (listener) => {
          const handler = (event: StorageEvent) => listener(event);
          g.addEventListener("storage", handler);
          return () => g.removeEventListener("storage", handler);
        }
      : undefined,
  };
};

export const createSeatClaims = (tabId: string, env: SeatClaimEnv = browserEnv()) => {
  let channel: ChannelLike | null = null;
  try {
    channel = env.openChannel?.(CHANNEL) ?? null;
  } catch {
    channel = null;
  }
  return {
    /** "this tab now sits in the seat behind `token`" */
    announce(token: string): void {
      const claim: SeatClaim = { tabId, token };
      try {
        if (channel) {
          channel.postMessage(claim);
        } else {
          // `storage` events only fire in OTHER tabs, and only on a change
          env.localStorage?.setItem(CLAIM_KEY, JSON.stringify({ ...claim, at: Date.now() }));
        }
      } catch {
        /* best effort: the server close still tells the other tab */
      }
    },
    listen(onClaim: (claim: SeatClaim) => void): () => void {
      const deliver = (raw: unknown) => {
        const claim = parseSeatClaim(raw);
        if (claim && claim.tabId !== tabId) onClaim(claim);
      };
      if (channel) {
        channel.addEventListener("message", (event) => deliver(event.data));
        return () => channel?.close();
      }
      return (
        env.onStorage?.((event) => {
          if (event.key === CLAIM_KEY && event.newValue) deliver(event.newValue);
        }) ?? (() => undefined)
      );
    },
  };
};

/* A tab that gave its seat to another tab must not grab it back on its own
   (a refresh would otherwise start a tug of war). It remembers the token it
   yielded — per tab, in sessionStorage — and skips the boot reconnect for it. */
const session = (): StorageLike | undefined => {
  try {
    return globalThis.sessionStorage;
  } catch {
    return undefined;
  }
};

export const yielded = {
  mark(token: string): void {
    try {
      session()?.setItem(YIELDED_KEY, token);
    } catch {
      /* private mode: the page still shows, only a refresh would rejoin */
    }
  },
  has(token: string): boolean {
    try {
      return session()?.getItem(YIELDED_KEY) === token;
    } catch {
      return false;
    }
  },
  clear(): void {
    try {
      session()?.removeItem(YIELDED_KEY);
    } catch {
      /* nothing to clear */
    }
  },
};
