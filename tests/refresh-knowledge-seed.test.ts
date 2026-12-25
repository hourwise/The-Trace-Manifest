import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SQLiteD1 } from "./sqlite-d1";

// TRACE-W2C-GUIDES-REFRESH: scripts/refresh-knowledge-seed.mjs must emit SQL
// that (a) refreshes stale approved knowledge documents and (b) upserts the
// four bleeding-edge guides from docs/guides/10..13, idempotently.

const SCRIPT = "scripts/refresh-knowledge-seed.mjs";
const GUIDE_FILES = [
  "10-inference-engines-llamacpp-radiance-strata-basalt.md",
  "11-gguf-quantisation-and-abliterated-models.md",
  "12-new-software-on-old-hardware-gpu-guide.md",
  "13-setting-up-strata-and-radiance.md",
];

function runScript(args: string[] = []): string {
  return execFileSync(process.execPath, [SCRIPT, ...args], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "ignore"], // stdout only; the operator summary on stderr is not part of the SQL
  });
}

interface DocRow {
  id: string;
  canonical_question: string;
  canonical_hash: string;
  section_slug: string;
  knowledge_type: string;
  status: string;
  visibility: string;
  evidence_status: string;
  direct_answer: string | null;
  detailed_explanation: string | null;
  document_json: string;
  review_after: string | null;
  updated_at: string | null;
}

/** SQLiteD1 applies db/schema.sql plus the editorial-desk and knowledge-builder
 *  migrations, so editorial_sections('ai-agents') and knowledge_documents exist. */
function freshDb(): SQLiteD1 {
  const db = new SQLiteD1();
  db.sqlite.exec(`
    INSERT INTO knowledge_documents
      (id, canonical_question, canonical_hash, section_slug, knowledge_type, status, visibility,
       evidence_status, direct_answer, detailed_explanation, document_json, policy_version,
       created_by, approved_by, approved_at, review_after, updated_at)
    VALUES
      ('doc-stale-approved', 'Is this answer stale?', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'ai-agents', 'how_to',
       'approved', 'internal', 'strongly_supported', 'Old answer', 'Old details', '{}',
       'trace-knowledge-v1', 'seed-test', 'seed-test', '2026-10-19 00:00:00', '2026-10-19', '2026-10-19 00:00:00'),
      ('doc-stale-draft', 'Stale but unapproved?', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'ai-agents', 'how_to',
       'draft', 'internal', 'unverified', NULL, NULL, '{}',
       'trace-knowledge-v1', 'seed-test', NULL, NULL, '2026-10-19', '2026-10-19 00:00:00'),
      ('doc-future-approved', 'Not due yet?', 'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc', 'ai-agents', 'comparison',
       'approved', 'public_guide', 'strongly_supported', 'Fresh', 'Fresh details', '{}',
       'trace-knowledge-v1', 'seed-test', 'seed-test', '2026-12-01 00:00:00', '2027-12-01', '2026-12-01 00:00:00');
  `);
  return db;
}

function utcToday(): string {
  return new Date().toISOString().slice(0, 10);
}

function guideRows(db: SQLiteD1): DocRow[] {
  return db.sqlite.prepare(
    `SELECT * FROM knowledge_documents WHERE visibility = 'public_guide' AND id LIKE 'knowledge-%' ORDER BY id`,
  ).all() as unknown as DocRow[];
}

test("generated SQL is deterministic and uses execution-time date expressions", () => {
  const first = runScript();
  const second = runScript();
  assert.equal(first, second, "script output must be byte-identical across runs");
  assert.match(first, /UPDATE knowledge_documents[\s\S]*status = 'approved'[\s\S]*review_after <= date\('now'\)/);
  assert.match(first, /SET review_after = date\('now', '\+90 days'\)/);
  assert.match(first, /updated_at   = datetime\('now'\)/);
  const upserts = first.match(/ON CONFLICT\(id\) DO UPDATE SET/g) ?? [];
  assert.equal(upserts.length, 4, "one upsert per bleeding-edge guide");
});

