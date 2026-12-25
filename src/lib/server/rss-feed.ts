// The Trace Manifest — Shared server feed helpers (RSS + agent JSON).
// One query/render path so /rss/* and /api/v1/feed.json stay consistent:
// newest-first ordering, clean reader-friendly descriptions, rich
// content:encoded source trails, and honest source labelling (never an
// invented fallback source name — the domain is derived from the URL).

import rss from "@astrojs/rss";
import { publicStoryEligibilitySql, publicText } from "./d1";
import { comparePublicDates, formatPublicDate, parsePublicDate, sortByPublicDate } from "./public-dates";

export const SITE_ORIGIN = "https://thetracemanifest.com";
export const SITE_URL = `${SITE_ORIGIN}/`;

/** Conservative feed cache; corrections propagate within 5 minutes. */
export const FEED_CACHE_CONTROL = "public, max-age=300, stale-while-revalidate=60";

// ---------------------------------------------------------------------------
// Evidence status presentation (mirrors src/components/EvidenceBadge.astro)
// ---------------------------------------------------------------------------

const EVIDENCE_LABELS: Record<string, string> = {
  confirmed: "Confirmed",
  strongly_supported: "Strongly Supported",
  provisionally_supported: "Provisionally Supported",
  vendor_reported: "Vendor-reported",
  community_reported: "Community-reported",
  disputed: "Disputed",
  unverified: "Unverified",
  corrected: "Corrected",
  superseded: "Superseded",
  outdated: "Outdated",
};

export function evidenceLabel(status: string | null | undefined): string {
  const key = (status ?? "unverified").toLowerCase().replace(/[\s-]+/g, "_");
  return EVIDENCE_LABELS[key] ?? status ?? "Unverified";
}

const CORRECTION_TYPE_LABELS: Record<string, string> = {
  factual_error: "Factual error",
  rating_change: "Rating change",
  licence_correction: "Licence correction",
  pricing_correction: "Pricing correction",
  benchmark_correction: "Benchmark correction",
  supersession: "Supersession",
  deprecation: "Deprecation",
  methodology_update: "Methodology update",
  other: "Correction",
};

export function correctionTypeLabel(type: string): string {
  return CORRECTION_TYPE_LABELS[type] ?? type;
}

// ---------------------------------------------------------------------------
// Story queries (newest-first) shared by RSS topic feeds and the JSON API
// ---------------------------------------------------------------------------

export interface FeedStory {
  id: number;
  slug: string;
  headline: string;
  summary: string | null;
  topic: string | null;
  evidenceStatus: string;
  sourceClass: string | null;
  canonicalUrl: string | null;
  headlineImageUrl: string | null;
  publishedAt: string | null;
  updatedAt: string | null;
  createdAt: string | null;
  sourceCount: number;
  primarySourceUrl: string | null;
  primarySourceName: string | null;
}

export interface TopicMatcher {
  /** Exact topic column values (matched case-insensitively). */
  topicNames: string[];
  /** Keyword fallback: matched inside topic, title or summary. */
  keywords: string[];
}

/**
 * Topic feeds served at /rss/<slug>.xml. `topicNames` matches the topic
 * column directly; `keywords` is the fallback so stories whose topic string
 * drifts (or is absent) are still reachable by subject.
 */
export const TOPIC_FEEDS: Record<string, TopicMatcher> = {
  models: {
    topicNames: ["models", "model", "frontier models", "model releases", "open models"],
    keywords: ["model", "llm", "checkpoint", "fine-tun", "distill"],
  },
  hardware: {
    topicNames: ["hardware", "local hardware", "rigs"],
    keywords: ["gpu", "vram", "hardware", "chip", "nvidia", "cpu", "mac mini", "workstation", "rig "],
  },
  engines: {
    topicNames: ["engines", "inference engines", "local inference", "inference"],
    keywords: ["llama.cpp", "ollama", "inference engine", "serving engine", "quantiz", "runtime"],
  },
  security: {
    topicNames: ["security", "ai security", "safety & security"],
    keywords: ["security", "vulnerab", "exploit", "advisory", "cve", "malware", "jailbreak", "prompt injection"],
  },
  research: {
    topicNames: ["research", "ai research"],
    keywords: ["research", "paper", "study", "benchmark", "peer-review"],
  },
};

