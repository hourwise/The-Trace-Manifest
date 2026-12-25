import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonical, sha256 } from './core.ts';
import { readBatchPackage, writeKnowledgeBatch } from './batch.ts';
import type { KnowledgeBatch, KnowledgeBatchItemInput } from './batch.ts';
import { dataPath, validateDataRoot } from './paths.ts';

export type FetchImpl = typeof fetch;
export type BackfillMode = 'fixtures' | 'live';

export interface SourceEntry {
  kind: 'github' | 'huggingface' | 'metadata';
  repo?: string;
  name?: string;
  url?: string | null;
  hub?: boolean;
  metadata_only?: boolean;
  notes?: string;
}

export interface BackfillOptions {
  mode?: BackfillMode;
  /** Alias for mode: 'fixtures'. Useful to callers that prefer a boolean. */
  fixtures?: boolean;
  dataRoot?: string;
  maxReleases?: number;
  fetchImpl?: FetchImpl;
  sourcesPath?: string;
  now?: Date;
  localRunId?: string;
  batchId?: string;
  out?: string;
  parseReadmes?: boolean;
}

export interface BackfillResult {
  path: string;
  batch: KnowledgeBatch;
  records: KnowledgeBatchItemInput[];
  requests: string[];
  warnings: string[];
}

interface CollectionResult {
  records: KnowledgeBatchItemInput[];
  requests: string[];
  warnings: string[];
}

const DEFAULT_SOURCES = fileURLToPath(new URL('./bleeding-edge-sources.json', import.meta.url));
const FIXTURE_NOW = new Date('2026-10-25T22:00:00Z');
const FIXTURE_BATCH_ID = 'TRACE-KNOW-20261025-0001';
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const USER_AGENT = 'TRACE-Engram-Backfill/1.0 (public read-only metadata acquisition)';

function object(value: unknown, label: string): Record<string, any> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object`);
  return value as Record<string, any>;
}

function nonEmptyString(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label} must be a non-empty string`);
  return value.trim();
}

function optionalString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function validHttpUrl(value: string): string {
  const url = new URL(value);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.hash || /\s/.test(value)) {
    throw new Error(`Unsafe catalogue URL: ${value}`);
  }
  return value;
}

export function loadSources(path = DEFAULT_SOURCES): SourceEntry[] {
  const value: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!Array.isArray(value)) throw new Error('bleeding-edge-sources.json must contain an array');
  return value.map((entry, index) => {
    const row = object(entry, `sources[${index}]`);
    if (!['github', 'huggingface', 'metadata'].includes(row.kind)) throw new Error(`sources[${index}] has invalid kind`);
    if (row.kind !== 'metadata' && !nonEmptyString(row.repo, `sources[${index}].repo`)) throw new Error(`sources[${index}] requires repo`);
    if (row.repo !== undefined && !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(String(row.repo)) && row.kind !== 'huggingface') {
      throw new Error(`sources[${index}] has invalid repository`);
    }
    if (row.kind === 'huggingface' && !/^[A-Za-z0-9_.-]+$/.test(String(row.repo))) throw new Error(`sources[${index}] has invalid hub`);
    if (row.url !== undefined && row.url !== null) validHttpUrl(String(row.url));
    return row as SourceEntry;
  });
}

function itemFor(payload: Record<string, any>, canonicalUrl: string): KnowledgeBatchItemInput {
  const normalizedHash = sha256(canonical(payload));
  return {
    recordType: 'catalogue_record',
    proposedAction: 'create',
    canonicalUrl: validHttpUrl(canonicalUrl),
    normalizedHash,
    payload,
  };
}

function engineSlug(name: string, repo: string): string {
  const aliases: Record<string, string> = {
    'llama.cpp': 'llama.cpp', llama: 'llama.cpp', llamacpp: 'llama.cpp',
    radiance: 'radiance', strata: 'strata', vllm: 'vllm', ollama: 'ollama',
    'project-maya': 'project-maya', maya: 'project-maya',
  };
  const normalized = name.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return aliases[normalized] ?? aliases[name.toLowerCase()] ?? (normalized || repo.split('/')[1].toLowerCase());
}

function releaseText(release: Record<string, any>): string {
  return [release.name, release.body, release.tag_name].filter((value) => typeof value === 'string').join('\n');
}

