import { PAGE_UA } from './collect-preview-images.ts';
import { readSitemapArticles } from './sitemap-feed.ts';
import { scoreForReaders, selectForDesk, type SelectableItem } from './story-selection.ts';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonical, sha256 } from './core.ts';
import { writeKnowledgeBatch } from './batch.ts';
import type { KnowledgeBatchItemInput } from './batch.ts';
import { LocalLLMProvider, MockLocalLLMProvider, validateLocalTriage } from './local-llm.ts';
import type { FetchImpl, LocalClaim, LocalEntity, LocalTriageResult } from './local-llm.ts';
import { createArticleReader, SHORT_TEXT_CHARS } from './article-text.ts';
import { dataPath, validateDataRoot } from './paths.ts';
import { Store } from './store.ts';
import {
  EVIDENCE_SCORE_POLICY_VERSION,
  scoreCanonicalClaim,
  scoreStory,
} from '../../src/lib/server/evidence-scoring.ts';
import type {
  ClaimScore,
  EvidenceStatus,
  ScoringAssertion,
  StoryClaimForScoring,
} from '../../src/lib/server/evidence-scoring.ts';
import {
  classifyStoryTopic,
  cleanEditorialText,
  editorialHeadline,
  sourceProfileForUrl,
  type StorySourceClass,
  type StoryTopic,
} from '../../src/lib/server/knowledge-import.ts';

export type LlmMode = 'off' | 'local' | 'mock';
export type NewsCategory = 'ai' | 'green_tech' | 'breaking' | 'research';
export type FeedSourceType = 'research' | 'vendor' | 'media' | 'other';

export const DEFAULT_FEEDS_PATH = fileURLToPath(new URL('./feeds.json', import.meta.url));
export const MAX_FEED_BYTES = 6 * 1024 * 1024;
export const MAX_FEEDS = 100;
export const MAX_FEED_ITEMS = 100;
export const MAX_SOURCE_TEXT_CHARS = 8_000;
export const MAX_LOCAL_BATCH_EVIDENCE_ITEMS = 25;
export const MAX_LOCAL_BATCH_ITEMS = 200;
export const NEWS_CATEGORIES: readonly NewsCategory[] = ['ai', 'green_tech', 'breaking', 'research'];

export interface FeedConfig {
  id: string;
  name: string;
  url: string;
  sourceType?: FeedSourceType;
  /** Set when `url` is a sitemap: the pattern article addresses must match. */
  sitemapMatch?: string;
}

export interface FeedsFile {
  version?: number;
  feeds: FeedConfig[];
}

export interface ParsedNewsItem {
  title: string;
  url: string;
  guid: string | null;
  publishedAt: string | null;
  summary: string;
  contentText: string;
}

export interface ParsedFeed {
  kind: 'rss' | 'atom';
  title: string;
  items: ParsedNewsItem[];
}

export interface NewsItem {
  urlHash: string;
  canonicalUrl: string;
  title: string;
  summary: string;
  contentText: string;
  sourceId: string;
  sourceName: string;
  feedUrl: string;
  sourceType: FeedSourceType;
  publishedAt: string | null;
  fetchedAt: string;
  keywords: string[];
  clusterId: string;
}

export interface NewsCluster {
  cluster_id: string;
  title: string;
  keywords: string[];
  item_count: number;
  members: Array<{ url_hash: string; canonical_url: string; title: string }>;
}

export interface LocalTraceScore {
  provisional_local_score: number;
  evidence_status: EvidenceStatus;
  policy_version: string;
  provisional: true;
  authority: 'local_provisional_not_canonical';
  overrides_canonical: false;
  score: number;
  breakdown: {
    aggregate: { score: number; evidence_status: EvidenceStatus; policy_version: string };
    claims: ClaimScore[];
    primary_claim: ClaimScore | null;
    inputs: {
      claim_count: number;
      category: NewsCategory;
      source_type: FeedSourceType;
      materiality: 'standard' | 'high';
      freshness: 'current' | 'stale' | 'unknown';
      confidence: number;
    };
  };
}

/** How long a good story that missed the cut stays in the running. */
export const CARRY_OVER_DAYS = 3;
/** Older articles stay in the local catalogue but are not news. */
export const MAX_STORY_AGE_DAYS = 7;
export const DESK_MIN_SCORE = 6;
/** Items below this are kept in the catalogue but not read or summarised. */
export const READ_MIN_SCORE = 4;
export const DESK_PER_SOURCE = 15;

export type StoryScorer = (items: SelectableItem[]) => Promise<Map<string, number>>;

/** Addresses already sent to the desk in earlier packages. */
function sentAddresses(packagesDir: string): Set<string> {
  const sent = new Set<string>();
  if (!existsSync(packagesDir)) return sent;
  for (const name of readdirSync(packagesDir)) {
    const file = join(packagesDir, name, 'items.jsonl');
    if (!existsSync(file)) continue;
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const record = JSON.parse(line) as { recordType?: string; canonicalUrl?: string };
        if (record.recordType === 'source_capture_request' && record.canonicalUrl) sent.add(record.canonicalUrl);
      } catch { /* a damaged line only risks offering a story twice */ }
    }
  }
  return sent;
}

/** Tonight's items plus recent unsent ones, scored for readers and cut to the batch limit. */
async function chooseDeskStories(
  processed: ProcessedNewsItem[],
  store: Store,
  packagesDir: string,
  now: Date,
  score: StoryScorer,
): Promise<{ chosen: ProcessedNewsItem[]; considered: Array<{ url: string; title: string; score: number; sent: boolean }> }> {
  const sent = sentAddresses(packagesDir);
  const pool = new Map(processed.map((entry) => [entry.item.canonicalUrl, entry]));
  const since = new Date(now.getTime() - CARRY_OVER_DAYS * 86_400_000).toISOString();
  const recent = store.all('SELECT * FROM news_items WHERE fetched_at >= ?', since) as Array<Record<string, string | null>>;
  for (const row of recent) {
    const url = String(row.canonical_url);
    if (pool.has(url)) continue;
    const payload = JSON.parse(String(row.payload_json)) as ProcessedNewsItem['payload'] & Record<string, unknown>;
    pool.set(url, {
      item: {
        urlHash: String(row.url_hash), canonicalUrl: url, title: String(row.title), summary: String(row.summary),
        contentText: String(row.content_text), sourceId: String(row.source_id), sourceName: String(row.source_name),
        feedUrl: String(row.feed_url), sourceType: row.source_type as NewsItem['sourceType'], publishedAt: row.published_at,
        fetchedAt: String(row.fetched_at), keywords: [], clusterId: String(row.cluster_id),
      },
      normalizedHash: sha256(canonical({
        canonical_url: url, title: payload.title, summary: payload.summary,
        source_text: payload.source_text, grounded_claims: payload.grounded_claims,
      })),
      summary: String(payload.summary ?? ''),
      category: payload.category as NewsCategory,
      claims: [], entities: [],
      traceScore: payload.trace_score as ProcessedNewsItem['traceScore'],
      sourceText: String(payload.source_text ?? ''),
      payload,
    });
  }
  const oldest = new Date(now.getTime() - MAX_STORY_AGE_DAYS * 86_400_000).toISOString();
  const candidates = [...pool.values()]
    .filter((entry) => !sent.has(entry.item.canonicalUrl) && (!entry.item.publishedAt || entry.item.publishedAt >= oldest))
    .map((entry) => ({
      key: entry.item.urlHash, title: entry.item.title, summary: entry.summary || entry.item.summary,
      source: entry.item.sourceName, publishedAt: entry.item.publishedAt, entry,
    }));
  const scores = await score(candidates);
  const picked = selectForDesk(candidates, scores, {
    limit: MAX_LOCAL_BATCH_EVIDENCE_ITEMS, minScore: DESK_MIN_SCORE, perSource: DESK_PER_SOURCE,
  });
  const pickedKeys = new Set(picked.map((candidate) => candidate.key));
  return {
    chosen: picked.map((candidate) => candidate.entry),
    considered: candidates
      .map((candidate) => ({ url: candidate.entry.item.canonicalUrl, title: candidate.title, score: scores.get(candidate.key) ?? 0, sent: pickedKeys.has(candidate.key) }))
      .sort((left, right) => right.score - left.score || left.url.localeCompare(right.url)),
  };
}