/** Extra topics accepted by the JSON agent API (no RSS counterpart). */
export const EXTRA_JSON_TOPICS: Record<string, TopicMatcher> = {
  agents: {
    topicNames: ["agents", "ai agents", "agent tooling"],
    keywords: ["agent", "tool use", "tool-use", "mcp"],
  },
  policy: {
    topicNames: ["policy", "policy & regulation", "ai policy"],
    keywords: ["policy", "regulat", "eu ai act", "legislation", "antitrust"],
  },
};

const FEED_STORY_COLUMNS = `
  sc.id, sc.slug, sc.title AS headline, sc.summary, sc.topic, sc.evidence_status,
  sc.source_class, sc.canonical_url, sc.published_at,
  sc.updated_at, sc.created_at, sc.headline_image_url,
  (SELECT COUNT(*) FROM story_cluster_members count_scm
   JOIN feed_items count_fi ON count_fi.id = count_scm.feed_item_id
   WHERE count_scm.cluster_id = sc.id AND count_fi.ingestion_status = 'published') AS source_count,
  (SELECT fi.url FROM story_cluster_members scm
   JOIN feed_items fi ON scm.feed_item_id = fi.id
   WHERE scm.cluster_id = sc.id AND fi.ingestion_status = 'published'
   ORDER BY scm.is_primary DESC LIMIT 1) AS primary_source_url,
  (SELECT s.name FROM story_cluster_members scm
   JOIN feed_items fi ON scm.feed_item_id = fi.id
   JOIN sources s ON fi.source_id = s.id
   WHERE scm.cluster_id = sc.id AND fi.ingestion_status = 'published'
   ORDER BY scm.is_primary DESC LIMIT 1) AS primary_source_name`;

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}

export async function getFeedStories(
  db: D1Database,
  options: { topic?: TopicMatcher; limit?: number } = {},
): Promise<FeedStory[]> {
  const limit = Math.max(1, Math.min(Number.isInteger(options.limit) ? options.limit! : 20, 100));
  let sql = `
    SELECT ${FEED_STORY_COLUMNS}
    FROM story_clusters sc
    WHERE ${publicStoryEligibilitySql("sc")}`;
  const params: (string | number)[] = [];

  if (options.topic) {
    const names = options.topic.topicNames.map((name) => name.toLowerCase());
    const likeParams = options.topic.keywords.flatMap((keyword) => {
      const pattern = `%${escapeLike(keyword.toLowerCase())}%`;
      return [pattern, pattern, pattern];
    });
    const namePlaceholders = names.map(() => "?").join(", ");
    const keywordGroups = options.topic.keywords.map(() =>
      "(lower(COALESCE(sc.topic, '')) LIKE ? ESCAPE '\\' OR lower(sc.title) LIKE ? ESCAPE '\\' OR lower(COALESCE(sc.summary, '')) LIKE ? ESCAPE '\\')",
    ).join(" OR");
    sql += ` AND (lower(trim(sc.topic)) IN (${namePlaceholders}) OR ${keywordGroups})`;
    params.push(...names, ...likeParams);
  }

  // SQLite normalizes the stored formats before ordering; invalid dates sort last.
  sql += " ORDER BY datetime(sc.published_at) DESC, sc.id DESC LIMIT ?";
  params.push(limit);

  const result = await db.prepare(sql).bind(...params).all<Record<string, unknown>>();
  return sortByPublicDate(result.results.map(mapFeedStory));
}

function mapFeedStory(row: Record<string, unknown>): FeedStory {
  return {
    id: row.id as number,
    slug: row.slug as string,
    headline: publicText((row.headline ?? "") as string),
    summary: publicText((row.summary as string | null) ?? null),
    topic: (row.topic as string | null) ?? null,
    evidenceStatus: (row.evidence_status as string) ?? "unverified",
    sourceClass: (row.source_class as string | null) ?? null,
    canonicalUrl: safePublicUrl(row.canonical_url as string | null),
    headlineImageUrl: safePublicUrl((row.headline_image_url as string | null) ?? null),
    publishedAt: formatPublicDate(row.published_at as string | null),
    updatedAt: formatPublicDate(row.updated_at as string | null),
    createdAt: formatPublicDate(row.created_at as string | null),
    sourceCount: Number(row.source_count ?? 0),
    primarySourceUrl: safePublicUrl(row.primary_source_url as string | null),
    primarySourceName: (row.primary_source_name as string | null) ?? null,
  };
}

