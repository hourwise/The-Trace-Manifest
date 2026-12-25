#!/usr/bin/env node
/**
 * Collect preview-image addresses for stories that have none yet.
 *
 * Reads published and review stories without an image, fetches each story's
 * canonical article page, extracts the page's published preview image
 * (og:image and friends) and writes guarded UPDATE statements. Dry run by
 * default: nothing is written unless --sql-out is given, and nothing reaches
 * the database unless --apply is also given.
 *
 * Usage:
 *   node --experimental-strip-types collect-preview-images.ts \
 *     [--limit 40] [--db trace-manifest-db] \
 *     [--snapshot-dir /mnt/trace-data/trust-work/snapshot] \
 *     [--sql-out /mnt/trace-data/local-acquisition/preview-images.sql] \
 *     [--apply]
 *
 * Network rules: https only, 10 s per request, at most 2 MB read per page,
 * at most 3 redirects with the target re-checked for private hosts, robots.txt
 * respected for the page, one request at a time per host with 1 s between,
 * a plain identification-only User-Agent. An image shared by 3 or more
 * stories on the same host is treated as a site default and dropped.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { queryD1 as defaultQueryD1 } from './editorial-pipeline/d1-query.ts';
import {
  extractPreviewImage,
  isGenericImage,
  isPrivateHost,
  MAX_IMAGE_URL_LENGTH,
  normalizeImageUrl,
} from '../../src/lib/server/preview-image.ts';

export const DEFAULT_DB = 'trace-manifest-db';
export const DEFAULT_LIMIT = 40;
export const MAX_LIMIT = 500;
export const PAGE_TIMEOUT_MS = 10_000;
export const MAX_PAGE_BYTES = 2 * 1024 * 1024;
export const MAX_ROBOTS_BYTES = 64 * 1024;
export const MAX_REDIRECTS = 3;
export const HOST_GAP_MS = 1_000;
export const SITE_DEFAULT_MIN = 3;
export const PAGE_UA = 'TRACE-Preview-Collector/1.0 (+https://thetracemanifest.com)';

export interface PreviewStoryRow {
  id: number;
  canonical_url: string | null;
  publication_status?: string;
  headline_image_url?: string | null;
}

export interface PreviewHit {
  storyId: number;
  pageUrl: string;
  finalUrl: string;
  imageUrl: string;
}

export interface CollectOptions {
  db?: string;
  limit?: number;
  sinceDays?: number | null;
  snapshotDir?: string;
  sqlOut?: string | null;
  apply?: boolean;
  fetchImpl?: typeof fetch;
  queryD1?: <T>(db: string, sql: string) => T[];
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  timeoutMs?: number;
  hostGapMs?: number;
  maxBytes?: number;
  execApply?: (db: string, file: string) => void;
  log?: (line: string) => void;
}

export interface CollectSummary {
  ok: boolean;
  found: number;
  collected: number;
  skipped: number;
  droppedSiteDefaults: number;
  written: number;
  applied: boolean;
  sqlFile: string | null;
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(parsed)));
}

/** sinceDays limits the nightly run to recent stories, so pages without an image are not refetched for ever. */
export function buildPreviewStoriesQuery(limit: number, sinceDays: number | null = null): string {
  const safeLimit = clampInt(limit, 1, MAX_LIMIT, DEFAULT_LIMIT);
  const recent = sinceDays === null ? '' : `\n      AND datetime(created_at) >= datetime('now', '-${clampInt(sinceDays, 1, 3650, 3)} days')`;
  return `SELECT id, canonical_url
     FROM story_clusters
    WHERE publication_status IN ('published', 'review')
      AND (headline_image_url IS NULL OR headline_image_url = '')
      AND canonical_url IS NOT NULL
      AND canonical_url LIKE 'https%'${recent}
    ORDER BY COALESCE(published_at, created_at) DESC
    LIMIT ${safeLimit}`;
}

/**
 * News publishers whose article pictures are often agency photos. A credit is
 * not permission to use those, so they are never collected automatically; an
 * editor can still set an image on the publish screen.
 */
