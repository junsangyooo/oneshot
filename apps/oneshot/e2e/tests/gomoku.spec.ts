import { expect, test } from "@playwright/test";
import type { Browser, BrowserContext, Page } from "@playwright/test";

/* Gomoku(오목) journeys (ko locale, default pop theme).
   Requires the dev servers to be running (client + server).

   Contract (client/src/games/gomoku):
   - lobby: host card `.du-lobby` (`.du-lobby__edit` opens the options sheet `.du-setup`;
     with 3+ in the room `.du-member` buttons say who plays / watches)
   - stage: `.du-stage[data-turn][data-moves][data-rule]`, bars `.du-bar[data-color]`
   - board: `.go-board` (`is-live` when I may place), points `.go-pt[data-x][data-y]`
     (`has-stone` + `data-stone`, `is-preview`, `is-banned`, `is-last`, `is-win`)
   - placing: tap a point → preview, then `.go-place` (cancel `.go-cancel`); on a wide
     screen with a mouse a click places directly and there is no dock
   - requests: ⋯ menu items `data-item` (panel `.du-actions` on wide), chips `.du-offer[data-offer]`
   - results phase: final board with `.du-toresult`, then `.du-result .du-card[data-outcome]`

   Gomoku has no hidden information, so there is no secret-isolation journey;
   the watcher journey checks the one asymmetry (a watcher cannot place). */

const nicknameInput = (page: Page) => page.getByLabel("닉네임", { exact: true });

const pickGame = async (host: Page, title: string): Promise<void> => {
  if ((await host.locator(".selected-game__name").innerText()).trim() !== title) {
    const change = host.locator(".selected-game__change");
    if (await change.isVisible()) await change.click();
    await host
      .locator(
        `.picker .ui-gamecard:has(.ui-gamecard__name:text-is("${title}")), .picker .picker-unfit:has(.picker-unfit__name:text-is("${title}"))`,
      )
      .click();
    await host.locator(".detail-pick").click();
  }
  await expect(host.locator(".selected-game__name")).toHaveText(title);
};

const createRoom = async (page: Page, nickname: string): Promise<string> => {
  await page.goto("/");
  await nicknameInput(page).fill(nickname);
  await page.getByRole("button", { name: "방 만들기" }).click();
  await expect(page.locator(".scr--lobby")).toBeVisible({ timeout: 10_000 });
  return (await page.locator(".room-code").first().innerText()).trim();
};

const joinRoom = async (page: Page, code: string, nickname: string): Promise<void> => {
  await page.goto(`/r/${code}`);
  await nicknameInput(page).fill(nickname);
  await page.getByRole("button", { name: "참여", exact: true }).click();
  await expect(page.locator(".scr--lobby")).toBeVisible({ timeout: 10_000 });
};

const openSeats = async (browser: Browser, names: string[]) => {
  const contexts: BrowserContext[] = [];
  const pages: Page[] = [];
  for (let i = 0; i < names.length; i += 1) {
    const context = await browser.newContext();
    await context.addInitScript(() => localStorage.setItem("oneshot.fullscreen", "off"));
    contexts.push(context);
    pages.push(await context.newPage());
  }
  const code = await createRoom(pages[0]!, names[0]!);
  for (let i = 1; i < names.length; i += 1) await joinRoom(pages[i]!, code, names[i]!);
  return { contexts, pages, code };
};

/* options sheet: pick one segment by its label */
const setOption = async (host: Page, label: string): Promise<void> => {
  await host.locator(".du-lobby__edit").click();
  await host.locator(".du-setup").getByRole("radio", { name: label, exact: true }).click();
  await host.locator(".du-setup").getByRole("button", { name: "닫기" }).last().click();
};

type Sides = { black: Page; white: Page };

const startGomoku = async (pages: Page[]): Promise<Sides> => {
  await pages[0]!.locator(".lobby-start").click();
  const sides: Partial<Sides> = {};
  for (const page of pages) {
    await expect(page.locator(".scr--gomoku .go-board")).toBeVisible({ timeout: 10_000 });
    const mine = page.locator(".du-bar.is-me");
    if ((await mine.count()) > 0) sides[(await mine.getAttribute("data-color")) as "black" | "white"] = page;
  }
  expect(sides.black && sides.white, "both colours are seated").toBeTruthy();
  return sides as Sides;
};