test("stale approved documents move into the future; drafts and fresh rows are untouched", () => {
  const db = freshDb();
  const sql = runScript();
  db.sqlite.exec(sql);
  const stale = db.sqlite.prepare(`SELECT review_after, updated_at FROM knowledge_documents WHERE id = 'doc-stale-approved'`).get() as { review_after: string; updated_at: string };
  assert.notEqual(stale.review_after, "2026-10-19", "stale approved doc must be refreshed");
  assert.ok(stale.review_after > utcToday(), `review_after ${stale.review_after} must be in the future`);
  assert.ok(stale.updated_at > "2026-10-19 00:00:00", "updated_at must be bumped");
  const draft = db.sqlite.prepare(`SELECT review_after FROM knowledge_documents WHERE id = 'doc-stale-draft'`).get() as { review_after: string };
  assert.equal(draft.review_after, "2026-10-19", "non-approved rows are never touched");
  const future = db.sqlite.prepare(`SELECT review_after FROM knowledge_documents WHERE id = 'doc-future-approved'`).get() as { review_after: string };
  assert.equal(future.review_after, "2027-12-01", "approved-but-not-yet-due rows are never touched");
});

test("the four bleeding-edge guides upsert as approved public guides", () => {
  const db = freshDb();
  db.sqlite.exec(runScript());
  const rows = guideRows(db);
  assert.equal(rows.length, 4, "exactly the four new guides are inserted");
  const questions = new Set(rows.map((row) => row.canonical_question));
  assert.equal(questions.size, 4, "canonical questions are distinct");
  for (const row of rows) {
    assert.equal(row.status, "approved");
    assert.equal(row.visibility, "public_guide");
    assert.equal(row.section_slug, "ai-agents", "section_slug must match an editorial_sections(slug) row");
    assert.equal(row.knowledge_type, "how_to");
    assert.equal(row.evidence_status, "strongly_supported");
    assert.equal(row.canonical_hash, createHash("sha256").update(row.canonical_question.toLowerCase().trim()).digest("hex"));
    assert.ok(row.direct_answer && row.direct_answer.includes("You will"), "direct_answer comes from the guide's What you will achieve section");
    assert.ok(row.detailed_explanation && row.detailed_explanation.includes("## Sources"));
    const doc = JSON.parse(row.document_json) as { guide_file: string; frontmatter: Record<string, string>; sections: Record<string, string> };
    assert.ok(GUIDE_FILES.some((file) => doc.guide_file.endsWith(file)));
    assert.ok(doc.frontmatter.title.length >= 5);
    assert.ok(doc.sections.what_you_will_achieve);
  }
  const guideFileNames = rows
    .map((row) => JSON.parse(row.document_json) as { guide_file: string })
    .map((doc) => doc.guide_file.split("/").pop())
    .sort();
  assert.deepEqual(guideFileNames, [...GUIDE_FILES].sort());
});

test("executing the generated SQL twice is idempotent", () => {
  const db = freshDb();
  const sql = runScript();
  db.sqlite.exec(sql);
  const firstSnapshot = JSON.stringify(
    db.sqlite.prepare(`SELECT id, canonical_hash, document_json, review_after FROM knowledge_documents ORDER BY id`).all(),
  );
  db.sqlite.exec(sql);
  const secondSnapshot = JSON.stringify(
    db.sqlite.prepare(`SELECT id, canonical_hash, document_json, review_after FROM knowledge_documents ORDER BY id`).all(),
  );
  assert.equal(secondSnapshot, firstSnapshot, "second execution must change nothing");
  assert.equal(guideRows(db).length, 4, "no duplicate guide rows after re-running");
});

test("--out writes the same SQL as stdout", () => {
  const dir = mkdtempSync(join(tmpdir(), "refresh-knowledge-seed-"));
  const outPath = join(dir, "refresh.sql");
  runScript(["--out", outPath]);
  assert.equal(readFileSync(outPath, "utf8"), runScript());
});
