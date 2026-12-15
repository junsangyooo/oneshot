import { expect, test } from "@playwright/test";
import type { Browser, BrowserContext, Page } from "@playwright/test";

/* Chess(체스) journeys (ko locale, default pop theme).
   Requires the dev servers to be running (client + server).

   Contract (client/src/games/chess):
   - lobby: host card `.du-lobby` (chips, `.du-lobby__edit` opens the options sheet
     `.du-setup`; with 3+ in the room `.du-member` buttons say who plays / watches)
   - stage: `.du-stage[data-turn][data-plies]`, bars `.du-bar--top|--bottom[data-color]`
     (`is-me`, `is-turn`), clocks `.ch-clock[data-clock]`
   - board: `.ch-board` (`is-live` when I may move), squares `.ch-sq[data-sq][data-piece]`
     (`is-sel`, `is-target`, `is-capture`, `is-last`, `is-check`), drag ghost `.ch-ghost`,
     promotion `.ch-promo .ch-promo__opt[data-promo]`
   - requests: ⋯ menu items `data-item="takeback|draw|forfeit"` (panel buttons
     `.du-actions [data-item]` on a wide screen), chips `.du-offer[data-offer]`
   - results phase: final board with `.du-toresult`, then `.du-result .du-card[data-outcome]`

   Chess has no hidden information, so there is no secret-isolation journey;
   the watcher journey checks the one asymmetry (a watcher cannot act). */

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

type Sides = { w: Page; b: Page };

/* colours are random unless the host picks them: read them off the bars */
const startChess = async (pages: Page[]): Promise<Sides> => {
  await pages[0]!.locator(".lobby-start").click();
  const sides: Partial<Sides> = {};
  for (const page of pages) {
    await expect(page.locator(".scr--chess .ch-board")).toBeVisible({ timeout: 10_000 });
    const mine = page.locator(".du-bar.is-me");
    if ((await mine.count()) > 0) sides[(await mine.getAttribute("data-color")) as "w" | "b"] = page;
  }
  expect(sides.w && sides.b, "both colours are seated").toBeTruthy();
  return sides as Sides;
};

const sq = (page: Page, name: string) => page.locator(`.ch-sq[data-sq="${name}"]`);
const plies = (page: Page, n: number) => expect(page.locator(`.du-stage[data-plies="${n}"]`)).toBeVisible({ timeout: 10_000 });
const statusTitle = (page: Page) => page.locator(".scr--chess .gf-status__title");

/* tap-to-move, alternating from `first` ply: "e2e4" or "b7a8n" (promotion) */
const play = async (sides: Sides, moves: string[], first = 0): Promise<void> => {
  for (let i = 0; i < moves.length; i += 1) {
    const ply = first + i;
    const page = ply % 2 === 0 ? sides.w : sides.b;
    const move = moves[i]!;
    await expect(page.locator(".ch-board.is-live")).toBeVisible({ timeout: 10_000 });
    await sq(page, move.slice(0, 2)).click();
    await expect(sq(page, move.slice(0, 2))).toHaveClass(/is-sel/);
    await sq(page, move.slice(2, 4)).click();
    if (move[4]) await page.locator(`.ch-promo__opt[data-promo="${move[4]}"]`).click();
    await plies(sides.w, ply + 1);
    await plies(sides.b, ply + 1);
  }
};

/* a request lives in the ⋯ menu, or in the side panel on a wide screen */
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

