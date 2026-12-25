import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import './helpers.ts';
import {
  buildImageUpdateSql,
  buildPreviewStoriesQuery,
  collectPreviewImages,
  dropSiteDefaults,
  isNewsPublisher,
  loadSnapshotStories,
  MAX_PAGE_BYTES,
  PAGE_UA,
  robotsAllows,
  type PreviewHit,
} from '../collect-preview-images.ts';

const temp = (): string => mkdtempSync(join(tmpdir(), 'trace-preview-images-'));

interface Route { status?: number; body?: string; headers?: Record<string, string> }

function fakeFetch(routes: Record<string, Route>, calls: string[], seenInit: RequestInit[]): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    seenInit.push(init ?? {});
    const route = routes[url];
    if (!route) return new Response(null, { status: 404 });
    return new Response(route.body ?? null, { status: route.status ?? 200, headers: route.headers ?? {} });
  }) as unknown as typeof fetch;
}

function writeSnapshot(rows: unknown[]): string {
  const dir = temp();
  writeFileSync(join(dir, 'stories.json'), JSON.stringify(rows), 'utf8');
  return dir;
}

const pageHtml = (content: string): string =>
  `<html><head><meta property="og:image" content="${content}"></head><body>article</body></html>`;

test('the queue query only asks for imageless published and review stories', () => {
  const sql = buildPreviewStoriesQuery(25);
  assert.match(sql, /publication_status IN \('published', 'review'\)/);
  assert.match(sql, /headline_image_url IS NULL OR headline_image_url = ''/);
  assert.match(sql, /LIMIT 25/);
  assert.match(buildPreviewStoriesQuery(99_999), /LIMIT 500/, 'limit is clamped');
  assert.match(buildPreviewStoriesQuery(60, 3), /datetime\(created_at\) >= datetime\('now', '-3 days'\)/);
  assert.match(buildPreviewStoriesQuery('nonsense' as unknown as number), /LIMIT 40/, 'limit defaults to 40');
});

test('snapshot mode keeps imageless published and review stories over https only', () => {
  const dir = writeSnapshot([
    { id: 101, canonical_url: 'https://a.test/news/one', publication_status: 'published' },
    { id: 102, canonical_url: 'https://b.test/post/two', publication_status: 'review' },
    { id: 103, canonical_url: 'https://c.test/x', publication_status: 'published', headline_image_url: 'https://c.test/already.png' },
    { id: 104, canonical_url: 'http://d.test/x', publication_status: 'published' },
    { id: 105, canonical_url: 'https://e.test/x', publication_status: 'withdrawn' },
    { id: 106, canonical_url: 'https://f.test/x', publication_status: 'published' },
  ]);
  assert.deepEqual(loadSnapshotStories(dir, 5).map((row) => row.id), [101, 102, 106]);
  assert.deepEqual(loadSnapshotStories(dir, 1).map((row) => row.id), [101]);
});

test('collects preview images from an offline snapshot and writes guarded UPDATEs', async () => {
  const dir = writeSnapshot([
    { id: 101, canonical_url: 'https://a.test/news/one', publication_status: 'published' },
    { id: 102, canonical_url: 'https://b.test/post/two', publication_status: 'review' },
  ]);
  const calls: string[] = [];
  const seenInit: RequestInit[] = [];
  const fetchImpl = fakeFetch({
    'https://a.test/news/one': { body: pageHtml('/img/one.jpg') },
    'https://b.test/post/two': { body: '<html><head><meta name="twitter:image" content="/x/photo.jpg"></head></html>' },
  }, calls, seenInit);
  const sqlFile = join(temp(), 'preview-images.sql');

  const summary = await collectPreviewImages({ snapshotDir: dir, limit: 10, fetchImpl, sqlOut: sqlFile, sleep: async () => {} });
  assert.equal(summary.found, 2);
  assert.equal(summary.collected, 2);
  assert.equal(summary.written, 2);
  assert.equal(summary.applied, false, 'a run without --apply never writes to the database');

  assert.deepEqual(calls, [
    'https://a.test/robots.txt', 'https://a.test/news/one',
    'https://b.test/robots.txt', 'https://b.test/post/two',
  ]);
  for (const init of seenInit) {
    const headers = new Headers(init.headers);
    assert.equal(headers.get('user-agent'), PAGE_UA);
    assert.equal(headers.get('cookie'), null);
    assert.equal(init.redirect, 'manual');
    assert.ok(init.signal, 'requests carry an abort signal');
  }

  const sql = readFileSync(sqlFile, 'utf8');
  assert.equal(sql, [
    '-- Preview image addresses collected by collect-preview-images.ts.',
    "-- Each statement only touches stories that still have no image.",
    '',
    "UPDATE story_clusters SET headline_image_url = 'https://a.test/img/one.jpg' WHERE id = 101 AND (headline_image_url IS NULL OR headline_image_url = '');",
    "UPDATE story_clusters SET headline_image_url = 'https://b.test/x/photo.jpg' WHERE id = 102 AND (headline_image_url IS NULL OR headline_image_url = '');",
    '',
  ].join('\n'));
  assert.equal(sql.match(/SET /g)?.length, 2, 'each statement sets exactly one column list');
  assert.ok(!sql.includes('updated_at'), 'only headline_image_url is touched');
});

