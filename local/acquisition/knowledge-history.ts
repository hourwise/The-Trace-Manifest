/** Reads further back than the nightly feeds reach: GitHub release lists, daily paper lists and models by creation date. */
import type { KnowledgeSource, RawRecord } from './knowledge-intake.ts';

type GetJson = (url: string) => Promise<unknown>;
const str = (value: unknown) => (typeof value === 'string' ? value : '');
const rows = (value: unknown): any[] => (Array.isArray(value) ? value : []);

const PAGES = 3;
const PAPERS_PER_DAY = 3;
const MIN_UPVOTES = 20;
const MIN_LIKES = 500;
/** Copies of a model already listed under its maker. */
const REPACKAGED = /uncensored|abliterat|heretic|gguf|-fp8|quanti[sz]ed/i;

/** Evenly spaced picks, always with the newest, so a busy project covers the whole period. Expects newest first. */
export function spread<T>(items: T[], max: number): T[] {
  if (items.length <= max) return items;
  if (max < 2) return items.slice(0, max);
  return Array.from({ length: max }, (_, i) => items[Math.round((i * (items.length - 1)) / (max - 1))]);
}

export async function pastReleases(source: KnowledgeSource, since: string, getJson: GetJson): Promise<RawRecord[]> {
  const repo = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/releases\.atom$/.exec(source.url)?.[1];
  if (!repo) throw new Error('not a GitHub release feed');
  const found: RawRecord[] = [];
  for (let page = 1; page <= PAGES; page++) {
    const list = rows(await getJson(`https://api.github.com/repos/${repo}/releases?per_page=100&page=${page}`));
    for (const r of list) {
      const tag = str(r?.tag_name);
      const build = /^b\d+$/.test(tag);
      if (!tag || r.draft || (r.prerelease && !build) || /(?:rc|alpha|dev)[.-]?\d*$/i.test(tag)) continue;
      // The same address form as the feed, so a release is never recorded twice.
      found.push({ url: `https://github.com/${repo}/releases/tag/${encodeURIComponent(tag)}`, title: `${source.name} ${str(r.name) || tag}`, text: str(r.body), publishedAt: str(r.published_at) });
    }
    if (list.length < 100 || str(list.at(-1)?.published_at) < since) break;
  }
  return found;
}

export async function pastPapers(since: string, getJson: GetJson, now = Date.now()): Promise<any[]> {
  const best: any[] = [];
  for (let day = Date.parse(since.slice(0, 10)); day <= now; day += 86_400_000) {
    const list = rows(await getJson(`https://huggingface.co/api/daily_papers?date=${new Date(day).toISOString().slice(0, 10)}&limit=100`).catch(() => []));
    best.push(...list.filter((p) => (p?.paper?.upvotes ?? 0) >= MIN_UPVOTES).sort((a, b) => b.paper.upvotes - a.paper.upvotes).slice(0, PAPERS_PER_DAY));
  }
  return best;
}

/** Models created in the period, most liked first. Dated by creation, not by the last edit. */
export async function pastModels(since: string, getJson: GetJson): Promise<any[]> {
  const found = new Map<string, any>();
  for (const query of ['sort=likes&limit=1000', 'sort=trendingScore&limit=500']) {
    for (const m of rows(await getJson(`https://huggingface.co/api/models?${query}`))) {
      if (str(m?.createdAt) >= since && (m.likes ?? 0) >= MIN_LIKES && !REPACKAGED.test(str(m.id))) found.set(m.id, { ...m, lastModified: m.createdAt });
    }
  }
  return [...found.values()].sort((a, b) => b.likes - a.likes);
}
