import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_DATA_ROOT, dataPath, validateDataRoot } from '../paths.ts';
import { LocalStorage } from '../storage.ts';
import { LocalLLMProvider, LocalLlmValidationError } from '../local-llm.ts';
import { batchChecksum, createKnowledgeBatch, idempotencyKeyFor, readBatchPackage, writeKnowledgeBatch } from '../batch.ts';
import type { KnowledgeBatchItemInput } from '../batch.ts';
import { signV1, submitBatch, verifyV1 } from '../submit.ts';
import { Store } from '../store.ts';
import { canonical, sha256 } from '../core.ts';

// Importing the shared helper disables accidental real network access.
import './helpers.ts';

const testRoot = fileURLToPath(new URL('../.state/tests/', import.meta.url));
mkdirSync(testRoot, { recursive: true });
const temporary = (): string => mkdtempSync(join(testRoot, 'workstation-'));
const hash = 'a'.repeat(64);
const item = (suffix = ''): KnowledgeBatchItemInput => ({
  recordType: 'catalogue_record', proposedAction: 'create', canonicalUrl: `https://example.test/source${suffix}`,
  normalizedHash: hash, payload: { value: suffix || 'one' },
});

test('Linux storage defaults to /mnt and uses portable paths', () => {
  assert.equal(DEFAULT_DATA_ROOT, '/mnt/trace-data/local-acquisition');
  assert.equal(validateDataRoot('/mnt/trace-data/local-acquisition', 'linux'), '/mnt/trace-data/local-acquisition');
  for (const value of ['relative', 'D:\\TRACE\\local-acquisition', 'C:\\TRACE']) assert.throws(() => validateDataRoot(value, 'linux'));
  const root = temporary();
  const storage = new LocalStorage(root);
  assert.equal(storage.path('state/catalogue.sqlite'), join(root, 'state', 'catalogue.sqlite'));
  assert.equal(dataPath(root, 'reports', 'daily.json'), join(root, 'reports', 'daily.json'));
  assert.throws(() => dataPath(root, '../escape'));
  for (const value of Object.values(storage.environment())) assert.ok(value!.startsWith(root));
});

test('local LLM extracts only exact source-grounded spans and marks review pending', async () => {
  const source = 'WorkerA added CPU support.';
  const start = source.indexOf('WorkerA');
  const end = start + 'WorkerA'.length;
  let request: any;
  const provider = new LocalLLMProvider({ fetchImpl: async (_url, init) => {
    request = JSON.parse(String(init?.body));
    return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({
      claims: [{ claim: 'CPU support was added', start, end, quote: 'WorkerA', reviewer_required: false, review_state: 'accepted' }],
      entities: [{ entity: 'WorkerA', start, end, quote: 'WorkerA', reviewer_required: false, review_state: 'accepted' }],
    }) } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  } });
  const result = await provider.triage(source);
  assert.equal(result.claims[0].start, start);
  assert.equal(result.claims[0].end, end);
  assert.equal(source.slice(result.claims[0].start, result.claims[0].end), 'WorkerA');
  assert.equal(result.entities[0].reviewer_required, true);
  assert.equal(result.entities[0].review_state, 'pending');
  assert.equal(request.model, 'nemochonk');
  assert.equal(request.max_tokens, 2048);
});

test('local LLM rejects ungrounded spans without trying a fallback', async () => {
  let calls = 0;
  const provider = new LocalLLMProvider({ fallbackUrl: 'http://127.0.0.1:8082/v1/chat/completions', fetchImpl: async () => {
    calls++;
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ claims: [{ claim: 'fabricated', start: 0, end: 4, quote: 'wrong' }] }) } }] }), { status: 200 });
  } });
  await assert.rejects(() => provider.triage('WorkerA'), LocalLlmValidationError);
  assert.equal(calls, 1);
});