test('the dry run writes no file and never reaches wrangler', async () => {
  const dir = writeSnapshot([{ id: 101, canonical_url: 'https://a.test/one', publication_status: 'published' }]);
  const fetchImpl = fakeFetch({ 'https://a.test/one': { body: pageHtml('https://a.test/img/one.jpg') } }, [], []);
  const summary = await collectPreviewImages({
    snapshotDir: dir,
    fetchImpl,
    sleep: async () => {},
    execApply: () => { throw new Error('wrangler must not run without --apply'); },
  });
  assert.equal(summary.collected, 1);
  assert.equal(summary.written, 0);
  assert.equal(summary.sqlFile, null);
  await assert.rejects(
    collectPreviewImages({ snapshotDir: dir, fetchImpl, sleep: async () => {}, apply: true, execApply: () => {} }),
    /--apply needs --sql-out/,
  );
});

test('--apply runs exactly the written file once, with the injected runner', async () => {
  const dir = writeSnapshot([{ id: 101, canonical_url: 'https://a.test/one', publication_status: 'published' }]);
  const fetchImpl = fakeFetch({ 'https://a.test/one': { body: pageHtml('https://cdn.a.test/one.jpg') } }, [], []);
  const sqlFile = join(temp(), 'sub', 'preview-images.sql');
  const applied: [string, string][] = [];
  const summary = await collectPreviewImages({
    snapshotDir: dir,
    fetchImpl,
    sleep: async () => {},
    sqlOut: sqlFile,
    apply: true,
    execApply: (db, file) => { applied.push([db, file]); },
  });
  assert.deepEqual(applied, [['trace-manifest-db', sqlFile]]);
  assert.equal(summary.applied, true);
  assert.ok(existsSync(sqlFile));
});

test('robots.txt is fetched once per host and refuses disallowed pages without fetching them', async () => {
  const dir = writeSnapshot([
    { id: 101, canonical_url: 'https://guarded.test/news/one', publication_status: 'published' },
    { id: 102, canonical_url: 'https://guarded.test/news/two', publication_status: 'published' },
  ]);
  const calls: string[] = [];
  const fetchImpl = fakeFetch({
    'https://guarded.test/robots.txt': { body: 'User-agent: *\nDisallow: /news\n' },
    'https://guarded.test/news/one': { body: pageHtml('https://guarded.test/img/one.jpg') },
  }, calls, []);
  const summary = await collectPreviewImages({ snapshotDir: dir, fetchImpl, sleep: async () => {} });
  assert.equal(summary.found, 2);
  assert.equal(summary.collected, 0);
  assert.equal(summary.skipped, 2);
  assert.deepEqual(calls, ['https://guarded.test/robots.txt'], 'robots cached per host; disallowed pages never fetched');
});

