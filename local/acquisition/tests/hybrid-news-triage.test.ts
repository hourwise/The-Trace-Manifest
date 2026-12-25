import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import './helpers.ts';
import { Store } from '../store.ts';
import { readBatchPackage, writeKnowledgeBatch } from '../batch.ts';
import type { KnowledgeBatchItemInput } from '../batch.ts';
import { submitBatch } from '../submit.ts';
import {
  canonicalNewsUrl,
  extractKeywords,
  fetchFeedXml,
  isPublicHttpsUrl,
  loadFeeds,
  newsUrlHash,
  parseFeedXml,
  runNewsTriage,
  scoreNewsItem,
} from '../news-triage.ts';
import { EVIDENCE_SCORE_POLICY_VERSION } from '../../../src/lib/server/evidence-scoring.ts';

const testRoot = fileURLToPath(new URL('../.state/tests/', import.meta.url));
mkdirSync(testRoot, { recursive: true });
const temporary = (): string => mkdtempSync(join(testRoot, 'hybrid-news-'));
const NOW = () => new Date('2026-10-27T08:00:00Z');

const RSS = `<?xml version="1.0"?>
<rss version="2.0"><channel>
  <title>Example AI News</title>
  <item>
    <title>OpenAI GPT-5 model launch</title>
    <link>https://example.com/news/gpt-5-launch?utm_source=rss&amp;utm_medium=feed</link>
    <guid>gpt5-launch</guid>
    <pubDate>Mon, 26 Oct 2026 10:00:00 GMT</pubDate>
    <description><![CDATA[<p>OpenAI <b>launches</b> the GPT-5 model with a shorter summary.</p>]]></description>
  </item>
  <item>
    <title>OpenAI GPT-5 model details</title>
    <link>https://example.com/news/gpt-5-details</link>
    <guid>gpt5-details</guid>
    <pubDate>Mon, 26 Oct 2026 12:00:00 GMT</pubDate>
    <description>OpenAI shares GPT-5 model details &amp; evaluation notes.</description>
  </item>
  <item>
    <title>OpenAI GPT-5 model launch duplicate</title>
    <link>https://example.com/news/gpt-5-launch/?utm_source=duplicate#section</link>
    <guid>gpt5-duplicate</guid>
    <description>Duplicate of the same canonical article URL.</description>
  </item>
  <item>
    <title>Solar battery storage breakthrough for green energy</title>
    <link>https://example.com/green/solar-battery-storage</link>
    <guid>solar</guid>
    <pubDate>Sun, 25 Oct 2026 09:00:00 GMT</pubDate>
    <description>New solar battery and grid storage improves green energy output.</description>
  </item>
</channel></rss>`;

const ATOM = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>arXiv cs.AI</title>
  <entry>
    <title>Grounded Reasoning Paper</title>
    <id>https://arxiv.org/abs/2610.00001</id>
    <link rel="alternate" type="text/html" href="https://arxiv.org/abs/2610.00001" />
    <published>2026-10-26T08:00:00Z</published>
    <summary type="html">&lt;p&gt;A research paper on grounded reasoning.&lt;/p&gt;</summary>
    <content type="html">A research paper on grounded reasoning with benchmarks and datasets.</content>
  </entry>
