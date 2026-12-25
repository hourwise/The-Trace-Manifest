#!/usr/bin/env node
/**
 * Deterministic, idempotent SQL generator for migration-0084 relational tables:
 *   cpu_platforms, os_profiles, engine_hardware_compatibility, creative_workflow_profiles
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_INPUT = fileURLToPath(new URL('../local/acquisition/engram-relations-seed.json', import.meta.url));
const MIGRATION_0083 = fileURLToPath(new URL('../db/migration-0083-hardware-model-engram-matrix.sql', import.meta.url));
const MIGRATION_0084 = fileURLToPath(new URL('../db/migration-0084-engram-relations-and-platforms.sql', import.meta.url));
const EPOCH = '2026-12-22T00:00:00Z';

function sqlValue(v) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return String(v);
  if (typeof v === 'boolean') return v ? '1' : '0';
  return `'${String(v).replaceAll("'", "''")}'`;
}

function upsert(table, columns, row, conflictCol = 'id') {
  const vals = columns.map((c) => sqlValue(row[c]));
  const updates = columns.filter((c) => c !== conflictCol).map((c) => `${c} = excluded.${c}`);
  return `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${vals.join(', ')}) ON CONFLICT(${conflictCol}) DO UPDATE SET ${updates.join(', ')};`;
}

export function generateRelationsSql(data) {
  const stmts = [];
  for (const r of data.cpu_platforms ?? []) {
    stmts.push(upsert('cpu_platforms', [
      'id', 'slug', 'name', 'vendor', 'socket', 'memory_channels', 'ddr_gen',
      'typical_bandwidth_gbps', 'has_avx512', 'has_amx', 'evidence_status', 'notes', 'updated_at',
    ], { ...r, id: r.id ?? r.slug, updated_at: r.updated_at ?? EPOCH }));
  }
  for (const r of data.os_profiles ?? []) {
    stmts.push(upsert('os_profiles', [
      'id', 'slug', 'name', 'family', 'cuda_status', 'rocm_status', 'vulkan_status',
      'metal_status', 'cann_status', 'vram_overhead_pct', 'evidence_status', 'notes', 'updated_at',
    ], { ...r, id: r.id ?? r.slug, updated_at: r.updated_at ?? EPOCH }));
  }
  for (const r of data.engine_hardware_compatibility ?? []) {
    stmts.push(upsert('engine_hardware_compatibility', [
      'id', 'hardware_group', 'hardware_arch', 'engine_slug', 'backend', 'os_family',
      'status', 'min_version', 'install_hint', 'launch_template', 'evidence_status', 'source_url', 'notes', 'updated_at',
    ], { ...r, updated_at: r.updated_at ?? EPOCH }));
  }
  for (const r of data.creative_workflow_profiles ?? []) {
    stmts.push(upsert('creative_workflow_profiles', [
      'id', 'slug', 'name', 'modality', 'model_slug', 'engine_slug', 'min_vram_gib',
      'recommended_vram_gib', 'metric_unit', 'measured_value', 'hardware_slug', 'resolution_or_scope',
      'evidence_status', 'notes', 'updated_at',
    ], { ...r, id: r.id ?? r.slug, updated_at: r.updated_at ?? EPOCH }));
  }
  return stmts.join('\n') + '\n';
}

const args = process.argv.slice(2);
const inputPath = args.includes('--input') ? resolve(args[args.indexOf('--input') + 1]) : DEFAULT_INPUT;
const outPath = args.includes('--out') ? resolve(args[args.indexOf('--out') + 1]) : null;
const verify = args.includes('--verify-sqlite');
const baseSeedSqlPath = args.includes('--base-sql') ? resolve(args[args.indexOf('--base-sql') + 1]) : null;

const data = JSON.parse(readFileSync(inputPath, 'utf8'));
const sql = generateRelationsSql(data);
if (outPath) writeFileSync(outPath, sql, 'utf8');
else process.stdout.write(sql);

if (verify) {
  const require = createRequire(import.meta.url);
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(readFileSync(MIGRATION_0083, 'utf8'));
  db.exec(readFileSync(MIGRATION_0084, 'utf8'));
  if (baseSeedSqlPath) db.exec(readFileSync(baseSeedSqlPath, 'utf8'));
  db.exec(sql);
  db.exec(sql);
  const counts = {};
  for (const t of ['cpu_platforms', 'os_profiles', 'engine_hardware_compatibility', 'creative_workflow_profiles']) {
    counts[t] = db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get().c;
  }
  db.close();
  process.stderr.write(JSON.stringify({ ok: true, counts }) + '\n');
}