export interface EngineModelSupportEntry {
  engine_slug: string;
  engine_name: string;
  repo: string;
  platform: 'github' | 'codeberg';
  readme_url: string;
  supported_models: string[];
  supported_formats: string[];
  supported_backends: string[];
  scraped_at: string;
}

const ENGINE_README_TARGETS: Array<{
  slug: string;
  name: string;
  platform: 'github' | 'codeberg';
  repo: string;
}> = [
  { slug: 'strata', name: 'Strata', platform: 'github', repo: 'Niko1221/Strata' },
  { slug: 'project-maya', name: 'Project Maya', platform: 'github', repo: 'mw00/project-maya' },
  { slug: 'basalt', name: 'Basalt', platform: 'github', repo: 'Ex3c4Def/basalt_ada' },
  { slug: 'basalt-ada', name: 'Basalt-Ada', platform: 'github', repo: 'KurrynDev13/Basalt-Ada' },
  { slug: 'lapilli', name: 'Lapilli', platform: 'github', repo: 'chris83-dev/lapilli-v100' },
  { slug: 'ninfer', name: 'NInfer', platform: 'github', repo: 'Neroued/ninfer' },
  { slug: 'radiance', name: 'Radiance', platform: 'codeberg', repo: 'StillDeadcode/radiance' },
  { slug: 'brilliance', name: 'Brilliance', platform: 'codeberg', repo: 'Dad_Vibes/Brilliance' },
  { slug: 'vllm-radiance', name: 'vllm-radiance', platform: 'github', repo: 'magiccodingman/vllm-radiance' },
  { slug: 'ik-llama-cpp', name: 'ik_llama.cpp', platform: 'github', repo: 'ikawrakow/ik_llama.cpp' },
  { slug: 'llama-cpp', name: 'llama.cpp', platform: 'github', repo: 'ggml-org/llama.cpp' },
  { slug: 'ktransformers', name: 'KTransformers', platform: 'github', repo: 'kvcache-ai/ktransformers' },
  { slug: 'fiddler', name: 'Fiddler', platform: 'github', repo: 'efeslab/fiddler' },
  { slug: 'moe-infinity', name: 'MoE-Infinity', platform: 'github', repo: 'EfficientMoE/MoE-Infinity' },
  { slug: 'colibri', name: 'Colibri', platform: 'github', repo: 'JustVugg/colibri' },
  { slug: 'splash-mlx', name: 'Splash', platform: 'github', repo: 'incoai/splash' },
];

const MODEL_FAMILY_PATTERNS: Array<{ label: string; pattern: RegExp }> = [
  { label: 'Qwen 3.8 Flash Next', pattern: /\bqwen[\s_-]?3\.8[\s_-]?(?:flash[\s_-]?next|next[\s_-]?flash)\b/i },
  { label: 'Qwen 4', pattern: /\bqwen[\s_-]?4(?:\.\d)?\b/i },
  { label: 'Qwen 3.5 / 3.6', pattern: /\bqwen[\s_-]?3\.[56]\b/i },
  { label: 'Qwen 3', pattern: /\bqwen[\s_-]?3(?:\b|[-_](?:coder|moe|next|\d+b))/i },
  { label: 'Qwen 2.5', pattern: /\bqwen[\s_-]?2\.5\b/i },
  { label: 'DeepSeek-V4', pattern: /\bdeepseek[\s_-]?v?4(?:\.\d)?\b/i },
  { label: 'DeepSeek-V3', pattern: /\bdeepseek[\s_-]?v3(?:\.\d)?\b/i },
  { label: 'DeepSeek-R1', pattern: /\bdeepseek[\s_-]?r1\b/i },
  { label: 'NemoChonk (Mistral 5 Nano)', pattern: /\b(?:nemochonk|mistral[\s_-]?5[\s_-]?nano)\b/i },
  { label: 'Mistral / Devstral / Magistral', pattern: /\b(?:mistral[\s_-]?(?:small|large|nemo|7b)|devstral|magistral|ministral|mixtral)\b/i },
  { label: 'Gemma 4', pattern: /\bgemma[\s_-]?4\b/i },
  { label: 'Gemma 3', pattern: /\bgemma[\s_-]?3\b/i },
  { label: 'Llama 4', pattern: /\bllama[\s_-]?4(?:[\s_-]?(?:scout|maverick|behemoth))?\b/i },
  { label: 'Llama 3', pattern: /\bllama[\s_-]?3(?:\.[123])?\b/i },
  { label: 'GLM-5', pattern: /\bglm[\s_-]?5(?:\.\d)?\b/i },
  { label: 'GLM-4.5 / GLM-4', pattern: /\bglm[\s_-]?4(?:\.5)?\b/i },
  { label: 'Kimi K2', pattern: /\bkimi[\s_-]?k2(?:\.\d)?\b/i },
  { label: 'OpenAI gpt-oss', pattern: /\bgpt[\s_-]?oss\b/i },
  { label: 'Hunyuan (HY4 / MoE)', pattern: /\b(?:hunyuan|hy4[\s_-]?flash)\b/i },
  { label: 'MiniMax', pattern: /\bminimax[\s_-]?(?:m1|m2|01)\b/i },
  { label: 'Phi-4', pattern: /\bphi[\s_-]?4\b/i },
  { label: 'Nemotron', pattern: /\bnemotron\b/i },
  { label: 'Granite', pattern: /\bgranite[\s_-]?[34]\b/i },
  { label: 'Command-R', pattern: /\bcommand[\s_-]?r\b/i },
  { label: 'Step-3', pattern: /\bstep[\s_-]?3\b/i },
  { label: 'OLMo', pattern: /\bolmo[\s_-]?[23]\b/i },
  { label: 'LFM2', pattern: /\blfm[\s_-]?2\b/i },
];

