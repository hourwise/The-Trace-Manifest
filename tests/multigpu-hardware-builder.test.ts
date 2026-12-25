import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SQLiteD1 } from "./sqlite-d1";
import {
  RecommendationRequestError,
  classifyTopology,
  computePooledMetrics,
  parseGpuTokens,
  recommendForRig,
  type RigRecommendationResult,
} from "../src/lib/server/hardware-recommend-core";

// @ts-ignore -- executable .mjs exports are exercised by tsx test runner
const seedModule: any = await import("../scripts/seed-engram.mjs");
const SEED = JSON.parse(readFileSync("local/acquisition/engram-seed.json", "utf8"));
const MIGRATION_0083 = readFileSync("db/migration-0083-hardware-model-engram-matrix.sql", "utf8");
const MIGRATION_0084 = readFileSync("db/migration-0084-engram-relations-and-platforms.sql", "utf8");
const MIGRATION_0087 = readFileSync("db/migration-0087-openevals-leaderboard.sql", "utf8");
const MIGRATION_0091 = readFileSync("db/migration-0091-model-benchmark-scores.sql", "utf8");
const MIGRATION_0092 = readFileSync("db/migration-0092-multigpu-engines.sql", "utf8");

function freshDb(): SQLiteD1 {
  const db = new SQLiteD1();
  db.sqlite.exec(MIGRATION_0083);
  db.sqlite.exec(MIGRATION_0084);
  db.sqlite.exec(MIGRATION_0087);
  db.sqlite.exec(MIGRATION_0091);
  db.sqlite.exec(MIGRATION_0092);
  db.sqlite.exec(seedModule.generateSeedSql(SEED));
  const insertScore = db.sqlite.prepare(`
    INSERT OR REPLACE INTO model_benchmark_scores
      (id, model_variant_id, model_family, quant_format, score_scope, evidence_source, source_name,
       source_url, combined_score, swe_verified, terminal_bench, gpqa_diamond, mmlu_pro, aime, hle,
       livecodebench, eval_count, snapshot_date)
    VALUES (?, ?, ?, ?, 'base_model', ?, ?, 'https://huggingface.co/audit-fixture', ?, ?, ?, ?, ?, ?, ?, ?, 7, '2026-12-24')
  `);
  insertScore.run("score-qwen4", "qwen-4-35b-a3b-q4-k-m", "Qwen 4 35B-A3B", "Q4_K_M", "independent_eval", "Model card", 81.2, 70.1, 60.2, 81.5, 84.2, 90.4, 22.0, 88.1);
  insertScore.run("score-qwen32", "qwen-3-32b-q4-k-m", "Qwen 3 32B", "Q4_K_M", "independent_eval", "Model card", 66.5, 53.0, 42.0, 70.0, 75.0, 80.0, 15.0, 70.0);
  insertScore.run("score-llama70", "llama-3-3-70b-q4-k-m", "Llama 3.3 70B", "Q4_K_M", "independent_eval", "Model card", 61.2, 50.0, 38.0, 66.0, 72.0, 75.0, 12.0, 64.0);
  db.sqlite.prepare(`
    INSERT OR REPLACE INTO openevals_leaderboard
      (model_id, model_name, provider, parameters_billions, aggregate_score, swe_verified_score, gpqa_score, coverage_count, snapshot_date)
    VALUES ('openevals-gemma26', 'Gemma 4 26B A4B', 'Google', 26, 75.5, 64.0, 80.0, 6, '2026-12-24')
  `).run();
  return db;
}

const BASE = { ram: 64, ramBw: 85, os: "linux", workload: "llm", context: 16384 } as const;

