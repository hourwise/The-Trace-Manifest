import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// Retain the R2 stress entry point and use the regression fixture with live RSS sampling.
const testFile = fileURLToPath(new URL("../tests/security-history-scan.test.mjs", import.meta.url));
const result = spawnSync(process.execPath, ["--expose-gc", "--test", "--test-name-pattern=clean and violating history over", testFile], {
  stdio: "inherit",
  env: { ...process.env, TRACE_HISTORY_STRESS: "1" },
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
