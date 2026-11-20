import * as os from "node:os";
import * as path from "node:path";

// Isolated throwaway DB per run: config.ts/db/index.ts resolve the database path
// once at import time, so this must run before any src module is loaded.
process.env.DATABASE_PATH = path.join(
  os.tmpdir(),
  `daily-planner-test-${process.pid}-${Date.now()}.db`,
);