function assertNoBrokenArtifacts(result: RigRecommendationResult): void {
  const models = [
    ...result.models,
    ...result.dedicatedSlots.flatMap((slot) => slot.topModels),
  ];
  assert.ok(models.length > 0, "expected at least one model");
  for (const model of models) {
    for (const field of [model.launchCmd, model.downloadCmd, model.launchSh, model.llamaSwapYaml] as const) {
      assert.ok(field.trim().length > 0, `${model.id} missing generated content`);
      assert.doesNotMatch(field, /\bundefined\b|\bNaN\b/);
      assert.doesNotMatch(field, /<[A-Za-z][^>\n]*>/);
    }
    const config = JSON.parse(model.configJson) as Record<string, any>;
    assert.equal(config.engine, model.recommendedEngine);
    assert.equal(config.launchCommand, model.launchCmd);
    assert.ok(config.hardware);
  }
  if (result.dedicatedBundle) {
    assert.ok(result.dedicatedBundle.launchSh.includes("#!/usr/bin/env bash"));
    assert.ok(result.dedicatedBundle.llamaSwapYaml.includes("models:"));
    assert.doesNotMatch(result.dedicatedBundle.launchSh, /\bundefined\b|\bNaN\b/);
    assert.doesNotMatch(result.dedicatedBundle.llamaSwapYaml, /\bundefined\b|\bNaN\b/);
  }
}

test("migration-0092 is additive, idempotent, and seeds community engines", () => {
  assert.match(MIGRATION_0092, /INSERT\s+OR\s+IGNORE\s+INTO\s+inference_engines/i);
  assert.match(MIGRATION_0092, /INSERT\s+OR\s+IGNORE\s+INTO\s+engine_hardware_compatibility/i);
  for (const slug of ["wici", "pulsar", "dwarfstar-4"]) assert.ok(MIGRATION_0092.includes(`'${slug}'`));
  const seedSlugs = new Set<string>((SEED.inference_engines as Array<Record<string, any>>).map((engine) => engine.slug));
  for (const slug of ["wici", "pulsar", "dwarfstar-4"]) assert.ok(seedSlugs.has(slug), `seed missing ${slug}`);
  const db = new SQLiteD1();
  try {
    db.sqlite.exec(MIGRATION_0083);
    db.sqlite.exec(MIGRATION_0084);
    db.sqlite.exec(MIGRATION_0092);
    const first = Number((db.sqlite.prepare("SELECT COUNT(*) AS n FROM inference_engines").get() as any).n);
    const firstCompat = Number((db.sqlite.prepare("SELECT COUNT(*) AS n FROM engine_hardware_compatibility").get() as any).n);
    assert.equal(first, 3);
    assert.ok(firstCompat >= 3);
    db.sqlite.exec(MIGRATION_0092);
    assert.equal(Number((db.sqlite.prepare("SELECT COUNT(*) AS n FROM inference_engines").get() as any).n), first);
    assert.equal(Number((db.sqlite.prepare("SELECT COUNT(*) AS n FROM engine_hardware_compatibility").get() as any).n), firstCompat);
    assert.equal(db.sqlite.prepare("PRAGMA foreign_key_check").all().length, 0);
  } finally {
    db.close();
  }
});

test("GPU token parsing supports slug:count, caps at four slots, and classifyTopology detects all modes", () => {
  assert.deepEqual(parseGpuTokens("rtx-3090-24gb:2"), ["rtx-3090-24gb", "rtx-3090-24gb"]);
  assert.deepEqual(parseGpuTokens("rtx-4080-16gb,rtx-3090-24gb"), ["rtx-4080-16gb", "rtx-3090-24gb"]);
  assert.equal(parseGpuTokens("rtx-3090-24gb:9").length, 4);
  assert.equal(parseGpuTokens("a,b,c,d,e").length, 4);
  assert.equal(classifyTopology([{ slug: "rtx-3090-24gb", vendor: "NVIDIA" }]), "single");
  assert.equal(classifyTopology([
    { slug: "rtx-3090-24gb", vendor: "NVIDIA" },
    { slug: "rtx-3090-24gb", vendor: "NVIDIA" },
  ]), "same_vendor_identical");
  assert.equal(classifyTopology([
    { slug: "rtx-4080-16gb", vendor: "NVIDIA" },
    { slug: "rtx-3090-24gb", vendor: "NVIDIA" },
  ]), "same_vendor_mixed");
  assert.equal(classifyTopology([
    { slug: "radeon-ai-pro-r9700-32gb", vendor: "AMD" },
    { slug: "rtx-4060-ti-16gb", vendor: "NVIDIA" },
  ]), "cross_vendor_mixed");
});

