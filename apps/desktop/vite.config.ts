import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { cpSync, existsSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

/**
 * Font của Excalidraw (bảng trắng) chép vào public/excalidraw-assets để app chạy không cần mạng
 * (mặc định Excalidraw tải font từ esm.sh). Bỏ bộ Xiaolai (chữ Hán, 13 MB): tiếng Việt không dùng.
 */
function excalidrawAssets(): Plugin {
  return {
    name: "excalidraw-assets",
    buildStart() {
      // gói không xuất package.json: lấy thư mục của file chính dist/prod/index.js
      const src = join(dirname(createRequire(import.meta.url).resolve("@excalidraw/excalidraw")), "fonts");
      const dst = join(__dirname, "public", "excalidraw-assets", "fonts");
      if (!existsSync(src)) throw new Error(`Không thấy font Excalidraw ở ${src}`);
      for (const f of readdirSync(src)) if (f !== "Xiaolai") cpSync(join(src, f), join(dst, f), { recursive: true });
    },
  };
}

// Cổng cố định để Tauri dev tìm thấy.
export default defineConfig({
  plugins: [react(), excalidrawAssets()],
  clearScreen: false,
  server: { port: 1420, strictPort: true },
  build: { target: "es2022", outDir: "dist" },
});
