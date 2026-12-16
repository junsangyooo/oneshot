import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { closeAll, createRoom, expectWatching, gameContext, joinRoom, LOBBY_WIDE_PX, lobbySetupSheet, nicknameInput, openRoomMenu, openSeats, pickGame, toast } from "./helpers/room";

/* Watching journeys: "sit this one out" + the start lock (startBlock), and a
   late joiner who watches the running game and is dealt in from the next one.
   Contract: `.lobby-lock` (reason + how to fix), `.lobby-sitcount`,
   `.lobby-sitout[aria-pressed]`, frame root `.gf[data-watching="1"]` with the
   `.gf-spectating` chip, no `.gf-dock` / private zone for a watcher. */

test("a two-seat game with three in the room: no lock, the third watches without sitting out", async ({ browser }) => {
  const { contexts, pages } = await openSeats(browser, ["지은", "민수", "하준"]);
  const [host, second, third] = pages as [Page, Page, Page];

  // gomoku seats two. Three in the room is not "too many": the picker lists it as playable,
  // says who watches, and the start is not locked (the real caps — 8 for tiles / sudoku —
  // still lock: server/tests/RoomFeatures.test.ts "maxPlayers + sit out")
  await host.locator(".selected-game__change").or(host.locator(".lobby-picker")).first().waitFor();
  const change = host.locator(".selected-game__change");
  if (await change.isVisible()) await change.click();
  const card = host.locator('.picker .ui-gamecard:has(.ui-gamecard__name:text-is("오목"))');
  await expect(card).toContainText("2명 대국 · 1명 관전");
  await expect(host.locator('.picker .picker-unfit:has(.picker-unfit__name:text-is("오목"))')).toHaveCount(0);
  await card.click();
  await host.locator(".detail-pick").click();
  await expect(host.locator(".selected-game__name")).toHaveText("오목");
  // a narrow lobby opens the picked game's options sheet once: close it
  if ((host.viewportSize()?.width ?? LOBBY_WIDE_PX) < LOBBY_WIDE_PX) {
    await lobbySetupSheet(host).locator(".ui-sheet__foot .ui-btn").click();
    await expect(lobbySetupSheet(host)).toHaveCount(0);
  }

  for (const page of pages) {
    await expect(page.locator(".lobby-lock")).toHaveCount(0);
    await expect(page.locator(".lobby-sitcount")).toHaveCount(0);
    // everyone reads who plays: the host and the first to join
    await expect(page.locator(".du-lobby__seats")).toHaveText("2명 대국 · 1명 관전");
    await expect(page.locator('.du-member[data-member="하준"] .du-member__role')).toHaveText("관전");
  }
  await expect(host.locator(".lobby-start")).toBeEnabled();

  await host.locator(".lobby-start").click();
  await expect(host.locator(".scr--gomoku")).toBeVisible({ timeout: 10_000 });

  // the third watches: the chip, no dock, and nothing to place
  await expect(third.locator('.gf[data-watching="1"]')).toBeVisible({ timeout: 10_000 });
  await expect(third.locator(".gf-spectating")).toBeVisible();
  await expect(third.locator(".gf-dock")).toHaveCount(0);
  await expect(third.locator(".go-board.is-live")).toHaveCount(0);
  // the two who play are not marked as watching
  await expect(host.locator('.gf[data-watching="1"]')).toHaveCount(0);
  await expect(second.locator('.gf[data-watching="1"]')).toHaveCount(0);

  await closeAll(contexts);
});