test("legacy single-GPU hardware/gpuCount callers remain backwards-compatible", async () => {
  const db = freshDb();
  try {
    const single = await recommendForRig(db.asD1(), { hardware: "rtx-3060-12gb", ...BASE });
    assert.equal(single.topology, "single");
    assert.equal(single.hardware.gpuCount, 1);
    assert.equal(single.hardware.totalVramGib, 12);
    assert.equal(single.hardware.contextTokens, 16384);
    assert.ok(Array.isArray(single.models) && single.models.length > 0);
    assert.ok(Array.isArray(single.communityBenchmarks));
    assert.ok(Array.isArray(single.compatibilityRoutes));
    assert.ok(single.supportedEngineSlugs.includes("llama-cpp"));
    for (const field of ["combinedScore", "sweVerifiedScore", "gpqaScore", "openEvalsScore", "scoreSource", "releaseDate"]) {
      assert.ok(Object.hasOwn(single.models[0], field), `model missing ${field}`);
    }
    assert.equal(single.dedicatedSlots.length, 0);
    assert.equal(single.dedicatedBundle, null);
    const legacyDual = await recommendForRig(db.asD1(), { hardware: "rtx-3060-12gb", gpuCount: 2, ...BASE });
    assert.equal(legacyDual.topology, "same_vendor_identical");
    assert.equal(legacyDual.hardware.gpuCount, 2);
    assert.equal(legacyDual.hardware.totalVramGib, 24);
    assertNoBrokenArtifacts(single);
  } finally {
    db.close();
  }
});

test("pooled identical GPUs scale bandwidth by PCIe efficiency and emit exact -ts", async () => {
  const db = freshDb();
  try {
    const result = await recommendForRig(db.asD1(), { gpus: "rtx-3090-24gb:2", ...BASE });
    assert.equal(result.topology, "same_vendor_identical");
    assert.equal(result.hardware.totalVramGib, 48);
    assert.equal(result.tensorSplitCsv, "24,24");
    const expectedBw = Number((936 * 0.82).toFixed(2));
    assert.equal(result.effectiveBandwidthGbps, expectedBw);
    assert.ok(result.supportedEngineSlugs.includes("vllm"));
    assert.ok(result.supportedEngineSlugs.includes("strata"));
    assert.ok(!result.supportedEngineSlugs.includes("basalt"));
    assert.ok(!result.supportedEngineSlugs.includes("ninfer"));
    assert.ok(!result.supportedEngineSlugs.includes("lapilli"));
    assert.ok(!result.supportedEngineSlugs.includes("basalt-ada"));
    const top = result.models[0];
    assert.equal(top.recommendedEngine, "llama-cpp");
    assert.match(top.launchCmd, /-ngl 99 -ts 24,24/);
    assertNoBrokenArtifacts(result);
  } finally {
    db.close();
  }
});