export function extractSupportedModels(text: string): string[] {
  const found: string[] = [];
  for (const { label, pattern } of MODEL_FAMILY_PATTERNS) {
    if (pattern.test(text)) found.push(label);
  }
  return found;
}

function releaseFormats(text: string): string[] {
  const formats = ['GGUF', 'EXL3', 'NVFP4', 'MXFP4', 'FP8', 'INT8', 'INT4', 'GPTQ', 'AWQ', 'safetensors', 'strata', 'basalt', 'rad', 'ninfer'];
  return formats.filter((format) => new RegExp(`(^|[^A-Za-z0-9])${format}([^A-Za-z0-9]|$)`, 'i').test(text));
}

function releaseBackends(text: string): string[] {
  const backends = ['CUDA', 'ROCm', 'HIP', 'Vulkan', 'Metal', 'MLX', 'SYCL', 'CPU', 'XPU'];
  return backends.filter((backend) => new RegExp(`(^|[^A-Za-z0-9])${backend}([^A-Za-z0-9]|$)`, 'i').test(text));
}

function githubReleaseItem(source: SourceEntry, value: unknown): KnowledgeBatchItemInput {
  const release = object(value, `GitHub release for ${source.repo}`);
  const repo = nonEmptyString(source.repo, 'GitHub source repo');
  const tag = nonEmptyString(release.tag_name, `GitHub release ${repo} tag_name`);
  const name = optionalString(source.name) ?? repo.split('/')[1];
  const htmlUrl = optionalString(release.html_url) ?? `https://github.com/${repo}/releases/tag/${encodeURIComponent(tag)}`;
  const published = optionalString(release.published_at ?? release.created_at);
  if (published && !Number.isFinite(Date.parse(published))) throw new Error(`GitHub release ${repo}/${tag} has invalid date`);
  const text = releaseText(release);
  const payload: Record<string, any> = {
    entityType: 'inference_engine',
    kind: 'github_release',
    source_id: `github:${repo}`,
    repo,
    repo_url: optionalString(source.url) ?? `https://github.com/${repo}`,
    name,
    slug: engineSlug(name, repo),
    tag_name: tag,
    version: tag,
    latest_version: tag,
    release_date: published,
    releaseDate: published,
    html_url: validHttpUrl(htmlUrl),
    notes: (optionalString(release.body) ?? optionalString(release.name) ?? '').slice(0, 16384),
    prerelease: release.prerelease === true,
    draft: release.draft === true,
    supported_backends: releaseBackends(text),
    supported_formats: releaseFormats(text),
    supported_models: extractSupportedModels(text),
  };
  return itemFor(payload, htmlUrl);
}