const pt = (page: Page, x: number, y: number) => page.locator(`.go-pt[data-x="${x}"][data-y="${y}"]`);
const moves = (page: Page, n: number) => expect(page.locator(`.du-stage[data-moves="${n}"]`)).toBeVisible({ timeout: 10_000 });
const statusTitle = (page: Page) => page.locator(".scr--gomoku .gf-status__title");
/** wide screen + mouse: a click places at once and there is no confirm dock */
const isDirect = async (page: Page): Promise<boolean> =>
  (await page.locator('.gf[data-band="wide"]').count()) > 0 && (await page.evaluate(() => matchMedia("(hover: hover) and (pointer: fine)").matches));

const place = async (page: Page, x: number, y: number): Promise<void> => {
  await expect(page.locator(".go-board.is-live")).toBeVisible({ timeout: 10_000 });
  await pt(page, x, y).click();
  if (!(await isDirect(page))) {
    await expect(pt(page, x, y)).toHaveClass(/is-preview/);
    await page.locator(".go-place").click();
  }
};

/* alternate from black (or from `first` moves in) */
const play = async (sides: Sides, points: Array<[number, number]>, first = 0): Promise<void> => {
  for (let i = 0; i < points.length; i += 1) {
    const n = first + i;
    await place(n % 2 === 0 ? sides.black : sides.white, points[i]![0], points[i]![1]);
    await moves(sides.black, n + 1);
    await moves(sides.white, n + 1);
  }
};

/* 기권 is the frame's forfeit item (room:forfeit), in the ⋯ menu or the wide panel */
const request = async (page: Page, kind: "takeback" | "draw" | "resign"): Promise<void> => {
  const id = kind === "resign" ? "forfeit" : kind;
  const panel = page.locator(`.du-actions [data-item="${id}"]`);
  if ((await panel.count()) > 0) {
    await panel.click();
    return;
  }
  await page.getByRole("button", { name: "메뉴", exact: true }).click();
  await page.locator(`[role="menuitem"][data-item="${id}"]`).click();
};

test("five in a row: tap, preview, confirm — a full game reaches the result", async ({ browser }) => {
  const { contexts, pages, code } = await openSeats(browser, ["호스트", "지영"]);
  await pickGame(pages[0]!, "오목");
  await expect(pages[0]!.locator(".du-lobby__rule")).toHaveText("렌주");
  await expect(pages[0]!.locator(".du-member")).toHaveCount(0);
  const sides = await startGomoku(pages);
  const { black, white } = sides;
  const direct = await isDirect(black);
  const blackName = (await black.locator(".du-bar.is-me .du-bar__name").innerText()).trim();

  await expect(black.locator(".go-pt")).toHaveCount(225);
  await expect(statusTitle(white)).toHaveText(`${blackName} 차례`);
  // not my turn: the board does not react
  await expect(white.locator(".go-board.is-live")).toHaveCount(0);
  await pt(white, 7, 7).click();
  await expect(white.locator(".go-pt.is-preview, .go-pt.has-stone")).toHaveCount(0);

  if (direct) {
    await expect(statusTitle(black)).toHaveText("내 차례");
    await expect(black.locator(".gf-dock")).toHaveCount(0);
    await pt(black, 3, 7).click();
  } else {
    // a tap only previews; the confirm is locked until a point is picked, and cancel lets go
    await expect(statusTitle(black)).toHaveText("내 차례 · 자리 선택");
    await expect(black.locator(".go-place")).toBeDisabled();
    await pt(black, 10, 10).click();
    await expect(pt(black, 10, 10)).toHaveClass(/is-preview/);
    await expect(statusTitle(black)).toHaveText("내 차례");
    await moves(white, 0);
    await black.locator(".go-cancel").click();
    await expect(black.locator(".go-pt.is-preview")).toHaveCount(0);
    await expect(black.locator(".go-place")).toBeDisabled();
    await place(black, 3, 7);
  }
  await moves(white, 1);
  await expect(pt(white, 3, 7)).toHaveAttribute("data-stone", "black");
  await expect(pt(white, 3, 7)).toHaveClass(/is-last/);

  // an occupied point is not playable
  await pt(white, 3, 7).click();
  await expect(white.locator(".go-pt.is-preview")).toHaveCount(0);
  await moves(white, 1);

  await play(sides, [[3, 8], [4, 7], [4, 8], [5, 7], [5, 8], [6, 7], [6, 8], [7, 7]], 1);

  for (const page of [black, white]) {
    await expect(statusTitle(page)).toHaveText(`${blackName} 승 · 5목`, { timeout: 10_000 });
    await expect(page.locator(".go-pt.is-win")).toHaveCount(5);
    await expect(page.locator(".go-pt.is-dim")).toHaveCount(4);
    await expect(page.locator(".go-board.is-live")).toHaveCount(0);
    expect(page.url(), "the address still points at this room").toContain(`/r/${code}`);
  }
  // the number toggle labels every stone in order
  await white.locator(".du-bar .ui-toggle").click();
  await expect(white.locator(".go-pt__n")).toHaveCount(9);
  await expect(pt(white, 7, 7).locator(".go-pt__n")).toHaveText("9");

  await white.locator(".du-toresult").click();
  await expect(white.locator(".du-result__headline")).toHaveText(`${blackName} 승!`);
  await expect(white.locator(".du-result__detail")).toHaveText("5목 · 9수 · 렌주");
  await expect(white.locator('.du-card[data-outcome="win"] .du-card__nick')).toHaveText(blackName);

  for (const context of contexts) await context.close();
});