test("mixed NVIDIA Ada+Ampere pools with basalt-ada -DPEER_AMPERE note and realistic bandwidth", async () => {
  const db = freshDb();
  try {
    const result = await recommendForRig(db.asD1(), { gpus: "rtx-4080-16gb,rtx-3090-24gb", ...BASE });
    assert.equal(result.topology, "same_vendor_mixed");
    assert.equal(result.hardware.totalVramGib, 40);
    assert.equal(result.tensorSplitCsv, "16,24");
    for (const engine of ["llama-cpp", "ik-llama-cpp", "vllm", "strata", "project-maya", "exllamav3", "koboldcpp", "ollama", "wici", "pulsar", "dwarfstar-4", "basalt-ada"]) {
      assert.ok(result.supportedEngineSlugs.includes(engine), `missing ${engine}`);
    }
    assert.ok(!result.supportedEngineSlugs.includes("basalt"));
    assert.ok(!result.supportedEngineSlugs.includes("ninfer"));
    assert.ok(!result.supportedEngineSlugs.includes("lapilli"));
    assert.match(result.topologyNote, /-ngl 99 -ts 16,24/);
    assert.match(result.topologyNote, /-DPEER_AMPERE=ON/);
    assert.match(result.topologyNote, /--devd CUDA0/);
    assert.match(result.topologyNote, /highest-bandwidth/i);
    // Mixed unequal bandwidth is VRAM-weighted and sync-penalised below the naive weighted average.
    const weighted = (16 * 717 + 24 * 936) / 40;
    assert.ok(result.effectiveBandwidthGbps < weighted);
    assert.ok(result.effectiveBandwidthGbps < 936);
    const top = result.models[0];
    assert.match(top.launchCmd, /-ngl 99 -ts 16,24/);
    for (const model of result.models) assert.ok(result.supportedEngineSlugs.includes(model.recommendedEngine));
    assertNoBrokenArtifacts(result);
  } finally {
    db.close();
  }
});

test("mixed NVIDIA Ada+Turing and Blackwell+Ada apply strict arch gates", async () => {
  const db = freshDb();
  try {
    const adaTuring = await recommendForRig(db.asD1(), { gpus: "rtx-4090-24gb,rtx-2080-ti-22gb", ...BASE });
    assert.equal(adaTuring.topology, "same_vendor_mixed");
    assert.equal(adaTuring.gpuSlots[1].slug, "rtx-2080-ti-22gb-mod");
    assert.equal(adaTuring.tensorSplitCsv, "24,22");
    assert.ok(!adaTuring.supportedEngineSlugs.includes("basalt-ada"));
    assert.ok(!adaTuring.supportedEngineSlugs.includes("basalt"));
    assert.ok(!adaTuring.supportedEngineSlugs.includes("ninfer"));
    assert.ok(!adaTuring.supportedEngineSlugs.includes("lapilli"));
    assert.ok(adaTuring.supportedEngineSlugs.includes("wici"));
    assert.match(adaTuring.models[0].launchCmd, /-ts 24,22/);

    const blackwellAda = await recommendForRig(db.asD1(), { gpus: "rtx-5090-32gb,rtx-4090-24gb", ...BASE });
    assert.equal(blackwellAda.topology, "same_vendor_mixed");
    assert.equal(blackwellAda.tensorSplitCsv, "32,24");
    assert.ok(!blackwellAda.supportedEngineSlugs.includes("basalt"));
    assert.ok(!blackwellAda.supportedEngineSlugs.includes("ninfer"));
    assert.ok(!blackwellAda.supportedEngineSlugs.includes("basalt-ada"));
    assert.ok(!blackwellAda.supportedEngineSlugs.includes("lapilli"));
    assert.ok(blackwellAda.supportedEngineSlugs.includes("llama-cpp"));

    const blackwellIdentical = await recommendForRig(db.asD1(), { gpus: "rtx-5090-32gb:2", ...BASE });
    assert.ok(blackwellIdentical.supportedEngineSlugs.includes("basalt"));
    assert.ok(blackwellIdentical.supportedEngineSlugs.includes("ninfer"));
    assert.ok(!blackwellIdentical.supportedEngineSlugs.includes("basalt-ada"));
  } finally {
    db.close();
  }
});