test('trace-know-batch-v1 checksum and idempotency keys are deterministic', () => {
  const options = { batchId: 'TRACE-KNOW-20261025-0001', localRunId: 'run-fixed', now: new Date('2026-10-25T22:00:00Z') };
  const a = createKnowledgeBatch([item('b'), item('a')], options);
  const b = createKnowledgeBatch([item('a'), item('b')], options);
  assert.equal(a.manifest.schemaVersion, 'trace-know-batch-v1');
  assert.equal(a.manifest.recordCount, 2);
  assert.equal(a.manifest.itemsSha256, sha256(a.itemsJsonl));
  assert.equal(a.manifest.batchChecksum, batchChecksum(a.manifest));
  assert.deepEqual(a, b);
  const expected = sha256(`catalogue_record|https://example.test/sourcea|${hash}|create`);
  assert.equal(a.items.find((entry) => entry.canonicalUrl.endsWith('a'))!.idempotencyKey, expected);
  assert.equal(idempotencyKeyFor(item('a')), expected);
  const directory = temporary();
  const written = writeKnowledgeBatch(directory, [item('a')], options);
  assert.deepEqual(readBatchPackage(written.path), readBatchPackage(written.path));
  assert.equal(readBatchPackage(written.path).manifest.batchChecksum, writeKnowledgeBatch(directory, [item('a')], options).batch.manifest.batchChecksum);
  assert.equal(written.batch.items[0].itemId, 'TRACE-KNOW-20261025-0001-0001');
  assert.equal((written.batch.manifest.producer as any).system, 'trace-local-acquisition');
});

test('batch verification rejects modified JSONL and cannot be bypassed by review flags', () => {
  const directory = temporary();
  const written = writeKnowledgeBatch(directory, [item()], { batchId: 'TRACE-KNOW-20261025-0001', localRunId: 'run-tamper', now: new Date('2026-10-25T22:00:00Z') });
  writeFileSync(join(written.path, 'items.jsonl'), '{}\n');
  assert.throws(() => readBatchPackage(written.path));
  assert.throws(() => createKnowledgeBatch([{ ...item(), reviewerRequired: false }]), /bypass/);
});

test('TRACE v1 HMAC uses the exact canonical request and verifies tampering', () => {
  const secret = 'synthetic-test-secret';
  const body = '{"hello":"world"}';
  const identity = { timestamp: '1792900800000', nonce: '00000000-0000-4000-8000-000000000001', operator: 'WorkerA@Example.com' };
  const path = '/api/admin/knowledge/import?mode=test';
  const canonicalRequest = ['v1', 'POST', path, identity.timestamp, identity.nonce, 'workera@example.com', 'importer', sha256(body)].join('\n');
  const expected = createHmac('sha256', secret).update(canonicalRequest).digest('hex');
  assert.equal(signV1(secret, 'POST', path, body, identity), expected);
  assert.equal(verifyV1(secret, 'POST', path, body, identity, expected), true);
  assert.equal(verifyV1(secret, 'POST', path, body + ' ', identity, expected), false);
});

test('mock HTTP submit persists receipts and replays without another request', async () => {
  const root = temporary();
  const store = new Store(join(root, 'state', 'catalogue.sqlite'));
  try {
    const written = writeKnowledgeBatch(root, [item()], { store, batchId: 'TRACE-KNOW-20261025-0001', localRunId: 'run-submit', now: new Date('2026-10-25T22:00:00Z') });
    let calls = 0;
    let received: any;
    const fetchImpl: typeof fetch = async (url, init) => {
      calls++;
      received = { url: String(url), init };
      return new Response(JSON.stringify({ accepted: true, receipt: { id: 'receipt-1' } }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const options = { store, secret: 'synthetic-test-secret', operator: 'WorkerA@Example.com', timestamp: '1792900800000', nonce: '00000000-0000-4000-8000-000000000002', endpoint: 'https://worker.test/api/admin/knowledge/import?mode=test', fetchImpl };
    const first = await submitBatch(written.path, options);
    assert.equal(first.status, 200);
    assert.equal(first.replayed, false);
    assert.equal(calls, 1);
    const headers = new Headers(received.init.headers);
    assert.equal(headers.get('X-Trace-Role'), 'importer');
    assert.equal(verifyV1(options.secret, 'POST', '/api/admin/knowledge/import?mode=test', received.init.body, { timestamp: options.timestamp, nonce: options.nonce, operator: options.operator }, headers.get('X-Trace-Signature')!), true);
    assert.equal(store.get('SELECT count(*) AS n FROM import_receipts').n, 1);
    const second = await submitBatch(written.path, { ...options, fetchImpl: async () => { throw new Error('replay must not fetch'); } });
    assert.equal(second.replayed, true);
    assert.deepEqual(second.receipt, first.receipt);
    assert.equal(calls, 1);
  } finally { store.close(); }
});
