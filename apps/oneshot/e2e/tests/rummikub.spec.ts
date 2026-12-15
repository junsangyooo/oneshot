import { expect, test } from "@playwright/test";
import type { Browser, Page } from "@playwright/test";

// The tile game is hidden from the picker (catalog status "coming_soon") until
// its drag lag and UI are reworked; these journeys come back with it.
test.skip(true, "tile game hidden: coming_soon until the UI rework");

/* TILE (Rummikub) — locks in the first-time-player fixes:
   the rotate wall must never trap a desktop window, the long-press set-select
   must survive letting go, a cancelled drag must put the tiles back, and the
   action column must not overflow a phone.
   Requires the dev servers (client :5173 + server :2567) to be running.

   Selector contract (game frame + this game's stage):
   frame   .gf-status__title · .gf-timer · .gf-seat(.is-turn .is-me) · .gf-vote · ⋯ menu role=menuitem · .gf-rules
   stage   .rk-rail (immersive layouts) · .rk-board · .rk-meld · [data-drop="new"] · .rk-zoom
   hand    .rk-rack .rk-tilebtn > .rk-tile(.is-sel .is-press .is-dragging)
   actions .rk-main(.is-commit) + .rk-mainsub · .rk-undo · .rk-sort · .rk-zoombtn
   The desktop project runs the immersive layout (rail · board · action column);
   the phone project runs the folded one behind the rotate offer. */

const nicknameInput = (page: Page) => page.getByLabel("닉네임", { exact: true });

// Lobby picker contract: open the game's detail from the list (a sheet below
// 1180px, inline above it), then "선택". The room's default game is
// already selected and has no pick button, so there is nothing to do for it.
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

// Games auto-fullscreen on touch devices; a fullscreen window can't be resized,
// which would break the viewport assertions below. Opt every test context out.
const gameContext = async (browser: Browser) => {
  const ctx = await browser.newContext();
  await ctx.addInitScript(() => localStorage.setItem("oneshot.fullscreen", "off"));
  return ctx;
};

const createRoom = async (page: Page, nickname: string): Promise<string> => {
  await page.goto("/");
  await nicknameInput(page).fill(nickname);
  await page.getByRole("button", { name: "방 만들기" }).click();
  await expect(page.locator(".scr--lobby")).toBeVisible({ timeout: 10_000 });
  const code = (await page.locator(".room-code").first().innerText()).trim();
  expect(code, "the lobby should show the room code").toMatch(/^[A-Z0-9]{4,6}$/);
  return code;
};

const joinRoom = async (page: Page, code: string, nickname: string): Promise<void> => {
  await page.goto(`/r/${code}`);
  await nicknameInput(page).fill(nickname);
  await page.getByRole("button", { name: "참여", exact: true }).click();
  await expect(page.locator(".scr--lobby")).toBeVisible({ timeout: 10_000 });
};

// A portrait phone legitimately gets the rotate prompt; take its escape hatch so
// the specs can drive the board. (A desktop window must never see it at all —
// that is asserted separately.)
const dismissRotate = async (page: Page): Promise<void> => {
  // either the rotate offer (portrait phone) or the hand shows up first
  await expect(page.locator(".rk-rotate, .rk-rack").first()).toBeVisible({ timeout: 10_000 });
  const dismiss = page.getByRole("button", { name: "그대로 계속하기" });
  if (await dismiss.isVisible().catch(() => false)) await dismiss.click();
  await expect(page.locator(".rk-rotate")).toHaveCount(0);
};

// Lobby -> the game's setup step (host picks the turn clock there).
const openSetup = async (host: Page): Promise<void> => {
  await pickGame(host, "타일");
  await host.locator(".lobby-start").click();
  await expect(host.locator(".scr--rummikub-setup")).toBeVisible({ timeout: 10_000 });
  await expect(host.locator(".gf-top__title")).toHaveText("타일 · 설정");
};

// Pick a turn clock ("15" … "120" | "무제한") and deal.
const deal = async (host: Page, clock: string): Promise<void> => {
  const option = host.getByRole("radio", { name: clock, exact: true });
  await option.click();
  await expect(option).toHaveAttribute("aria-checked", "true");
  await host.getByRole("button", { name: "시작", exact: true }).click();
};

