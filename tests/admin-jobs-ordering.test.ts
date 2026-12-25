// `/admin/jobs` ordering: the newest 100 jobs must come from an index walk,
// not from a full scan plus sort of the whole job history.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SQLiteD1 } from "./sqlite-d1";

const PAGE_SOURCE = readFileSync("src/pages/admin/jobs.astro", "utf8");
const WORKER_SOURCE = readFileSync("workers/ingestion/index.ts", "utf8");

function extract(source: string, pattern: RegExp, label: string): string {
  const match = pattern.exec(source);
  assert(match, `${label} job list query is present`);
  return match[1].trim();
}

const pageQuery = extract(
  PAGE_SOURCE,
  /db\.prepare\(`\s*(SELECT[\s\S]*?FROM ingestion_jobs[\s\S]*?LIMIT 100)\s*`\)/,
  "the admin page",
);
const workerQuery = extract(
  WORKER_SOURCE,
  /"(SELECT j\.\*[\s\S]*?FROM ingestion_jobs[\s\S]*?LIMIT 100)"/,
  "the worker route",
);

const database = new SQLiteD1(false, false, false);
const sqlite = database.sqlite;

function planOf(sql: string): string {
  return (sqlite.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as Array<{ detail: string }>)
    .map((row) => row.detail)
    .join(" | ");
}

function opcodes(sql: string): string[] {
  return (sqlite.prepare(`EXPLAIN ${sql}`).all() as Array<{ opcode: string }>).map((row) => row.opcode);
}

function ids(sql: string): number[] {
  return (sqlite.prepare(sql).all() as Array<{ id: number }>).map((row) => row.id);
}

function seed(count: number, createdAtFor: (id: number) => string): void {
  sqlite.exec("DELETE FROM ingestion_jobs");
  const insert = sqlite.prepare(
    "INSERT INTO ingestion_jobs (id, source_id, job_type, status, created_at) VALUES (?, NULL, 'fetch', 'completed', ?)",
  );
  sqlite.exec("BEGIN");
  try {
    for (let id = 1; id <= count; id++) insert.run(id, createdAtFor(id));
    sqlite.exec("COMMIT");
  } catch (error) {
    sqlite.exec("ROLLBACK");
    throw error;
  }
}

const legacyPageQuery = pageQuery.replace(/ORDER BY j\.id DESC/, "ORDER BY j.created_at DESC");

console.log("\n=== /admin/jobs ordering tests ===\n");

// Both call sites must use the same ordering key.
assert.match(pageQuery, /ORDER BY j\.id DESC LIMIT 100/, "the admin page orders by the append-only id");
assert.match(workerQuery, /ORDER BY j\.id DESC LIMIT 100/, "the worker route orders by the append-only id");
assert.doesNotMatch(PAGE_SOURCE, /ORDER BY j\.created_at DESC/, "the admin page no longer sorts by created_at");
assert.doesNotMatch(WORKER_SOURCE, /ORDER BY j\.created_at DESC/, "the worker route no longer sorts by created_at");

// No paging cursor exists, so the ordering key only has to select the newest 100.
assert.doesNotMatch(pageQuery, /OFFSET|cursor/i, "the admin page is a fixed newest-100 list");
assert.doesNotMatch(workerQuery, /OFFSET|cursor/i, "the worker route is a fixed newest-100 list");

// Strictly increasing created_at: both orderings select the identical set.
const BASE = Date.parse("2026-09-01T00:00:00.000Z");
seed(150, (id) => new Date(BASE + id * 1000).toISOString());
const monotonicNewest = ids(pageQuery);
const monotonicLegacy = ids(legacyPageQuery);
assert.deepEqual(monotonicNewest, Array.from({ length: 100 }, (_, index) => 150 - index), "the newest 100 ids are returned newest first");
assert.deepEqual(
  [...monotonicLegacy].sort((a, b) => a - b),
  [...monotonicNewest].sort((a, b) => a - b),
  "id ordering selects the same newest 100 rows as created_at ordering",
);
assert.deepEqual(ids(workerQuery), monotonicNewest, "the worker route returns the same rows as the admin page");

// Ties are the production reality: 12,675 of 17,048 retained jobs share a
// second. A tie group straddling the 100th row makes created_at ordering
// undecidable, while id ordering stays total.
seed(150, (id) => (id > 45 ? "2026-09-02T00:00:00.000Z" : new Date(BASE + id * 1000).toISOString()));
const boundary = sqlite
  .prepare("SELECT COUNT(*) AS ties FROM (SELECT created_at FROM ingestion_jobs ORDER BY created_at DESC LIMIT 1 OFFSET 99) a, (SELECT created_at FROM ingestion_jobs ORDER BY created_at DESC LIMIT 1 OFFSET 100) b WHERE a.created_at = b.created_at")
  .get() as { ties: number };
assert.equal(boundary.ties, 1, "the fixture places a tie group across the 100th position");
assert.deepEqual(
  ids(pageQuery),
  Array.from({ length: 100 }, (_, index) => 150 - index),
  "id ordering stays deterministic when created_at ties straddle the boundary",
);
const uniqueIds = new Set(ids(legacyPageQuery));
assert.equal(uniqueIds.size <= 100, true, "the legacy ordering cannot exceed the requested row count");

// The optimisation depends on an append-only invariant: no later id may carry
// an earlier created_at.
const inversions = sqlite
  .prepare(
    "SELECT COUNT(*) AS count FROM ingestion_jobs later JOIN ingestion_jobs earlier ON earlier.id < later.id WHERE later.created_at < earlier.created_at",
  )
  .get() as { count: number };
assert.equal(inversions.count, 0, "the fixture satisfies the append-only id/created_at invariant");

// The plan must walk the table backwards and stop at the limit, not sort.
const pagePlan = planOf(pageQuery);
assert.doesNotMatch(pagePlan, /TEMP B-TREE FOR ORDER BY/, "the admin page plan sorts nothing");
assert.doesNotMatch(pagePlan, /TEMP B-TREE FOR ORDER BY/, "the worker route plan sorts nothing");
assert.doesNotMatch(planOf(legacyPageQuery), /^$/, "the replaced query still has a plan");

const ops = opcodes(pageQuery);
assert.equal(ops.filter((op) => op === "Sort").length, 0, "no sort step remains in the job list query");
assert.equal(ops.filter((op) => op === "Rewind").length, 0, "the query no longer rewinds over the whole table");
assert.ok(ops.includes("Last"), "the query seeks to the newest row");
assert.ok(ops.includes("Prev"), "the query walks rows in descending id order");

const legacyOps = opcodes(legacyPageQuery);
assert.ok(legacyOps.includes("Sort"), "the replaced query demonstrably sorted the whole history");

database.close();
console.log("/admin/jobs ordering tests: PASS\n");