function metadataItem(source: SourceEntry): KnowledgeBatchItemInput | null {
  const name = nonEmptyString(source.name, 'metadata source name');
  const repo = optionalString(source.repo);
  const url = optionalString(source.url) ?? (repo ? `https://github.com/${repo}` : null);
  if (!url) return null;
  const payload: Record<string, any> = {
    entityType: 'inference_engine',
    kind: 'metadata',
    source_id: repo ? `github:${repo}` : `metadata:${name}`,
    ...(repo ? { repo } : {}),
    repo_url: url,
    name,
    slug: engineSlug(name, repo ?? name),
    latest_version: null,
    notes: optionalString(source.notes) ?? 'Metadata-only source entry; no live release fetch was requested.',
    supported_backends: [],
    supported_formats: [],
  };
  return itemFor(payload, url);
}

export function isAbliteratedModel(model: { id?: unknown; tags?: unknown }): boolean {
  const id = typeof model.id === 'string' ? model.id : '';
  const tags = Array.isArray(model.tags) ? model.tags.filter((tag): tag is string => typeof tag === 'string').join(' ') : '';
  return /abliterated|uncensored|heretic|lorablated/i.test(`${id} ${tags}`);
}

function tagStrings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((tag): tag is string => typeof tag === 'string') : [];
}

function modelText(model: Record<string, any>): string {
  const card = object(model.cardData ?? {}, 'HF cardData');
  const config = object(model.config ?? {}, 'HF config');
  const siblings = Array.isArray(model.siblings) ? model.siblings : [];
  const files = siblings.map((entry) => typeof entry === 'string' ? entry : entry?.rfilename).filter((entry): entry is string => typeof entry === 'string');
  return [model.id, ...tagStrings(model.tags), ...files,
    model.quant_format, model.quantization, model.quant, model.file_type,
    card.size_label, card.quantization, config.quantization].filter((value) => typeof value === 'string').join(' ');
}

export function inferQuantFormat(model: Record<string, any>): string {
  const explicit = [model.quant_format, model.quantization, model.quant, model.file_type]
    .find((value) => typeof value === 'string' && value.trim());
  if (typeof explicit === 'string' && /standard/i.test(explicit)) return 'standard';
  const text = modelText(model);
  const match = text.match(/(?:^|[-_.\s])(IQ\d+[A-Z0-9_]*|Q\d+(?:_[A-Z0-9]+)*|NVFP4|MXFP4|FP8|BF16|F16|FP16)(?:[-_.\s]|$)/i);
  if (match) return match[1].toUpperCase();
  if (/safetensors/i.test(text) && !/gguf/i.test(text)) return 'standard';
  if (/gguf/i.test(text)) return 'GGUF';
  return 'standard';
}

function parseBillions(value: unknown): { total: number; active: number } | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const total = value > 1000 ? value / 1e9 : value;
    return { total, active: total };
  }
  if (typeof value !== 'string') return null;
  const text = value.trim();
  const match = text.match(/(\d+(?:\.\d+)?)\s*B(?:-A(\d+(?:\.\d+)?)B)?/i);
  if (match) {
    const total = Number(match[1]);
    const active = match[2] ? Number(match[2]) : total;
    if (total > 0 && active > 0 && active <= total) return { total, active };
  }
  if (/^\d+(?:\.\d+)?$/.test(text)) {
    const raw = Number(text);
    const total = raw > 1000 ? raw / 1e9 : raw;
    if (total > 0) return { total, active: total };
  }
  return null;
}

export function inferParameters(model: Record<string, any>): { total: number; active: number; inferred: boolean } {
  const card = object(model.cardData ?? {}, 'HF cardData');
  const explicitTotal = [model.total_params_b, model.parameters, model.parameter_count, model.size_label,
    card.total_params_b, card.parameters, card.size_label, card.general?.size_label]
    .find((value) => value !== undefined && value !== null && value !== '');
  const explicitActive = [model.active_params_b, model.active_parameter_count, model.active_size_label,
    card.active_params_b, card.active_parameter_count, card.active_size_label, card.general?.active_size_label]
    .find((value) => value !== undefined && value !== null && value !== '');
  const parsedExplicitTotal = parseBillions(explicitTotal);
  const parsedExplicitActive = parseBillions(explicitActive);
  const parsedTotal = parsedExplicitTotal ?? parseBillions(modelText(model));
  const invalidExplicit = (explicitTotal !== undefined && parsedExplicitTotal === null)
    || (explicitActive !== undefined && parsedExplicitActive === null);
  if (parsedTotal || parsedExplicitActive) {
    const total = parsedTotal?.total ?? parsedExplicitActive!.total;
    const invalidActiveRange = parsedExplicitActive !== null && parsedExplicitActive.active > total;
    const active = parsedExplicitActive && !invalidActiveRange
      ? parsedExplicitActive.active
      : (parsedTotal?.active ?? total);
    const activeExplicitlyPresent = parsedExplicitActive !== null
      || (typeof explicitTotal === 'string' && /A\d+(?:\.\d+)?B/i.test(explicitTotal));
    return {
      total,
      active,
      inferred: invalidExplicit || invalidActiveRange || parsedExplicitTotal === null
        || (!activeExplicitlyPresent && parsedTotal?.active !== total),
    };
  }
  return { total: 1, active: 1, inferred: true };
}

