import { readFileSync } from "node:fs";
import { SQLiteD1 } from "./sqlite-d1";
import {
  acquireCronLease,
  completeCronLease,
  CRON_LEASE_EXPIRED_MESSAGE,
  CRON_LEASE_TIMEOUT_SECONDS,
  cronJobId,
} from "../workers/ingestion/cron-lease";
import ingestionWorker from "../workers/ingestion/index";

const CRON = "*/30 * * * *";
const OTHER_CRON = "0 18 * * *";
const UNKNOWN_CRON = "*/17 * * * *";
const START = new Date("2026-09-06T00:00:00.000Z");

let passed = 0;
let failed = 0;
const failures: string[] = [];

function assert(condition: boolean, message: string): void {
  if (condition) passed++;
  else {
    failed++;
    failures.push(`  FAIL: ${message}`);
  }
}

function buildDatabase(): SQLiteD1 {
  const db = new SQLiteD1(false, false, false);
  db.sqlite.exec(readFileSync("db/migration-0072-trace-v1-scheduler-leases.sql", "utf8"));
  return db;
}

function at(seconds: number): Date {
  return new Date(START.getTime() + seconds * 1000);
}

function row<T extends Record<string, unknown>>(db: SQLiteD1, sql: string, ...values: unknown[]): T | undefined {
  return db.sqlite.prepare(sql).get(...values as any[]) as T | undefined;
}

console.log("\n=== Scheduler Lease Tests ===\n");

{
  const db = buildDatabase();
  const [first, second] = await Promise.all([
    acquireCronLease(db.asD1(), CRON, { now: START, leaseId: "lease-same-a" }),
    acquireCronLease(db.asD1(), CRON, { now: START, leaseId: "lease-same-b" }),
  ]);
  assert(Boolean(first) !== Boolean(second), "successive/concurrent same-job invocation cannot overlap");
  db.close();
}

{
  const db = buildDatabase();
  const first = await acquireCronLease(db.asD1(), CRON, { now: START, leaseId: "lease-a" });
  const other = await acquireCronLease(db.asD1(), OTHER_CRON, { now: START, leaseId: "lease-health" });
  assert(Boolean(first), "primary job acquired a lease");
  assert(Boolean(other), "different job identity may execute concurrently");
  db.close();
}

{
  const db = buildDatabase();
  const first = await acquireCronLease(db.asD1(), CRON, { now: START, leaseId: "lease-release-a" });
  if (first) {
    await completeCronLease(db.asD1(), first, {
      status: "completed",
      itemsProcessed: 0,
      itemsFailed: 0,
      itemsRejected: 0,
      itemsSkipped: 0,
      now: at(10),
    });
  }
  const second = await acquireCronLease(db.asD1(), CRON, { now: at(11), leaseId: "lease-release-b" });
  assert(Boolean(second), "normal completion releases authority for the next invocation");
  assert(row(db, "SELECT status FROM cron_scheduler_leases WHERE lease_id = ?", "lease-release-a")?.status === "released",
    "normal completion closes the prior lease");
  db.close();
}

{
  const db = buildDatabase();
  const first = await acquireCronLease(db.asD1(), CRON, { now: START, leaseId: "lease-live" });
  const second = await acquireCronLease(db.asD1(), CRON, {
    now: at(CRON_LEASE_TIMEOUT_SECONDS - 1),
    leaseId: "lease-not-yet-stale",
  });
  assert(Boolean(first), "initial lease acquired for non-stale test");
  assert(!second, "a non-stale lease cannot be stolen");
  db.close();
}

