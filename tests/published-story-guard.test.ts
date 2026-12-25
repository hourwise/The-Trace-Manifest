import assert from "node:assert/strict";
import test from "node:test";
import { SQLiteD1 } from "./sqlite-d1";
import {
  EDITORIAL_CORRECTION_BY,
  EVIDENCE_POLICY_CORRECTION_BY,
  PIPELINE_PHRASES,
  buildPublishedStoryGuardStatements,
  buildStorySlug,
  gradeLabel,
  sanitizeCorrectionBy,
  validatePublicationCopy,
  wordBoundarySlug,
} from "../src/lib/server/published-story-guard";
import { publishStory, updateStoryStatus } from "../workers/ingestion/publish";
import { persistCanonicalStoryScore } from "../src/lib/server/evidence-recalculation";
import { recordClusterCorrection } from "../workers/ingestion/corrections";

function fixture(publicationStatus = "published"): { db: SQLiteD1; env: any } {
  const db = new SQLiteD1();
  db.sqlite.exec(`
    INSERT INTO sources (id, name, url, section, tier, treatment, ingestion_type)
    VALUES (901, 'Example Source', 'https://example.com/feed', 'A', 'A', 'primary-technical', 'rss');
    INSERT INTO feed_items (id, source_id, url, url_hash, title, content_excerpt, ingestion_status)
    VALUES (901, 901, 'https://example.com/article', 'example-hash', 'Example source', 'Evidence.', 'published');
    INSERT INTO story_clusters
      (id, title, slug, canonical_url, topic, summary, editorial_analysis, why_it_matters,
       evidence_status, source_class, publication_status, published_at, is_published,
       reviewed_by, reviewed_at)
    VALUES
      (901, 'Original headline', 'original-headline', 'https://example.com/article', 'models',
       'The original reviewed summary.', 'Original analysis.', 'Original significance.',
       'vendor_reported', 'mixed', '${publicationStatus}',
       ${publicationStatus === "published" ? "datetime('now')" : "NULL"},
       ${publicationStatus === "published" ? "1" : "0"},
       ${publicationStatus === "published" ? "'publisher@example.com'" : "NULL"},
       ${publicationStatus === "published" ? "datetime('now')" : "NULL"});
    INSERT INTO story_cluster_members (cluster_id, feed_item_id, is_primary) VALUES (901, 901, 1);
  `);
  return {
    db,
    env: { DB: db.asD1(), RAW_STORE: {} as R2Bucket, TRACE_INTERNAL_SERVICE_SECRET: "s".repeat(32) },
  };
}

function storyRow(db: SQLiteD1, id = 901): any {
  return db.sqlite.prepare("SELECT * FROM story_clusters WHERE id = ?").get(id);
}

test("publication gate names each pipeline phrase in one constant", () => {
  for (const phrase of [
    "Unclustered Items", "placeholder", "as an AI", "the source text",
    "the provided", "[S1]", "ENGRAM-", "not provided in the source",
  ]) assert.ok(PIPELINE_PHRASES.includes(phrase as any), `missing phrase ${phrase}`);
  for (const phrase of PIPELINE_PHRASES) {
    const inTitle = validatePublicationCopy({
      title: `${phrase} update`, summary: "A complete reviewed summary sentence.", sourceUrl: "https://example.com/a",
    });
    assert.equal(inTitle.ok, false, `title phrase ${phrase} must be refused`);
    assert.ok(inTitle.errors.some((error) => error.includes(phrase)), `error names ${phrase}`);
    const inSummary = validatePublicationCopy({
      title: "Complete reviewed headline", summary: `The report says ${phrase} was involved.`, sourceUrl: "https://example.com/a",
    });
    assert.equal(inSummary.ok, false, `summary phrase ${phrase} must be refused`);
  }
});

