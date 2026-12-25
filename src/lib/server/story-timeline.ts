/**
 * Public story timeline and the publisher review service for living evidence.
 *
 * Timeline entries are built only from existing rows. Dates are never
 * invented: a row without a known date is labelled "date not recorded".
 */
import {
  PRESERVED_EVIDENCE_STATUSES,
  buildGradeStatements,
  classifySource,
  displayOrganisationName,
  gradeEvidence,
  hostOf,
  sqlQuote,
} from "./evidence-grade";
import type { SourceClassification } from "./evidence-grade";
import {
  buildFollowUpCandidate,
  extractModelNames,
  modelKeyOverlap,
  parseFollowUpDate,
  sameOrganisation,
  type FollowUpCandidate,
} from "../../../local/acquisition/story-followups";

// Re-exported so the public page and tests share one classification path.
export { buildFollowUpCandidate, extractModelNames, modelKeyOverlap } from "../../../local/acquisition/story-followups";
export type { FollowUpCandidate } from "../../../local/acquisition/story-followups";

export interface TimelineStoryInput {
  id: number;
  title?: string | null;
  canonical_url?: string | null;
  published_at?: string | null;
  created_at?: string | null;
}

export interface TimelineSourceInput {
  feedItemId?: number;
  url: string;
  title?: string | null;
  sourceName?: string | null;
  publishedAt?: string | null;
  isPrimary?: boolean | number;
}

export interface TimelineTestInput {
  id?: number;
  url: string;
  tester: string;
  hardware: string;
  settings: string;
  result: string;
  claim_tested: string;
  supports: string;
  state: string;
  reviewed_at?: string | null;
  created_at?: string | null;
}

export interface TimelineCorrectionInput {
  id?: number;
  correction_type: string;
  previous_evidence_status?: string | null;
  updated_evidence_status?: string | null;
  reason: string;
  corrected_at?: string | null;
}

export interface TimelineRelationshipInput {
  relationship: string;
  direction: "outgoing" | "incoming";
  otherStoryId: number;
  otherSlug?: string | null;
  otherTitle?: string | null;
  otherPublicationStatus?: string | null;
  reviewedAt?: string | null;
  reviewed_at?: string | null;
  createdAt?: string | null;
  created_at?: string | null;
}

export interface StoryTimelineInput {
  story: TimelineStoryInput;
  sources: TimelineSourceInput[];
  tests: TimelineTestInput[];
  corrections: TimelineCorrectionInput[];
  relationships: TimelineRelationshipInput[];
}

export interface TimelineLink {
  href: string;
  label: string;
  external: boolean;
}

export interface TimelineEntry {
  kind: "published" | "source_added" | "independent_test" | "grade_change" | "follow_up_story";
  date: string | null;
  dateNote?: string;
  text: string;
  links: TimelineLink[];
}

export interface StoryTimeline {
  entries: TimelineEntry[];
  hasIndependentTest: boolean;
  caveat: string | null;
  shouldRender: boolean;
}

export const TIMELINE_NO_DATE = "date not recorded";
export const TIMELINE_TEST_CAVEAT =
  "An independent test covers only the claim it names, not every claim in this story; the story grade reflects all the evidence on record.";

const SAFE_SLUG = /^[a-z0-9][a-z0-9-]*$/;