{
  const db = buildDatabase();
  const first = await acquireCronLease(db.asD1(), CRON, { now: START, leaseId: "lease-expired-a" });
  const second = await acquireCronLease(db.asD1(), CRON, {
    now: at(CRON_LEASE_TIMEOUT_SECONDS),
    leaseId: "lease-expired-b",
  });
  assert(Boolean(first) && Boolean(second), "an expired lease can be deterministically recovered");
  assert(Boolean(first && second && second.runId !== first.runId), "replacement lease binds to a new authoritative run ID");
  assert(row(db, "SELECT status, superseded_by_lease_id FROM cron_scheduler_leases WHERE lease_id = ?", "lease-expired-a")?.status === "recovered",
    "stale recovery closes the prior lease explicitly");
  assert(row(db, "SELECT recovered_from_lease_id, recovered_from_run_id, acquired_at FROM cron_scheduler_leases WHERE lease_id = ?", "lease-expired-b")?.recovered_from_lease_id === "lease-expired-a",
    "stale recovery retains auditable prior lease linkage");
  assert(row(db, "SELECT recovered_from_run_id FROM cron_scheduler_leases WHERE lease_id = ?", "lease-expired-b")?.recovered_from_run_id === first?.runId,
    "stale recovery retains the prior authoritative run ID");
  assert(row(db, "SELECT acquired_at FROM cron_scheduler_leases WHERE lease_id = ?", "lease-expired-b")?.acquired_at === second?.acquiredAt,
    "replacement lease retains its acquisition timestamp");
  assert(row(db, "SELECT superseded_by_lease_id FROM cron_scheduler_leases WHERE lease_id = ?", "lease-expired-a")?.superseded_by_lease_id === "lease-expired-b",
    "prior lease links forward to its replacement");
  db.close();
}

{
  const db = buildDatabase();
  const abandoned = await acquireCronLease(db.asD1(), CRON, {
    now: START,
    leaseId: "tier-a-abandoned",
  });
  const nextRecurrence = await acquireCronLease(db.asD1(), CRON, {
    now: at(30 * 60),
    leaseId: "tier-a-next-recurrence",
  });
  assert(Boolean(abandoned), "Tier-A acquired an initial lease before abandonment");
  assert(
    nextRecurrence?.leaseId === "tier-a-next-recurrence",
    "an abandoned Tier-A lease is expired before the next 30-minute recurrence",
  );
  db.close();
}

{
  const db = buildDatabase();
  db.sqlite.prepare(
    "INSERT INTO cron_runs (cron_expression, status, started_at) VALUES (?, 'running', ?)"
  ).run(CRON, "2025-01-01T00:00:00.000Z");
  const lease = await acquireCronLease(db.asD1(), CRON, { now: START, leaseId: "lease-history-isolated" });
  assert(Boolean(lease), "historical pre-lease running rows do not block acquisition");
  assert(row(db, "SELECT scheduler_lease_id FROM cron_runs WHERE started_at = ?", "2025-01-01T00:00:00.000Z")?.scheduler_lease_id == null,
    "historical row remains unlinked and unchanged");
  db.close();
}

{
  const db = buildDatabase();
  assert(cronJobId(UNKNOWN_CRON) === null, "unknown cron expressions have no job identity");

  const lease = await acquireCronLease(db.asD1(), UNKNOWN_CRON, {
    now: START,
    leaseId: "unknown-cron-lease",
  });
  assert(lease === null, "unknown cron expressions acquire no lease");

  await ingestionWorker.scheduled(
    { cron: UNKNOWN_CRON } as Parameters<typeof ingestionWorker.scheduled>[0],
    { DB: db.asD1() } as Parameters<typeof ingestionWorker.scheduled>[1],
    {} as Parameters<typeof ingestionWorker.scheduled>[2],
  );

  const runs = db.sqlite.prepare("SELECT COUNT(*) AS count FROM cron_runs").get() as { count: number };
  const leases = db.sqlite.prepare("SELECT COUNT(*) AS count FROM cron_scheduler_leases").get() as { count: number };
  assert(runs.count === 0, "unknown cron expressions create no authoritative run");
  assert(leases.count === 0, "unknown cron expressions execute no workflow or lease path");
  db.close();
}