function quantBits(quant: string): number {
  const value = quant.toUpperCase();
  if (value === 'STANDARD' || value === 'FP16' || value === 'F16' || value === 'BF16') return 16;
  if (/NVFP4|MXFP4|Q4|IQ4/.test(value)) return 4;
  if (/IQ3|Q3/.test(value)) return 3;
  if (/IQ2|Q2/.test(value)) return 2;
  if (/IQ5|Q5/.test(value)) return 5;
  if (/IQ6|Q6/.test(value)) return 6;
  if (/IQ8|Q8|FP8/.test(value)) return 8;
  return 8;
}

function inferWeightSize(model: Record<string, any>, total: number, quant: string): { value: number; inferred: boolean } {
  const card = object(model.cardData ?? {}, 'HF cardData');
  const explicit = [model.weight_size_gib, model.file_size_gib, model.size_gib, card.weight_size_gib, card.file_size_gib]
    .find((value) => typeof value === 'number' && Number.isFinite(value) && value >= 0);
  if (typeof explicit === 'number') return { value: explicit, inferred: false };
  // Parameter-count estimates are explicitly labelled in payload metadata.
  return { value: Math.round(total * 1e9 * quantBits(quant) / 8 / 2 ** 30 * 1e6) / 1e6, inferred: true };
}

function parseContext(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Number.isInteger(value) && value >= 1 ? value : null;
  }
  if (typeof value !== 'string') return null;
  const match = value.trim().match(/^(\d+(?:\.\d+)?)\s*([KMB])?$/i);
  if (!match) return null;
  const multiplier = match[2]?.toUpperCase() === 'K' ? 1e3 : match[2]?.toUpperCase() === 'M' ? 1e6 : match[2]?.toUpperCase() === 'B' ? 1e9 : 1;
  const result = Number(match[1]) * multiplier;
  return Number.isFinite(result) && Number.isInteger(result) && result >= 1 ? result : null;
}

export function inferMaxContext(model: Record<string, any>): { value: number; inferred: boolean } {
  const card = object(model.cardData ?? {}, 'HF cardData');
  const config = object(model.config ?? {}, 'HF config');
  const explicit = [model.max_context, model.context_tokens, model.context_window, model.max_position_embeddings,
    card.max_context, card.context_tokens, card.max_position_embeddings, config.max_position_embeddings]
    .map(parseContext).find((value): value is number => value !== null);
  if (explicit !== undefined) return { value: explicit, inferred: false };
  const match = String(model.id ?? '').match(/(?:^|[-_.])(\d+(?:\.\d+)?)(K|M)(?:[-_.]|$)/i);
  if (match) {
    const value = parseContext(`${match[1]}${match[2]}`);
    if (value !== null) return { value, inferred: true };
  }
  return { value: 4096, inferred: true };
}

