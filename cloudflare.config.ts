import { defineConfig } from "cf/config";

// The browser app is a directory of prebuilt static files; `node web/build.mjs`
// writes it. There is no server-side code, so this Worker has no entrypoint.
export default defineConfig({
  worker: {
    name: "textplate",
    compatibilityDate: "2026-12-06",
    domains: ["textplate.yushi91.com"],
  },
});
