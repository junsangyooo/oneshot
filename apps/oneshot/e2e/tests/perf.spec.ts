import { devices, expect, test } from "@playwright/test";
import type { Browser, BrowserContext, CDPSession, Page } from "@playwright/test";
import { closeAll, createRoom, joinRoom, pickGame } from "./helpers/room";

/* Performance guard rails (mobile-chrome only, CPU throttled 4×).

   Render work is counted with a stand-in React DevTools hook: React (also the
   production build) hands every commit to `__REACT_DEVTOOLS_GLOBAL_HOOK__`,
   and the hook walks the committed fiber tree the way DevTools does — a
   subtree whose child list is the same object as last commit was not touched;
   a function component counts when it ran this commit (PerformedWork flag) or
   mounted. Memo wrappers with a compare function (tag 14) are skipped: their
   inner component is counted instead.

   Gates (from the perf plan):
   - a ticking clock costs at most 3 components per update
   - loop drag: ≤ 0.3 commits per pointer move, ≤ 10 components per commit
   - home screen fonts on the wire ≤ 175 KB (default pop theme)
   Reported only (logged as `PERF {...}` and attached): times, tap→paint,
   websocket frames, first-load FCP/LCP on slow 4G.

   Needs the client build + server (see AGENTS.md §1). Run on its own:
   `npx playwright test perf --project=mobile-chrome`. */

const PIXEL = devices["Pixel 7"];
const CPU_RATE = 4;

type Perf = {
  commits: number;
  components: number;
  max: number;
  perCommit: number[];
};

declare global {
  interface Window {
    __perf: Perf & { reset: () => void };
  }
}

/* the stand-in DevTools hook — must exist before React loads */
const installHook = () => {
  const perf = {
    commits: 0,
    components: 0,
    max: 0,
    perCommit: [] as number[],
    reset() {
      perf.commits = 0;
      perf.components = 0;
      perf.max = 0;
      perf.perCommit = [];
    },
  };
  type Fiber = { tag: number; flags: number; alternate: Fiber | null; child: Fiber | null; sibling: Fiber | null };
  const PERFORMED_WORK = 1;
  // FunctionComponent 0, ClassComponent 1, ForwardRef 11, SimpleMemoComponent 15
  const COUNTED = new Set([0, 1, 11, 15]);
  const renderedIn = (root: Fiber): number => {
    let n = 0;
    const stack: Fiber[] = [root];
    while (stack.length > 0) {
      const fiber = stack.pop()!;
      const prev = fiber.alternate;
      if (COUNTED.has(fiber.tag) && (prev === null || (fiber.flags & PERFORMED_WORK) !== 0)) n += 1;
      // untouched this commit: the children are last commit's objects
      if (prev !== null && prev.child === fiber.child) continue;
      for (let child = fiber.child; child; child = child.sibling) stack.push(child);
    }
    return n;
  };
  const renderers = new Map<number, unknown>();
  const hook = {
    supportsFiber: true,
    isDisabled: false,
    renderers,
    inject(renderer: unknown) {
      const id = renderers.size + 1;
      renderers.set(id, renderer);
      return id;
    },
    checkDCE() {},
    onScheduleFiberRoot() {},
    onCommitFiberUnmount() {},
    onPostCommitFiberRoot() {},
    onCommitFiberRoot(_id: number, root: { current: Fiber }) {
      const n = renderedIn(root.current);
      perf.commits += 1;
      perf.components += n;
      perf.max = Math.max(perf.max, n);
      perf.perCommit.push(n);
    },
  };
  Object.defineProperty(window, "__REACT_DEVTOOLS_GLOBAL_HOOK__", { value: hook, configurable: true });
  Object.defineProperty(window, "__perf", { value: perf, configurable: true });
};

const perfContext = async (browser: Browser): Promise<BrowserContext> => {
  const context = await browser.newContext({ ...PIXEL });
  await context.addInitScript(() => localStorage.setItem("oneshot.fullscreen", "off"));
  await context.addInitScript(installHook);
  return context;
};

const throttle = async (page: Page, rate = CPU_RATE): Promise<CDPSession> => {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate });
  await cdp.send("Performance.enable");
  return cdp;
};

const taskSeconds = async (cdp: CDPSession): Promise<number> => {
  const { metrics } = await cdp.send("Performance.getMetrics");
  return metrics.find((m) => m.name === "TaskDuration")?.value ?? 0;
};

