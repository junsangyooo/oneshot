#!/usr/bin/env node
/* Build size budget (gzip, KB = 1024 bytes). Not part of `pnpm test`: run it on a
   finished build.

     node scripts/size-budget.mjs [distDir]      (default: dist)

   Budgets:
     entry JS           ≤ 79    the module index.html loads (game screens, lobby
                                cards, results copy, the QR encoder and the
                                frame preview are chunks of their own)
     vendor JS          ≤ 120   react, colyseus, zustand … (cached across deploys)
     entry CSS          ≤ 45    the stylesheet index.html links (render-blocking)
     theme font CSS     ≤ 16    each theme's font stylesheet the boot script links
                                before first paint (render-blocking)
     each game chunk    ≤ 12    every *GameScreen chunk
   The font FILES a screen downloads depend on its text, so they are measured in
   the browser instead: e2e/tests/perf.spec.ts ("first load on slow 4G").
   Exit code 1 when anything is over. */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const dist = path.resolve(process.argv[2] ?? "dist");
const assets = path.join(dist, "assets");
if (!fs.existsSync(path.join(dist, "index.html"))) {
  console.error(`no build at ${dist} (index.html missing)`);
  process.exit(2);
}

const KB = 1024;
const gz = (file) => zlib.gzipSync(fs.readFileSync(file), { level: 9 }).length / KB;
const html = fs.readFileSync(path.join(dist, "index.html"), "utf8");
const fromHtml = (re) => [...html.matchAll(re)].map((m) => path.join(dist, m[1]));

const rows = [];
const check = (label, file, budget) => {
  if (!file || !fs.existsSync(file)) {
    rows.push({ label, file: "(missing)", kb: NaN, budget, ok: false });
    return;
  }
  const kb = gz(file);
  rows.push({ label, file: path.relative(dist, file), kb, budget, ok: kb <= budget });
};

const entryJs = fromHtml(/<script[^>]+type="module"[^>]+src="\/?([^"]+)"/g).find((f) => /index-[^/]+\.js$/.test(f));
check("entry JS", entryJs, 79);

const vendor = fs.readdirSync(assets).find((f) => /^vendor-.*\.js$/.test(f));
check("vendor JS", vendor && path.join(assets, vendor), 120);

for (const css of fromHtml(/<link[^>]+rel="stylesheet"[^>]+href="\/?([^"]+\.css)"/g)) check("entry CSS", css, 45);

// the boot script carries {"pop":"/assets/fonts-….css","arcade":"/assets/fonts-….css"}
const boot = fs.readdirSync(assets).find((f) => /^theme-boot-.*\.js$/.test(f));
const bootFiles = boot ? fs.readFileSync(path.join(assets, boot), "utf8").match(/\{"pop":"[^"]+","arcade":"[^"]+"\}/) : null;
if (!bootFiles) rows.push({ label: "theme font CSS", file: "(boot script not found)", kb: NaN, budget: 16, ok: false });
else for (const [theme, href] of Object.entries(JSON.parse(bootFiles[0]))) check(`font CSS ${theme}`, path.join(dist, href), 16);

for (const chunk of fs.readdirSync(assets).filter((f) => /GameScreen-.*\.js$/.test(f)).sort()) {
  check(`game ${chunk.replace(/GameScreen-.*$/, "")}`, path.join(assets, chunk), 12);
}

const width = Math.max(...rows.map((r) => r.label.length));
for (const r of rows) {
  const kb = Number.isNaN(r.kb) ? "   —  " : r.kb.toFixed(1).padStart(6);
  console.log(`${r.ok ? "ok  " : "OVER"}  ${r.label.padEnd(width)}  ${kb} / ${String(r.budget).padStart(3)} KB  ${r.file}`);
}
const over = rows.filter((r) => !r.ok);
if (over.length > 0) {
  console.error(`\n${over.length} over budget`);
  process.exit(1);
}
console.log(`\nall ${rows.length} within budget`);