test('robots rule resolution: token group, longest path, empty Disallow', () => {
  assert.equal(robotsAllows('User-agent: *\nDisallow: /admin\n', PAGE_UA, 'https://x.test/news/a'), true);
  assert.equal(robotsAllows('User-agent: *\nDisallow: /admin\n', PAGE_UA, 'https://x.test/admin/1'), false);
  assert.equal(robotsAllows('User-agent: *\nDisallow: /\nAllow: /news\n', PAGE_UA, 'https://x.test/news/a'), true);
  assert.equal(robotsAllows('User-agent: *\nDisallow:\n', PAGE_UA, 'https://x.test/anything'), true);
  assert.equal(robotsAllows('User-agent: *\nDisallow: /\n\nUser-agent: trace-preview-collector\nAllow: /public\n', PAGE_UA, 'https://x.test/public/a'), true);
  assert.equal(robotsAllows('User-agent: *\nDisallow: /secret\n', PAGE_UA, 'https://x.test/secret?x=1'), false);
  assert.equal(robotsAllows('', PAGE_UA, 'https://x.test/a'), true);
});

test('redirects are followed at most 3 times and re-checked: no http, no private targets', async () => {
  const dir = writeSnapshot([
    { id: 101, canonical_url: 'https://moved.test/page', publication_status: 'published' },
    { id: 102, canonical_url: 'https://loop.test/page', publication_status: 'published' },
    { id: 103, canonical_url: 'https://inner.test/page', publication_status: 'published' },
    { id: 104, canonical_url: 'https://downgrade.test/page', publication_status: 'published' },
  ]);
  const calls: string[] = [];
  const fetchImpl = fakeFetch({
    'https://moved.test/page': { status: 301, headers: { location: 'https://moved.test/final' } },
    'https://moved.test/final': { body: pageHtml('/img/final.png') },
    'https://loop.test/page': { status: 302, headers: { location: 'https://loop.test/p2' } },
    'https://loop.test/p2': { status: 302, headers: { location: 'https://loop.test/p3' } },
    'https://loop.test/p3': { status: 302, headers: { location: 'https://loop.test/p4' } },
    'https://loop.test/p4': { status: 302, headers: { location: 'https://loop.test/p5' } },
    'https://loop.test/p5': { body: pageHtml('https://loop.test/img/never.png') },
    'https://inner.test/page': { status: 302, headers: { location: 'https://127.0.0.1/x.png' } },
    'https://downgrade.test/page': { status: 302, headers: { location: 'http://plain.test/page' } },
  }, calls, []);
  const summary = await collectPreviewImages({ snapshotDir: dir, fetchImpl, sleep: async () => {} });
  assert.equal(summary.collected, 1);
  assert.equal(summary.skipped, 3);
  assert.ok(calls.includes('https://moved.test/final'), 'a normal redirect is followed');
  assert.ok(calls.includes('https://loop.test/p4'), 'three redirects are followed');
  assert.ok(!calls.includes('https://loop.test/p5'), 'a fourth redirect is refused');
  assert.ok(!calls.some((url) => url.includes('127.0.0.1')), 'private redirect targets are never fetched');
  assert.ok(!calls.some((url) => url.startsWith('http://')), 'only https is fetched');
});

test('oversized pages hit the read limit instead of being buffered whole', async () => {
  assert.equal(MAX_PAGE_BYTES, 2 * 1024 * 1024);
  const dir = writeSnapshot([{ id: 101, canonical_url: 'https://big.test/page', publication_status: 'published' }]);
  const fetchImpl = fakeFetch({
    'https://big.test/page': { body: 'y'.repeat(50_000) },
  }, [], []);
  const summary = await collectPreviewImages({ snapshotDir: dir, fetchImpl, maxBytes: 4096, sleep: async () => {} });
  assert.equal(summary.collected, 0);
  assert.equal(summary.skipped, 1);
});

test('one request at a time per host with a one second gap', async () => {
  const dir = writeSnapshot([
    { id: 101, canonical_url: 'https://a.test/one', publication_status: 'published' },
    { id: 102, canonical_url: 'https://a.test/two', publication_status: 'published' },
  ]);
  const fetchImpl = fakeFetch({
    'https://a.test/one': { body: pageHtml('https://cdn.a.test/one.jpg') },
    'https://a.test/two': { body: pageHtml('https://cdn.a.test/two.jpg') },
  }, [], []);
  const sleeps: number[] = [];
  const summary = await collectPreviewImages({
    snapshotDir: dir,
    fetchImpl,
    sleep: async (ms) => { sleeps.push(ms); },
    now: () => 1000,
  });
  assert.equal(summary.collected, 2);
  assert.deepEqual(sleeps, [1000, 1000], 'same-host page requests are paced one second apart');

  const noSleeps: number[] = [];
  const summary2 = await collectPreviewImages({
    snapshotDir: dir,
    fetchImpl,
    hostGapMs: 0,
    sleep: async (ms) => { noSleeps.push(ms); },
    now: () => 1000,
  });
  assert.equal(summary2.collected, 2);
  assert.deepEqual(noSleeps, []);
});

