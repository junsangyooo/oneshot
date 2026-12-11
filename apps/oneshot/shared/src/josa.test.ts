import { describe, expect, it } from "vitest";
import { fillTemplate, fixLeadingJosa, josa, withJosa } from "./josa";
import { KING_MISSIONS, renderMission } from "./games/kingMissions";

describe("josa — the particle follows the word", () => {
  it("picks by final consonant for Hangul", () => {
    expect(withJosa("민수", "이/가")).toBe("민수가");
    expect(withJosa("지은", "이/가")).toBe("지은이");
    expect(withJosa("라이어", "은/는")).toBe("라이어는");
    expect(withJosa("타일", "은/는")).toBe("타일은");
    expect(withJosa("수박", "을/를")).toBe("수박을");
    expect(withJosa("민수", "과/와")).toBe("민수와");
    expect(withJosa("지은", "이랑/랑")).toBe("지은이랑");
    expect(withJosa("지은", "아/야")).toBe("지은아");
    expect(withJosa("민수", "아/야")).toBe("민수야");
  });
  it("으로/로: ㄹ받침 takes 로", () => {
    expect(withJosa("1등", "으로/로")).toBe("1등으로");
    expect(withJosa("타일", "으로/로")).toBe("타일로");
    expect(withJosa("라이어", "으로/로")).toBe("라이어로");
  });
  it("reads digits the way they are spoken", () => {
    expect(withJosa("1", "이/가")).toBe("1이");
    expect(withJosa("2", "이/가")).toBe("2가");
    expect(withJosa("3", "은/는")).toBe("3은");
    expect(withJosa("10", "을/를")).toBe("10을");
    expect(withJosa("7", "으로/로")).toBe("7로");
  });
  it("number labels always end in 번", () => {
    for (let n = 1; n <= 20; n += 1) {
      expect(withJosa(`${n}번`, "이/가")).toBe(`${n}번이`);
      expect(withJosa(`${n}번`, "과/와")).toBe(`${n}번과`);
    }
  });
  it("skips trailing brackets and falls back for Latin / emoji", () => {
    expect(withJosa("수아(1번)", "이/가")).toBe("수아(1번)이");
    expect(withJosa("Sam", "이/가")).toBe("Sam이");
    expect(withJosa("Alex", "이/가")).toBe("Alex가");
    expect(withJosa("🍺🍺", "은/는")).toBe("🍺🍺는");
    expect(josa("", "이/가")).toBe("가");
  });
  it("corrects a particle that directly follows an inserted word", () => {
    expect(fixLeadingJosa("1번", "가 동작을")).toBe("이 동작을");
    expect(fixLeadingJosa("1번", "랑 ")).toBe("이랑 ");
    expect(fixLeadingJosa("1번", "와 ")).toBe("과 ");
    expect(fixLeadingJosa("민수", "은 끝까지")).toBe("는 끝까지");
    expect(fixLeadingJosa("1번", "의 장점")).toBe("의 장점");
    expect(fixLeadingJosa("1번", ", 일어나")).toBe(", 일어나");
    // not a particle: the word goes on
    expect(fixLeadingJosa("1번", "가위바위보")).toBe("가위바위보");
    expect(fixLeadingJosa("1번", "이리 와")).toBe("이리 와");
    expect(fixLeadingJosa("1번", " and #2")).toBe(" and #2");
  });
  it("fills templates with particles and plurals", () => {
    expect(fillTemplate("{name:이/가} 왕", { name: "지은" })).toBe("지은이 왕");
    expect(fillTemplate("{name:이/가} 왕", { name: "민수" })).toBe("민수가 왕");
    expect(fillTemplate("{game:은/는} {min}명부터", { game: "체스", min: 2 })).toBe("체스는 2명부터");
    expect(fillTemplate("{n} {n?player|players}", { n: 1 })).toBe("1 player");
    expect(fillTemplate("{n} {n?player|players}", { n: 3 })).toBe("3 players");
    expect(fillTemplate("{missing} stays", {})).toBe("{missing} stays");
  });
});

describe("king missions — no wrong particle after a number", () => {
  const WRONG = /번(가|는|와|랑|를|로)(?![가-힣])/u;
  it("every Korean preset reads right with number labels", () => {
    for (const mission of KING_MISSIONS) {
      for (const [a, b] of [["1번", "2번"], ["12번", "7번"]] as const) {
        const text = renderMission(mission.ko, [a, b]);
        expect(text, mission.id).not.toMatch(WRONG);
        expect(text, mission.id).not.toContain("{");
      }
    }
  });
  it("and with names of either ending", () => {
    const text = renderMission("{A}가 {B}의 장점을 칭찬하고, {B}는 무표정 유지하기.", ["지은", "민수"]);
    expect(text).toBe("지은이 민수의 장점을 칭찬하고, 민수는 무표정 유지하기.");
    expect(renderMission("{A}랑 {B} 가위바위보", ["1번", "2번"])).toBe("1번이랑 2번 가위바위보");
    expect(renderMission("{A}와 {B}는 손목을", ["1번", "2번"])).toBe("1번과 2번은 손목을");
  });
  it("English presets are untouched", () => {
    for (const mission of KING_MISSIONS) {
      const filled = mission.en.replace("{A}", "#1").replace("{B}", "#2").replace("{A}", "#1").replace("{B}", "#2");
      expect(renderMission(mission.en, ["#1", "#2"])).toBe(filled.split("{A}").join("#1").split("{B}").join("#2"));
    }
  });
});
