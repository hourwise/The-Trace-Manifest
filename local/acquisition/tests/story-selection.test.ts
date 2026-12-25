import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runNewsTriage } from '../news-triage.ts';
import { keywordScore, scoreForReaders, selectForDesk } from '../story-selection.ts';

const item = (key: string, title: string, source = 'Feed', publishedAt = '2026-12-24T00:00:00Z') => ({ key, title, summary: '', source, publishedAt });

test('the desk gets the best stories first and no source can fill it', () => {
  const items = [item('a', 'low'), item('b', 'top'), item('c', 'second'), item('d', 'other', 'Else')];
  const scores = new Map([['a', 3], ['b', 9], ['c', 8], ['d', 7]]);
  assert.deepEqual(selectForDesk(items, scores, { limit: 5, minScore: 6, perSource: 1 }).map((i) => i.key), ['b', 'd']);
});

test('shopping scores zero and open weights score well without a model', () => {
  assert.equal(keywordScore(item('a', '25 thoughtful digital gifts for AI fans')), 0);
  assert.ok(keywordScore(item('b', 'Z.ai opens weights: open-weight GLM')) >= 6);
});

test('an unavailable model falls back to keyword scores', async () => {
  const items = [item('a', 'Open-weight model released')];
  const { scores, modelScored } = await scoreForReaders(items, { url: 'http://127.0.0.1:1', model: 'm', fetchImpl: async () => { throw new Error('down'); } });
  assert.equal(modelScored, 0);
  assert.equal(scores.get('a'), keywordScore(items[0]));
});

test('a good story that missed the cut is offered again; sent and old ones are not', async () => {
  const root = mkdtempSync(join(tmpdir(), 'trace-select-'));
  const feed = (entries: Array<[string, string]>) => `<?xml version="1.0"?><rss version="2.0"><channel><title>T</title>${entries
    .map(([name, date]) => `<item><title>${name} story about AI</title><link>https://example.com/${name}</link><description>${name} text for the story.</description><pubDate>${date}</pubDate></item>`).join('')}</channel></rss>`;
  const run = (day: string, entries: Array<[string, string]>, high: string[]) => runNewsTriage({
    dataRoot: root,
    fixtures: [{ feed: { id: 'f', name: 'F', url: 'https://example.com/feed' }, xml: feed(entries) }],
    now: () => new Date(day),
    scoreStories: async (items) => new Map(items.map((i) => [i.key, high.some((name) => i.title.startsWith(name)) ? 9 : 1])),
  });
  const sent = (path: string) => readFileSync(join(path, 'items.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    .filter((r) => r.recordType === 'source_capture_request').map((r) => r.canonicalUrl).sort();
  const fresh = 'Thu, 24 Dec 2026 00:00:00 GMT';
  try {
    const first = await run('2026-12-24T04:30:00Z', [['alpha', fresh], ['beta', fresh], ['ancient', 'Mon, 27 Jul 2026 00:00:00 GMT']], ['alpha', 'ancient']);
    assert.deepEqual(sent(first.package), ['https://example.com/alpha']);
    const second = await run('2026-12-25T04:30:00Z', [['gamma', fresh]], ['alpha', 'beta', 'gamma']);
    assert.deepEqual(sent(second.package), ['https://example.com/beta', 'https://example.com/gamma']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
