import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonical, sha256 } from './core.ts';
import { createKnowledgeBatch, readBatchPackage } from './batch.ts';
import type { KnowledgeBatch, KnowledgeBatchManifest } from './batch.ts';
import { dataPath, validateDataRoot } from './paths.ts';
import { Store } from './store.ts';
import type { FetchImpl } from './local-llm.ts';

export const DEFAULT_IMPORT_PATH = '/api/admin/knowledge/import';
export const IMPORTER_ROLE = 'importer' as const;

export interface V1Identity {
  timestamp: string;
  nonce: string;
  operator: string;
}

export function canonicalV1Request(method: string, pathAndQuery: string, bodyHash: string, identity: V1Identity): string {
  if (method.toUpperCase() !== 'POST') throw new Error('TRACE importer signatures require POST');
  return ['v1', 'POST', pathAndQuery, identity.timestamp, identity.nonce, identity.operator.toLowerCase(), IMPORTER_ROLE, bodyHash].join('\n');
}

export function signV1(secret: string, method: string, pathAndQuery: string, body: string, identity: V1Identity): string {
  if (!secret) throw new Error('TRACE importer secret is required');
  return createHmac('sha256', secret).update(canonicalV1Request(method, pathAndQuery, sha256(body), identity)).digest('hex');
}

export const signImporterRequest = signV1;

export function verifyV1(secret: string, method: string, pathAndQuery: string, body: string, identity: V1Identity, suppliedSignature: string): boolean {
  if (!/^[a-f0-9]{64}$/.test(suppliedSignature)) return false;
  const expected = Buffer.from(signV1(secret, method, pathAndQuery, body, identity), 'utf8');
  const supplied = Buffer.from(suppliedSignature, 'utf8');
  return expected.length === supplied.length && timingSafeEqual(expected, supplied);
}

export const verifyV1Signature = verifyV1;

export interface SubmitOptions {
  endpoint?: string;
  baseUrl?: string;
  dryRun?: boolean;
  fetchImpl?: FetchImpl;
  secret?: string;
  operator?: string;
  timestamp?: string;
  nonce?: string;
  now?: () => Date;
  timeoutMs?: number;
  store?: Store;
  dataRoot?: string;
  databasePath?: string;
  cfAccessClientId?: string;
  cfAccessClientSecret?: string;
}

export interface SubmitResult {
  batchId: string;
  batchChecksum: string;
  dryRun: boolean;
  replayed: boolean;
  endpoint: string;
  url?: string;
  status?: number;
  receipt?: unknown;
  body?: string;
  headers?: Record<string, string>;
}

function responseText(response: Response, maxBytes = 1_048_576): Promise<string> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) return Promise.reject(new Error('Importer response exceeds byte cap'));
  if (!response.body) return response.text().then((text) => {
    if (Buffer.byteLength(text) > maxBytes) throw new Error('Importer response exceeds byte cap');
    return text;
  });
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  return (async () => {
    try {
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        bytes += part.value.byteLength;
        if (bytes > maxBytes) throw new Error('Importer response exceeds byte cap');
        chunks.push(part.value);
      }
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
    return Buffer.concat(chunks).toString('utf8');
  })();
}

function endpointUrl(options: SubmitOptions, dryRun: boolean): { raw: string; url: URL } {
  const raw = options.endpoint ?? process.env.TRACE_IMPORTER_ENDPOINT ?? DEFAULT_IMPORT_PATH;
  const base = options.baseUrl ?? process.env.TRACE_IMPORTER_BASE_URL ?? process.env.TRACE_IMPORTER_ORIGIN;
  let url: URL;
  try { url = new URL(raw, base ?? (dryRun ? 'http://127.0.0.1' : undefined)); }
  catch { throw new Error('Importer endpoint must be an absolute URL or a path with TRACE_IMPORTER_BASE_URL'); }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.hash) throw new Error('Unsafe importer endpoint');
  return { raw, url };
}