type Window_ = { commits: number; components: number; max: number; median: number; busy: number; ms: number };

/** counts React work and main-thread time over `ms` of doing nothing (a clock ticking) */
const idleWindow = async (page: Page, cdp: CDPSession, ms: number): Promise<Window_> => {
  await page.evaluate(() => window.__perf.reset());
  const task0 = await taskSeconds(cdp);
  const t0 = Date.now();
  await page.waitForTimeout(ms);
  const wall = Date.now() - t0;
  const busy = (await taskSeconds(cdp)) - task0;
  const perf = await page.evaluate(() => ({ ...window.__perf }));
  const sorted = [...perf.perCommit].sort((a, b) => a - b);
  return {
    commits: perf.commits,
    components: perf.components,
    max: perf.max,
    median: sorted.length ? sorted[Math.floor(sorted.length / 2)]! : 0,
    busy: Math.round((busy * 1000 * 100) / wall) / 100, // main-thread ms per wall ms (0..1)
    ms: wall,
  };
};

const report = (name: string, data: Record<string, unknown>) => {
  // one line per measurement, easy to grep from the run log
  console.log(`PERF ${JSON.stringify({ name, ...data })}`);
  void test.info().attach(name, { body: JSON.stringify(data, null, 2), contentType: "application/json" });
};

/** a clock is "ticking" if the screen text under `selector` changes in the window */
const watchText = async (page: Page, selector: string) =>
  page.evaluate((sel) => {
    const el = document.querySelector(sel);
    const seen = { changes: 0 };
    if (!el) return 0;
    const observer = new MutationObserver(() => {
      seen.changes += 1;
    });
    observer.observe(el, { subtree: true, childList: true, characterData: true });
    (window as unknown as { __textSeen: typeof seen; __textObs: MutationObserver }).__textSeen = seen;
    (window as unknown as { __textObs: MutationObserver }).__textObs = observer;
    return 1;
  }, selector);
const textChanges = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { __textSeen?: { changes: number }; __textObs?: MutationObserver };
    w.__textObs?.disconnect();
    return w.__textSeen?.changes ?? 0;
  });

/* websocket frames per page, counted from the first socket on */
const wsFrames = new WeakMap<Page, { received: number; sent: number }>();

const seats = async (browser: Browser, names: string[]) => {
  const contexts: BrowserContext[] = [];
  const pages: Page[] = [];
  for (const _ of names) {
    const context = await perfContext(browser);
    contexts.push(context);
    const page = await context.newPage();
    const count = { received: 0, sent: 0 };
    wsFrames.set(page, count);
    page.on("websocket", (ws) => {
      ws.on("framereceived", () => (count.received += 1));
      ws.on("framesent", () => (count.sent += 1));
    });
    pages.push(page);
  }
  const code = await createRoom(pages[0]!, names[0]!);
  for (let i = 1; i < names.length; i += 1) await joinRoom(pages[i]!, code, names[i]!);
  return { contexts, pages };
};

const CLOCK_BUDGET = 3;

