import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // Every test run gets its own throwaway SQLite file: config.ts and db/index.ts
    // read DATABASE_PATH at import time, so it must be set before any src import.
    setupFiles: ["test/setup.ts"],
    include: ["src/**/*.test.ts", "test/**/*.test.ts"],
  },
});
