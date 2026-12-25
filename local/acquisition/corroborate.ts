#!/usr/bin/env node
/**
 * TRACE Cross-Feed Evidence Corroboration & Multi-Source Linker
 *
 * Matches published story_clusters against all feed_items in D1 within a ±14-day
 * window across DISTINCT publishers (via shared primary URLs, GitHub/HF/arXiv IDs,
 * or high-precision entity/title token overlap), links corroborating items into
 * story_cluster_members, and deterministically recalculates evidence_status
 * according to TRACE's published evidence policy (counting organisations, not
 * hosts). Grade changes for published stories require --apply-grades and are
 * written with a paired corrections ledger entry.
 *
 * Usage:
 *   node --experimental-strip-types local/acquisition/corroborate.ts --dry-run --db trace-manifest-db
 *   node --experimental-strip-types local/acquisition/corroborate.ts --apply   --db trace-manifest-db
 *   node --experimental-strip-types local/acquisition/corroborate.ts --apply --apply-grades --db trace-manifest-db
 *   node --experimental-strip-types local/acquisition/corroborate.ts --snapshot-dir <dir> --report <file.md> --sql-out <file.sql>
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  EVIDENCE_POLICY_VERSION,
  PRESERVED_EVIDENCE_STATUSES,
  buildGradeStatements as buildSharedGradeStatements,
  classifySource,
  evidenceStatusForSourceClass,
  gradeEvidence,
  gradeFromEvidence,
  hostOf,
  sqlQuote,
} from "../../src/lib/server/evidence-grade.ts";
import type {
  EvidenceRole,
  EvidenceStatus,
  GradeResult,
  IndependentTestEvidence,
  SourceClassification,
  SourceContext,
} from "../../src/lib/server/evidence-grade.ts";
import {
  buildFollowUpCandidate,
  extractModelNames,
  modelKeyOverlap,
  parseFollowUpDate,
  sameOrganisation,
  isOwnMaterialSource,
  type ExtractedModelName,
  type FollowUpCandidate,
} from "./story-followups.ts";

export {
  EVIDENCE_POLICY_VERSION,
  classifySource,
  evidenceStatusForSourceClass,
  gradeEvidence,
  gradeFromEvidence,
  hostOf,
};
export type { EvidenceRole, EvidenceStatus, GradeResult, SourceClassification, SourceContext, FollowUpCandidate };
export { buildSharedGradeStatements as buildGradeStatements };

const REPO_ROOT = resolve(fileURLToPath(new URL("../../", import.meta.url)));

export interface StoryRow {
  id: number;
  slug?: string | null;
  title: string;
  canonical_url: string | null;
  summary: string | null;
  source_class: string | null;
  evidence_status: string;
  published_at: string | null;
  created_at: string | null;
  publication_status?: string | null;
  is_published?: number | boolean | null;
}

export interface FeedItemRow {
  id: number;
  source_id: number;
  url: string;
  title: string;
  summary: string | null;
  published_at: string | null;
  fetched_at: string | null;
}

export interface SourceRow {
  id: number;
  name: string;
  url: string | null;
  tier: string | null;
  treatment: string | null;
}

export interface MemberRow {
  cluster_id: number;
  feed_item_id: number;
}

export interface RelatedReviewRow {
  source_story_id: number;
  target_story_id?: number | null;
  target_feed_item_id?: number | null;
  action: string;
  state: string;
}

export interface IndependentTestRow {
  id?: number;
  story_id: number;
  feed_item_id?: number | null;
  url: string;
  tester: string;
  hardware?: string | null;
  settings?: string | null;
  result?: string | null;
  claim_tested?: string | null;
  supports: string;
  state: string;
  reviewed_by?: string | null;
  reviewed_at?: string | null;
}

export interface GradeChange {
  storyId: number;
  slug: string;
  title: string;
  previousStatus: string;
  updatedStatus: string;
  reason: string;
  counts: GradeResult["counts"];
}

export interface StoryGradeResult {
  storyId: number;
  slug: string;
  title: string;
  previousStatus: string;
  updatedStatus: string;
  reason: string;
  changed: boolean;
  counts: GradeResult["counts"];
}

export interface CorroborationPlan {
  publishedStories: number;
  feedItemsScanned: number;
  newLinks: number;
  linkStatements: string[];
  approvalStatements: string[];
  gradeStatements: string[];
  sqlStatements: string[];
  followUpCandidates: FollowUpCandidate[];
  gradeResults: StoryGradeResult[];
  gradeChanges: GradeChange[];
  distributionAfter: Record<string, number>;
}

export interface PlanCorroborationInput {
  stories: StoryRow[];
  feedItems: FeedItemRow[];
  sources: SourceRow[];
  members: MemberRow[];
  reviews?: RelatedReviewRow[];
  independentTests?: IndependentTestRow[];
}

export interface PlanCorroborationOptions {
  includeGrades?: boolean;
}

const STOP = new Set([
  "about", "after", "again", "against", "also", "among", "another", "around",
  "because", "before", "being", "between", "build", "building", "builds", "could",
  "every", "first", "found", "from", "getting", "gives", "going", "great", "guide",
  "have", "having", "here", "into", "just", "know", "large", "latest", "launch",
  "launched", "launches", "local", "localai", "make", "makes", "making", "model",
  "models", "more", "most", "much", "need", "needs", "news", "next", "open",
  "other", "over", "paper", "people", "post", "really", "release", "released",
  "releases", "report", "reported", "reports", "research", "running", "says",
  "should", "show", "shows", "some", "source", "sources", "still", "story",
  "support", "supports", "system", "systems", "that", "their", "them", "then",
  "there", "these", "they", "thing", "think", "this", "those", "through", "time",
  "today", "tool", "tools", "update", "updated", "updates", "using", "version",
  "very", "want", "week", "well", "what", "when", "where", "which", "while",
  "will", "with", "work", "working", "works", "world", "would", "year", "your",
]);

export function classifyPublisherTier(
  host: string,
  _sourceTier?: string | null,
  context: SourceContext = {},
): EvidenceRole {
  return classifySource(host, context).role;
}

export function extractIdentifiers(text: string): Set<string> {
  const ids = new Set<string>();
  const lower = text.toLowerCase();
  for (const m of lower.matchAll(/\b\d{4}\.\d{4,5}\b/g)) ids.add(`arxiv:${m[0]}`);
  for (const m of lower.matchAll(/\bcve-\d{4}-\d{4,7}\b/g)) ids.add(m[0]);
  for (const m of lower.matchAll(/github\.com\/([a-z0-9_.-]+\/[a-z0-9_.-]+)/g)) ids.add(`gh:${m[1].replace(/\.git$/, "")}`);
  for (const m of lower.matchAll(/huggingface\.co\/([a-z0-9_.-]+\/[a-z0-9_.-]+)/g)) ids.add(`hf:${m[1]}`);
  return ids;
}

export function tokensOf(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.toLowerCase().matchAll(/[a-z][a-z0-9.+_-]{2,}/g)) {
    const tok = m[0].replace(/^[._-]+|[._-]+$/g, "");
    if (tok.length >= 3 && !STOP.has(tok)) out.add(tok);
  }
  return out;
}

export function parseDateMs(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) && ms > Date.UTC(2020, 0, 1) ? ms : null;
}

function queryD1<T>(db: string, sql: string): T[] {
  const out = execFileSync(
    "npx",
    ["wrangler", "d1", "execute", db, "--remote", "--json", "--command", sql],
    { cwd: REPO_ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] },
  );
  const start = out.indexOf("[");
  const end = out.lastIndexOf("]");
  const parsed = JSON.parse(start >= 0 && end > start ? out.slice(start, end + 1) : out);
  return parsed?.[0]?.results ?? [];
}

export function sqlStr(v: string): string {
  return sqlQuote(v);
}

export const MAX_AUTO_GRADE_CHANGES = 25;

export interface AutoGradeSelection {
  applyGrades: boolean;
  refused: boolean;
  message: string;
  sqlStatements: string[];
}

/** With --apply-grades on, refuse the whole grade batch if more than 25 grades would move. Links are still written. */
export function selectApplyStatements(
  plan: Pick<CorroborationPlan, "linkStatements" | "approvalStatements" | "gradeStatements" | "sqlStatements" | "gradeChanges">,
  options: { applyGrades: boolean; limit?: number },
): AutoGradeSelection {
  const limit = options.limit ?? MAX_AUTO_GRADE_CHANGES;
  if (!options.applyGrades) {
    return { applyGrades: false, refused: false, message: "", sqlStatements: plan.sqlStatements };
  }
  if (plan.gradeChanges.length > limit) {
    return {
      applyGrades: false,
      refused: true,
      message: `Refusing to apply grades: ${plan.gradeChanges.length} grades would change in one run (limit ${limit}). Links and review items were written; grades were not changed.`,
      sqlStatements: [...plan.linkStatements, ...plan.approvalStatements],
    };
  }
  return { applyGrades: true, refused: false, message: "", sqlStatements: plan.sqlStatements };
}