export function storyUrl(story: { slug: string }): string {
  return `${SITE_ORIGIN}/stories/${encodeURIComponent(story.slug)}`;
}

// ---------------------------------------------------------------------------
// Date handling — D1 stores both ISO strings and 'YYYY-MM-DD HH:MM:SS'
// ---------------------------------------------------------------------------

/** Backwards-compatible name for callers of the old feed helper. */
export function parseDbDate(value: string | null | undefined): Date | null {
  return parsePublicDate(value);
}

export interface ResearchFeedItem {
  id: number;
  sourceClass: string | null;
  canonicalUrl?: string | null;
  primarySourceUrl?: string | null;
  publishedAt: string | null;
}

export function isResearchPaper(story: ResearchFeedItem): boolean {
  if (story.sourceClass === "primary_research") return true;
  const url = story.canonicalUrl || story.primarySourceUrl;
  if (!url) return false;
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
    return host === "arxiv.org" || host.endsWith(".arxiv.org")
      || host === "openreview.net" || host.endsWith(".openreview.net");
  } catch {
    return false;
  }
}

/** Four papers per twenty items, with one paper allowed for small lists. */
export function researchPaperCap(listSize: number): number {
  const size = Number.isFinite(listSize) ? Math.max(0, Math.floor(listSize)) : 0;
  return size === 0 ? 0 : Math.max(1, Math.floor((size * 4) / 20));
}

/**
 * Newest items first, with at most the capped number of papers. If there are not
 * enough non-papers, remaining slots are filled with papers rather than
 * returning a short list.
 */
export function capResearchItems<T extends ResearchFeedItem>(items: readonly T[], listSize = items.length): T[] {
  const size = Number.isFinite(listSize) ? Math.max(0, Math.floor(listSize)) : 0;
  if (size === 0) return [];
  if (items.length <= size) return sortByPublicDate(items);

  // Newest first; a paper beyond the cap waits, so an old paper never displaces newer news.
  const cap = researchPaperCap(size);
  const selected: T[] = [];
  const waiting: T[] = [];
  let papers = 0;
  for (const item of sortByPublicDate(items)) {
    if (selected.length >= size) break;
    if (!isResearchPaper(item)) selected.push(item);
    else if (papers < cap) { selected.push(item); papers += 1; }
    else waiting.push(item);
  }
  selected.push(...waiting.slice(0, size - selected.length));
  return sortByPublicDate(selected);
}

// ---------------------------------------------------------------------------
// Source labelling — derive from the URL when the recorded name is missing
// or mismatched. Never fabricate a source name such as "OpenAI News".
// ---------------------------------------------------------------------------