function modelItem(value: unknown, hub: string): KnowledgeBatchItemInput {
  const model = object(value, `Hugging Face model in ${hub}`);
  const id = nonEmptyString(model.id, `Hugging Face model in ${hub} id`);
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(id)) throw new Error(`Invalid Hugging Face model id: ${id}`);
  const repoName = id.split('/')[1];
  const quant = inferQuantFormat(model);
  const parameters = inferParameters(model);
  const weight = inferWeightSize(model, parameters.total, quant);
  const context = inferMaxContext(model);
  const abliterated = isAbliteratedModel(model);
  const inferredFields = [
    ...(parameters.inferred ? ['parameters'] : []),
    ...(weight.inferred ? ['weight_size_gib'] : []),
    ...(context.inferred ? ['max_context'] : []),
  ];
  const tags = [...new Set([...tagStrings(model.tags), ...(abliterated ? ['abliterated'] : []),
    ...(inferredFields.length ? ['metadata_inferred'] : [])])];
  const card = object(model.cardData ?? {}, 'HF cardData');
  const payload: Record<string, any> = {
    entityType: 'model_variant',
    kind: 'model_variant',
    source_id: `huggingface:${id}`,
    hf_repo: id,
    repo: id,
    hf_revision: optionalString(model.sha),
    display_name: repoName,
    model_family: repoName.split('-')[0],
    total_params_b: parameters.total,
    active_params_b: parameters.active,
    is_moe: parameters.active < parameters.total * 0.95,
    quant_format: quant,
    weight_size_gib: weight.value,
    max_context: context.value,
    is_abliterated: abliterated,
    tags,
    licence: optionalString(model.license ?? card.license),
    recommended_engine_slug: null,
    last_modified: optionalString(model.lastModified),
    inferred_fields: inferredFields,
    metadata_status: inferredFields.length ? 'inferred' : 'public_metadata',
  };
  return itemFor(payload, `https://huggingface.co/${id}`);
}

async function fetchJson(fetchImpl: FetchImpl, url: string, requests: string[]): Promise<unknown> {
  requests.push(url);
  const response = await fetchImpl(url, {
    method: 'GET',
    headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
    redirect: 'error',
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} while fetching ${url}`);
  const body = await response.text();
  if (Buffer.byteLength(body, 'utf8') > MAX_RESPONSE_BYTES) throw new Error(`Response too large while fetching ${url}`);
  try { return JSON.parse(body); } catch { throw new Error(`Invalid JSON while fetching ${url}`); }
}

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } });
}

/** Built-in deterministic responses make `npm run backfill-engram -- --fixtures` useful with no fetch injection. */
export async function fixtureFetch(input: string | URL | Request): Promise<Response> {
  const url = new URL(String(input instanceof Request ? input.url : input));
  if (url.hostname === 'api.github.com') {
    const repo = url.pathname.split('/').filter(Boolean).slice(2).join('/');
    return jsonResponse([{
      id: 1, tag_name: 'fixture-v1', name: 'Fixture release', body: 'CUDA ROCm GGUF',
      published_at: '2026-10-25T10:00:00Z', html_url: `https://github.com/${repo}/releases/tag/fixture-v1`, prerelease: false, draft: false,
    }]);
  }
  if (url.hostname === 'huggingface.co') {
    const author = url.searchParams.get('author') ?? '';
    const standard = { id: `${author}/Standard-7B`, sha: 'a'.repeat(40), lastModified: '2026-10-25T10:00:00Z', tags: ['safetensors'], config: { max_position_embeddings: 8192 } };
    if (author === 'unsloth') return jsonResponse([{ ...standard, id: `${author}/Qwen3-30B-A3B-Q4_K_M-GGUF`, tags: ['gguf', 'Q4_K_M'] }]);
    if (author === 'huihui-ai') return jsonResponse([
      standard,
      { ...standard, id: `${author}/Qwen3-14B-abliterated`, tags: ['abliterated', 'safetensors'] },
    ]);
    return jsonResponse([standard]);
  }
  throw new Error(`Fixture has no response for ${url}`);
}

