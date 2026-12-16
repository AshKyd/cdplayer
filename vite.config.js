import { defineConfig } from "vite";
import { sveltekit } from "@sveltejs/kit/vite";
import { readFileSync } from "node:fs";
import process from "node:process";
const host = process.env.TAURI_DEV_HOST;
const { version } = JSON.parse(readFileSync("./package.json", "utf8"));

// https://vite.dev/config/
export default defineConfig(() => ({
  plugins: [sveltekit()],

  // Shown in Settings > About. The date is when this build started.
  define: {
    __APP_VERSION__: JSON.stringify(version),
    __BUILD_DATE__: JSON.stringify(new Date().toISOString()),
  },

  // The oldest webview we support is Linux's WebKitGTK 2.50 (Ubuntu 22.04), roughly Safari 26.0. Syntax and CSS
  // newer than that are rewritten; newer APIs are not, so check them by hand (devdocs/webview-support.md).
  // Windows' WebView2 is an up-to-date Chromium.
  build: {
    target: ["safari26"],
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || "127.0.0.1",
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
