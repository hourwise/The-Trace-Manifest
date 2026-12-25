import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { canonical, sha256 } from './core.ts';
import type { Store } from './store.ts';

export const KNOWLEDGE_BATCH_SCHEMA = 'trace-know-batch-v1' as const;
export const RECORD_TYPES = ['source_capture_request', 'extraction_hint', 'catalogue_record', 'relationship_proposal'] as const;
export const PROPOSED_ACTIONS = ['create', 'new_version', 'supersede_proposal', 'withdrawal_proposal', 'correction_proposal'] as const;

export type RecordType = typeof RECORD_TYPES[number];
export type ProposedAction = typeof PROPOSED_ACTIONS[number];

export interface BatchProducer {
  system: string;
  version: string;
  normalizationPolicy: string;
  hashSemantics: string;
}

export interface KnowledgeBatchItem {
  itemId: string;
  idempotencyKey: string;
  recordType: RecordType;
  proposedAction: ProposedAction;
  canonicalUrl: string;
  normalizedHash: string;
  reviewerRequired: true;
  payload: Record<string, unknown>;
}

export type KnowledgeBatchItemInput = Omit<KnowledgeBatchItem, 'itemId' | 'idempotencyKey' | 'reviewerRequired'> & {
  itemId?: string;
  idempotencyKey?: string;
  reviewerRequired?: boolean;
};

export interface KnowledgeBatchManifest {
  schemaVersion: typeof KNOWLEDGE_BATCH_SCHEMA;
  batchId: string;
  localRunId: string;
  createdAt: string;
  producer: BatchProducer | string;
  recordCount: number;
  byteCount: number;
  itemsSha256: string;
  batchChecksum: string;
  items: 'items.jsonl';
}

export interface KnowledgeBatch {
  manifest: KnowledgeBatchManifest;
  items: KnowledgeBatchItem[];
  itemsJsonl: string;
}

export interface BatchOptions {
  out?: string;
  store?: Store;
  now?: Date;
  createdAt?: string;
  localRunId?: string;
  batchId?: string;
  producer?: BatchProducer | string;
}

export const DEFAULT_BATCH_PRODUCER: BatchProducer = Object.freeze({
  system: 'trace-local-acquisition', version: '0.1.0',
  normalizationPolicy: 'source-normalized-html-v3', hashSemantics: 'normalized_content_v3',
});

export function idempotencyKeyFor(input: Pick<KnowledgeBatchItem, 'recordType' | 'canonicalUrl' | 'normalizedHash' | 'proposedAction'>): string {
  return sha256(`${input.recordType}|${input.canonicalUrl}|${input.normalizedHash}|${input.proposedAction}`);
}
export const idempotencyKey = idempotencyKeyFor;

function validateIdentity(item: Pick<KnowledgeBatchItem, 'recordType' | 'canonicalUrl' | 'normalizedHash' | 'proposedAction'>): void {
  if (!RECORD_TYPES.includes(item.recordType)) throw new Error('Invalid knowledge batch recordType');
  if (!PROPOSED_ACTIONS.includes(item.proposedAction)) throw new Error('Invalid knowledge batch proposedAction');
  if (!/^[a-f0-9]{64}$/.test(item.normalizedHash)) throw new Error('normalizedHash must be SHA-256 hex');
  let url: URL;
  try { url = new URL(item.canonicalUrl); } catch { throw new Error('Invalid canonicalUrl'); }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.hash || /\s/.test(item.canonicalUrl)) {
    throw new Error('canonicalUrl must be an absolute HTTP(S) URL without credentials or fragment');
  }
}

function contentItemIdentity(item: KnowledgeBatchItemInput): string {
  return sha256(canonical({
    idempotencyKey: item.idempotencyKey ?? idempotencyKeyFor(item), recordType: item.recordType,
    canonicalUrl: item.canonicalUrl, normalizedHash: item.normalizedHash, proposedAction: item.proposedAction, payload: item.payload,
  }));
}