async function fetchText(fetchImpl: FetchImpl, url: string, requests: string[]): Promise<string> {
  requests.push(url);
  const response = await fetchImpl(url, {
    method: 'GET',
    headers: { Accept: 'text/plain, text/markdown', 'User-Agent': USER_AGENT },
    redirect: 'follow',
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} while fetching ${url}`);
  const body = await response.text();
  if (Buffer.byteLength(body, 'utf8') > MAX_RESPONSE_BYTES) throw new Error(`Response too large while fetching ${url}`);
  return body;
}

export async function parseEngineReadmes(options: {
  fetchImpl?: FetchImpl;
  now?: Date;
  targets?: typeof ENGINE_README_TARGETS;
} = {}): Promise<{
  entries: EngineModelSupportEntry[];
  records: KnowledgeBatchItemInput[];
  requests: string[];
  warnings: string[];
}> {
  const fetcher = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetcher !== 'function') throw new Error('A fetch implementation is required to parse engine READMEs');
  const nowIso = (options.now ?? new Date()).toISOString();
  const targets = options.targets ?? ENGINE_README_TARGETS;
  const entries: EngineModelSupportEntry[] = [];
  const records: KnowledgeBatchItemInput[] = [];
  const requests: string[] = [];
  const warnings: string[] = [];

  for (const target of targets) {
    const candidateUrls = target.platform === 'codeberg'
      ? [
          `https://codeberg.org/${target.repo}/raw/branch/main/README.md`,
          `https://codeberg.org/${target.repo}/raw/branch/master/README.md`,
        ]
      : [
          `https://raw.githubusercontent.com/${target.repo}/HEAD/README.md`,
          `https://raw.githubusercontent.com/${target.repo}/main/README.md`,
        ];

    let body: string | null = null;
    let usedUrl = candidateUrls[0];
    let lastError = 'not found';
    for (const url of candidateUrls) {
      try {
        body = await fetchText(fetcher, url, requests);
        usedUrl = url;
        break;
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
      }
    }
    if (!body) {
      warnings.push(`Skipped README parse for ${target.name} (${target.repo}): ${lastError}`);
      continue;
    }

    const supportedModels = extractSupportedModels(body);
    const supportedFormats = releaseFormats(body);
    const supportedBackends = releaseBackends(body);
    const entry: EngineModelSupportEntry = {
      engine_slug: target.slug,
      engine_name: target.name,
      repo: target.repo,
      platform: target.platform,
      readme_url: usedUrl,
      supported_models: supportedModels,
      supported_formats: supportedFormats,
      supported_backends: supportedBackends,
      scraped_at: nowIso,
    };
    entries.push(entry);

    const repoUrl = target.platform === 'codeberg'
      ? `https://codeberg.org/${target.repo}`
      : `https://github.com/${target.repo}`;
    records.push(itemFor({
      entityType: 'engine_model_support',
      kind: 'readme_model_matrix',
      source_id: `${target.platform}:${target.repo}:readme`,
      slug: target.slug,
      name: target.name,
      repo: target.repo,
      repo_url: repoUrl,
      readme_url: usedUrl,
      supported_models: supportedModels,
      supported_formats: supportedFormats,
      supported_backends: supportedBackends,
      scraped_at: nowIso,
    }, repoUrl));
  }

  return { entries, records, requests, warnings };
}

export async function collectBackfill(options: BackfillOptions = {}, sources?: SourceEntry[]): Promise<CollectionResult> {
  const maxReleases = options.maxReleases ?? 10;
  if (!Number.isSafeInteger(maxReleases) || maxReleases < 1 || maxReleases > 100) throw new Error('--max-releases must be an integer from 1 to 100');
  const fixtures = options.fixtures ?? options.mode !== 'live';
  if (options.mode === 'live' && options.fixtures === true) throw new Error('Choose either --fixtures or --live');
  const fetcher = options.fetchImpl ?? (fixtures ? fixtureFetch : globalThis.fetch);
  if (typeof fetcher !== 'function') throw new Error('A fetch implementation is required for live mode');
  const requests: string[] = [];
  const warnings: string[] = [];
  const records: KnowledgeBatchItemInput[] = [];
  const entries = sources ?? loadSources(options.sourcesPath);
  for (const source of entries) {
    if (source.kind === 'metadata') {
      const item = metadataItem(source);
      if (item) records.push(item); else warnings.push(`Skipped metadata source ${source.name ?? 'unnamed'} without a public URL`);
      continue;
    }
    if (source.kind === 'github') {
      const repo = nonEmptyString(source.repo, 'GitHub repo');
      const perPage = Math.max(10, Math.min(100, maxReleases));
      const url = `https://api.github.com/repos/${repo}/releases?per_page=${perPage}`;
      try {
        const value = await fetchJson(fetcher, url, requests);
        if (!Array.isArray(value)) throw new Error(`GitHub releases response for ${repo} must be an array`);
        for (const release of value.slice(0, maxReleases)) records.push(githubReleaseItem(source, release));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        warnings.push(`Skipped GitHub source ${repo}: ${message}`);
      }
      continue;
    }
    const hub = nonEmptyString(source.repo, 'Hugging Face hub');
    const hfLimit = Math.max(10, Math.min(50, maxReleases));
    const url = `https://huggingface.co/api/models?author=${encodeURIComponent(hub)}&sort=lastModified&direction=-1&limit=${hfLimit}`;
    try {
      const value = await fetchJson(fetcher, url, requests);
      if (!Array.isArray(value)) throw new Error(`Hugging Face models response for ${hub} must be an array`);
      for (const model of value.slice(0, hfLimit)) records.push(modelItem(model, hub));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      warnings.push(`Skipped Hugging Face hub ${hub}: ${message}`);
    }
  }
  if (options.parseReadmes) {
    const readmeResult = await parseEngineReadmes({ fetchImpl: fetcher, now: options.now });
    records.push(...readmeResult.records);
    requests.push(...readmeResult.requests);
    warnings.push(...readmeResult.warnings);
    if (options.dataRoot) {
      const outJson = dataPath(validateDataRoot(options.dataRoot), 'engram', 'engine-model-support.json');
      mkdirSync(dirname(outJson), { recursive: true });
      writeFileSync(outJson, `${JSON.stringify({ generated_at: (options.now ?? new Date()).toISOString(), count: readmeResult.entries.length, engines: readmeResult.entries }, null, 2)}\n`, 'utf8');
    }
  }
  return { records, requests, warnings };
}