test("renju: black's forbidden point is marked, says why, and cannot be confirmed", async ({ browser }) => {
  const { contexts, pages } = await openSeats(browser, ["호스트", "지영"]);
  await pickGame(pages[0]!, "오목");
  const sides = await startGomoku(pages);
  const { black, white } = sides;

  // black: two in a row + two in a column that meet at (9,7) → a double three there
  await play(sides, [[7, 7], [0, 0], [8, 7], [2, 0], [9, 8], [4, 0], [9, 9], [0, 2]]);
  await expect(pt(black, 9, 7)).toHaveClass(/is-banned/);
  // white is never restricted and sees no marks on its own turn
  await expect(statusTitle(black)).toHaveText(/내 차례/);

  await pt(black, 9, 7).click();
  await expect(statusTitle(black)).toHaveText("삼삼 금수 · 다른 자리");
  if (!(await isDirect(black))) {
    await expect(black.locator(".go-place")).toBeDisabled();
    await black.locator(".go-place").click({ force: true });
  }
  await moves(white, 8);
  await expect(pt(white, 9, 7)).not.toHaveClass(/has-stone/);

  // any other point still works
  await place(black, 12, 12);
  await moves(white, 9);
  await expect(white.locator(".go-pt.is-banned")).toHaveCount(0);

  for (const context of contexts) await context.close();
});

