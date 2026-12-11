import { describe, expect, it } from "vitest";
import { errorText } from "./errorText";

// Regression: every game error used to collapse into the generic line for its
// code ("지금은 불가"), so players never learned WHY a move was refused.
describe("errorText — game-specific reasons reach the player", () => {
  it("localizes a known detail in both languages, filling its params", () => {
    const cooldown = {
      code: "INVALID_ACTION",
      message: "부결된 지 얼마 안 됐어요. 7초 후 다시 발의할 수 있어요.",
      clientActionId: "a",
      detail: { key: "voteCooldown", params: { seconds: 7 } },
    };
    expect(errorText("ko", cooldown)).toContain("7초");
    expect(errorText("en", cooldown)).toContain("7s");
    expect(errorText("en", cooldown)).not.toMatch(/[가-힣]/);

    const firstMeld = {
      code: "INVALID_ACTION",
      message: "첫 등록은 30점 이상이어야 합니다. (현재 12점)",
      clientActionId: "b",
      detail: { key: "rummikub.firstMeld", params: { need: 30, total: 12 } },
    };
    expect(errorText("ko", firstMeld)).toMatch(/30점.*12점/);
    expect(errorText("en", firstMeld)).toMatch(/30.*12/);
    expect(errorText("en", firstMeld)).not.toMatch(/[가-힣]/);

    for (const reason of ["double-three", "double-four", "overline"]) {
      const forbidden = {
        code: "INVALID_ACTION",
        message: "흑은 둘 수 없습니다.",
        clientActionId: "c",
        detail: { key: `gomoku.forbidden.${reason}` },
      };
      expect(errorText("en", forbidden)).not.toBe(errorText("en", { code: "INVALID_ACTION", message: "" }));
      expect(errorText("en", forbidden)).not.toMatch(/[가-힣]/);
      expect(errorText("ko", forbidden)).toMatch(/흑/);
    }
  });

  it("Korean readers get the game's own short label for a rejected action", () => {
    const error = { code: "INVALID_ACTION", message: "지금은 내기 불가", clientActionId: "x" };
    expect(errorText("ko", error)).toBe("지금은 내기 불가");
  });

  it("a server sentence is never shown: the localized line for the code is", () => {
    const error = { code: "INVALID_ACTION", message: "더 낮은 숫자만 낼 수 있습니다.", clientActionId: "x" };
    expect(errorText("ko", error)).toBe("지금은 불가");
    expect(errorText("ko", { ...error, message: "닉네임은 1-16자로 입력해주세요." })).toBe("지금은 불가");
  });

  it("English readers fall back to the localized generic line (server text is Korean only)", () => {
    const error = { code: "INVALID_ACTION", message: "더 낮은 숫자만 낼 수 있습니다.", clientActionId: "x" };
    expect(errorText("en", error)).toBe("You can't do that right now");
  });

  it("an unknown detail key falls through instead of showing a raw key", () => {
    const error = {
      code: "NOT_YOUR_TURN",
      message: "당신 차례가 아닙니다.",
      clientActionId: "x",
      detail: { key: "nope.unknown" },
    };
    expect(errorText("en", error)).toBe("It's not your turn");
    expect(errorText("ko", error)).toBe("내 차례 아님");
  });

  it("room-level errors (no clientActionId) keep the localized line for the code", () => {
    expect(errorText("ko", { code: "HOST_ONLY", message: "방장만 할 수 있습니다." })).toBe("방장만 가능");
    expect(errorText("en", { code: "RATE_LIMITED", message: "너무 빨라요." })).not.toMatch(/[가-힣]/);
    // a code the client does not know: still our own line, never the server text
    expect(errorText("en", { code: "BRAND_NEW", message: "서버 메시지" })).toBe("You can't do that right now");
  });
});