test.describe("perf", () => {
  test.beforeEach(({}, info) => {
    test.skip(info.project.name !== "mobile-chrome", "measured on the phone profile only");
  });

  test("the stand-in DevTools hook sees commits in the production build", async ({ browser }) => {
    const context = await perfContext(browser);
    const page = await context.newPage();
    await page.goto("/");
    await expect(page.getByLabel("닉네임", { exact: true })).toBeVisible();
    const first = await page.evaluate(() => ({ ...window.__perf }));
    expect(first.commits, "React reported its first commits to the hook").toBeGreaterThan(0);
    expect(first.components, "the first render mounts many components").toBeGreaterThan(20);
    await page.evaluate(() => window.__perf.reset());
    await page.getByLabel("닉네임", { exact: true }).pressSequentially("ab");
    const typed = await page.evaluate(() => ({ ...window.__perf }));
    expect(typed.commits, "each keystroke commits").toBeGreaterThanOrEqual(2);
    // a keystroke re-renders the form, not the page: far fewer than the mount
    expect(typed.max).toBeLessThan(first.components);
    report("hook", { mount: first, typing: typed });
    await context.close();
  });

  test("frame turn timer: one chip per second", async ({ browser }) => {
    const context = await perfContext(browser);
    const page = await context.newPage();
    await page.goto("/_frame?n=8&turn=1");
    await expect(page.locator(".gf-timer")).toBeVisible();
    const cdp = await throttle(page);
    const w = await idleWindow(page, cdp, 3000);
    report("frame-timer", w);
    expect.soft(w.commits, "the timer ticks").toBeGreaterThan(0);
    expect.soft(w.max, "components per tick").toBeLessThanOrEqual(CLOCK_BUDGET);
    await context.close();
  });

  test("frame host wait (gone 0:07 clock): only the clock re-renders", async ({ browser }) => {
    const context = await perfContext(browser);
    const page = await context.newPage();
    await page.goto("/_frame?n=8&turn=1&host=1&wait=off");
    await expect(page.locator(".gf-wait")).toBeVisible();
    const cdp = await throttle(page);
    const w = await idleWindow(page, cdp, 3000);
    report("frame-wait", w);
    expect.soft(w.commits, "the clocks tick").toBeGreaterThan(0);
    expect.soft(w.max, "components per tick").toBeLessThanOrEqual(CLOCK_BUDGET);
    await context.close();
  });

  test("stopwatch: the running clock does not re-render the screen", async ({ browser }) => {
    const { contexts, pages } = await seats(browser, ["호스트"]);
    const [host] = pages as [Page];
    await pickGame(host, "스톱워치");
    await host.locator(".lobby-start").click();
    await host.locator(".sw-begin").click();
    const press = host.locator(".scr--stopwatch .sw-press");
    await expect(press).toHaveText("시작");
    const cdp = await throttle(host);
    await press.click();
    await expect(press).toHaveText("정지");
    await watchText(host, ".sw-clock");
    const w = await idleWindow(host, cdp, 2500);
    const shown = await textChanges(host);
    // tap → next paint for the stop press (Event Timing: input to the frame after it)
    await host.evaluate(() => {
      const w = window as unknown as { __events: number[] };
      w.__events = [];
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) if (e.name === "pointerdown" || e.name === "pointerup") w.__events.push(e.duration);
      }).observe({ type: "event", durationThreshold: 16, buffered: false } as PerformanceObserverInit);
    });
    await press.click();
    await expect(host.locator(".sw-run.is-set")).toHaveCount(1);
    await host.waitForTimeout(300);
    const tap = await host.evaluate(() => (window as unknown as { __events: number[] }).__events);
    report("stopwatch-running", { ...w, clockTextUpdates: shown, tapToPaintMs: tap.length ? Math.max(...tap) : "<16" });
    expect.soft(shown, "the clock is visibly running").toBeGreaterThan(20);
    expect.soft(w.max, "components per clock update").toBeLessThanOrEqual(CLOCK_BUDGET);
    await closeAll(contexts);
  });

  test("room update: one action re-renders the other player's screen once", async ({ browser }) => {
    const { contexts, pages } = await seats(browser, ["호스트", "지영"]);
    const [host, guest] = pages as [Page, Page];
    await pickGame(host, "스톱워치");
    await host.locator(".lobby-start").click();
    await host.locator(".sw-begin").click();
    await expect(guest.locator(".scr--stopwatch .sw-press")).toHaveText("시작");
    const cdp = await throttle(guest);
    await guest.evaluate(() => window.__perf.reset());
    const ws = wsFrames.get(guest)!;
    const ws0 = { ...ws };
    const task0 = await taskSeconds(cdp);
    // the host starts and stops one run: two room states reach the guest
    await host.locator(".sw-press").click();
    await expect(guest.locator('.gf-seat:has-text("호스트")')).toContainText("측정 중");
    await host.locator(".sw-press").click();
    await expect(guest.locator('.gf-seat:has-text("호스트")')).toContainText("1/2회");
    await guest.waitForTimeout(300);
    const perf = await guest.evaluate(() => ({ ...window.__perf }));
    const busyMs = ((await taskSeconds(cdp)) - task0) * 1000;
    report("room-update", {
      commits: perf.commits,
      perCommit: perf.perCommit,
      max: perf.max,
      mainThreadMs: Math.round(busyMs),
      wsFramesReceived: ws.received - ws0.received,
    });
    await closeAll(contexts);
  });

  test("chess: the running clock re-renders only the clock", async ({ browser }) => {
    const { contexts, pages } = await seats(browser, ["호스트", "지영"]);
    const [host] = pages as [Page, Page];
    await pickGame(host, "체스");
    await host.locator(".du-lobby__edit").click();
    await host.locator(".du-setup").getByRole("radio", { name: "10분", exact: true }).click();
    await host.locator(".du-setup").getByRole("button", { name: "닫기" }).last().click();
    await host.locator(".lobby-start").click();
    let white: Page | null = null;
    for (const page of pages) {
      await expect(page.locator(".scr--chess .ch-board")).toBeVisible({ timeout: 10_000 });
      if ((await page.locator('.du-bar.is-me[data-color="w"]').count()) > 0) white = page;
    }
    expect(white).not.toBeNull();
    const cdp = await throttle(white!);
    await watchText(white!, '.ch-clock[data-clock="w"]');
    const w = await idleWindow(white!, cdp, 3000);
    const shown = await textChanges(white!);
    report("chess-clock", { ...w, clockTextUpdates: shown });
    expect.soft(shown, "the clock is visibly running").toBeGreaterThan(0);
    expect.soft(w.max, "components per clock update").toBeLessThanOrEqual(CLOCK_BUDGET);
    await closeAll(contexts);
  });

  test("gomoku: the move timer re-renders only the timer chip", async ({ browser }) => {
    const { contexts, pages } = await seats(browser, ["호스트", "지영"]);
    const [host] = pages as [Page, Page];
    await pickGame(host, "오목");
    await host.locator(".du-lobby__edit").click();
    await host.locator(".du-setup").getByRole("radio", { name: "60초", exact: true }).click();
    await host.locator(".du-setup").getByRole("button", { name: "닫기" }).last().click();
    await host.locator(".lobby-start").click();
    for (const page of pages) await expect(page.locator(".scr--gomoku .go-board")).toBeVisible({ timeout: 10_000 });
    const cdp = await throttle(host);
    await watchText(host, ".gf-timer");
    const w = await idleWindow(host, cdp, 3000);
    const shown = await textChanges(host);
    report("gomoku-timer", { ...w, clockTextUpdates: shown });
    expect.soft(shown, "the timer is visibly running").toBeGreaterThan(0);
    expect.soft(w.max, "components per timer update").toBeLessThanOrEqual(CLOCK_BUDGET);
    await closeAll(contexts);
  });

  test("loop: a drag commits only when the line changes", async ({ browser }) => {
    const { contexts, pages } = await seats(browser, ["호스트"]);
    const [host] = pages as [Page];
    await pickGame(host, "루프");
    await host.locator(".lobby-start").click();
    const board = host.locator(".scr--loop .lp-board");
    await expect(board).toBeVisible({ timeout: 10_000 });
    const n = Number(await board.getAttribute("data-n"));
    const box = (await board.boundingBox())!;
    const unit = box.width / (n + 1);
    const at = (x: number, y: number) => ({ x: box.x + (x + 0.5) * unit, y: box.y + (y + 0.5) * unit });
    const ws = wsFrames.get(host)!;
    const ws0 = { ...ws };
    const cdp = await throttle(host);
    // a snake over the top two rows of dots: n edges right, one down, n edges left
    const path: Array<[number, number]> = [];
    for (let x = 0; x <= n; x += 1) path.push([x, 0]);
    for (let x = n; x >= 0; x -= 1) path.push([x, 1]);
    const STEPS = 6;
    await host.mouse.move(at(0, 0).x, at(0, 0).y);
    await host.mouse.down();
    await host.evaluate(() => window.__perf.reset());
    const task0 = await taskSeconds(cdp);
    const t0 = Date.now();
    let moves = 0;
    for (const [x, y] of path.slice(1)) {
      const p = at(x, y);
      await host.mouse.move(p.x, p.y, { steps: STEPS });
      moves += STEPS;
    }
    const perf = await host.evaluate(() => ({ ...window.__perf }));
    const busyMs = ((await taskSeconds(cdp)) - task0) * 1000;
    const wall = Date.now() - t0;
    await host.evaluate(() => window.__perf.reset());
    await host.mouse.up();
    await expect(host.locator(".scr--loop .lp-line")).not.toHaveCount(0);
    await host.waitForTimeout(800);
    const release = await host.evaluate(() => ({ ...window.__perf }));
    const result = {
      moves,
      edges: path.length - 1,
      commits: perf.commits,
      commitsPerMove: Math.round((perf.commits / moves) * 100) / 100,
      maxComponentsPerCommit: perf.max,
      mainThreadMsPerMove: Math.round((busyMs / moves) * 100) / 100,
      wallMs: wall,
      wsFramesSent: ws.sent - ws0.sent,
      wsFramesReceived: ws.received - ws0.received,
      // the drop: the local commit plus the server's answer
      releaseCommits: release.commits,
      releaseMaxComponents: release.max,
    };
    report("loop-drag", result);
    expect.soft(result.commitsPerMove, "commits per pointer move").toBeLessThanOrEqual(0.3);
    expect.soft(perf.max, "components per drag commit").toBeLessThanOrEqual(10);
    await closeAll(contexts);
  });

  test("first load on slow 4G: bytes, FCP, LCP", async ({ browser }) => {
    test.setTimeout(300_000);
    const runs: Array<Record<string, number>> = [];
    const lcpTags: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const context = await browser.newContext({ ...PIXEL });
      const page = await context.newPage();
      const cdp = await context.newCDPSession(page);
      await cdp.send("Network.enable");
      await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
      // Lighthouse "slow 4G" (DevTools throttling values)
      await cdp.send("Network.emulateNetworkConditions", {
        offline: false,
        latency: 562.5,
        downloadThroughput: (1474.56 * 1024) / 8,
        uploadThroughput: (675 * 1024) / 8,
      });
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU_RATE });
      const types = new Map<string, string>();
      const bytes: Record<string, number> = {};
      cdp.on("Network.responseReceived", (e) => types.set(e.requestId, e.type));
      cdp.on("Network.loadingFinished", (e) => {
        const type = types.get(e.requestId) ?? "Other";
        bytes[type] = (bytes[type] ?? 0) + e.encodedDataLength;
      });
      await page.addInitScript(() => {
        const w = window as unknown as { __paint: { fcp: number; lcp: number; lcpTag: string } };
        w.__paint = { fcp: 0, lcp: 0, lcpTag: "" };
        new PerformanceObserver((list) => {
          for (const e of list.getEntries()) if (e.name === "first-contentful-paint") w.__paint.fcp = e.startTime;
        }).observe({ type: "paint", buffered: true });
        new PerformanceObserver((list) => {
          for (const e of list.getEntries()) {
            w.__paint.lcp = e.startTime;
            const el = (e as PerformanceEntry & { element?: Element | null }).element;
            w.__paint.lcpTag = el ? `${el.tagName.toLowerCase()}.${String(el.className).split(" ")[0]}` : "";
          }
        }).observe({ type: "largest-contentful-paint", buffered: true });
      });
      // until everything the home screen asks for has arrived (fonts, thumbnails, preloaded chunks)
      await page.goto("/", { waitUntil: "networkidle", timeout: 90_000 });
      await page.waitForTimeout(1000);
      const paint = await page.evaluate(
        () => (window as unknown as { __paint: { fcp: number; lcp: number; lcpTag: string } }).__paint,
      );
      lcpTags.push(paint.lcpTag);
      const kb = (n: number | undefined) => Math.round((n ?? 0) / 102.4) / 10;
      const total = Object.values(bytes).reduce((a, b) => a + b, 0);
      runs.push({
        fcpMs: Math.round(paint.fcp),
        lcpMs: Math.round(paint.lcp),
        fontKB: kb(bytes.Font),
        scriptKB: kb(bytes.Script),
        cssKB: kb(bytes.Stylesheet),
        imageKB: kb(bytes.Image),
        totalKB: kb(total),
      });
      await context.close();
    }
    const median = (key: string) => {
      const values = runs.map((r) => r[key]!).sort((a, b) => a - b);
      return values[Math.floor(values.length / 2)]!;
    };
    const summary = Object.fromEntries(Object.keys(runs[0]!).map((k) => [k, median(k)]));
    report("first-load", { median: summary, lcpElement: lcpTags, runs });
    // pop home: Do Hyeon ~90 KB + Gothic A1 regular ~77 KB (the bold weight waits
    // for the room). Below this needs a different display/body face, not loading tricks.
    expect.soft(summary.fontKB!, "home fonts (KB on the wire)").toBeLessThanOrEqual(175);
  });
});
