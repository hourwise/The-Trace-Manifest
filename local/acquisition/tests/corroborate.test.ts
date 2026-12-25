import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  buildGradeStatements,
  classifyPublisherTier,
  gradeEvidence,
  planCorroboration,
  type FeedItemRow,
  type MemberRow,
  type SourceRow,
  type StoryRow,
} from "../corroborate.ts";

const story = (overrides: Partial<StoryRow> & Pick<StoryRow, "id" | "slug" | "title" | "canonical_url" | "evidence_status">): StoryRow => ({
  summary: null,
  source_class: "vendor_official",
  published_at: "2026-12-20T10:00:00Z",
  created_at: "2026-12-20T10:00:00Z",
  publication_status: "published",
  ...overrides,
});

const item = (id: number, url: string, title: string): FeedItemRow => ({
  id,
  source_id: 1,
  url,
  title,
  summary: null,
  published_at: "2026-12-20T10:00:00Z",
  fetched_at: "2026-12-20T10:00:00Z",
});

test("plan grades organisations, links strictly, and only emits grade SQL when requested", () => {
  const stories: StoryRow[] = [
    story({
      id: 1,
      slug: "claimant-only",
      title: "Google opens Alpha research lab in Ohio",
      canonical_url: "https://blog.google/technology/ai/alpha-example/",
      evidence_status: "provisionally_supported",
    }),
    story({
      id: 2,
      slug: "three-independent",
      title: "Google launches Gemini Example model",
      canonical_url: "https://blog.google/technology/ai/gemini-example/",
      evidence_status: "vendor_reported",
    }),
  ];
  const feedItems: FeedItemRow[] = [
    item(101, "https://blog.google/technology/ai/alpha-example/", "Google opens Alpha research lab in Ohio"),
    item(102, "https://www.reuters.com/technology/gemini-example/", "Google launches Gemini Example model"),
    item(103, "https://apnews.com/article/gemini-example", "Google launches Gemini Example model"),
    item(104, "https://www.theverge.com/technology/gemini-example", "Google launches Gemini Example model"),
    item(105, "https://www.producthunt.com/posts/alpha-example", "Google opens Alpha research lab in Ohio"),
    item(106, "https://blog.google/technology/ai/gemini-example/", "Google launches Gemini Example model"),
  ];
  const members: MemberRow[] = [
    { cluster_id: 1, feed_item_id: 101 },
    { cluster_id: 1, feed_item_id: 105 },
    { cluster_id: 2, feed_item_id: 106 },
    { cluster_id: 2, feed_item_id: 102 },
    { cluster_id: 2, feed_item_id: 103 },
    { cluster_id: 2, feed_item_id: 104 },
  ];
  const sources: SourceRow[] = [];

  const dryRun = planCorroboration({ stories, feedItems, sources, members });
  assert.equal(dryRun.gradeChanges.length, 2);
  assert.equal(dryRun.gradeChanges.find((change) => change.storyId === 1)?.updatedStatus, "vendor_reported");
  assert.equal(dryRun.gradeChanges.find((change) => change.storyId === 2)?.updatedStatus, "confirmed");
  assert.equal(dryRun.sqlStatements.some((sql) => sql.includes("UPDATE story_clusters")), false);
  assert.equal(dryRun.linkStatements.length, 0);

  const withGrades = planCorroboration({ stories, feedItems, sources, members }, { includeGrades: true });
  assert.equal(withGrades.gradeStatements.length, 4);
  assert.equal(withGrades.sqlStatements.length, 4);
  assert.ok(withGrades.gradeStatements.every((sql) => !sql.includes("confidence_score = 0.")));
  assert.ok(withGrades.gradeStatements.filter((sql) => sql.startsWith("UPDATE")).every((sql) => sql.includes("confidence_score = NULL")));
  assert.ok(withGrades.gradeStatements.filter((sql) => sql.startsWith("UPDATE")).every((sql) => /WHERE id = \d+ AND evidence_status = '[a-z_]+';/.test(sql)));
  const inserts = withGrades.gradeStatements.filter((sql) => sql.startsWith("INSERT INTO corrections"));
  assert.equal(inserts.length, 2);
  for (const sql of inserts) {
    assert.match(sql, /'rating_change'/);
    assert.match(sql, /'TRACE evidence policy v2'/);
    assert.match(sql, /FROM story_clusters WHERE id = \d+ AND evidence_status = '[a-z_]+';/);
    assert.match(sql, /published/);
  }
  assert.equal(classifyPublisherTier("blog.google"), "claimant");
  assert.equal(classifyPublisherTier("reuters.com"), "independent");
  assert.equal(classifyPublisherTier("mcp.liqiwa.com"), "relay");
});