/** Existing links a person or reviewer found to be about different news ("story:item"). Kept as a fallback beside rejected reviews. */
const REVIEWED_FALSE_LINKS = new Set(["2840:6923"]);

function stableNumericHash(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function contradictionApprovalStatements(
  story: StoryRow,
  tests: IndependentTestRow[],
): string[] {
  if (PRESERVED_EVIDENCE_STATUSES.has(story.evidence_status)) return [];
  const statements: string[] = [];
  const seen = new Set<string>();
  for (const test of tests) {
    if (test.state !== "accepted" || test.supports !== "contradicts") continue;
    const url = String(test.url ?? "").trim();
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const key = `independent_test_contradicts:${story.id}:${url}`;
    const id = `itc-${story.id}-${stableNumericHash(key)}`;
    const reason = `An accepted independent test by ${String(test.tester ?? "an independent tester").trim() || "an independent tester"} contradicts the tested claim: ${String(test.claim_tested ?? "").trim() || "the story claim"}. Reviewer decision required before any grade change.`;
    const payload = JSON.stringify({ testUrl: url, tester: test.tester, claimTested: test.claim_tested ?? null, supports: "contradicts" });
    statements.push(
      `INSERT OR IGNORE INTO evidence_change_approvals (id, change_kind, target_type, target_id, previous_status, proposed_status, state, requested_by, reason, payload_json, idempotency_key) VALUES (${sqlQuote(id)}, 'status_change', 'story_cluster', ${sqlQuote(String(story.id))}, ${sqlQuote(story.evidence_status)}, 'disputed', 'pending', 'independent-test-review', ${sqlQuote(reason)}, ${sqlQuote(payload)}, ${sqlQuote(key)});`,
    );
  }
  return statements;
}

function strictTitleMatch(
  shared: number,
  storyTitleTokens: Set<string>,
  itemTitleTokens: Set<string>,
  storyCombinedTokens: Set<string>,
  itemTokensList: Set<string>,
): boolean {
  if (shared < 2) return false;
  const minLen = Math.min(storyTitleTokens.size, itemTitleTokens.size);
  const jaccard = shared / Math.max(1, storyTitleTokens.size + itemTitleTokens.size - shared);
  const containment = shared / Math.max(1, minLen);
  let summaryBonus = 0;
  if (shared === 2) {
    for (const t of itemTokensList) {
      if (storyCombinedTokens.has(t)) summaryBonus += 1;
    }
  }
  return jaccard >= 0.30 || (shared >= 3 && containment >= 0.42) || (shared >= 2 && summaryBonus >= 4 && containment >= 0.40);
}

export function planCorroboration(
  input: PlanCorroborationInput,
  options: PlanCorroborationOptions = {},
): CorroborationPlan {
  const stories = input.stories;
  const feedItems = input.feedItems;
  const members = input.members;
  const reviews = input.reviews ?? [];
  const rejectedPairs = new Set<string>();
  const resolvedPairs = new Set<string>();
  for (const review of reviews) {
    if (review.target_feed_item_id === null || review.target_feed_item_id === undefined) continue;
    const key = `${Number(review.source_story_id)}:${Number(review.target_feed_item_id)}`;
    if (review.state === "rejected") rejectedPairs.add(key);
    else if (review.action === "attach_evidence" || review.action === "follow_up") resolvedPairs.add(key);
  }
  const isSuppressedPair = (storyId: number, itemId: number) =>
    REVIEWED_FALSE_LINKS.has(`${storyId}:${itemId}`) || rejectedPairs.has(`${storyId}:${itemId}`);
  const isResolvedPair = (storyId: number, itemId: number) => resolvedPairs.has(`${storyId}:${itemId}`);

  const memberSetByCluster = new Map<number, Set<number>>();
  for (const m of members) {
    if (isSuppressedPair(Number(m.cluster_id), Number(m.feed_item_id))) continue;
    const cid = Number(m.cluster_id);
    if (!memberSetByCluster.has(cid)) memberSetByCluster.set(cid, new Set());
    memberSetByCluster.get(cid)!.add(Number(m.feed_item_id));
  }

  const testsByStory = new Map<number, IndependentTestRow[]>();
  for (const test of input.independentTests ?? []) {
    const storyId = Number(test.story_id);
    if (!testsByStory.has(storyId)) testsByStory.set(storyId, []);
    testsByStory.get(storyId)!.push(test);
  }

  // Pre-index feed items by token, identifier and released model name for fast matching.
  const itemMeta = feedItems.map((fi) => {
    const host = hostOf(fi.url);
    const combined = `${fi.title ?? ""} ${fi.summary ?? ""} ${fi.url ?? ""}`;
    return {
      fi,
      host,
      dateMs: parseDateMs(fi.published_at ?? fi.fetched_at),
      publishedMs: parseFollowUpDate(fi.published_at),
      titleTokens: tokensOf(fi.title ?? ""),
      ids: extractIdentifiers(combined),
      models: extractModelNames(fi.title ?? "", fi.url),
    };
  });

  const byIdentifier = new Map<string, typeof itemMeta>();
  const byToken = new Map<string, typeof itemMeta>();
  const byModel = new Map<string, typeof itemMeta>();
  for (const m of itemMeta) {
    for (const id of m.ids) {
      if (!byIdentifier.has(id)) byIdentifier.set(id, []);
      byIdentifier.get(id)!.push(m);
    }
    for (const tok of m.titleTokens) {
      if (tok.length < 4) continue;
      if (!byToken.has(tok)) byToken.set(tok, []);
      byToken.get(tok)!.push(m);
    }
    for (const model of m.models) {
      if (!byModel.has(model.key)) byModel.set(model.key, []);
      byModel.get(model.key)!.push(m);
    }
  }

  const itemById = new Map(itemMeta.map((m) => [m.fi.id, m]));
  const linkStatements: string[] = [];
  const approvalStatements: string[] = [];
  const gradeStatements: string[] = [];
  const followUpCandidates: FollowUpCandidate[] = [];
  const gradeResults: StoryGradeResult[] = [];
  const gradeChanges: GradeChange[] = [];
  let newLinks = 0;
  const distAfter: Record<string, number> = {};

  for (const story of stories) {
    const storyId = Number(story.id);
    const existingIds = memberSetByCluster.get(storyId) ?? new Set<number>();
    const storyHost = hostOf(story.canonical_url);
    const storyDateMs = parseDateMs(story.published_at ?? story.created_at);
    const storyTitleTokens = tokensOf(story.title ?? "");
    const storyCombinedTokens = tokensOf(`${story.title ?? ""} ${story.summary ?? ""}`);
    const storyIds = extractIdentifiers(`${story.title ?? ""} ${story.summary ?? ""} ${story.canonical_url ?? ""}`);
    const storyModels = extractModelNames(
      `${story.title ?? ""}\n${story.summary ?? ""}`,
      story.canonical_url ?? null,
    );

    const candidateHits = new Map<number, { meta: (typeof itemMeta)[number]; score: number }>();

    // 1. Exact shared identifier (arXiv ID, CVE, GitHub org/repo, HF org/model)
    for (const id of storyIds) {
      for (const m of byIdentifier.get(id) ?? []) {
        if (m.fi.url === story.canonical_url) continue;
        candidateHits.set(m.fi.id, { meta: m, score: 100 });
      }
    }

    // 2. High-precision title + summary token overlap within ±21 days
    const overlapCount = new Map<number, number>();
    for (const tok of storyTitleTokens) {
      if (tok.length < 4) continue;
      const posting = byToken.get(tok);
      if (!posting || posting.length > 260) continue; // skip overly common words
      for (const m of posting) {
        overlapCount.set(m.fi.id, (overlapCount.get(m.fi.id) ?? 0) + 1);
      }
    }

    for (const [fiId, shared] of overlapCount.entries()) {
      if (candidateHits.has(fiId)) continue;
      const m = itemById.get(fiId);
      if (!m || m.fi.url === story.canonical_url) continue;
      if (storyDateMs && m.dateMs && Math.abs(storyDateMs - m.dateMs) > 21 * 86_400_000) continue;
      if (strictTitleMatch(shared, storyTitleTokens, m.titleTokens, storyCombinedTokens, m.titleTokens)) {
        const minLen = Math.min(storyTitleTokens.size, m.titleTokens.size);
        const jaccard = shared / Math.max(1, storyTitleTokens.size + m.titleTokens.size - shared);
        const containment = shared / Math.max(1, minLen);
        candidateHits.set(fiId, { meta: m, score: Math.round((jaccard + containment) * 50) });
      }
    }
    const initialCandidateIds = new Set(candidateHits.keys());

    // 3. Matching on the released model/product name and exact version.
    const modelHitIds = new Set<number>();
    for (const storyModel of storyModels) {
      for (const m of byModel.get(storyModel.key) ?? []) {
        if (m.fi.url === story.canonical_url) continue;
        if (existingIds.has(m.fi.id)) continue;
        if (isSuppressedPair(storyId, m.fi.id) || isResolvedPair(storyId, m.fi.id)) continue;
        modelHitIds.add(m.fi.id);
      }
    }

    const baselineHosts = new Set<string>();
    const sourcesForGrade: SourceClassification[] = [];
    if (storyHost) {
      baselineHosts.add(storyHost);
      sourcesForGrade.push(classifySource(story.canonical_url ?? storyHost, {
        isCanonical: true,
        canonicalHost: storyHost,
      }));
    }
    for (const existingFiId of existingIds) {
      const m = itemById.get(existingFiId);
      if (m && m.host) {
        baselineHosts.add(m.host);
        sourcesForGrade.push(classifySource(m.fi.url, {
          canonicalHost: storyHost,
          canonicalUrl: story.canonical_url,
        }));
      }
    }
    const seenHosts = new Set(baselineHosts);

    // Same-organisation model cards, repositories and docs pages for the exact
    // model are attached automatically; other model-name matches wait for review.
    for (const fiId of modelHitIds) {
      if (initialCandidateIds.has(fiId)) continue;
      const m = itemById.get(fiId);
      if (!m || !m.host || baselineHosts.has(m.host)) continue;
      const overlap = modelKeyOverlap(storyModels, m.models);
      if (overlap.keys.length === 0) continue;
      if (sameOrganisation(story.canonical_url, m.fi.url) && isOwnMaterialSource(m.fi.url)) {
        candidateHits.set(fiId, { meta: m, score: 95 });
      }
    }

    const rankedNew = [...candidateHits.values()]
      .filter((c) => !existingIds.has(c.meta.fi.id)
        && !isSuppressedPair(storyId, c.meta.fi.id)
        && !isResolvedPair(storyId, c.meta.fi.id)
        && c.meta.host
        && !seenHosts.has(c.meta.host))
      .sort((a, b) => b.score - a.score);

    const linkedIds = new Set<number>();
    let addedForStory = 0;
    for (const cand of rankedNew) {
      if (addedForStory >= 6) break;
      if (seenHosts.has(cand.meta.host)) continue;
      seenHosts.add(cand.meta.host);
      sourcesForGrade.push(classifySource(cand.meta.fi.url, {
        canonicalHost: storyHost,
        canonicalUrl: story.canonical_url,
      }));
      linkStatements.push(
        `INSERT OR IGNORE INTO story_cluster_members (cluster_id, feed_item_id, is_primary) VALUES (${storyId}, ${cand.meta.fi.id}, 0);`,
      );
      linkedIds.add(cand.meta.fi.id);
      newLinks += 1;
      addedForStory += 1;
    }

    for (const fiId of modelHitIds) {
      if (initialCandidateIds.has(fiId)) continue;
      const m = itemById.get(fiId);
      if (!m || !m.host || baselineHosts.has(m.host)) continue;
      const overlap = modelKeyOverlap(storyModels, m.models);
      if (overlap.keys.length === 0) continue;
      const candidate = buildFollowUpCandidate(story, m.fi, storyModels, { strictTitle: false });
      if (!candidate) continue;
      followUpCandidates.push({
        ...candidate,
        matchedModels: overlap.labels.length > 0 ? overlap.labels : candidate.matchedModels,
        autoLinked: linkedIds.has(fiId) && candidate.autoLinked,
      });
    }

    const storyTests = testsByStory.get(storyId) ?? [];
    const independentInputs: IndependentTestEvidence[] = storyTests.map((test) => ({
      tester: test.tester,
      supports: test.supports,
      state: test.state,
      url: test.url,
    }));
    const grade = gradeEvidence(sourcesForGrade, story.evidence_status, {
      independentTests: independentInputs,
    });
    approvalStatements.push(...contradictionApprovalStatements(story, storyTests));
    const nextStatus = grade.status;
    distAfter[nextStatus] = (distAfter[nextStatus] ?? 0) + 1;
    const slug = String(story.slug ?? "");
    const changed = nextStatus !== story.evidence_status;
    const result: StoryGradeResult = {
      storyId,
      slug,
      title: story.title ?? "",
      previousStatus: story.evidence_status,
      updatedStatus: nextStatus,
      reason: grade.reason,
      changed,
      counts: grade.counts,
    };
    gradeResults.push(result);
    if (changed) {
      const change: GradeChange = {
        storyId,
        slug,
        title: story.title ?? "",
        previousStatus: story.evidence_status,
        updatedStatus: nextStatus,
        reason: grade.reason,
        counts: grade.counts,
      };
      gradeChanges.push(change);
      gradeStatements.push(...buildSharedGradeStatements(change));
    }
  }

  const nonGradeStatements = [...linkStatements, ...approvalStatements];
  const sqlStatements = options.includeGrades
    ? [...nonGradeStatements, ...gradeStatements]
    : [...nonGradeStatements];

  return {
    publishedStories: stories.length,
    feedItemsScanned: feedItems.length,
    newLinks,
    linkStatements,
    approvalStatements,
    gradeStatements,
    sqlStatements,
    followUpCandidates,
    gradeResults,
    gradeChanges,
    distributionAfter: distAfter,
  };
}

function markdownCell(value: string): string {
  return value.replaceAll("|", "\\|").replace(/\s*\n\s*/g, " ").trim();
}

export function renderReport(
  plan: CorroborationPlan,
  meta: { db?: string | null; snapshotDir?: string | null; applyGrades?: boolean },
): string {
  const transitions = new Map<string, number>();
  for (const result of plan.gradeResults) {
    const key = `${result.previousStatus} -> ${result.updatedStatus}`;
    transitions.set(key, (transitions.get(key) ?? 0) + 1);
  }
  const transitionRows = [...transitions.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, count]) => {
      const [oldStatus, newStatus] = key.split(" -> ");
      return `| ${oldStatus} | ${newStatus} | ${count} |`;
    });
  const lines: string[] = [
    "# Evidence grade dry run",
    "",
    `Policy: ${EVIDENCE_POLICY_VERSION}`,
    "",
    `- Published stories assessed: ${plan.publishedStories}`,
    `- Feed items scanned: ${plan.feedItemsScanned}`,
    `- Proposed new corroboration links: ${plan.newLinks}`,
    `- Follow-up candidates awaiting review: ${plan.followUpCandidates.filter((candidate) => !candidate.autoLinked).length}`,
    `- Grades that would change: ${plan.gradeChanges.length}`,
    `- Grade changes included in SQL: ${meta.applyGrades ? "yes" : "no"}`,
    meta.snapshotDir ? `- Source: snapshot directory ${meta.snapshotDir}` : `- Source: D1 database ${meta.db ?? ""}`,
    "",
    "## Grade changes (old -> new)",
    "",
    "| Old | New | Stories |",
    "| --- | --- | --- |",
    ...transitionRows,
    "",
    "## Stories",
    "",
    "| ID | Slug | Old | New | Reason |",
    "| --- | --- | --- | --- | --- |",
    ...plan.gradeResults
      .slice()
      .sort((left, right) => left.storyId - right.storyId)
      .map((result) => `| ${result.storyId} | ${markdownCell(result.slug)} | ${markdownCell(result.previousStatus)} | ${markdownCell(result.updatedStatus)} | ${markdownCell(result.reason)} |`),
    "",
  ];
  return lines.join("\n");
}

