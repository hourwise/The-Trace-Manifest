import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  MAX_AUTO_GRADE_CHANGES,
  planCorroboration,
  selectApplyStatements,
  type FeedItemRow,
  type IndependentTestRow,
  type MemberRow,
  type RelatedReviewRow,
  type SourceRow,
  type StoryRow,
} from "../local/acquisition/corroborate";
import { gradeEvidence, classifySource } from "../src/lib/server/evidence-grade";
import {
  EvidenceReviewError,
  buildStoryTimeline,
  formatTimelineDate,
  loadEvidenceReviewData,
  loadStoryTimeline,
  reviewFollowUpCandidate,
} from "../src/lib/server/story-timeline";
import { SQLiteD1 } from "./sqlite-d1";

const PUBLISHER = { email: "publisher@example.test", role: "publisher" as const };
const READER = { email: "reader@example.test", role: "reader" as const };
const MIGRATION_0094 = "db/migration-0094-independent-tests.sql";

function database(withIndependentTests = true): SQLiteD1 {
  const db = new SQLiteD1();
  if (withIndependentTests) db.sqlite.exec(readFileSync(MIGRATION_0094, "utf8"));
  return db;
}

function readPlanInput(db: SQLiteD1) {
  const stories = db.sqlite.prepare(`
    SELECT id, slug, title, canonical_url, summary, source_class, evidence_status, published_at, created_at,
           publication_status, is_published
    FROM story_clusters WHERE publication_status = 'published' OR is_published = 1
  `).all() as unknown as StoryRow[];
  const feedItems = db.sqlite.prepare(
    "SELECT id, source_id, url, title, summary, published_at, fetched_at FROM feed_items",
  ).all() as unknown as FeedItemRow[];
  const sources = db.sqlite.prepare("SELECT id, name, url, tier, treatment FROM sources").all() as unknown as SourceRow[];
  const members = db.sqlite.prepare("SELECT cluster_id, feed_item_id FROM story_cluster_members").all() as unknown as MemberRow[];
  const reviews = db.sqlite.prepare(
    "SELECT source_story_id, target_story_id, target_feed_item_id, action, state FROM story_related_item_reviews",
  ).all() as unknown as RelatedReviewRow[];
  const hasTests = Boolean(db.sqlite.prepare(
    "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'story_independent_tests'",
  ).get());
  const independentTests = hasTests
    ? db.sqlite.prepare(
      "SELECT id, story_id, feed_item_id, url, tester, hardware, settings, result, claim_tested, supports, state, reviewed_by, reviewed_at FROM story_independent_tests",
    ).all() as unknown as IndependentTestRow[]
    : [];
  return { stories, feedItems, sources, members, reviews, independentTests };
}