function existingReceipt(store: Store, manifest: KnowledgeBatchManifest): any {
  const byChecksum = store.get('SELECT * FROM import_receipts WHERE batch_checksum=?', manifest.batchChecksum);
  if (byChecksum) {
    if (byChecksum.batch_id !== manifest.batchId) throw new Error('Batch checksum is bound to a different batch');
    return byChecksum;
  }
  const byBatch = store.get('SELECT * FROM import_receipts WHERE batch_id=? LIMIT 1', manifest.batchId);
  if (byBatch) throw new Error('Batch id was already accepted with different content');
  return null;
}

function parseReceipt(text: string): unknown {
  if (!text) return { receipt: null };
  try { return JSON.parse(text); } catch { return { receipt: text }; }
}

function normaliseBatch(value: string | KnowledgeBatch): KnowledgeBatch {
  if (typeof value === 'string') return readBatchPackage(value);
  const expected = createKnowledgeBatch(value.items, {
    batchId: value.manifest.batchId, localRunId: value.manifest.localRunId, createdAt: value.manifest.createdAt,
    producer: value.manifest.producer, now: new Date(value.manifest.createdAt),
  });
  if (value.itemsJsonl !== expected.itemsJsonl || canonical(value.manifest) !== canonical(expected.manifest)) throw new Error('Knowledge batch object is inconsistent');
  return expected;
}

/** Submit a verified local package.  No secret is included in errors or results. */
export async function submitBatch(value: string | KnowledgeBatch, options: SubmitOptions = {}): Promise<SubmitResult> {
  const batch = normaliseBatch(value);
  const dryRun = options.dryRun ?? false;
  const { raw, url } = endpointUrl(options, dryRun);
  const now = options.now ?? (() => new Date());
  const timestamp = options.timestamp ?? String(now().getTime());
  const nonce = options.nonce ?? randomUUID();
  const operator = options.operator ?? process.env.TRACE_IMPORTER_OPERATOR ?? process.env.TRACE_OPERATOR ?? 'importer@workstation.local';
  if (!/^\d{13}$/.test(timestamp) || !nonce || /[\r\n]/.test(nonce) || !operator || operator.length > 200 || /[\r\n]/.test(operator)) throw new Error('Invalid importer identity');
  // The signature covers the exact transmitted JSON bytes.  Package files are
  // already canonical, so JSON.stringify retains their deterministic key order.
  const body = JSON.stringify({ manifest: batch.manifest, items: batch.items });
  const secret = options.secret ?? process.env.TRACE_IMPORTER_SECRET ?? process.env.TRACE_INTERNAL_SERVICE_SECRET ?? '';
  if (!secret && !dryRun) throw new Error('TRACE_IMPORTER_SECRET or TRACE_INTERNAL_SERVICE_SECRET is required');
  const identity = { timestamp, nonce, operator };
  const pathAndQuery = url.pathname + url.search;
  const signature = secret ? signV1(secret, 'POST', pathAndQuery, body, identity) : null;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Trace-Operator': operator,
    'X-Trace-Role': IMPORTER_ROLE,
    'X-Trace-Timestamp': timestamp,
    'X-Trace-Nonce': nonce,
    ...(signature ? { 'X-Trace-Signature': signature } : {}),
  };
  const cfAccessClientId = (options.cfAccessClientId ?? process.env.CF_ACCESS_CLIENT_ID ?? '').trim();
  const cfAccessClientSecret = (options.cfAccessClientSecret ?? process.env.CF_ACCESS_CLIENT_SECRET ?? '').trim();
  if (/[\r\n]/.test(cfAccessClientId) || /[\r\n]/.test(cfAccessClientSecret)) {
    throw new Error('Invalid Cloudflare Access service token');
  }
  const requestHeaders: Record<string, string> = cfAccessClientId && cfAccessClientSecret
    ? { ...headers, 'CF-Access-Client-Id': cfAccessClientId, 'CF-Access-Client-Secret': cfAccessClientSecret }
    : headers;
  // `headers` in the result is metadata only: service-token credentials are
  // sent on the wire but never returned, logged, or persisted in receipts.
  const base: SubmitResult = { batchId: batch.manifest.batchId, batchChecksum: batch.manifest.batchChecksum, dryRun, replayed: false, endpoint: raw, body, headers };
  if (dryRun) return { ...base, url: url.toString() };

  let store = options.store;
  let owned = false;
  if (!store) {
    const root = validateDataRoot(options.dataRoot);
    const databasePath = options.databasePath ?? dataPath(root, 'state', 'catalogue.sqlite');
    mkdirSync(dirname(databasePath), { recursive: true });
    store = new Store(databasePath);
    owned = true;
  }
  try {
    const prior = existingReceipt(store, batch.manifest);
    if (prior) return { ...base, replayed: true, status: Number(prior.response_status), receipt: parseReceipt(prior.receipt_json) };
    const fetcher = options.fetchImpl ?? globalThis.fetch;
    const controller = new AbortController();
    const timeoutMs = options.timeoutMs ?? 30_000;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000) throw new Error('Invalid importer timeout');
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response: Response;
    try {
      response = await fetcher(url, { method: 'POST', headers: requestHeaders, body, redirect: 'error', signal: controller.signal });
    } finally { clearTimeout(timer); }
    if (!response.ok) {
      const errBody = await responseText(response, 4096).catch(() => '');
      const parsedErr = parseReceipt(errBody) as { error?: unknown };
      const code = typeof parsedErr?.error === 'string' ? ` (${parsedErr.error})` : '';
      throw new Error(`Importer HTTP ${response.status}${code}`);
    }
    const receipt = parseReceipt(await responseText(response));
    const receivedAt = now().toISOString();
    store.run('INSERT INTO import_receipts(batch_id,batch_checksum,receipt_json,response_status,received_at) VALUES(?,?,?,?,?) ON CONFLICT(batch_id,batch_checksum) DO NOTHING',
      batch.manifest.batchId, batch.manifest.batchChecksum, canonical(receipt), response.status, receivedAt);
    return { ...base, url: url.toString(), status: response.status, replayed: Boolean((receipt as { replayed?: unknown })?.replayed), receipt };
  } finally {
    if (owned) store.close();
  }
}