test("mixed AMD RDNA4+RDNA3 filters radiance while all-RDNA4 enables it", async () => {
  const db = freshDb();
  try {
    const mixed = await recommendForRig(db.asD1(), { gpus: "radeon-ai-pro-r9700-32gb,rx-7900-xtx-24gb", ...BASE });
    assert.equal(mixed.topology, "same_vendor_mixed");
    assert.deepEqual(mixed.supportedEngineSlugs, ["llama-cpp", "ik-llama-cpp", "strata", "project-maya", "koboldcpp"]);
    assert.ok(!mixed.supportedEngineSlugs.includes("radiance"));
    const identical = await recommendForRig(db.asD1(), { gpus: "radeon-ai-pro-r9700-32gb:2", ...BASE });
    assert.equal(identical.topology, "same_vendor_identical");
    assert.ok(identical.supportedEngineSlugs.includes("radiance"));
    const cross = await recommendForRig(db.asD1(), { gpus: "radeon-ai-pro-r9700-32gb,rtx-4060-ti-16gb", ...BASE });
    assert.ok(!cross.supportedEngineSlugs.includes("radiance"));
  } finally {
    db.close();
  }
});

test("cross-vendor mixed pooling uses Vulkan only with --device and exact -ts", async () => {
  const db = freshDb();
  try {
    const result = await recommendForRig(db.asD1(), { gpus: "radeon-ai-pro-r9700-32gb,rtx-4060-ti-16gb", ...BASE });
    assert.equal(result.topology, "cross_vendor_mixed");
    assert.equal(result.hardware.totalVramGib, 48);
    assert.deepEqual(result.supportedEngineSlugs, ["llama-cpp", "ik-llama-cpp", "koboldcpp", "ollama"]);
    for (const banned of ["vllm", "sglang", "tensorrt-llm", "exllamav3", "basalt", "basalt-ada", "ninfer", "lapilli", "ktransformers", "radiance", "brilliance", "vllm-radiance", "mlx", "splash-omlx"]) {
      assert.ok(!result.supportedEngineSlugs.includes(banned), `cross-vendor must filter ${banned}`);
    }
    assert.match(result.topologyNote, /Vulkan/);
    assert.match(result.topologyNote, /--device Vulkan0,Vulkan1/);
    assert.match(result.topologyNote, /-ts 32,16/);
    const top = result.models[0];
    assert.equal(top.recommendedEngine, "llama-cpp");
    assert.match(top.launchCmd, /--device Vulkan0,Vulkan1 -ts 32,16/);
    assert.match(top.launchSh, /--device Vulkan0,Vulkan1 -ts 32,16/);
    assert.match(top.llamaSwapYaml, /--device Vulkan0,Vulkan1 -ts 32,16/);
    for (const model of result.models) {
      assert.ok(result.supportedEngineSlugs.includes(model.recommendedEngine));
    }
    assertNoBrokenArtifacts(result);

    const threeGpu = await recommendForRig(db.asD1(), { gpus: "rtx-4090-24gb,rtx-3090-24gb,rx-7900-xtx-24gb", ...BASE });
    assert.equal(threeGpu.topology, "cross_vendor_mixed");
    assert.equal(threeGpu.hardware.gpuCount, 3);
    assert.equal(threeGpu.tensorSplitCsv, "24,24,24");
    assert.match(threeGpu.topologyNote, /--device Vulkan0,Vulkan1,Vulkan2/);
    assert.match(threeGpu.models[0].launchCmd, /--device Vulkan0,Vulkan1,Vulkan2 -ts 24,24,24/);
    const maxBw = Math.max(...threeGpu.gpuSlots.map((slot) => slot.bandwidthGbps));
    assert.ok(threeGpu.effectiveBandwidthGbps < maxBw);
  } finally {
    db.close();
  }
});

