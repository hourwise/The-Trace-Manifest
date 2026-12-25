// STOP-BURN configuration guard: an ordinary deployment build must not be able
// to restore the five retired Cron schedules.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cronScheduleFailures, cronTriggerSections } from "../scripts/cron-config-guard.mjs";

const WORKER_CONFIG = "wrangler.worker.toml";
const RETIRED = ["*/30 * * * *", "0 6 * * *", "0 9 * * *", "0 12 * * *", "0 18 * * *"];

const shipped = readFileSync(WORKER_CONFIG, "utf8");
const pkg = JSON.parse(readFileSync("package.json", "utf8"));

console.log("\n=== Cron configuration guard tests ===\n");

// The shipped configuration that `wrangler deploy` publishes.
assert.deepEqual(cronScheduleFailures(shipped), [], "the shipped Worker configuration declares no Cron schedules");

const shippedSections = cronTriggerSections(shipped);
assert.equal(shippedSections.length, 2, "both Worker trigger sections are present");
assert.deepEqual(
  shippedSections.map(({ section }) => section).sort(),
  ["env.preview.triggers", "triggers"],
  "the top-level and preview trigger sections are the ones declared",
);
for (const { section, hasCronKey, crons } of shippedSections) {
  assert(hasCronKey, `${section} declares an explicit crons list`);
  assert.deepEqual(crons, [], `${section} declares zero Cron schedules`);
}

// The retired expressions may only survive as documentation, never as values.
const uncommented = shipped
  .split(/\r?\n/)
  .filter((line) => !line.trimStart().startsWith("#"))
  .join("\n");
for (const expression of RETIRED) {
  assert(!uncommented.includes(`"${expression}"`), `${expression} is not an active Cron value`);
}

// A historic five-schedule block, exactly as the frozen candidate carried it.
const fiveSchedules = `[triggers]\ncrons = [\n  "*/30 * * * *",\n  "0 6 * * *",\n  "0 9 * * *",\n  "0 12 * * *",\n  "0 18 * * *"\n]\n\n[env.preview.triggers]\ncrons = []\n`;
const fiveFailures = cronScheduleFailures(fiveSchedules);
assert.equal(fiveFailures.length, 1, "restoring the five schedules produces exactly one failure");
assert.match(fiveFailures[0], /STOP-BURN: triggers declares Cron schedules/, "the failure names the offending section");
assert.deepEqual(
  cronTriggerSections(fiveSchedules)[0].crons,
  RETIRED,
  "the guard reads every restored expression",
);

// A single approved-looking schedule is still rejected while STOP-BURN holds.
assert.equal(
  cronScheduleFailures(`[triggers]\ncrons = ["*/30 * * * *"]\n`).length,
  1,
  "a single restored schedule is rejected",
);

// A comment or blank line between the header and the key cannot hide a schedule.
assert.equal(
  cronScheduleFailures(`[triggers]\n# activation pending\n\ncrons = ["*/30 * * * *"]\n`).length,
  1,
  "a commented trigger section cannot hide an active schedule",
);

// A preview-only schedule is rejected too.
assert.equal(
  cronScheduleFailures(`[triggers]\ncrons = []\n\n[env.preview.triggers]\ncrons = ["0 18 * * *"]\n`).length,
  1,
  "a preview schedule is rejected",
);

// Omitting the section entirely is not a way around the guard.
assert.equal(
  cronScheduleFailures(`[env.preview.triggers]\ncrons = []\n`).length,
  1,
  "a configuration without a top-level [triggers] section is rejected",
);
assert.equal(
  cronScheduleFailures(`[triggers]\n# crons removed\n`).length,
  1,
  "a trigger section without an explicit crons list is rejected",
);

// The guard is wired into the ordinary build and CI path.
assert.match(pkg.scripts.ci, /test:security/, "CI runs the security check");
assert.equal(pkg.scripts["test:security"], "node scripts/security-check.mjs", "the security check is the enforcing script");
const securityCheck = readFileSync("scripts/security-check.mjs", "utf8");
assert.match(securityCheck, /cronScheduleFailures\(readFileSync\(join\(root, "wrangler\.worker\.toml"\)/, "the security check guards the deployed Worker configuration");
assert.match(pkg.scripts["deploy:worker"], /--config wrangler\.worker\.toml/, "the deployment command publishes the guarded configuration");
assert.match(pkg.scripts.ci, /npm run build/, "CI also builds the deployable artifact");

console.log("Cron configuration guard tests: PASS\n");
