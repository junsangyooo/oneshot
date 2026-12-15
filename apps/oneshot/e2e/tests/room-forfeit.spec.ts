import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { closeAll, openSeats, pickGame, toast } from "./helpers/room";

/* 기권 (room:forfeit) — one entry for every ranked game, drawn by the frame.
   Contract: ⋯ menu item `[data-item="forfeit"]` (wide chess / gomoku: the
   same id in `.du-actions`) → confirm dialog "기권할까요?" → button "기권".
   - "remove" games (dice, upstage, allout, stopwatch): the forfeiter leaves
     the table and watches (`.gf[data-watching="1"]`, no dock), the table gets
     a "{name} 기권" toast, and the results list them last with
     `.result-row[data-forfeit="1"]` reading "기권".
   - "module" games (sudoku / loop give-up, chess / gomoku resign): the game's
     own ending ("{winner} 승 · 기권"). */

const openMenu = async (page: Page) => {
  await page.getByRole("button", { name: "메뉴", exact: true }).click();
  await expect(page.getByRole("menu")).toBeVisible();
};

const forfeitViaMenu = async (page: Page) => {
  await openMenu(page);
  await page.locator('[role="menuitem"][data-item="forfeit"]').click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("기권할까요?");
  await dialog.getByRole("button", { name: "기권", exact: true }).click();
};

test("dice: a forfeiter watches the rest and is ranked last as 기권", async ({ browser }) => {
  const { contexts, pages } = await openSeats(browser, ["호스트", "지영", "민수"]);
  const [host, guest, quitter] = pages as [Page, Page, Page];
  const errors: string[] = [];
  quitter.on("pageerror", (error) => errors.push(error.message));
  quitter.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });

  await pickGame(host, "주사위");
  await host.locator(".lobby-start").click();
  await host.locator(".scr--dice .gf-dock").getByRole("button", { name: "시작", exact: true }).click();
  const roll = (page: Page) => page.getByRole("button", { name: "주사위 굴리기" });
  for (const page of pages) await expect(roll(page)).toBeVisible({ timeout: 10_000 });

  // setup is over: everyone seated has the item; it asks first
  await openMenu(quitter);
  await quitter.locator('[role="menuitem"][data-item="forfeit"]').click();
  await quitter.getByRole("dialog").getByRole("button", { name: "계속하기" }).click();
  await expect(quitter.locator(".scr--dice .gf[data-watching='1'], .gf.scr--dice[data-watching='1']")).toHaveCount(0);

  await forfeitViaMenu(quitter);
  // off the table: watching, no dock, the cell gone for everyone
  await expect(quitter.locator(".gf[data-watching='1']")).toBeVisible({ timeout: 10_000 });
  await expect(roll(quitter)).toHaveCount(0);
  await expect(quitter.locator(".gf-dock")).toHaveCount(0);
  await expect(host.locator(".scr--dice .dc-cell")).toHaveCount(2, { timeout: 10_000 });
  await expect(toast(host)).toContainText("민수 기권");
  // a watcher has nothing left to forfeit
  await openMenu(quitter);
  await expect(quitter.locator('[role="menuitem"][data-item="forfeit"]')).toHaveCount(0);
  await quitter.keyboard.press("Escape");

  // the other two finish the round; the results list the forfeiter last
  await roll(host).click();
  await roll(guest).click();
  await host.getByRole("button", { name: "최종 결과 보기" }).click({ timeout: 15_000 });
  for (const page of pages) {
    await expect(page.locator(".scr--results")).toBeVisible({ timeout: 10_000 });
    const rows = page.locator(".results-rows .result-row");
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(2)).toHaveAttribute("data-forfeit", "1");
    await expect(rows.nth(2)).toContainText("민수");
    await expect(rows.nth(2)).toContainText("기권");
    await expect(page.locator('.result-row[data-forfeit="1"]')).toHaveCount(1);
    // never the trophy, never "꼴찌" — and no place number: a dash (C8)
    await expect(rows.nth(2)).not.toHaveClass(/is-first|is-last/);
    await expect(rows.nth(2).locator(".result-row__rank")).toHaveText("—");
    await expect(rows.nth(1).locator(".result-row__rank")).not.toHaveText("—");
  }
  expect(errors, errors.join("\n")).toEqual([]);

  await closeAll(contexts);
});

test("chess: 기권 is the frame's forfeit and ends in the opponent's win", async ({ browser }) => {
  const { contexts, pages } = await openSeats(browser, ["호스트", "지영"]);
  const [host, guest] = pages as [Page, Page];
  await pickGame(host, "체스");
  await host.locator(".lobby-start").click();
  for (const page of pages) await expect(page.locator(".scr--chess .ch-board")).toBeVisible({ timeout: 10_000 });

  // wide screens show it beside the board, narrower ones in the ⋯ menu
  const panel = guest.locator('.du-actions [data-item="forfeit"]');
  if ((await panel.count()) > 0) {
    await panel.click();
    await guest.getByRole("dialog").getByRole("button", { name: "기권", exact: true }).click();
  } else {
    await forfeitViaMenu(guest);
  }
  const hostName = (await host.locator(".du-bar.is-me .du-bar__name").innerText()).trim();
  for (const page of pages) {
    await expect(page.locator(".scr--chess .gf-status__title")).toHaveText(`${hostName} 승 · 기권`, { timeout: 10_000 });
  }
  await expect(toast(host)).toContainText("지영 기권");
  // the room's result: the winner's card, and the reason
  await host.locator(".du-toresult").click();
  await expect(host.locator(".du-result")).toBeVisible();
  await expect(host.locator('.du-card[data-outcome="win"]')).toContainText(hostName);
  await expect(host.locator(".du-result__lead")).toContainText("기권");
  // the results screen has the room's ⋯ menu like every other results screen
  await host.getByRole("button", { name: "메뉴" }).click();
  await expect(host.locator('.menu-item[data-item="leave"]')).toBeVisible();

  // the guest's [방 나가기] opens the room's one leave question, not a second dialog (C7)
  await guest.locator(".du-toresult").click();
  await expect(guest.locator(".du-result")).toBeVisible();
  await guest.locator(".du-result__leave").click();
  await expect(guest.locator(".leave-dialog")).toBeVisible();
  await expect(guest.getByRole("dialog")).toHaveCount(1);
  await guest.locator(".leave-dialog__stay").click();
  await expect(guest.getByRole("dialog")).toHaveCount(0);
  await expect(guest.locator(".du-result")).toBeVisible();

  await closeAll(contexts);
});
