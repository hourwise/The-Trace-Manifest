import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { acquireGithub, acquireHF } from './adapters.ts';
import { canonical, sha256, source, validateDocument } from './core.ts';
import type { Candidate, Document } from './core.ts';
import { extract } from './extract.ts';
import { SafeHttp } from './http.ts';
import { LocalLLMProvider, MockLocalLLMProvider } from './local-llm.ts';
import type { LocalTriageResult } from './local-llm.ts';
import type { FetchImpl } from './local-llm.ts';
import { writeKnowledgeBatch } from './batch.ts';
import type { KnowledgeBatchItemInput } from './batch.ts';
import { dataPath } from './paths.ts';
import { LocalStorage } from './storage.ts';
import { Store } from './store.ts';

export { createKnowledgeBatch, writeKnowledgeBatch, readBatchPackage, batchChecksum, idempotencyKeyFor } from './batch.ts';
export type { KnowledgeBatchItem, KnowledgeBatchManifest, KnowledgeBatch } from './batch.ts';

export type LlmMode = 'off' | 'local' | 'mock';

export interface TriageOptions {
  dataRoot?: string;
  out?: string;
  fixtures?: Document[];
  fixturePath?: string;
  live?: boolean;
  llmMode?: LlmMode;
  llmProvider?: { triage(text: string): Promise<LocalTriageResult> };
  fetchImpl?: FetchImpl;
  now?: () => Date;
  localRunId?: string;
  store?: Store;
}

export interface TriageResult {
  package: string;
  manifest: ReturnType<typeof writeKnowledgeBatch>['batch']['manifest'];
  report: string;
  documents: number;
  records: number;
  errors: Array<{ source: string; message: string }>;
}

function fixtureDocuments(path: string): Document[] {
  if (statSync(path).size > 4 * 1024 * 1024) throw new Error('Fixture exceeds 4 MiB');
  const envelope = JSON.parse(readFileSync(path, 'utf8')) as unknown;
  const documents = Array.isArray(envelope) ? envelope : (envelope as any)?.documents;
  if (!Array.isArray(documents)) throw new Error('Invalid fixture envelope');
  return documents.map((document) => {
    validateDocument(document as Document);
    return document as Document;
  });
}

function normalisedText(document: Document): string {
  const parsed = JSON.parse(document.body) as any;
  return typeof parsed?.body === 'string' ? parsed.body : canonical(parsed);
}

function candidateItem(document: Document, candidate: Candidate): KnowledgeBatchItemInput {
  const proposedAction = candidate.proposed_action === 'supersede_proposal' ? 'supersede_proposal' : 'create';
  return {
    recordType: candidate.extraction.method === 'model_span_verified' ? 'extraction_hint' : 'catalogue_record',
    proposedAction,
    canonicalUrl: document.source_url,
    normalizedHash: document.normalized_content_hash,
    payload: {
      candidate,
      source: { sourceId: document.source_id, revision: document.revision, path: document.path },
      reviewer_required: true,
      review_state: 'pending',
    },
  };
}

function llmItems(document: Document, result: LocalTriageResult): KnowledgeBatchItemInput[] {
  const common = { canonicalUrl: document.source_url, normalizedHash: document.normalized_content_hash, proposedAction: 'create' as const, recordType: 'extraction_hint' as const };
  return [
    ...result.claims.map((claim) => ({ ...common, payload: { kind: 'claim', claim: claim.claim, quote: claim.quote, start: claim.start, end: claim.end, reviewer_required: true, review_state: 'pending' } })),
    ...result.entities.map((entity) => ({ ...common, payload: { kind: 'entity', entity: entity.entity, quote: entity.quote, start: entity.start, end: entity.end, reviewer_required: true, review_state: 'pending' } })),
  ];
}

async function liveDocuments(store: Store): Promise<{ documents: Document[]; errors: Array<{ source: string; message: string }> }> {
  const root = fileURLToPath(new URL('.', import.meta.url));
  const sources = (JSON.parse(readFileSync(join(root, 'sources.json'), 'utf8')) as unknown[]).map(source);
  const http = new SafeHttp(store);
  const documents: Document[] = [];
  const errors: Array<{ source: string; message: string }> = [];
  for (const item of sources) {
    try {
      documents.push(...await (item.kind === 'github' ? acquireGithub(item, http) : acquireHF(item, http, store)));
    } catch (error) {
      errors.push({ source: `${item.kind}:${item.repo}`, message: error instanceof Error ? error.message : 'source_failed' });
    }
  }
  return { documents, errors };
}