export interface ProcessedNewsItem {
  item: NewsItem;
  normalizedHash: string;
  summary: string;
  category: NewsCategory;
  claims: LocalClaim[];
  entities: LocalEntity[];
  traceScore: LocalTraceScore;
  sourceText: string;
  payload: Record<string, unknown>;
}

export interface NewsTriageResult {
  package: string;
  manifest: ReturnType<typeof writeKnowledgeBatch>['batch']['manifest'];
  report: string;
  feeds: number;
  totalEntries: number;
  uniqueItems: number;
  newItems: number;
  duplicateItems: number;
  recordCount: number;
  items: ProcessedNewsItem[];
  clusters: NewsCluster[];
  llmMode: LlmMode;
  errors: Array<{ source: string; message: string }>;
}

export interface NewsTriageOptions {
  /** Scores items for the review desk. Defaults to the local model on live runs. */
  scoreStories?: StoryScorer;
  dataRoot?: string;
  out?: string;
  feedsPath?: string;
  fixturePath?: string;
  fixtures?: string | Array<{ feed: FeedConfig; xml: string }>;
  live?: boolean;
  llmMode?: LlmMode;
  llmProvider?: { triage(text: string, context?: Record<string, unknown>): Promise<LocalTriageResult> };
  fetchImpl?: FetchImpl;
  /** Reads the page behind a short feed item; live runs with a model use the polite default. */
  readArticle?: (url: string) => Promise<string>;
  now?: () => Date;
  localRunId?: string;
  store?: Store;
}

export const NEWS_EDITORIAL_INSTRUCTIONS = [
  'Write concise, natural editorial headlines that state what happened.',
  'Never use internal pipeline or capture language, including "captured via a provisional source request", "The supplied source material consists only of a title", "the source itself flags the evidence as outdated", or "captured provisionally by TRACE with a score of".',
  'Never produce index-style headlines such as "Google Research Blog post titled..." or "NVIDIA Technical Blog covers..."; write the event itself instead.',
  'For community_reported items, explicitly attribute the claim with wording such as "Community reports..." or "Reddit users report...".',
  'Use only facts grounded in the supplied source text; do not invent a headline, summary, score, or evidence status.',
].join(' ');

export function classifyNewsTopic(item: Pick<NewsItem, 'title' | 'summary' | 'canonicalUrl'>): StoryTopic {
  return classifyStoryTopic({ title: item.title, summary: item.summary, url: item.canonicalUrl });
}

function withCommunityAttribution(value: string, canonicalUrl: string, sourceClass: StorySourceClass): string {
  const clean = cleanEditorialText(value);
  if (!clean || sourceClass !== 'community_reported') return clean;
  if (/\b(?:community reports|reddit users report|hacker news users report|users report|reported by users)\b/i.test(clean)) return clean;
  let hostname = '';
  try { hostname = new URL(canonicalUrl).hostname.toLowerCase(); } catch { /* validated earlier */ }
  const prefix = hostname === 'reddit.com' || hostname.endsWith('.reddit.com') ? 'Reddit users report' : 'Community reports';
  return `${prefix}: ${clean}`;
}

export function newsEditorialHeadline(item: Pick<NewsItem, 'title' | 'canonicalUrl' | 'sourceName' | 'sourceType'>): string {
  const profile = sourceProfileForUrl(item.canonicalUrl, { name: item.sourceName, sourceType: item.sourceType });
  return withCommunityAttribution(editorialHeadline(item.title), item.canonicalUrl, profile.sourceClass);
}

function cleanNewsSummary(value: string, item: Pick<NewsItem, 'canonicalUrl' | 'sourceName' | 'sourceType'>): string {
  const profile = sourceProfileForUrl(item.canonicalUrl, { name: item.sourceName, sourceType: item.sourceType });
  return withCommunityAttribution(value, item.canonicalUrl, profile.sourceClass);
}

// ------------------------------------------------------------ URL & feed guards

/**
 * Public HTTPS only: rejects credentials, non-default ports, IPv4/IPv6
 * literals, bare hostnames and reserved local names. Offline fixtures may use
 * reserved example-style domains; live mode is still explicitly HTTPS-only.
 */
export function isPublicHttpsUrl(raw: string): boolean {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 2048 || raw.trim() !== raw) return false;
  let url: URL;
  try { url = new URL(raw); } catch { return false; }
  if (url.protocol !== 'https:') return false;
  if (url.username || url.password) return false;
  if (url.port && url.port !== '443') return false;
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!host || host.includes(':') || host.startsWith('[')) return false;
  if (/^\d+$/.test(host) || /^(?:\d{1,3}\.){3}\d{1,3}$/.test(host)) return false;
  if (!host.includes('.')) return false;
  if (host === 'localhost' || /\.(localhost|local|internal|lan|home|arpa)$/.test(host)) return false;
  if (/^(?:10\.|127\.|192\.168\.|169\.254\.|0\.)/.test(host)) return false;
  if (/^172\.(?:1[6-9]|2\d|3[01])\./.test(host)) return false;
  return true;
}

/** Canonical URL form used for local deduplication (strips tracking + fragments). */
export function canonicalNewsUrl(raw: string): string {
  const trimmed = raw.trim();
  let url: URL;
  try { url = new URL(trimmed); } catch { throw new Error('Invalid news URL'); }
  if (!isPublicHttpsUrl(trimmed)) throw new Error('News URL must be public HTTPS');
  url.hash = '';
  const params: Array<[string, string]> = [];
  for (const [key, value] of url.searchParams.entries()) {
    const lower = key.toLowerCase();
    if (lower.startsWith('utm_') || lower === 'fbclid' || lower === 'gclid' || lower === 'mc_cid' || lower === 'mc_eid') continue;
    params.push([key, value]);
  }
  params.sort((left, right) => left[0].localeCompare(right[0]) || left[1].localeCompare(right[1]));
  url.search = '';
  for (const [key, value] of params) url.searchParams.append(key, value);
  if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, '');
  return url.toString();
}

export function newsUrlHash(raw: string): string {
  return sha256(canonicalNewsUrl(raw));
}

