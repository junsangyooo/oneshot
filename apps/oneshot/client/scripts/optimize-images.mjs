// Theme art → WebP. Drop a 512×512 PNG next to the others under
// public/themes/<theme>/{avatars,games}/ and run:
//   node scripts/optimize-images.mjs
// Every PNG found there is converted and removed (the app only requests .webp).
// Needs `cwebp` on PATH (brew install webp / apt install webp).
//
// - pop (sticker illustration): lossy, resized to 3× the largest size it is
//   drawn at (avatar 56–64px → 192, game thumbnail 88px → 256).
// - arcade (32px pixel art enlarged to 512): lossless and NOT resized, so the
//   pixel grid stays exact; it is drawn with image-rendering: pixelated and
//   compresses to a few hundred bytes anyway.
import { execFileSync } from "node:child_process";
import { readdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const themesDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../public/themes");
const POP_SIZE = { avatars: 192, games: 256 };

let before = 0;
let after = 0;
for (const theme of ["pop", "arcade"]) {
  for (const kind of ["avatars", "games"]) {
    const dir = path.join(themesDir, theme, kind);
    for (const file of readdirSync(dir).filter((name) => name.endsWith(".png"))) {
      const source = path.join(dir, file);
      const target = source.replace(/\.png$/, ".webp");
      const args =
        theme === "arcade"
          ? ["-quiet", "-lossless", "-z", "9", "-exact"]
          : ["-quiet", "-q", "82", "-alpha_q", "90", "-m", "6", "-resize", String(POP_SIZE[kind]), String(POP_SIZE[kind])];
      execFileSync("cwebp", [...args, source, "-o", target]);
      before += statSync(source).size;
      after += statSync(target).size;
      rmSync(source);
      console.log(`${theme}/${kind}/${file} → ${path.basename(target)} (${statSync(target).size} B)`);
    }
  }
}
console.log(`total ${before} B → ${after} B`);
