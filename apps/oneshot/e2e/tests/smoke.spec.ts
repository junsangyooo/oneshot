import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { createRoom, joinRoom, pickGame } from "./helpers/room";

/* Hub smoke (ko locale, default pop theme).
   Requires the dev servers (client :5173 + server :2567) to be running. */

test("home screen exposes create and join flows", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".ui-topbar__title")).toHaveText("OneShot");
  await expect(page.getByRole("button", { name: "방 만들기" })).toBeVisible();
  await expect(page.getByRole("button", { name: "참여", exact: true })).toBeVisible();
  // neither button is a dead grey block: pressing one with nothing typed says what is missing
  await expect(page.getByRole("button", { name: "방 만들기" })).toBeEnabled();
  await page.getByRole("button", { name: "참여", exact: true }).click();
  await expect(page.locator(".ui-code .ui-field__error")).toBeVisible();
  await page.getByRole("button", { name: "방 만들기" }).click();
  await expect(page.locator(".ui-field__error").first()).toBeVisible();
  await expect(page.getByLabel("닉네임", { exact: true })).toBeFocused();
  await expect(page.locator(".scr--home")).toBeVisible();
  // the game preview lists every available game in both themes (functional parity)
  const pop = await page.locator(".scr--home .ui-gamecard").count();
  expect(pop).toBeGreaterThanOrEqual(8);
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "arcade"));
  await expect(page.locator(".scr--home .ui-gamecard")).toHaveCount(pop);
});

test("an invite link to a room that does not exist lands on the room-not-found state", async ({ page }) => {
  await page.goto("/r/ZZZZ");
  await expect(page.getByRole("heading", { name: "없는 방" })).toBeVisible({ timeout: 10_000 });
  await page.getByRole("button", { name: "홈으로" }).click();
  await expect(page.locator(".scr--home")).toBeVisible();
  expect(new URL(page.url()).pathname).toBe("/");
});

test("host creates, guest joins, host reaches kinggame setup", async ({ browser }) => {
  const hostContext = await browser.newContext();
  const guestContext = await browser.newContext();
  const host = await hostContext.newPage();
  const guest = await guestContext.newPage();

  const code = await createRoom(host, "민수");
  // a new room has no game selected: start is locked until the host picks one
  await expect(host.locator(".selected-game.is-empty .selected-game__name")).toHaveText("게임 미선택");
  await expect(host.locator(".lobby-start")).toBeDisabled();
  await expect(host.locator(".lobby-lock").first()).toContainText("게임 선택 필요");
  // alone, the king game (2+) cannot start either — and the lobby says why
  await pickGame(host, "왕게임");
  await expect(host.locator(".lobby-start")).toBeDisabled();
  await expect(host.locator(".lobby-lock").first()).toContainText("2명 이상 필요");

  await joinRoom(guest, code, "지영");

  // the guest has no start button at all — only a line saying the room waits on the host
  await expect(guest.locator(".lobby-start")).toHaveCount(0);
  await expect(guest.getByText("대기 중", { exact: true })).toBeVisible();
  // host is marked with a flag (the crown is reserved for the king game)
  await expect(host.locator(".ui-seat.is-host .ui-seat__flag")).toHaveCount(1);
  await expect(host.locator(".ui-seat.is-me")).toHaveCount(1);

  // host starts the selected game (kinggame, min 2) and sees its setup screen
  await expect(host.locator(".lobby-start")).toBeEnabled();
  await host.locator(".lobby-start").click();
  // the setup step runs inside the game frame: option cards for the host,
  // the rules preview (and no option cards, no dock) for the guest
  await expect(host.locator(".scr--king .gf-setup--host")).toBeVisible({ timeout: 10_000 });
  await expect(host.locator(".gf-top__title")).toHaveText("왕게임 · 설정");
  await expect(guest.locator(".scr--king .gf-setup--guest")).toBeVisible({ timeout: 10_000 });
  await expect(guest.locator(".gf-choice")).toHaveCount(0);
  await expect(guest.locator(".gf-dock")).toHaveCount(0);
  // nothing is dealt yet: the setup card closes like a dialog (✕ = back to the
  // lobby's picker) — for the host only; the rules live on the top bar's ?,
  // so the setup screen carries no links
  await expect(host.locator(".gf-setup__close")).toBeVisible();
  await expect(host.locator(".gf-setup__close")).toHaveAttribute("aria-label", "설정 닫기");
  await expect(guest.locator(".gf-setup__close")).toHaveCount(0);
  for (const page of [host, guest]) {
    await expect(page.locator(".gf-setup")).not.toContainText("규칙 전체 보기");
    await expect(page.locator(".gf-setup")).not.toContainText("게임 변경");
  }

  // no hardcoded default: start stays locked until a mode is picked
  const start = host.locator(".kg-start");
  await expect(host.locator(".gf-choice.is-on")).toHaveCount(0);
  await expect(start).toBeDisabled();
  await host.locator(".gf-choice", { hasText: "순한맛" }).click();
  await expect(start).toBeEnabled();
  await start.click();

  // both clients land in the command phase (the king composes, the other holds a covered number)
  for (const page of [host, guest]) {
    await expect(page.locator(".king-composer, .sc-card").first()).toBeVisible({ timeout: 10_000 });
    await expect(page.locator(".gf-setup")).toHaveCount(0);
  }

  await guestContext.close();
  await hostContext.close();
});