export function validateFeedConfig(input: unknown): FeedConfig {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid feed configuration');
  const raw = input as Record<string, unknown>;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  const url = typeof raw.url === 'string' ? raw.url.trim() : '';
  const sourceType = raw.sourceType === undefined ? 'other' : raw.sourceType;
  if (!/^[a-z0-9][a-z0-9._-]{0,99}$/.test(id)) throw new Error('Invalid feed id');
  if (!name || name.length > 200) throw new Error('Invalid feed name');
  if (!isPublicHttpsUrl(url)) throw new Error('Feed URL must be public HTTPS');
  if (!['research', 'vendor', 'media', 'other'].includes(String(sourceType))) throw new Error('Invalid feed sourceType');
  if (raw.sitemapMatch !== undefined) {
    if (typeof raw.sitemapMatch !== 'string' || !raw.sitemapMatch || raw.sitemapMatch.length > 200) throw new Error('Invalid feed sitemapMatch');
    new RegExp(raw.sitemapMatch);
    return { id, name, url, sourceType: sourceType as FeedSourceType, sitemapMatch: raw.sitemapMatch };
  }
  return { id, name, url, sourceType: sourceType as FeedSourceType };
}

export function loadFeeds(path = DEFAULT_FEEDS_PATH): FeedConfig[] {
  const raw = readFileSync(path, 'utf8');
  if (Buffer.byteLength(raw) > 64 * 1024) throw new Error('Feeds manifest exceeds byte cap');
  const parsed = JSON.parse(raw) as FeedsFile;
  if (!parsed || !Array.isArray(parsed.feeds) || parsed.feeds.length === 0 || parsed.feeds.length > MAX_FEEDS) {
    throw new Error('Invalid feeds manifest');
  }
  const feeds = parsed.feeds.map(validateFeedConfig);
  if (new Set(feeds.map((feed) => feed.id)).size !== feeds.length) throw new Error('Duplicate feed id');
  return feeds;
}

// --------------------------------------------------------------- XML parser

interface XmlNode {
  name: string;
  local: string;
  attrs: Record<string, string>;
  children: Array<XmlNode | string>;
}