{
  const db = buildDatabase();
  const abandoned = await acquireCronLease(db.asD1(), CRON, { now: START, leaseId: "lease-expiry-settles" });
  const recoveredAt = at(CRON_LEASE_TIMEOUT_SECONDS + 1);
  const replacement = await acquireCronLease(db.asD1(), CRON, {
    now: recoveredAt,
    leaseId: "lease-expiry-replacement",
  });
  const abandonedRun = row(
    db,
    "SELECT status, completed_at, error_message FROM cron_runs WHERE id = ?",
    abandoned?.runId,
  );
  assert(abandonedRun?.status === "failed", "an expired lease settles its abandoned run as failed");
  assert(
    abandonedRun?.completed_at === recoveredAt.toISOString(),
    "the abandoned run records the recovery time as its completion",
  );
  assert(
    abandonedRun?.error_message === CRON_LEASE_EXPIRED_MESSAGE,
    "the abandoned run records the bounded expiry reason",
  );
  assert(
    row(db, "SELECT status, completed_at FROM cron_runs WHERE id = ?", replacement?.runId)?.status === "running",
    "the replacement run is the only open run",
  );
  assert(
    row(db, "SELECT COUNT(*) AS count FROM cron_runs WHERE status = 'running'")?.count === 1,
    "settling the abandoned run leaves one open run",
  );
  db.close();
}

{
  const db = buildDatabase();
  const first = await acquireCronLease(db.asD1(), CRON, { now: START, leaseId: "lease-legit" });
  if (first) {
    await completeCronLease(db.asD1(), first, {
      status: "completed",
      itemsProcessed: 3,
      itemsFailed: 0,
      itemsRejected: 0,
      itemsSkipped: 0,
      now: at(30),
    });
  }
  const before = row(db, "SELECT status, completed_at, error_message FROM cron_runs WHERE id = ?", first?.runId);
  const second = await acquireCronLease(db.asD1(), CRON, {
    now: at(CRON_LEASE_TIMEOUT_SECONDS + 5),
    leaseId: "lease-legit-next",
  });
  const after = row(db, "SELECT status, completed_at, error_message FROM cron_runs WHERE id = ?", first?.runId);
  assert(before?.status === "completed", "a legitimate completion is retained as a terminal audit row");
  assert(
    before?.completed_at === after?.completed_at && before?.error_message === after?.error_message,
    "recovery never rewrites a completed run",
  );
  assert(Boolean(second) && second?.runId !== first?.runId, "a released lease still allows the next acquisition");
  assert(
    row(db, "SELECT superseded_by_lease_id FROM cron_scheduler_leases WHERE lease_id = ?", "lease-legit")
      ?.superseded_by_lease_id == null,
    "a normally released lease is not marked as superseded",
  );
  db.close();
}

{
  const db = buildDatabase();
  const first = await acquireCronLease(db.asD1(), CRON, { now: START, leaseId: "lease-orphan-run" });
  assert(Boolean(first), "the terminal-run case starts from an acquired lease");
  // A terminal completion whose lease release never landed: the run is closed
  // but the lease is still active when it expires.
  db.sqlite
    .prepare("UPDATE cron_runs SET completed_at = ?, status = 'completed' WHERE id = ?")
    .run(at(60).toISOString(), first!.runId);
  const second = await acquireCronLease(db.asD1(), CRON, {
    now: at(CRON_LEASE_TIMEOUT_SECONDS + 1),
    leaseId: "lease-orphan-next",
  });
  const settled = row(db, "SELECT status, completed_at, error_message FROM cron_runs WHERE id = ?", first?.runId);
  assert(settled?.status === "completed", "an already terminal run is never downgraded by lease expiry");
  assert(settled?.completed_at === at(60).toISOString(), "an already terminal run keeps its own completion time");
  assert(settled?.error_message == null, "an already terminal run gains no expiry reason");
  assert(Boolean(second), "expired authority is still recovered after an unreleased terminal run");
  db.close();
}

