import { describe, expect, it } from "vitest";
import { parseRoomCode } from "./roomCode";

describe("parseRoomCode", () => {
  it("takes the code out of a pasted invite link", () => {
    expect(parseRoomCode("https://oneshot.ai-sandbox.io/r/QTEL", 4)).toEqual({ code: "QTEL", fromLink: true });
    expect(parseRoomCode("oneshot.ai-sandbox.io/r/qwer", 4)).toEqual({ code: "QWER", fromLink: true });
    expect(parseRoomCode("OneShot 방 QTEL https://oneshot.ai-sandbox.io/r/QTEL?x=1", 4).code).toBe("QTEL");
    // pasted over what was already typed
    expect(parseRoomCode("ABhttps://oneshot.ai-sandbox.io/r/QTEL", 4).code).toBe("QTEL");
  });

  it("accepts the code as the lobby shows it, or with stray spaces", () => {
    expect(parseRoomCode("#QWER", 4)).toEqual({ code: "QWER", fromLink: false });
    expect(parseRoomCode(" qwer ", 4)).toEqual({ code: "QWER", fromLink: false });
    expect(parseRoomCode("q w-e r", 4).code).toBe("QWER");
  });

  it("keeps partial input and cuts at the code length", () => {
    expect(parseRoomCode("zz", 4)).toEqual({ code: "ZZ", fromLink: false });
    expect(parseRoomCode("zzqx9", 4).code).toBe("ZZQX");
    // a link whose code is too short is not a full link
    expect(parseRoomCode("https://x.dev/r/AB", 4)).toEqual({ code: "AB", fromLink: false });
  });
});