function argValue(args: string[], name: string): string | null {
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === name) return args[i + 1] ?? null;
    if (args[i].startsWith(`${name}=`)) return args[i].slice(name.length + 1);
  }
  return null;
}

function readJsonArray<T>(file: string): T[] {
  const parsed = JSON.parse(readFileSync(file, "utf8"));
  if (!Array.isArray(parsed)) throw new Error(`${file} must contain a JSON array`);
  return parsed as T[];
}

function readOptionalJsonArray<T>(file: string): T[] {
  try {
    return readJsonArray<T>(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return [];
    throw error;
  }
}

function loadSnapshot(dir: string): PlanCorroborationInput {
  const root = resolve(dir);
  const storyRows = readJsonArray<StoryRow>(join(root, "stories.json"));
  const stories = storyRows.filter((story) =>
    story.publication_status === "published" || Number(story.is_published) === 1 || story.is_published === true,
  );
  return {
    stories,
    feedItems: readJsonArray<FeedItemRow>(join(root, "feed_items.json")),
    sources: readJsonArray<SourceRow>(join(root, "sources.json")),
    members: readJsonArray<MemberRow>(join(root, "members.json")),
    reviews: readOptionalJsonArray<RelatedReviewRow>(join(root, "reviews.json")),
    independentTests: readOptionalJsonArray<IndependentTestRow>(join(root, "independent_tests.json")),
  };
}

function d1TableExists(db: string, table: string): boolean {
  try {
    const rows = queryD1<{ name: string }>(
      db,
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name = ${sqlStr(table)} LIMIT 1`,
    );
    return rows.length > 0;
  } catch {
    return false;
  }
}

function writeOutputFile(file: string, content: string): void {
  const target = resolve(file);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content, "utf8");
}

function main() {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const applyGrades = args.includes("--apply-grades");
  const snapshotDir = argValue(args, "--snapshot-dir");
  const reportPath = argValue(args, "--report");
  const sqlOutPath = argValue(args, "--sql-out");
  const dbIdx = args.indexOf("--db");
  const db = argValue(args, "--db") ?? (dbIdx >= 0 && args[dbIdx + 1] ? args[dbIdx + 1] : "trace-manifest-db");

  if (snapshotDir && apply) {
    throw new Error("--snapshot-dir reads local JSON only and refuses --apply");
  }

  let input: PlanCorroborationInput;
  if (snapshotDir) {
    input = loadSnapshot(snapshotDir);
  } else {
    const stories = queryD1<StoryRow>(
      db,
      `SELECT id, slug, title, canonical_url, summary, source_class, evidence_status, published_at, created_at
         FROM story_clusters
        WHERE publication_status = 'published' OR is_published = 1`,
    );
    const feedItems = queryD1<FeedItemRow>(
      db,
      `SELECT id, source_id, url, title, summary, published_at, fetched_at FROM feed_items`,
    );
    const sources = queryD1<SourceRow>(db, `SELECT id, name, url, tier, treatment FROM sources`);
    const members = queryD1<MemberRow>(db, `SELECT cluster_id, feed_item_id FROM story_cluster_members`);
    const reviews = d1TableExists(db, "story_related_item_reviews")
      ? queryD1<RelatedReviewRow>(
        db,
        `SELECT source_story_id, target_story_id, target_feed_item_id, action, state FROM story_related_item_reviews`,
      )
      : [];
    const independentTests = d1TableExists(db, "story_independent_tests")
      ? queryD1<IndependentTestRow>(
        db,
        `SELECT id, story_id, feed_item_id, url, tester, hardware, settings, result, claim_tested, supports, state, reviewed_by, reviewed_at FROM story_independent_tests`,
      )
      : [];
    input = { stories, feedItems, sources, members, reviews, independentTests };
  }

  const plan = planCorroboration(input, { includeGrades: applyGrades });
  const selection = selectApplyStatements(plan, { applyGrades });
  const sqlStatements = selection.sqlStatements;

  const summary = {
    mode: apply ? "apply" : "dry-run",
    db: snapshotDir ? null : db,
    snapshotDir: snapshotDir ? resolve(snapshotDir) : null,
    publishedStories: plan.publishedStories,
    feedItemsScanned: plan.feedItemsScanned,
    newCorroborationLinks: plan.newLinks,
    followUpCandidates: plan.followUpCandidates.length,
    reviewCandidates: plan.followUpCandidates.filter((candidate) => !candidate.autoLinked).length,
    approvalReviewItems: plan.approvalStatements.length,
    gradeChanges: plan.gradeChanges.length,
    upgradedStories: plan.gradeChanges.length,
    gradesWouldChange: plan.gradeChanges.length,
    applyGrades: selection.applyGrades,
    autoGradesRefused: selection.refused,
    gradeChangesApplied: apply && selection.applyGrades ? plan.gradeChanges.length : 0,
    linkSqlStatements: plan.linkStatements.length,
    gradeSqlStatements: selection.applyGrades ? plan.gradeStatements.length : 0,
    distributionAfter: plan.distributionAfter,
    sqlStatements: sqlStatements.length,
  };

  if (reportPath) {
    writeOutputFile(reportPath, renderReport(plan, {
      db: snapshotDir ? null : db,
      snapshotDir: snapshotDir ? resolve(snapshotDir) : null,
      applyGrades: selection.applyGrades,
    }));
  }

  if (sqlOutPath) {
    writeOutputFile(sqlOutPath, sqlStatements.length > 0 ? `${sqlStatements.join("\n")}\n` : "");
  }

  if (apply && sqlStatements.length > 0) {
    const dir = mkdtempSync(join(tmpdir(), "trace-corroborate-"));
    try {
      const file = join(dir, "corroborate.sql");
      writeFileSync(file, sqlStatements.join("\n") + "\n", "utf8");
      execFileSync(
        "npx",
        ["wrangler", "d1", "execute", db, "--remote", `--file=${file}`],
        { cwd: REPO_ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] },
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  console.log(JSON.stringify(summary, null, 2));
  if (selection.refused) {
    console.error(selection.message);
    process.exitCode = 1;
  }
}

const isMain = Boolean(process.argv[1]) && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