test("a late joiner watches the running game and is dealt in from the next one", async ({ browser }) => {
  test.setTimeout(90_000);
  const { contexts, pages, code } = await openSeats(browser, ["지은", "민수"]);
  const [host, guest] = pages as [Page, Page];

  await pickGame(host, "주사위");
  await host.locator(".lobby-start").click();
  await host.locator(".scr--dice .gf-dock").getByRole("button", { name: "시작", exact: true }).click();
  const roll = (page: Page) => page.getByRole("button", { name: "주사위 굴리기" });
  await expect(roll(host)).toBeVisible({ timeout: 10_000 });

  // the invite page says the game is running and offers to watch (not "참여")
  const lateContext = await gameContext(browser);
  contexts.push(lateContext);
  const late = await lateContext.newPage();
  const problems: string[] = [];
  late.on("pageerror", (error) => problems.push(error.message));
  late.on("console", (message) => {
    if (message.type() === "error") problems.push(message.text());
  });
  await late.goto(`/r/${code}`);
  await expect(late.locator(".join-preview__room")).toHaveText("지은님의 방");
  await expect(late.locator(".join-preview__phase")).toContainText("주사위");
  await nicknameInput(late).fill("하준");
  await expect(late.getByRole("button", { name: "참여", exact: true })).toHaveCount(0);
  await expect(late.locator(".join-note")).toContainText("다음 게임부터 참여");
  // keyboard path: Enter presses the one primary action
  await nicknameInput(late).press("Enter");

  // straight into the game screen as a watcher: URL == room, no seat, no dock
  await expect(late.locator('.scr--dice.gf[data-watching="1"]')).toBeVisible({ timeout: 10_000 });
  expect(new URL(late.url()).pathname).toBe(`/r/${code}`);
  // the watcher is told when they get in; the table is told somebody arrived
  await expect(late.locator(".gf-spectating")).toContainText("다음 게임부터 참여");
  await expect(toast(host)).toHaveText("하준 관전 중");
  // a toast in a game never takes a tap: it sits over the top bar, see-through to the pointer
  expect(
    await host.locator(".ui-toast").evaluate((el) => {
      const r = el.getBoundingClientRect();
      const under = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      const dock = document.querySelector(".gf-dock")?.getBoundingClientRect();
      return { takesTap: under === el || el.contains(under), overDock: !!dock && r.bottom > dock.top };
    }),
  ).toEqual({ takesTap: false, overDock: false });
  await expect(late.locator(".scr--dice .dc-cell")).toHaveCount(2);
  await expect(late.locator(".scr--dice .dc-cell.is-me")).toHaveCount(0);
  await expect(roll(late)).toHaveCount(0);
  await expectWatching(late, problems); // no dock, no "나", no private zone, no console error
  // the table is not disturbed: still two cells for the players
  await expect(host.locator(".scr--dice .dc-cell")).toHaveCount(2);

  // finish the one-round game
  await roll(host).click();
  await roll(guest).click();
  await host.getByRole("button", { name: "최종 결과 보기" }).click({ timeout: 15_000 });
  for (const page of [host, guest, late]) {
    await expect(page.locator(".scr--results")).toBeVisible({ timeout: 10_000 });
  }
  // results: the watcher is not ranked; guests read one line and may leave
  await expect(late.locator(".result-row")).toHaveCount(2);
  await expect(late.locator(".result-row.is-me")).toHaveCount(0);
  await expect(late.getByText("방장 선택 중")).toBeVisible();
  await expect(late.locator(".results-dock .results-leave")).toBeVisible();

  // one more game: now the late joiner has a seat
  await host.locator(".results-replay").click();
  await host.locator(".scr--dice .gf-dock").getByRole("button", { name: "시작", exact: true }).click({ timeout: 10_000 });
  for (const page of [host, guest, late]) {
    await expect(roll(page)).toBeVisible({ timeout: 10_000 });
    await expect(page.locator(".scr--dice .dc-cell")).toHaveCount(3);
    await expect(page.locator(".scr--dice .dc-cell.is-me")).toHaveCount(1);
    await expect(page.locator('.gf[data-watching="1"]')).toHaveCount(0);
  }

  await closeAll(contexts);
});

test("the room preview names the host, and a second visitor can still join the lobby", async ({ browser }) => {
  const context = await browser.newContext();
  const host = await context.newPage();
  const code = await createRoom(host, "지은");
  const other = await (await browser.newContext()).newPage();
  await other.goto(`/r/${code}`);
  await expect(other.locator(".join-preview__room")).toHaveText("지은님의 방");
  await expect(other.locator(".join-resume")).toHaveCount(0);
  await joinRoom(other, code, "민수");
  await expect(host.locator(".seat-grid .ui-seat")).toHaveCount(2);
  await other.context().close();
  await context.close();
});