const openMenu = (page: Page) => page.locator('.gf-top [aria-haspopup="menu"]').click();
const endVoteItem = (page: Page) => page.getByRole("menuitem", { name: /끝내기 투표/ });

// Seat two players, pick TILE, and deal with an unlimited turn clock.
const startTile = async (browser: Browser) => {
  const hostContext = await gameContext(browser);
  const guestContext = await gameContext(browser);
  const host = await hostContext.newPage();
  const guest = await guestContext.newPage();

  const code = await createRoom(host, "초보자");
  await joinRoom(guest, code, "친구B");

  await openSetup(host);
  // "무제한" so the spec never races a timeout
  await deal(host, "무제한");
  await dismissRotate(host);
  await dismissRotate(guest);
  await expect(host.locator(".rk-rack .rk-tile").first()).toBeVisible({ timeout: 10_000 });

  return { host, guest, hostContext, guestContext };
};

test.describe("TILE", () => {
  test("a desktop window is never walled off by the rotate prompt", async ({ browser }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chrome", "desktop-only guard");
    const { host, hostContext, guestContext } = await startTile(browser);

    // a tall, narrow desktop window is portrait — but has nothing to rotate
    await host.setViewportSize({ width: 600, height: 900 });
    await expect(host.locator(".rk-rotate")).toHaveCount(0);
    await expect(host.locator(".rk-rack")).toBeVisible();

    await guestContext.close();
    await hostContext.close();
  });

  test("holding picks tiles up one at a time; releasing drops all of it", async ({ browser }) => {
    const { host, hostContext, guestContext } = await startTile(browser);

    const first = host.locator(".rk-rack .rk-tilebtn").first();
    const box = (await first.boundingBox())!;
    await host.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await host.mouse.down();

    // the press reads immediately, but nothing is grabbed for the first second
    await expect(host.locator(".rk-rack .rk-tile.is-press")).toHaveCount(1, { timeout: 300 });
    await host.waitForTimeout(500);
    await expect(host.locator(".rk-tile.is-sel")).toHaveCount(0);

    // first step at ~1s picks up the pressed tile (plus its neighbour when the
    // chain continues), and it never shrinks while the hold lasts
    await host.waitForTimeout(700);
    const afterFirst = await host.locator(".rk-tile.is-sel").count();
    expect(afterFirst).toBeGreaterThan(0);
    await host.waitForTimeout(600);
    expect(await host.locator(".rk-tile.is-sel").count()).toBeGreaterThanOrEqual(afterFirst);

    await host.mouse.up();
    // letting go of a grab leaves you holding nothing
    await expect(host.locator(".rk-tile.is-sel")).toHaveCount(0);

    await guestContext.close();
    await hostContext.close();
  });

  test("starting a drag freezes how much the hold picked up", async ({ browser }) => {
    const { host, hostContext, guestContext } = await startTile(browser);

    const first = host.locator(".rk-rack .rk-tilebtn").first();
    const box = (await first.boundingBox())!;
    await host.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await host.mouse.down();
    await host.waitForTimeout(1150); // one step in
    const held = await host.locator(".rk-tile.is-sel").count();
    expect(held).toBeGreaterThan(0);

    await host.mouse.move(box.x + box.width / 2, box.y - 80, { steps: 6 });
    await host.waitForTimeout(1600); // three more steps would have fired by now

    // the ghost still carries exactly what was held when the drag began
    await expect(host.locator(".rk-ghost .rk-tile")).toHaveCount(held);
    await host.mouse.up();

    await guestContext.close();
    await hostContext.close();
  });

  test("the deck button draws and ends the turn even with tiles staged", async ({ browser }) => {
    const { host, guest, hostContext, guestContext } = await startTile(browser);

    // stage a tile onto the field, then change your mind and draw instead
    const first = host.locator(".rk-rack .rk-tilebtn").first();
    const box = (await first.boundingBox())!;
    const drop = (await host.locator('[data-drop="new"]').boundingBox())!;
    await host.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await host.mouse.down();
    await host.mouse.move(drop.x + drop.width / 2, drop.y + drop.height / 2, { steps: 8 });
    await host.mouse.up();
    await expect(host.locator(".rk-meld:not(.rk-meld--new)")).toHaveCount(1);

    // one staged tile is never a legal turn, so the primary button is still DRAW
    const main = host.locator(".rk-main");
    await expect(main).toBeEnabled(); // stays live even mid-staging
    await expect(host.locator(".rk-main.is-commit")).toHaveCount(0);
    await main.click(); // ONE click — no confirm step

    // staging is discarded, a tile is taken, and the turn moves on
    await expect(host.locator(".rk-meld:not(.rk-meld--new)")).toHaveCount(0);
    await expect(host.locator(".rk-rack .rk-tile")).toHaveCount(15);
    await expect(guest.locator(".gf-seat.is-turn.is-me")).toBeVisible({ timeout: 10_000 });

    await guestContext.close();
    await hostContext.close();
  });

  test("the turn clock ticks down for the player who is not acting", async ({ browser }) => {
    const hostContext = await gameContext(browser);
    const guestContext = await gameContext(browser);
    const host = await hostContext.newPage();
    const guest = await guestContext.newPage();

    const code = await createRoom(host, "초보자");
    await joinRoom(guest, code, "친구B");
    await openSetup(host);
    // the default clock is 60s — start without touching it
    await expect(host.getByRole("radio", { name: "60", exact: true })).toHaveAttribute("aria-checked", "true");
    await host.getByRole("button", { name: "시작", exact: true }).click();
    await dismissRotate(guest);

    // the waiting player sees the same clock draining, in the status line
    const timer = guest.locator(".gf-timer");
    await expect(timer).toBeVisible({ timeout: 10_000 });
    const seconds = async () => {
      const [m, sec] = (await timer.innerText()).trim().split(":").map(Number);
      return m! * 60 + sec!;
    };
    const first = await seconds();
    await guest.waitForTimeout(2500);
    expect(await seconds()).toBeLessThan(first);
    await expect(guest.locator(".gf-status__title")).toHaveText("초보자 차례 · 정렬만 가능");

    await guestContext.close();
    await hostContext.close();
  });

  test("a drag dropped on nothing puts the tile back", async ({ browser }) => {
    const { host, hostContext, guestContext } = await startTile(browser);

    const handCount = await host.locator(".rk-rack .rk-tile").count();
    const first = host.locator(".rk-rack .rk-tilebtn").first();
    const box = (await first.boundingBox())!;
    await host.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await host.mouse.down();
    await host.mouse.move(box.x + box.width / 2, box.y - 60, { steps: 5 });
    await host.mouse.move(10, 6, { steps: 5 }); // dead space in the top bar
    await expect(host.locator(".rk-ghost")).toBeVisible();
    await host.mouse.up();

    await expect(host.locator(".rk-ghost")).toHaveCount(0, { timeout: 2_000 });
    await expect(host.locator(".rk-rack .rk-tile")).toHaveCount(handCount);
    await expect(host.locator(".rk-meld:not(.rk-meld--new)")).toHaveCount(0);

    await guestContext.close();
    await hostContext.close();
  });

  test("the status line and the note under the button explain the turn", async ({ browser }) => {
    const { host, guest, hostContext, guestContext } = await startTile(browser);

    await expect(host.locator(".gf-status__title")).toHaveText("내 차례 · 첫 세트 놓기");
    // nothing legal staged -> the primary button draws, and says what that costs
    await expect(host.locator(".rk-main")).toHaveText("가져오기");
    await expect(host.locator(".rk-main.is-commit")).toHaveCount(0);
    await expect(host.locator(".rk-mainsub")).toHaveText("1장 가져오고 차례 끝");

    // one tile staged: not a set yet — the line says what is wrong, the note what drawing discards
    await host.locator(".rk-rack .rk-tilebtn").first().click();
    await expect(host.locator(".gf-status__title")).toHaveText("1장 선택 · 놓을 곳 탭");
    await host.locator('.rk-board [data-drop="new"]').click();
    await expect(host.locator(".gf-status__title")).toHaveText("빨간 세트 수정 필요");
    await expect(host.locator(".rk-board .rk-meld.is-invalid .rk-meld__tag")).toHaveText("무효");
    await expect(host.locator(".rk-mainsub")).toHaveText("놓은 것 취소하고 1장");

    // the waiting player's button is locked and the line says whose turn it is
    await expect(guest.locator(".rk-main")).toBeDisabled();
    await expect(guest.locator(".gf-status__title")).toHaveText("초보자 차례 · 정렬만 가능");

    await guestContext.close();
    await hostContext.close();
  });

  test("the play screen never scrolls sideways on a phone", async ({ browser }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile-chrome", "phone-only layout guard");
    const { host, hostContext, guestContext } = await startTile(browser);

    const overflow = await host.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, "no horizontal overflow").toBeLessThanOrEqual(1);
    // the primary button must be inside the viewport AND actually hittable —
    // the control stack once overflowed the right edge and swallowed it
    const main = host.locator(".rk-main");
    await expect(main).toBeVisible();
    const reachable = await host.evaluate(() => {
      const el = document.querySelector(".rk-main")!;
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    });
    expect(reachable, ".rk-main is not covered by another element").toBe(true);

    await guestContext.close();
    await hostContext.close();
  });

  test("undo is locked (with its reason) until the turn has changed something, and it rewinds", async ({ browser }) => {
    const { host, hostContext, guestContext } = await startTile(browser);

    // always in its place; locked with the reason while there is nothing to undo
    await expect(host.locator(".rk-undo")).toBeDisabled();
    await expect(host.locator(".rk-undo")).toHaveAttribute("title", "놓은 것 없음");

    const handCount = await host.locator(".rk-rack .rk-tile").count();
    await host.locator(".rk-rack .rk-tilebtn").first().click();
    await host.locator('[data-drop="new"]').click();
    await expect(host.locator(".rk-meld:not(.rk-meld--new)")).toHaveCount(1);
    await expect(host.locator(".rk-undo")).toBeEnabled();

    await host.locator(".rk-undo").click();
    await expect(host.locator(".rk-meld:not(.rk-meld--new)")).toHaveCount(0);
    await expect(host.locator(".rk-rack .rk-tile")).toHaveCount(handCount);
    await expect(host.locator(".rk-undo")).toBeDisabled();

    await guestContext.close();
    await hostContext.close();
  });

  test("the seats show exactly one active seat and mark which one is me", async ({ browser }) => {
    const { host, guest, hostContext, guestContext } = await startTile(browser);

    for (const page of [host, guest]) {
      await expect(page.locator(".gf-seat")).toHaveCount(2);
      await expect(page.locator(".gf-seat.is-turn")).toHaveCount(1);
      await expect(page.locator(".gf-seat.is-me")).toHaveCount(1);
      // every seat shows its hand size (14 at the deal) — never the tiles
      await expect(page.locator(".gf-seat").filter({ hasText: "14" })).toHaveCount(2);
    }
    // the host acts first, so the host's own seat is the lit one
    await expect(host.locator(".gf-seat.is-turn.is-me")).toHaveCount(1);
    await expect(guest.locator(".gf-seat.is-turn.is-me")).toHaveCount(0);

    await guestContext.close();
    await hostContext.close();
  });

  test("nothing scrolls: a growing hand shrinks its tiles and stays two rows", async ({ browser }) => {
    const { host, guest, hostContext, guestContext } = await startTile(browser);

    const rackState = (page: Page) =>
      page.evaluate(() => {
        const rack = document.querySelector(".rk-rack")!;
        const tiles = [...document.querySelectorAll<HTMLElement>(".rk-rack .rk-tilebtn")];
        return {
          count: tiles.length,
          rows: new Set(tiles.map((t) => t.offsetTop)).size,
          tileWidth: Math.round(tiles[0]?.getBoundingClientRect().width ?? 0),
          rackOverflow: rack.scrollHeight - rack.clientHeight,
        };
      });

    const before = await rackState(host);
    expect(before.count).toBe(14);

    // draw a dozen times each so the hand outgrows a single comfortable row
    for (let round = 0; round < 12; round += 1) {
      for (const page of [host, guest]) {
        if (await page.evaluate(() => !document.querySelector<HTMLButtonElement>(".rk-main")?.disabled)) {
          await page.locator(".rk-main").click();
          await page.waitForTimeout(150);
        }
      }
    }

    const after = await rackState(host);
    expect(after.count, "hand grew from drawing").toBeGreaterThan(before.count + 6);
    expect(after.rows, "the hand stays two rows").toBeLessThanOrEqual(2);
    expect(after.rackOverflow, "the rack never scrolls").toBeLessThanOrEqual(1);
    // Tiles shrink only as far as they must: on a wide window a grown hand
    // still fits at full size, so "never got bigger" is the invariant here.
    expect(after.tileWidth).toBeLessThanOrEqual(before.tileWidth);

    // Compare a wide window against a narrow one (explicit sizes, so this holds
    // whichever project runs it): the same hand must survive the squeeze by
    // shrinking its tiles — never by scrolling and never by wrapping a 3rd row.
    const measureAt = async (width: number, height: number) => {
      await host.setViewportSize({ width, height });
      await host.waitForTimeout(400);
      return rackState(host);
    };
    const wide = await measureAt(1000, 620);
    const narrow = await measureAt(520, 400);

    expect(narrow.count, "no tile was dropped").toBe(after.count);
    expect(narrow.tileWidth, "tiles shrank to make room").toBeLessThan(wide.tileWidth);
    for (const [label, state] of [["wide", wide] as const, ["narrow", narrow] as const]) {
      expect(state.rows, `${label}: still two rows`).toBeLessThanOrEqual(2);
      expect(state.rackOverflow, `${label}: still no scrolling`).toBeLessThanOrEqual(1);
    }

    // and nothing anywhere on the play screen has become scrollable-with-content
    const scrollers = await host.evaluate(() =>
      [...document.querySelectorAll(".scr--rummikub, .scr--rummikub *")]
        .filter((el) => {
          const cs = getComputedStyle(el);
          return (
            /(auto|scroll)/.test(`${cs.overflowX} ${cs.overflowY}`) &&
            (el.scrollHeight - el.clientHeight > 1 || el.scrollWidth - el.clientWidth > 1)
          );
        })
        .map((el) => el.className.toString()),
    );
    expect(scrollers, "no region of the game scrolls").toEqual([]);

    await guestContext.close();
    await hostContext.close();
  });

  test("tiles are fully playable by keyboard alone", async ({ browser }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chrome", "keyboard is a desktop concern");
    const { host, hostContext, guestContext } = await startTile(browser);

    // Enter on a focused hand tile selects it (keyboard clicks arrive with
    // detail 0 and no pointer events, so this is its own code path)
    await host.locator(".rk-rack .rk-tilebtn").first().focus();
    await host.keyboard.press("Enter");
    await expect(host.locator(".rk-tile.is-sel")).toHaveCount(1);
    // Enter again toggles it back off
    await host.keyboard.press("Enter");
    await expect(host.locator(".rk-tile.is-sel")).toHaveCount(0);

    // select + activate the "new set" drop button = a full keyboard placement
    await host.locator(".rk-rack .rk-tilebtn").first().focus();
    await host.keyboard.press("Enter");
    await host.locator('[data-drop="new"]').focus();
    await host.keyboard.press("Enter");
    await expect(host.locator(".rk-meld:not(.rk-meld--new)")).toHaveCount(1);

    await guestContext.close();
    await hostContext.close();
  });

  test("a 15s clock auto-draws for an idle player and moves on", async ({ browser }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chrome", "one project is enough for a 17s wait");
    const hostContext = await gameContext(browser);
    const guestContext = await gameContext(browser);
    const host = await hostContext.newPage();
    const guest = await guestContext.newPage();

    const code = await createRoom(host, "초보자");
    await joinRoom(guest, code, "친구B");
    await openSetup(host);
    await deal(host, "15"); // the 15s minimum
    await dismissRotate(host);
    await dismissRotate(guest);
    await expect(host.locator(".rk-rack .rk-tile")).toHaveCount(14, { timeout: 10_000 });

    // nobody acts: the deadline passes, the idle host is dealt one tile and
    // the turn moves to the guest without any click anywhere
    await expect(guest.locator(".gf-seat.is-turn.is-me")).toBeVisible({ timeout: 20_000 });
    await expect(host.locator(".rk-rack .rk-tile")).toHaveCount(15);
    // and the host is told what happened (which tile, too)
    await expect(host.locator(".ui-toast")).toHaveText(/^시간 초과 · 1장 가져옴 · /);

    await guestContext.close();
    await hostContext.close();
  });

  test("an 8-player rail fits a 568x320 phone without scrolling or clipping", async ({ browser }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chrome", "viewport is set explicitly");
    const hostContext = await gameContext(browser);
    const host = await hostContext.newPage();
    const code = await createRoom(host, "호스트");
    const guestContexts = [];
    for (let i = 0; i < 7; i += 1) {
      const ctx = await gameContext(browser);
      guestContexts.push(ctx);
      const g = await ctx.newPage();
      await joinRoom(g, code, `손님${i + 2}`);
    }
    await openSetup(host);
    await deal(host, "무제한");
    await expect(host.locator(".rk-rack .rk-tile").first()).toBeVisible({ timeout: 10_000 });

    await host.setViewportSize({ width: 568, height: 320 });
    await host.waitForTimeout(800);
    await dismissRotate(host);

    const state = await host.evaluate(() => {
      const rail = document.querySelector(".rk-rail")!;
      const rr = rail.getBoundingClientRect();
      const seats = [...document.querySelectorAll(".rk-rail .gf-seat")];
      const main = document.querySelector(".rk-main")!;
      const mr = main.getBoundingClientRect();
      const hit = document.elementFromPoint(mr.left + mr.width / 2, mr.top + mr.height / 2);
      return {
        seats: seats.length,
        railScroll: rail.classList.contains("is-scroll"),
        railFolded: document.querySelector<HTMLElement>(".rk-stage")!.dataset.rail === "compact",
        turn: document.querySelectorAll(".rk-rail .gf-seat.is-turn").length,
        me: document.querySelectorAll(".rk-rail .gf-seat.is-me").length,
        clippedSeats: seats.filter((s) => {
          const r = s.getBoundingClientRect();
          return r.bottom > rr.bottom + 2 || r.top < rr.top - 2;
        }).length,
        hOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        mainReachable: main.contains(hit),
      };
    });
    expect(state.seats, "all 8 seats exist").toBe(8);
    // seats shrink to fit (scroll stays a last resort that must not trigger here)
    expect(state.railScroll, "the rail does not need its scroll fallback").toBe(false);
    // the rail only folds to "me · turn · +n" when the BOARD is out of room
    expect(state.railFolded, "an empty board leaves the rail unfolded").toBe(false);
    expect(state.turn, "exactly one seat has the turn").toBe(1);
    expect(state.me, "exactly one seat is me").toBe(1);
    expect(state.clippedSeats, "no seat is clipped out of view").toBe(0);
    expect(state.hOverflow, "no horizontal overflow").toBeLessThanOrEqual(1);
    expect(state.mainReachable, "the primary button is hittable").toBe(true);

    for (const ctx of guestContexts) await ctx.close();
    await hostContext.close();
  });

  test("the ? help opens the rules, and the sorts really reorder the rack", async ({ browser }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chrome", "one project is enough");
    const { host, hostContext, guestContext } = await startTile(browser);

    // ? -> the frame's rules sheet with the visual set examples
    await host.getByRole("button", { name: "게임 방법" }).click();
    await expect(host.locator(".gf-rules")).toBeVisible();
    await expect(host.locator(".gf-rules .rk-ex")).toHaveCount(2);
    await expect(host.locator(".gf-rules .rk-ex .rk-tile")).toHaveCount(6);
    await host.locator(".gf-rules .ui-sheet__head .ui-iconbtn").click();
    await expect(host.locator(".gf-rules")).toHaveCount(0);

    const rackOrder = () =>
      host.$$eval(".rk-rack .rk-tile", (els) =>
        els.map((el) => String(el.className).match(/rk-tile--(\w+)/)?.[1] ?? "joker").join(","),
      );
    const before = await rackOrder();
    await host.getByRole("button", { name: "색순" }).click();
    await expect(host.getByRole("button", { name: "색순" })).toHaveAttribute("aria-pressed", "true");
    const sorted = await rackOrder();
    // 색순 groups by colour: the colour sequence must be non-interleaved
    const runs = sorted.split(",").filter((c, i, a) => i === 0 || c !== a[i - 1]).length;
    const distinct = new Set(sorted.split(",")).size;
    expect(runs, "색순 groups the rack by colour").toBe(distinct);
    // toggling off restores the raw order
    await host.getByRole("button", { name: "색순" }).click();
    await expect(host.getByRole("button", { name: "색순" })).toHaveAttribute("aria-pressed", "false");
    expect(await rackOrder()).toBe(before);

    await guestContext.close();
    await hostContext.close();
  });

  test("anyone can open an end-game vote from the ⋯ menu, and a majority ends it", async ({ browser }) => {
    const { host, guest, hostContext, guestContext } = await startTile(browser);

    await expect(host.locator(".gf-vote")).toHaveCount(0);
    await openMenu(host);
    await expect(endVoteItem(host)).toBeEnabled();
    await endVoteItem(host).click();

    // a chip in the frame, not a modal — the board stays usable while the vote is open
    await expect(host.locator(".gf-vote")).toHaveCount(1);
    await expect(guest.locator(".gf-vote")).toHaveCount(1, { timeout: 10_000 });
    await expect(host.locator(".gf-vote__voted")).toBeVisible(); // proposer already voted
    await expect(host.locator(".gf-vote__yes")).toHaveCount(0);
    await expect(guest.locator(".gf-vote__yes")).toHaveCount(1);
    await expect(guest.locator(".gf-vote__no")).toHaveCount(1);
    await expect(host.locator(".gf-vote__tally")).toHaveText("끝내기 투표 · 찬성 1/2 · 과반 2");
    const tileReachable = await host.evaluate(() => {
      const el = document.querySelector(".rk-rack .rk-tilebtn")!;
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    });
    expect(tileReachable, "the open vote covers nothing I play with").toBe(true);

    // a second proposal must not stack a rival vote
    await openMenu(host);
    await expect(endVoteItem(host)).toBeDisabled();
    await host.keyboard.press("Escape");

    await guest.locator(".gf-vote__yes").click();
    // canceled games skip the results screen and land straight back in the lobby
    await expect(host.locator(".scr--lobby")).toBeVisible({ timeout: 10_000 });
    await expect(guest.locator(".scr--lobby")).toBeVisible({ timeout: 10_000 });

    await guestContext.close();
    await hostContext.close();
  });

  test("a portrait phone is offered the rotation, with a way to carry on", async ({ browser }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile-chrome", "the offer is for touch phones held upright");
    const hostContext = await gameContext(browser);
    const guestContext = await gameContext(browser);
    const host = await hostContext.newPage();
    const guest = await guestContext.newPage();
    const code = await createRoom(host, "초보자");
    await joinRoom(guest, code, "친구B");
    await openSetup(host);
    await deal(host, "무제한");

    // the offer never hides whose turn it is, and the frame's own controls stay
    await expect(host.locator(".rk-rotate")).toBeVisible({ timeout: 10_000 });
    await expect(host.locator(".gf-status__title")).toHaveText("내 차례 · 첫 세트 놓기");
    await expect(host.getByRole("button", { name: "게임 방법" })).toBeVisible();
    await host.getByRole("button", { name: "그대로 계속하기" }).click();

    // folded layout: players on top (frame), board, two-row hand, dock row
    await expect(host.locator(".rk-rotate")).toHaveCount(0);
    await expect(host.locator(".scr--rummikub.rk-folded")).toBeVisible();
    await expect(host.locator(".rk-rack .rk-tile")).toHaveCount(14);
    await expect(host.locator(".rk-rail")).toHaveCount(0);
    await expect(host.locator(".gf-players .gf-seat")).toHaveCount(2);

    await guestContext.close();
    await hostContext.close();
  });

  test("dropping on the open table lays a new set; the zoom view is a real place to play", async ({ browser }) => {
    const { host, hostContext, guestContext } = await startTile(browser);

    // nothing on the table: the zoom has nothing to show, and says so
    await expect(host.locator(".rk-zoombtn")).toBeDisabled();
    await expect(host.locator(".rk-zoombtn")).toHaveAttribute("title", "놓인 세트 없음");

    // stage one tile by tap, then drag a second one onto the bare table (not the ＋ slot)
    await host.locator(".rk-rack .rk-tilebtn").first().click();
    await host.locator('.rk-board [data-drop="new"]').click();
    await expect(host.locator(".rk-board .rk-meld:not(.rk-meld--new)")).toHaveCount(1);
    const tile = (await host.locator(".rk-rack .rk-tilebtn").first().boundingBox())!;
    const table = (await host.locator(".rk-board").boundingBox())!;
    await host.mouse.move(tile.x + tile.width / 2, tile.y + tile.height / 2);
    await host.mouse.down();
    await host.mouse.move(table.x + table.width - 24, table.y + table.height - 16, { steps: 8 });
    await expect(host.locator(".gf-status__title")).toHaveText("놓을 곳에서 떼기");
    await host.mouse.up();
    await expect(host.locator(".rk-board .rk-meld:not(.rk-meld--new)")).toHaveCount(2);
    await expect(host.locator(".rk-rack .rk-tile")).toHaveCount(12);

    // zoom: the same sets at full size, and its ＋ slot takes a picked tile
    await host.locator(".rk-zoombtn").click();
    await expect(host.locator(".rk-zoom")).toBeVisible();
    await expect(host.locator(".rk-zoom .rk-meld:not(.rk-meld--new)")).toHaveCount(2);
    const widths = await host.evaluate(() => ({
      zoom: document.querySelector(".rk-zoom .rk-tile")!.getBoundingClientRect().width,
      board: document.querySelector(".rk-board .rk-tile")!.getBoundingClientRect().width,
    }));
    expect(widths.zoom, "zoom tiles are never smaller than the board's").toBeGreaterThanOrEqual(widths.board - 8);
    expect(widths.zoom, "zoom tiles are comfortably tappable").toBeGreaterThanOrEqual(36);
    await host.locator(".rk-rack .rk-tilebtn").first().click();
    await host.locator('.rk-zoom [data-drop="new"]').click();
    await expect(host.locator(".rk-board .rk-meld:not(.rk-meld--new)")).toHaveCount(3);
    await host.locator(".rk-zoom__close").click();
    await expect(host.locator(".rk-zoom")).toHaveCount(0);
    await expect(host.locator(".rk-rack .rk-tile")).toHaveCount(11);

    await guestContext.close();
    await hostContext.close();
  });

  test("a hand is private: the other player's page holds my count, never my tiles", async ({ browser }) => {
    const { host, guest, hostContext, guestContext } = await startTile(browser);

    // each page renders exactly its own 14 tiles (the table is empty) …
    for (const page of [host, guest]) await expect(page.locator(".rk-tile")).toHaveCount(14);
    // … and the state a client receives carries nobody's hand but its own
    for (const page of [host, guest]) {
      const leaked = await page.evaluate(async () => {
        const url =
          performance
            .getEntriesByType("resource")
            .map((e) => e.name)
            .filter((n) => n.includes("/src/app/useRoomStore"))
            .pop() ?? "";
        if (!url) return null; // production bundle: nothing to introspect
        const { useRoomStore } = (await import(/* @vite-ignore */ url)) as {
          useRoomStore: { getState: () => { roomState: unknown; privateGameState: { hand: { id: string }[] } } };
        };
        const state = useRoomStore.getState();
        const mine = state.privateGameState.hand.map((t) => t.id);
        const pub = JSON.stringify(state.roomState);
        return { mine: mine.length, inPublic: mine.filter((id) => pub.includes(`"${id}"`)).length };
      });
      if (leaked) {
        expect(leaked.mine).toBe(14);
        expect(leaked.inPublic, "my tile ids are not in the public room state").toBe(0);
      }
    }
    // staging is local too: a tile I lay down is not on the other page until I end the turn
    await host.locator(".rk-rack .rk-tilebtn").first().click();
    await host.locator('.rk-board [data-drop="new"]').click();
    await expect(host.locator(".rk-board .rk-meld:not(.rk-meld--new)")).toHaveCount(1);
    await expect(guest.locator(".rk-board .rk-meld")).toHaveCount(0);
    await expect(guest.locator(".rk-tile")).toHaveCount(14);

    await guestContext.close();
    await hostContext.close();
  });
});
