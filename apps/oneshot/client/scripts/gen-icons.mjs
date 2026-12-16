// Generates src/ui/icons.generated.ts: inline SVG markup for UI icons
// (pop = Phosphor, arcade = Pixelarticons, both MIT) and the per-theme game glyphs
// drawn for this product (product/_work/codex/icons2). No icon font, no CDN.
// Run: node scripts/gen-icons.mjs
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const phosphor = path.resolve(here, "../node_modules/@phosphor-icons/core/assets");
const pixel = path.resolve(here, "../node_modules/pixelarticons/svg");
const glyphDir = path.resolve(here, "../../../../product/_work/codex/icons2");
const target = path.resolve(here, "../src/ui/icons.generated.ts");

// name: [phosphor "<weight>/<file>", pixelarticons "<file>"]
const ICONS = {
  gear: ["fill/gear-fill", "settings-cog"],
  dots: ["bold/dots-three-bold", "more-horizontal"],
  copy: ["fill/copy-fill", "copy"],
  link: ["bold/link-bold", "link"],
  share: ["fill/share-network-fill", "share"],
  qr: ["fill/qr-code-fill", "qr-code"],
  users: ["fill/users-three-fill", "users"],
  clock: ["fill/clock-fill", "clock"],
  flag: ["fill/flag-fill", "flag"],
  crown: ["fill/crown-fill", "crown"],
  close: ["bold/x-bold", "close"],
  plus: ["bold/plus-bold", "plus"],
  minus: ["bold/minus-bold", "minus"],
  check: ["bold/check-bold", "check"],
  warning: ["fill/warning-fill", "warning-diamond"],
  help: ["fill/question-fill", "circle-question"],
  eye: ["fill/eye-fill", "eye"],
  leave: ["fill/sign-out-fill", "logout"],
  trophy: ["fill/trophy-fill", "trophy"],
  replay: ["bold/arrow-clockwise-bold", "reload"],
  cards: ["fill/cards-fill", "card"],
  chevron: ["bold/caret-right-bold", "chevron-right"],
  offline: ["fill/wifi-slash-fill", "zap-off"],
  error: ["fill/x-circle-fill", "cancel"],
  info: ["fill/info-fill", "info-box"],
  external: ["bold/arrow-square-out-bold", "external-link"],
  spinner: ["bold/circle-notch-bold", "loader"],
  home: ["fill/house-fill", "home"],
  lock: ["fill/lock-fill", "lock"],
};
// Game glyphs follow the shared catalog (read as text — it is TypeScript): every
// "available" game must have both glyph files; a game not out yet is included
// when its files exist (so its art is ready the day it ships).
const catalogFile = path.resolve(here, "../../shared/src/games/catalog.ts");
const catalog = [...readFileSync(catalogFile, "utf8").matchAll(/\bid:\s*"([^"]+)"[\s\S]*?\bstatus:\s*"([^"]+)"/g)].map(
  ([, id, status]) => ({ id, status }),
);
if (catalog.length === 0) throw new Error(`no games found in ${catalogFile}`);
const glyphFiles = (id) => ["pop", "arcade"].map((theme) => path.join(glyphDir, `${id}-glyph-${theme}.svg`));
const missing = catalog.filter((g) => g.status === "available" && !glyphFiles(g.id).every(existsSync)).map((g) => g.id);
if (missing.length > 0) {
  throw new Error(`available games without both glyph files (${glyphDir}/<id>-glyph-{pop,arcade}.svg): ${missing.join(", ")}`);
}
const GAMES = catalog.filter((g) => glyphFiles(g.id).every(existsSync)).map((g) => g.id);

const parse = (file) => {
  if (!existsSync(file)) throw new Error(`missing icon source: ${file}`);
  const svg = readFileSync(file, "utf8");
  const viewBox = svg.match(/viewBox="([^"]+)"/)?.[1] ?? "0 0 24 24";
  const inner = svg
    .replace(/^[\s\S]*?<svg[^>]*>/, "")
    .replace(/<\/svg>\s*$/, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\s*\n\s*/g, "")
    .trim();
  return { viewBox, inner };
};

// Pixel glyphs arrive as hundreds of 1x1 <rect>s; merge each row's runs into one
// path per fill so the generated module stays small. Geometry is unchanged.
const packRects = ({ viewBox, inner }) => {
  const rects = [...inner.matchAll(/<rect x="(\d+)" y="(\d+)" width="(\d+)" height="(\d+)" fill="([^"]+)"\/>/g)];
  if (rects.length === 0 || rects.length !== (inner.match(/<rect/g) ?? []).length) return { viewBox, inner };
  const byFill = new Map();
  for (const [, x, y, w, h, fill] of rects) {
    if (!byFill.has(fill)) byFill.set(fill, []);
    byFill.get(fill).push([+x, +y, +w, +h]);
  }
  let packed = "";
  for (const [fill, list] of byFill) {
    list.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
    const runs = [];
    for (const r of list) {
      const last = runs[runs.length - 1];
      if (last && last[1] === r[1] && last[3] === r[3] && last[0] + last[2] === r[0]) last[2] += r[2];
      else runs.push([...r]);
    }
    packed += `<path fill="${fill}" d="${runs.map(([x, y, w, h]) => `M${x} ${y}h${w}v${h}h-${w}z`).join("")}"/>`;
  }
  return { viewBox, inner: packed };
};

const icons = {};
for (const [name, [ph, px]] of Object.entries(ICONS)) {
  icons[name] = {
    pop: parse(path.join(phosphor, `${ph}.svg`)),
    arcade: parse(path.join(pixel, `${px}.svg`)),
  };
}
const glyphs = {};
for (const id of GAMES) {
  glyphs[id] = {
    pop: parse(path.join(glyphDir, `${id}-glyph-pop.svg`)),
    arcade: packRects(parse(path.join(glyphDir, `${id}-glyph-arcade.svg`))),
  };
}

const out = `/* GENERATED by scripts/gen-icons.mjs — do not edit by hand.
   UI icons: Phosphor (pop) and Pixelarticons (arcade), both MIT.
   Game glyphs: drawn for OneShot (product/_work/codex/icons2). */
export type SvgSource = { viewBox: string; inner: string };
export type ThemedSvg = { pop: SvgSource; arcade: SvgSource };

export const UI_ICONS = ${JSON.stringify(icons, null, 1)} as const satisfies Record<string, ThemedSvg>;
export type IconName = keyof typeof UI_ICONS;

export const GAME_GLYPHS: Record<string, ThemedSvg> = ${JSON.stringify(glyphs, null, 1)};
`;
writeFileSync(target, out);
console.log(Object.keys(icons).length, "icons,", Object.keys(glyphs).length, "game glyphs");