const NEWS_PUBLISHERS: ReadonlySet<string> = new Set([
  'apnews.com', 'arstechnica.com', 'axios.com', 'bbc.com', 'bbc.co.uk', 'bloomberg.com', 'businessinsider.com',
  'cbsnews.com', 'cnbc.com', 'cnet.com', 'cnn.com', 'complexdiscovery.com', 'engadget.com', 'europeanbusinessmagazine.com',
  'forbes.com', 'fortune.com', 'fox40.com', 'ft.com', 'gizmodo.com', 'ibtimes.co.uk', 'ibtimes.com', 'kidscreen.com',
  'macrumors.com', '9to5mac.com', 'marketscreener.com', 'mashable.com', 'nbcnews.com', 'newrepublic.com', 'noemamag.com',
  'notebookcheck.net', 'nytimes.com', 'pcguide.com', 'pcmag.com', 'politico.com', 'reuters.com', 'semafor.com',
  'stratechery.com', 'techcrunch.com', 'techpowerup.com', 'techspot.com', 'theatlantic.com', 'thecityreporter.nyc',
  'theguardian.com', 'theinformation.com', 'theregister.com', 'theverge.com', 'time.com', 'tomshardware.com',
  'variety.com', 'venturebeat.com', 'washingtonpost.com', 'wired.com', 'wsj.com', 'yahoo.com', 'zdnet.com',
]);

/** Matches the publisher's own domain and its subdomains (www., finance., amp.). */
export function isNewsPublisher(host: string): boolean {
  const parts = String(host ?? '').toLowerCase().replace(/\.+$/, '').split('.');
  return parts.some((_, index) => NEWS_PUBLISHERS.has(parts.slice(index).join('.')));
}

const KNOWN_IMAGES_QUERY = "SELECT id, canonical_url, headline_image_url FROM story_clusters WHERE headline_image_url LIKE 'https://%'";

export function loadSnapshotStories(snapshotDir: string, limit: number): PreviewStoryRow[] {
  const raw = JSON.parse(readFileSync(join(snapshotDir, 'stories.json'), 'utf8'));
  if (!Array.isArray(raw)) throw new Error('snapshot stories.json is not a list');
  const safeLimit = clampInt(limit, 1, MAX_LIMIT, DEFAULT_LIMIT);
  const rows: PreviewStoryRow[] = [];
  for (const row of raw) {
    if (!row || typeof row !== 'object') continue;
    const status = String(row.publication_status ?? '');
    if (status !== 'published' && status !== 'review') continue;
    if (String(row.headline_image_url ?? '').trim() !== '') continue;
    const url = String(row.canonical_url ?? '').trim();
    if (!url.startsWith('https://')) continue;
    rows.push({ id: Number(row.id), canonical_url: url, publication_status: status });
    if (rows.length >= safeLimit) break;
  }
  return rows;
}

/** Prefix match with the two robots.txt wildcards: "*" for any text and a final "$" for the end. */
function robotsPathMatches(rule: string, path: string): boolean {
  const anchored = rule.endsWith('$');
  const parts = (anchored ? rule.slice(0, -1) : rule).split('*');
  if (!path.startsWith(parts[0])) return false;
  let at = parts[0].length;
  for (let i = 1; i < parts.length; i++) {
    if (anchored && i === parts.length - 1) return path.length - parts[i].length >= at && path.endsWith(parts[i]);
    const next = path.indexOf(parts[i], at);
    if (next < 0) return false;
    at = next + parts[i].length;
  }
  return !anchored || at === path.length;
}

