import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// `npm run dev:pages` serves the Pages Functions on 8788; Vite forwards them for hot reload.
const pages = { target: "http://127.0.0.1:8788", changeOrigin: true };

export default defineConfig({
  plugins: [react()],
  build: { rollupOptions: { input: ["index.html", "detective.html"] } },
  server: {
    port: 5173,
    proxy: { "/api": pages, "/claims": pages },
  },
});
