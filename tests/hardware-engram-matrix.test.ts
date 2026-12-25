import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SQLiteD1 } from "./sqlite-d1";
import {
  estimateFitAndSpeed,
  estimateKvCacheGib,
  recommendForHardware,
} from "../src/lib/server/hardware-estimator";
import {
  autoApproveCatalogueItems,
  promoteCatalogueRecordsToEngram,
} from "../src/lib/server/knowledge-import";

const MIGRATION_0082 = readFileSync("db/migration-0082-local-knowledge-import.sql", "utf8");
const MIGRATION_0083 = readFileSync("db/migration-0083-hardware-model-engram-matrix.sql", "utf8");

function freshDb(withEngram = true): SQLiteD1 {
  const db = new SQLiteD1();
  db.sqlite.exec(MIGRATION_0082);
  if (withEngram) db.sqlite.exec(MIGRATION_0083);
  return db;
}

const denseVariant = {
  id: "dense-7b-q4",
  model_family: "dense",
  display_name: "Dense 7B Q4",
  total_params_b: 7,
  active_params_b: 7,
  is_moe: 0,
  quant_format: "Q4_K_M",
  weight_size_gib: 4.5,
  max_context: 4096,
  is_abliterated: 0,
  tags_json: '["instruct"]',
  recommended_engine_slug: "llama.cpp",
};

const rtx3060 = {
  id: "rtx-3060",
  slug: "rtx-3060",
  name: "RTX 3060 12 GB",
  vendor: "NVIDIA",
  arch: "sm_86",
  vram_gib: 12,
  bandwidth_gbps: 360,
  fp16_tflops: 12.7,
  supports_cuda13: 0,
  supports_fp8: 0,
};

function insertEngine(db: SQLiteD1, slug = "llama.cpp"): void {
  db.sqlite.prepare(`
    INSERT INTO inference_engines (id, slug, name, repo_url, supported_backends_json, supported_formats_json)
    VALUES (?, ?, ?, ?, '["cuda12","cuda13","rocm-gfx1201","vulkan","metal","cpu"]', '["gguf","rad","strata","basalt","safetensors"]')
  `).run(slug, slug, slug, `https://github.com/ggml-org/${slug}`);
}

function insertHardware(db: SQLiteD1): void {
  db.sqlite.prepare(`
    INSERT INTO hardware_profiles
      (id, slug, name, vendor, arch, vram_gib, bandwidth_gbps, fp16_tflops, supports_cuda13, supports_fp8)
    VALUES ('rtx-3060', 'rtx-3060', 'RTX 3060 12 GB', 'NVIDIA', 'sm_86', 12, 360, 12.7, 0, 0)
  `).run();
}

