import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig(({ mode }) => {
  const demo = mode === "demo";
  return {
    plugins: [react(), tailwindcss()],
    base: "./", // The demo must also work inside a folder of another website.
    publicDir: demo ? "demo" : false,
    build: { outDir: demo ? "dist-demo" : "dist", assetsInlineLimit: 0 },
    server: { host: "127.0.0.1", proxy: { "/api": "http://127.0.0.1:4170" } },
  };
});
