#!/usr/bin/env node
// TRACE trust-01 read-only snapshot reports.
// Reads production snapshots/exports, never writes to them, and writes only
// the audit reports under docs/audit/trace-trust-01/.

import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  EDITORIAL_CORRECTION_BY,
  gradeLabel,
  validatePublicationCopy,
} from "../src/lib/server/published-story-guard.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SNAPSHOT_DIR = process.env.TRACE_SNAPSHOT_DIR || "/mnt/trace-data/trust-work/snapshot";
const BACKUP_ROOT = process.env.TRACE_BACKUP_ROOT || "/mnt/trace-data/backups";
const PRE_ROLLOUT_DIR = join(BACKUP_ROOT, "prod-pre-rollout-2026-12-22");
const PUBLISHED_BACKUP_DIR = join(BACKUP_ROOT, "prod-published-2026-12-22");
const OUT_DIR = join(ROOT, "docs/audit/trace-trust-01");

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function loadRows(path) {
  const parsed = readJson(path);
  if (Array.isArray(parsed) && parsed.length === 1 && Array.isArray(parsed[0]?.results)) return parsed[0].results;
  if (Array.isArray(parsed) && parsed[0]?.results && typeof parsed[0].results === "object") {
    return parsed.flatMap((entry) => entry.results ?? []);
  }
  if (Array.isArray(parsed)) return parsed;
  throw new Error(`Unrecognised export format: ${path}`);
}