test("publication gate refuses bad titles, unfinished copy, fences and missing URLs", () => {
  const base = { summary: "A complete reviewed summary sentence.", sourceUrl: "https://example.com/a" };
  assert.equal(validatePublicationCopy({ ...base, title: "" }).ok, false);
  assert.equal(validatePublicationCopy({ ...base, title: "OPENAI LAUNCHES A NEW MODEL" }).ok, false);
  assert.equal(validatePublicationCopy({ ...base, title: "OpenAI launches " + "a very long model name ".repeat(7) }).ok, false);
  assert.equal(validatePublicationCopy({ ...base, title: "OpenAI launches a new model-" }).ok, false);
  assert.equal(validatePublicationCopy({ ...base, title: "OpenAI launches a new model and" }).ok, false);
  assert.equal(validatePublicationCopy({ ...base, title: "OpenAI launches a new model ```code```" }).ok, false);
  assert.equal(validatePublicationCopy({ title: "OpenAI launches a new model", summary: "The model is fast and", sourceUrl: "https://example.com/a" }).ok, false);
  assert.equal(validatePublicationCopy({ title: "OpenAI launches a new model", summary: "Summary text\n```\ncode", sourceUrl: "https://example.com/a" }).ok, false);
  assert.equal(validatePublicationCopy({ title: "OpenAI launches a new model", summary: "A complete reviewed summary sentence.", sourceUrl: null }).ok, false);
  assert.equal(validatePublicationCopy({ title: "OpenAI launches a new model", summary: "A complete reviewed summary sentence.", sourceUrl: "ftp://example.com/a" }).ok, false);
  assert.equal(validatePublicationCopy({ ...base, title: "Is OpenAI ready to ship?" }).ok, true, "a question headline is complete");
  assert.equal(validatePublicationCopy({ ...base, title: "OpenAI launches a new local model" }).ok, true, "headlines need not end in a period");
});

test("a story genuinely about placeholders passes when the phrase is only in the body", () => {
  const result = validatePublicationCopy({
    title: "Database identifier conventions explained",
    summary: "A guide to naming conventions for database identifiers in application schemas.",
    sourceUrl: "https://example.com/identifiers",
    editorialAnalysis: "The provided source uses a placeholder token in each example.",
    whyItMatters: "Placeholders keep examples readable without exposing production values.",
    fullAssessmentMd: "ENGRAM- notes mention the placeholder approach.",
  });
  assert.equal(result.ok, true, result.errors.join(" "));
});

test("new slugs end at a word boundary and existing slugs are never replaced", async () => {
  const headline = "OpenAI launches a very long local model update with detailed benchmark numbers and tooling";
  const base = wordBoundarySlug(headline, 72);
  assert.ok(base.length <= 72);
  const normalized = headline.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  assert.ok(normalized === base || normalized.startsWith(`${base}-`), "slug prefix ends on a complete word");
  const slug = buildStorySlug(headline, 42);
  assert.match(slug, /-42$/);
  assert.ok(slug.length < normalized.length + 7);

  const { db, env } = fixture("review");
  db.sqlite.prepare("UPDATE story_clusters SET slug = 'existing-review-slug' WHERE id = 901").run();
  const result = await publishStory(env, {
    clusterId: 901,
    headline: "OpenAI launches a new local model",
    summary: "A complete reviewed summary sentence for publication.",
    reviewedBy: "publisher@example.com",
  });
  assert.equal(result.success, true, result.error);
  assert.equal(storyRow(db).slug, "existing-review-slug", "an existing non-draft slug is preserved");
  db.close();
});

test("publishStory refuses bad copy before writing and logs nothing on first publication", async () => {
  const { db, env } = fixture("review");
  const rejected = await publishStory(env, {
    clusterId: 901,
    headline: "Unclustered Items (placeholder)",
    summary: "The provided summary is not good enough for publication.",
    reviewedBy: "publisher@example.com",
  });
  assert.equal(rejected.success, false);
  assert.match(rejected.error ?? "", /Unclustered Items|placeholder|the provided/);
  assert.equal(storyRow(db).publication_status, "review");
  assert.equal((db.sqlite.prepare("SELECT COUNT(*) AS n FROM corrections").get() as any).n, 0);

  const published = await publishStory(env, {
    clusterId: 901,
    headline: "OpenAI launches a new local model",
    summary: "A complete reviewed summary sentence for publication.",
    reviewedBy: "publisher@example.com",
  });
  assert.equal(published.success, true, published.error);
  assert.equal(storyRow(db).publication_status, "published");
  assert.equal((db.sqlite.prepare("SELECT COUNT(*) AS n FROM corrections").get() as any).n, 0,
    "first publication logs no correction");
  db.close();
});