</feed>`;

test('RSS 2.0 and Atom XML parse cleanly with bounded, public-HTTPS guards', async () => {
  const rss = parseFeedXml(RSS);
  assert.equal(rss.kind, 'rss');
  assert.equal(rss.title, 'Example AI News');
  assert.equal(rss.items.length, 4);
  assert.equal(rss.items[0].url, 'https://example.com/news/gpt-5-launch');
  assert.equal(rss.items[0].summary, 'OpenAI launches the GPT-5 model with a shorter summary.');
  assert.equal(rss.items[0].publishedAt, '2026-10-26T10:00:00.000Z');
  assert.equal(rss.items[1].summary, 'OpenAI shares GPT-5 model details & evaluation notes.');

  const atom = parseFeedXml(ATOM);
  assert.equal(atom.kind, 'atom');
  assert.equal(atom.items.length, 1);
  assert.equal(atom.items[0].url, 'https://arxiv.org/abs/2610.00001');
  assert.equal(atom.items[0].title, 'Grounded Reasoning Paper');
  assert.equal(atom.items[0].summary, 'A research paper on grounded reasoning.');
  assert.match(atom.items[0].contentText, /benchmarks and datasets/);

  assert.throws(() => parseFeedXml('<not-a-feed/>'));
  assert.throws(() => parseFeedXml('<!DOCTYPE note [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><rss/>'));
  assert.throws(() => parseFeedXml(`<rss>${'<x>'.repeat(70)}</x></rss>`));
  assert.throws(() => parseFeedXml(`<rss>${'x'.repeat(6 * 1024 * 1024 + 10)}</rss>`));
  assert.equal(isPublicHttpsUrl('https://example.com/feed.xml'), true);
  for (const url of ['http://example.com/feed.xml', 'https://localhost/feed', 'https://127.0.0.1/feed', 'https://10.0.0.5/feed', 'https://user:pw@example.com/feed']) {
    assert.equal(isPublicHttpsUrl(url), false, `rejects ${url}`);
  }
  await assert.rejects(() => fetchFeedXml('http://example.com/feed.xml'));
  await assert.rejects(() => fetchFeedXml('https://127.0.0.1/feed.xml'));
  const fetched = await fetchFeedXml('https://example.com/feed.xml', { fetchImpl: async () => new Response(RSS, { status: 200 }) });
  assert.equal(parseFeedXml(fetched).items.length, 4);
  await assert.rejects(
    () => fetchFeedXml('https://example.com/feed.xml', { fetchImpl: async () => new Response('x'.repeat(6 * 1024 * 1024 + 1), { status: 200 }) }),
    /byte cap/,
  );
});

test('feeds allow-list is public HTTPS and canonical URL hashing deduplicates tracking variants', () => {
  const feeds = loadFeeds();
  assert.ok(feeds.length >= 5);
  assert.ok(feeds.some((feed) => feed.id === 'deepmind-blog'));
  assert.ok(feeds.some((feed) => feed.id === 'arxiv-cs-ai' && feed.sourceType === 'research'));
  for (const feed of feeds) assert.equal(isPublicHttpsUrl(feed.url), true);
  const a = canonicalNewsUrl('https://Example.com/news/gpt-5/?utm_source=x&b=2&a=1#frag');
  const b = canonicalNewsUrl('https://example.com/news/gpt-5?a=1&b=2&utm_medium=y');
  assert.equal(a, b);
  assert.equal(newsUrlHash(a).length, 64);
  assert.equal(newsUrlHash('https://example.com/news/gpt-5/?utm_source=x'), newsUrlHash('https://example.com/news/gpt-5'));
  assert.deepEqual(extractKeywords('OpenAI GPT-5 model launch', 'OpenAI model details'), ['details', 'gpt-5', 'model', 'openai']);
});

test('local news triage deduplicates, clusters in SQLite, scores and packages trace-know-batch-v1', async () => {
  const root = temporary();
  const store = new Store(join(root, 'state', 'catalogue.sqlite'));
  try {
    const fixture = {
      feed: { id: 'example-ai', name: 'Example AI News', url: 'https://example.com/feed.xml', sourceType: 'vendor' as const },
      xml: RSS,
    };
    const atomFixture = {
      feed: { id: 'arxiv-ai', name: 'arXiv cs.AI', url: 'https://arxiv.org/feed.xml', sourceType: 'research' as const },
      xml: ATOM,
    };
    const result = await runNewsTriage({
      dataRoot: root, store, fixtures: [fixture, atomFixture], llmMode: 'mock', now: NOW,
      localRunId: 'hybrid-news-run-1',
    });
    assert.equal(result.feeds, 2);
    assert.equal(result.totalEntries, 5);
    assert.equal(result.uniqueItems, 4);
    assert.equal(result.newItems, 4);
    assert.equal(result.duplicateItems, 1);
    assert.equal(result.errors.length, 0);
    assert.equal(result.clusters.length, 3, 'OpenAI pair, solar, and arXiv paper form three clusters');
    const openaiCluster = result.clusters.find((cluster) => cluster.item_count === 2);
    assert.ok(openaiCluster, 'related OpenAI items are clustered together');
    assert.equal(openaiCluster.members.length, 2);
    assert.equal(store.get('SELECT count(*) AS n FROM news_items').n, 4);
    assert.equal(store.get('SELECT count(*) AS n FROM news_clusters').n, 3);

    // Deterministic TRACE score reuses evidence-scoring policy and stays provisional.
    const scored = result.items[0];
    const again = scoreNewsItem(scored.item, { claims: scored.claims, category: scored.category, now: NOW() });
    assert.deepEqual(again, scored.traceScore);
    assert.equal(scored.traceScore.provisional, true);
    assert.equal(scored.traceScore.overrides_canonical, false);
    assert.equal(scored.traceScore.authority, 'local_provisional_not_canonical');
    assert.equal(scored.traceScore.policy_version, EVIDENCE_SCORE_POLICY_VERSION);
    assert.ok(scored.traceScore.provisional_local_score >= 0 && scored.traceScore.provisional_local_score <= 100);
    assert.equal(scored.traceScore.breakdown.claims[0].policyVersion, EVIDENCE_SCORE_POLICY_VERSION);
    assert.equal(typeof scored.traceScore.breakdown.primary_claim?.score, 'number');
    assert.ok(scored.claims.length > 0, 'mock LLM supplied source-grounded claims');
    assert.equal(scored.claims[0].reviewer_required, true);
    assert.equal(scored.claims[0].review_state, 'pending');
    assert.equal(scored.sourceText.slice(scored.claims[0].start, scored.claims[0].end), scored.claims[0].quote);

    // Package is a verified trace-know-batch-v1 with editorial records only.
    const batch = readBatchPackage(result.package);
    assert.equal(batch.manifest.schemaVersion, 'trace-know-batch-v1');
    assert.equal(batch.items.length, result.recordCount);
    assert.equal(result.recordCount, 9, '4 stories + 4 grounded claim hints + 1 cluster relationship');
    for (const item of batch.items) {
      assert.ok(['source_capture_request', 'extraction_hint', 'relationship_proposal'].includes(item.recordType));
      assert.notEqual(item.recordType, 'catalogue_record');
      assert.equal(item.payload.review_state, 'pending');
      assert.equal(item.payload.reviewer_required, true);
    }
    const story = batch.items.find((item) => item.recordType === 'source_capture_request')!;
    assert.equal(typeof (story.payload.trace_score as Record<string, unknown>).provisional_local_score, 'number');
    assert.ok(batch.items.some((item) => item.recordType === 'relationship_proposal'));

    // Replaying the same feed deduplicates against SQLite and keeps clusters stable.
    const replay = await runNewsTriage({
      dataRoot: root, store, fixtures: [fixture, atomFixture], llmMode: 'mock', now: NOW,
      localRunId: 'hybrid-news-run-2',
    });
    assert.equal(replay.newItems, 0);
    assert.equal(replay.duplicateItems, 5);
    assert.equal(replay.recordCount, 0);
    assert.equal(replay.clusters.length, 3);
    assert.equal(store.get('SELECT count(*) AS n FROM news_items').n, 4);
  } finally { store.close(); }
});

test('llm-mode off still produces provisional score and source capture requests', async () => {
  const root = temporary();
  const result = await runNewsTriage({
    dataRoot: root, fixtures: [
      { feed: { id: 'openai', name: 'OpenAI News', url: 'https://openai.com/news/rss.xml', sourceType: 'vendor' }, xml: RSS },
    ], llmMode: 'off', now: NOW, localRunId: 'hybrid-news-off',
  });
  assert.equal(result.items.length, 3);
  for (const entry of result.items) {
    assert.equal(entry.claims.length, 0);
    assert.equal(entry.entities.length, 0);
    assert.ok(entry.traceScore.provisional_local_score >= 0);
    assert.equal(entry.traceScore.overrides_canonical, false);
  }
  const batch = readBatchPackage(result.package);
  assert.ok(batch.items.every((item) => item.recordType === 'source_capture_request' || item.recordType === 'relationship_proposal'));
  assert.equal(batch.items.filter((item) => item.recordType === 'extraction_hint').length, 0);
});

test('submit attaches Cloudflare Access service-token headers without leaking secrets', async () => {
  const root = temporary();
  const store = new Store(join(root, 'state', 'catalogue.sqlite'));
  try {
    const input: KnowledgeBatchItemInput = {
      recordType: 'catalogue_record', proposedAction: 'create', canonicalUrl: 'https://example.com/catalogue/1',
      normalizedHash: 'a'.repeat(64), payload: { title: 'Catalogue fixture' },
    };
    const written = writeKnowledgeBatch(root, [input], { store, batchId: 'TRACE-KNOW-20261027-0001', localRunId: 'cf-headers', now: NOW() });
    const clientSecret = 'synthetic-cf-access-secret-value';
    let received: Record<string, string> = {};
    const fetchImpl: typeof fetch = async (_url, init) => {
      received = Object.fromEntries(new Headers(init?.headers).entries());
      return new Response(JSON.stringify({ ok: true, receipt: { id: 'r1' } }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const result = await submitBatch(written.path, {
      store, secret: 'synthetic-test-secret', operator: 'WorkerA@Example.com',
      timestamp: '1792900800000', nonce: '00000000-0000-4000-8000-000000000011',
      endpoint: 'https://worker.test/api/admin/knowledge/import', fetchImpl,
      cfAccessClientId: 'synthetic-cf-client-id.access', cfAccessClientSecret: clientSecret,
    });
    assert.equal(received['cf-access-client-id'], 'synthetic-cf-client-id.access');
    assert.equal(received['cf-access-client-secret'], clientSecret);
    assert.equal(received['x-trace-role'], 'importer');
    const serialised = JSON.stringify(result);
    assert.equal(serialised.includes(clientSecret), false, 'secret never appears in the result');
    assert.equal(Object.values(result.headers ?? {}).includes(clientSecret), false, 'secret never appears in result headers');
    const persisted = store.get('SELECT receipt_json FROM import_receipts LIMIT 1').receipt_json as string;
    assert.equal(persisted.includes(clientSecret), false, 'secret never reaches persisted receipts');

    // Environment fallback works and a partial pair is not sent.
    const previousId = process.env.CF_ACCESS_CLIENT_ID;
    const previousSecret = process.env.CF_ACCESS_CLIENT_SECRET;
    try {
      process.env.CF_ACCESS_CLIENT_ID = 'env-client-id.access';
      process.env.CF_ACCESS_CLIENT_SECRET = 'env-client-secret-value';
      const input2 = { ...input, canonicalUrl: 'https://example.com/catalogue/2' };
      const written2 = writeKnowledgeBatch(root, [input2], { store, batchId: 'TRACE-KNOW-20261027-0002', localRunId: 'cf-env', now: NOW() });
      received = {};
      await submitBatch(written2.path, {
        store, secret: 'synthetic-test-secret', operator: 'workera@example.com',
        timestamp: '1792900800000', nonce: '00000000-0000-4000-8000-000000000012',
        endpoint: 'https://worker.test/api/admin/knowledge/import', fetchImpl,
      });
      assert.equal(received['cf-access-client-id'], 'env-client-id.access');
      assert.equal(received['cf-access-client-secret'], 'env-client-secret-value');

      delete process.env.CF_ACCESS_CLIENT_SECRET;
      const written3 = writeKnowledgeBatch(root, [{ ...input, canonicalUrl: 'https://example.com/catalogue/3' }], { store, batchId: 'TRACE-KNOW-20261027-0003', localRunId: 'cf-partial', now: NOW() });
      received = {};
      await submitBatch(written3.path, {
        store, secret: 'synthetic-test-secret', operator: 'workera@example.com',
        timestamp: '1792900800000', nonce: '00000000-0000-4000-8000-000000000013',
        endpoint: 'https://worker.test/api/admin/knowledge/import', fetchImpl,
      });
      assert.equal(received['cf-access-client-id'], undefined);
      assert.equal(received['cf-access-client-secret'], undefined);
    } finally {
      if (previousId === undefined) delete process.env.CF_ACCESS_CLIENT_ID; else process.env.CF_ACCESS_CLIENT_ID = previousId;
      if (previousSecret === undefined) delete process.env.CF_ACCESS_CLIENT_SECRET; else process.env.CF_ACCESS_CLIENT_SECRET = previousSecret;
    }

    const failedBatch = writeKnowledgeBatch(root, [{ ...input, canonicalUrl: 'https://example.com/catalogue/4' }], { store, batchId: 'TRACE-KNOW-20261027-0004', localRunId: 'cf-error', now: NOW() });
    await assert.rejects(async () => {
      await submitBatch(failedBatch.path, {
        store, secret: 'synthetic-test-secret', operator: 'workera@example.com',
        timestamp: '1792900800000', nonce: '00000000-0000-4000-8000-000000000014',
        endpoint: 'https://worker.test/api/admin/knowledge/import',
        cfAccessClientId: 'synthetic-cf-client-id.access', cfAccessClientSecret: clientSecret,
        fetchImpl: async () => { throw new Error('synthetic transport failure'); },
      });
    }, (error: unknown) => error instanceof Error && !error.message.includes(clientSecret));
  } finally { store.close(); }
});