function decodeXmlEntities(value: string): string {
  return value.replace(/&(#x[0-9a-fA-F]+|#\d+|[A-Za-z][A-Za-z0-9]+);/g, (whole, entity: string) => {
    if (entity[0] === '#') {
      const code = entity[1] === 'x' || entity[1] === 'X' ? Number.parseInt(entity.slice(2), 16) : Number.parseInt(entity.slice(1), 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return '';
      try { return String.fromCodePoint(code); } catch { return ''; }
    }
    switch (entity) {
      case 'amp': return '&';
      case 'lt': return '<';
      case 'gt': return '>';
      case 'quot': return '"';
      case 'apos': return "'";
      case 'nbsp': return ' ';
      default: return whole;
    }
  });
}

function collapse(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function stripHtml(value: string): string {
  const withoutBlocks = value.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');
  const withoutTags = withoutBlocks.replace(/<[^>]*>/g, ' ');
  return collapse(decodeXmlEntities(withoutTags).replace(/&(mdash|ndash|hellip|rsquo|lsquo|ldquo|rdquo);/g, (whole) => ({
    '&mdash;': '—', '&ndash;': '–', '&hellip;': '…', '&rsquo;': '’', '&lsquo;': '‘', '&ldquo;': '“', '&rdquo;': '”',
  } as Record<string, string>)[whole] ?? whole));
}

function findTagEnd(xml: string, from: number): number {
  let quote = '';
  for (let index = from; index < xml.length; index++) {
    const char = xml[index];
    if (quote) { if (char === quote) quote = ''; }
    else if (char === '"' || char === "'") quote = char;
    else if (char === '>') return index;
  }
  return -1;
}

function parseAttributes(rest: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrPattern = /([A-Za-z_][A-Za-z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let consumed = 0;
  let match: RegExpExecArray | null;
  while ((match = attrPattern.exec(rest)) !== null) {
    if (rest.slice(consumed, match.index).trim()) throw new Error('Malformed XML attribute');
    const name = match[1].toLowerCase();
    if (Object.hasOwn(attrs, name)) throw new Error('Duplicate XML attribute');
    attrs[name] = decodeXmlEntities(match[2] ?? match[3] ?? '');
    consumed = match.index + match[0].length;
  }
  if (rest.slice(consumed).trim()) throw new Error('Malformed XML attribute');
  return attrs;
}

function parseXml(xml: string): XmlNode {
  const text = xml.charCodeAt(0) === 0xfeff ? xml.slice(1) : xml;
  let root: XmlNode | null = null;
  let nodeCount = 0;
  const stack: XmlNode[] = [];
  const append = (node: XmlNode, value: string): void => {
    const last = node.children[node.children.length - 1];
    if (typeof last === 'string') node.children[node.children.length - 1] = last + value;
    else node.children.push(value);
  };
  let index = 0;
  while (index < text.length) {
    const lt = text.indexOf('<', index);
    if (lt < 0) {
      const tail = text.slice(index);
      if (stack.length > 0) append(stack[stack.length - 1], decodeXmlEntities(tail));
      break;
    }
    if (lt > index) {
      const chunk = decodeXmlEntities(text.slice(index, lt));
      if (stack.length > 0) append(stack[stack.length - 1], chunk);
      else if (chunk.trim()) throw new Error('Malformed XML text outside root');
    }
    if (text.startsWith('<!--', lt)) {
      const end = text.indexOf('-->', lt + 4);
      if (end < 0) throw new Error('Unterminated XML comment');
      index = end + 3;
      continue;
    }
    if (text.startsWith('<![CDATA[', lt)) {
      const end = text.indexOf(']]>', lt + 9);
      if (end < 0) throw new Error('Unterminated XML CDATA');
      if (stack.length === 0) throw new Error('Malformed XML CDATA outside root');
      append(stack[stack.length - 1], text.slice(lt + 9, end));
      index = end + 3;
      continue;
    }
    if (text.startsWith('<?', lt)) {
      const end = text.indexOf('?>', lt + 2);
      if (end < 0) throw new Error('Unterminated XML processing instruction');
      index = end + 2;
      continue;
    }
    if (text.startsWith('<!', lt)) throw new Error('Unsupported XML declaration');
    const gt = findTagEnd(text, lt + 1);
    if (gt < 0) throw new Error('Unterminated XML tag');
    const raw = text.slice(lt + 1, gt).trim();
    index = gt + 1;
    if (!raw) throw new Error('Empty XML tag');
    if (raw.startsWith('/')) {
      const closing = raw.slice(1).trim();
      const open = stack.pop();
      if (!open || open.name !== closing) throw new Error('Mismatched XML closing tag');
      continue;
    }
    const selfClosing = raw.endsWith('/');
    const body = (selfClosing ? raw.slice(0, -1) : raw).trim();
    const space = body.search(/\s/);
    const name = space < 0 ? body : body.slice(0, space);
    const rest = space < 0 ? '' : body.slice(space + 1);
    if (!/^[A-Za-z_][A-Za-z0-9_.:-]*$/.test(name)) throw new Error('Invalid XML tag name');
    const node: XmlNode = {
      name,
      local: (name.includes(':') ? name.slice(name.indexOf(':') + 1) : name).toLowerCase(),
      attrs: rest ? parseAttributes(rest) : {},
      children: [],
    };
    if (stack.length === 0) {
      if (root) throw new Error('Multiple XML roots');
      root = node;
    } else {
      stack[stack.length - 1].children.push(node);
    }
    nodeCount++;
    if (nodeCount > 20_000) throw new Error('XML node count exceeds bound');
    if (!selfClosing) {
      if (stack.length > 64) throw new Error('XML nesting exceeds bound');
      stack.push(node);
    }
  }
  if (stack.length > 0) throw new Error('Unclosed XML element');
  if (!root) throw new Error('XML document has no root');
  return root;
}

function childNodes(node: XmlNode, local: string): XmlNode[] {
  return node.children.filter((child): child is XmlNode => typeof child !== 'string' && child.local === local);
}

function firstChild(node: XmlNode, ...locals: string[]): XmlNode | undefined {
  for (const local of locals) {
    const found = childNodes(node, local)[0];
    if (found) return found;
  }
  return undefined;
}

function textOf(node: XmlNode | undefined): string {
  if (!node) return '';
  let output = '';
  for (const child of node.children) output += typeof child === 'string' ? child : textOf(child);
  return output;
}

function parseIsoDate(value: string | undefined): string | null {
  if (!value) return null;
  const parsed = Date.parse(value.trim());
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function itemLink(node: XmlNode): string {
  for (const child of node.children) {
    if (typeof child === 'string' || child.local !== 'link') continue;
    const text = collapse(textOf(child));
    if (text) return text;
    const href = child.attrs.href?.trim() ?? '';
    const rel = (child.attrs.rel ?? '').toLowerCase();
    if (href && (rel === '' || rel === 'alternate')) return href;
  }
  return '';
}

function atomLink(node: XmlNode): string {
  const links = childNodes(node, 'link');
  for (const link of links) {
    const rel = (link.attrs.rel ?? '').toLowerCase();
    const type = (link.attrs.type ?? '').toLowerCase();
    if ((rel === '' || rel === 'alternate') && (type === '' || type.includes('html') || type.includes('xml'))) {
      if (link.attrs.href) return link.attrs.href;
    }
  }
  for (const link of links) if (link.attrs.href) return link.attrs.href;
  return '';
}

/** Parse RSS 2.0 or Atom XML into bounded feed metadata and items. */
export function parseFeedXml(xml: string): ParsedFeed {
  if (typeof xml !== 'string' || Buffer.byteLength(xml) > MAX_FEED_BYTES) throw new Error('Feed exceeds byte cap');
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('XML declarations are not allowed');
  const root = parseXml(xml);
  const isAtom = root.local === 'feed';
  const isRss = root.local === 'rss' || root.local === 'rdf';
  if (!isAtom && !isRss) throw new Error('Unsupported feed root element');
  const channel = isAtom ? root : (firstChild(root, 'channel') ?? root);
  const items: ParsedNewsItem[] = [];
  const rawEntries = isAtom ? childNodes(root, 'entry') : childNodes(channel, 'item');
  for (const entry of rawEntries.slice(0, MAX_FEED_ITEMS)) {
    const title = collapse(textOf(firstChild(entry, 'title'))).slice(0, 500);
    const rawUrl = isAtom
      ? atomLink(entry)
      : (itemLink(entry) || collapse(textOf(firstChild(entry, 'guid'))));
    if (!title || !rawUrl) continue;
    let canonical: string;
    try { canonical = canonicalNewsUrl(rawUrl); } catch { continue; }
    const summaryNode = firstChild(entry, 'summary', 'description', 'content');
    const contentNode = firstChild(entry, 'content', 'encoded', 'description', 'summary');
    const summary = stripHtml(textOf(summaryNode)).slice(0, 4_000);
    const contentText = stripHtml(textOf(contentNode) || summary || title).slice(0, 16_000);
    const publishedAt = parseIsoDate(textOf(firstChild(entry, 'published', 'pubdate', 'updated', 'date')));
    const guidText = collapse(textOf(firstChild(entry, 'guid', 'id')));
    items.push({
      title,
      url: canonical,
      guid: guidText ? guidText.slice(0, 1_000) : null,
      publishedAt,
      summary,
      contentText,
    });
  }
  return {
    kind: isAtom ? 'atom' : 'rss',
    title: collapse(textOf(firstChild(channel, 'title'))).slice(0, 500),
    items,
  };
}

export const parseFeed = parseFeedXml;

// ------------------------------------------------------- bounded live fetching

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text) > maxBytes) throw new Error('Feed exceeds byte cap');
    return text;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      total += part.value.byteLength;
      if (total > maxBytes) throw new Error('Feed exceeds byte cap');
      chunks.push(part.value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function fetchFeedXml(
  url: string,
  options: { fetchImpl?: FetchImpl; timeoutMs?: number; maxBytes?: number } = {},
): Promise<string> {
  if (!isPublicHttpsUrl(url)) throw new Error('Feed URL must be public HTTPS');
  const fetcher = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const maxBytes = options.maxBytes ?? MAX_FEED_BYTES;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000) throw new Error('Invalid feed timeout');
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_FEED_BYTES) throw new Error('Invalid feed byte cap');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetcher(url, {
      method: 'GET',
      headers: { 'User-Agent': PAGE_UA, Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.1' },
      redirect: 'error',
      signal: controller.signal,
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`Feed HTTP ${response.status}`);
    }
    const declared = Number(response.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error('Feed exceeds byte cap');
    }
    return await readBoundedText(response, maxBytes);
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw new Error('Feed request timed out');
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

// ------------------------------------------------------------- clustering

const STOPWORDS = new Set(
  'the and for with from that this into over after before about above across against along among around because been being between both but can could did does doing down during each few further had has have having here how itself just more most not now off once only other our out own same should some such than their them then there these they those through under until very was were what when where which while who whom why will would your you its are is on in of to a an as at by or be it we he she his her them us via new says said announces announced launch launches launched report reports update updates will may also has have'.split(/\s+/),
);

export function extractKeywords(title: string, summary = ''): string[] {
  const tokens = new Set<string>();
  const text = `${title} ${summary}`.toLowerCase();
  for (const match of text.matchAll(/[a-z0-9][a-z0-9.+-]*/g)) {
    const token = match[0].replace(/^[.+-]+|[.+-]+$/g, '');
    if (!token || STOPWORDS.has(token)) continue;
    if (token.length < 3 && token !== 'ai' && token !== 'ml') continue;
    if (/^\d+$/.test(token) && token.length < 4) continue;
    tokens.add(token);
  }
  return [...tokens].sort().slice(0, 40);
}

function clusterAffinity(left: Set<string>, right: Set<string>): number {
  if (left.size === 0 || right.size === 0) return 0;
  let intersection = 0;
  for (const token of left) if (right.has(token)) intersection++;
  const union = left.size + right.size - intersection;
  const jaccard = union > 0 ? intersection / union : 0;
  const containment = intersection / Math.min(left.size, right.size);
  if (jaccard >= 0.35 || (intersection >= 2 && containment >= 0.5)) return jaccard + intersection;
  return 0;
}

// ------------------------------------------------- deterministic TRACE score

function firstSentence(value: string, max = 280): string {
  const clean = collapse(value);
  if (!clean) return '';
  const end = clean.search(/[.!?](?:\s|$)/);
  if (end >= 0 && end + 1 <= max) return clean.slice(0, end + 1);
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  return cut.replace(/\s+\S*$/, '') || cut;
}

const GREEN_TECH_PATTERN = /\b(solar|wind|battery|batteries|energy|grid|electr\w*|renewable|carbon|climate|emission|emissions|green|sustainab\w*|heat pump|hydrogen|storage)\b/i;
const BREAKING_PATTERN = /\b(breaking|urgent|just in|developing story|live updates)\b/i;
const RESEARCH_PATTERN = /\b(arxiv|preprint|paper|research|study|benchmark|dataset|findings)\b/i;

export function deriveCategory(item: Pick<NewsItem, 'title' | 'summary' | 'contentText' | 'sourceType' | 'canonicalUrl'>): NewsCategory {
  const text = `${item.title} ${item.summary} ${item.contentText}`;
  let host = '';
  try { host = new URL(item.canonicalUrl).hostname.toLowerCase(); } catch { /* handled by URL guard */ }
  if (item.sourceType === 'research' || host.endsWith('arxiv.org') || RESEARCH_PATTERN.test(text)) return 'research';
  if (GREEN_TECH_PATTERN.test(text)) return 'green_tech';
  if (BREAKING_PATTERN.test(text)) return 'breaking';
  return 'ai';
}

function freshnessFor(publishedAt: string | null, now: Date): 'current' | 'stale' | 'unknown' {
  if (!publishedAt) return 'unknown';
  const timestamp = Date.parse(publishedAt);
  if (!Number.isFinite(timestamp)) return 'unknown';
  const age = now.getTime() - timestamp;
  const day = 24 * 60 * 60 * 1000;
  if (age < -day) return 'unknown';
  if (age <= 30 * day) return 'current';
  if (age > 180 * day) return 'stale';
  return 'unknown';
}

function sourceProfile(item: Pick<NewsItem, 'sourceType' | 'canonicalUrl'>, category: NewsCategory): {
  claimClass: StoryClaimForScoring['claimClass'];
  origin: NonNullable<ScoringAssertion['provenanceOriginType']>;
  directness: ScoringAssertion['directness'];
  confidence: number;
} {
  let host = '';
  try { host = new URL(item.canonicalUrl).hostname.toLowerCase(); } catch { /* validated earlier */ }
  const research = item.sourceType === 'research' || category === 'research' || host === 'arxiv.org' || host.endsWith('.arxiv.org');
  if (research) return { claimClass: 'independent_research_finding', origin: 'research', directness: 'direct', confidence: 0.8 };
  const vendorDomain = ['openai.com', 'anthropic.com', 'deepmind.google', 'huggingface.co', 'blog.google']
    .some((domain) => host === domain || host.endsWith(`.${domain}`));
  if (item.sourceType === 'vendor' || vendorDomain) {
    return { claimClass: 'official_vendor_claim', origin: 'vendor_statement', directness: 'direct', confidence: 0.7 };
  }
  return { claimClass: 'community_report', origin: 'community', directness: 'indirect', confidence: 0.55 };
}

/**
 * Deterministic provisional TRACE score. The pure `evidence-scoring` policy is
 * reused unchanged; this local score is explicitly provisional and never
 * overrides Cloudflare's canonical governance or stored claim scores.
 */
export function scoreNewsItem(
  item: Pick<NewsItem, 'urlHash' | 'canonicalUrl' | 'title' | 'summary' | 'sourceType' | 'publishedAt' | 'sourceId'>,
  options: { claims?: LocalClaim[]; category?: NewsCategory; now?: Date } = {},
): LocalTraceScore {
  const now = options.now ?? new Date();
  const category = options.category ?? deriveCategory({
    title: item.title, summary: item.summary, contentText: '', sourceType: item.sourceType, canonicalUrl: item.canonicalUrl,
  });
  const profile = sourceProfile(item, category);
  const freshness = freshnessFor(item.publishedAt, now);
  const claimTexts = (options.claims ?? []).map((claim) => claim.claim.trim()).filter(Boolean).slice(0, 5);
  const fallbackClaim = item.title || firstSentence(item.summary) || item.canonicalUrl;
  const texts = claimTexts.length > 0 ? claimTexts : [fallbackClaim];
  const materiality = category === 'breaking' ? 'high' as const : 'standard' as const;
  let host = '';
  try { host = new URL(item.canonicalUrl).hostname.toLowerCase(); } catch { /* validated earlier */ }
  const inputs: StoryClaimForScoring[] = texts.map((_claimText, index) => ({
    id: `${item.urlHash}:${index}`,
    currentState: 'active',
    materiality,
    claimClass: profile.claimClass,
    assertions: [{
      admissionState: 'admitted',
      reviewerState: 'accepted',
      freshnessState: freshness,
      relationship: 'supports',
      sourceRole: 'evidence',
      directness: profile.directness,
      evidenceTreatment: 'factual_support',
      provenanceGroupId: `news-source:${host || item.sourceId}`,
      provenanceOriginType: profile.origin,
      confidence: profile.confidence,
    }],
    conflicts: [],
  }));
  const story = scoreStory(inputs);
  const primary = inputs.length > 0 ? scoreCanonicalClaim(inputs[0]) : null;
  const score = Math.max(0, Math.min(100, story.score));
  return {
    provisional_local_score: score,
    evidence_status: story.evidenceStatus,
    policy_version: story.policyVersion || EVIDENCE_SCORE_POLICY_VERSION,
    provisional: true,
    authority: 'local_provisional_not_canonical',
    overrides_canonical: false,
    score,
    breakdown: {
      aggregate: { score, evidence_status: story.evidenceStatus, policy_version: story.policyVersion },
      claims: story.claimScores,
      primary_claim: primary,
      inputs: {
        claim_count: inputs.length,
        category,
        source_type: item.sourceType,
        materiality,
        freshness,
        confidence: profile.confidence,
      },
    },
  };
}

// --------------------------------------------------------------- local store

function ensureNewsSchema(store: Store): void {
  store.db.exec(`
    CREATE TABLE IF NOT EXISTS news_clusters (
      cluster_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      keywords_json TEXT NOT NULL,
      item_count INTEGER NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS news_items (
      url_hash TEXT PRIMARY KEY,
      canonical_url TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      summary TEXT NOT NULL,
      content_text TEXT NOT NULL,
      source_id TEXT NOT NULL,
      source_name TEXT NOT NULL,
      feed_url TEXT NOT NULL,
      source_type TEXT NOT NULL,
      published_at TEXT,
      fetched_at TEXT NOT NULL,
      cluster_id TEXT NOT NULL,
      payload_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS news_cluster_members (
      cluster_id TEXT NOT NULL,
      url_hash TEXT NOT NULL,
      PRIMARY KEY (cluster_id, url_hash)
    );
    CREATE INDEX IF NOT EXISTS idx_news_items_cluster ON news_items(cluster_id);
  `);
}

interface StoredNewsRow {
  url_hash: string;
  canonical_url: string;
  title: string;
  summary: string;
  content_text: string;
  source_id: string;
  source_name: string;
  feed_url: string;
  source_type: string;
  published_at: string | null;
  cluster_id: string;
}

interface ClusterState {
  id: string;
  title: string;
  keywords: Set<string>;
  members: Array<{ urlHash: string; canonicalUrl: string; title: string }>;
  touched: boolean;
}

function loadClusterStates(store: Store): Map<string, ClusterState> {
  const clusters = new Map<string, ClusterState>();
  const rows = store.all('SELECT url_hash, canonical_url, title, summary, source_id, source_name, feed_url, source_type, published_at, cluster_id FROM news_items ORDER BY cluster_id, url_hash') as StoredNewsRow[];
  for (const row of rows) {
    let state = clusters.get(row.cluster_id);
    if (!state) {
      state = { id: row.cluster_id, title: row.title, keywords: new Set<string>(), members: [], touched: false };
      clusters.set(row.cluster_id, state);
    }
    for (const keyword of extractKeywords(row.title, row.summary || row.content_text)) state.keywords.add(keyword);
    state.members.push({ urlHash: row.url_hash, canonicalUrl: row.canonical_url, title: row.title });
  }
  return clusters;
}

function readClusters(store: Store): NewsCluster[] {
  const clusters = store.all('SELECT cluster_id, title, keywords_json, item_count FROM news_clusters ORDER BY cluster_id') as Array<{ cluster_id: string; title: string; keywords_json: string; item_count: number }>;
  const members = store.all(`
    SELECT m.cluster_id, m.url_hash, i.canonical_url, i.title
    FROM news_cluster_members m JOIN news_items i ON i.url_hash = m.url_hash
    ORDER BY m.cluster_id, m.url_hash
  `) as Array<{ cluster_id: string; url_hash: string; canonical_url: string; title: string }>;
  return clusters.map((cluster) => {
    let keywords: string[] = [];
    try { keywords = JSON.parse(cluster.keywords_json) as string[]; } catch { keywords = []; }
    return {
      cluster_id: cluster.cluster_id,
      title: cluster.title,
      keywords,
      item_count: cluster.item_count,
      members: members.filter((member) => member.cluster_id === cluster.cluster_id)
        .map((member) => ({ url_hash: member.url_hash, canonical_url: member.canonical_url, title: member.title })),
    };
  });
}

function fixtureFeedsFromPath(path: string): Array<{ feed: FeedConfig; xml: string }> {
  const resolved = resolve(path);
  if (!existsSync(resolved)) throw new Error('News fixture path does not exist');
  const files: string[] = [];
  const stat = statSync(resolved);
  if (stat.isDirectory()) {
    for (const name of readdirSync(resolved).sort()) {
      if (/\.(xml|rss|atom)$/i.test(name)) files.push(join(resolved, name));
    }
    if (files.length === 0) throw new Error('News fixture directory has no XML files');
  } else if (extname(resolved).toLowerCase() === '.json') {
    if (stat.size > 4 * 1024 * 1024) throw new Error('Fixture envelope exceeds byte cap');
    const parsed = JSON.parse(readFileSync(resolved, 'utf8')) as unknown;
    const entries = Array.isArray(parsed) ? parsed : (parsed as Record<string, unknown>)?.fixtures ?? (parsed as Record<string, unknown>)?.feeds;
    if (!Array.isArray(entries)) throw new Error('Invalid news fixture envelope');
    return entries.map((entry) => {
      const raw = entry as Record<string, unknown>;
      const feed = validateFeedConfig(raw.feed ?? raw);
      const xml = raw.xml;
      if (typeof xml !== 'string' || Buffer.byteLength(xml) > MAX_FEED_BYTES) throw new Error('Invalid fixture XML');
      return { feed, xml };
    });
  } else {
    files.push(resolved);
  }
  return files.map((file) => {
    if (statSync(file).size > MAX_FEED_BYTES) throw new Error('Feed fixture exceeds byte cap');
    const base = basename(file).replace(/\.(xml|rss|atom)$/i, '');
    const feed = validateFeedConfig({
      id: `fixture-${base}`.toLowerCase().replace(/[^a-z0-9._-]/g, '-').slice(0, 100),
      name: base || 'Fixture feed',
      url: `https://fixtures.example/${encodeURIComponent(base || 'feed')}.xml`,
      sourceType: /arxiv/i.test(base) ? 'research' : 'vendor',
    });
    return { feed, xml: readFileSync(file, 'utf8') };
  });
}

function sourceTextFor(item: NewsItem): string {
  const raw = `${item.title}\n\n${item.contentText || item.summary || item.title}`;
  return raw.length > MAX_SOURCE_TEXT_CHARS ? raw.slice(0, MAX_SOURCE_TEXT_CHARS) : raw;
}

function buildPayload(
  item: NewsItem,
  summary: string,
  category: NewsCategory,
  claims: LocalClaim[],
  entities: LocalEntity[],
  traceScore: LocalTraceScore,
  sourceText: string,
): Record<string, unknown> {
  const profile = sourceProfileForUrl(item.canonicalUrl, { name: item.sourceName, sourceType: item.sourceType });
  return {
    kind: 'news_story',
    canonical_url: item.canonicalUrl,
    url_hash: item.urlHash,
    title: newsEditorialHeadline(item),
    summary: cleanNewsSummary(summary, item),
    category,
    topic: classifyNewsTopic(item),
    source_class: profile.sourceClass,
    source: {
      id: item.sourceId,
      name: item.sourceName,
      feed_url: item.feedUrl,
      source_type: item.sourceType,
    },
    published_at: item.publishedAt,
    fetched_at: item.fetchedAt,
    cluster_id: item.clusterId,
    keywords: item.keywords,
    source_text: sourceText,
    grounded_claims: claims,
    grounded_entities: entities,
    trace_score: traceScore,
    provisional_local_score: traceScore.provisional_local_score,
    reviewer_required: true,
    review_state: 'pending',
  };
}

function buildBatchItems(
  processed: ProcessedNewsItem[],
  clusters: Map<string, ClusterState>,
  touchedClusterIds: Set<string>,
): KnowledgeBatchItemInput[] {
  const items: KnowledgeBatchItemInput[] = [];
  let evidenceCount = 0;
  let total = 0;
  const sorted = [...processed].sort((left, right) => left.item.urlHash.localeCompare(right.item.urlHash));
  for (const entry of sorted) {
    if (total >= MAX_LOCAL_BATCH_ITEMS || evidenceCount >= MAX_LOCAL_BATCH_EVIDENCE_ITEMS) break;
    items.push({
      recordType: 'source_capture_request',
      proposedAction: 'create',
      canonicalUrl: entry.item.canonicalUrl,
      normalizedHash: entry.normalizedHash,
      payload: entry.payload,
    });
    evidenceCount++;
    total++;
  }
  // Hints only use space that stories left over: they must never push a story out.
  for (const entry of sorted) {
    if ((entry.claims.length > 0 || entry.entities.length > 0) && evidenceCount < MAX_LOCAL_BATCH_EVIDENCE_ITEMS && total < MAX_LOCAL_BATCH_ITEMS) {
      items.push({
        recordType: 'extraction_hint',
        proposedAction: 'create',
        canonicalUrl: entry.item.canonicalUrl,
        normalizedHash: entry.normalizedHash,
        payload: {
          kind: 'news_claim_hint',
          canonical_url: entry.item.canonicalUrl,
          title: newsEditorialHeadline(entry.item),
          summary: entry.summary,
          category: entry.category,
          topic: classifyNewsTopic(entry.item),
          source_class: sourceProfileForUrl(entry.item.canonicalUrl, { name: entry.item.sourceName, sourceType: entry.item.sourceType }).sourceClass,
          claims: entry.claims,
          entities: entry.entities,
          trace_score: entry.traceScore,
          reviewer_required: true,
          review_state: 'pending',
        },
      });
      evidenceCount++;
      total++;
    }
  }
  for (const clusterId of [...touchedClusterIds].sort()) {
    if (total >= MAX_LOCAL_BATCH_ITEMS) break;
    const cluster = clusters.get(clusterId);
    if (!cluster || cluster.members.length < 2) continue;
    const members = [...cluster.members].sort((left, right) => left.urlHash.localeCompare(right.urlHash));
    const normalizedHash = sha256(canonical({ cluster_id: cluster.id, members: members.map((member) => member.urlHash) }));
    items.push({
      recordType: 'relationship_proposal',
      proposedAction: 'create',
      canonicalUrl: members[0].canonicalUrl,
      normalizedHash,
      payload: {
        kind: 'news_cluster_relationship',
        cluster_id: cluster.id,
        members: members.map((member) => ({ canonical_url: member.canonicalUrl, url_hash: member.urlHash, title: member.title })),
        keywords: [...cluster.keywords].sort().slice(0, 40),
        reviewer_required: true,
        review_state: 'pending',
      },
    });
    total++;
  }
  return items;
}

export async function runNewsTriage(options: NewsTriageOptions = {}): Promise<NewsTriageResult> {
  const root = validateDataRoot(options.dataRoot);
  const now = options.now ?? (() => new Date());
  const llmMode = options.llmMode ?? 'off';
  if (!['off', 'local', 'mock'].includes(llmMode)) throw new Error('Invalid --llm-mode');
  const provider = options.llmProvider ?? (llmMode === 'local'
    ? new LocalLLMProvider({ fetchImpl: options.fetchImpl })
    : llmMode === 'mock' ? new MockLocalLLMProvider() : undefined);

  let store = options.store;
  let owned = false;
  if (!store) {
    store = new Store(dataPath(root, 'state', 'catalogue.sqlite'));
    owned = true;
  }
  const activeStore = store;
  try {
    ensureNewsSchema(activeStore);
    const errors: Array<{ source: string; message: string }> = [];
    const feedInputs: Array<{ feed: FeedConfig; xml: string }> = [];
    const sitemapEntries: Array<{ feed: FeedConfig; entry: ParsedNewsItem }> = [];
    let feedCount = 0;
    if (options.live) {
      const feeds = loadFeeds(options.feedsPath ?? DEFAULT_FEEDS_PATH);
      feedCount = feeds.length;
      for (const feed of feeds) {
        try {
          if (feed.sitemapMatch) {
            const articles = await readSitemapArticles({ url: feed.url, match: feed.sitemapMatch }, {
              since: new Date(now().getTime() - MAX_STORY_AGE_DAYS * 86_400_000),
              known: (url) => activeStore.all('SELECT 1 FROM news_items WHERE url_hash = ?', newsUrlHash(url)).length > 0,
              fetchImpl: options.fetchImpl as typeof fetch | undefined,
            });
            for (const article of articles) {
              const text = article.text || article.title;
              sitemapEntries.push({ feed, entry: { title: article.title, url: article.url, guid: null, publishedAt: article.publishedAt, summary: text.slice(0, 1_000), contentText: text } });
            }
            continue;
          }
          feedInputs.push({ feed, xml: await fetchFeedXml(feed.url, { fetchImpl: options.fetchImpl }) });
        } catch (error) {
          errors.push({ source: feed.id, message: error instanceof Error ? error.message : 'feed_failed' });
        }
      }
    } else {
      const fixtures = options.fixtures ?? options.fixturePath;
      if (fixtures === undefined) throw new Error('Choose offline fixtures with --fixtures <path> or live mode with --live');
      const resolvedFixtures = typeof fixtures === 'string' ? fixtureFeedsFromPath(fixtures) : fixtures.map((entry) => {
        const feed = validateFeedConfig(entry.feed);
        if (typeof entry.xml !== 'string' || Buffer.byteLength(entry.xml) > MAX_FEED_BYTES) throw new Error('Invalid fixture XML');
        return { feed, xml: entry.xml };
      });
      feedCount = resolvedFixtures.length;
      feedInputs.push(...resolvedFixtures);
    }

    const nowDate = now();
    const fetchedAt = nowDate.toISOString();
    const parsedEntries: Array<{ feed: FeedConfig; entry: ParsedNewsItem }> = [...sitemapEntries];
    for (const input of feedInputs) {
      try {
        const parsed = parseFeedXml(input.xml);
        for (const entry of parsed.items) parsedEntries.push({ feed: input.feed, entry });
      } catch (error) {
        errors.push({ source: input.feed.id, message: error instanceof Error ? error.message : 'feed_parse_failed' });
      }
    }

    const existingRows = activeStore.all('SELECT url_hash FROM news_items') as Array<{ url_hash: string }>;
    const knownUrlHashes = new Set(existingRows.map((row) => row.url_hash));
    const uniqueThisRun = new Map<string, { feed: FeedConfig; entry: ParsedNewsItem }>();
    for (const parsed of parsedEntries) {
      const urlHash = newsUrlHash(parsed.entry.url);
      if (!uniqueThisRun.has(urlHash)) uniqueThisRun.set(urlHash, parsed);
    }

    const clusters = loadClusterStates(activeStore);
    const touchedClusterIds = new Set<string>();
    const newItems: NewsItem[] = [];
    for (const urlHash of [...uniqueThisRun.keys()].sort()) {
      if (knownUrlHashes.has(urlHash)) continue;
      const { feed, entry } = uniqueThisRun.get(urlHash)!;
      const keywords = extractKeywords(entry.title, entry.summary);
      const keywordSet = new Set(keywords);
      let best: ClusterState | null = null;
      let bestScore = 0;
      for (const cluster of clusters.values()) {
        const affinity = clusterAffinity(keywordSet, cluster.keywords);
        if (affinity > bestScore) { bestScore = affinity; best = cluster; }
      }
      if (!best) {
        const clusterId = sha256(`cluster|${urlHash}`);
        best = { id: clusterId, title: entry.title, keywords: new Set(keywordSet), members: [], touched: true };
        clusters.set(clusterId, best);
      } else {
        for (const keyword of keywordSet) best.keywords.add(keyword);
        best.touched = true;
      }
      best.members.push({ urlHash, canonicalUrl: entry.url, title: entry.title });
      touchedClusterIds.add(best.id);
      newItems.push({
        urlHash,
        canonicalUrl: entry.url,
        title: entry.title,
        summary: entry.summary,
        contentText: entry.contentText,
        sourceId: feed.id,
        sourceName: feed.name,
        feedUrl: feed.url,
        sourceType: feed.sourceType ?? 'other',
        publishedAt: entry.publishedAt,
        fetchedAt,
        keywords,
        clusterId: best.id,
      });
    }

    const scoreStories = options.scoreStories ?? (options.live && provider instanceof LocalLLMProvider
      ? async (items: SelectableItem[]) => (await scoreForReaders(items, { url: provider.url, model: provider.model })).scores
      : null);
    // Headlines are scored first so no time is spent reading what readers would never see.
    const firstLook = scoreStories && provider
      ? await scoreStories(newItems.map((item) => ({ key: item.urlHash, title: item.title, summary: item.summary, source: item.sourceName })))
      : null;
    const processed: ProcessedNewsItem[] = [];
    const readArticle = options.readArticle ?? (options.live && provider ? createArticleReader({ fetchImpl: options.fetchImpl }) : null);
    for (const item of newItems) {
      const worthReading = !firstLook || (firstLook.get(item.urlHash) ?? 0) >= READ_MIN_SCORE;
      if (worthReading && readArticle && (item.contentText || item.summary).length < SHORT_TEXT_CHARS) {
        const article = await readArticle(item.canonicalUrl).catch(() => '');
        if (article.length > (item.contentText || item.summary).length) item.contentText = article;
      }
      const sourceText = sourceTextFor(item);
      let claims: LocalClaim[] = [];
      let entities: LocalEntity[] = [];
      let summary = '';
      let category = deriveCategory(item);
      const profile = sourceProfileForUrl(item.canonicalUrl, { name: item.sourceName, sourceType: item.sourceType });
      const editorialTitle = newsEditorialHeadline(item);
      if (provider && worthReading) {
        try {
          const rawResult = await provider.triage(sourceText, {
            url: item.canonicalUrl,
            source: item.sourceName,
            title: editorialTitle,
            topic: classifyNewsTopic(item),
            sourceClass: profile.sourceClass,
            editorialInstructions: NEWS_EDITORIAL_INSTRUCTIONS,
          }) as unknown as Record<string, unknown>;
          const validated = validateLocalTriage({ claims: rawResult.claims, entities: rawResult.entities }, sourceText);
          claims = validated.claims;
          entities = validated.entities;
          if (typeof rawResult.summary === 'string' && rawResult.summary.trim() && rawResult.summary.length <= 1_000) {
            summary = cleanNewsSummary(collapse(rawResult.summary), item);
          }
          if (typeof rawResult.category === 'string' && NEWS_CATEGORIES.includes(rawResult.category as NewsCategory)) {
            category = rawResult.category as NewsCategory;
          }
        } catch (error) {
          errors.push({ source: item.canonicalUrl, message: error instanceof Error ? error.message : 'local_triage_failed' });
        }
      }
      if (!summary) summary = firstSentence(item.summary || item.contentText || editorialTitle);
      summary = cleanNewsSummary(summary, item) || cleanNewsSummary(editorialTitle, item);
      const traceScore = scoreNewsItem(item, { claims, category, now: nowDate });
      const payload = buildPayload(item, summary, category, claims, entities, traceScore, sourceText);
      const normalizedHash = sha256(canonical({
        canonical_url: item.canonicalUrl,
        title: editorialTitle,
        summary,
        source_text: sourceText,
        grounded_claims: claims,
      }));
      processed.push({ item, normalizedHash, summary, category, claims, entities, traceScore, sourceText, payload });
    }

    const localRunId = options.localRunId ?? randomUUID();
    activeStore.transaction(() => {
      for (const cluster of clusters.values()) {
        if (!cluster.touched) continue;
        activeStore.run(
          `INSERT INTO news_clusters(cluster_id,title,keywords_json,item_count,updated_at) VALUES(?,?,?,?,?)
           ON CONFLICT(cluster_id) DO UPDATE SET title=excluded.title,keywords_json=excluded.keywords_json,item_count=excluded.item_count,updated_at=excluded.updated_at`,
          cluster.id, cluster.title, canonical([...cluster.keywords].sort().slice(0, 80)), cluster.members.length, fetchedAt,
        );
      }
      for (const entry of processed) {
        activeStore.run(
          `INSERT INTO news_items(url_hash,canonical_url,title,summary,content_text,source_id,source_name,feed_url,source_type,published_at,fetched_at,cluster_id,payload_json)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          entry.item.urlHash, entry.item.canonicalUrl, entry.item.title, entry.item.summary, entry.item.contentText,
          entry.item.sourceId, entry.item.sourceName, entry.item.feedUrl, entry.item.sourceType, entry.item.publishedAt,
          entry.item.fetchedAt, entry.item.clusterId, canonical(entry.payload),
        );
        activeStore.run('INSERT OR IGNORE INTO news_cluster_members(cluster_id,url_hash) VALUES(?,?)', entry.item.clusterId, entry.item.urlHash);
      }
    });

    const out = resolve(options.out ?? dataPath(root, 'packages', 'news-triage'));
    const selection = scoreStories ? await chooseDeskStories(processed, activeStore, out, nowDate, scoreStories) : null;
    const batchItems = buildBatchItems(selection?.chosen ?? processed, clusters, touchedClusterIds);
    const written = writeKnowledgeBatch(out, batchItems, { store: activeStore, now: nowDate, localRunId });
    const reportPath = dataPath(root, 'reports', 'news-triage', `${sha256(localRunId)}.json`);
    mkdirSync(dataPath(root, 'reports', 'news-triage'), { recursive: true });
    const clusterList = readClusters(activeStore);
    const report = {
      localRunId,
      createdAt: written.batch.manifest.createdAt,
      package: written.path,
      batchId: written.batch.manifest.batchId,
      recordCount: written.batch.items.length,
      feeds: feedCount,
      totalEntries: parsedEntries.length,
      uniqueItems: uniqueThisRun.size,
      newItems: processed.length,
      duplicateItems: parsedEntries.length - processed.length,
      clusters: clusterList.map((cluster) => ({ cluster_id: cluster.cluster_id, item_count: cluster.item_count, keywords: cluster.keywords })),
      llmMode,
      errors,
      ...(selection ? { storySelection: selection.considered } : {}),
    };
    writeFileSync(reportPath, canonical(report) + '\n', 'utf8');
    return {
      package: written.path,
      manifest: written.batch.manifest,
      report: reportPath,
      feeds: feedCount,
      totalEntries: parsedEntries.length,
      uniqueItems: uniqueThisRun.size,
      newItems: processed.length,
      duplicateItems: parsedEntries.length - processed.length,
      recordCount: written.batch.items.length,
      items: processed,
      clusters: clusterList,
      llmMode,
      errors,
    };
  } finally {
    if (owned) activeStore.close();
  }
}

export async function newsTriageMain(args: string[]): Promise<void> {
  const flags = new Map<string, string>();
  const booleans = new Set(['--live']);
  const values = new Set(['--fixtures', '--data-root', '--llm-mode', '--out', '--feeds']);
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (booleans.has(arg)) {
      if (flags.has(arg)) throw new Error('Repeated news-triage option');
      flags.set(arg, 'true');
      continue;
    }
    if (!values.has(arg) || flags.has(arg)) throw new Error('Unknown or repeated news-triage option');
    if (arg === '--fixtures' && (!args[index + 1] || args[index + 1].startsWith('--'))) {
      flags.set(arg, 'default');
      continue;
    }
    if (!args[index + 1] || args[index + 1].startsWith('--')) throw new Error(`Missing value for ${arg}`);
    flags.set(arg, args[++index]);
  }
  if (flags.has('--live') && flags.has('--fixtures')) throw new Error('Choose --fixtures or --live, not both');
  const fixturesFlag = flags.get('--fixtures');
  let fixtures: string | undefined;
  if (fixturesFlag === 'default') {
    const candidates = [
      fileURLToPath(new URL('./fixtures/news.json', import.meta.url)),
      fileURLToPath(new URL('./fixtures/news', import.meta.url)),
    ];
    fixtures = candidates.find((candidate) => existsSync(candidate));
    if (!fixtures) throw new Error('No default news fixtures found; pass --fixtures <path>');
  } else {
    fixtures = fixturesFlag;
  }
  const result = await runNewsTriage({
    dataRoot: flags.get('--data-root'),
    out: flags.get('--out'),
    feedsPath: flags.get('--feeds'),
    fixturePath: fixtures,
    live: flags.has('--live'),
    llmMode: flags.get('--llm-mode') as LlmMode | undefined,
  });
  console.log(canonical({
    package: result.package,
    batchId: result.manifest.batchId,
    recordCount: result.recordCount,
    itemsSha256: result.manifest.itemsSha256,
    report: result.report,
    feeds: result.feeds,
    items: result.newItems,
    uniqueItems: result.uniqueItems,
    duplicateItems: result.duplicateItems,
    clusters: result.clusters.length,
    errors: result.errors,
  }));
  if (result.errors.length) process.exitCode = 2;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  newsTriageMain(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : 'Local news triage failed');
    process.exitCode = 1;
  });
}