function insertVariant(db: SQLiteD1, overrides: Record<string, unknown> = {}): void {
  const row = { ...denseVariant, ...overrides };
  db.sqlite.prepare(`
    INSERT INTO model_variants
      (id, model_family, display_name, total_params_b, active_params_b, is_moe, quant_format, weight_size_gib,
       max_context, is_abliterated, tags_json, recommended_engine_slug)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    row.id, row.model_family, row.display_name, row.total_params_b, row.active_params_b, row.is_moe,
    row.quant_format, row.weight_size_gib, row.max_context, row.is_abliterated, row.tags_json, row.recommended_engine_slug,
  );
}

test("migration 0083 creates the complete engram schema and defaults", () => {
  const db = freshDb();
  try {
    const expected = {
      inference_engines: ["id", "slug", "name", "repo_url", "latest_version", "supported_backends_json", "supported_formats_json", "setup_guide_slug", "notes", "updated_at"],
      model_variants: ["id", "model_family", "display_name", "total_params_b", "active_params_b", "is_moe", "quant_format", "weight_size_gib", "max_context", "is_abliterated", "tags_json", "licence", "hf_repo", "hf_revision", "recommended_engine_slug", "source_hash", "updated_at"],
      hardware_profiles: ["id", "slug", "name", "vendor", "arch", "vram_gib", "bandwidth_gbps", "fp16_tflops", "tdp_watts", "supports_cuda13", "supports_fp8", "notes", "updated_at"],
      verified_benchmarks: ["id", "hardware_slug", "engine_slug", "model_variant_id", "context_tokens", "prefill_tps", "decode_tps", "vram_used_gib", "ram_used_gib", "source_label", "measured_at"],
    };
    for (const [table, columns] of Object.entries(expected)) {
      const actual = db.sqlite.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
      assert.deepEqual(actual.map((column) => column.name), columns, table);
    }
    insertEngine(db);
    const engine = db.sqlite.prepare("SELECT supported_backends_json, supported_formats_json, updated_at FROM inference_engines WHERE slug = 'llama.cpp'").get() as Record<string, unknown>;
    assert.deepEqual(JSON.parse(String(engine.supported_backends_json)).includes("rocm-gfx1201"), true);
    assert.ok(engine.updated_at);
    assert.equal(db.sqlite.prepare("PRAGMA foreign_key_check").all().length, 0);
  } finally { db.close(); }
});

test("deterministic KV and full-VRAM fit are reproducible", () => {
  const hardware = { arch: "sm_86", vram_gib: 24, bandwidth_gbps: 360, fp16_tflops: 12.7, supports_fp8: 1 };
  const first = estimateFitAndSpeed(hardware, denseVariant, { contextTokens: 2048, kvQuant: "fp16" });
  const second = estimateFitAndSpeed(hardware, denseVariant, { contextTokens: 2048, kvQuant: "fp16" });
  assert.deepEqual(first, second);
  assert.equal(first.fit, "full_vram");
  assert.ok(first.kvCacheGib > 0);
  assert.equal(first.ramRequiredGib, 0);
  assert.ok(first.decodeTpsRange[0] > 0);
  assert.ok(first.prefillTpsRange);
  assert.ok(first.prefillTpsRange[1] >= first.prefillTpsRange[0]);
  const q8 = estimateFitAndSpeed(hardware, denseVariant, { contextTokens: 2048, kvQuant: "q8" });
  assert.ok(q8.kvCacheGib < first.kvCacheGib);
  assert.equal(estimateKvCacheGib(7, 2048, "fp8"), estimateKvCacheGib(7, 2048, "q8"));
});

test("RTX 3060 12 GB plus 32 GB DDR4 classifies MoE RAM offload", () => {
  const moe = {
    ...denseVariant,
    total_params_b: 35,
    active_params_b: 5,
    is_moe: 1,
    weight_size_gib: 20,
    max_context: 2048,
  };
  const result = estimateFitAndSpeed(rtx3060, moe, { systemRamGib: 32, ramBandwidthGbps: 25.6, contextTokens: 2048 });
  assert.equal(result.fit, "moe_ram_offload");
  assert.ok(result.ramRequiredGib > 0);
  assert.ok(result.effectiveBandwidthGbps < rtx3060.bandwidth_gbps);
  assert.ok(result.warnings.some((warning) => warning.includes("MoE")));
});

test("Pascal P40 warns about slow FP16 prefill and rejects oversized dense models", () => {
  const p40 = { arch: "sm_60", vram_gib: 24, bandwidth_gbps: 250, fp16_tflops: 22.6, supports_fp8: 0 };
  const pascal = estimateFitAndSpeed(p40, denseVariant, { contextTokens: 2048 });
  const ada = estimateFitAndSpeed({ ...p40, arch: "sm_89" }, denseVariant, { contextTokens: 2048 });
  assert.ok(pascal.warnings.some((warning) => /Pascal.*prefill/i.test(warning)));
  assert.ok(pascal.prefillTpsRange);
  assert.ok(ada.prefillTpsRange);
  assert.ok(pascal.prefillTpsRange[1] < ada.prefillTpsRange[1]);
  const tooLarge = estimateFitAndSpeed(rtx3060, { ...denseVariant, weight_size_gib: 100 }, { systemRamGib: 32 });
  assert.equal(tooLarge.fit, "too_large");
  assert.deepEqual(tooLarge.decodeTpsRange, [0, 0]);
});

test("recommendForHardware filters abliterated rows and attaches exact measured benchmarks", async () => {
  const db = freshDb();
  try {
    insertEngine(db);
    insertHardware(db);
    insertVariant(db);
    insertVariant(db, { id: "ablit-7b-q4", display_name: "Abliterated 7B Q4", is_abliterated: 1, tags_json: '["abliterated"]' });
    db.sqlite.prepare(`
      INSERT INTO verified_benchmarks
        (id, hardware_slug, engine_slug, model_variant_id, context_tokens, prefill_tps, decode_tps, vram_used_gib, ram_used_gib, source_label, measured_at)
      VALUES ('bench-1', 'rtx-3060', 'llama.cpp', 'dense-7b-q4', 2048, 18.5, 42.5, 7.2, 0, 'lab-run-1', '2026-10-23T00:00:00Z')
    `).run();
    const ordinary = await recommendForHardware(db.asD1(), { vramGib: 12, arch: "sm_86", systemRamGib: 32 });
    assert.equal(ordinary.count, 1);
    assert.equal(ordinary.recommendations[0].modelVariantId, "dense-7b-q4");
    assert.equal(ordinary.recommendations[0].measuredBenchmark?.decode_tps, 42.5);
    assert.equal(ordinary.recommendations[0].measuredBenchmark?.prefill_tps, 18.5);
    const onlyAbliterated = await recommendForHardware(db.asD1(), { vramGib: 12, arch: "sm_86", onlyAbliterated: true });
    assert.equal(onlyAbliterated.count, 1);
    assert.equal(onlyAbliterated.recommendations[0].isAbliterated, true);
    const included = await recommendForHardware(db.asD1(), { vramGib: 12, arch: "sm_86", includeAbliterated: true });
    assert.equal(included.count, 2);
  } finally { db.close(); }
});

function stageCatalogueItem(db: SQLiteD1, itemId: string, url: string, payload: Record<string, unknown>, hash: string): void {
  db.sqlite.prepare(`
    INSERT INTO knowledge_import_items
      (batch_id, item_id, idempotency_key, record_type, proposed_action, canonical_url, normalized_hash, payload_json)
    VALUES ('ENGRAM-TEST-BATCH', ?, ?, 'catalogue_record', 'create', ?, ?, ?)
  `).run(itemId, hash.repeat(64).slice(0, 64), url, hash.repeat(64).slice(0, 64), JSON.stringify(payload));
}

test("catalogue auto-approval upserts recognised engine and HF/GGUF metadata", async () => {
  const db = freshDb();
  try {
    db.sqlite.prepare(`
      INSERT INTO knowledge_import_batches
        (batch_id, local_run_id, schema_version, items_sha256, batch_checksum, producer_json, operator_identity, item_count, receipt_json)
      VALUES ('ENGRAM-TEST-BATCH', 'local-engram', 'trace-know-batch-v1', ?, ?, '{"system":"trace-local-acquisition"}', 'publisher@example.test', 2, '{}')
    `).run("a".repeat(64), "b".repeat(64));
    stageCatalogueItem(db, "engine-item", "https://github.com/ggml-org/llama.cpp/releases/tag/b1234", {
      kind: "github_release", repo: "ggml-org/llama.cpp", name: "llama.cpp", tag_name: "b1234",
      supported_backends: ["cuda12", "rocm-gfx1201"], supported_formats: ["gguf"],
    }, "c");
    stageCatalogueItem(db, "model-item", "https://huggingface.co/Qwen/Qwen3-7B", {
      kind: "model_variant", hf_repo: "Qwen/Qwen3-7B", hf_revision: "abc123", quant_format: "Q4_K_M",
      total_params_b: "7B", active_params_b: 7, weight_size_gib: 4.5, max_context: "128K",
      recommended_engine_slug: "llama.cpp", tags: ["instruct"],
    }, "d");
    assert.equal(await autoApproveCatalogueItems(db.asD1(), "ENGRAM-TEST-BATCH", "publisher@example.test"), 2);
    const engine = db.sqlite.prepare("SELECT * FROM inference_engines WHERE slug = 'llama.cpp'").get() as Record<string, unknown>;
    assert.equal(engine.latest_version, "b1234");
    assert.deepEqual(JSON.parse(String(engine.supported_backends_json)), ["cuda12", "rocm-gfx1201"]);
    const model = db.sqlite.prepare("SELECT * FROM model_variants WHERE id = 'hf:Qwen/Qwen3-7B:Q4_K_M'").get() as Record<string, unknown>;
    assert.equal(model.total_params_b, 7);
    assert.equal(model.max_context, 128000);
    assert.equal(model.recommended_engine_slug, "llama.cpp");
    assert.equal(model.source_hash, "d".repeat(64));
    // Replaying the durable promotion updates rather than duplicating rows.
    db.sqlite.prepare("UPDATE knowledge_import_items SET payload_json = ? WHERE item_id = 'engine-item'").run(JSON.stringify({
      kind: "github_release", repo: "ggml-org/llama.cpp", name: "llama.cpp", tag_name: "b1235",
      supported_backends: ["cuda12"], supported_formats: ["gguf"],
    }));
    const promoted = await promoteCatalogueRecordsToEngram(db.asD1(), "ENGRAM-TEST-BATCH");
    assert.equal(promoted.engines, 1);
    assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM inference_engines").get()?.n, 1);
    assert.equal(db.sqlite.prepare("SELECT latest_version FROM inference_engines WHERE slug = 'llama.cpp'").get()?.latest_version, "b1235");
  } finally { db.close(); }
});

test("catalogue promotion is a no-op on pre-0083 fixtures", async () => {
  const db = freshDb(false);
  try {
    const result = await promoteCatalogueRecordsToEngram(db.asD1(), "ENGRAM-TEST-BATCH");
    assert.deepEqual(result, { engines: 0, models: 0, skipped: true });
  } finally { db.close(); }
});
