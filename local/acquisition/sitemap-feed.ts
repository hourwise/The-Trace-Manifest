/**
 * Reads new articles from sites that publish a sitemap but no feed.
 *
 * A sitemap's date says when a page last changed, not when it was published,
 * so each new address is opened once and used only when the page itself states
 * a recent publication date. robots.txt is respected and visits are paced.
 */
import { createPageFetcher, HOST_GAP_MS, MAX_PAGE_BYTES, MAX_ROBOTS_BYTES, PAGE_TIMEOUT_MS, PAGE_UA, robotsAllows } from './collect-preview-images.ts';
import { extractArticleText } from './article-text.ts';
import { decodeEntities } from './html-entities.ts';

export interface SitemapArticle { url: string; title: string; text: string; publishedAt: string }

const MAX_PAGES_PER_SITE = 15;

export function sitemapCandidates(xml: string, match: string, since: Date): string[] {
  const wanted = new RegExp(match);
  const rows: Array<{ url: string; changed: string }> = [];
  for (const entry of xml.matchAll(/<url>([\s\S]*?)<\/url>/g)) {
    const url = decodeEntities(entry[1].match(/<loc>\s*([\s\S]*?)\s*<\/loc>/)?.[1] ?? '');
    const changed = entry[1].match(/<lastmod>\s*([^<]*?)\s*<\/lastmod>/)?.[1] ?? '';
    const time = Date.parse(changed);
    if (!/^https:\/\//.test(url) || !wanted.test(url) || !Number.isFinite(time) || time < since.getTime()) continue;
    rows.push({ url, changed });
  }
  return rows.sort((a, b) => b.changed.localeCompare(a.changed)).map((row) => row.url);
}

export function pageArticle(html: string): { title: string; publishedAt: string } | null {
  const meta = [...html.matchAll(/<meta\b[^>]*>/gi)].map((tag) => tag[0]).find((tag) => /og:title/i.test(tag));
  const title = decodeEntities(meta?.match(/content=(?:"([^"]*)"|'([^']*)')/i)?.slice(1).find(Boolean) ?? '').replace(/\s+/g, ' ').trim();
  const date = html.match(/(?:datePublished|article:published_time|publishedOn)[^0-9]{1,30}(\d{4}-\d\d-\d\d)/)?.[1]
    ?? html.match(/<time\b[^>]*datetime="(\d{4}-\d\d-\d\d)/i)?.[1];
  return title && date ? { title, publishedAt: `${date}T00:00:00.000Z` } : null;
}

export async function readSitemapArticles(
  site: { url: string; match: string },
  options: { since: Date; known: (url: string) => boolean; fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void> },
): Promise<SitemapArticle[]> {
  const fetcher = createPageFetcher({
    fetchImpl: options.fetchImpl ?? globalThis.fetch,
    timeoutMs: PAGE_TIMEOUT_MS,
    hostGapMs: HOST_GAP_MS,
    sleep: options.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms))),
    now: Date.now,
  });
  const robots = new Map<string, string>();
  const allowed = async (url: string) => {
    const host = new URL(url).hostname;
    if (!robots.has(host)) {
      const found = await fetcher.get(`https://${host}/robots.txt`, MAX_ROBOTS_BYTES);
      robots.set(host, 'error' in found ? '' : found.text);
    }
    return robotsAllows(robots.get(host)!, PAGE_UA, url);
  };
  if (!await allowed(site.url)) throw new Error('robots.txt does not allow the sitemap');
  const map = await fetcher.get(site.url, MAX_PAGE_BYTES);
  if ('error' in map) throw new Error(`sitemap unavailable: ${map.error}`);
  const articles: SitemapArticle[] = [];
  for (const url of sitemapCandidates(map.text, site.match, options.since).filter((u) => !options.known(u)).slice(0, MAX_PAGES_PER_SITE)) {
    if (!await allowed(url)) continue;
    const page = await fetcher.get(url, MAX_PAGE_BYTES);
    if ('error' in page) continue;
    const article = pageArticle(page.text);
    if (!article || Date.parse(article.publishedAt) < options.since.getTime()) continue;
    articles.push({ url, title: article.title, text: extractArticleText(page.text), publishedAt: article.publishedAt });
  }
  return articles;
}