test("guard logs one correction per meaningful change before the UPDATE", async () => {
  const { db } = fixture("published");
  const old = storyRow(db);
  const update = db.prepare("UPDATE story_clusters SET title = ?, summary = ?, evidence_status = ? WHERE id = ?")
    .bind("New headline", "The updated reviewed summary.", "provisionally_supported", 901);
  const statements = buildPublishedStoryGuardStatements(
    db.asD1(),
    old,
    {
      title: "New headline",
      summary: "The updated reviewed summary.",
      evidence_status: "provisionally_supported",
    },
    update as any,
    { correctedBy: "editor@example.com", reason: "Reviewed edit." },
  );
  assert.equal(statements.length, 4, "three corrections and one update");
  assert.match((statements[0] as any).statement.sourceSQL ?? "", /^INSERT INTO corrections/);
  assert.match((statements[3] as any).statement.sourceSQL ?? "", /^UPDATE story_clusters/);
  await db.batch(statements as any);
  const rows = db.sqlite.prepare("SELECT * FROM corrections ORDER BY id").all() as any[];
  assert.equal(rows.length, 3);
  assert.ok(rows.every((row) => row.corrected_by === EDITORIAL_CORRECTION_BY), "no email is stored");
  assert.ok(rows.every((row) => !String(row.corrected_by).includes("@")));
  assert.ok(rows.every((row) => row.published === 1));
  const grade = rows.find((row) => row.correction_type === "rating_change");
  assert.ok(grade);
  assert.equal(grade.previous_evidence_status, "vendor_reported");
  assert.equal(grade.updated_evidence_status, "provisionally_supported");
  assert.match(grade.previous_statement, /Vendor reported/);
  assert.match(grade.updated_statement, /Provisionally supported/);
  assert.equal(grade.corrected_by, EDITORIAL_CORRECTION_BY);
  const title = rows.find((row) => row.previous_statement.includes("Original headline"));
  assert.ok(title);
  assert.match(title.updated_statement, /New headline/);
  assert.equal(title.correction_type, "other");
  assert.equal(storyRow(db).title, "New headline");
  db.close();
});

test("whitespace-only changes log nothing and first publications log nothing", () => {
  const { db } = fixture("published");
  const old = storyRow(db);
  const update = db.prepare("UPDATE story_clusters SET title = ? WHERE id = 901").bind("Original   headline ");
  const statements = buildPublishedStoryGuardStatements(
    db.asD1(), old, { title: "  Original headline  " }, update as any,
    { correctedBy: EDITORIAL_CORRECTION_BY, reason: "Whitespace." },
  );
  assert.equal(statements.length, 1, "only the update, no correction");
  assert.equal((db.sqlite.prepare("SELECT COUNT(*) AS n FROM corrections").get() as any).n, 0);
  db.close();

  const draft = fixture("review");
  const oldDraft = storyRow(draft.db);
  const draftUpdate = draft.db.prepare("UPDATE story_clusters SET title = ? WHERE id = 901").bind("New title");
  const draftStatements = buildPublishedStoryGuardStatements(
    draft.db.asD1(), oldDraft, { title: "New title" }, draftUpdate as any,
    { correctedBy: EDITORIAL_CORRECTION_BY, reason: "First publication." },
  );
  assert.equal(draftStatements.length, 1, "first publication does not log a correction");
  draft.db.close();
});

test("the correction INSERT only fires while the old value is still in the row", async () => {
  const { db } = fixture("published");
  const old = storyRow(db);
  const statements = buildPublishedStoryGuardStatements(
    db.asD1(),
    old,
    { title: "Planned new title" },
    db.prepare("UPDATE story_clusters SET title = ? WHERE id = 901 AND title = ?").bind("Planned new title", old.title) as any,
    { correctedBy: EDITORIAL_CORRECTION_BY, reason: "Concurrent edit." },
  );
  db.sqlite.prepare("UPDATE story_clusters SET title = 'Someone else won' WHERE id = 901").run();
  await db.batch(statements as any);
  assert.equal((db.sqlite.prepare("SELECT COUNT(*) AS n FROM corrections").get() as any).n, 0,
    "old value no longer present means no correction write");
  assert.equal(storyRow(db).title, "Someone else won");
  db.close();
});

