import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { pastModels, pastReleases, spread } from '../knowledge-history.ts';
import { fromAdvisories, fromModels, fromNewsPapers, fromPapers, keepBest, orderQueue, type KnowledgeSource } from '../knowledge-intake.ts';
import { pageArticle, readSitemapArticles, sitemapCandidates } from '../sitemap-feed.ts';

const map = `<urlset><url><loc>https://a.test/news/new</loc><lastmod>2026-12-24T01:00:00Z</lastmod></url>
<url><loc>https://a.test/news/edited</loc><lastmod>2026-12-24T00:00:00Z</lastmod></url>
<url><loc>https://a.test/news/old</loc><lastmod>2026-01-01</lastmod></url><url><loc>https://a.test/about</loc><lastmod>2026-12-24</lastmod></url></urlset>`;
const since = new Date('2026-12-18T00:00:00Z');

test('a sitemap offers only recent matching pages', () => {
  assert.deepEqual(sitemapCandidates(map, '/news/', since), ['https://a.test/news/new', 'https://a.test/news/edited']);
});

test('an old article that was merely edited is not treated as new', async () => {
  const page = (date: string) => `<meta property="og:title" content="A &amp; B"/><script>{"datePublished":"${date}"}</script>`;
  const site: Record<string, string> = { '/robots.txt': '', '/sitemap.xml': map, '/news/new': page('2026-12-24'), '/news/edited': page('2024-09-19') };
  const articles = await readSitemapArticles({ url: 'https://a.test/sitemap.xml', match: '/news/' }, {
    since, known: () => false, sleep: async () => {},
    fetchImpl: (async (url: string) => new Response(site[new URL(url).pathname], { headers: { 'content-type': 'text/html' } })) as unknown as typeof fetch,
  });
  assert.deepEqual(articles.map((a) => [a.title, a.publishedAt.slice(0, 10)]), [['A & B', '2026-12-24']]);
  assert.equal(pageArticle('<title>no date</title>'), null);
});

test('advisories, papers and models keep what the source states and invent nothing', () => {
  const [advisory] = fromAdvisories([{ html_url: 'https://github.com/x/y/security/advisories/1', ghsa_id: 'GHSA-1', summary: 'Bug', severity: 'high', published_at: '2026-12-20T00:00:00Z', vulnerabilities: [{ package: { name: 'y' }, vulnerable_version_range: '< 2' }] }]);
  assert.equal(advisory.title, 'GHSA-1: Bug');
  assert.match(advisory.text, /Affected: y < 2\. Patched versions: none stated\./);
  assert.deepEqual(fromPapers([{ title: 'P', paper: {} }]), []);
  assert.deepEqual(fromModels([{ id: 'a/b', private: true }]), []);
});

test('every knowledge source is unique and uses https', () => {
  const { sources } = JSON.parse(readFileSync(new URL('../knowledge-feeds.json', import.meta.url), 'utf8'));
  assert.equal(new Set(sources.map((s: { id: string }) => s.id)).size, sources.length);
  for (const s of sources) assert.match(s.url, /^https:\/\//);
});

test('security is read first and no type uses up the limit', () => {
  const entry = (record: 'security' | 'release' | 'paper', url: string) => ({ source: { record }, raw: { url, publishedAt: '2026-12-24' } });
  const queue = [entry('release', 'r1'), entry('release', 'r2'), entry('release', 'r2'), entry('paper', 'p1'), entry('security', 's1')];
  assert.deepEqual(orderQueue(queue).map((e) => e.raw.url), ['s1', 'r1', 'p1', 'r2']);
});

test('a back-fill takes finished releases only and matches the feed address', async () => {
  const source = { name: 'x/y', url: 'https://github.com/x/y/releases.atom', record: 'release' } as KnowledgeSource;
  const release = (tag_name: string, more = {}) => ({ tag_name, body: 'notes', published_at: '2026-12-01T00:00:00Z', ...more });
  const found = await pastReleases(source, '2026-11-01', async () => [release('@x/client@2.0'), release('v2.0rc1'), release('v3-alpha.1', { prerelease: true }), release('v4', { draft: true }), release('b12', { prerelease: true })]);
  assert.deepEqual(found.map((r) => r.url), ['https://github.com/x/y/releases/tag/%40x%2Fclient%402.0', 'https://github.com/x/y/releases/tag/b12']);
});

test('a back-fill covers the whole period and dates models by creation', async () => {
  assert.deepEqual(spread([9, 8, 7, 6, 5, 4, 3, 2, 1], 3), [9, 5, 1]);
  assert.deepEqual(spread([2, 1], 3), [2, 1]);
  const model = (id: string, createdAt: string) => ({ id, createdAt, lastModified: '2026-12-25', likes: 900 });
  const found = await pastModels('2026-11-01', async () => [model('a/m', '2026-12-01'), model('b/m-GGUF', '2026-12-01'), model('a/old', '2025-01-01')]);
  assert.deepEqual(fromModels(found).map((m) => [m.title, m.publishedAt]), [['a/m on Hugging Face', '2026-12-01']]);
});

test('papers from the news run lose their version and the best scored are kept', () => {
  const item = (canonical_url: string) => ({ canonical_url, title: 't', content_text: 'c', summary: '', published_at: '2026-12-24' });
  const papers = fromNewsPapers([item('https://arxiv.org/abs/2612.1v2'), item('http://arxiv.org/abs/2612.2v1'), item('https://example.org/arxiv.org/')]);
  assert.deepEqual(papers.map((p) => p.url), ['https://arxiv.org/abs/2612.1', 'https://arxiv.org/abs/2612.2']);
  const source = { id: 'p', record: 'paper', maxPerRun: 1, minScore: 6 } as KnowledgeSource;
  const queue = ['a', 'b', 'c'].map((url) => ({ source, raw: { url, publishedAt: '2026-12-24' } }));
  assert.deepEqual(keepBest(queue, new Map([['a', 6], ['b', 8], ['c', 5]])).map((e) => e.raw.url), ['b']);
});