function seedScenario(db: SQLiteD1) {
  db.sqlite.exec(`
    INSERT INTO sources (id, name, url, section, tier, treatment, ingestion_type) VALUES
      (20, 'Google AI Blog Test', 'https://blog.google/', 'A', 'A', 'vendor-reported', 'rss'),
      (21, 'Hugging Face Test', 'https://huggingface.co/', 'A', 'A', 'primary-technical', 'rss'),
      (22, 'Reddit LocalLLaMA Test', 'https://www.reddit.com/r/LocalLLaMA/', 'B', 'B', 'community', 'rss'),
      (23, 'Independent Lab Blog Test', 'https://lab.example.test/', 'B', 'B', 'community', 'rss');
    INSERT INTO story_clusters
      (id, slug, title, canonical_url, summary, source_class, evidence_status, publication_status, is_published, published_at, reviewed_by, reviewed_at, created_at)
    VALUES
      (100, 'gemini-4-demo', 'Google Introduces Gemini 4 Demo', 'https://blog.google/technology/ai/gemini-4-demo/',
       'Google introduced Gemini 4 Demo.', 'vendor_official', 'vendor_reported', 'published', 1,
       '2026-12-20T10:00:00Z', 'publisher@example.test', '2026-12-20T10:00:00Z', '2026-12-20T10:00:00Z');
    INSERT INTO feed_items (id, source_id, url, url_hash, title, summary, published_at, fetched_at, ingestion_status) VALUES
      (1001, 20, 'https://blog.google/technology/ai/gemini-4-demo/', 'hash-1001', 'Google Introduces Gemini 4 Demo',
       'Google introduced Gemini 4 Demo.', '2026-12-20T10:00:00Z', '2026-12-20T10:00:00Z', 'published'),
      (1002, 21, 'https://huggingface.co/google/gemini-4-demo', 'hash-1002', 'Official model card and weights',
       'Official model card for Gemini 4 Demo.', '2026-12-21T10:00:00Z', '2026-12-21T10:00:00Z', 'published'),
      (1003, 22, 'https://www.reddit.com/r/LocalLLaMA/comments/abc/gemini-4-demo/',
       'hash-1003', 'Gemini 4 Demo on one RTX 4090 with 4-bit quantization runs at 120 tok/s',
       'Benchmark on my own RTX 4090 with 4-bit quantization, 8k context: 120 tok/s decode and 600 tok/s prefill.',
       '2026-12-22T10:00:00Z', '2026-12-22T10:00:00Z', 'published'),
      (1004, 23, 'https://lab.example.test/gemini-4-demo-benchmark',
       'hash-1004', 'Gemini 4 Demo on a MacBook M3 Max with 8-bit quantization reaches 95 tok/s',
       'Measured 95 tok/s decode with 8-bit quantization and 16k context on a MacBook M3 Max.',
       '2026-12-23T10:00:00Z', '2026-12-23T10:00:00Z', 'published'),
      (1005, 23, 'https://lab.example.test/gemini-4-demo-recheck',
       'hash-1005', 'Gemini 4 Demo recheck on RTX 4090 with 4-bit quantization: 119 tok/s',
       'Repeat run: 119 tok/s decode with 4-bit quantization on RTX 4090.',
       '2026-12-23T12:00:00Z', '2026-12-23T12:00:00Z', 'published'),
      (1006, 23, 'https://lab.example.test/gemini-4-demo-follow-up',
       'hash-1006', 'Gemini 4 Demo follow-up notes',
       'A separate follow-up note.', '2026-12-23T14:00:00Z', '2026-12-23T14:00:00Z', 'published'),
      (1007, 23, 'https://lab.example.test/gemini-4-demo-contradict',
       'hash-1007', 'Gemini 4 Demo on RTX 4090 with 4-bit quantization only reaches 60 tok/s',
       'Measured 60 tok/s decode with 4-bit quantization on RTX 4090.',
       '2026-12-23T16:00:00Z', '2026-12-23T16:00:00Z', 'published'),
      (1008, 23, 'https://lab.example.test/gemini-4-demo-next',
       'hash-1008', 'Gemini 4 Demo update and pricing',
       'A separate follow-up story in its own right.', '2026-12-24T10:00:00Z', '2026-12-24T10:00:00Z', 'published');
    INSERT INTO story_clusters
      (id, slug, title, canonical_url, summary, source_class, evidence_status, publication_status, is_published, published_at, reviewed_by, reviewed_at, created_at)
    VALUES
      (101, 'gemini-4-demo-follow-up', 'Gemini 4 Demo update and pricing', 'https://lab.example.test/gemini-4-demo-next',
       'A separate follow-up story in its own right.', 'independent_press', 'provisionally_supported', 'published', 1,
       '2026-12-24T10:00:00Z', 'publisher@example.test', '2026-12-24T10:00:00Z', '2026-12-24T10:00:00Z');
    INSERT INTO story_cluster_members (cluster_id, feed_item_id, is_primary) VALUES (100, 1001, 1), (101, 1008, 1);
  `);
}