test("generated grade SQL updates once and inserts exactly one correction per story when applied twice", () => {
  const root = fileURLToPath(new URL("../../..", import.meta.url));
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(readFileSync(`${root}/db/schema.sql`, "utf8"));
    db.exec(readFileSync(`${root}/db/migration-5e-publication.sql`, "utf8"));
    db.exec(`
      INSERT INTO sources (id, name, url, section, tier, treatment, ingestion_type)
      VALUES (1, 'Fixture source', 'https://blog.google/', 'A', 'A', 'vendor-reported', 'rss');
      INSERT INTO feed_items (id, source_id, url, url_hash, title, fetched_at)
      VALUES
        (101, 1, 'https://blog.google/technology/ai/alpha-example/', 'hash-101', 'Google opens Alpha research lab in Ohio', '2026-12-20 10:00:00'),
        (102, 1, 'https://www.reuters.com/technology/gemini-example/', 'hash-102', 'Google launches Gemini Example model', '2026-12-20 10:00:00'),
        (103, 1, 'https://apnews.com/article/gemini-example', 'hash-103', 'Google launches Gemini Example model', '2026-12-20 10:00:00'),
        (104, 1, 'https://www.theverge.com/technology/gemini-example', 'hash-104', 'Google launches Gemini Example model', '2026-12-20 10:00:00'),
        (105, 1, 'https://www.producthunt.com/posts/alpha-example', 'hash-105', 'Google opens Alpha research lab in Ohio', '2026-12-20 10:00:00'),
        (106, 1, 'https://blog.google/technology/ai/gemini-example/', 'hash-106', 'Google launches Gemini Example model', '2026-12-20 10:00:00');
      INSERT INTO story_clusters
        (id, slug, title, canonical_url, source_class, evidence_status, confidence_score, publication_status)
      VALUES
        (1, 'claimant-only', 'Google opens Alpha research lab in Ohio', 'https://blog.google/technology/ai/alpha-example/', 'vendor_official', 'provisionally_supported', 0.65, 'published'),
        (2, 'three-independent', 'Google launches Gemini Example model', 'https://blog.google/technology/ai/gemini-example/', 'vendor_official', 'vendor_reported', 0.55, 'published');
      INSERT INTO story_cluster_members (cluster_id, feed_item_id, is_primary)
      VALUES
        (1, 101, 1),
        (1, 105, 0),
        (2, 106, 1),
        (2, 102, 0),
        (2, 103, 0),
        (2, 104, 0);
    `);

    const stories = [
      story({
        id: 1,
        slug: "claimant-only",
        title: "Google opens Alpha research lab in Ohio",
        canonical_url: "https://blog.google/technology/ai/alpha-example/",
        evidence_status: "provisionally_supported",
      }),
      story({
        id: 2,
        slug: "three-independent",
        title: "Google launches Gemini Example model",
        canonical_url: "https://blog.google/technology/ai/gemini-example/",
        evidence_status: "vendor_reported",
      }),
    ];
    const feedItems = [
      item(101, "https://blog.google/technology/ai/alpha-example/", "Google opens Alpha research lab in Ohio"),
      item(102, "https://www.reuters.com/technology/gemini-example/", "Google launches Gemini Example model"),
      item(103, "https://apnews.com/article/gemini-example", "Google launches Gemini Example model"),
      item(104, "https://www.theverge.com/technology/gemini-example", "Google launches Gemini Example model"),
      item(105, "https://www.producthunt.com/posts/alpha-example", "Google opens Alpha research lab in Ohio"),
      item(106, "https://blog.google/technology/ai/gemini-example/", "Google launches Gemini Example model"),
    ];
    const members = [
      { cluster_id: 1, feed_item_id: 101 },
      { cluster_id: 1, feed_item_id: 105 },
      { cluster_id: 2, feed_item_id: 106 },
      { cluster_id: 2, feed_item_id: 102 },
      { cluster_id: 2, feed_item_id: 103 },
      { cluster_id: 2, feed_item_id: 104 },
    ];
    const plan = planCorroboration({ stories, feedItems, sources: [], members }, { includeGrades: true });
    assert.equal(plan.sqlStatements.length, 4);
    const sql = plan.sqlStatements.join("\n");

    db.exec(sql);
    db.exec(sql);

    const rows = db.prepare("SELECT id, evidence_status, confidence_score FROM story_clusters ORDER BY id").all() as Array<{ id: number; evidence_status: string; confidence_score: number | null }>;
    assert.deepEqual(rows.map((row) => ({ ...row })), [
      { id: 1, evidence_status: "vendor_reported", confidence_score: null },
      { id: 2, evidence_status: "confirmed", confidence_score: null },
    ]);
    const corrections = db.prepare("SELECT cluster_id, correction_type, previous_evidence_status, updated_evidence_status, reason, corrected_by, published, previous_statement, updated_statement FROM corrections ORDER BY cluster_id").all() as Array<Record<string, unknown>>;
    assert.equal(corrections.length, 2);
    assert.deepEqual(corrections.map((row) => Number(row.cluster_id)), [1, 2]);
    assert.deepEqual(corrections.map((row) => String(row.correction_type)), ["rating_change", "rating_change"]);
    assert.deepEqual(corrections.map((row) => String(row.previous_evidence_status)), ["provisionally_supported", "vendor_reported"]);
    assert.deepEqual(corrections.map((row) => String(row.updated_evidence_status)), ["vendor_reported", "confirmed"]);
    assert.equal(corrections.every((row) => row.corrected_by === "TRACE evidence policy v2"), true);
    assert.equal(corrections.every((row) => row.published === 1), true);
    assert.match(String(corrections[0].reason), /Google/);
    assert.match(String(corrections[1].reason), /Reuters/);
    assert.match(String(corrections[0].previous_statement), /Provisionally supported/);
    assert.match(String(corrections[0].updated_statement), /Vendor reported/);
    assert.ok(corrections.every((row) => typeof row.previous_statement === "string" && row.previous_statement.length > 0));
    assert.ok(corrections.every((row) => typeof row.updated_statement === "string" && row.updated_statement.length > 0));
  } finally {
    db.close();
  }
});