/** Validate one item; batch creation replaces any provisional id with its ordinal id. */
export function makeBatchItem(input: KnowledgeBatchItemInput): KnowledgeBatchItem {
  validateIdentity(input);
  if (!input.payload || typeof input.payload !== 'object' || Array.isArray(input.payload)) throw new Error('Batch item payload must be an object');
  const payload = JSON.parse(canonical(input.payload)) as Record<string, unknown>;
  if (input.reviewerRequired === false || payload.reviewer_required === false || payload.reviewerRequired === false || payload.review_state === 'accepted') {
    throw new Error('Batch items cannot bypass human review');
  }
  payload.reviewer_required = true;
  payload.review_state = 'pending';
  const key = input.idempotencyKey ?? idempotencyKeyFor(input);
  if (key !== idempotencyKeyFor(input)) throw new Error('Batch item idempotency key mismatch');
  const provisional = { ...input, idempotencyKey: key, payload };
  const contentId = contentItemIdentity(provisional);
  if (input.itemId && !/^[a-f0-9]{64}$/.test(input.itemId) && !/^TRACE-KNOW-\d{8}-\d{4}-\d{4}$/.test(input.itemId)) throw new Error('Invalid itemId');
  if (input.itemId && /^[a-f0-9]{64}$/.test(input.itemId) && input.itemId !== contentId) throw new Error('Batch item identity mismatch');
  return { ...provisional, itemId: input.itemId ?? contentId, reviewerRequired: true } as KnowledgeBatchItem;
}
export const normalizeBatchItem = makeBatchItem;

export function batchChecksum(manifest: Omit<KnowledgeBatchManifest, 'batchChecksum'> & { batchChecksum?: string }): string {
  const { batchChecksum: _checksum, ...withoutChecksum } = manifest;
  return sha256(`${canonical(withoutChecksum)}\n${manifest.itemsSha256}`);
}

export function itemsBytes(items: KnowledgeBatchItem[]): string {
  return items.map((item) => canonical(item)).join('\n') + (items.length ? '\n' : '');
}

function validBatchId(value: string): boolean { return /^TRACE-KNOW-\d{8}-\d{4}$/.test(value); }

function nextBatchId(out: string | undefined, now: Date, store?: Store): string {
  const day = now.toISOString().slice(0, 10).replaceAll('-', '');
  let number = 1;
  if (store) number = Number(store.get('SELECT coalesce(max(number),0)+1 AS n FROM knowledge_batches WHERE day=?', day)?.n ?? 1);
  else if (out && existsSync(out)) {
    for (const name of readdirSync(out)) {
      const match = new RegExp(`^TRACE-KNOW-${day}-(\\d{4})$`).exec(name);
      if (match) number = Math.max(number, Number(match[1]) + 1);
    }
  }
  if (number > 9999) throw new Error('Daily knowledge batch sequence exhausted');
  return `TRACE-KNOW-${day}-${String(number).padStart(4, '0')}`;
}

function validateProducer(producer: BatchProducer | string): BatchProducer | string {
  if (typeof producer === 'string') {
    if (!producer || producer.length > 200) throw new Error('Invalid batch producer');
    return producer;
  }
  if (!producer || typeof producer !== 'object' || !producer.system || !producer.version || !producer.normalizationPolicy || !producer.hashSemantics) throw new Error('Invalid batch producer');
  return JSON.parse(canonical(producer)) as BatchProducer;
}

export function createKnowledgeBatch(input: Array<KnowledgeBatchItem | KnowledgeBatchItemInput>, options: BatchOptions = {}): KnowledgeBatch {
  const prepared = input.map((item) => {
    const { itemId: _provisional, ...content } = makeBatchItem(item);
    return content;
  }).sort((a, b) => a.idempotencyKey.localeCompare(b.idempotencyKey) || canonical(a).localeCompare(canonical(b)));
  // The importer identity contains only source/action fields. Collapse multiple
  // extraction slots deterministically instead of emitting duplicate keys.
  const unique = prepared.filter((item, index) => index === 0 || item.idempotencyKey !== prepared[index - 1].idempotencyKey);
  const now = options.now ?? new Date();
  if (!Number.isFinite(now.getTime())) throw new Error('Invalid batch clock');
  const createdAt = options.createdAt ?? now.toISOString();
  if (!Number.isFinite(Date.parse(createdAt))) throw new Error('Invalid batch createdAt');
  const batchId = options.batchId ?? nextBatchId(options.out, now, options.store);
  if (!validBatchId(batchId)) throw new Error('Invalid batchId');
  const localRunId = options.localRunId ?? randomUUID();
  if (!localRunId || localRunId.length > 200 || /[\r\n\0]/.test(localRunId)) throw new Error('Invalid localRunId');
  const items: KnowledgeBatchItem[] = unique.map((item, index) => ({ ...item, itemId: `${batchId}-${String(index + 1).padStart(4, '0')}` }));
  const body = itemsBytes(items);
  const manifestWithoutChecksum = {
    schemaVersion: KNOWLEDGE_BATCH_SCHEMA, batchId, localRunId, createdAt,
    producer: validateProducer(options.producer ?? DEFAULT_BATCH_PRODUCER), recordCount: items.length,
    byteCount: Buffer.byteLength(body, 'utf8'), itemsSha256: sha256(body), items: 'items.jsonl' as const,
  };
  const manifest: KnowledgeBatchManifest = { ...manifestWithoutChecksum, batchChecksum: batchChecksum(manifestWithoutChecksum) };
  return { manifest, items, itemsJsonl: body };
}
export const buildKnowledgeBatch = createKnowledgeBatch;