test("Monday published, Tuesday own model card attached unchanged, Wednesday independent test and second test raise the grade with public corrections", async () => {
  const db = database();
  seedScenario(db);

  // Monday/Tuesday: own model card is auto-linked as own material and does not change the grade.
  const tuesday = planCorroboration(readPlanInput(db), { includeGrades: true });
  const ownCandidate = tuesday.followUpCandidates.find((candidate) => candidate.storyId === 100 && candidate.itemId === 1002);
  assert.ok(ownCandidate, "same-organisation model card is a follow-up candidate");
  assert.equal(ownCandidate!.proposedType, "own_material");
  assert.equal(ownCandidate!.autoLinked, true);
  assert.equal(
    tuesday.gradeChanges.some((change) => change.storyId === 100),
    false,
    "own material leaves the vendor_reported grade unchanged",
  );
  assert.ok(tuesday.linkStatements.some((sql) => sql.includes("(100, 1002, 0)")));
  db.sqlite.exec(tuesday.sqlStatements.join("\n"));
  assert.equal(
    Number((db.sqlite.prepare("SELECT COUNT(*) AS n FROM story_cluster_members WHERE cluster_id = 100 AND feed_item_id = 1002").get() as { n: number }).n),
    1,
  );

  // Wednesday: an independent benchmark user is proposed as independent_test, not auto-linked.
  const beforeTest = planCorroboration(readPlanInput(db), { includeGrades: true });
  const independent = beforeTest.followUpCandidates.find((candidate) => candidate.storyId === 100 && candidate.itemId === 1003);
  assert.ok(independent, "independent benchmark item is a candidate");
  assert.equal(independent!.proposedType, "independent_test");
  assert.equal(independent!.autoLinked, false);
  assert.match(independent!.whyMatched, /Reports measurements/);

  const acceptedFirst = await reviewFollowUpCandidate(db.asD1(), PUBLISHER, {
    storyId: 100,
    feedItemId: 1003,
    action: "independent_test",
    url: "https://www.reddit.com/r/LocalLLaMA/comments/abc/gemini-4-demo/",
    tester: "Alice Benchmark Lab",
    hardware: "NVIDIA RTX 4090 24GB",
    settings: "4-bit quantization, 8k context",
    result: "120 tok/s decode, 600 tok/s prefill",
    claimTested: "Gemini 4 Demo runs at 120 tokens per second on one RTX 4090",
    supports: "supports",
  });
  assert.equal(acceptedFirst.gradeChanged, true);
  assert.equal(
    (db.sqlite.prepare("SELECT evidence_status FROM story_clusters WHERE id = 100").get() as { evidence_status: string }).evidence_status,
    "provisionally_supported",
  );
  const firstCorrection = db.sqlite.prepare(
    "SELECT previous_evidence_status, updated_evidence_status, correction_type, published, corrected_by FROM corrections WHERE cluster_id = 100 ORDER BY id",
  ).all() as Array<Record<string, unknown>>;
  assert.equal(firstCorrection.length, 1);
  assert.equal(firstCorrection[0].previous_evidence_status, "vendor_reported");
  assert.equal(firstCorrection[0].updated_evidence_status, "provisionally_supported");
  assert.equal(firstCorrection[0].correction_type, "rating_change");
  assert.equal(firstCorrection[0].published, 1);

  const storedTest = db.sqlite.prepare(
    "SELECT state, reviewed_by, supports, claim_tested FROM story_independent_tests WHERE story_id = 100 AND url LIKE '%reddit%'",
  ).get() as Record<string, unknown>;
  assert.equal(storedTest.state, "accepted");
  assert.equal(storedTest.reviewed_by, PUBLISHER.email);
  assert.equal(storedTest.supports, "supports");
  const review = db.sqlite.prepare(
    "SELECT action, state, reviewed_by FROM story_related_item_reviews WHERE source_story_id = 100 AND target_feed_item_id = 1003",
  ).get() as Record<string, unknown>;
  assert.deepEqual({ ...review }, { action: "attach_evidence", state: "accepted", reviewed_by: PUBLISHER.email });
  const audit = db.sqlite.prepare(
    "SELECT operator_email, operator_role, action, outcome FROM admin_audit_log ORDER BY id DESC LIMIT 1",
  ).get() as Record<string, unknown>;
  assert.deepEqual({ ...audit }, {
    operator_email: PUBLISHER.email,
    operator_role: "publisher",
    action: "record_independent_test",
    outcome: "succeeded",
  });

  // Second independent tester upgrades to strongly_supported with another public correction.
  const acceptedSecond = await reviewFollowUpCandidate(db.asD1(), PUBLISHER, {
    storyId: 100,
    feedItemId: 1004,
    action: "independent_test",
    tester: "Bob's Lab",
    hardware: "MacBook M3 Max",
    settings: "8-bit quantization, 16k context",
    result: "95 tok/s decode",
    claimTested: "Gemini 4 Demo runs at 120 tokens per second on one RTX 4090",
    supports: "supports",
  });
  assert.equal(acceptedSecond.gradeChanged, true);
  assert.equal(
    (db.sqlite.prepare("SELECT evidence_status FROM story_clusters WHERE id = 100").get() as { evidence_status: string }).evidence_status,
    "strongly_supported",
  );
  const correctionsAfterSecond = db.sqlite.prepare(
    "SELECT previous_evidence_status, updated_evidence_status FROM corrections WHERE cluster_id = 100 ORDER BY id",
  ).all() as Array<Record<string, unknown>>;
  assert.equal(correctionsAfterSecond.length, 2);
  assert.deepEqual({ ...correctionsAfterSecond[1] }, {
    previous_evidence_status: "provisionally_supported",
    updated_evidence_status: "strongly_supported",
  });

  // Duplicate tester does not count a second time.
  const duplicateTester = await reviewFollowUpCandidate(db.asD1(), PUBLISHER, {
    storyId: 100,
    feedItemId: 1005,
    action: "independent_test",
    tester: "alice benchmark lab",
    hardware: "RTX 4090",
    settings: "4-bit quantization",
    result: "119 tok/s decode",
    claimTested: "Gemini 4 Demo runs at 120 tokens per second on one RTX 4090",
    supports: "supports",
  });
  assert.equal(duplicateTester.gradeChanged, false);
  assert.equal(
    (db.sqlite.prepare("SELECT evidence_status FROM story_clusters WHERE id = 100").get() as { evidence_status: string }).evidence_status,
    "strongly_supported",
  );
  assert.equal(
    Number((db.sqlite.prepare("SELECT COUNT(*) AS n FROM corrections WHERE cluster_id = 100").get() as { n: number }).n),
    2,
  );

  // A contradicting test never lowers the grade; it raises a pending dispute review item.
  const contradicting = await reviewFollowUpCandidate(db.asD1(), PUBLISHER, {
    storyId: 100,
    feedItemId: 1007,
    action: "independent_test",
    tester: "Carol Audit",
    hardware: "RTX 4090",
    settings: "4-bit quantization",
    result: "60 tok/s decode",
    claimTested: "Gemini 4 Demo runs at 120 tokens per second on one RTX 4090",
    supports: "contradicts",
  });
  assert.equal(contradicting.gradeChanged, false);
  assert.equal(contradicting.approvalRaised, true);
  assert.equal(
    (db.sqlite.prepare("SELECT evidence_status FROM story_clusters WHERE id = 100").get() as { evidence_status: string }).evidence_status,
    "strongly_supported",
    "a contradicting test does not lower the grade automatically",
  );
  const approval = db.sqlite.prepare(
    "SELECT change_kind, target_type, target_id, previous_status, proposed_status, state, requested_by FROM evidence_change_approvals",
  ).get() as Record<string, unknown>;
  assert.deepEqual({ ...approval }, {
    change_kind: "status_change",
    target_type: "story_cluster",
    target_id: "100",
    previous_status: "strongly_supported",
    proposed_status: "disputed",
    state: "pending",
    requested_by: "independent-test-review",
  });
  assert.equal(
    Number((db.sqlite.prepare("SELECT COUNT(*) AS n FROM corrections WHERE cluster_id = 100").get() as { n: number }).n),
    2,
    "no grade correction is written for the contradicting test",
  );

  // Planner sees the accepted tests and keeps the grade; the contradiction proposal is idempotent.
  const planAfter = planCorroboration(readPlanInput(db), { includeGrades: true });
  const storyResult = planAfter.gradeResults.find((result) => result.storyId === 100);
  assert.equal(storyResult?.updatedStatus, "strongly_supported");
  assert.equal(planAfter.approvalStatements.length, 1);
  db.sqlite.exec(planAfter.approvalStatements.join("\n"));
  assert.equal(
    Number((db.sqlite.prepare("SELECT COUNT(*) AS n FROM evidence_change_approvals WHERE target_id = '100'").get() as { n: number }).n),
    1,
  );

  // Follow-up story link: the follow-up story is linked to the first story.
  const followUp = await reviewFollowUpCandidate(db.asD1(), PUBLISHER, {
    storyId: 100,
    feedItemId: 1008,
    action: "follow_up",
    explanation: "Next day update is its own story",
  });
  assert.equal(followUp.targetStoryId, 101);
  const relationship = db.sqlite.prepare(
    "SELECT source_story_id, target_story_id, relationship, reviewed_at FROM story_relationships",
  ).get() as Record<string, unknown>;
  assert.equal(relationship.source_story_id, 101);
  assert.equal(relationship.target_story_id, 100);
  assert.equal(relationship.relationship, "follow_up_to");
  assert.ok(relationship.reviewed_at);
  const followUpReview = db.sqlite.prepare(
    "SELECT action, state FROM story_related_item_reviews WHERE source_story_id = 100 AND target_feed_item_id = 1008",
  ).get() as Record<string, unknown>;
  assert.deepEqual({ ...followUpReview }, { action: "follow_up", state: "accepted" });

  // Rejected pairs are never proposed again once the rejected review is loaded.
  await reviewFollowUpCandidate(db.asD1(), PUBLISHER, {
    storyId: 100,
    feedItemId: 1006,
    action: "reject",
    explanation: "Different topic",
  });
  const afterReject = planCorroboration(readPlanInput(db), { includeGrades: true });
  assert.equal(
    afterReject.followUpCandidates.some((candidate) => candidate.storyId === 100 && candidate.itemId === 1006),
    false,
    "a rejected pair is not proposed again",
  );

  // Readers cannot write, and no statement runs before the role check.
  const before = db.statementLog.length;
  await assert.rejects(
    reviewFollowUpCandidate(db.asD1(), READER, { storyId: 100, feedItemId: 1006, action: "reject" }),
    EvidenceReviewError,
  );
  await assert.rejects(
    reviewFollowUpCandidate(db.asD1(), undefined, { storyId: 100, feedItemId: 1006, action: "reject" }),
    EvidenceReviewError,
  );
  assert.equal(db.statementLog.length, before, "a refused operator runs no SQL");
  db.close();
});

