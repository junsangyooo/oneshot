/* This device's clock against the server's.

   Every room broadcast carries `updatedAt` (the server's "now" when the state
   changed). Received at local time `at`, `at - updatedAt` is this device's
   clock offset plus that message's trip time (and any wait since the change),
   so the smallest one seen is the best guess of the offset alone.

   Only the last WINDOW samples count: a device clock that moves (an NTP fix,
   the user setting it) is followed within a few broadcasts instead of being
   pinned to the old minimum forever. A new seat (reconnect) starts over. */
export const SERVER_CLOCK_WINDOW = 16;

export type ServerClock = {
  /** one broadcast: the server's time in it, and when it arrived here */
  sample: (serverNow: number, receivedAt: number) => void;
  /** forget everything (a new seat / socket) */
  reset: () => void;
  /** local ms minus server ms; 0 before the first sample */
  skew: () => number;
};

export const createServerClock = (window = SERVER_CLOCK_WINDOW): ServerClock => {
  let samples: number[] = [];
  return {
    sample: (serverNow, receivedAt) => {
      if (!Number.isFinite(serverNow) || serverNow <= 0) return;
      samples.push(receivedAt - serverNow);
      if (samples.length > window) samples = samples.slice(-window);
    },
    reset: () => {
      samples = [];
    },
    skew: () => (samples.length === 0 ? 0 : Math.min(...samples)),
  };
};
