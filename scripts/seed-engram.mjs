#!/usr/bin/env node
/**
 * Deterministic, dependency-free seeder for migration-0083.
 * Compact-packet placeholders are labelled in tags/source labels; throughput
 * ranges are never converted into invented scalar benchmark measurements.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_INPUT = fileURLToPath(new URL('../local/acquisition/engram-seed.json', import.meta.url));
const DEFAULT_MIGRATION = fileURLToPath(new URL('../db/migration-0083-hardware-model-engram-matrix.sql', import.meta.url));
export const SEED_EPOCH = '1970-01-01T00:00:00Z';
export const TABLE_NAMES = ['inference_engines', 'model_variants', 'hardware_profiles', 'verified_benchmarks'];

const ENGINE_REPOS = new Map([
  ['llama-cpp', 'https://github.com/ggml-org/llama.cpp'],
  ['radiance', 'https://github.com/StillDeadcode/radiance'],
  ['strata', 'https://github.com/Niko1221/Strata'],
  ['vllm', 'https://github.com/vllm-project/vllm'],
  ['ollama', 'https://github.com/ollama/ollama'],
  ['project-maya', 'https://github.com/mw00/project-maya'],
]);

function canonical(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  }
  throw new Error('Seed contains a non-canonical value');
}

function record(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object`);
  return value;
}

function string(value, label, optional = false) {
  if (optional && (value === null || value === undefined)) return null;
  if (typeof value !== 'string' || !value.trim() || value.length > 65536) throw new Error(`${label} must be a non-empty string`);
  return value;
}

function slug(value, label) {
  const text = string(value, label);
  if (!/^[a-z0-9][a-z0-9-]*$/.test(text)) throw new Error(`${label} has an invalid slug`);
  return text;
}

function number(value, label, { positive = false, nonNegative = false, integer = false } = {}) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${label} must be a finite number`);
  if (positive && value <= 0) throw new Error(`${label} must be positive`);
  if (nonNegative && value < 0) throw new Error(`${label} must be non-negative`);
  if (integer && !Number.isSafeInteger(value)) throw new Error(`${label} must be a safe integer`);
  return value;
}

function bool(value, label) {
  if (typeof value !== 'boolean') throw new Error(`${label} must be a boolean`);
  return value;
}

function strings(value, label) {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string' || !entry.trim())) {
    throw new Error(`${label} must be an array of non-empty strings`);
  }
  return [...value];
}

function unique(rows, label) {
  const ids = rows.map((row) => row.slug ?? row.id);
  if (new Set(ids).size !== ids.length) throw new Error(`${label} ids must be unique`);
}

function parseParameters(value) {
  const match = String(value ?? '').trim().match(/^(\d+(?:\.\d+)?)B(?:-A(\d+(?:\.\d+)?)B)?$/i);
  if (!match) return null;
  const total = Number(match[1]);
  const active = match[2] ? Number(match[2]) : total;
  if (!Number.isFinite(total) || !Number.isFinite(active) || total <= 0 || active <= 0 || active > total) return null;
  return { total, active };
}

function quantBits(quantization, formats) {
  const value = String(quantization).toUpperCase();
  const formatText = formats.join(' ').toUpperCase();
  if (value === 'STANDARD' || formatText.includes('SAFETENSORS')) return 16;
  if (value.includes('NVFP4') || value.includes('MXFP4') || /Q4|IQ4/.test(value)) return 4;
  if (/IQ3|Q3/.test(value)) return 3;
  if (/IQ2|Q2/.test(value)) return 2;
  if (/IQ5|Q5/.test(value)) return 5;
  if (/IQ6|Q6/.test(value)) return 6;
  if (/IQ8|Q8/.test(value)) return 8;
  if (value.includes('FP8') || formatText.includes('FP8')) return 8;
  return 8;
}

const rounded = (value) => Math.round(value * 1_000_000) / 1_000_000;

function engineRow(input, index) {
  const row = record(input, `inference_engines[${index}]`);
  const id = slug(row.slug ?? row.id, `inference_engines[${index}].slug`);
  const architectures = strings(row.architectures ?? row.supported_backends ?? [], `inference_engines[${index}].architectures`);
  const formats = strings(row.formats ?? row.supported_formats ?? [], `inference_engines[${index}].formats`);
  return {
    id,
    slug: id,
    name: string(row.name, `inference_engines[${index}].name`),
    repo_url: string(row.repo_url ?? ENGINE_REPOS.get(id) ?? null, `inference_engines[${index}].repo_url`, true),
    latest_version: string(row.latest_version ?? null, `inference_engines[${index}].latest_version`, true),
    supported_backends_json: JSON.stringify(architectures),
    supported_formats_json: JSON.stringify(formats),
    setup_guide_slug: string(row.setup_guide_slug ?? null, `inference_engines[${index}].setup_guide_slug`, true),
    notes: string(row.setup_notes ?? row.notes ?? '', `inference_engines[${index}].setup_notes`),
    updated_at: string(row.updated_at ?? SEED_EPOCH, `inference_engines[${index}].updated_at`),
  };
}

function variantRow(input, index, engineSlugs) {
  const row = record(input, `model_variants[${index}]`);
  const id = slug(row.slug ?? row.id, `model_variants[${index}].slug`);
  const formats = strings(row.formats ?? [], `model_variants[${index}].formats`);
  const parameters = parseParameters(row.parameters);
  const explicitTotal = row.total_params_b === undefined ? null : number(row.total_params_b, `model_variants[${index}].total_params_b`, { positive: true });
  const inferredTotal = parameters?.total ?? explicitTotal;
  // Some packet labels (for example "Nano") have no numeric parameter count.
  // Retain the identity row with an explicitly tagged schema placeholder.
  const total = inferredTotal ?? 1;
  const active = row.active_params_b === undefined
    ? (parameters?.active ?? total)
    : number(row.active_params_b, `model_variants[${index}].active_params_b`, { positive: true });
  if (active > total) throw new Error(`model_variants[${index}].active_params_b exceeds total_params_b`);
  const quantization = string(row.quantization ?? row.quant_format ?? 'standard', `model_variants[${index}].quantization`);
  const weightSize = row.weight_size_gib === undefined
    ? rounded(total * 1e9 * quantBits(quantization, formats) / 8 / 2 ** 30)
    : number(row.weight_size_gib, `model_variants[${index}].weight_size_gib`, { nonNegative: true });
  const maxContext = row.max_context === undefined ? 4096 : number(row.max_context, `model_variants[${index}].max_context`, { positive: true, integer: true });
  const abliterated = row.abliterated === undefined ? false : bool(row.abliterated, `model_variants[${index}].abliterated`);
  const recommended = string(row.recommended_engine_slug ?? null, `model_variants[${index}].recommended_engine_slug`, true);
  if (recommended && !engineSlugs.has(recommended)) throw new Error(`model_variants[${index}] references unknown engine ${recommended}`);
  const tags = [
    ...strings(row.tags ?? formats, `model_variants[${index}].tags`),
    ...(row.publisher ? [String(row.publisher)] : []),
    ...(row.hub ? [String(row.hub)] : []),
    ...(abliterated ? ['abliterated'] : []),
    ...(inferredTotal === null ? ['parameter_metadata_placeholder'] : []),
    ...(row.max_context === undefined ? ['context_default_4096'] : []),
  ];
  return {
    id,
    model_family: string(row.family ?? row.model_family, `model_variants[${index}].family`),
    display_name: string(row.name ?? row.display_name, `model_variants[${index}].display_name`),
    total_params_b: total,
    active_params_b: active,
    is_moe: active < total ? 1 : 0,
    quant_format: quantization,
    weight_size_gib: weightSize,
    max_context: maxContext,
    is_abliterated: abliterated ? 1 : 0,
    tags_json: JSON.stringify([...new Set(tags)]),
    licence: string(row.licence ?? row.license ?? null, `model_variants[${index}].licence`, true),
    hf_repo: string(row.hf_repo ?? null, `model_variants[${index}].hf_repo`, true),
    hf_revision: string(row.hf_revision ?? null, `model_variants[${index}].hf_revision`, true),
    recommended_engine_slug: recommended,
    source_hash: string(row.source_hash ?? createHash('sha256').update(JSON.stringify(canonical(row))).digest('hex'), `model_variants[${index}].source_hash`),
    updated_at: string(row.updated_at ?? SEED_EPOCH, `model_variants[${index}].updated_at`),
  };
}

function hardwareRow(input, index) {
  const row = record(input, `hardware_profiles[${index}]`);
  const id = slug(row.slug ?? row.id, `hardware_profiles[${index}].slug`);
  const vram = row.vram_gib === undefined
    ? number(row.memory_gb, `hardware_profiles[${index}].memory_gb`, { positive: true })
    : number(row.vram_gib, `hardware_profiles[${index}].vram_gib`, { positive: true });
  const bandwidth = row.bandwidth_gbps === undefined ? 1 : number(row.bandwidth_gbps, `hardware_profiles[${index}].bandwidth_gbps`, { positive: true });
  const optionalNumber = (value, label, integer = false) => value === null || value === undefined
    ? null : number(value, label, { nonNegative: true, integer });
  const notes = [
    row.notes,
    row.notes ? null : `${row.memory_type ?? 'unspecified'} · ${row.backend ?? 'unspecified'} · ${bandwidth} GB/s.`,
  ].filter(Boolean).join(' ');
  return {
    id,
    slug: id,
    name: string(row.name, `hardware_profiles[${index}].name`),
    vendor: string(row.vendor, `hardware_profiles[${index}].vendor`),
    arch: string(row.arch ?? row.gpu_architecture ?? row.backend ?? row.compute_capability ?? 'unknown', `hardware_profiles[${index}].arch`),
    vram_gib: vram,
    bandwidth_gbps: bandwidth,
    fp16_tflops: optionalNumber(row.fp16_tflops, `hardware_profiles[${index}].fp16_tflops`),
    tdp_watts: optionalNumber(row.tdp_watts, `hardware_profiles[${index}].tdp_watts`, true),
    supports_cuda13: row.supports_cuda13 === undefined ? 0 : (bool(row.supports_cuda13, `hardware_profiles[${index}].supports_cuda13`) ? 1 : 0),
    supports_fp8: row.supports_fp8 === undefined ? 0 : (bool(row.supports_fp8, `hardware_profiles[${index}].supports_fp8`) ? 1 : 0),
    notes,
    updated_at: string(row.updated_at ?? SEED_EPOCH, `hardware_profiles[${index}].updated_at`),
  };
}

function benchmarkRow(input, index, variants, engines, hardware) {
  const row = record(input, `verified_benchmarks[${index}]`);
  const id = slug(row.slug ?? row.id, `verified_benchmarks[${index}].slug`);
  if (row.verified !== true) throw new Error(`verified_benchmarks[${index}].verified must be true`);
  const hardwareSlug = string(row.hardware_slug, `verified_benchmarks[${index}].hardware_slug`);
  const engineSlug = string(row.engine_slug, `verified_benchmarks[${index}].engine_slug`);
  const variantSlug = string(row.model_variant_slug ?? row.model_variant_id, `verified_benchmarks[${index}].model_variant_slug`);
  if (!hardware.has(hardwareSlug)) throw new Error(`verified_benchmarks[${index}] references unknown hardware ${hardwareSlug}`);
  if (!engines.has(engineSlug)) throw new Error(`verified_benchmarks[${index}] references unknown engine ${engineSlug}`);
  if (!variants.has(variantSlug)) throw new Error(`verified_benchmarks[${index}] references unknown model ${variantSlug}`);
  const missingContext = row.context_tokens === undefined;
  const missingMeasuredAt = row.measured_at === undefined;
  // The compact packet does not always contain the scalar columns required by
  // D1.  Use visible sentinels rather than silently presenting defaults as
  // measurements; source_label records exactly what is missing.
  const context = missingContext
    ? 1
    : number(row.context_tokens, `verified_benchmarks[${index}].context_tokens`, { positive: true, integer: true });
  const throughput = row.throughput_tokens_per_second;
  let throughputLabel = '';
  if (throughput !== null && throughput !== undefined) {
    const min = number(throughput.min, `verified_benchmarks[${index}].throughput.min`, { positive: true });
    const max = number(throughput.max, `verified_benchmarks[${index}].throughput.max`, { positive: true });
    if (min > max) throw new Error(`verified_benchmarks[${index}] throughput min exceeds max`);
    throughputLabel = `reported range ${min}..${max} tokens/s retained as text (no scalar estimate)`;
  }
  const optionalNumber = (value, label) => value === null || value === undefined ? null : number(value, label, { nonNegative: true });
  const sourceLabel = string(row.source_label ?? row.measurement, `verified_benchmarks[${index}].measurement`);
  const labelledSource = missingContext || missingMeasuredAt ? `UNVERIFIED SCHEMA PLACEHOLDER: ${sourceLabel}` : sourceLabel;
  const annotations = [
    missingContext ? 'context_tokens=schema-placeholder(unknown)' : '',
    missingMeasuredAt ? 'measured_at=schema-placeholder(unknown)' : '',
    throughputLabel,
  ].filter(Boolean).join('; ');
  return {
    id,
    hardware_slug: hardwareSlug,
    engine_slug: engineSlug,
    model_variant_id: variantSlug,
    context_tokens: context,
    prefill_tps: optionalNumber(row.prefill_tps, `verified_benchmarks[${index}].prefill_tps`),
    // A min/max range is not a measured scalar.  Only an explicitly supplied
    // decode_tps is promoted into the verified_benchmarks column.
    decode_tps: optionalNumber(row.decode_tps, `verified_benchmarks[${index}].decode_tps`),
    vram_used_gib: optionalNumber(row.vram_used_gib, `verified_benchmarks[${index}].vram_used_gib`),
    ram_used_gib: optionalNumber(row.ram_used_gib, `verified_benchmarks[${index}].ram_used_gib`),
    source_label: `${labelledSource}${annotations ? `; ${annotations}` : ''}`,
    measured_at: missingMeasuredAt ? SEED_EPOCH : string(row.measured_at, `verified_benchmarks[${index}].measured_at`),
  };
}

function sqlValue(value) {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Non-finite SQL number');
    return String(value);
  }
  return `'${String(value).replaceAll("'", "''")}'`;
}

function insertSql(table, columns, rows, conflict, updates) {
  if (!rows.length) return `-- ${table}: no rows\n`;
  return rows.map((row) => {
    const values = columns.map((column) => sqlValue(row[column])).join(', ');
    return `INSERT INTO ${table} (${columns.join(', ')})\nVALUES (${values})\nON CONFLICT(${conflict}) DO UPDATE SET\n  ${updates.map((column) => `${column} = excluded.${column}`).join(', ')};\n`;
  }).join('\n');
}

export function validateAndProjectSeed(seed) {
  const input = record(seed, 'engram seed');
  for (const table of TABLE_NAMES) {
    // The public copy carries no workstation measurements.
    const mayBeEmpty = table === 'verified_benchmarks';
    if (!Array.isArray(input[table]) || (!input[table].length && !mayBeEmpty)) throw new Error(`${table} must be ${mayBeEmpty ? 'an' : 'a non-empty'} array`);
  }
  const engines = input.inference_engines.map(engineRow);
  const hardware = input.hardware_profiles.map(hardwareRow);
  const variants = input.model_variants.map((row, index) => variantRow(row, index, new Set(engines.map((entry) => entry.slug))));
  const benchmarks = input.verified_benchmarks.map((row, index) => benchmarkRow(row, index,
    new Map(variants.map((entry) => [entry.id, entry])), new Set(engines.map((entry) => entry.slug)), new Set(hardware.map((entry) => entry.slug))));
  // Preserve engine versions supplied by verified runs when no explicit
  // latest_version was provided by the packet.
  for (const [index, row] of input.verified_benchmarks.entries()) {
    if (row.engine_version === undefined) continue;
    const version = string(row.engine_version, `verified_benchmarks[${index}].engine_version`);
    const engine = engines.find((entry) => entry.slug === row.engine_slug);
    if (engine && !engine.latest_version) engine.latest_version = version;
  }
  unique(engines, 'inference_engines');
  unique(hardware, 'hardware_profiles');
  unique(variants, 'model_variants');
  unique(benchmarks, 'verified_benchmarks');
  return { inference_engines: engines, model_variants: variants, hardware_profiles: hardware, verified_benchmarks: benchmarks };
}

export function generateSeedSql(seed) {
  const rows = validateAndProjectSeed(seed);
  const engineColumns = ['id', 'slug', 'name', 'repo_url', 'latest_version', 'supported_backends_json', 'supported_formats_json', 'setup_guide_slug', 'notes', 'updated_at'];
  const variantColumns = ['id', 'model_family', 'display_name', 'total_params_b', 'active_params_b', 'is_moe', 'quant_format', 'weight_size_gib', 'max_context', 'is_abliterated', 'tags_json', 'licence', 'hf_repo', 'hf_revision', 'recommended_engine_slug', 'source_hash', 'updated_at'];
  const hardwareColumns = ['id', 'slug', 'name', 'vendor', 'arch', 'vram_gib', 'bandwidth_gbps', 'fp16_tflops', 'tdp_watts', 'supports_cuda13', 'supports_fp8', 'notes', 'updated_at'];
  const benchmarkColumns = ['id', 'hardware_slug', 'engine_slug', 'model_variant_id', 'context_tokens', 'prefill_tps', 'decode_tps', 'vram_used_gib', 'ram_used_gib', 'source_label', 'measured_at'];
  return [
    '-- TRACE migration-0083 deterministic engram seed. Do not edit generated SQL.\n',
    'PRAGMA foreign_keys=ON;\nBEGIN IMMEDIATE;\n',
    insertSql('inference_engines', engineColumns, rows.inference_engines, 'slug', engineColumns.filter((column) => !['id', 'slug'].includes(column))),
    insertSql('model_variants', variantColumns, rows.model_variants, 'id', variantColumns.filter((column) => column !== 'id')),
    insertSql('hardware_profiles', hardwareColumns, rows.hardware_profiles, 'slug', hardwareColumns.filter((column) => !['id', 'slug'].includes(column))),
    insertSql('verified_benchmarks', benchmarkColumns, rows.verified_benchmarks, 'id', benchmarkColumns.filter((column) => column !== 'id')),
    'COMMIT;\n',
  ].join('\n');
}

export function verifySeedSqlite(seed, migrationSql, generatedSql = generateSeedSql(seed)) {
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys=ON;');
    db.exec(migrationSql);
    db.exec(generatedSql);
    const snapshot = () => Object.fromEntries(TABLE_NAMES.map((table) => [table, db.prepare(`SELECT * FROM ${table} ORDER BY id`).all()]));
    const first = snapshot();
    db.exec(generatedSql);
    const second = snapshot();
    if (JSON.stringify(first) !== JSON.stringify(second)) throw new Error('Generated SQL is not idempotent: second pass changed row bytes');
    const counts = Object.fromEntries(TABLE_NAMES.map((table) => [table, Number(db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n)]));
    for (const table of TABLE_NAMES) {
      const expected = seed[table].length;
      if (counts[table] !== expected) throw new Error(`${table} count ${counts[table]} does not match seed count ${expected}`);
    }
    const foreignKeyErrors = db.prepare('PRAGMA foreign_key_check').all();
    if (foreignKeyErrors.length) throw new Error(`Foreign key check failed: ${JSON.stringify(foreignKeyErrors)}`);
    return counts;
  } finally {
    db.close();
  }
}

function main() {
  const args = process.argv.slice(2);
  const options = { input: DEFAULT_INPUT, out: null, verify: false };
  const seen = new Set();
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (seen.has(arg)) throw new Error(`Repeated option: ${arg}`);
    seen.add(arg);
    if (arg === '--verify-sqlite') options.verify = true;
    else if (arg === '--input' || arg === '--out') {
      const value = args[index + 1];
      if (!value || value.startsWith('--')) throw new Error(`${arg} requires a path`);
      options[arg.slice(2)] = resolve(value);
      index++;
    } else throw new Error(`Unknown option: ${arg}`);
  }
  const seed = JSON.parse(readFileSync(options.input, 'utf8'));
  const sql = generateSeedSql(seed);
  if (options.verify) {
    const counts = verifySeedSqlite(seed, readFileSync(DEFAULT_MIGRATION, 'utf8'), sql);
    if (options.out) writeFileSync(options.out, sql, 'utf8');
    else process.stdout.write(sql);
    console.error(JSON.stringify({ ok: true, counts }));
    return;
  }
  if (options.out) writeFileSync(options.out, sql, 'utf8');
  else process.stdout.write(sql);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(); } catch (error) {
    console.error(error instanceof Error ? error.message : 'Engram seed failed');
    process.exitCode = 1;
  }
}