export function safeHttpUrl(value: string | null | undefined): string | null {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    if (parsed.username || parsed.password) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

export function formatTimelineDate(raw: string | null | undefined): string {
  if (!raw) return TIMELINE_NO_DATE;
  const parsed = new Date(raw);
  if (!Number.isFinite(parsed.getTime())) return TIMELINE_NO_DATE;
  return parsed.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
}

function statusWords(status: string): string {
  const words = status.replace(/_/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "unknown";
}

function roleForSource(storyUrl: string | null | undefined, url: string): "own" | "independent" | "company" | "secondary" {
  const classification = classifySource(url, {
    canonicalHost: hostOf(storyUrl),
    canonicalUrl: storyUrl ?? null,
  });
  if (classification.role === "independent") return "independent";
  // "Own material" means the organisation behind this story, not any company.
  if (storyUrl && sameOrganisation(storyUrl, url)) return "own";
  if (classification.role === "claimant") return "company";
  return "secondary";
}

function dateSortKey(raw: string | null | undefined): number | null {
  const parsed = parseFollowUpDate(raw ?? null);
  return parsed ?? null;
}

export function buildStoryTimeline(input: StoryTimelineInput): StoryTimeline {
  const entries: TimelineEntry[] = [];
  const story = input.story;

  entries.push({
    kind: "published",
    date: story.published_at ?? null,
    text: "Story published.",
    links: [],
  });

  const sourceGroups = new Map<string, { entry: TimelineEntry; count: number }>();
  for (const source of input.sources) {
    // The primary source is part of publication itself, not a later addition.
    if (source.isPrimary === true || Number(source.isPrimary) === 1) continue;
    const url = safeHttpUrl(source.url);
    if (!url) continue;
    const classification = classifySource(url, {
      canonicalHost: hostOf(story.canonical_url),
      canonicalUrl: story.canonical_url ?? null,
    });
    const organisation = displayOrganisationName(classification.organisation);
    const role = roleForSource(story.canonical_url, url);
    const roleLabel = role === "own" ? "own material" : role === "independent" ? "independent" : role === "company" ? "company or project source" : "secondary or community source";
    const label = (source.sourceName || source.title || "Source").trim() || "Source";
    // Several items from one organisation on one day are a single entry.
    const day = formatTimelineDate(source.publishedAt);
    const groupKey = `${organisation}|${role}|${day}`;
    const group = sourceGroups.get(groupKey);
    if (group) {
      group.count += 1;
      group.entry.text = `Sources on record: ${organisation}, ${group.count} items (${roleLabel}).`;
      continue;
    }
    const entry: TimelineEntry = {
      kind: "source_added",
      date: source.publishedAt ?? null,
      dateNote: "source's date",
      text: `Source on record: ${organisation} (${roleLabel}).`,
      links: [{ href: url, label, external: true }],
    };
    sourceGroups.set(groupKey, { entry, count: 1 });
    entries.push(entry);
  }

  let hasIndependentTest = false;
  for (const test of input.tests) {
    if (test.state !== "accepted") continue;
    hasIndependentTest = true;
    const url = safeHttpUrl(test.url);
    const claim = String(test.claim_tested ?? "").trim() || "the claim it names";
    const supportLabel = test.supports === "supports"
      ? "supports this claim"
      : test.supports === "contradicts"
        ? "contradicts this claim"
        : "has mixed results for this claim";
    entries.push({
      kind: "independent_test",
      date: test.reviewed_at ?? test.created_at ?? null,
      text: `Independent test by ${String(test.tester ?? "").trim() || "an independent tester"} of the claim "${claim}": hardware ${String(test.hardware ?? "").trim()}; settings ${String(test.settings ?? "").trim()}; result ${String(test.result ?? "").trim()} (${supportLabel}).`,
      links: url ? [{ href: url, label: "View test", external: true }] : [],
    });
  }

  for (const correction of input.corrections) {
    const isGradeChange = correction.correction_type === "rating_change"
      || Boolean(correction.previous_evidence_status && correction.updated_evidence_status);
    if (!isGradeChange) continue;
    const from = correction.previous_evidence_status || "unknown";
    const to = correction.updated_evidence_status || "unknown";
    entries.push({
      kind: "grade_change",
      date: correction.corrected_at ?? null,
      text: `Evidence grade changed from ${statusWords(from)} to ${statusWords(to)}: ${String(correction.reason ?? "").trim()}`,
      links: [],
    });
  }

  for (const relationship of input.relationships) {
    if (relationship.relationship !== "follow_up_to" && relationship.relationship !== "updates") continue;
    if (relationship.otherPublicationStatus && relationship.otherPublicationStatus !== "published") continue;
    const slug = String(relationship.otherSlug ?? "");
    const href = SAFE_SLUG.test(slug) && slug.length <= 100 ? `/stories/${slug}` : null;
    const title = String(relationship.otherTitle ?? "").trim() || `Story #${relationship.otherStoryId}`;
    const label = relationship.direction === "incoming" ? "Follow-up story" : "Follow-up to";
    entries.push({
      kind: "follow_up_story",
      date: relationship.reviewed_at ?? relationship.reviewedAt ?? null,
      text: `${label}: ${title}.`,
      links: href ? [{ href, label: title, external: false }] : [],
    });
  }

  const order = new Map<TimelineEntry, number>();
  entries.forEach((entry, index) => order.set(entry, index));
  entries.sort((left, right) => {
    const leftMs = dateSortKey(left.date);
    const rightMs = dateSortKey(right.date);
    if (leftMs === null && rightMs === null) return (order.get(left) ?? 0) - (order.get(right) ?? 0);
    if (leftMs === null) return 1;
    if (rightMs === null) return -1;
    if (leftMs !== rightMs) return leftMs - rightMs;
    return (order.get(left) ?? 0) - (order.get(right) ?? 0);
  });

  return {
    entries,
    hasIndependentTest,
    caveat: hasIndependentTest ? TIMELINE_TEST_CAVEAT : null,
    shouldRender: entries.length > 1,
  };
}

export async function hasTable(db: D1Database, table: string): Promise<boolean> {
  if (!/^[a-z0-9_]+$/i.test(table)) return false;
  const row = await db.prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1")
    .bind(table)
    .first<{ present: number }>();
  return Boolean(row?.present);
}

export async function loadStoryTimeline(db: D1Database, storyId: number): Promise<StoryTimeline> {
  const story = await db.prepare(
    "SELECT id, title, canonical_url, published_at, created_at FROM story_clusters WHERE id = ?",
  ).bind(storyId).first<{
    id: number; title: string | null; canonical_url: string | null;
    published_at: string | null; created_at: string | null;
  }>();
  if (!story) {
    return { entries: [], hasIndependentTest: false, caveat: null, shouldRender: false };
  }

  let sources: TimelineSourceInput[] = [];
  try {
    const rows = await db.prepare(`
      SELECT member.feed_item_id, member.is_primary, item.url, item.title, item.published_at, source.name AS source_name
      FROM story_cluster_members member
      JOIN feed_items item ON item.id = member.feed_item_id
      LEFT JOIN sources source ON source.id = item.source_id
      WHERE member.cluster_id = ?
      ORDER BY member.is_primary DESC, item.id ASC
      LIMIT 100
    `).bind(storyId).all<{
      feed_item_id: number; is_primary: number | boolean; url: string; title: string | null;
      published_at: string | null; source_name: string | null;
    }>();
    sources = (rows.results ?? []).map((row) => ({
      feedItemId: Number(row.feed_item_id),
      url: row.url,
      title: row.title,
      sourceName: row.source_name,
      publishedAt: row.published_at,
      isPrimary: Boolean(row.is_primary),
    }));
  } catch {
    sources = [];
  }

  let tests: TimelineTestInput[] = [];
  try {
    if (await hasTable(db, "story_independent_tests")) {
      const rows = await db.prepare(`
        SELECT id, url, tester, hardware, settings, result, claim_tested, supports, state, reviewed_at, created_at
        FROM story_independent_tests
        WHERE story_id = ? AND state = 'accepted'
        ORDER BY COALESCE(reviewed_at, created_at) ASC, id ASC
        LIMIT 100
      `).bind(storyId).all<TimelineTestInput>();
      tests = rows.results ?? [];
    }
  } catch {
    tests = [];
  }

  let corrections: TimelineCorrectionInput[] = [];
  try {
    const rows = await db.prepare(`
      SELECT id, correction_type, previous_evidence_status, updated_evidence_status, reason, corrected_at
      FROM corrections
      WHERE cluster_id = ? AND published = 1
      ORDER BY corrected_at ASC, id ASC
      LIMIT 100
    `).bind(storyId).all<TimelineCorrectionInput>();
    corrections = rows.results ?? [];
  } catch {
    corrections = [];
  }

  let relationships: TimelineRelationshipInput[] = [];
  try {
    const rows = await db.prepare(`
      SELECT relation.relationship,
             CASE WHEN relation.source_story_id = ? THEN 'outgoing' ELSE 'incoming' END AS direction,
             other.id AS other_story_id, other.slug AS other_slug, other.title AS other_title,
             other.publication_status AS other_publication_status,
             relation.reviewed_at, relation.created_at
      FROM story_relationships relation
      JOIN story_clusters other
        ON other.id = CASE WHEN relation.source_story_id = ? THEN relation.target_story_id ELSE relation.source_story_id END
      WHERE (relation.source_story_id = ? OR relation.target_story_id = ?)
        AND relation.relationship IN ('follow_up_to','updates')
        AND relation.reviewed_at IS NOT NULL
      ORDER BY relation.reviewed_at ASC, relation.id ASC
      LIMIT 50
    `).bind(storyId, storyId, storyId, storyId).all<{
      relationship: string; direction: "outgoing" | "incoming"; other_story_id: number;
      other_slug: string | null; other_title: string | null; other_publication_status: string | null;
      reviewed_at: string | null; created_at: string | null;
    }>();
    relationships = (rows.results ?? []).map((row) => ({
      relationship: row.relationship,
      direction: row.direction,
      otherStoryId: Number(row.other_story_id),
      otherSlug: row.other_slug,
      otherTitle: row.other_title,
      otherPublicationStatus: row.other_publication_status,
      reviewed_at: row.reviewed_at,
      created_at: row.created_at,
    }));
  } catch {
    relationships = [];
  }

  return buildStoryTimeline({
    story,
    sources,
    tests,
    corrections,
    relationships,
  });
}

// ============================================================
// Publisher review helpers for /admin/evidence
// ============================================================

export class EvidenceReviewError extends Error {}

type PageOperator = { email: string; role: string };

function requirePublisher(operator: PageOperator | undefined | null): { email: string; role: "publisher" } {
  if (operator?.role !== "publisher" || !operator.email) {
    throw new EvidenceReviewError("Publisher access is required.");
  }
  return { email: operator.email, role: "publisher" };
}

function auditStatement(
  db: D1Database,
  operator: { email: string; role: string },
  entry: { action: string; targetType: string; targetId: string; detailCode?: string | null },
): D1PreparedStatement {
  const requestId = crypto.randomUUID();
  return db.prepare(`
    INSERT INTO admin_audit_log
      (event_id, operator_email, operator_role, action, target_type, target_id, request_id, outcome, detail_code)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'succeeded', ?)
  `).bind(
    `${requestId}:succeeded`,
    operator.email,
    operator.role,
    entry.action,
    entry.targetType,
    entry.targetId,
    requestId,
    entry.detailCode ?? null,
  );
}

export interface EvidenceReviewData {
  pendingCandidates: FollowUpCandidate[];
  pendingTests: Array<TimelineTestInput & { story_id: number; story_title: string | null }>;
  pendingDisputes: Array<{ id: string; target_id: string; previous_status: string | null; proposed_status: string; reason: string; requested_at: string }>;
  storyTitles: Map<number, string>;
}

const EVIDENCE_FALSE_LINKS = new Set(["2840:6923"]);

export async function loadEvidenceReviewData(db: D1Database): Promise<EvidenceReviewData> {
  const storyRows = (await db.prepare(`
    SELECT id, slug, title, canonical_url, summary, source_class, evidence_status, published_at, created_at
    FROM story_clusters
    WHERE publication_status = 'published' OR is_published = 1
    ORDER BY COALESCE(published_at, created_at) DESC, id DESC
    LIMIT 500
  `).all<{
    id: number; slug: string | null; title: string; canonical_url: string | null; summary: string | null;
    source_class: string | null; evidence_status: string; published_at: string | null; created_at: string | null;
  }>()).results ?? [];
  const itemRows = (await db.prepare(`
    SELECT id, source_id, url, title, summary, published_at, fetched_at
    FROM feed_items
    ORDER BY id DESC
    LIMIT 12000
  `).all<{
    id: number; source_id: number; url: string; title: string; summary: string | null;
    published_at: string | null; fetched_at: string | null;
  }>()).results ?? [];
  const memberRows = (await db.prepare("SELECT cluster_id, feed_item_id FROM story_cluster_members")
    .all<{ cluster_id: number; feed_item_id: number }>()).results ?? [];

  let reviews: Array<{ source_story_id: number; target_story_id: number | null; target_feed_item_id: number | null; action: string; state: string }> = [];
  try {
    if (await hasTable(db, "story_related_item_reviews")) {
      reviews = (await db.prepare(
        "SELECT source_story_id, target_story_id, target_feed_item_id, action, state FROM story_related_item_reviews",
      ).all<{ source_story_id: number; target_story_id: number | null; target_feed_item_id: number | null; action: string; state: string }>()).results ?? [];
    }
  } catch {
    reviews = [];
  }

  const rejectedPairs = new Set<string>();
  const resolvedPairs = new Set<string>();
  for (const review of reviews) {
    if (review.target_feed_item_id === null || review.target_feed_item_id === undefined) continue;
    const key = `${Number(review.source_story_id)}:${Number(review.target_feed_item_id)}`;
    if (review.state === "rejected") rejectedPairs.add(key);
    else if (review.action === "attach_evidence" || review.action === "follow_up") resolvedPairs.add(key);
  }
  const isSuppressed = (storyId: number, itemId: number) =>
    EVIDENCE_FALSE_LINKS.has(`${storyId}:${itemId}`) || rejectedPairs.has(`${storyId}:${itemId}`);
  const isResolved = (storyId: number, itemId: number) => resolvedPairs.has(`${storyId}:${itemId}`);

  const membersByStory = new Map<number, Set<number>>();
  for (const member of memberRows) {
    const storyId = Number(member.cluster_id);
    const itemId = Number(member.feed_item_id);
    if (isSuppressed(storyId, itemId)) continue;
    if (!membersByStory.has(storyId)) membersByStory.set(storyId, new Set());
    membersByStory.get(storyId)!.add(itemId);
  }

  const items = itemRows.map((item) => ({
    item,
    host: hostOf(item.url),
    dateMs: parseFollowUpDate(item.published_at),
    models: extractModelNames(item.title ?? "", item.url),
  }));
  const byModel = new Map<string, typeof items>();
  for (const item of items) {
    for (const model of item.models) {
      if (!byModel.has(model.key)) byModel.set(model.key, []);
      byModel.get(model.key)!.push(item);
    }
  }
  const itemById = new Map(items.map((entry) => [entry.item.id, entry]));

  const pendingCandidates: FollowUpCandidate[] = [];
  const seenCandidate = new Set<string>();
  for (const story of storyRows) {
    const storyId = Number(story.id);
    const existingIds = membersByStory.get(storyId) ?? new Set<number>();
    const storyDateMs = parseFollowUpDate(story.published_at ?? story.created_at);
    const storyModels = extractModelNames(`${story.title ?? ""}\n${story.summary ?? ""}`, story.canonical_url);
    if (storyModels.length === 0) continue;
    const baselineHosts = new Set<string>();
    if (story.canonical_url) baselineHosts.add(hostOf(story.canonical_url));
    for (const itemId of existingIds) {
      const match = itemById.get(itemId);
      if (match?.host) baselineHosts.add(match.host);
    }
    const hitIds = new Set<number>();
    for (const storyModel of storyModels) {
      for (const match of byModel.get(storyModel.key) ?? []) {
        if (match.item.url === story.canonical_url) continue;
        if (existingIds.has(match.item.id)) continue;
        if (isSuppressed(storyId, match.item.id) || isResolved(storyId, match.item.id)) continue;
        hitIds.add(match.item.id);
      }
    }
    for (const itemId of hitIds) {
      const match = itemById.get(itemId);
      if (!match || !match.host || baselineHosts.has(match.host)) continue;
      const overlap = modelKeyOverlap(storyModels, match.models);
      if (overlap.keys.length === 0) continue;
      const candidate = buildFollowUpCandidate(
        {
          id: storyId,
          title: story.title,
          summary: story.summary,
          canonical_url: story.canonical_url,
          published_at: story.published_at,
          created_at: story.created_at,
          slug: story.slug,
          source_class: story.source_class,
          evidence_status: story.evidence_status,
        },
        match.item,
        storyModels,
        { strictTitle: false },
      );
      if (!candidate || candidate.autoLinked) continue;
      const key = `${storyId}:${itemId}`;
      if (seenCandidate.has(key)) continue;
      seenCandidate.add(key);
      pendingCandidates.push({
        ...candidate,
        matchedModels: overlap.labels.length > 0 ? overlap.labels : candidate.matchedModels,
      });
    }
  }

  let pendingTests: EvidenceReviewData["pendingTests"] = [];
  try {
    if (await hasTable(db, "story_independent_tests")) {
      const rows = (await db.prepare(`
        SELECT test.id, test.story_id, test.url, test.tester, test.hardware, test.settings,
               test.result, test.claim_tested, test.supports, test.state, test.reviewed_at,
               test.created_at, story.title AS story_title
        FROM story_independent_tests test
        LEFT JOIN story_clusters story ON story.id = test.story_id
        WHERE test.state = 'pending'
        ORDER BY test.created_at ASC, test.id ASC
        LIMIT 100
      `).all<TimelineTestInput & { story_id: number; story_title: string | null }>()).results ?? [];
      pendingTests = rows;
    }
  } catch {
    pendingTests = [];
  }

  let pendingDisputes: EvidenceReviewData["pendingDisputes"] = [];
  try {
    if (await hasTable(db, "evidence_change_approvals")) {
      pendingDisputes = (await db.prepare(`
        SELECT id, target_id, previous_status, proposed_status, reason, requested_at
        FROM evidence_change_approvals
        WHERE change_kind = 'status_change' AND target_type = 'story_cluster'
          AND proposed_status = 'disputed' AND state = 'pending'
        ORDER BY requested_at ASC
        LIMIT 100
      `).all<{ id: string; target_id: string; previous_status: string | null; proposed_status: string; reason: string; requested_at: string }>()).results ?? [];
    }
  } catch {
    pendingDisputes = [];
  }

  const storyTitles = new Map(storyRows.map((story) => [Number(story.id), story.title]));
  return { pendingCandidates, pendingTests, pendingDisputes, storyTitles };
}

export interface StoryGradeSnapshot {
  status: string;
  canonicalUrl: string | null;
  memberUrls: string[];
  tests: Array<{ tester: string; supports: string; state: string; url: string }>;
}

async function loadStoryGradeSnapshot(db: D1Database, storyId: number): Promise<StoryGradeSnapshot | null> {
  const story = await db.prepare(
    "SELECT id, canonical_url, evidence_status FROM story_clusters WHERE id = ?",
  ).bind(storyId).first<{ id: number; canonical_url: string | null; evidence_status: string }>();
  if (!story) return null;
  const memberRows = (await db.prepare(`
    SELECT item.url FROM story_cluster_members member
    JOIN feed_items item ON item.id = member.feed_item_id
    WHERE member.cluster_id = ?
  `).bind(storyId).all<{ url: string }>()).results ?? [];
  let tests: StoryGradeSnapshot["tests"] = [];
  try {
    if (await hasTable(db, "story_independent_tests")) {
      tests = (await db.prepare(
        "SELECT tester, supports, state, url FROM story_independent_tests WHERE story_id = ?",
      ).bind(storyId).all<{ tester: string; supports: string; state: string; url: string }>()).results ?? [];
    }
  } catch {
    tests = [];
  }
  return {
    status: story.evidence_status,
    canonicalUrl: story.canonical_url,
    memberUrls: memberRows.map((row) => row.url),
    tests,
  };
}

function gradeForSnapshot(
  snapshot: StoryGradeSnapshot,
  extras: { memberUrl?: string; test?: { tester: string; supports: string; state: string; url: string } } = {},
) {
  const canonicalHost = hostOf(snapshot.canonicalUrl);
  const sources: SourceClassification[] = [];
  if (snapshot.canonicalUrl) {
    sources.push(classifySource(snapshot.canonicalUrl, { isCanonical: true, canonicalHost }));
  }
  const urls = [...snapshot.memberUrls];
  if (extras.memberUrl && !urls.includes(extras.memberUrl)) urls.push(extras.memberUrl);
  for (const url of urls) {
    sources.push(classifySource(url, {
      canonicalHost,
      canonicalUrl: snapshot.canonicalUrl,
    }));
  }
  const tests = [...snapshot.tests];
  if (extras.test) {
    const existingIndex = tests.findIndex((test) => test.url === extras.test!.url);
    if (existingIndex >= 0) tests[existingIndex] = extras.test;
    else tests.push(extras.test);
  }
  return gradeEvidence(sources, snapshot.status, { independentTests: tests });
}

function stableNumericHash(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function disputeApprovalStatement(
  storyId: number,
  previousStatus: string,
  payload: { url: string; tester: string; claimTested: string },
): string {
  const key = `independent_test_contradicts:${storyId}:${payload.url}`;
  const id = `itc-${storyId}-${stableNumericHash(key)}`;
  const reason = `An accepted independent test by ${payload.tester || "an independent tester"} contradicts the tested claim: ${payload.claimTested || "the story claim"}. Reviewer decision required before any grade change.`;
  const body = JSON.stringify({ testUrl: payload.url, tester: payload.tester, claimTested: payload.claimTested, supports: "contradicts" });
  return `INSERT OR IGNORE INTO evidence_change_approvals (id, change_kind, target_type, target_id, previous_status, proposed_status, state, requested_by, reason, payload_json, idempotency_key) VALUES (${sqlQuote(id)}, 'status_change', 'story_cluster', ${sqlQuote(String(storyId))}, ${sqlQuote(previousStatus)}, 'disputed', 'pending', 'independent-test-review', ${sqlQuote(reason)}, ${sqlQuote(body)}, ${sqlQuote(key)});`;
}

function gradeChangeSql(storyId: number, previousStatus: string, nextStatus: string, reason: string): string[] {
  if (nextStatus === previousStatus) return [];
  return buildGradeStatements({ storyId, previousStatus, updatedStatus: nextStatus, reason });
}

export type FollowUpReviewAction = "attach" | "independent_test" | "follow_up" | "reject";

export interface ReviewFollowUpInput {
  storyId: number;
  feedItemId: number;
  action: FollowUpReviewAction;
  url?: string | null;
  tester?: string | null;
  hardware?: string | null;
  settings?: string | null;
  result?: string | null;
  claimTested?: string | null;
  supports?: string | null;
  targetStoryId?: number | null;
  explanation?: string | null;
}

export interface ReviewFollowUpResult {
  action: FollowUpReviewAction;
  reviewId: string;
  targetStoryId: number | null;
  gradeChanged: boolean;
  approvalRaised: boolean;
}

function cleanText(value: unknown, max = 4000): string {
  return String(value ?? "").trim().slice(0, max);
}

export async function reviewFollowUpCandidate(
  db: D1Database,
  actor: PageOperator | undefined | null,
  input: ReviewFollowUpInput,
): Promise<ReviewFollowUpResult> {
  const operator = requirePublisher(actor);
  const storyId = Number(input.storyId);
  const feedItemId = Number(input.feedItemId);
  if (!Number.isInteger(storyId) || storyId < 1 || !Number.isInteger(feedItemId) || feedItemId < 1) {
    throw new EvidenceReviewError("Choose a story and a source item.");
  }
  const action = input.action;
  if (!["attach", "independent_test", "follow_up", "reject"].includes(action)) {
    throw new EvidenceReviewError("Unknown review action.");
  }
  const story = await db.prepare("SELECT id, canonical_url, evidence_status FROM story_clusters WHERE id = ?")
    .bind(storyId).first<{ id: number; canonical_url: string | null; evidence_status: string }>();
  if (!story) throw new EvidenceReviewError("That story no longer exists.");
  const item = await db.prepare("SELECT id, url, title FROM feed_items WHERE id = ?")
    .bind(feedItemId).first<{ id: number; url: string; title: string }>();
  if (!item) throw new EvidenceReviewError("That source item no longer exists.");
  const explanation = cleanText(input.explanation, 2000) || null;
  const reviewId = crypto.randomUUID();
  const statements: D1PreparedStatement[] = [];
  let gradeChanged = false;
  let approvalRaised = false;
  let targetStoryId: number | null = null;
  let auditAction = "";

  if (action === "independent_test") {
    if (!(await hasTable(db, "story_independent_tests"))) {
      throw new EvidenceReviewError("Independent tests need the database migration before they can be recorded.");
    }
    const url = safeHttpUrl(input.url ?? item.url);
    const tester = cleanText(input.tester, 200);
    const hardware = cleanText(input.hardware, 1000);
    const settings = cleanText(input.settings, 1000);
    const result = cleanText(input.result, 1000);
    const claimTested = cleanText(input.claimTested, 1000);
    const supports = cleanText(input.supports, 20);
    if (!url) throw new EvidenceReviewError("A valid http(s) test URL is required.");
    if (!tester) throw new EvidenceReviewError("The tester is required.");
    if (!hardware || !settings || !result) {
      throw new EvidenceReviewError("Hardware, settings and result are required for an independent test.");
    }
    if (!claimTested) throw new EvidenceReviewError("State which claim the test covers.");
    if (!["supports", "contradicts", "mixed"].includes(supports)) {
      throw new EvidenceReviewError("Choose whether the test supports, contradicts or has mixed results for the claim.");
    }
    // A mixed or contradicting result is shown on the timeline but never counts as a supporting source.
    if (supports === "supports") {
      statements.push(db.prepare(
        "INSERT OR IGNORE INTO story_cluster_members (cluster_id, feed_item_id, is_primary) VALUES (?, ?, 0)",
      ).bind(storyId, feedItemId));
    }
    statements.push(db.prepare(`
      INSERT INTO story_independent_tests
        (story_id, feed_item_id, url, tester, hardware, settings, result, claim_tested, supports, state, reviewed_by, reviewed_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'accepted', ?, datetime('now'), datetime('now'))
      ON CONFLICT(story_id, url) DO UPDATE SET
        feed_item_id = excluded.feed_item_id,
        tester = excluded.tester,
        hardware = excluded.hardware,
        settings = excluded.settings,
        result = excluded.result,
        claim_tested = excluded.claim_tested,
        supports = excluded.supports,
        state = 'accepted',
        reviewed_by = excluded.reviewed_by,
        reviewed_at = datetime('now'),
        updated_at = datetime('now')
    `).bind(storyId, feedItemId, url, tester, hardware, settings, result, claimTested, supports, operator.email));
    statements.push(db.prepare(`
      INSERT OR IGNORE INTO story_related_item_reviews
        (id, source_story_id, target_story_id, target_feed_item_id, action, state, explanation, confidence, reviewed_by, reviewed_at)
      VALUES (?, ?, NULL, ?, 'attach_evidence', 'accepted', ?, 1, ?, datetime('now'))
    `).bind(reviewId, storyId, feedItemId, explanation ?? `Independent test: ${claimTested}`, operator.email));

    const snapshot = await loadStoryGradeSnapshot(db, storyId);
    if (snapshot) {
      if (supports === "contradicts") {
        if (!PRESERVED_EVIDENCE_STATUSES.has(snapshot.status) && await hasTable(db, "evidence_change_approvals")) {
          statements.push(db.prepare(disputeApprovalStatement(storyId, snapshot.status, {
            url, tester, claimTested,
          })));
          approvalRaised = true;
        }
      } else if (supports === "supports") {
        const grade = gradeForSnapshot(snapshot, {
          memberUrl: item.url,
          test: { tester, supports, state: "accepted", url },
        });
        const sql = gradeChangeSql(storyId, snapshot.status, grade.status, grade.reason);
        if (sql.length > 0) {
          for (const statement of sql) statements.push(db.prepare(statement));
          gradeChanged = true;
        }
      }
    }
    auditAction = "record_independent_test";
  } else if (action === "attach") {
    statements.push(db.prepare(
      "INSERT OR IGNORE INTO story_cluster_members (cluster_id, feed_item_id, is_primary) VALUES (?, ?, 0)",
    ).bind(storyId, feedItemId));
    statements.push(db.prepare(`
      INSERT OR IGNORE INTO story_related_item_reviews
        (id, source_story_id, target_story_id, target_feed_item_id, action, state, explanation, confidence, reviewed_by, reviewed_at)
      VALUES (?, ?, NULL, ?, 'attach_evidence', 'accepted', ?, 1, ?, datetime('now'))
    `).bind(reviewId, storyId, feedItemId, explanation, operator.email));
    const snapshot = await loadStoryGradeSnapshot(db, storyId);
    if (snapshot) {
      const grade = gradeForSnapshot(snapshot, { memberUrl: item.url });
      const sql = gradeChangeSql(storyId, snapshot.status, grade.status, grade.reason);
      if (sql.length > 0) {
        for (const statement of sql) statements.push(db.prepare(statement));
        gradeChanged = true;
      }
    }
    auditAction = "attach_evidence";
  } else if (action === "follow_up") {
    const requestedTarget = Number(input.targetStoryId);
    if (Number.isInteger(requestedTarget) && requestedTarget > 0 && requestedTarget !== storyId) {
      const target = await db.prepare("SELECT id FROM story_clusters WHERE id = ?").bind(requestedTarget).first<{ id: number }>();
      if (!target) throw new EvidenceReviewError("The follow-up story does not exist.");
      targetStoryId = requestedTarget;
    } else {
      const target = await db.prepare(`
        SELECT member.cluster_id AS id
        FROM story_cluster_members member
        JOIN story_clusters cluster ON cluster.id = member.cluster_id
        WHERE member.feed_item_id = ? AND member.cluster_id <> ?
        ORDER BY CASE WHEN cluster.publication_status = 'published' THEN 0 ELSE 1 END, member.cluster_id ASC
        LIMIT 1
      `).bind(feedItemId, storyId).first<{ id: number }>();
      targetStoryId = target ? Number(target.id) : null;
    }
    statements.push(db.prepare(`
      INSERT OR IGNORE INTO story_related_item_reviews
        (id, source_story_id, target_story_id, target_feed_item_id, action, state, explanation, confidence, reviewed_by, reviewed_at)
      VALUES (?, ?, NULL, ?, 'follow_up', 'accepted', ?, 1, ?, datetime('now'))
    `).bind(reviewId, storyId, feedItemId, explanation, operator.email));
    if (targetStoryId) {
      // The linked story is the follow-up; it points back to this original story.
      statements.push(db.prepare(`
        INSERT OR IGNORE INTO story_relationships
          (id, source_story_id, target_story_id, relationship, explanation, confidence, created_by, reviewed_at)
        VALUES (?, ?, ?, 'follow_up_to', ?, 1, ?, datetime('now'))
      `).bind(crypto.randomUUID(), targetStoryId, storyId, explanation, operator.email));
    }
    auditAction = "link_follow_up_story";
  } else {
    statements.push(db.prepare(`
      INSERT OR IGNORE INTO story_related_item_reviews
        (id, source_story_id, target_story_id, target_feed_item_id, action, state, explanation, confidence, reviewed_by, reviewed_at)
      VALUES (?, ?, NULL, ?, 'reject', 'rejected', ?, 0.5, ?, datetime('now'))
    `).bind(reviewId, storyId, feedItemId, explanation, operator.email));
    auditAction = "reject_evidence_candidate";
  }

  statements.push(auditStatement(db, operator, {
    action: auditAction,
    targetType: "story_cluster",
    targetId: String(storyId),
    detailCode: `feed:${feedItemId}:${action}${targetStoryId ? `:story:${targetStoryId}` : ""}`,
  }));
  await db.batch(statements);
  return { action, reviewId, targetStoryId, gradeChanged, approvalRaised };
}

export async function reviewPendingIndependentTest(
  db: D1Database,
  actor: PageOperator | undefined | null,
  testId: number,
  decision: "accept" | "reject",
): Promise<{ accepted: boolean; gradeChanged: boolean; approvalRaised: boolean }> {
  const operator = requirePublisher(actor);
  const id = Number(testId);
  if (!Number.isInteger(id) || id < 1) throw new EvidenceReviewError("Invalid independent test.");
  if (!(await hasTable(db, "story_independent_tests"))) {
    throw new EvidenceReviewError("Independent tests need the database migration before they can be reviewed.");
  }
  const test = await db.prepare(`
    SELECT id, story_id, feed_item_id, url, tester, hardware, settings, result, claim_tested, supports, state
    FROM story_independent_tests WHERE id = ?
  `).bind(id).first<{
    id: number; story_id: number; feed_item_id: number | null; url: string; tester: string;
    hardware: string; settings: string; result: string; claim_tested: string; supports: string; state: string;
  }>();
  if (!test) throw new EvidenceReviewError("That independent test no longer exists.");
  if (test.state !== "pending") throw new EvidenceReviewError("That independent test has already been reviewed.");
  const nextState = decision === "accept" ? "accepted" : "rejected";
  const statements: D1PreparedStatement[] = [db.prepare(`
    UPDATE story_independent_tests
    SET state = ?, reviewed_by = ?, reviewed_at = datetime('now'), updated_at = datetime('now')
    WHERE id = ? AND state = 'pending'
  `).bind(nextState, operator.email, id)];
  let gradeChanged = false;
  let approvalRaised = false;
  if (decision === "accept") {
    const snapshot = await loadStoryGradeSnapshot(db, Number(test.story_id));
    if (snapshot && test.supports === "contradicts") {
      if (!PRESERVED_EVIDENCE_STATUSES.has(snapshot.status) && await hasTable(db, "evidence_change_approvals")) {
        statements.push(db.prepare(disputeApprovalStatement(Number(test.story_id), snapshot.status, {
          url: test.url,
          tester: test.tester,
          claimTested: test.claim_tested,
        })));
        approvalRaised = true;
      }
    } else if (snapshot && test.supports === "supports") {
      const grade = gradeForSnapshot(snapshot, {
        test: { tester: test.tester, supports: test.supports, state: "accepted", url: test.url },
      });
      const sql = gradeChangeSql(Number(test.story_id), snapshot.status, grade.status, grade.reason);
      if (sql.length > 0) {
        for (const statement of sql) statements.push(db.prepare(statement));
        gradeChanged = true;
      }
    }
  }
  statements.push(auditStatement(db, operator, {
    action: decision === "accept" ? "accept_independent_test" : "reject_independent_test",
    targetType: "independent_test",
    targetId: String(id),
    detailCode: `story:${test.story_id}`,
  }));
  await db.batch(statements);
  return { accepted: decision === "accept", gradeChanged, approvalRaised };
}
