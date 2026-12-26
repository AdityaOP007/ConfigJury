import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import path from "node:path";
import { defineConfig } from "vite";

export default defineConfig(({ mode }) => {
  const demo = mode === "demo";
  return {
    plugins: [react(), tailwindcss()],
    // The demo gets an empty file instead of the pages that start and cancel tests.
    resolve: { alias: { "#tests": path.join(import.meta.dirname, "src/tests", demo ? "demo.ts" : "index.tsx") } },
    base: "./", // The demo must also work inside a folder of another website.
    publicDir: demo ? "demo" : false,
    build: { outDir: demo ? "dist-demo" : "dist", assetsInlineLimit: 0 },
    server: { host: "127.0.0.1", proxy: { "/api": "http://127.0.0.1:4170" } },
  };
});