{
  const db = buildDatabase();
  const first = await acquireCronLease(db.asD1(), CRON, { now: START, leaseId: "lease-live-blocker" });
  const blocked = await acquireCronLease(db.asD1(), CRON, {
    now: at(CRON_LEASE_TIMEOUT_SECONDS - 1),
    leaseId: "lease-live-blocked",
  });
  assert(blocked === null, "a live lease still blocks a second acquisition");
  assert(
    row(db, "SELECT status FROM cron_runs WHERE id = ?", first?.runId)?.status === "running",
    "a blocked acquisition settles nothing",
  );
  assert(row(db, "SELECT COUNT(*) AS count FROM cron_runs")?.count === 1, "a blocked acquisition creates no run");
  db.close();
}

{
  const db = buildDatabase();
  const abandoned = await acquireCronLease(db.asD1(), CRON, { now: START, leaseId: "lease-race-original" });
  const expiresAt = at(CRON_LEASE_TIMEOUT_SECONDS + 1);
  const [left, right] = await Promise.all([
    acquireCronLease(db.asD1(), CRON, { now: expiresAt, leaseId: "lease-race-left" }),
    acquireCronLease(db.asD1(), CRON, { now: expiresAt, leaseId: "lease-race-right" }),
  ]);
  assert(Boolean(left) !== Boolean(right), "concurrent recovery cannot grant two authorities");
  assert(
    row(db, "SELECT COUNT(*) AS count FROM cron_runs WHERE status = 'failed'")?.count === 1,
    "concurrent recovery settles exactly one abandoned run",
  );
  assert(
    row(db, "SELECT COUNT(*) AS count FROM cron_runs WHERE status = 'running'")?.count === 1,
    "concurrent recovery leaves exactly one open run",
  );
  assert(
    row(db, "SELECT status FROM cron_runs WHERE id = ?", abandoned?.runId)?.status === "failed",
    "the winning recovery settles the abandoned run",
  );
  db.close();
}

{
  const db = buildDatabase();
  const first = await acquireCronLease(db.asD1(), CRON, { now: START, leaseId: "lease-chain-1" });
  const second = await acquireCronLease(db.asD1(), CRON, {
    now: at(CRON_LEASE_TIMEOUT_SECONDS + 1),
    leaseId: "lease-chain-2",
  });
  const firstClosedAt = row(db, "SELECT completed_at FROM cron_runs WHERE id = ?", first?.runId)?.completed_at;
  const third = await acquireCronLease(db.asD1(), CRON, {
    now: at(CRON_LEASE_TIMEOUT_SECONDS * 2 + 2),
    leaseId: "lease-chain-3",
  });
  assert(Boolean(second) && Boolean(third), "repeated expiry keeps granting authority");
  assert(
    row(db, "SELECT status FROM cron_runs WHERE id = ?", second?.runId)?.status === "failed",
    "each recovery settles the run it replaced",
  );
  assert(
    row(db, "SELECT completed_at FROM cron_runs WHERE id = ?", first?.runId)?.completed_at === firstClosedAt,
    "a later recovery does not rewrite an earlier settlement",
  );
  assert(
    row(db, "SELECT COUNT(*) AS count FROM cron_runs WHERE status = 'failed'")?.count === 2,
    "repeated recovery settles every abandoned run exactly once",
  );
  assert(
    row(db, "SELECT COUNT(*) AS count FROM cron_runs WHERE status = 'running'")?.count === 1,
    "repeated recovery leaves a single open run",
  );
  db.close();
}

{
  const db = buildDatabase();
  const other = await acquireCronLease(db.asD1(), OTHER_CRON, { now: START, leaseId: "lease-other-holder" });
  const mine = await acquireCronLease(db.asD1(), CRON, { now: START, leaseId: "lease-mine" });
  const next = await acquireCronLease(db.asD1(), CRON, {
    now: at(CRON_LEASE_TIMEOUT_SECONDS + 1),
    leaseId: "lease-mine-next",
  });
  assert(Boolean(next), "this job recovers its own expired authority");
  assert(
    row(db, "SELECT status FROM cron_runs WHERE id = ?", other?.runId)?.status === "running",
    "another job's run is never settled by this job's recovery",
  );
  assert(
    row(db, "SELECT status FROM cron_runs WHERE id = ?", mine?.runId)?.status === "failed",
    "this job's abandoned run is settled",
  );
  db.close();
}