test("independent tests count tester organisations in gradeEvidence and skip claimants, duplicates and non-supporting states", () => {
  const claimant = classifySource("https://blog.google/technology/ai/gemini-4-demo/", { isCanonical: true });
  const unlisted = classifySource("https://unlisted-blog.example/post", { canonicalHost: "blog.google" });
  assert.equal(unlisted.role, "relay");

  const first = gradeEvidence([claimant, unlisted], "vendor_reported", {
    independentTests: [{ tester: "Alice Lab", supports: "supports", state: "accepted", url: "https://unlisted-blog.example/post" }],
  });
  assert.equal(first.status, "provisionally_supported");

  const duplicate = gradeEvidence([claimant], "provisionally_supported", {
    independentTests: [
      { tester: "Alice Lab", supports: "supports", state: "accepted", url: "https://a.example/1" },
      { tester: "alice lab", supports: "supports", state: "accepted", url: "https://a.example/2" },
    ],
  });
  assert.equal(duplicate.status, "provisionally_supported");
  assert.deepEqual(duplicate.counts.independents, ["Alice Lab"]);

  const second = gradeEvidence([claimant], "provisionally_supported", {
    independentTests: [
      { tester: "Alice Lab", supports: "supports", state: "accepted", url: "https://a.example/1" },
      { tester: "Bob Lab", supports: "supports", state: "accepted", url: "https://b.example/1" },
    ],
  });
  assert.equal(second.status, "strongly_supported");

  const claimantTester = gradeEvidence([claimant], "vendor_reported", {
    independentTests: [{ tester: "Google", supports: "supports", state: "accepted", url: "https://google.example/test" }],
  });
  assert.equal(claimantTester.status, "vendor_reported");

  const nonSupporting = gradeEvidence([claimant], "vendor_reported", {
    independentTests: [
      { tester: "Pending Lab", supports: "supports", state: "pending", url: "https://p.example/1" },
      { tester: "Rejected Lab", supports: "supports", state: "rejected", url: "https://r.example/1" },
      { tester: "Contradicting Lab", supports: "contradicts", state: "accepted", url: "https://c.example/1" },
      { tester: "Mixed Lab", supports: "mixed", state: "accepted", url: "https://m.example/1" },
    ],
  });
  assert.equal(nonSupporting.status, "vendor_reported");
  assert.equal(nonSupporting.counts.independents.length, 0);
});

