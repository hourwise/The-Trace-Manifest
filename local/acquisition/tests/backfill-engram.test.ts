import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { temporary } from './helpers.ts';
import {
  extractSupportedModels,
  inferMaxContext,
  inferParameters,
  isAbliteratedModel,
  parseEngineReadmes,
  runBackfill,
  verifyBatchPackage,
} from '../backfill-engram.ts';
import type { FetchImpl } from '../backfill-engram.ts';

const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url));
const seeder = fileURLToPath(new URL('../../../scripts/seed-engram.mjs', import.meta.url));
const acquisitionRoot = fileURLToPath(new URL('../', import.meta.url));

test('seed-engram --verify-sqlite executes twice with exact migration row counts', () => {
  const out = join(temporary(), 'engram.sql');
  const result = spawnSync(process.execPath, [seeder, '--verify-sqlite', '--out', out], {
    cwd: repositoryRoot,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  const summary = JSON.parse(result.stderr.trim().split('\n').at(-1)!);
  const seed = JSON.parse(readFileSync(join(acquisitionRoot, 'engram-seed.json'), 'utf8'));
  assert.equal(summary.ok, true);
  for (const table of ['inference_engines', 'model_variants', 'hardware_profiles', 'verified_benchmarks']) {
    assert.equal(summary.counts[table], seed[table].length, table);
  }
  const sql = readFileSync(out, 'utf8');
  assert.match(sql, /ON CONFLICT\(slug\) DO UPDATE SET/);
  assert.match(sql, /ON CONFLICT\(id\) DO UPDATE SET/);
  assert.match(sql, /BEGIN IMMEDIATE;[\s\S]*COMMIT;/);
  const ranged = seed.verified_benchmarks.map((row: any) => row.throughput_tokens_per_second).find((range: any) => range && range.min !== range.max);
  if (ranged) assert.ok(sql.includes(`reported range ${ranged.min}..${ranged.max} tokens/s retained as text`));
  if (seed.verified_benchmarks.length) assert.match(sql, /context_tokens=schema-placeholder\(unknown\)/);
});

test('mocked GitHub and HF responses produce a verified engram catalogue package', async () => {
  const requests: Array<{ url: string; init?: RequestInit }> = [];
  const fetchImpl: FetchImpl = async (input, init) => {
    const url = String(input);
    requests.push({ url, init });
    if (url.startsWith('https://api.github.com/')) {
      const repo = new URL(url).pathname.split('/').filter(Boolean).slice(2).join('/');
      return new Response(JSON.stringify([
        { tag_name: 'v2', name: 'CUDA GGUF release', body: 'CUDA ROCm GGUF', published_at: '2026-10-24T00:00:00Z', html_url: `https://github.com/${repo}/releases/tag/v2` },
        { tag_name: 'v1', name: 'old', published_at: '2026-01-01T00:00:00Z' },
      ]), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (url.startsWith('https://huggingface.co/api/models?')) {
      const author = new URL(url).searchParams.get('author')!;
      const standard = {
        id: `${author}/Standard-7B`, sha: 'b'.repeat(40), lastModified: '2026-10-25T00:00:00Z',
        tags: ['safetensors'], config: { max_position_embeddings: 8192 },
      };
      if (author === 'unsloth') {
        return new Response(JSON.stringify([{
          ...standard, id: `${author}/Qwen3-30B-A3B-Q4_K_M-GGUF`, tags: ['gguf', 'Q4_K_M'],
          config: { max_position_embeddings: 131072 },
        }]), { status: 200 });
      }
      if (author === 'huihui-ai') {
        return new Response(JSON.stringify([
          standard,
          { ...standard, id: `${author}/Qwen3-14B-abliterated`, tags: ['abliterated', 'safetensors'] },
          { ...standard, id: `${author}/Uncensored-7B`, tags: ['uncensored'] },
        ]), { status: 200 });
      }
      return new Response(JSON.stringify([standard]), { status: 200 });
    }
    throw new Error(`Unexpected request: ${url}`);
  };

  const result = await runBackfill({
    mode: 'fixtures', dataRoot: temporary(), maxReleases: 1, fetchImpl,
    now: new Date('2026-10-25T22:00:00Z'), localRunId: 'mocked-engram-test',
  });
  const verified = verifyBatchPackage(result.path);
  assert.equal(verified.manifest.schemaVersion, 'trace-know-batch-v1');
  assert.equal(verified.manifest.recordCount, verified.items.length);
  assert.ok(verified.items.length >= 20);
  assert.ok(verified.items.every((item) => item.recordType === 'catalogue_record' && item.reviewerRequired === true));

  const githubRequests = requests.filter((request) => request.url.startsWith('https://api.github.com/'));
  assert.equal(githubRequests.length, 8);
  assert.ok(githubRequests.every((request) => request.url.endsWith('/releases?per_page=10')));
  assert.ok(githubRequests.every((request) => new Headers(request.init?.headers).get('user-agent')?.includes('TRACE-Engram-Backfill')));
  const hfRequests = requests.filter((request) => request.url.startsWith('https://huggingface.co/'));
  assert.equal(hfRequests.length, 8);
  assert.ok(hfRequests.every((request) => new URL(request.url).searchParams.get('limit') === '10'));

  const payloads = verified.items.map((item) => item.payload);
  const releases = payloads.filter((payload) => payload.entityType === 'inference_engine' && payload.kind === 'github_release');
  assert.equal(releases.length, 8, '--max-releases must cap each GitHub repository');
  assert.ok(releases.every((payload) => payload.tag_name === 'v2' && payload.release_date === '2026-10-24T00:00:00Z'));
  assert.ok(releases.every((payload) => payload.repo_url && payload.notes));

  const models = payloads.filter((payload) => payload.entityType === 'model_variant');
  const standard = models.find((payload) => payload.hf_repo === 'Qwen/Standard-7B');
  const abliterated = models.find((payload) => payload.hf_repo === 'huihui-ai/Qwen3-14B-abliterated');
  const uncensored = models.find((payload) => payload.hf_repo === 'huihui-ai/Uncensored-7B');
  const quantized = models.find((payload) => payload.hf_repo === 'unsloth/Qwen3-30B-A3B-Q4_K_M-GGUF');
  assert.equal(standard?.is_abliterated, false);
  assert.equal(abliterated?.is_abliterated, true);
  assert.equal(uncensored?.is_abliterated, true);
  assert.ok(Array.isArray(abliterated?.tags) && abliterated.tags.includes('abliterated'));
  assert.equal(quantized?.quant_format, 'Q4_K_M');
  assert.equal(quantized?.total_params_b, 30);
  assert.equal(quantized?.active_params_b, 3);
  assert.equal(quantized?.max_context, 131072);
  assert.equal(quantized?.is_moe, true);
});

test('abliteration detection covers all public hub markers without false positives', () => {
  for (const id of ['org/model-abliterated', 'org/model-uncensored', 'org/model-heretic', 'org/model-lorablated']) {
    assert.equal(isAbliteratedModel({ id }), true, id);
  }
  assert.equal(isAbliteratedModel({ id: 'org/standard-model', tags: ['safetensors', 'instruct'] }), false);
});

test('invalid or fractional metadata falls back with an inferred marker', () => {
  assert.deepEqual(inferMaxContext({ id: 'org/model', max_context: 0.5 }), { value: 4096, inferred: true });
  const fallback = inferParameters({ id: 'org/Model-7B', parameters: 'not-a-number' });
  assert.equal(fallback.total, 7);
  assert.equal(fallback.inferred, true);
  const moe = inferParameters({ id: 'org/Model', parameters: '30B-A3B' });
  assert.equal(moe.active, 3);
  assert.equal(moe.inferred, false);
});

test('built-in fixtures require no network and produce a submittable package', async () => {
  const result = await runBackfill({ mode: 'fixtures', dataRoot: temporary() });
  const verified = verifyBatchPackage(result.path);
  assert.equal(verified.manifest.schemaVersion, 'trace-know-batch-v1');
  assert.ok(verified.items.some((item) => item.payload.entityType === 'inference_engine'));
  assert.ok(verified.items.some((item) => item.payload.entityType === 'model_variant'));
});

test('engine README parser extracts supported model families from GitHub and Codeberg READMEs', async () => {
  const models = extractSupportedModels(
    'Supports Qwen3.8-Flash-Next, NemoChonk, DeepSeek-V4.1, GLM-5.3, Gemma 4, and OpenAI gpt-oss 120B.'
  );
  assert.ok(models.includes('Qwen 3.8 Flash Next'));
  assert.ok(models.includes('NemoChonk (Mistral 5 Nano)'));
  assert.ok(models.includes('DeepSeek-V4'));
  assert.ok(models.includes('GLM-5'));
  assert.ok(models.includes('Gemma 4'));
  assert.ok(models.includes('OpenAI gpt-oss'));

  const mockFetch: FetchImpl = async (input) => {
    const url = String(input);
    if (url.includes('Niko1221/Strata')) {
      return new Response('# Strata\nRuns Qwen3.8-Flash-Next and DeepSeek-V3 on CUDA and ROCm using GGUF & strata packs.', { status: 200 });
    }
    if (url.includes('StillDeadcode/radiance')) {
      return new Response('# Radiance\nNative RDNA4 HIP engine for NemoChonk, Qwen3.8-Flash-Next, and GLM-5 (.rad).', { status: 200 });
    }
    return new Response('Not found', { status: 404 });
  };

  const parsed = await parseEngineReadmes({
    fetchImpl: mockFetch,
    targets: [
      { slug: 'strata', name: 'Strata', platform: 'github', repo: 'Niko1221/Strata' },
      { slug: 'radiance', name: 'Radiance', platform: 'codeberg', repo: 'StillDeadcode/radiance' },
      { slug: 'missing', name: 'Missing', platform: 'github', repo: 'org/missing' },
    ],
  });
  assert.equal(parsed.entries.length, 2);
  assert.equal(parsed.warnings.length, 1);
  assert.equal(parsed.entries[0].engine_slug, 'strata');
  assert.ok(parsed.entries[0].supported_models.includes('Qwen 3.8 Flash Next'));
  assert.ok(parsed.entries[1].supported_models.includes('NemoChonk (Mistral 5 Nano)'));
  assert.ok(parsed.entries[1].supported_backends.includes('HIP'));
  assert.equal(parsed.records[0].payload.entityType, 'engine_model_support');
});