test('a story page that times out is skipped, not retried', async () => {
  const dir = writeSnapshot([{ id: 101, canonical_url: 'https://slow.test/page', publication_status: 'published' }]);
  const hangingFetch = ((_: RequestInfo | URL, init?: RequestInit) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
  })) as unknown as typeof fetch;
  const summary = await collectPreviewImages({ snapshotDir: dir, fetchImpl: hangingFetch, timeoutMs: 30, sleep: async () => {}, log: () => {} });
  assert.equal(summary.found, 1);
  assert.equal(summary.collected, 0);
  assert.equal(summary.skipped, 1);
});

test('an image shared by 3 or more stories on the same host is a site default and gets dropped', async () => {
  const dir = writeSnapshot([
    { id: 101, canonical_url: 'https://a.test/news/one', publication_status: 'published' },
    { id: 102, canonical_url: 'https://a.test/news/two', publication_status: 'published' },
    { id: 103, canonical_url: 'https://a.test/news/three', publication_status: 'published' },
  ]);
  const shared = 'https://a.test/images/site-banner-photo.png';
  const fetchImpl = fakeFetch({
    'https://a.test/news/one': { body: pageHtml(shared) },
    'https://a.test/news/two': { body: pageHtml(shared) },
    'https://a.test/news/three': { body: pageHtml(shared) },
  }, [], []);
  const summary = await collectPreviewImages({ snapshotDir: dir, fetchImpl, sleep: async () => {}, log: () => {} });
  assert.equal(summary.collected, 0);
  assert.equal(summary.droppedSiteDefaults, 3);
  assert.equal(summary.written, 0);
});

test('dropSiteDefaults is host-scoped and only starts at three stories', () => {
  const hit = (storyId: number, pageUrl: string, imageUrl: string): PreviewHit =>
    ({ storyId, pageUrl, finalUrl: pageUrl, imageUrl });
  const shared = 'https://cdn.test/banner.png';
  const pairs = dropSiteDefaults([
    hit(1, 'https://a.test/1', shared),
    hit(2, 'https://a.test/2', shared),
    hit(3, 'https://b.test/3', shared),
  ]);
  assert.equal(pairs.kept.length, 3, 'two on one host plus one on another never reaches three on a host');
  const triple = dropSiteDefaults([
    hit(1, 'https://a.test/1', shared),
    hit(2, 'https://a.test/2', shared),
    hit(3, 'https://a.test/3', shared),
    hit(4, 'https://a.test/art', 'https://cdn.test/unique.jpg'),
  ]);
  assert.deepEqual(triple.kept.map((k) => k.storyId), [4]);
  assert.equal(triple.dropped.length, 3);
});

test('logo and default images never enter the results, and one-off duplicates stay', async () => {
  const dir = writeSnapshot([
    { id: 101, canonical_url: 'https://a.test/one', publication_status: 'published' },
    { id: 102, canonical_url: 'https://b.test/two', publication_status: 'published' },
    { id: 103, canonical_url: 'https://c.test/three', publication_status: 'published' },
    { id: 104, canonical_url: 'https://d.test/four', publication_status: 'published' },
  ]);
  const fetchImpl = fakeFetch({
    'https://a.test/one': { body: pageHtml('https://a.test/images/company-logo.png') },
    'https://b.test/two': { body: pageHtml('/fav.ico') },
    'https://c.test/three': { body: '<html><head><meta property="og:image" content="javascript:alert(1)"><meta property="og:image" content="data:image/png;base64,AAAA"></head></html>' },
    'https://d.test/four': { body: pageHtml('/photos/shared.jpg') },
  }, [], []);
  const summary = await collectPreviewImages({ snapshotDir: dir, fetchImpl, sleep: async () => {}, log: () => {} });
  assert.equal(summary.collected, 1);
  assert.equal(summary.skipped, 3);
});