const centerOf = async (page: Page, name: string) => {
  const box = (await sq(page, name).boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};

test("fool's mate: an illegal move is refused, a full game reaches the result", async ({ browser }) => {
  const { contexts, pages, code } = await openSeats(browser, ["호스트", "지영"]);
  await pickGame(pages[0]!, "체스");
  // two people: nobody to seat out, the card only shows the options
  await expect(pages[0]!.locator(".du-lobby")).toBeVisible();
  await expect(pages[0]!.locator(".du-member")).toHaveCount(0);
  const sides = await startChess(pages);
  const nameOf = async (page: Page) => (await page.locator(".du-bar.is-me .du-bar__name").innerText()).trim();

  // my colour is at the bottom of my own board
  await expect(sides.w.locator(".ch-board")).toHaveAttribute("data-flipped", "0");
  await expect(sides.b.locator(".ch-board")).toHaveAttribute("data-flipped", "1");
  await expect(statusTitle(sides.w)).toHaveText("내 차례");
  await expect(statusTitle(sides.b)).toHaveText(`${await nameOf(sides.w)} 차례`);

  // legal squares come from the engine: the f-pawn has exactly two
  await sq(sides.w, "f2").click();
  await expect(sides.w.locator(".ch-sq.is-target")).toHaveCount(2);
  // an illegal target is refused: nothing moves, the piece is put down
  await sq(sides.w, "f5").click();
  await expect(sides.w.locator(".ch-sq.is-sel")).toHaveCount(0);
  await expect(sq(sides.w, "f2")).toHaveAttribute("data-piece", "wp");
  await plies(sides.w, 0);
  // not my turn: black's board does not react at all
  await expect(sides.b.locator(".ch-board.is-live")).toHaveCount(0);
  await sq(sides.b, "e7").click();
  await expect(sides.b.locator(".ch-sq.is-sel")).toHaveCount(0);

  await play(sides, ["f2f3", "e7e5", "g2g4"]);
  await expect(sq(sides.b, "g4")).toHaveClass(/is-last/);
  await play(sides, ["d8h4"], 3);

  // checkmate ends the game: the final board first, with the reason on the status line
  const winner = await nameOf(sides.b);
  for (const page of [sides.w, sides.b]) {
    await expect(statusTitle(page)).toHaveText(`${winner} 승 · 체크메이트`, { timeout: 10_000 });
    await expect(sq(page, "e1")).toHaveClass(/is-check/);
    await expect(page.locator(".ch-board.is-live")).toHaveCount(0);
    await expect(page.locator(".ch-moves .is-last")).toHaveText("Qh4#");
    expect(page.url(), "the address still points at this room").toContain(`/r/${code}`);
  }
  await sides.b.locator(".du-toresult").click();
  await expect(sides.b.locator(".du-result__headline")).toHaveText(`${winner} 승!`);
  await expect(sides.b.locator(".du-result__detail")).toHaveText("체크메이트 · 2수");
  await expect(sides.b.locator('.du-card[data-outcome="win"] .du-card__nick')).toHaveText(winner);
  await expect(sides.b.locator('.du-card[data-outcome="lose"]')).toHaveCount(1);
  // back to the board and forth again
  await sides.b.locator(".du-result__board").click();
  await expect(sq(sides.b, "h4")).toHaveAttribute("data-piece", "bq");

  for (const context of contexts) await context.close();
});

test("promotion: the picker opens on the promotion square and under-promotion works", async ({ browser }) => {
  const { contexts, pages } = await openSeats(browser, ["호스트", "지영"]);
  await pickGame(pages[0]!, "체스");
  const sides = await startChess(pages);

  await play(sides, ["e2e4", "d7d5", "e4d5", "c7c6", "d5c6", "g8f6", "c6b7", "f6d7"]);
  // captured pieces and the material lead show on the bars (white took three pawns)
  await expect(sides.w.locator(".du-bar.is-me .du-bar__taken .ch-pc")).toHaveCount(3);
  await expect(sides.w.locator(".du-bar.is-me .du-bar__lead")).toHaveText("+3");

  await sq(sides.w, "b7").click();
  await expect(sq(sides.w, "a8")).toHaveClass(/is-capture/);
  await sq(sides.w, "a8").click();
  const picker = sides.w.locator(".ch-promo");
  await expect(picker).toBeVisible();
  await expect(picker.locator(".ch-promo__opt")).toHaveCount(4);
  // anchored to the promotion file, and nothing has been sent yet
  const target = (await sq(sides.w, "a8").boundingBox())!;
  const anchor = (await picker.boundingBox())!;
  expect(Math.abs(anchor.x - target.x)).toBeLessThan(target.width);
  expect(Math.abs(anchor.y - target.y)).toBeLessThan(target.height);
  await plies(sides.b, 8);

  // Esc backs out without moving
  await sides.w.keyboard.press("Escape");
  await expect(picker).toHaveCount(0);
  await expect(sq(sides.w, "b7")).toHaveAttribute("data-piece", "wp");

  await play(sides, ["b7a8n"], 8);
  for (const page of [sides.w, sides.b]) {
    await expect(sq(page, "a8")).toHaveAttribute("data-piece", "wn");
    await expect(page.locator(".ch-moves .is-last")).toHaveText("bxa8=N");
  }

  for (const context of contexts) await context.close();
});

test("drag and drop: a refused drop snaps back, Esc cancels, the keyboard can move", async ({ browser }) => {
  const { contexts, pages } = await openSeats(browser, ["호스트", "지영"]);
  await pickGame(pages[0]!, "체스");
  const sides = await startChess(pages);
  const white = sides.w;

  // drag e2 onto e5 (not a legal square): the ghost follows, then flies home
  const from = await centerOf(white, "e2");
  const bad = await centerOf(white, "e5");
  await white.mouse.move(from.x, from.y);
  await white.mouse.down();
  await expect(sq(white, "e2")).toHaveClass(/is-sel/); // picked up on press, before any movement
  await white.mouse.move(bad.x, bad.y, { steps: 6 });
  await expect(white.locator(".ch-ghost")).toHaveCount(1);
  await expect(sq(white, "e2")).toHaveClass(/is-origin/);
  await expect(sq(white, "e5")).toHaveClass(/is-over-no/);
  await white.mouse.up();
  await expect(white.locator(".ch-ghost")).toHaveCount(0, { timeout: 2_000 });
  await expect(sq(white, "e2")).toHaveAttribute("data-piece", "wp");
  await plies(white, 0);

  // Esc in the middle of a drag: same way home, nothing in hand afterwards
  await white.mouse.move(from.x, from.y);
  await white.mouse.down();
  const good = await centerOf(white, "e4");
  await white.mouse.move(good.x, good.y, { steps: 6 });
  await expect(sq(white, "e4")).toHaveClass(/is-over-ok/);
  await white.keyboard.press("Escape");
  await white.mouse.up();
  await expect(white.locator(".ch-ghost")).toHaveCount(0, { timeout: 2_000 });
  await expect(white.locator(".ch-sq.is-sel")).toHaveCount(0);
  await plies(white, 0);

  // a legal drop moves
  await white.mouse.move(from.x, from.y);
  await white.mouse.down();
  await white.mouse.move(good.x, good.y, { steps: 6 });
  await white.mouse.up();
  await plies(sides.b, 1);
  await expect(sq(sides.b, "e4")).toHaveAttribute("data-piece", "wp");

  // keyboard: Enter picks up, arrows walk, Enter drops
  const black = sides.b;
  await sq(black, "e7").focus();
  await black.keyboard.press("Enter");
  await expect(sq(black, "e7")).toHaveClass(/is-sel/);
  // black sits at the bottom of a flipped board: e5 is two rows up
  await black.keyboard.press("ArrowUp");
  await black.keyboard.press("ArrowUp");
  await expect(sq(black, "e5")).toBeFocused();
  await black.keyboard.press("Enter");
  await plies(white, 2);
  await expect(sq(white, "e5")).toHaveAttribute("data-piece", "bp");

  for (const context of contexts) await context.close();
});

test("three in the room: one watches and cannot act; a draw offer is a chip, accepted", async ({ browser }) => {
  const { contexts, pages } = await openSeats(browser, ["호스트", "지영", "민수"]);
  const host = pages[0]!;
  await pickGame(host, "체스");

  // two play and the third watches: the game is never "too many" and the start is not locked.
  // The card says who plays — the host and the first to join — and the host can change it.
  await expect(host.locator(".du-member")).toHaveCount(3);
  await expect(host.locator(".du-lobby__seats")).not.toHaveClass(/is-bad/);
  await expect(host.locator(".du-lobby__seats")).toHaveText("2명 대국 · 1명 관전");
  await expect(host.locator('.du-member[data-member="호스트"]')).toHaveAttribute("aria-pressed", "true");
  await expect(host.locator('.du-member[data-member="지영"]')).toHaveAttribute("aria-pressed", "true");
  await expect(host.locator('.du-member[data-member="민수"]')).toHaveAttribute("aria-pressed", "false");
  await expect(host.locator(".lobby-start")).toBeEnabled();
  // tapping the watcher gives them the second seat, tapping again gives it back
  await host.locator('.du-member[data-member="민수"]').click();
  await expect(host.locator('.du-member[data-member="민수"]')).toHaveAttribute("aria-pressed", "true");
  await expect(host.locator('.du-member[data-member="지영"]')).toHaveAttribute("aria-pressed", "false");
  await host.locator('.du-member[data-member="지영"]').click();
  await expect(host.locator('.du-member[data-member="지영"]')).toHaveAttribute("aria-pressed", "true");
  await expect(host.locator('.du-member[data-member="민수"]')).toHaveAttribute("aria-pressed", "false");
  await expect(host.locator(".lobby-start")).toBeEnabled();

  // a clock from the options sheet
  await host.locator(".du-lobby__edit").click();
  await host.locator(".du-setup").getByRole("radio", { name: "10분", exact: true }).click();
  await host.locator(".du-setup").getByRole("button", { name: "닫기" }).last().click();
  await expect(host.locator(".du-lobby__time")).toHaveText("10분");
  // guests read the same card (who plays, the clock) but have nothing to press on it
  for (const guest of [pages[1]!, pages[2]!]) {
    await expect(guest.locator(".du-lobby__time")).toHaveText("10분");
    await expect(guest.locator(".du-lobby__seats")).toHaveText("2명 대국 · 1명 관전");
    await expect(guest.locator(".du-lobby__edit")).toHaveCount(0);
    await expect(guest.locator(".du-lobby button")).toHaveCount(0);
  }

  const sides = await startChess(pages);
  const watcher = pages[2]!;

  // the watcher sees the same board, white at the bottom, and cannot touch it
  await expect(watcher.locator(".gf-spectating")).toBeVisible();
  await expect(watcher.locator(".ch-board")).toHaveAttribute("data-flipped", "0");
  await expect(watcher.locator(".ch-board.is-live")).toHaveCount(0);
  await expect(watcher.locator(".du-bar.is-me")).toHaveCount(0);
  await sq(watcher, "e2").click();
  await expect(watcher.locator(".ch-sq.is-sel")).toHaveCount(0);
  await expect(watcher.locator(".ch-sq.is-target")).toHaveCount(0);
  await watcher.getByRole("button", { name: "메뉴", exact: true }).click();
  await expect(watcher.locator('[data-item="draw"], [data-item="forfeit"], [data-item="takeback"]')).toHaveCount(0);
  await watcher.keyboard.press("Escape");
  // players see how many are watching
  await expect(sides.w.locator(".du-watchers")).toContainText("1");

  // both clocks start at 10:00 and only the side to move runs
  await expect(sides.w.locator('.ch-clock[data-clock="b"]')).toHaveText("10:00");
  await expect(sides.w.locator('.ch-clock[data-clock="w"]')).toHaveClass(/is-run/);
  await expect(sides.w.locator('.ch-clock[data-clock="w"]')).not.toHaveText("10:00", { timeout: 5_000 });

  await play(sides, ["e2e4", "e7e5"]);
  await expect(watcher.locator(".du-stage")).toHaveAttribute("data-plies", "2");

  // black offers a draw: white gets a chip, not a modal — the board stays usable
  // and stays exactly where it was (a chip that pushes the board mis-aims the next tap)
  const boardBefore = (await sides.w.locator(".ch-board").boundingBox())!;
  await request(sides.b, "draw");
  const chip = sides.w.locator('.du-offer[data-offer="draw"]');
  await expect(chip).toBeVisible();
  const boardAfter = (await sides.w.locator(".ch-board").boundingBox())!;
  expect(boardAfter.y, "the board does not move when an offer arrives").toBe(boardBefore.y);
  expect(boardAfter.height).toBe(boardBefore.height);
  await expect(chip.locator(".du-offer__yes")).toBeVisible();
  await expect(sides.b.locator('.du-offer[data-offer="draw"] .du-offer__cancel')).toBeVisible();
  // the watcher reads it but has nothing to press
  await expect(watcher.locator('.du-offer[data-offer="draw"]')).toBeVisible();
  await expect(watcher.locator(".du-offer .ui-btn")).toHaveCount(0);
  const reachable = await sides.w.evaluate(() => {
    const el = document.querySelector('.ch-sq[data-sq="g1"]')!;
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !!hit && (el.contains(hit) || hit.contains(el));
  });
  expect(reachable, "the board is not covered while the offer is open").toBe(true);
  await sq(sides.w, "g1").click();
  await expect(sq(sides.w, "g1")).toHaveClass(/is-sel/);
  await sq(sides.w, "g1").click();

  await chip.locator(".du-offer__yes").click();
  for (const page of pages) {
    await expect(statusTitle(page)).toHaveText("무승부 · 합의", { timeout: 10_000 });
  }
  await sides.w.locator(".du-toresult").click();
  await expect(sides.w.locator(".du-result__headline")).toHaveText("무승부");
  await expect(sides.w.locator('.du-card[data-outcome="draw"]')).toHaveCount(2);

  // "한 판 더": the same two play again, the third still watches, and no error toast shows
  if (host !== sides.w) await host.locator(".du-toresult").click();
  await host.locator(".du-result__replay").click();
  for (const page of pages) await expect(page.locator('.du-stage[data-plies="0"]')).toBeVisible({ timeout: 10_000 });
  await expect(watcher.locator(".gf-spectating")).toBeVisible();
  await host.waitForTimeout(600);
  await expect(host.locator(".ui-toast")).toHaveCount(0);

  for (const context of contexts) await context.close();
});

test("touch: tapping the promotion square opens the picker instead of queening", async ({ browser }) => {
  const contexts: BrowserContext[] = [];
  const pages: Page[] = [];
  for (let i = 0; i < 2; i += 1) {
    const context = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
    await context.addInitScript(() => localStorage.setItem("oneshot.fullscreen", "off"));
    contexts.push(context);
    pages.push(await context.newPage());
  }
  const code = await createRoom(pages[0]!, "호스트");
  await joinRoom(pages[1]!, code, "지영");
  await pickGame(pages[0]!, "체스");
  const sides = await startChess(pages);
  await play(sides, ["e2e4", "d7d5", "e4d5", "c7c6", "d5c6", "g8f6", "c6b7", "f6d7"]);

  // a real tap: pointerdown/up on the square, then the click the same finger produces —
  // which used to land on the queen that had just appeared under it
  await sq(sides.w, "b7").tap();
  await expect(sq(sides.w, "a8")).toHaveClass(/is-capture/);
  await sq(sides.w, "a8").tap();
  const picker = sides.w.locator(".ch-promo");
  await expect(picker).toBeVisible();
  await sides.w.waitForTimeout(500);
  await expect(picker).toBeVisible();
  await plies(sides.b, 8);
  await expect(sq(sides.w, "b7")).toHaveAttribute("data-piece", "wp");

  await picker.locator('.ch-promo__opt[data-promo="n"]').tap();
  await plies(sides.b, 9);
  for (const page of [sides.w, sides.b]) await expect(sq(page, "a8")).toHaveAttribute("data-piece", "wn");

  for (const context of contexts) await context.close();
});

test("rematch with picked colours swaps sides, and the lock on a repeated request says why", async ({ browser }) => {
  const { contexts, pages } = await openSeats(browser, ["호스트", "지영"]);
  const [host, guest] = pages as [Page, Page];
  await pickGame(host, "체스");
  await host.locator(".du-lobby__edit").click();
  await host.locator(".du-setup").getByRole("radio", { name: "선택", exact: true }).click();
  await host.locator(".du-setup").getByRole("button", { name: "닫기" }).last().click();
  await expect(host.locator(".du-lobby__color")).toHaveText("백 호스트 · 흑 지영");
  // the guest reads the same choice before the game starts
  await expect(guest.locator(".du-lobby__color")).toHaveText("백 호스트 · 흑 지영");

  const sides = await startChess(pages);
  expect(sides.w).toBe(host);
  await play(sides, ["e2e4"]);

  // white asks to take back, black says no: white is told, and asking again is locked with the reason
  await request(sides.w, "takeback");
  await sides.b.locator('.du-offer[data-offer="takeback"] .du-offer__no').click();
  await expect(sides.w.locator(".ui-toast")).toHaveText("무르기 · 거절됨");
  await expect(sides.w.locator(".du-offer")).toHaveCount(0);
  const panel = sides.w.locator('.du-actions [data-item="takeback"]');
  if ((await panel.count()) > 0) {
    await expect(panel).toBeDisabled();
    await expect(panel).toContainText("한 수 둔 뒤 가능");
  } else {
    await sides.w.getByRole("button", { name: "메뉴", exact: true }).click();
    const item = sides.w.locator('[role="menuitem"][data-item="takeback"]');
    await expect(item).toBeDisabled();
    await expect(item).toContainText("한 수 둔 뒤 가능");
    await sides.w.keyboard.press("Escape");
  }

  await request(sides.w, "resign");
  await sides.w.getByRole("dialog").getByRole("button", { name: "기권", exact: true }).click();
  await host.locator(".du-toresult").click();
  await host.locator(".du-result__replay").click();
  for (const page of pages) await expect(page.locator('.du-stage[data-plies="0"]')).toBeVisible({ timeout: 10_000 });
  // the sides swapped: the host now has black
  await expect(host.locator(".du-bar.is-me")).toHaveAttribute("data-color", "b");
  await expect(guest.locator(".du-bar.is-me")).toHaveAttribute("data-color", "w");
  await host.waitForTimeout(600);
  await expect(host.locator(".ui-toast")).toHaveCount(0);

  for (const context of contexts) await context.close();
});

test("takeback needs the other side; resign asks first and ends the game", async ({ browser }) => {
  const { contexts, pages } = await openSeats(browser, ["호스트", "지영"]);
  await pickGame(pages[0]!, "체스");
  const sides = await startChess(pages);

  await play(sides, ["e2e4"]);
  await request(sides.w, "takeback");
  await expect(sides.w.locator('.du-offer[data-offer="takeback"] .du-offer__cancel')).toBeVisible();
  await sides.b.locator('.du-offer[data-offer="takeback"] .du-offer__yes').click();
  await plies(sides.w, 0);
  await expect(sq(sides.w, "e2")).toHaveAttribute("data-piece", "wp");
  await expect(sides.w.locator(".ch-board.is-live")).toBeVisible();

  await request(sides.w, "resign");
  const dialog = sides.w.getByRole("dialog");
  await expect(dialog).toContainText("기권할까요?");
  await dialog.getByRole("button", { name: "취소" }).click();
  await plies(sides.w, 0);
  await expect(sides.w.locator(".du-toresult")).toHaveCount(0);

  await request(sides.w, "resign");
  await sides.w.getByRole("dialog").getByRole("button", { name: "기권", exact: true }).click();
  const winner = (await sides.b.locator(".du-bar.is-me .du-bar__name").innerText()).trim();
  for (const page of [sides.w, sides.b]) {
    await expect(statusTitle(page)).toHaveText(`${winner} 승 · 기권`, { timeout: 10_000 });
  }

  for (const context of contexts) await context.close();
});