export function hostLabel(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    return parsed.hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

export function storySourceLabel(story: Pick<FeedStory, "primarySourceName" | "primarySourceUrl" | "canonicalUrl">): string {
  const host = hostLabel(story.primarySourceUrl) ?? hostLabel(story.canonicalUrl);
  const name = (story.primarySourceName ?? "").trim();
  if (name && !name.toLowerCase().includes("openai news")) return name;
  // A seeded fallback name is only honest when it matches the actual link.
  if (name && host && host.includes("openai")) return name;
  return host ?? (name || "Primary source");
}

// ---------------------------------------------------------------------------
// Corrections queries (permanent ledger — agents self-correct against this)
// ---------------------------------------------------------------------------

export interface FeedCorrection {
  id: number;
  correctionType: string;
  previousStatement: string;
  updatedStatement: string;
  reason: string;
  evidenceUrl: string | null;
  impact: string | null;
  correctedAt: string | null;
  storySlug: string | null;
  storyTitle: string | null;
}

export async function getFeedCorrections(db: D1Database, limit = 50): Promise<FeedCorrection[]> {
  const bounded = Math.max(1, Math.min(Number.isInteger(limit) ? limit : 50, 100));
  const result = await db.prepare(`
    SELECT c.id, c.correction_type, c.previous_statement, c.updated_statement,
           c.reason, c.evidence_url, c.impact, c.corrected_at,
           sc.slug AS story_slug, sc.title AS story_title
    FROM corrections c
    LEFT JOIN story_clusters sc ON sc.id = c.cluster_id
    WHERE c.published = 1
      AND (sc.id IS NULL OR (
        sc.publication_status = 'published'
        AND sc.published_at IS NOT NULL
        AND datetime(sc.published_at) <= datetime('now')
        AND sc.reviewed_by IS NOT NULL
        AND sc.reviewed_at IS NOT NULL
      ))
    ORDER BY datetime(c.corrected_at) DESC, c.id DESC
    LIMIT ?
  `).bind(bounded).all<Record<string, unknown>>();

  const rows = [...result.results].sort((left, right) =>
    comparePublicDates(left.corrected_at as string | null, right.corrected_at as string | null)
    || Number(right.id) - Number(left.id),
  );
  return rows.map((row) => ({
    id: row.id as number,
    correctionType: (row.correction_type as string) ?? "other",
    previousStatement: (row.previous_statement as string) ?? "",
    updatedStatement: (row.updated_statement as string) ?? "",
    reason: (row.reason as string) ?? "",
    evidenceUrl: safePublicUrl(row.evidence_url as string | null),
    impact: (row.impact as string | null) ?? null,
    correctedAt: formatPublicDate(row.corrected_at as string | null),
    storySlug: (row.story_slug as string | null) ?? null,
    storyTitle: (row.story_title as string | null) ?? null,
  }));
}

export function correctionUrl(correction: Pick<FeedCorrection, "storySlug">): string {
  return correction.storySlug ? storyUrl({ slug: correction.storySlug }) : `${SITE_ORIGIN}/corrections`;
}

// ---------------------------------------------------------------------------
// RSS rendering
// ---------------------------------------------------------------------------

export interface FeedItemInput {
  title: string;
  description: string;
  link: string;
  pubDate?: Date | null;
  content?: string;
  categories?: string[];
  /** Permanent, non-permalink guid (used by corrections entries). */
  guid?: string;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Collapse newlines/extra whitespace into a clean plain-text description. */
export function plainText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

export function storyDescription(story: FeedStory): string {
  const summary = story.summary ? plainText(story.summary) : "";
  if (summary) return summary;
  return `Reported by ${storySourceLabel(story)}. Evidence status: ${evidenceLabel(story.evidenceStatus)}.`;
}

export function storyContentHtml(story: FeedStory): string {
  const parts: string[] = [];
  if (story.summary) parts.push(`<p>${escapeHtml(plainText(story.summary))}</p>`);
  parts.push(`<p><strong>Evidence status:</strong> ${escapeHtml(evidenceLabel(story.evidenceStatus))}</p>`);
  const sourceUrl = story.primarySourceUrl ?? story.canonicalUrl;
  if (sourceUrl) {
    parts.push(`<p><strong>Primary source:</strong> <a href="${escapeHtml(sourceUrl)}">${escapeHtml(storySourceLabel(story))}</a></p>`);
  }
  if (story.sourceCount > 0) {
    parts.push(`<p>${story.sourceCount} published source${story.sourceCount === 1 ? "" : "s"} in this story cluster.</p>`);
  }
  parts.push(`<p><a href="${escapeHtml(storyUrl(story))}">Read the full evidence trail on The Trace Manifest</a></p>`);
  return parts.join("\n");
}

export function correctionContentHtml(correction: FeedCorrection): string {
  const parts: string[] = [];
  parts.push(`<p><strong>Correction type:</strong> ${escapeHtml(correctionTypeLabel(correction.correctionType))}</p>`);
  parts.push(`<p><strong>Previously stated:</strong> <em>${escapeHtml(plainText(correction.previousStatement))}</em></p>`);
  parts.push(`<p><strong>Corrected to:</strong> <strong>${escapeHtml(plainText(correction.updatedStatement))}</strong></p>`);
  if (correction.reason) parts.push(`<p><strong>Reason:</strong> ${escapeHtml(plainText(correction.reason))}</p>`);
  if (correction.impact) parts.push(`<p><strong>Impact:</strong> ${escapeHtml(plainText(correction.impact))}</p>`);
  if (correction.evidenceUrl) {
    parts.push(`<p><a href="${escapeHtml(correction.evidenceUrl)}">Supporting evidence for this correction</a></p>`);
  }
  parts.push(`<p><a href="${escapeHtml(correctionUrl(correction))}">View the affected story and its evidence trail</a></p>`);
  return parts.join("\n");
}

export interface BuildFeedOptions {
  title: string;
  description: string;
  /** Path of this feed, used for the atom self link, e.g. "/rss/models.xml". */
  selfPath: string;
  items: FeedItemInput[];
}

/**
 * Render an RSS 2.0 channel with language, atom:self, lastBuildDate and the
 * atom/content namespaces. Items are emitted in the given order (the query
 * side guarantees newest-first).
 */
export async function buildFeedResponse(options: BuildFeedOptions): Promise<Response> {
  const datedItems = options.items.map((item) => ({
    ...item,
    pubDate: item.pubDate instanceof Date && !Number.isNaN(item.pubDate.getTime()) ? item.pubDate : null,
  }));
  const lastBuild = datedItems.reduce<Date | null>(
    (latest, item) => (item.pubDate && (!latest || item.pubDate > latest) ? item.pubDate : latest),
    null,
  );
  const response = await rss({
    title: options.title,
    description: options.description,
    site: SITE_URL,
    stylesheet: "/feed.xsl",
    // Keep item-link behaviour unchanged; the channel link is canonical below.
    trailingSlash: false,
    xmlns: {
      atom: "http://www.w3.org/2005/Atom",
      content: "http://purl.org/rss/1.0/modules/content/",
    },
    customData: [
      "<language>en</language>",
      `<link>${SITE_URL}</link>`,
      `<atom:link href="${SITE_ORIGIN}${options.selfPath}" rel="self" type="application/rss+xml" />`,
      `<lastBuildDate>${(lastBuild ?? new Date()).toUTCString()}</lastBuildDate>`,
    ].join(""),
    items: datedItems.map((item) => ({
      title: item.title,
      description: item.description,
      link: item.link,
      pubDate: item.pubDate ?? undefined,
      content: item.content,
      categories: item.categories,
      customData: item.guid
        ? `<guid isPermaLink="false">${escapeHtml(item.guid)}</guid>`
        : undefined,
    })),
  });
  response.headers.set("Cache-Control", FEED_CACHE_CONTROL);

  // Keep the XML declaration first, then add a preview link for readers that
  // do not execute the stylesheet.
  const xml = await response.text();
  const comment = "<!-- Human-readable feed preview: https://thetracemanifest.com/feed -->\n";
  const declarationEnd = xml.startsWith("<?xml") ? xml.indexOf("?>") : -1;
  const output = declarationEnd >= 0
    ? `${xml.slice(0, declarationEnd + 2)}\n${comment}${xml.slice(declarationEnd + 2)}`
    : `${comment}${xml}`;
  return new Response(output, { status: response.status, headers: response.headers });
}

export function storyFeedItem(story: FeedStory): FeedItemInput {
  const pubDate = parsePublicDate(story.publishedAt);
  return {
    title: story.headline,
    description: storyDescription(story),
    link: storyUrl(story),
    pubDate,
    content: storyContentHtml(story),
    categories: story.topic ? [story.topic] : undefined,
  };
}

export function correctionFeedItem(correction: FeedCorrection): FeedItemInput {
  const pubDate = parsePublicDate(correction.correctedAt);
  const description = plainText(
    `Correction (${correctionTypeLabel(correction.correctionType)}): "${correction.previousStatement}" was corrected to "${correction.updatedStatement}".`,
  );
  return {
    title: `Correction: ${correction.storyTitle ?? correctionTypeLabel(correction.correctionType)}`,
    description,
    link: correctionUrl(correction),
    pubDate,
    content: correctionContentHtml(correction),
    categories: ["corrections", correction.correctionType],
    guid: `trace-correction-${correction.id}`,
  };
}

function safePublicUrl(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password
      ? url.href
      : null;
  } catch {
    return null;
  }
}