test("incompatible pooled engines are cleanly flagged with no broken commands", async () => {
  const db = freshDb();
  try {
    const bad = await recommendForRig(db.asD1(), { gpus: "radeon-ai-pro-r9700-32gb,rtx-4060-ti-16gb", engine: "vllm", ...BASE });
    assert.equal(bad.engineCompatible, false);
    assert.equal(bad.models.length, 0);
    assert.match(String(bad.engineWarning), /not compatible/i);
    assert.ok(bad.warnings.some((warning) => /not compatible/i.test(warning)));
    assert.equal(bad.dedicatedSlots.length, 0);

    for (const engine of ["llama-cpp", "ik-llama-cpp", "koboldcpp", "ollama"]) {
      const ok = await recommendForRig(db.asD1(), { gpus: "radeon-ai-pro-r9700-32gb,rtx-4060-ti-16gb", engine, ...BASE });
      assert.equal(ok.engineCompatible, true, engine);
      assert.ok(ok.models.length > 0, `expected models for ${engine}`);
      for (const model of ok.models) {
        assert.equal(model.recommendedEngine, engine);
        assertNoBrokenArtifacts({
          ...ok,
          models: [model],
        });
      }
    }
  } finally {
    db.close();
  }
});

test("dedicated mode evaluates each card independently with device pins, staggered ports, and combined bundle", async () => {
  const db = freshDb();
  try {
    const result = await recommendForRig(db.asD1(), { gpus: "rtx-4080-16gb,rtx-3090-24gb", multiGpuMode: "dedicated", ...BASE });
    assert.equal(result.multiGpuMode, "dedicated");
    assert.equal(result.models.length, 0);
    assert.equal(result.dedicatedSlots.length, 2);
    assert.equal(result.dedicatedSlots[0].slotIndex, 1);
    assert.equal(result.dedicatedSlots[0].roleLabel, "Primary Model (Coding / Reasoning)");
    assert.equal(result.dedicatedSlots[0].port, 8080);
    assert.equal(result.dedicatedSlots[0].devicePin, "CUDA_VISIBLE_DEVICES=0");
    assert.equal(result.dedicatedSlots[1].roleLabel, "Secondary / Companion (Vision, Fast Triage, or Second Model)");
    assert.equal(result.dedicatedSlots[1].port, 8081);
    assert.equal(result.dedicatedSlots[1].devicePin, "CUDA_VISIBLE_DEVICES=1");
    assert.equal(result.dedicatedSlots[0].hardware.slug, "rtx-4080-16gb");
    assert.equal(result.dedicatedSlots[1].hardware.vram_gib, 24);
    assert.ok(result.dedicatedSlots[0].topModels.length > 0);
    assert.ok(result.dedicatedSlots[1].topModels.length > 0);
    for (const slot of result.dedicatedSlots) {
      const top = slot.topModels[0];
      assert.ok(top.launchCmd.includes(slot.devicePin));
      assert.ok(top.launchCmd.includes(`--port ${slot.port}`));
      assert.ok(Object.hasOwn(slot, "supportedEngineSlugs"));
      assert.ok(slot.supportedEngineSlugs.includes("llama-cpp"));
    }
    assert.ok(result.dedicatedBundle);
    assert.ok(result.dedicatedBundle!.launchSh.includes("CUDA_VISIBLE_DEVICES=0"));
    assert.ok(result.dedicatedBundle!.launchSh.includes("CUDA_VISIBLE_DEVICES=1"));
    assert.ok(result.dedicatedBundle!.launchSh.includes("--port 8080"));
    assert.ok(result.dedicatedBundle!.launchSh.includes("--port 8081"));
    assert.ok(result.dedicatedBundle!.launchSh.includes("wait"));
    assert.ok(result.dedicatedBundle!.llamaSwapYaml.includes("http://127.0.0.1:8080"));
    assert.ok(result.dedicatedBundle!.llamaSwapYaml.includes("http://127.0.0.1:8081"));
    assertNoBrokenArtifacts(result);

    const cross = await recommendForRig(db.asD1(), { gpus: "radeon-ai-pro-r9700-32gb,rtx-4060-ti-16gb", multiGpuMode: "dedicated", ...BASE });
    assert.equal(cross.dedicatedSlots[0].devicePin, "HIP_VISIBLE_DEVICES=0");
    assert.equal(cross.dedicatedSlots[1].devicePin, "CUDA_VISIBLE_DEVICES=0");
    assert.equal(cross.dedicatedSlots[0].port, 8080);
    assert.equal(cross.dedicatedSlots[1].port, 8081);
    assert.ok(cross.dedicatedSlots[0].supportedEngineSlugs.includes("radiance"));
    assert.ok(cross.dedicatedSlots[1].supportedEngineSlugs.includes("vllm"));
    assertNoBrokenArtifacts(cross);

    const triple = await recommendForRig(db.asD1(), { gpus: "rtx-4090-24gb,rtx-3090-24gb,rx-7900-xtx-24gb", multiGpuMode: "dedicated", ...BASE });
    assert.equal(triple.dedicatedSlots.length, 3);
    assert.equal(triple.dedicatedSlots[2].roleLabel, "Auxiliary / Embeddings / Specialist");
    assert.equal(triple.dedicatedSlots[2].port, 8082);
    assert.equal(triple.dedicatedSlots[2].devicePin, "HIP_VISIBLE_DEVICES=0");
  } finally {
    db.close();
  }
});