test("neutral correction names and evidence policy byline are enforced", async () => {
  assert.equal(sanitizeCorrectionBy("someone@example.com"), EDITORIAL_CORRECTION_BY);
  assert.equal(sanitizeCorrectionBy(EVIDENCE_POLICY_CORRECTION_BY), EVIDENCE_POLICY_CORRECTION_BY);
  assert.equal(sanitizeCorrectionBy(null), EDITORIAL_CORRECTION_BY);

  const { db } = fixture("published");
  await recordClusterCorrection(db.asD1(), {
    clusterId: 901,
    correctionType: "rating_change",
    previousStatement: "Evidence grade: Vendor reported.",
    updatedStatement: "Evidence grade: Provisionally supported.",
    reason: "Human-reviewed correction.",
    humanApprovalNote: "Approved by the publisher after review.",
    correctedBy: "publisher@example.com",
  });
  const correction = db.sqlite.prepare("SELECT corrected_by, correction_type FROM corrections").get() as any;
  assert.equal(correction.corrected_by, EDITORIAL_CORRECTION_BY);
  assert.equal(correction.corrected_by.includes("@"), false);
  assert.equal(correction.correction_type, "rating_change");
  db.close();
});

test("updateStoryStatus logs a correction for the public analysis change", async () => {
  const { db, env } = fixture("published");
  const result = await updateStoryStatus(env, 901, "withdrawn", "Publisher review found a factual error.");
  assert.equal(result.success, true, result.error);
  const rows = db.sqlite.prepare("SELECT * FROM corrections WHERE cluster_id = 901").all() as any[];
  assert.equal(rows.length, 1);
  assert.equal(rows[0].corrected_by, EDITORIAL_CORRECTION_BY);
  assert.match(rows[0].updated_statement, /Withdrawn: Publisher review found a factual error/);
  assert.match(rows[0].reason, /withdrawn/i);
  db.close();
});

test("grade label matches the public correction wording", () => {
  assert.equal(gradeLabel("provisionally_supported"), "Provisionally supported");
  assert.equal(gradeLabel("vendor_reported"), "Vendor reported");
});

test("evidence recalculation logs a public grade correction only when it directly updates a published row", async () => {
  const { db } = fixture("published");
  const result = await persistCanonicalStoryScore(db.asD1(), {
    storyId: 901,
    score: 40,
    evidenceStatus: "community_reported",
    componentJson: JSON.stringify({ source: "test" }),
    triggeringEvent: "historical_backfill_initial",
    snapshotIdentity: "guard-test-recalc",
  });
  assert.equal(result.statusChanges, 1);
  const correction = db.sqlite.prepare("SELECT * FROM corrections WHERE cluster_id = 901").get() as any;
  assert.equal(correction.previous_evidence_status, "vendor_reported");
  assert.equal(correction.updated_evidence_status, "community_reported");
  assert.equal(correction.corrected_by, EVIDENCE_POLICY_CORRECTION_BY);
  assert.equal(correction.correction_type, "rating_change");

  const noDirectUpdate = await persistCanonicalStoryScore(db.asD1(), {
    storyId: 901,
    score: 80,
    evidenceStatus: "strongly_supported",
    componentJson: JSON.stringify({ source: "test-2" }),
    triggeringEvent: "historical_backfill_initial",
    snapshotIdentity: "guard-test-recalc-high-impact",
  });
  assert.equal(noDirectUpdate.approvalRequests, 1, "high-impact change waits for approval");
  assert.equal(noDirectUpdate.statusChanges, 0);
  assert.equal((db.sqlite.prepare("SELECT COUNT(*) AS n FROM corrections WHERE cluster_id = 901").get() as any).n, 1,
    "a proposed high-impact change does not write a correction or change the grade");
  db.close();
});