test("guests read the game list and detail but cannot pick", async ({ browser }) => {
  const hostContext = await browser.newContext();
  const guestContext = await browser.newContext();
  const host = await hostContext.newPage();
  const guest = await guestContext.newPage();

  const code = await createRoom(host, "호스트");
  await joinRoom(guest, code, "게스트");
  // nothing picked yet: the guest reads that the host is choosing
  await expect(guest.locator(".selected-game__name")).toHaveText("게임 미선택");
  await expect(guest.getByText("방장 게임 선택 중").first()).toBeVisible();
  await expect(guest.locator(".selected-game__change")).toHaveCount(0);
  await pickGame(host, "왕게임");
  await expect(guest.locator(".selected-game__name")).toHaveText("왕게임", { timeout: 10_000 });

  // guest opens the selected game's rules: read-only, the pick button is locked
  await guest.locator(".selected-game__rules").click();
  await expect(guest.locator(".detail-sheet")).toBeVisible();
  await expect(guest.locator(".detail-howto__list li")).toHaveCount(3);
  await expect(guest.locator(".detail-pick")).toBeDisabled();
  // full rules expand in flow
  const toggle = guest.locator(".detail-rules__toggle");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await guest.keyboard.press("Escape");
  await expect(guest.locator(".detail-sheet")).toHaveCount(0);

  // host picks another game → both lobbies follow
  const change = host.locator(".selected-game__change");
  if (await change.isVisible()) await change.click();
  await host.locator('.picker .ui-gamecard:has(.ui-gamecard__name:text-is("주사위"))').click();
  await host.locator(".detail-pick").click();
  await expect(host.locator(".ui-sheet")).toHaveCount(0); // both sheets close
  await expect(host.locator(".selected-game__name")).toHaveText("주사위");
  await expect(guest.locator(".selected-game__name")).toHaveText("주사위", { timeout: 10_000 });

  await guestContext.close();
  await hostContext.close();
});

test("kick requires confirmation and removes the guest", async ({ browser }) => {
  const hostContext = await browser.newContext();
  const guestContext = await browser.newContext();
  const host = await hostContext.newPage();
  const guest = await guestContext.newPage();

  const code = await createRoom(host, "호스트");
  await joinRoom(guest, code, "게스트");

  await host.getByRole("button", { name: "게스트 내보내기" }).click();
  await expect(host.getByRole("heading", { name: "게스트님을 내보낼까요?" })).toBeVisible();
  // cancel keeps the seat
  await host.getByRole("button", { name: "취소" }).click();
  await expect(host.locator(".lobby-players .ui-seat")).toHaveCount(2);

  await host.getByRole("button", { name: "게스트 내보내기" }).click();
  await host.getByRole("button", { name: "내보내기", exact: true }).click();

  await expect(guest.getByText("방에서 내보내짐")).toBeVisible({ timeout: 10_000 });
  await expect(host.locator(".lobby-players .ui-seat")).toHaveCount(1);

  await guestContext.close();
  await hostContext.close();
});

test("results: only the host gets next-action buttons; 'pick next game' opens the picker", async ({ browser }) => {
  const hostContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const guestContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const host = await hostContext.newPage();
  const guest = await guestContext.newPage();

  const code = await createRoom(host, "호스트");
  await joinRoom(guest, code, "게스트");

  // roulette has no setup and ends by itself — the shortest road to results
  await host.locator(".selected-game__change").click();
  await host.locator('.picker .ui-gamecard:has(.ui-gamecard__name:text-is("룰렛"))').click();
  await host.locator(".detail-pick").click();
  await host.locator(".lobby-start").click();
  await expect(host.locator(".scr--results")).toBeVisible({ timeout: 20_000 });
  await expect(guest.locator(".scr--results")).toBeVisible({ timeout: 20_000 });

  await expect(host.locator(".result-row")).toHaveCount(2);
  await expect(host.locator(".result-row.is-me")).toHaveCount(1);
  await expect(guest.locator(".result-row.is-me")).toHaveCount(1);
  // guest: one line about what the host is doing; the only button is "leave"
  await expect(guest.locator(".results-dock .ui-btn")).toHaveCount(1);
  await expect(guest.locator(".results-dock .results-leave")).toHaveText("방 나가기");
  await expect(guest.getByText("방장 선택 중")).toBeVisible();
  await expect(guest.locator(".results-replay, .results-next")).toHaveCount(0);
  // host: [게임 변경] [한 판 더 — primary] / back to lobby
  await expect(host.locator(".results-replay")).toHaveText("한 판 더");
  await expect(host.locator(".results-replay")).toHaveClass(/ui-btn--primary/);
  await expect(host.locator(".results-next")).toHaveText("게임 변경");
  await expect(host.getByRole("button", { name: "로비로" })).toBeVisible();

  // one tap from results to the picker sheet (host device only)
  await host.locator(".results-next").click();
  await expect(host.locator(".scr--lobby")).toBeVisible({ timeout: 10_000 });
  await expect(host.locator(".picker-sheet")).toBeVisible();
  await expect(guest.locator(".scr--lobby")).toBeVisible({ timeout: 10_000 });
  await expect(guest.locator(".picker-sheet")).toHaveCount(0);

  await guestContext.close();
  await hostContext.close();
});