export class ImporterClient {
  constructor(private readonly options: SubmitOptions = {}) {}
  submit(value: string | KnowledgeBatch): Promise<SubmitResult> { return submitBatch(value, this.options); }
}

async function main(args: string[]): Promise<void> {
  const flags = new Map<string, string>();
  const booleans = new Set(['--dry-run']);
  const values = new Set(['--package', '--dir', '--data-root', '--endpoint', '--base-url', '--operator']);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (booleans.has(arg)) { if (flags.has(arg)) throw new Error('Repeated CLI option'); flags.set(arg, 'true'); continue; }
    if (!values.has(arg) || flags.has(arg) || !args[i + 1] || args[i + 1].startsWith('--')) throw new Error('Unknown or incomplete submit option');
    flags.set(arg, args[++i]);
  }
  const directory = flags.get('--package') ?? flags.get('--dir');
  if (!directory) throw new Error('submit requires --package <batch-directory>');
  const result = await submitBatch(resolve(directory), {
    dryRun: flags.has('--dry-run'), endpoint: flags.get('--endpoint'), baseUrl: flags.get('--base-url'),
    operator: flags.get('--operator'), dataRoot: flags.get('--data-root'),
  });
  // Deliberately emit only non-secret request metadata and the durable receipt.
  console.log(canonical({ batchId: result.batchId, batchChecksum: result.batchChecksum, dryRun: result.dryRun, replayed: result.replayed, endpoint: result.endpoint, status: result.status ?? null, receipt: result.receipt ?? null }));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => { console.error(error instanceof Error ? error.message : 'Importer submission failed'); process.exitCode = 1; });
}