export function verifyBatchPackage(directory: string): KnowledgeBatch {
  return readBatchPackage(directory);
}

export async function runBackfill(options: BackfillOptions = {}): Promise<BackfillResult> {
  const fixtures = options.fixtures ?? options.mode !== 'live';
  const root = validateDataRoot(options.dataRoot);
  const now = options.now ?? (fixtures ? new Date(FIXTURE_NOW) : new Date());
  if (!Number.isFinite(now.getTime())) throw new Error('Invalid backfill clock');
  const collected = await collectBackfill(options);
  const out = options.out ?? dataPath(root, 'packages', 'engram-backfill');
  const written = writeKnowledgeBatch(out, collected.records, {
    now,
    localRunId: options.localRunId ?? (fixtures ? 'engram-backfill-fixtures' : 'engram-backfill-live'),
    ...(options.batchId || fixtures ? { batchId: options.batchId ?? FIXTURE_BATCH_ID } : {}),
  });
  return { path: written.path, batch: written.batch, records: collected.records, requests: collected.requests, warnings: collected.warnings };
}

export const backfillEngram = runBackfill;

export async function main(args: string[] = process.argv.slice(2)): Promise<void> {
  let mode: BackfillMode | undefined;
  let dataRoot: string | undefined;
  let maxReleases: number | undefined;
  let parseReadmes = false;
  const seen = new Set<string>();
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (seen.has(arg)) throw new Error(`Repeated option: ${arg}`);
    seen.add(arg);
    if (arg === '--fixtures' || arg === '--live') {
      const next = arg === '--fixtures' ? 'fixtures' : 'live';
      if (mode && mode !== next) throw new Error('Choose either --fixtures or --live');
      mode = next;
      continue;
    }
    if (arg === '--parse-readmes') {
      parseReadmes = true;
      continue;
    }
    if (arg !== '--data-root' && arg !== '--max-releases') throw new Error(`Unknown option: ${arg}`);
    const value = args[index + 1];
    if (!value || value.startsWith('--')) throw new Error(`${arg} requires a value`);
    if (arg === '--data-root') dataRoot = value; else maxReleases = Number(value);
    index++;
  }
  const result = await runBackfill({ mode: mode ?? 'fixtures', dataRoot, maxReleases, parseReadmes });
  console.log(canonical({
    mode: mode ?? 'fixtures', packagePath: result.path, batchId: result.batch.manifest.batchId,
    recordCount: result.batch.manifest.recordCount,
    inferenceEngines: result.records.filter((record) => record.payload.entityType === 'inference_engine').length,
    modelVariants: result.records.filter((record) => record.payload.entityType === 'model_variant').length,
    engineModelSupport: result.records.filter((record) => record.payload.entityType === 'engine_model_support').length,
    warnings: result.warnings,
  }));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : 'Engram backfill failed');
    process.exitCode = 1;
  });
}
