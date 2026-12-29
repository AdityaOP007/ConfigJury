import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import path from "node:path";
import { defineConfig, type Plugin } from "vite";

/** What LinkedIn and others show for a shared link. They need the full address of the picture, and only Vercel knows it. */
const preview = (): Plugin => ({
  name: "preview",
  transformIndexHtml(html) {
    const text = (pattern: RegExp) => pattern.exec(html)![1]!;
    const host = process.env.VERCEL_PROJECT_PRODUCTION_URL, site = host ? `https://${host}/` : "./";
    const tags: Record<string, string> = {
      "og:type": "website", "og:site_name": "ConfigJury", "og:title": text(/<title>(.+)<\/title>/), "og:description": text(/name="description" content="([^"]+)"/),
      ...(host && { "og:url": site }),
      "og:image": `${site}preview.png`, "og:image:width": "1200", "og:image:height": "627",
      "og:image:alt": "A Kubernetes settings file in ConfigJury, with a verdict beside each tested line: Needed or No effect found",
    };
    return [...Object.entries(tags).map(([property, content]) => ({ tag: "meta", attrs: { property, content } })), { tag: "meta", attrs: { name: "twitter:card", content: "summary_large_image" } }];
  },
});

export default defineConfig(({ mode }) => {
  const demo = mode === "demo";
  return {
    plugins: [react(), tailwindcss(), demo && preview()],
    // The demo gets an empty file instead of the pages that start and cancel tests.
    resolve: { alias: { "#tests": path.join(import.meta.dirname, "src/tests", demo ? "demo.ts" : "index.tsx") } },
    base: "./", // The demo must also work inside a folder of another website.
    publicDir: demo ? "demo" : false,
    build: { outDir: demo ? "dist-demo" : "dist", assetsInlineLimit: 0 },
    server: { host: "127.0.0.1", proxy: { "/api": "http://127.0.0.1:4170" } },
  };
});