test("grade SQL builder guards the old grade and logs the correction before it", () => {
  const statements = buildGradeStatements({
    storyId: 99,
    slug: "fixture",
    title: "Fixture",
    previousStatus: "community_reported",
    updatedStatus: "vendor_reported",
    reason: "Counted 1 claimant organisation (Google).",
    counts: { claimants: ["google"], independents: [], relays: [] },
  });
  assert.equal(statements.length, 2);
  const [insert, update] = statements;
  assert.match(insert, /^INSERT INTO corrections .*SELECT 99, 'rating_change', 'Evidence grade: Community reported\.', 'Evidence grade: Vendor reported\.'/);
  assert.match(insert, /FROM story_clusters WHERE id = 99 AND evidence_status = 'community_reported';$/);
  assert.match(update, /^UPDATE story_clusters .*confidence_score = NULL.* WHERE id = 99 AND evidence_status = 'community_reported';$/);
});

test("pure grade wrapper keeps legacy compatibility and preserves disputed", () => {
  const result = gradeEvidence([
    { organisation: "google", role: "claimant" },
    { organisation: "reuters", role: "independent" },
  ], "provisionally_supported");
  assert.equal(result.status, "provisionally_supported");
  assert.equal(result.confidence, null);
  assert.equal(gradeEvidence([{ organisation: "google", role: "claimant" }], "disputed").status, "disputed");
});
