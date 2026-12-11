import path from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import type { Plugin } from "vite";

const currentDir = path.dirname(fileURLToPath(import.meta.url));

// Every browser this app supports reads woff2, so the woff fallback that
// @fontsource lists for each slice is dropped: half the font files in dist and
// a shorter render-blocking stylesheet.
const woff2Only = (): Plugin => ({
  name: "oneshot:woff2-only",
  enforce: "pre",
  transform(code, id) {
    if (!/@fontsource\/[^?]*\.css(\?|$)/.test(id)) return null;
    return { code: code.replace(/,\s*url\([^)]*\.woff\)\s*format\(['"]woff['"]\)/g, ""), map: null };
  },
});

export default defineConfig({
  plugins: [woff2Only(), react()],
  resolve: {
    alias: {
      "@oneshot/shared": path.resolve(currentDir, "../shared/src/index.ts"),
      "@": path.resolve(currentDir, "src"),
    },
  },
  build: {
    // Font slices stay as files. Vite would otherwise inline every slice under
    // 4 KB into the CSS as base64, making the render-blocking stylesheet carry
    // glyphs no screen asked for.
    assetsInlineLimit: (filePath) => (/\.woff2?$/.test(filePath) ? false : undefined),
    rollupOptions: {
      output: {
        // Libraries change far less often than the app: a separate chunk keeps
        // them cached across deploys. (Game screens split themselves through
        // the dynamic imports in games/registry.tsx.)
        manualChunks: (id) => (id.includes("/node_modules/") && /\.[cm]?[jt]sx?$/.test(id) ? "vendor" : undefined),
      },
    },
  },
  server: {
    port: 5173,
  },
});
