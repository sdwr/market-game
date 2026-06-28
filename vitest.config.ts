import { defineConfig } from "vitest/config";

// The engine (order book, economy helpers) is pure TypeScript with no Workers
// runtime dependencies, so we test it in a plain Node environment. The Durable
// Object itself is verified live via `wrangler dev` + the browser preview.
export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
  },
});