/** Minimal robots.txt check for our token, longest-path-match wins; empty or missing file allows. */
export function robotsAllows(robotsText: string, userAgent: string, pageUrl: string): boolean {
  const token = userAgent.split(/[\s(/]/)[0]?.toLowerCase() ?? '';
  const groups: { agents: string[]; rules: { path: string; allow: boolean }[] }[] = [];
  for (const rawLine of String(robotsText ?? '').split(/\r?\n/)) {
    const line = rawLine.split('#')[0].trim();
    if (!line) continue;
    const match = /^(user-agent|allow|disallow)\s*:\s*(.*)$/i.exec(line);
    if (!match) continue;
    const value = match[2].trim();
    const kind = match[1].toLowerCase();
    if (kind === 'user-agent') {
      if (groups.length === 0 || groups[groups.length - 1].rules.length > 0) {
        groups.push({ agents: [value.toLowerCase()], rules: [] });
      } else {
        groups[groups.length - 1].agents.push(value.toLowerCase());
      }
      continue;
    }
    if (groups.length === 0) continue;
    if (!value) {
      // "Disallow:" with no path means allow everything under this group.
      if (kind === 'disallow') groups[groups.length - 1].rules.push({ path: '', allow: true });
      continue;
    }
    groups[groups.length - 1].rules.push({ path: value, allow: kind === 'allow' });
  }
  const group = groups.find((g) => g.agents.some((a) => a && a !== '*' && token.startsWith(a)))
    ?? groups.find((g) => g.agents.includes('*'));
  if (!group) return true;
  let path = pageUrl;
  try {
    const parsed = new URL(pageUrl);
    path = parsed.pathname + parsed.search;
  } catch { /* keep the raw value */ }
  let best: { path: string; allow: boolean } | null = null;
  for (const rule of group.rules) {
    if (!rule.path || robotsPathMatches(rule.path, path)) {
      if (!best || rule.path.length > best.path.length) best = rule;
    }
  }
  return best ? best.allow : true;
}

type FetchOutcome = { text: string; finalUrl: string } | { error: string };

async function readBodyLimited(res: Response, maxBytes: number): Promise<string | null> {
  const declared = res.headers.get('content-length');
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maxBytes)) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  const reader = res.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    if (reader) {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.length;
        if (size > maxBytes) return null;
        chunks.push(chunk.value);
      }
    }
  } finally {
    if (reader) {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c)), size).toString('utf8');
}

export interface PageFetcher {
  get(url: string, maxBytes: number): Promise<FetchOutcome>;
}

export function createPageFetcher(options: {
  fetchImpl: typeof fetch;
  timeoutMs: number;
  hostGapMs: number;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}): PageFetcher {
  const lastSeenByHost = new Map<string, number>();
  async function pace(host: string): Promise<void> {
    const previous = lastSeenByHost.get(host);
    if (previous !== undefined) {
      const elapsed = options.now() - previous;
      if (elapsed < options.hostGapMs) await options.sleep(options.hostGapMs - elapsed);
    }
    lastSeenByHost.set(host, options.now());
  }
  return {
    async get(url: string, maxBytes: number): Promise<FetchOutcome> {
      let current = url;
      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        let target: URL;
        try {
          target = new URL(current);
        } catch {
          return { error: 'invalid address' };
        }
        if (target.protocol !== 'https:') return { error: 'not an https address' };
        if (target.username || target.password) return { error: 'address carries sign-in details' };
        if (isPrivateHost(target.hostname)) return { error: 'private or local host' };
        await pace(target.hostname);
        let res: Response;
        try {
          res = await options.fetchImpl(target.href, {
            method: 'GET',
            redirect: 'manual',
            headers: { 'User-Agent': PAGE_UA, Accept: 'text/html,application/xhtml+xml' },
            signal: AbortSignal.timeout(options.timeoutMs),
          });
        } catch {
          return { error: 'transport unavailable or timed out' };
        }
        if ([301, 302, 303, 307, 308].includes(res.status)) {
          await res.body?.cancel().catch(() => {});
          const location = res.headers.get('location');
          if (!location) return { error: `redirect ${res.status} without a target` };
          if (hop === MAX_REDIRECTS) return { error: 'redirect limit reached' };
          try {
            current = new URL(location, target).href;
          } catch {
            return { error: 'invalid redirect target' };
          }
          continue;
        }
        if (res.status !== 200) {
          await res.body?.cancel().catch(() => {});
          return { error: `HTTP ${res.status}` };
        }
        const text = await readBodyLimited(res, maxBytes);
        if (text === null) return { error: 'page exceeds the read limit' };
        return { text, finalUrl: target.href };
      }
      return { error: 'redirect limit reached' };
    },
  };
}