test("missing story_independent_tests table still allows planning, timeline loading and candidate review", async () => {
  const db = database(false);
  seedScenario(db);
  assert.equal(
    Boolean(db.sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'story_independent_tests'").get()),
    false,
  );
  const plan = planCorroboration(readPlanInput(db), { includeGrades: true });
  assert.ok(plan.followUpCandidates.length > 0);
  const timeline = await loadStoryTimeline(db.asD1(), 100);
  assert.equal(timeline.entries.some((entry) => entry.kind === "independent_test"), false);
  assert.ok(timeline.entries.some((entry) => entry.kind === "published"));
  const reviewData = await loadEvidenceReviewData(db.asD1());
  assert.deepEqual(reviewData.pendingTests, []);
  assert.ok(reviewData.pendingCandidates.length > 0);
  await assert.rejects(
    reviewFollowUpCandidate(db.asD1(), PUBLISHER, {
      storyId: 100,
      feedItemId: 1003,
      action: "independent_test",
      tester: "Alice",
      hardware: "RTX 4090",
      settings: "4-bit",
      result: "120 tok/s",
      claimTested: "speed",
      supports: "supports",
    }),
    /migration/i,
  );
  db.close();
});

test("auto grade safety refuses more than 25 changes while still writing links and review items", () => {
  assert.equal(MAX_AUTO_GRADE_CHANGES, 25);
  const stories: StoryRow[] = Array.from({ length: 26 }, (_, index) => ({
    id: 500 + index,
    slug: `story-${index}`,
    title: `Fixture story ${index}`,
    canonical_url: `https://blog.google/technology/ai/story-${index}/`,
    summary: null,
    source_class: "vendor_official",
    evidence_status: "provisionally_supported",
    published_at: "2026-12-20T10:00:00Z",
    created_at: "2026-12-20T10:00:00Z",
    publication_status: "published",
  }));
  const plan = planCorroboration({ stories, feedItems: [], sources: [], members: [] }, { includeGrades: true });
  assert.equal(plan.gradeChanges.length, 26);
  const refused = selectApplyStatements(
    { ...plan, linkStatements: ["INSERT OR IGNORE INTO story_cluster_members (cluster_id, feed_item_id, is_primary) VALUES (1, 2, 0);"] },
    { applyGrades: true },
  );
  assert.equal(refused.refused, true);
  assert.equal(refused.applyGrades, false);
  assert.match(refused.message, /26 grades/);
  assert.match(refused.message, /limit 25/);
  assert.deepEqual(refused.sqlStatements, ["INSERT OR IGNORE INTO story_cluster_members (cluster_id, feed_item_id, is_primary) VALUES (1, 2, 0);"]);
  assert.equal(refused.sqlStatements.some((sql) => /UPDATE story_clusters|INSERT INTO corrections/.test(sql)), false);

  const allowedPlan = planCorroboration({ stories: stories.slice(0, 25), feedItems: [], sources: [], members: [] }, { includeGrades: true });
  const allowed = selectApplyStatements(allowedPlan, { applyGrades: true });
  assert.equal(allowed.refused, false);
  assert.equal(allowed.applyGrades, true);
  assert.equal(allowed.sqlStatements.filter((sql) => sql.startsWith("UPDATE story_clusters")).length, 25);
});

test("rejected reviews suppress pairs and the old false-link fallback still applies", () => {
  const story: StoryRow = {
    id: 2840, slug: "fallback", title: "Acme Widget 2 launch", canonical_url: "https://news.example/fallback",
    summary: null, source_class: "vendor_official", evidence_status: "vendor_reported",
    published_at: "2026-12-20T10:00:00Z", created_at: "2026-12-20T10:00:00Z", publication_status: "published",
  };
  const item: FeedItemRow = {
    id: 6923, source_id: 1, url: "https://other.example/acme-widget-2",
    title: "Acme Widget 2 independent benchmark on RTX 4090 with 4-bit quantization: 50 tok/s",
    summary: null, published_at: "2026-12-21T10:00:00Z", fetched_at: "2026-12-21T10:00:00Z",
  };
  const fallback = planCorroboration({ stories: [story], feedItems: [item], sources: [], members: [] });
  assert.equal(fallback.followUpCandidates.length, 0, "the retained 2840:6923 fallback is never proposed again");
  assert.equal(fallback.linkStatements.length, 0);

  const ordinaryStory = { ...story, id: 700, slug: "ordinary" };
  const rejected = planCorroboration({
    stories: [ordinaryStory],
    feedItems: [item],
    sources: [],
    members: [],
    reviews: [{ source_story_id: 700, target_feed_item_id: 6923, action: "reject", state: "rejected" }],
  });
  assert.equal(rejected.followUpCandidates.length, 0);
  const acceptedReview = planCorroboration({
    stories: [ordinaryStory],
    feedItems: [item],
    sources: [],
    members: [],
    reviews: [{ source_story_id: 700, target_feed_item_id: 6923, action: "attach_evidence", state: "accepted" }],
  });
  assert.equal(acceptedReview.followUpCandidates.length, 0, "an accepted reviewed link is not proposed again");
});

test("timeline is ordered oldest first, labels missing dates and source dates, and shows the test caveat", async () => {
  const db = database();
  db.sqlite.exec(`
    INSERT INTO sources (id, name, url, section, tier, treatment, ingestion_type) VALUES
      (20, 'Vendor Blog Test', 'https://blog.vendor.example/', 'A', 'A', 'vendor-reported', 'rss'),
      (21, 'User Blog Test', 'https://user.example/', 'B', 'B', 'community', 'rss');
    INSERT INTO story_clusters
      (id, slug, title, canonical_url, summary, evidence_status, publication_status, is_published, published_at, reviewed_by, reviewed_at)
    VALUES
      (600, 'timeline-story', 'Timeline story', 'https://blog.vendor.example/model-2', 'Summary', 'provisionally_supported', 'published', 1, '2026-12-20T10:00:00Z', 'publisher@example.test', '2026-12-20T10:00:00Z'),
      (601, 'follow-up-story', 'Follow-up story headline', 'https://news.example/follow-up', 'Summary', 'vendor_reported', 'published', 1, '2026-12-24T10:00:00Z', 'publisher@example.test', '2026-12-24T10:00:00Z'),
      (602, 'one-entry', 'Only published', 'https://news.example/one', 'Summary', 'vendor_reported', 'published', 1, '2026-12-20T10:00:00Z', 'publisher@example.test', '2026-12-20T10:00:00Z');
    INSERT INTO feed_items (id, source_id, url, url_hash, title, published_at, fetched_at, ingestion_status) VALUES
      (6001, 20, 'https://blog.vendor.example/model-2', 'h6001', 'Primary source', '2026-12-20T10:00:00Z', '2026-12-20T10:00:00Z', 'published'),
      (6002, 21, 'https://user.example/benchmark?x=<script>', 'h6002', 'User benchmark', '2026-12-21T10:00:00Z', '2026-12-21T10:00:00Z', 'published'),
      (6003, 21, 'https://user.example/no-date', 'h6003', 'No date source', NULL, '2026-12-22T10:00:00Z', 'published');
    INSERT INTO story_cluster_members (cluster_id, feed_item_id, is_primary) VALUES
      (600, 6001, 1), (600, 6002, 0), (600, 6003, 0), (601, 6001, 1), (602, 6001, 1);
    INSERT INTO corrections (cluster_id, correction_type, previous_statement, updated_statement, previous_evidence_status, updated_evidence_status, reason, corrected_by, published, corrected_at)
    VALUES (600, 'rating_change', 'Evidence grade: Vendor reported.', 'Evidence grade: Provisionally supported.', 'vendor_reported', 'provisionally_supported', 'Counted one independent organisation.', 'TRACE evidence policy v2', 1, '2026-12-22T10:00:00Z');
    INSERT INTO story_independent_tests
      (story_id, feed_item_id, url, tester, hardware, settings, result, claim_tested, supports, state, reviewed_by, reviewed_at)
    VALUES
      (600, 6002, 'https://user.example/benchmark', 'User Lab', 'RTX 4090', '4-bit, 8k context', '120 tok/s', 'Model 2 runs at 120 tok/s', 'supports', 'accepted', 'publisher@example.test', '2026-12-23T10:00:00Z'),
      (600, 6003, 'javascript:alert(1)', 'Bad Link', 'CPU', 'default', '1 tok/s', 'Model 2 claim', 'mixed', 'accepted', 'publisher@example.test', '2026-12-23T12:00:00Z');
    INSERT INTO story_relationships (id, source_story_id, target_story_id, relationship, explanation, confidence, created_by, reviewed_at)
    VALUES ('rel-follow', 601, 600, 'follow_up_to', 'Follow-up release', 1, 'publisher@example.test', '2026-12-24T11:00:00Z');
  `);

  const timeline = await loadStoryTimeline(db.asD1(), 600);
  assert.equal(timeline.shouldRender, true);
  const kinds = timeline.entries.map((entry) => entry.kind);
  assert.equal(kinds[0], "published");
  assert.equal(kinds.includes("source_added"), true);
  assert.equal(kinds.includes("grade_change"), true);
  assert.equal(kinds.includes("independent_test"), true);
  assert.equal(kinds.includes("follow_up_story"), true);
  const dates = timeline.entries.filter((entry) => entry.date).map((entry) => Date.parse(entry.date!));
  assert.deepEqual(dates, [...dates].sort((a, b) => a - b), "dated entries are oldest first");
  assert.equal(timeline.entries.at(-1)?.date, null, "entries without a known date sort last");
  assert.equal(formatTimelineDate(null), "date not recorded");
  const missingDateSource = timeline.entries.find((entry) => entry.kind === "source_added" && entry.date === null);
  assert.ok(missingDateSource, "source without published date has no invented date");
  assert.equal(missingDateSource?.dateNote, "source's date");
  const datedSource = timeline.entries.find((entry) => entry.kind === "source_added" && entry.date !== null);
  assert.equal(datedSource?.dateNote, "source's date");

  const testEntries = timeline.entries.filter((entry) => entry.kind === "independent_test");
  assert.equal(testEntries.length, 2);
  assert.match(testEntries[0].text, /Model 2 runs at 120 tok\/s/);
  assert.match(testEntries[0].text, /User Lab/);
  assert.match(testEntries[0].text, /RTX 4090/);
  assert.match(testEntries[0].text, /4-bit, 8k context/);
  assert.match(testEntries[0].text, /120 tok\/s/);
  assert.match(testEntries[0].text, /supports this claim/);
  assert.equal(timeline.hasIndependentTest, true);
  assert.match(timeline.caveat ?? "", /not every claim/);
  for (const entry of timeline.entries) {
    for (const link of entry.links) {
      assert.match(link.href, link.external ? /^https?:\/\// : /^\/stories\//);
      assert.equal(/javascript:/i.test(link.href), false, "javascript URLs are never emitted");
    }
  }
  const badLinkEntry = testEntries.find((entry) => entry.text.includes("Bad Link"));
  assert.deepEqual(badLinkEntry?.links, [], "non-http(s) test links are dropped");
  const followUp = timeline.entries.find((entry) => entry.kind === "follow_up_story");
  assert.match(followUp?.text ?? "", /Follow-up story: Follow-up story headline/);
  assert.equal(followUp?.links[0]?.href, "/stories/follow-up-story");

  const oneEntry = await loadStoryTimeline(db.asD1(), 602);
  assert.equal(oneEntry.entries.length, 1, "the primary source alone is not a later source-added entry");
  assert.equal(oneEntry.shouldRender, false);
  assert.equal(oneEntry.hasIndependentTest, false);
  assert.equal(oneEntry.caveat, null);

  // The pure builder hides itself for a story with only the published entry.
  const pureHidden = buildStoryTimeline({
    story: { id: 9, published_at: "2026-12-20T00:00:00Z", canonical_url: "https://example.test/s" },
    sources: [], tests: [], corrections: [], relationships: [],
  });
  assert.equal(pureHidden.shouldRender, false);
  db.close();
});

test("admin evidence page requires a publisher role and same-origin POST, and story page inserts the timeline", () => {
  const read = (path: string) => readFileSync(path, "utf8").replace(/\r\n/g, "\n");
  const page = read("src/pages/admin/evidence.astro");
  const frontmatter = page.slice(0, page.indexOf("\n---", 4));
  const authGuard = frontmatter.indexOf('if (!actor) return new Response("Authentication required", { status: 401 })');
  const roleGuard = frontmatter.indexOf('if (actor.role !== "publisher") return new Response("Forbidden", { status: 403 })');
  assert.ok(authGuard > 0, "admin evidence requires authentication");
  assert.ok(roleGuard > authGuard, "admin evidence refuses users without the publisher role");
  assert.ok(roleGuard < frontmatter.indexOf("const env = Astro.locals.runtime.env"), "the role guard runs before D1 reads");
  assert.ok(roleGuard < frontmatter.indexOf("await reviewFollowUpCandidate"), "the role guard runs before writes");
  assert.ok(frontmatter.includes("sameOriginRequest(Astro.request, env)"), "POSTs use the same-origin CSRF pattern");
  assert.doesNotMatch(frontmatter, /\b(INSERT|UPDATE|DELETE)\b/, "writes go through the audited review service");
  assert.match(page, /name="hardware"[^>]*required/);
  assert.match(page, /name="settings"[^>]*required/);
  assert.match(page, /name="result"[^>]*required/);

  const timelineComponent = read("src/components/StoryTimeline.astro");
  assert.doesNotMatch(timelineComponent, /set:html/);
  assert.match(timelineComponent, /rel="noopener noreferrer"/);
  assert.match(timelineComponent, /data-timeline-caveat/);
  const storyPage = read("src/pages/stories/[slug].astro");
  assert.match(storyPage, /<StoryTimeline storyId=\{story\.id\} \/>/);

  const runner = read("local/acquisition/overnight-run.sh");
  assert.match(runner, /if \[\[ "\$\{TRACE_ENABLE_AUTO_GRADES:-0\}" == "1" \]\]; then/);
  assert.match(runner, /corroborate_args\+=\(--apply-grades\)/);
  assert.match(runner, /corroborate\.ts "\$\{corroborate_args\[@\]\}"/);
  assert.doesNotMatch(runner, /corroborate\.ts --apply --apply-grades/);
});

test("a mixed result is recorded but never raises the grade or becomes a source", async () => {
  const db = database();
  seedScenario(db);
  const outcome = await reviewFollowUpCandidate(db.asD1(), PUBLISHER, {
    storyId: 100, feedItemId: 1004, action: "independent_test", tester: "Bob's Lab", hardware: "MacBook M3 Max",
    settings: "8-bit", result: "95 tok/s", claimTested: "Runs at 120 tokens per second", supports: "mixed",
  });
  assert.equal(outcome.gradeChanged, false);
  const status = db.sqlite.prepare("SELECT evidence_status AS s FROM story_clusters WHERE id = 100").get() as { s: string };
  assert.equal(status.s, "vendor_reported");
  const members = db.sqlite.prepare("SELECT COUNT(*) AS n FROM story_cluster_members WHERE cluster_id = 100 AND feed_item_id = 1004").get() as { n: number };
  assert.equal(Number(members.n), 0);
  db.close();
});

test("a tester named after their own unlisted site still counts as independent", () => {
  const canonicalUrl = "https://blog.google/technology/ai/gemini-4-demo/";
  const url = "https://lab.example.test/gemini-4-demo-benchmark";
  const sources = [
    classifySource(canonicalUrl, { isCanonical: true, canonicalHost: "blog.google" }),
    classifySource(url, { canonicalHost: "blog.google", canonicalUrl }),
  ];
  const grade = gradeEvidence(sources, "vendor_reported", {
    independentTests: [{ tester: sources[1].organisation, supports: "supports", state: "accepted", url }],
  });
  assert.equal(grade.status, "provisionally_supported");
});

test("the timeline groups one organisation's items per day and keeps 'own material' for the story's organisation", () => {
  const source = (url: string) => ({ url, sourceName: "Source", publishedAt: "2026-09-04T09:00:00Z", isPrimary: false });
  const timeline = buildStoryTimeline({
    story: { id: 1, canonical_url: "https://github.com/ggml-org/llama.cpp/releases/tag/b1", published_at: "2026-09-04T10:00:00Z" },
    sources: [
      source("https://github.com/ggml-org/llama.cpp/releases/tag/b2"),
      source("https://github.com/ggml-org/llama.cpp/releases/tag/b3"),
      source("https://azure.microsoft.com/en-us/blog/example/"),
    ],
    tests: [], corrections: [], relationships: [],
  });
  const texts = timeline.entries.filter((entry) => entry.kind === "source_added").map((entry) => entry.text);
  assert.equal(texts.length, 2);
  assert.match(texts[0], /2 items \(own material\)/);
  assert.doesNotMatch(texts[1], /own material/);
});
