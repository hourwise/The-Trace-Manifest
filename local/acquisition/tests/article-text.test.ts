import assert from 'node:assert/strict';
import test from 'node:test';
import { createArticleReader, extractArticleText } from '../article-text.ts';
import { recallTraceMemory, validMemoryRows } from '../editorial-pipeline/trace-memory.ts';
import { retrieveRecallFirstEngramRows } from '../editorial-pipeline/stage1-engram-brief.ts';
import { groundedSummary, keepGroundedTriage, LocalLLMProvider } from '../local-llm.ts';

const para = 'The new engine release adds a faster backend for older graphics cards &amp; laptops. '.repeat(4);
const page = `<html><nav><p>${'menu '.repeat(30)}</p></nav><article><script>var a="<p>x</p>"</script><p>${para}</p><p>${para.replace('new', 'second')}</p></article></html>`;

test('article text keeps prose and drops menus and scripts', () => {
  const text = extractArticleText(page);
  assert.ok(text.includes('cards & laptops'));
  assert.ok(!/menu|var a/.test(text));
  assert.equal(extractArticleText('<p>Too short to be an article, really.</p>'), '');
});

test('article reader obeys robots.txt', async () => {
  const reader = (robots: string) => createArticleReader({ hostGapMs: 0, sleep: async () => {}, fetchImpl: (async (url: any) =>
    new Response(String(url).endsWith('robots.txt') ? robots : page, { status: 200, headers: { 'content-type': 'text/html' } })) as typeof fetch });
  assert.equal(await reader('User-agent: *\nDisallow: /')('https://example.com/a'), '');
  assert.ok((await reader('')('https://example.com/a')).length > 300);
});

test('one misquoted candidate no longer loses the others; none grounded still fails', () => {
  const kept = keepGroundedTriage({ claims: [{ claim: 'a', quote: 'fast' }, { claim: 'b', quote: 'invented' }], entities: [] }, 'It is fast.');
  assert.deepEqual(kept.claims.map((c) => c.claim), ['a']);
  assert.throws(() => keepGroundedTriage({ claims: [{ claim: 'b', quote: 'invented' }], entities: [] }, 'It is fast.'));
});

test('a summary with a figure the source lacks is refused', async () => {
  const source = 'Acme says its model is 2.5 times faster on 1,024 tokens.';
  assert.ok(groundedSummary('Acme claims its model runs 2.5 times faster on 1024 tokens.', source));
  assert.equal(groundedSummary('Acme claims its model runs 3 times faster than before.', source), undefined);
  const provider = new LocalLLMProvider({ fetchImpl: async () => new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content:
    JSON.stringify({ summary: 'Acme says its new model is 2.5 times faster.', claims: [{ claim: 'faster', quote: '2.5 times faster' }], entities: [] }) } }] })) });
  assert.equal((await provider.triage(source)).summary, 'Acme says its new model is 2.5 times faster.');
});

test('earlier coverage is recalled by rare shared names, never the story itself', () => {
  const filler = Array.from({ length: 200 }, (_, i) => ({ kind: 'story' as const, id: `9${i}`, title: `Vendor${i} ships tool${i} update`, body: '', date: '2026-01-01', url: null }));
  const memory = [...filler,
    { kind: 'story' as const, id: '1', title: 'Moonshot AI releases Kimi K3.1 Pro weights', body: 'Earlier.', date: '2026-11-01', url: 'https://a.test/1' },
    { kind: 'story' as const, id: '2', title: 'Kimi K3.2 Flash documentation from Moonshot AI', body: 'Same.', date: '2026-12-01', url: 'https://a.test/2' },
    { kind: 'guide' as const, id: 'knowledge-q', title: 'What is quantization?', body: 'x', date: '2026-07-01', url: null }];
  const rows = recallTraceMemory(memory, { headline: 'Moonshot AI releases Kimi K3.2 Flash', text: 'Moonshot says Kimi is faster.', excludeId: '2' });
  assert.deepEqual(rows.map((r) => r.row_id), ['ENGRAM-STORY-1']);
  assert.deepEqual(validMemoryRows([{ id: 5, title: 'x' }, null]), []);
});

test('hardware records are recalled only when the story names them', () => {
  assert.deepEqual(retrieveRecallFirstEngramRows('Storing weights in lower precision during training reduces forgetting').filter((r) => r.table === 'hardware_profiles'), []);
  assert.ok(retrieveRecallFirstEngramRows('Benchmarks on the RTX 3090 with CUDA').some((r) => /3090/.test(r.row_id)));
});

test('recalled records carry real figures and never the word undefined', () => {
  const rows = retrieveRecallFirstEngramRows('llama.cpp runs Qwen 3.8 Flash Next on an RTX 3060 and a Tesla P40', 40);
  assert.ok(rows.length > 0);
  for (const row of rows) assert.doesNotMatch(`${row.row_id} ${row.verbatim_text}`, /undefined|null/);
  assert.match(rows.find((r) => r.row_id === 'ENGRAM-HW-rtx-3060-12gb')!.verbatim_text, /memory: 12 GB/);
  assert.match(rows.find((r) => r.row_id === 'ENGRAM-ENG-llama-cpp')!.verbatim_text, /backends: CUDA/);
});