function markdownCell(value) {
  return String(value ?? "").replace(/\//g, "/").replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim();
}

function sqlStr(value) {
  if (value === null || value === undefined) return "NULL";
  return `'${String(value).replaceAll("'", "''")}'`;
}

function wordCount(text) {
  const trimmed = String(text ?? "").trim();
  return trimmed ? trimmed.split(/\s+/).filter(Boolean).length : 0;
}

function writeThinOrLeaky(stories) {
  const published = stories.filter((story) => story.publication_status === "published" || Number(story.is_published) === 1);
  const severityScore = {
    source_missing: 100, source_invalid: 100, title_empty: 100, summary_empty: 95,
    pipeline_phrase: 90, markdown_fence: 90, title_mid_word: 85, unfinished_sentence: 80,
    title_all_caps: 75, title_too_long: 70, summary_thin: 10,
  };
  const rows = [];
  let failingGate = 0;
  let thinOnly = 0;
  for (const story of published) {
    const gate = validatePublicationCopy({
      title: story.title,
      summary: story.summary,
      sourceUrl: story.canonical_url,
      editorialAnalysis: story.editorial_analysis,
      whyItMatters: story.why_it_matters,
    });
    const words = wordCount(story.summary);
    const thin = words < 40;
    if (gate.ok && !thin) continue;
    if (!gate.ok) failingGate++;
    else thinOnly++;
    const reasons = gate.issues.map((issue) => issue.message);
    if (thin) reasons.push(`Summary has ${words} words (under 40).`);
    let score = thin ? severityScore.summary_thin : 0;
    if (!gate.ok) score = Math.max(...gate.issues.map((issue) => severityScore[issue.code] ?? 50));
    const severity = score >= 95 ? "Critical" : score >= 70 ? "High" : score >= 40 ? "Medium" : "Low";
    rows.push({ id: Number(story.id), slug: String(story.slug ?? ""), severity, score, reason: reasons.join("; ") });
  }
  rows.sort((a, b) => b.score - a.score || a.id - b.id);
  const lines = [
    "# Thin or leaky published stories",
    "",
    `Source: read-only snapshot \`${SNAPSHOT_DIR}/stories.json\` (${published.length} published stories).`,
    `Stories failing the publication gate: ${failingGate}. Stories with a summary under 40 words: ${rows.filter((row) => row.reason.includes("under 40")).length}. Stories listed: ${rows.length} (${thinOnly} thin-only).`,
    "",
    "Sorted by severity (Critical, High, Medium, Low), then by story id.",
    "",
    "| Severity | ID | Slug | Reason |",
    "| --- | --- | --- | --- |",
    ...rows.map((row) => `| ${row.severity} | ${row.id} | ${markdownCell(row.slug)} | ${markdownCell(row.reason)} |`),
    "",
  ];
  writeFileSync(join(OUT_DIR, "thin-or-leaky.md"), lines.join("\n"));
  return { total: published.length, failingGate, listed: rows.length };
}

function readParagraphWording(path) {
  const lines = readFileSync(path, "utf8").split(/\r?\n/);
  return lines
    .map((line, index) => ({ line: index + 1, text: line }))
    .filter((entry) => /human-reviewed|human review|reviewed_by|reviewed_at/i.test(entry.text));
}

function reviewerPresent(story) {
  if (story.has_reviewer !== undefined) return Boolean(Number(story.has_reviewer));
  return Boolean(story.reviewed_by && story.reviewed_at);
}

function writeHumanReviewedClaim(stories) {
  const published = stories.filter((story) => story.publication_status === "published" || Number(story.is_published) === 1);
  const missingReviewer = published.filter((story) => !reviewerPresent(story));
  const hasReviewerCounts = published.reduce((counts, story) => {
    const key = story.has_reviewer === undefined ? "not_in_snapshot" : String(story.has_reviewer);
    counts[key] = (counts[key] ?? 0) + 1;
    return counts;
  }, {});
  const publicWording = readParagraphWording(join(ROOT, "public/llms.txt"));

  let backupReviewers = null;
  try {
    const backupStories = loadRows(join(PUBLISHED_BACKUP_DIR, "published_stories.json"));
    backupReviewers = backupStories.reduce((counts, story) => {
      const value = String(story.reviewed_by ?? "(none)");
      const key = value.includes("@") ? "personal email address" : value;
      counts[key] = (counts[key] ?? 0) + 1;
      return counts;
    }, {});
  } catch { /* backup is optional for this report */ }

  const lines = [
    "# Can a story reach published without a person?",
    "",
    `Snapshot: read-only \`${SNAPSHOT_DIR}/stories.json\` (${stories.length} rows, ${published.length} with \`publication_status = 'published'\`).`,
    "",
    "## Snapshot reviewer evidence",
    "",
    `- Stories without a reviewer marker: ${missingReviewer.length}.`,
    `- \`has_reviewer\` distribution: ${Object.entries(hasReviewerCounts).map(([key, count]) => `${key}=${count}`).join(", ")}.`,
    `- Missing reviewer ids: ${missingReviewer.length ? missingReviewer.map((story) => story.id).join(", ") : "none"}.`,
    ...(backupReviewers ? [
      `- The older 22 December 2026 production export has reviewer values: ${Object.entries(backupReviewers).map(([key, count]) => `${key}=${count}`).join(", ")}.`,
    ] : []),
    "",
    "The snapshot only has the derived boolean `has_reviewer`, not reviewer identities or timestamps. It records that every published story has a reviewer marker, but it cannot by itself prove who reviewed each story.",
    "",
    "## Publication paths in the current repository",
    "",
    "- No automated ingestion, clustering, or knowledge-import path sets `publication_status = 'published'`: clustering only inserts draft rows; knowledge import stages news as `review` and its update excludes published rows; cron jobs do not publish stories.",
    "- `workers/ingestion/publish.ts` `publishStory()` requires a non-empty `reviewedBy` string and only transitions rows from `draft` or `review` to `published`, recording `reviewed_by` and `reviewed_at`.",
    "- The worker admin route `/admin/publish-story` is restricted to signed requests carrying the `publisher` role, and `publishManualStory()` requires a publisher operator. Both reach `publishStory()`.",
    "- `src/pages/admin/publish.astro` checks `isPublisher` and an operator email before its publish UPDATE, and records that email in `reviewed_by`.",
    "- Caveats: the worker profile of `handlePublishStory` passes the literal reviewer value `\"Admin\"` rather than the authenticated operator's identity, and `publishStory()` checks only that `reviewedBy` is non-empty, not that it names a person. A future caller could pass a synthetic label through that library boundary. `scripts/backfill-audit-credibility.mjs` can rewrite published copy fields directly, but does not set `publication_status`.",
    "",
    "**Conclusion:** no unattended path in the current source reaches `published`; every publication transition is behind an authenticated publisher action or a caller-supplied non-empty `reviewedBy` string. The snapshot contains no story without a reviewer marker. The recorded reviewer value can be a generic label, however, so the data proves a review gate, not a named individual for every row.",
    "",
    "## Comparison with the public \"human-reviewed\" wording",
    "",
    `\`public/llms.txt\` says:`,
    "",
    ...publicWording.map((entry) => `- line ${entry.line}: \`${entry.text.trim()}\``),
    "",
    "Assessment: the public claim that stories are human-reviewed before publication is consistent with the current publisher-gated paths, and every snapshot story carries the reviewer marker. The stronger implication that a specific human's review is recorded for each story is not fully verifiable: the snapshot has only `has_reviewer`, and the older production export includes generic `Admin` reviewer values alongside personal email addresses. The worker API also writes `Admin` rather than the signed-in operator.",
    "",
  ];
  writeFileSync(join(OUT_DIR, "human-reviewed-claim.md"), lines.join("\n"));
  return { published: published.length, missingReviewer: missingReviewer.length };
}

function primaryCredit(clusterId, members, feedsById, sourcesById) {
  const clusterMembers = members
    .filter((member) => Number(member.cluster_id) === Number(clusterId))
    .sort((a, b) => Number(b.is_primary) - Number(a.is_primary) || Number(a.feed_item_id) - Number(b.feed_item_id));
  const primary = clusterMembers[0];
  if (!primary) return null;
  const feed = feedsById.get(Number(primary.feed_item_id));
  if (!feed) return null;
  const source = sourcesById.get(Number(feed.source_id));
  return {
    feedItemId: Number(feed.id),
    url: String(feed.url ?? ""),
    sourceId: Number(feed.source_id),
    sourceName: source?.name ?? null,
  };
}

function writeCorrectionsBackfill(snapshot, snapMembers, snapFeeds, snapSources) {
  const snapshotStories = snapshot;
  const snapshotById = new Map(snapshotStories.map((story) => [Number(story.id), story]));
  const snapshotKeys = new Set(snapshotStories.map((story) => `${story.id}:${story.slug}`));
  const preRolloutFiles = readdirSync(PRE_ROLLOUT_DIR).sort();
  const preRolloutRows = preRolloutFiles.filter((file) => file.endsWith(".json") && !file.includes("schema"));
  const backupStories = loadRows(join(PUBLISHED_BACKUP_DIR, "published_stories.json"));
  const backupMembers = loadRows(join(PUBLISHED_BACKUP_DIR, "published_members.json"));
  const backupFeeds = loadRows(join(PUBLISHED_BACKUP_DIR, "published_feed_items.json"));
  const snapMembersById = new Map(snapMembers.map((member) => [String(member.cluster_id), member]));
  const backupMembersByCluster = new Map();
  for (const member of backupMembers) {
    const key = String(member.cluster_id);
    if (!backupMembersByCluster.has(key)) backupMembersByCluster.set(key, []);
    backupMembersByCluster.get(key).push(member);
  }
  const snapMembersByCluster = new Map();
  for (const member of snapMembers) {
    const key = String(member.cluster_id);
    if (!snapMembersByCluster.has(key)) snapMembersByCluster.set(key, []);
    snapMembersByCluster.get(key).push(member);
  }
  const backupFeedsById = new Map(backupFeeds.map((feed) => [Number(feed.id), feed]));
  const snapFeedsById = new Map(snapFeeds.map((feed) => [Number(feed.id), feed]));
  const snapSourcesById = new Map(snapSources.map((source) => [Number(source.id), source]));

  const shared = backupStories.filter((story) => snapshotById.has(Number(story.id)));
  const onlyBackup = backupStories.filter((story) => !snapshotById.has(Number(story.id)));
  const onlySnapshot = snapshotStories.filter((story) => !backupStories.some((backup) => Number(backup.id) === Number(story.id)));
  const changes = [];
  const counts = { title: 0, slug: 0, summary: 0, canonical_url: 0, evidence_status: 0, source_class: 0, primary_credit: 0 };

  for (const backup of shared) {
    const current = snapshotById.get(Number(backup.id));
    for (const field of ["title", "slug", "summary", "canonical_url"]) {
      const oldValue = backup[field] ?? null;
      const newValue = current[field] ?? null;
      if (String(oldValue ?? "") !== String(newValue ?? "")) {
        counts[field]++;
        changes.push({ id: Number(current.id), slug: current.slug, field, oldValue, newValue });
      }
    }
    if (String(backup.evidence_status ?? "") !== String(current.evidence_status ?? "")) {
      counts.evidence_status++;
      changes.push({
        id: Number(current.id), slug: current.slug, field: "evidence_status",
        oldValue: backup.evidence_status ?? null, newValue: current.evidence_status ?? null,
      });
    }
    if ((backup.source_class ?? null) !== (current.source_class ?? null)) {
      counts.source_class++;
      changes.push({
        id: Number(current.id), slug: current.slug, field: "source_class",
        oldValue: backup.source_class ?? null, newValue: current.source_class ?? null,
      });
    }
    const oldCredit = primaryCredit(backup.id, backupMembersByCluster.get(String(backup.id)) ?? [], backupFeedsById, snapSourcesById);
    const newCredit = primaryCredit(current.id, snapMembersByCluster.get(String(current.id)) ?? [], snapFeedsById, snapSourcesById);
    if (oldCredit && newCredit
        && (oldCredit.sourceId !== newCredit.sourceId || oldCredit.url !== newCredit.url || oldCredit.sourceName !== newCredit.sourceName)) {
      counts.primary_credit++;
      changes.push({
        id: Number(current.id), slug: current.slug, field: "primary_credit",
        oldValue: oldCredit, newValue: newCredit,
      });
    }
  }
  changes.sort((a, b) => a.id - b.id || ["title", "slug", "summary", "canonical_url", "evidence_status", "source_class", "primary_credit"].indexOf(a.field) - ["title", "slug", "summary", "canonical_url", "evidence_status", "source_class", "primary_credit"].indexOf(b.field));

  const reason = "Logged late: this change was made between 22 and 24 December 2026 without a correction entry. Found by comparing saved copies of the site.";
  const statements = [];
  for (const change of changes) {
    let correctionType = "other";
    let previousStatement;
    let updatedStatement;
    let previousEvidenceStatus = null;
    let updatedEvidenceStatus = null;
    let correctedBy = EDITORIAL_CORRECTION_BY;
    if (change.field === "evidence_status") {
      correctionType = "rating_change";
      previousStatement = `Evidence grade: ${gradeLabel(change.oldValue)}.`;
      updatedStatement = `Evidence grade: ${gradeLabel(change.newValue)}.`;
      previousEvidenceStatus = change.oldValue;
      updatedEvidenceStatus = change.newValue;
    } else if (change.field === "source_class") {
      previousStatement = `Source type: ${gradeLabel(change.oldValue)}.`;
      updatedStatement = `Source type: ${gradeLabel(change.newValue)}.`;
    } else if (change.field === "primary_credit") {
      previousStatement = `Primary source credit: ${change.oldValue.sourceName ?? "(unknown source)"}; ${change.oldValue.url}`;
      updatedStatement = `Primary source credit: ${change.newValue.sourceName ?? "(unknown source)"}; ${change.newValue.url}`;
    } else if (change.field === "title") {
      previousStatement = `Title: ${change.oldValue ?? "(none)"}`;
      updatedStatement = `Title: ${change.newValue ?? "(none)"}`;
    } else if (change.field === "summary") {
      previousStatement = `Summary: ${change.oldValue ?? "(none)"}`;
      updatedStatement = `Summary: ${change.newValue ?? "(none)"}`;
    } else if (change.field === "canonical_url") {
      previousStatement = `Source URL: ${change.oldValue ?? "(none)"}`;
      updatedStatement = `Source URL: ${change.newValue ?? "(none)"}`;
    } else {
      previousStatement = `Slug: ${change.oldValue ?? "(none)"}`;
      updatedStatement = `Slug: ${change.newValue ?? "(none)"}`;
    }
    const prevCond = previousEvidenceStatus === null
      ? "previous_evidence_status IS NULL"
      : `previous_evidence_status = ${sqlStr(previousEvidenceStatus)}`;
    const nextCond = updatedEvidenceStatus === null
      ? "updated_evidence_status IS NULL"
      : `updated_evidence_status = ${sqlStr(updatedEvidenceStatus)}`;
    statements.push(`INSERT INTO corrections (cluster_id, correction_type, previous_statement, updated_statement, previous_evidence_status, updated_evidence_status, reason, corrected_by, published)
SELECT ${change.id}, ${sqlStr(correctionType)}, ${sqlStr(previousStatement)}, ${sqlStr(updatedStatement)}, ${sqlStr(previousEvidenceStatus)}, ${sqlStr(updatedEvidenceStatus)}, ${sqlStr(reason)}, ${sqlStr(correctedBy)}, 1
WHERE NOT EXISTS (
  SELECT 1 FROM corrections
  WHERE cluster_id = ${change.id}
    AND correction_type = ${sqlStr(correctionType)}
    AND previous_statement = ${sqlStr(previousStatement)}
    AND updated_statement = ${sqlStr(updatedStatement)}
    AND ${prevCond}
    AND ${nextCond}
    AND reason = ${sqlStr(reason)}
    AND corrected_by = ${sqlStr(correctedBy)}
);`);
  }

  const markdown = [
    "# Corrections backfill from older production exports",
    "",
    "Read-only comparison; no SQL was applied.",
    "",
    "## Formats checked",
    "",
    `- \`${PRE_ROLLOUT_DIR}\`: ${preRolloutFiles.map((file) => `\`${file}\``).join(", ")}. The directory contains a schema object list and a time-travel bookmark, with ${preRolloutRows.length} row-level export files, so it has no story rows to compare.`,
    `- \`${PUBLISHED_BACKUP_DIR}\`: \`published_stories.json\` (${backupStories.length} rows), \`published_members.json\` (${backupMembers.length} rows), and \`published_feed_items.json\` (${backupFeeds.length} rows). Each file is a Wrangler-style JSON array of one object containing a \`results\` array.`,
    `- Snapshot: \`${SNAPSHOT_DIR}/stories.json\` (${snapshotStories.length} rows), \`members.json\` (${snapMembers.length} rows), \`feed_items.json\` (${snapFeeds.length} rows), and \`sources.json\` (${snapSources.length} rows).`,
    "",
    "## Shared stories",
    "",
    `- Stories published in both the 22 December 2026 export and the snapshot: ${shared.length} (matched by id; ${onlyBackup.length} only in the old export, ${onlySnapshot.length} only in the snapshot).`,
    `- Old export slugs found unchanged in the snapshot: ${shared.filter((backup) => snapshotById.get(Number(backup.id))?.slug === backup.slug).length} of ${shared.length}.`,
    `- Changed fields observed: title=${counts.title}, summary=${counts.summary}, slug=${counts.slug}, source URL (canonical_url)=${counts.canonical_url}, grade (evidence_status)=${counts.evidence_status}, source class=${counts.source_class}, primary source credit=${counts.primary_credit}.`,
    "- The old export has no sources table. For the eight primary-credit changes, old source names are the names of the old source ids in the snapshot source registry; the old source_id and primary feed URL are directly from the old export.",
    "- Exact correction timestamps are unknown; every reason in `corrections-backfill.sql` says the change happened between 22 and 24 December 2026.",
    "",
    "## Changed title, summary, grade, source URL or credit",
    "",
    ...(changes.length === 0 ? ["No changed fields were proven.", ""] : [
      "| ID | Slug | Field | Old | New |",
      "| --- | --- | --- | --- | --- |",
      ...changes.map((change) => {
        const oldValue = change.field === "primary_credit"
          ? `${change.oldValue.sourceName ?? "(unknown source)"}`
          : (change.oldValue ?? "(none)");
        const newValue = change.field === "primary_credit"
          ? `${change.newValue.sourceName ?? "(unknown source)"}`
          : (change.newValue ?? "(none)");
        return `| ${change.id} | ${markdownCell(change.slug)} | ${change.field} | ${markdownCell(oldValue)} | ${markdownCell(newValue)} |`;
      }),
      "",
    ]),
    "## Backfill SQL",
    "",
    `- \`docs/audit/trace-trust-01/corrections-backfill.sql\` contains ${statements.length} idempotent INSERT statements, one per proven field change, with the true old and new values.`,
    "- Each statement inserts only when an identical correction is not already present. No UPDATE statements are included and nothing has been executed.",
    "",
  ];
  writeFileSync(join(OUT_DIR, "corrections-backfill.md"), markdown.join("\n"));
  const sql = [
    "-- TRACE trust-01 corrections backfill (generated read-only from production exports).",
    "-- Do not apply automatically. corrected_at is unknown; the reason records",
    "-- \"between 22 and 24 December 2026\". All INSERTs are idempotent.",
    "",
    ...statements,
    "",
  ].join("\n");
  writeFileSync(join(OUT_DIR, "corrections-backfill.sql"), sql);
  return { shared: shared.length, changes: changes.length, sqlStatements: statements.length, counts };
}

function main() {
  mkdirSync(OUT_DIR, { recursive: true });
  const stories = loadRows(join(SNAPSHOT_DIR, "stories.json"));
  const members = loadRows(join(SNAPSHOT_DIR, "members.json"));
  const feedItems = loadRows(join(SNAPSHOT_DIR, "feed_items.json"));
  const sources = loadRows(join(SNAPSHOT_DIR, "sources.json"));
  const thin = writeThinOrLeaky(stories);
  const human = writeHumanReviewedClaim(stories);
  const backfill = writeCorrectionsBackfill(stories, members, feedItems, sources);
  console.log(JSON.stringify({ thin, human, backfill }, null, 2));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