{
  const db = buildDatabase();
  const mine = await acquireCronLease(db.asD1(), CRON, { now: START, leaseId: "lease-identity-mine" });
  // A legacy run with no lease linkage is the decoy: the copied run_id on the
  // expired lease is made to point at it, so settlement must follow the lease
  // linkage rather than the denormalised id.
  db.sqlite
    .prepare("INSERT INTO cron_runs (cron_expression, status, started_at) VALUES (?, 'running', ?)")
    .run(CRON, "2026-01-01T00:00:00.000Z");
  const decoyId = (db.sqlite.prepare("SELECT id FROM cron_runs WHERE scheduler_lease_id IS NULL").get() as { id: number }).id;
  db.sqlite
    .prepare("UPDATE cron_scheduler_leases SET run_id = ? WHERE lease_id = ?")
    .run(decoyId, "lease-identity-mine");
  await acquireCronLease(db.asD1(), CRON, {
    now: at(CRON_LEASE_TIMEOUT_SECONDS + 1),
    leaseId: "lease-identity-next",
  });
  assert(
    row(db, "SELECT status FROM cron_runs WHERE id = ?", decoyId)?.status === "running",
    "an unrelated run referenced only by a copied run_id is never settled",
  );
  assert(
    row(db, "SELECT status FROM cron_runs WHERE id = ?", mine?.runId)?.status === "failed",
    "the run actually linked to the expired lease is the one settled",
  );
  db.close();
}

{
  const db = buildDatabase();
  const abandoned = await acquireCronLease(db.asD1(), CRON, { now: START, leaseId: "lease-fail-closed" });
  db.sqlite.exec(`
    CREATE TRIGGER block_lease_run BEFORE INSERT ON cron_runs
    WHEN NEW.scheduler_lease_id = 'lease-fail-closed-next'
    BEGIN SELECT RAISE(ABORT, 'run insert blocked'); END;
  `);
  let rejected = false;
  try {
    await acquireCronLease(db.asD1(), CRON, {
      now: at(CRON_LEASE_TIMEOUT_SECONDS + 1),
      leaseId: "lease-fail-closed-next",
    });
  } catch {
    rejected = true;
  }
  assert(rejected, "a failed recovery rejects instead of granting authority");
  assert(
    row(db, "SELECT status FROM cron_scheduler_leases WHERE lease_id = ?", "lease-fail-closed")?.status === "active",
    "a failed recovery leaves the expired lease untouched",
  );
  assert(
    row(db, "SELECT status FROM cron_runs WHERE id = ?", abandoned?.runId)?.status === "running",
    "a failed recovery rolls back the abandoned-run settlement",
  );
  db.close();
}

{
  const db = buildDatabase();
  const first = await acquireCronLease(db.asD1(), CRON, { now: START, leaseId: "lease-failed-a" });
  if (first) {
    await completeCronLease(db.asD1(), first, {
      status: "failed",
      errorMessage: "deterministic test failure",
      itemsProcessed: 0,
      itemsFailed: 1,
      itemsRejected: 0,
      itemsSkipped: 0,
      now: at(20),
    });
  }
  const second = await acquireCronLease(db.asD1(), CRON, { now: at(21), leaseId: "lease-failed-b" });
  assert(Boolean(second), "failed execution cannot leave permanent unrecoverable authority");
  assert(row(db, "SELECT status, error_message FROM cron_runs WHERE scheduler_lease_id = ?", "lease-failed-a")?.status === "failed",
    "failed execution is retained as a terminal audit row");
  db.close();
}

console.log(`\n========================================`);
console.log(`  PASSED: ${passed}  FAILED: ${failed}`);
console.log(`========================================\n`);
if (failures.length > 0) {
  failures.forEach((failure) => console.log(failure));
  throw new Error(`${failed} scheduler lease test${failed === 1 ? "" : "s"} failed.`);
}
console.log("All scheduler lease tests passed.\n");
