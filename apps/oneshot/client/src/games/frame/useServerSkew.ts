import { useRoomStore } from "../../app/useRoomStore";

/** This device's clock minus the server's (ms). Add it to any server epoch
    time (a deadline, `runningSince`, `startedAt`, `disconnectedSince`) before
    comparing it with Date.now(). Measured by the store on every broadcast,
    over the last few only, and afresh after a reconnect (app/serverClock.ts). */
export const useServerSkew = (): number => useRoomStore((s) => s.skewMs);
