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

// The active theme's font stylesheet must be requested before first paint,
// and the theme is only known from localStorage. The CSP allows no inline
// script, so a tiny external one (hashed, cached forever) runs from <head>:
// it sets data-theme and links that theme's font CSS (regular weight; the
// bold weight follows once in a room, theme/fonts.ts). The app's own
// `import("./fonts.<theme>")` later finds the <link> and adds nothing.
const THEME_FONT_CHUNKS = { pop: "/src/theme/fonts.pop.ts", arcade: "/src/theme/fonts.arcade.ts" } as const;
const themeFontBoot = (): Plugin => {
  let bootFile = "";
  return {
    name: "oneshot:theme-font-boot",
    enforce: "pre",
    apply: "build",
    generateBundle(_options, bundle) {
      const cssOf = (suffix: string): string => {
        for (const chunk of Object.values(bundle)) {
          if (chunk.type !== "chunk" || !chunk.facadeModuleId?.endsWith(suffix)) continue;
          const [css] = [...((chunk as { viteMetadata?: { importedCss: Set<string> } }).viteMetadata?.importedCss ?? [])];
          if (css) return `/${css}`;
        }
        throw new Error(`theme font stylesheet not found for ${suffix}`);
      };
      const files = { pop: cssOf(THEME_FONT_CHUNKS.pop), arcade: cssOf(THEME_FONT_CHUNKS.arcade) };
      // keep the theme rule in step with theme/index.ts (legacy cyber → arcade, anything else → pop)
      const source = `(function(){try{var f=${JSON.stringify(files)},t=localStorage.getItem("oneshot.theme");t=t==="arcade"||t==="cyber"?"arcade":"pop";document.documentElement.dataset.theme=t;var l=document.createElement("link");l.rel="stylesheet";l.href=f[t];l.setAttribute("blocking","render");document.head.appendChild(l)}catch(e){}})();\n`;
      bootFile = this.getFileName(this.emitFile({ type: "asset", name: "theme-boot.js", source }));
    },
    transformIndexHtml: {
      order: "post",
      handler() {
        if (!bootFile) throw new Error("theme boot script was not emitted");
        return [{ tag: "script", attrs: { src: `/${bootFile}` }, injectTo: "head-prepend" }];
      },
    },
  };
};

export default defineConfig({
  plugins: [woff2Only(), themeFontBoot(), react()],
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
        // the dynamic imports in games/registry.tsx.) The QR encoder and its
        // one dependency stay out: only the invite sheet loads them, lazily.
        manualChunks: (id) =>
          id.includes("/node_modules/") && /\.[cm]?[jt]sx?$/.test(id) && !/\/node_modules\/(qrcode|dijkstrajs)\//.test(id)
            ? "vendor"
            : undefined,
      },
    },
  },
  server: {
    port: 5173,
  },
});