test("benchmark scores join with OpenEvals fallback and recency-first ranking", async () => {
  const db = freshDb();
  try {
    const result = await recommendForRig(db.asD1(), { gpus: "rtx-3090-24gb:2", ...BASE });
    const qwen = result.models.find((model) => model.id === "qwen-4-35b-a3b-q4-k-m");
    assert.ok(qwen, "expected Qwen 4 35B model");
    assert.equal(qwen!.combinedScore, 81.2);
    assert.equal(qwen!.sweVerifiedScore, 70.1);
    assert.equal(qwen!.gpqaScore, 81.5);
    assert.equal(qwen!.scoreSource, "model_benchmark_scores");
    assert.ok(qwen!.releaseDate.length > 0);
    assert.ok(qwen!.releaseSort >= 202600);

    const gemma26 = result.models.find((model) => model.id === "gemma-4-26b-a4b-q4-k-m");
    assert.ok(gemma26, "expected Gemma 4 26B model");
    assert.equal(gemma26!.combinedScore, 75.5);
    assert.equal(gemma26!.openEvalsScore, 75.5);
    assert.equal(gemma26!.scoreSource, "openevals_leaderboard");

    const top = result.models[0];
    assert.ok(top.releaseSort >= 202600, `top model should be 2026, got ${top.displayName} ${top.releaseDate}`);
    assert.ok(top.totalParamsB >= 12, `top model should be flagship-size, got ${top.displayName}`);
    const legacy = result.models.find((model) => model.id === "llama-3-3-70b-q4-k-m");
    if (legacy) assert.ok(top.rankingScore > legacy.rankingScore);
    const tiny = result.models.find((model) => /LFM2 1\.2B/i.test(model.displayName));
    if (tiny) assert.ok(top.rankingScore > tiny.rankingScore);

    const fitOrder: Record<string, number> = { full_vram: 0, moe_ram_offload: 1, nvme_3tier_offload: 2, cpu_only: 3 };
    let previous = -1;
    for (const model of result.models) {
      const current = fitOrder[model.fit] ?? 99;
      assert.ok(current >= previous, `fit tier ordering violated at ${model.id}`);
      previous = current;
    }
  } finally {
    db.close();
  }
});

test("core throws typed errors for missing hardware and unknown slugs", async () => {
  const db = freshDb();
  try {
    await assert.rejects(
      () => recommendForRig(db.asD1(), { ...BASE }),
      (error: unknown) => error instanceof RecommendationRequestError && error.status === 400,
    );
    await assert.rejects(
      () => recommendForRig(db.asD1(), { gpus: "no-such-gpu", ...BASE }),
      (error: unknown) => error instanceof RecommendationRequestError && error.status === 404,
    );
  } finally {
    db.close();
  }
});