export async function runTriage(options: TriageOptions = {}): Promise<TriageResult> {
  const storage = new LocalStorage(options.dataRoot);
  const root = storage.root;
  let store = options.store;
  let owned = false;
  if (!store) { store = new Store(dataPath(root, 'state', 'catalogue.sqlite')); owned = true; }
  try {
    const now = options.now ?? (() => new Date());
    let documents: Document[];
    const errors: Array<{ source: string; message: string }> = [];
    if (options.fixtures) documents = options.fixtures;
    else if (options.fixturePath) documents = fixtureDocuments(resolve(options.fixturePath));
    else if (options.live) {
      const live = await liveDocuments(store);
      documents = live.documents;
      errors.push(...live.errors);
    } else documents = fixtureDocuments(resolve(join(fileURLToPath(new URL('.', import.meta.url)), 'fixtures', 'recorded.json')));
    documents.forEach(validateDocument);
    const mode = options.llmMode ?? 'off';
    if (!['off', 'local', 'mock'].includes(mode)) throw new Error('Invalid --llm-mode');
    const provider = options.llmProvider ?? (mode === 'local' ? new LocalLLMProvider({ fetchImpl: options.fetchImpl }) : mode === 'mock' ? new MockLocalLLMProvider() : undefined);
    const items: KnowledgeBatchItemInput[] = [];
    for (const document of documents) {
      try {
        items.push(...extract(document).candidates.map((candidate) => candidateItem(document, candidate)));
      } catch (error) {
        errors.push({ source: document.source_id, message: error instanceof Error ? error.message : 'extraction_failed' });
      }
      if (provider) {
        try { items.push(...llmItems(document, await provider.triage(normalisedText(document)))); }
        catch (error) { errors.push({ source: document.source_id, message: error instanceof Error ? error.message : 'local_triage_failed' }); }
      }
    }
    const localRunId = options.localRunId ?? randomUUID();
    const out = resolve(options.out ?? dataPath(root, 'packages', 'triage'));
    const written = writeKnowledgeBatch(out, items, { store, now: now(), localRunId });
    const reportPath = dataPath(root, 'reports', 'triage', `${sha256(localRunId)}.json`);
    mkdirSync(dataPath(root, 'reports', 'triage'), { recursive: true });
    const report = { localRunId, createdAt: written.batch.manifest.createdAt, package: written.path,
      documents: documents.length, records: written.batch.items.length, llmMode: mode, errors };
    writeFileSync(reportPath, canonical(report) + '\n', 'utf8');
    return { package: written.path, manifest: written.batch.manifest, report: reportPath, documents: documents.length, records: written.batch.items.length, errors };
  } finally {
    if (owned) store.close();
  }
}

export async function triageMain(args: string[]): Promise<void> {
  const flags = new Map<string, string>();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!['--fixtures', '--data-root', '--llm-mode', '--out', '--live'].includes(arg) || flags.has(arg)) throw new Error('Unknown or repeated triage option');
    if (arg === '--live') flags.set(arg, 'true');
    else if (arg === '--fixtures' && (!args[i + 1] || args[i + 1].startsWith('--'))) flags.set(arg, 'default');
    else {
      if (!args[i + 1] || args[i + 1].startsWith('--')) throw new Error(`Missing value for ${arg}`);
      flags.set(arg, args[++i]);
    }
  }
  if (flags.has('--live') && flags.has('--fixtures')) throw new Error('Choose --fixtures or --live, not both');
  const fixturePath = flags.get('--fixtures') && flags.get('--fixtures') !== 'default' ? flags.get('--fixtures') : undefined;
  const result = await runTriage({ dataRoot: flags.get('--data-root'), out: flags.get('--out'), fixturePath,
    live: flags.has('--live'), llmMode: flags.get('--llm-mode') as LlmMode | undefined });
  console.log(canonical({ package: result.package, batchId: result.manifest.batchId, recordCount: result.records,
    itemsSha256: result.manifest.itemsSha256, report: result.report, documents: result.documents, errors: result.errors.length }));
  if (result.errors.length) process.exitCode = 2;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  triageMain(process.argv.slice(2)).catch((error) => { console.error(error instanceof Error ? error.message : 'Local triage failed'); process.exitCode = 1; });
}
