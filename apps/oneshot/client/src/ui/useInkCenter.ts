import { useEffect, useState } from "react";
import { useTheme } from "../theme";

/* Where to put a glyph so its INK sits on a point.

   SVG `dominant-baseline: central` centres the font's em box, not the digit:
   every font (and every engine's reading of its metrics) puts that box
   somewhere else around the figures — on iPhone Safari the loop clues sat
   visibly above their cells. Instead, each glyph is drawn once on a canvas
   (same font, same engine) and its ink found pixel by pixel; the text is then
   placed on the alphabetic baseline with that offset, so the middle of the
   ink lands on the point in every browser and both themes' numeral fonts.
   (Not measureText: WebKit's actualBoundingBox* gives the font box, not the
   ink — no better than `central`.)

   Returns, per glyph, the offset from the target point to the text anchor
   (`text-anchor: middle`, alphabetic baseline) in the probe element's own
   units (its computed font size), or null until it can be measured. */
export type InkOffset = { dx: number; dy: number };

const SIZE = 120; // drawing size (px); the result is scaled to the probe's font size

const measure = (ctx: CanvasRenderingContext2D, glyph: string): InkOffset | null => {
  const w = ctx.canvas.width;
  const h = ctx.canvas.height;
  const ax = w / 2; // the anchor the glyph is drawn at
  const ay = h * 0.7;
  ctx.clearRect(0, 0, w, h);
  ctx.fillText(glyph, ax, ay);
  const data = ctx.getImageData(0, 0, w, h).data;
  let minX = w;
  let maxX = -1;
  let minY = h;
  let maxY = -1;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      // at least half covered: the edge a reader sees
      if ((data[(y * w + x) * 4 + 3] ?? 0) >= 128) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return null;
  return { dx: (ax - (minX + maxX + 1) / 2) / SIZE, dy: (ay - (minY + maxY + 1) / 2) / SIZE };
};

export const useInkCenter = (probe: Element | null, glyphs: readonly string[]): Record<string, InkOffset> | null => {
  const theme = useTheme((s) => s.theme);
  const [offsets, setOffsets] = useState<Record<string, InkOffset> | null>(null);
  const key = glyphs.join("");
  useEffect(() => {
    if (!probe || typeof document === "undefined") return;
    const fonts = (document as Document & { fonts?: FontFaceSet }).fonts;
    let alive = true;
    const run = () => {
      if (!alive) return;
      const style = getComputedStyle(probe);
      const size = parseFloat(style.fontSize);
      const canvas = document.createElement("canvas");
      canvas.width = SIZE * 2;
      canvas.height = SIZE * 2;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx || !(size > 0)) return setOffsets(null);
      ctx.font = `${style.fontStyle} ${style.fontWeight} ${SIZE}px ${style.fontFamily}`;
      ctx.fillStyle = "#000";
      ctx.textAlign = "center";
      ctx.textBaseline = "alphabetic";
      const next: Record<string, InkOffset> = {};
      for (const glyph of key) {
        const ink = measure(ctx, glyph);
        if (!ink) return setOffsets(null);
        next[glyph] = { dx: ink.dx * size, dy: ink.dy * size };
      }
      setOffsets(next);
    };
    // the theme's numeral font may still be on its way: measure now, and again when it lands
    run();
    const style = getComputedStyle(probe);
    fonts?.load?.(`${style.fontWeight} ${SIZE}px ${style.fontFamily}`, key).then(run, run);
    fonts?.addEventListener?.("loadingdone", run);
    return () => {
      alive = false;
      fonts?.removeEventListener?.("loadingdone", run);
    };
  }, [probe, key, theme]);
  return offsets;
};
