/**
 * Reads the article behind a short feed blurb so the local models summarise the
 * article, not one line of it. One paced GET per page, robots.txt respected,
 * public https hosts only. The text is used for analysis and stays in the
 * import record; it is never published.
 */
import { createPageFetcher, HOST_GAP_MS, MAX_PAGE_BYTES, MAX_ROBOTS_BYTES, PAGE_TIMEOUT_MS, PAGE_UA, robotsAllows } from './collect-preview-images.ts';
import { decodeEntities } from './html-entities.ts';

export const SHORT_TEXT_CHARS = 1_200;
export const MAX_ARTICLE_CHARS = 8_000;

const DROP = /<(script|style|noscript|svg|nav|header|footer|aside|form|template|iframe)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;

/** Paragraph-level text of the main article; "" when the page has no real prose. */
export function extractArticleText(html: string): string {
  const cleaned = String(html ?? '').replace(/<!--[\s\S]*?-->/g, ' ').replace(DROP, ' ');
  const region = longest(cleaned, /<article\b[^>]*>([\s\S]*?)<\/article\s*>/gi)
    ?? longest(cleaned, /<main\b[^>]*>([\s\S]*?)<\/main\s*>/gi)
    ?? cleaned;
  const blocks: string[] = [];
  const seen = new Set<string>();
  for (const match of region.matchAll(/<(p|li|h2|h3|pre|blockquote)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi)) {
    const text = decodeEntities(match[2].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
    const isProse = match[1].toLowerCase() === 'p' ? text.length >= 40 : text.length >= 12;
    if (!isProse || seen.has(text)) continue;
    seen.add(text);
    blocks.push(text);
  }
  const prose = blocks.join('\n');
  return prose.length >= 300 ? prose.slice(0, MAX_ARTICLE_CHARS) : '';
}

function longest(html: string, pattern: RegExp): string | null {
  let best: string | null = null;
  for (const match of html.matchAll(pattern)) if (best === null || match[1].length > best.length) best = match[1];
  return best !== null && best.length >= 600 ? best : null;
}

export function createArticleReader(options: { fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void>; hostGapMs?: number } = {}) {
  const fetcher = createPageFetcher({
    fetchImpl: options.fetchImpl ?? globalThis.fetch,
    timeoutMs: PAGE_TIMEOUT_MS,
    hostGapMs: options.hostGapMs ?? HOST_GAP_MS,
    sleep: options.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms))),
    now: Date.now,
  });
  const robots = new Map<string, string>();
  return async function read(url: string): Promise<string> {
    let host: string;
    try { host = new URL(url).hostname; } catch { return ''; }
    if (!robots.has(host)) {
      const outcome = await fetcher.get(`https://${host}/robots.txt`, MAX_ROBOTS_BYTES);
      robots.set(host, 'error' in outcome ? '' : outcome.text);
    }
    if (!robotsAllows(robots.get(host)!, PAGE_UA, url)) return '';
    const page = await fetcher.get(url, MAX_PAGE_BYTES);
    return 'error' in page ? '' : extractArticleText(page.text);
  };
}