test('UPDATE statements escape quotes and refuse broken rows', () => {
  const sql = buildImageUpdateSql([
    { storyId: 1, pageUrl: 'https://a.test/1', finalUrl: 'https://a.test/1', imageUrl: "https://a.test/i/don't-see.png" },
    { storyId: -5, pageUrl: 'https://b.test/2', finalUrl: 'https://b.test/2', imageUrl: 'https://b.test/ok.png' },
    { storyId: 3, pageUrl: 'https://c.test/3', finalUrl: 'https://c.test/3', imageUrl: 'javascript:alert(1)' },
    { storyId: 4, pageUrl: 'https://d.test/4', finalUrl: 'https://d.test/4', imageUrl: 'https://d.test/site-logo.png' },
  ]);
  assert.ok(sql.includes("UPDATE story_clusters SET headline_image_url = 'https://a.test/i/don''t-see.png' WHERE id = 1 AND (headline_image_url IS NULL OR headline_image_url = '');"));
  assert.ok(!sql.includes('b.test'));
  assert.ok(!sql.includes('c.test'));
  assert.ok(!sql.includes('d.test'));
});

test('live mode reads through the injected D1 helper and slices to the limit', async () => {
  const queries: string[] = [];
  const rows = [
    { id: 1, canonical_url: 'https://a.test/1' },
    { id: 2, canonical_url: 'https://a.test/2' },
    { id: 3, canonical_url: 'http://plain.test/3' },
  ];
  const fetchImpl = fakeFetch({
    'https://a.test/1': { body: pageHtml('/img/1.jpg') },
    'https://a.test/2': { body: pageHtml('/img/2.jpg') },
  }, [], []);
  const summary = await collectPreviewImages({
    db: 'trace-manifest-db',
    limit: 3,
    fetchImpl,
    sleep: async () => {},
    log: () => {},
    queryD1: <T,>(db: string, sql: string): T[] => {
      queries.push(sql);
      return rows as T[];
    },
  });
  assert.equal(queries.length, 2, "the queue and the images already stored");
  assert.match(queries[0], /LIMIT 3/);
  assert.equal(summary.found, 3);
  assert.equal(summary.collected, 2, 'non-https canonical addresses are skipped');
  assert.equal(summary.skipped, 1);
});

test('robots.txt wildcard and end-anchor rules are respected', () => {
  const rules = 'User-agent: *\nDisallow: /*?preview=\nDisallow: /private*/draft\nDisallow: /*.pdf$';
  const allows = (path: string) => robotsAllows(rules, PAGE_UA, `https://a.example.com${path}`);
  assert.equal(allows('/news/1?preview=1'), false);
  assert.equal(allows('/private-x/draft/2'), false);
  assert.equal(allows('/paper.pdf'), false);
  assert.equal(allows('/paper.pdf.html'), true);
  assert.equal(allows('/news/1'), true);
});

test('a site default is recognised against images already stored', () => {
  const imageUrl = 'https://a.example.com/share.png';
  const hit = { storyId: 9, pageUrl: 'https://a.example.com/9', finalUrl: 'https://a.example.com/9', imageUrl };
  const stored = [1, 2].map((id) => ({ id, canonical_url: `https://a.example.com/${id}`, headline_image_url: imageUrl }));
  assert.equal(dropSiteDefaults([hit], 3, stored).kept.length, 0);
  assert.equal(dropSiteDefaults([hit], 3, stored.slice(1)).kept.length, 1);
});

test('news publishers are never fetched for a picture', async () => {
  for (const host of ['www.theverge.com', 'finance.yahoo.com', 'www.bbc.co.uk']) assert.equal(isNewsPublisher(host), true);
  for (const host of ['huggingface.co', 'notwired.com', 'openai.com']) assert.equal(isNewsPublisher(host), false);
  const calls: string[] = [];
  const summary = await collectPreviewImages({
    snapshotDir: writeSnapshot([{ id: 1, publication_status: 'published', canonical_url: 'https://www.wired.com/story/a' }]),
    fetchImpl: fakeFetch({}, calls, []), sleep: async () => {}, log: () => {},
  });
  assert.equal(summary.skipped, 1);
  assert.equal(calls.length, 0);
});
