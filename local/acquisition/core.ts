import { createHash } from 'node:crypto';
import { canonicalNormalizedContent, hashNormalizedSourceContent, SOURCE_NORMALIZATION_POLICY_VERSIONS } from '../../src/lib/server/source-version-identity.ts';

export const VERSION = 'local-ingest-p0.1';
export const PROMPT_VERSION='map-release-change-p0.1';
export const NORMALIZATION_VERSION=SOURCE_NORMALIZATION_POLICY_VERSIONS.json;
export const RELEASE_LABELS=['adds_support','fixes','breaking','deprecates','documentation'] as const;
export const LIMITS = Object.freeze({ metadata: 1_048_576, header: 16_777_216,
  requests: 120, bytes: 67_108_864, files: 1, releases: 3, timeoutMs: 15_000 });
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export function canonical(value: unknown): string {
  const walk = (v: unknown): unknown => {
    if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(v))) {
      return Object.fromEntries(Object.keys(v).sort().map(k => [k, walk((v as Record<string, unknown>)[k])]));
    }
    throw new Error('Non-canonical value');
  };
  return JSON.stringify(walk(value));
}
export const sha256 = (value: string | Uint8Array): string => createHash('sha256').update(value).digest('hex');
export function object(v: unknown): Record<string, any> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('Expected object');
  return v as Record<string, any>;
}
export function text(v: unknown, max = 65536): string {
  if (typeof v !== 'string' || !v.length || v.length > max) throw new Error('Invalid string');
  return v;
}
export function integer(v: unknown, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0 || v > max) throw new Error('Invalid unsigned integer');
  return v;
}
export function revision(v: unknown): string {
  if (typeof v !== 'string' || !/^[a-f0-9]{40}$/.test(v)) throw new Error('Immutable commit SHA required');
  return v;
}
export function digest(v: unknown): string {
  if (typeof v !== 'string' || !/^[a-f0-9]{64}$/.test(v)) throw new Error('SHA-256 required');
  return v;
}
export function filePath(v: unknown): string {
  const p = text(v, 512);
  if (p.includes('\\') || p.includes('%') || /[?#\x00-\x1f]/.test(p) || p.split('/').some(s => !s || s === '.' || s === '..')) throw new Error('Invalid repository file path');
  return p;
}
export interface Source { kind: 'github' | 'huggingface'; repo: string }
export const APPROVED: readonly Source[] = [
  ...['ggml-org/llama.cpp', 'vllm-project/vllm', 'ollama/ollama', 'BerriAI/litellm', 'huggingface/transformers'].map(repo => ({kind: 'github' as const, repo})),
  ...['unsloth/Qwen3.5-9B-GGUF', 'Qwen/Qwen3.5-9B'].map(repo => ({kind: 'huggingface' as const, repo})),
];
export function source(value: unknown): Source {
  const s = object(value);
  if (Object.keys(s).sort().join(',') !== 'kind,repo' || !APPROVED.some(a => a.kind === s.kind && a.repo === s.repo)) throw new Error('Source is outside owner-approved watch list');
  return {kind: s.kind, repo: s.repo};
}
export const sourceId = (s: Source): string => `${s.kind}:${s.repo}`;
export interface Document {
  source_id: string; source_url: string; revision: string; path: string;
  media: 'json' | 'gguf'; body: string; content_hash: string;
  normalized_content_hash: string; file_sha256: string | null;
}
export async function document(s: Source, url: string, rev: string, path: string, body: string, media: Document['media'] = 'json', fileHash: string | null = null): Promise<Document> {
  source(s); revision(rev);
  if (Buffer.byteLength(body) > (media === 'json' ? LIMITS.metadata : LIMITS.header * 2)) throw new Error('Oversized document');
  const normalized = await hashNormalizedSourceContent({mediaKind: 'json', body});
  const doc:Document = {source_id: sourceId(s), source_url: url, revision: rev, path,
    media, body, content_hash: sha256(body), normalized_content_hash: normalized.normalizedContentHash,
    file_sha256: fileHash === null ? null : digest(fileHash)};
  validateDocument(doc);return doc;
}
export function validateDocument(doc: Document): void {
  const colon=doc.source_id.indexOf(':');
  const s=source({kind:doc.source_id.slice(0,colon),repo:doc.source_id.slice(colon+1)});
  revision(doc.revision);if(doc.file_sha256!==null)digest(doc.file_sha256);
  if(!['json','gguf'].includes(doc.media) || Buffer.byteLength(doc.body)>LIMITS.metadata)throw new Error('Invalid/oversized normalized source snapshot');
  const u=new URL(doc.source_url);
  if(u.protocol!=='https:' || u.username || u.password || u.port || u.hash)throw new Error('Invalid source locator');
  const expected=s.kind==='github'?`https://api.github.com/repos/${s.repo}/releases/${doc.path.slice(8)}`
    : doc.path==='model'?`https://huggingface.co/api/models/${s.repo}/revision/${doc.revision}`
    : doc.path==='tree'?`https://huggingface.co/api/models/${s.repo}/tree/${doc.revision}?recursive=true&expand=true`
    : `https://huggingface.co/${s.repo}/resolve/${doc.revision}/${filePath(doc.path).split('/').map(encodeURIComponent).join('/')}`;
  if(doc.source_url!==expected || (s.kind==='github' && !/^release\/\d+$/.test(doc.path)))throw new Error('Source locator does not match pinned identity');
  if(doc.content_hash!==sha256(doc.body) || doc.normalized_content_hash!==sha256(canonicalNormalizedContent({mediaKind:'json',body:doc.body})))throw new Error('Source snapshot hash mismatch');
}
export interface Candidate {
  source_document_version_id: string;
  idempotency_key:string; proposed_action:'create_candidate'|'supersede_proposal'; supersedes_idempotency_keys:string[];
  candidate_id: string; record_type: string; field: string; value: Json;
  source_id: string; source_url: string; source_revision: string; source_path: string;
  content_hash: string; normalized_content_hash: string; file_sha256: string | null;
  locator: {kind: 'json_pointer'; pointer: string} | {kind: 'text_span'; pointer: string; start: number; end: number; quote: string} | {kind: 'binary_span'; start: number; end: number};
  extraction: {adapter_version: string; parser_version: string; grammar_version:string; normalization_version:string; method: 'deterministic' | 'model_span_verified';
    model?:{request_id:string;model_id:string;prompt_version:string;response_hash:string}};
  admission_state: 'not_admitted'; freshness_state: 'unknown'; reviewer_required: true;
}
export function candidate(doc: Document, type: string, field: string, value: Json, locator: Candidate['locator'], method: Candidate['extraction']['method'] = 'deterministic'): Candidate {
  const content = {source_document_version_id:documentIdentity(doc), proposed_action:'create_candidate' as const,supersedes_idempotency_keys:[], record_type: type, field, value, source_id: doc.source_id, source_url: doc.source_url,
    source_revision: doc.revision, source_path: doc.path, content_hash: doc.content_hash,
    normalized_content_hash: doc.normalized_content_hash, file_sha256: doc.file_sha256, locator,
    extraction: {adapter_version: VERSION, parser_version: VERSION, grammar_version:VERSION,normalization_version:NORMALIZATION_VERSION,method},
    admission_state: 'not_admitted' as const, freshness_state: 'unknown' as const, reviewer_required: true as const};
  return sealCandidate(content);
}
export function candidateSlot(c:Omit<Candidate,'candidate_id'|'idempotency_key'>):string {
  return canonical({record_type:c.record_type,field:c.field,source_id:c.source_id,revision:c.source_revision,path:c.source_path,file_sha256:c.file_sha256,locator:c.locator});
}
export function sealCandidate(content:Omit<Candidate,'candidate_id'|'idempotency_key'>):Candidate {
  const idempotency_key=sha256(canonical({record_type:content.record_type,canonical_source_identity:candidateSlot(content),normalized_content_hash:content.normalized_content_hash,
    proposed_action:content.proposed_action,extractor_id:content.extraction.method==='deterministic'?'deterministic-metadata':'map_release_change',
    extractor_version:content.extraction.method==='deterministic'?content.extraction.parser_version:content.extraction.model?.prompt_version??PROMPT_VERSION}));
  const value={...content,idempotency_key};return {...value,candidate_id:sha256(canonical(value))};
}
export function reviseCandidate(c:Candidate,version:string,model?:Candidate['extraction']['model'],supersedes:string[]=[]):Candidate {
  const {candidate_id:_id,idempotency_key:_key,...content}=c;
  return sealCandidate({...content,proposed_action:supersedes.length?'supersede_proposal':content.proposed_action,supersedes_idempotency_keys:supersedes,
    extraction:{...content.extraction,adapter_version:version,parser_version:version,grammar_version:version,...(model?{model}:{})}});
}
export function documentIdentity(doc: Document): string {
  return sha256(canonical({source_id:doc.source_id,revision:doc.revision,path:doc.path,content_hash:doc.content_hash}));
}
export function sourceVersionKey(doc:Document):string {
  return sha256(canonical({source_id:doc.source_id,revision:doc.revision,path:doc.path,file_sha256:doc.file_sha256,normalized_content_hash:doc.normalized_content_hash}));
}
export function pointer(value: unknown, path: string): unknown {
  if (!path.startsWith('/')) throw new Error('Invalid JSON pointer');
  return path.slice(1).split('/').reduce((v: any, k) => {
    const key = k.replace(/~1/g, '/').replace(/~0/g, '~');
    if (v === null || typeof v !== 'object' || !Object.hasOwn(v, key)) throw new Error('Pointer missing');
    return v[key];
  }, value);
}
export function verifyCandidate(c: Candidate, doc: Document): void {
  if(doc.normalized_content_hash!==sha256(canonicalNormalizedContent({mediaKind:'json',body:doc.body})))throw new Error('Normalized source identity mismatch');
  if (c.source_document_version_id !== documentIdentity(doc) || c.content_hash !== sha256(doc.body) || c.source_revision !== doc.revision || c.source_id !== doc.source_id || c.source_url !== doc.source_url || c.source_path !== doc.path || c.normalized_content_hash !== doc.normalized_content_hash || c.file_sha256 !== doc.file_sha256) throw new Error('Provenance mismatch');
  if (c.admission_state !== 'not_admitted' || c.freshness_state !== 'unknown' || c.reviewer_required !== true) throw new Error('Governance boundary violation');
  if(!['create_candidate','supersede_proposal'].includes(c.proposed_action) || !Array.isArray(c.supersedes_idempotency_keys) || c.supersedes_idempotency_keys.length>10)throw new Error('Invalid proposed action');
  if((c.proposed_action==='create_candidate')!==(c.supersedes_idempotency_keys.length===0))throw new Error('Supersede proposal must reference prior keys');
  c.supersedes_idempotency_keys.forEach(digest);
  if(!['deterministic','model_span_verified'].includes(c.extraction.method) || (c.extraction.method==='model_span_verified' && !c.extraction.model))throw new Error('Invalid extraction metadata');
  const {candidate_id, ...rest} = c;
  if (sha256(canonical(rest)) !== candidate_id) throw new Error('Candidate identity mismatch');
  const {idempotency_key,...content}=rest;
  if(sealCandidate(content).idempotency_key!==idempotency_key)throw new Error('Actionable idempotency key mismatch');
  if (c.locator.kind === 'json_pointer') {
    if (canonical(pointer(JSON.parse(doc.body), c.locator.pointer)) !== canonical(c.value)) throw new Error('Value mismatch');
  } else if (c.locator.kind === 'text_span') {
    const t = text(pointer(JSON.parse(doc.body), c.locator.pointer));
    verifySpan(t, c.locator);
    if (object(c.value).quote !== c.locator.quote) throw new Error('Candidate quote differs from source span');
    const v=object(c.value);
    if(!RELEASE_LABELS.includes(v.label))throw new Error('Unknown release change label');
    if(v.entities){const repo=doc.source_id.slice(doc.source_id.indexOf(':')+1),aliases=[repo,repo.split('/')[1]];
      if(!Array.isArray(v.entities)||v.entities.some(e=>!aliases.includes(e)||!c.locator || !object(c.value).quote.includes(e)))throw new Error('Entity alias/span mismatch');}
  } else {
    const snapshot = object(JSON.parse(doc.body)), header = object(snapshot.header);
    digest(snapshot.header_sha256);
    const loc = c.locator;
    if (!header.facts.some((f: any) => f.key === c.field && canonical(f.value) === canonical(c.value) && f.start === loc.start && f.end === loc.end)) throw new Error('Binary locator mismatch');
  }
}
export function verifySpan(input: string, span: {start: number; end: number; quote: string}): void {
  integer(span.start, input.length); integer(span.end, input.length);
  if (span.end <= span.start || input.slice(span.start, span.end) !== span.quote) throw new Error('Source span did not re-find exactly (UTF-16 offsets)');
}