function packageDirectory(out: string, batchId: string): string {
  const root = resolve(out);
  return basename(root) === batchId ? root : join(root, batchId);
}

export function writeKnowledgeBatch(out: string, input: Array<KnowledgeBatchItem | KnowledgeBatchItemInput>, options: BatchOptions = {}): { batch: KnowledgeBatch; path: string } {
  const batch = createKnowledgeBatch(input, { ...options, out });
  const directory = packageDirectory(out, batch.manifest.batchId);
  const stage = `${directory}.partial-${process.pid}`;
  mkdirSync(resolve(out), { recursive: true });
  if (existsSync(directory)) {
    const existing = readBatchPackage(directory);
    if (canonical(existing.manifest) !== canonical(batch.manifest) || existing.itemsJsonl !== batch.itemsJsonl) throw new Error('Existing knowledge batch differs from requested bytes');
    return { batch: existing, path: directory };
  }
  mkdirSync(stage, { recursive: true });
  try {
    writeFileSync(join(stage, 'manifest.json'), canonical(batch.manifest) + '\n', 'utf8');
    writeFileSync(join(stage, 'items.jsonl'), batch.itemsJsonl, 'utf8');
    readBatchPackage(stage);
    if (options.store) {
      const day = batch.manifest.createdAt.slice(0, 10).replaceAll('-', '');
      options.store.run('INSERT INTO knowledge_batches(batch_id,day,number,items_sha256) VALUES(?,?,?,?) ON CONFLICT(batch_id) DO NOTHING',
        batch.manifest.batchId, day, Number(batch.manifest.batchId.slice(-4)), batch.manifest.itemsSha256);
    }
    renameSync(stage, directory);
  } catch (error) {
    if (existsSync(stage)) rmSync(stage, { recursive: true, force: true });
    throw error;
  }
  return { batch, path: directory };
}
export const packageKnowledgeBatch = writeKnowledgeBatch;

export function readBatchPackage(directory: string): KnowledgeBatch {
  const manifest = JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8')) as KnowledgeBatchManifest;
  if (manifest.schemaVersion !== KNOWLEDGE_BATCH_SCHEMA || !validBatchId(manifest.batchId) || manifest.items !== 'items.jsonl') throw new Error('Invalid knowledge batch manifest');
  const itemsJsonl = readFileSync(join(directory, 'items.jsonl'), 'utf8');
  const items = itemsJsonl.split('\n').filter(Boolean).map((line) => makeBatchItem(JSON.parse(line) as KnowledgeBatchItem));
  const expected = createKnowledgeBatch(items, { batchId: manifest.batchId, localRunId: manifest.localRunId,
    createdAt: manifest.createdAt, producer: manifest.producer, now: new Date(manifest.createdAt) });
  if (manifest.recordCount !== items.length || manifest.byteCount !== Buffer.byteLength(itemsJsonl) || manifest.itemsSha256 !== sha256(itemsJsonl)) throw new Error('Knowledge batch item count, byte count or digest mismatch');
  if (canonical(manifest) !== canonical(expected.manifest) || itemsJsonl !== expected.itemsJsonl) throw new Error('Knowledge batch checksum or canonical bytes mismatch');
  return { manifest, items, itemsJsonl };
}
export const verifyKnowledgeBatch = readBatchPackage;