/** Drop an image shared by minCount or more stories on the same page host: a site default, not article art. */
export function dropSiteDefaults(
  hits: PreviewHit[],
  minCount: number = SITE_DEFAULT_MIN,
  known: PreviewStoryRow[] = [],
): { kept: PreviewHit[]; dropped: PreviewHit[] } {
  const counts = new Map<string, number>();
  // Images already stored count too, so a site default is caught across nights.
  const stored = known.map((row) => ({ pageUrl: String(row.canonical_url ?? ''), imageUrl: String(row.headline_image_url ?? '') }));
  for (const hit of [...hits, ...stored]) {
    let host = hit.pageUrl;
    try {
      host = new URL(hit.pageUrl).hostname.toLowerCase();
    } catch { /* group by the raw page address */ }
    const key = `${host}|${hit.imageUrl}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const kept: PreviewHit[] = [];
  const dropped: PreviewHit[] = [];
  for (const hit of hits) {
    let host = hit.pageUrl;
    try {
      host = new URL(hit.pageUrl).hostname.toLowerCase();
    } catch { /* group by the raw page address */ }
    const key = `${host}|${hit.imageUrl}`;
    if ((counts.get(key) ?? 0) >= minCount) dropped.push(hit);
    else kept.push(hit);
  }
  return { kept, dropped };
}

/** Guarded UPDATEs: only headline_image_url, only while the row still has no image. */
export function buildImageUpdateSql(hits: PreviewHit[]): string {
  const lines = [
    '-- Preview image addresses collected by collect-preview-images.ts.',
    "-- Each statement only touches stories that still have no image.",
    '',
  ];
  for (const hit of hits) {
    if (!Number.isSafeInteger(hit.storyId) || hit.storyId < 1) continue;
    const image = normalizeImageUrl(hit.imageUrl);
    if (!image || image.length > MAX_IMAGE_URL_LENGTH || isGenericImage(image)) continue;
    const quoted = image.replace(/'/g, "''");
    lines.push(
      `UPDATE story_clusters SET headline_image_url = '${quoted}' `
      + `WHERE id = ${hit.storyId} AND (headline_image_url IS NULL OR headline_image_url = '');`,
    );
  }
  return lines.join('\n') + '\n';
}

export async function collectPreviewImages(options: CollectOptions = {}): Promise<CollectSummary> {
  const db = options.db ?? DEFAULT_DB;
  const limit = clampInt(options.limit, 1, MAX_LIMIT, DEFAULT_LIMIT);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const query = options.queryD1 ?? defaultQueryD1;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = options.now ?? Date.now;
  const log = options.log ?? ((line: string) => console.log(line));
  const maxBytes = clampInt(options.maxBytes, 1024, MAX_PAGE_BYTES, MAX_PAGE_BYTES);
  const apply = options.apply === true;
  const sqlFile = options.sqlOut ?? null;
  if (apply && !sqlFile) throw new Error('--apply needs --sql-out so there is a file to run');

  let rows: PreviewStoryRow[];
  let known: PreviewStoryRow[] = [];
  if (options.snapshotDir) {
    rows = loadSnapshotStories(options.snapshotDir, limit);
  } else {
    const raw = query<PreviewStoryRow>(db, buildPreviewStoriesQuery(limit, options.sinceDays ?? null));
    rows = (Array.isArray(raw) ? raw : []).slice(0, limit);
    known = query<PreviewStoryRow>(db, KNOWN_IMAGES_QUERY) ?? [];
  }

  const fetcher = createPageFetcher({
    fetchImpl,
    timeoutMs: options.timeoutMs ?? PAGE_TIMEOUT_MS,
    hostGapMs: options.hostGapMs ?? HOST_GAP_MS,
    sleep,
    now,
  });
  const robotsCache = new Map<string, string>();
  async function robotsFor(host: string): Promise<string> {
    const seen = robotsCache.get(host);
    if (seen !== undefined) return seen;
    const outcome = await fetcher.get(`https://${host}/robots.txt`, MAX_ROBOTS_BYTES);
    const text = 'error' in outcome ? '' : outcome.text;
    robotsCache.set(host, text);
    return text;
  }

  const summary: CollectSummary = {
    ok: true,
    found: rows.length,
    collected: 0,
    skipped: 0,
    droppedSiteDefaults: 0,
    written: 0,
    applied: false,
    sqlFile,
  };
  const hits: PreviewHit[] = [];

  for (const row of rows) {
    const storyId = Number(row?.id);
    if (!Number.isSafeInteger(storyId) || storyId < 1) {
      summary.skipped += 1;
      log(`story #${row?.id ?? '?'}: skipped, invalid story id`);
      continue;
    }
    const pageUrl = String(row.canonical_url ?? '').trim();
    let host = '';
    try {
      const parsed = new URL(pageUrl);
      if (parsed.protocol !== 'https:') throw new Error('not https');
      host = parsed.hostname;
    } catch {
      summary.skipped += 1;
      log(`story #${storyId}: skipped, canonical address is not https`);
      continue;
    }
    if (isPrivateHost(host)) {
      summary.skipped += 1;
      log(`story #${storyId}: skipped, private or local host`);
      continue;
    }
    if (isNewsPublisher(host)) {
      summary.skipped += 1;
      log(`story #${storyId}: skipped, news publisher pictures may be agency photos`);
      continue;
    }
    const robots = await robotsFor(host);
    if (robots && !robotsAllows(robots, PAGE_UA, pageUrl)) {
      summary.skipped += 1;
      log(`story #${storyId}: skipped, the site's robots.txt does not allow this page`);
      continue;
    }
    const page = await fetcher.get(pageUrl, maxBytes);
    if ('error' in page) {
      summary.skipped += 1;
      log(`story #${storyId}: skipped, ${page.error}`);
      continue;
    }
    if (isNewsPublisher(new URL(page.finalUrl).hostname)) {
      summary.skipped += 1;
      log(`story #${storyId}: skipped, the page redirects to a news publisher`);
      continue;
    }
    const image = extractPreviewImage(page.text, page.finalUrl);
    if (!image) {
      summary.skipped += 1;
      log(`story #${storyId}: no preview image published by the page`);
      continue;
    }
    if (isGenericImage(image)) {
      summary.skipped += 1;
      log(`story #${storyId}: skipped, the page only publishes a logo or default image`);
      continue;
    }
    hits.push({ storyId, pageUrl, finalUrl: page.finalUrl, imageUrl: image });
    log(`story #${storyId}: found ${image}`);
  }

  const { kept, dropped } = dropSiteDefaults(hits, SITE_DEFAULT_MIN, known);
  summary.collected = kept.length;
  summary.droppedSiteDefaults = dropped.length;
  summary.skipped += dropped.length;
  for (const hit of dropped) log(`story #${hit.storyId}: dropped, the same image repeats across stories on that site`);

  if (sqlFile && kept.length > 0) {
    mkdirSync(dirname(sqlFile), { recursive: true });
    writeFileSync(sqlFile, buildImageUpdateSql(kept), 'utf8');
    summary.written = kept.length;
    log(`wrote ${kept.length} guarded image update(s) to ${sqlFile}`);
  }

  if (apply && kept.length > 0) {
    if (!existsSync(sqlFile!)) throw new Error(`SQL file not found: ${sqlFile}`);
    const execApply = options.execApply ?? ((database: string, file: string) => {
      execFileSync('npx', ['wrangler', 'd1', 'execute', database, '--remote', '--yes', `--file=${file}`], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    });
    execApply(db, sqlFile!);
    summary.applied = true;
    log(`applied ${sqlFile} to ${db}`);
  }

  return summary;
}

function main(): void {
  const args = process.argv.slice(2);
  const getArg = (flag: string, fallback: string | null) => {
    const i = args.indexOf(flag);
    return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
  };
  const snapshotDir = getArg('--snapshot-dir', null);
  collectPreviewImages({
    db: getArg('--db', DEFAULT_DB) ?? DEFAULT_DB,
    limit: clampInt(getArg('--limit', String(DEFAULT_LIMIT)), 1, MAX_LIMIT, DEFAULT_LIMIT),
    sinceDays: getArg('--since-days', null) === null ? null : Number(getArg('--since-days', null)),
    snapshotDir: snapshotDir ?? undefined,
    sqlOut: getArg('--sql-out', null),
    apply: args.includes('--apply'),
  }).then((summary) => {
    console.log(JSON.stringify(summary));
    if (!summary.ok) process.exitCode = 1;
  }).catch((err) => {
    console.error(`collect-preview-images: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}