test("pooled bandwidth math is deterministic and effective bandwidth never inflates", () => {
  const slot = (slug: string, vendor: string, vramGib: number, bandwidthGbps: number, slotIndex = 1) => ({
    slotIndex, slug, name: slug, vendor, arch: "sm_86", vramGib, bandwidthGbps,
    fp16Tflops: null, supportsFp8: false, notes: "", devicePin: "",
  });
  const identical = computePooledMetrics([slot("a", "NVIDIA", 24, 936, 1), slot("a", "NVIDIA", 24, 936, 2)], "same_vendor_identical");
  assert.equal(identical.effectiveBandwidthGbps, Number((936 * 0.82).toFixed(2)));
  const quad = computePooledMetrics([
    slot("a", "NVIDIA", 24, 936, 1), slot("a", "NVIDIA", 24, 936, 2),
    slot("a", "NVIDIA", 24, 936, 3), slot("a", "NVIDIA", 24, 936, 4),
  ], "same_vendor_identical");
  assert.equal(quad.effectiveBandwidthGbps, Number((936 * 0.72).toFixed(2)));
  const mixed = computePooledMetrics([
    slot("a", "NVIDIA", 16, 717, 1), slot("b", "NVIDIA", 24, 936, 2),
  ], "same_vendor_mixed");
  assert.ok(mixed.effectiveBandwidthGbps < mixed.vramWeightedBandwidthGbps);
  assert.ok(mixed.syncPenalty < 1);
  const cross = computePooledMetrics([
    slot("a", "AMD", 32, 640, 1), slot("b", "NVIDIA", 16, 288, 2),
  ], "cross_vendor_mixed");
  assert.ok(cross.effectiveBandwidthGbps < 640);
});

test("generated artifacts contain no undefined/NaN/placeholders or internal nickname leaks", async () => {
  const db = freshDb();
  try {
    const rigs = [
      { gpus: "rtx-3060-12gb", multiGpuMode: "pooled" },
      { gpus: "rtx-4080-16gb,rtx-3090-24gb", multiGpuMode: "pooled" },
      { gpus: "radeon-ai-pro-r9700-32gb,rtx-4060-ti-16gb", multiGpuMode: "pooled" },
      { gpus: "rx-7900-xtx-24gb,rtx-3090-24gb", multiGpuMode: "dedicated" },
      { gpus: "rtx-4090-24gb,rtx-3090-24gb,rx-7900-xtx-24gb", multiGpuMode: "dedicated" },
    ];
    const leakPatterns = [
      ["ai", "towers"].join("[- ]?"),
      ["rod", "ney"].join(""),
      ["nel", "lie"].join(""),
    ];
    for (const rig of rigs) {
      const result = await recommendForRig(db.asD1(), { ...rig, ...BASE });
      assertNoBrokenArtifacts(result);
      const serialized = JSON.stringify(result).toLowerCase();
      for (const pattern of leakPatterns) {
        assert.doesNotMatch(serialized, new RegExp(pattern, "i"));
      }
    }
    const ui = readFileSync("src/pages/hardware/index.astro", "utf8");
    for (const marker of [
      "gpu-slots", "+ Add GPU", "Single 3060", "2× 3090", "4080 + 3090 (Mixed CUDA)",
      "R9700 + 4060 Ti (Vulkan)", "Pool GPUs (1 larger model split across cards)",
      "Dedicated Cards (Separate model per GPU)", "Live Rig Summary", "Combined Score",
      "Download Config ↓", "llama-swap.yaml", "config.json", "Download Combined Multi-Card Config ↓",
      "data-download", "buildLaunchSh", "buildLlamaSwapYaml", "buildEngineConfig", "communityBenchmarks",
      "hw-dot", "heatmap-table",
    ]) {
      assert.ok(ui.includes(marker), `hardware UI missing ${marker}`);
    }
    for (const pattern of leakPatterns) {
      assert.doesNotMatch(ui.toLowerCase(), new RegExp(pattern, "i"));
    }
  } finally {
    db.close();
  }
});