test("sitting out lasts one game, and an open leave question survives the game starting", async ({ browser }) => {
  test.setTimeout(90_000);
  const { contexts, pages } = await openSeats(browser, ["지은", "민수", "서연"]);
  const [host, second, third] = pages as [Page, Page, Page];
  await pickGame(host, "주사위");

  // 서연 sits this one out from the room menu
  await openRoomMenu(third);
  await third.locator('.menu-item[data-item="sitout"]').click();
  await expect(host.locator(".lobby-watching")).toBeVisible();

  // 민수 is looking at "leave the room?" when the host starts
  await openRoomMenu(second);
  await second.locator('.menu-item[data-item="leave"]').click();
  await expect(second.locator(".leave-dialog")).toBeVisible();
  await host.locator(".lobby-start").click();
  await expect(second.locator(".scr--dice")).toBeVisible({ timeout: 10_000 });
  // the question is still up (now the in-game one), and staying keeps the seat
  await expect(second.getByRole("dialog")).toBeVisible();
  await second.locator(".gf-leave__stay").click();
  await expect(second.getByRole("dialog")).toHaveCount(0);

  await host.locator(".scr--dice .gf-dock").getByRole("button", { name: "시작", exact: true }).click();
  const roll = (page: Page) => page.getByRole("button", { name: "주사위 굴리기" });
  await expect(third.locator('.gf[data-watching="1"]')).toBeVisible({ timeout: 10_000 });
  await roll(host).click();
  await roll(second).click();
  await host.getByRole("button", { name: "최종 결과 보기" }).click({ timeout: 15_000 });
  await expect(third.locator(".scr--results")).toBeVisible({ timeout: 10_000 });

  // "한 판 더": the one who sat out is dealt in without doing anything
  await host.locator(".results-replay").click();
  await host.locator(".scr--dice .gf-dock").getByRole("button", { name: "시작", exact: true }).click({ timeout: 10_000 });
  for (const page of [host, second, third]) {
    await expect(page.locator(".scr--dice .dc-cell")).toHaveCount(3, { timeout: 10_000 });
    await expect(page.locator('.gf[data-watching="1"]')).toHaveCount(0);
  }
  await expect(roll(third)).toBeVisible();

  await closeAll(contexts);
});

test("a friend arriving while the host is still in the setup step is dealt in, not left watching", async ({ browser }) => {
  const { contexts, pages, code } = await openSeats(browser, ["지은", "민수"]);
  const [host, guest] = pages as [Page, Page];
  await pickGame(host, "왕게임");
  await host.locator(".lobby-start").click();
  await expect(host.locator(".scr--king .gf-setup--host")).toBeVisible({ timeout: 10_000 });

  // nothing is dealt yet: the invite page offers a plain join, not "watch"
  const lateContext = await browser.newContext();
  contexts.push(lateContext);
  const late = await lateContext.newPage();
  await late.goto(`/r/${code}`);
  await nicknameInput(late).fill("하준");
  await expect(late.getByRole("button", { name: "참여", exact: true })).toBeVisible();
  await expect(late.locator(".join-note")).toHaveCount(0);
  await nicknameInput(late).press("Enter");

  // seated at the setup table: no watcher chip, three seats for everyone
  await expect(late.locator(".scr--king .gf-setup--guest")).toBeVisible({ timeout: 10_000 });
  await expect(late.locator('.gf[data-watching="1"]')).toHaveCount(0);
  expect(new URL(late.url()).pathname).toBe(`/r/${code}`);
  for (const page of [host, guest, late]) await expect(page.locator(".gf-seat")).toHaveCount(3);

  // the host's choice in setup carries on: the newcomer gets a number like everyone
  await host.locator(".gf-choice", { hasText: "순한맛" }).click();
  await host.locator(".kg-start").click();
  for (const page of [host, guest, late]) {
    await expect(page.locator(".king-composer, .sc-card.is-covered").first()).toBeVisible({ timeout: 10_000 });
  }

  // once dealt, the next arrival watches as before
  const laterContext = await browser.newContext();
  contexts.push(laterContext);
  const later = await laterContext.newPage();
  await later.goto(`/r/${code}`);
  await nicknameInput(later).fill("서연");
  await expect(later.locator(".join-note")).toContainText("다음 게임부터 참여");

  await closeAll(contexts);
});