test("three in the room: one watches and cannot place; takeback and draw are chips", async ({ browser }) => {
  const { contexts, pages } = await openSeats(browser, ["호스트", "지영", "민수"]);
  const host = pages[0]!;
  await pickGame(host, "오목");
  // three in the room: the game is listed as playable and the start is not locked —
  // the host and the first to join play, the third watches
  await expect(host.locator(".du-lobby__seats")).toHaveText("2명 대국 · 1명 관전");
  await expect(host.locator('.du-member[data-member="민수"]')).toHaveAttribute("aria-pressed", "false");
  await expect(host.locator(".lobby-start")).toBeEnabled();
  // the host takes black, freestyle rule
  await setOption(host, "자유");
  await setOption(host, "호스트");
  await expect(host.locator(".du-lobby__rule")).toHaveText("자유");

  const sides = await startGomoku(pages);
  const { black, white } = sides;
  expect(black, "the host asked for black").toBe(host);
  const watcher = pages[2]!;
  await expect(black.locator(".du-stage")).toHaveAttribute("data-rule", "freestyle");

  await expect(watcher.locator(".gf-spectating")).toBeVisible();
  await expect(watcher.locator(".go-board.is-live")).toHaveCount(0);
  await expect(watcher.locator(".gf-dock")).toHaveCount(0);
  await pt(watcher, 7, 7).click();
  await expect(watcher.locator(".go-pt.is-preview, .go-pt.has-stone")).toHaveCount(0);
  await expect(black.locator(".du-watchers")).toContainText("1");

  await play(sides, [[7, 7], [8, 8]]);
  await expect(watcher.locator(".du-stage")).toHaveAttribute("data-moves", "2");

  // black asks to take its move back: white answers on a chip, the board stays usable
  await request(black, "takeback");
  await expect(black.locator('.du-offer[data-offer="takeback"] .du-offer__cancel')).toBeVisible();
  const chip = white.locator('.du-offer[data-offer="takeback"]');
  await expect(chip).toBeVisible();
  await expect(watcher.locator(".du-offer .ui-btn")).toHaveCount(0);
  await chip.locator(".du-offer__yes").click();
  // black's stone and white's reply are both lifted: black is to move again
  await moves(black, 0);
  await moves(watcher, 0);
  await expect(black.locator(".go-board.is-live")).toBeVisible();

  // a declined draw leaves the game running; an accepted one ends it
  await request(white, "draw");
  await black.locator('.du-offer[data-offer="draw"] .du-offer__no').click();
  await expect(black.locator(".du-offer")).toHaveCount(0);
  await expect(white.locator(".du-offer")).toHaveCount(0);
  // the one who asked is told it was declined (the chip does not just vanish)
  await expect(white.locator(".ui-toast")).toHaveText("무승부 · 거절됨");
  await request(black, "draw");
  await white.locator('.du-offer[data-offer="draw"] .du-offer__yes').click();
  for (const page of pages) {
    await expect(statusTitle(page)).toHaveText("무승부 · 합의", { timeout: 10_000 });
  }
  await watcher.locator(".du-toresult").click();
  await expect(watcher.locator('.du-card[data-outcome="draw"]')).toHaveCount(2);

  for (const context of contexts) await context.close();
});

test("move timer: the clock shows, and running out loses the game", async ({ browser }) => {
  test.setTimeout(60_000);
  const { contexts, pages } = await openSeats(browser, ["호스트", "지영"]);
  await pickGame(pages[0]!, "오목");
  await setOption(pages[0]!, "15초");
  await expect(pages[0]!.locator(".du-lobby__time")).toHaveText("15초");
  const sides = await startGomoku(pages);
  const whiteName = (await sides.white.locator(".du-bar.is-me .du-bar__name").innerText()).trim();

  await expect(sides.black.locator(".gf-timer")).toBeVisible();
  // nobody moves: a client reports the deadline and the server ends the game
  for (const page of [sides.black, sides.white]) {
    await expect(statusTitle(page)).toHaveText(`${whiteName} 승 · 시간 초과`, { timeout: 25_000 });
  }

  for (const context of contexts) await context.close();
});

test("resign asks first", async ({ browser }) => {
  const { contexts, pages } = await openSeats(browser, ["호스트", "지영"]);
  await pickGame(pages[0]!, "오목");
  const sides = await startGomoku(pages);
  await request(sides.white, "resign");
  const dialog = sides.white.getByRole("dialog");
  await expect(dialog).toContainText("기권할까요?");
  await dialog.getByRole("button", { name: "취소" }).click();
  await expect(sides.white.locator(".du-toresult")).toHaveCount(0);
  await request(sides.white, "resign");
  await sides.white.getByRole("dialog").getByRole("button", { name: "기권", exact: true }).click();
  const blackName = (await sides.black.locator(".du-bar.is-me .du-bar__name").innerText()).trim();
  await expect(statusTitle(sides.black)).toHaveText(`${blackName} 승 · 기권`, { timeout: 10_000 });
  for (const context of contexts) await context.close();
});
