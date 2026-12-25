import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SQLiteD1 } from "./sqlite-d1";
import {
  answerFromEngramMatrix,
  parseHardwareEngramIntent,
} from "../src/lib/server/ask-engram";
import { handleAskRequest } from "../src/pages/api/trace/ask";

const MIGRATION_0083 = readFileSync("db/migration-0083-hardware-model-engram-matrix.sql", "utf8");

function freshDb(withEngram = true): SQLiteD1 {
  const db = new SQLiteD1();
  if (withEngram) db.sqlite.exec(MIGRATION_0083);
  return db;
}

function seed(db: SQLiteD1): void {
  db.sqlite.prepare(`
    INSERT INTO hardware_profiles
      (id, slug, name, vendor, arch, vram_gib, bandwidth_gbps, fp16_tflops, supports_cuda13, supports_fp8, notes)
    VALUES ('rtx-3060', 'rtx-3060', 'RTX 3060 12 GB', 'NVIDIA', 'sm_86', 12, 360, 12.7, 0, 0, 'Use CUDA 12; Above 4G Decoding may be required.')
  `).run();
  const engines = [
    ["llama-cpp", "llama.cpp", "llama.cpp", '["cuda12","cuda13"]', '["gguf"]', "guides/llama-cpp"],
    ["radiance", "radiance", "Radiance", '["vulkan","rocm-gfx1201"]', '["rad","gguf"]', "guides/radiance"],
    ["strata", "strata", "Strata", '["vulkan","metal","cpu"]', '["strata","safetensors","gguf"]', "guides/strata"],
  ] as const;
  for (const [id, slug, name, backends, formats, guide] of engines) {
    db.sqlite.prepare(`
      INSERT INTO inference_engines
        (id, slug, name, supported_backends_json, supported_formats_json, setup_guide_slug, notes)
      VALUES (?, ?, ?, ?, ?, ?, 'Deterministic test engine metadata.')
    `).run(id, slug, name, backends, formats, guide);
  }
  const variants = [
    ["dense-7b-q4", "Dense 7B Q4", 7, 7, 0, "Q4_K_M", 4.5, 4096, 0, "llama.cpp"],
    ["moe-35b-q4", "MoE 35B Q4", 35, 5, 1, "Q4_K_M", 20, 2048, 0, "strata"],
    ["ablit-7b-q4", "Abliterated 7B Q4", 7, 7, 0, "Q4_K_M", 4.5, 4096, 1, "radiance"],
    ["ablit-70b-q4", "Abliterated 70B Q4", 70, 10, 1, "Q4_K_M", 40, 2048, 1, "strata"],
  ] as const;
  for (const [id, name, total, active, moe, quant, weight, context, abliterated, engine] of variants) {
    db.sqlite.prepare(`
      INSERT INTO model_variants
        (id, model_family, display_name, total_params_b, active_params_b, is_moe, quant_format,
         weight_size_gib, max_context, is_abliterated, tags_json, recommended_engine_slug)
      VALUES (?, 'test', ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?)
    `).run(id, name, total, active, moe, quant, weight, context, abliterated, engine);
  }
  db.sqlite.prepare(`
    INSERT INTO verified_benchmarks
      (id, hardware_slug, engine_slug, model_variant_id, context_tokens, prefill_tps, decode_tps,
       vram_used_gib, ram_used_gib, source_label, measured_at)
    VALUES ('bench-dense', 'rtx-3060', 'llama.cpp', 'dense-7b-q4', 2048, 18.5, 42.5, 7.2, 0, 'lab-run-1', '2026-10-23T00:00:00Z')
  `).run();
}

test("parses hardware, VRAM, RAM, context, abliterated, and engine intent", () => {
  const hardware = parseHardwareEngramIntent("I have an RTX 3060 12 GB and 32 GB DDR4, what can I run at 32k?");
  assert.equal(hardware?.gpuModel, "RTX 3060");
  assert.equal(hardware?.vramGib, 12);
  assert.equal(hardware?.systemRamGib, 32);
  assert.equal(hardware?.contextTokens, 32768);
  assert.equal(parseHardwareEngramIntent("What can I run on an RTX 3060?")?.vramGib, null);
  assert.equal(parseHardwareEngramIntent("What abliterated models fit 16 GB VRAM?")?.onlyAbliterated, true);
  assert.equal(parseHardwareEngramIntent("What abliterated models fit 16 GB?")?.vramGib, 16);
  assert.deepEqual(parseHardwareEngramIntent("What is Radiance or Strata?")?.engineSlugs, ["radiance", "strata"]);
  assert.equal(parseHardwareEngramIntent("What changed in MCP security this week?"), null);
  assert.equal(parseHardwareEngramIntent("What is the latest Radiance news?"), null);
});

test("RTX 3060 returns full-VRAM and MoE offload recommendations with measured and estimated speeds", async () => {
  const db = freshDb();
  seed(db);
  try {
    const answer = await answerFromEngramMatrix(db.asD1(), "I have an RTX 3060 12 GB and 32 GB DDR4, what can I run and what speeds will I get?");
    assert.ok(answer);
    assert.equal(answer.mode, "deterministic_engram");
    assert.ok(answer.matchCount >= 1);
    assert.match(answer.answer, /RTX 3060 12 GB/);
    assert.match(answer.answer, /full VRAM/);
    assert.match(answer.answer, /MoE RAM offload/);
    assert.match(answer.answer, /weights 4\.5 GiB/);
    assert.match(answer.answer, /measured decode 42\.5 tok\/s/);
    assert.match(answer.answer, /estimated decode .* tok\/s/);
    assert.ok(answer.recommendations.some((item) => item.fit === "full_vram"));
    assert.ok(answer.recommendations.some((item) => item.fit === "moe_ram_offload"));
    assert.ok(answer.citations.some((citation) => citation.sourceId === "engram:hardware_profiles:rtx-3060"));
    assert.ok(answer.citations.some((citation) => citation.sourceId === "engram:verified_benchmarks:bench-dense"));
  } finally {
    db.close();
  }
});

test("abliterated-only VRAM query returns only abliterated full-VRAM fits", async () => {
  const db = freshDb();
  seed(db);
  try {
    const answer = await answerFromEngramMatrix(db.asD1(), "What abliterated models fit 16 GB VRAM?");
    assert.ok(answer);
    assert.ok(answer.recommendations.length > 0);
    assert.ok(answer.recommendations.every((item) => item.isAbliterated));
    assert.ok(answer.recommendations.every((item) => item.fit === "full_vram"));
    assert.ok(answer.recommendations.every((item) => item.weightSizeGib <= 16));
    assert.doesNotMatch(answer.answer, /MoE 35B/);
    assert.doesNotMatch(answer.answer, /Dense 7B/);
    assert.match(answer.answer, /\[ABLITERATED\]/);
  } finally {
    db.close();
  }
});

test("engine comparison includes specs, formats, backends, guides, and citations", async () => {
  const db = freshDb();
  seed(db);
  try {
    const answer = await answerFromEngramMatrix(db.asD1(), "What is Radiance and how does it compare to Strata?");
    assert.ok(answer);
    assert.match(answer.answer, /Radiance/);
    assert.match(answer.answer, /Strata/);
    assert.match(answer.answer, /supported backends: vulkan, rocm-gfx1201/);
    assert.match(answer.answer, /supported formats: rad, gguf/);
    assert.match(answer.answer, /guides\/radiance/);
    assert.match(answer.answer, /guides\/strata/);
    assert.ok(answer.citations.some((citation) => citation.sourceId === "engram:inference_engines:radiance"));
    assert.ok(answer.citations.some((citation) => citation.sourceId === "engram:inference_engines:strata"));
  } finally {
    db.close();
  }
});

test("unrelated news and pre-0083 databases return null without throwing", async () => {
  const db = freshDb(false);
  try {
    assert.equal(await answerFromEngramMatrix(db.asD1(), "What changed in MCP security this week?"), null);
    assert.equal(await answerFromEngramMatrix(db.asD1(), "I have an RTX 3060 12 GB, what can I run?"), null);
  } finally {
    db.close();
  }
});

test("API returns an idempotent deterministic Engram payload with zero model usage", async () => {
  const db = freshDb();
  seed(db);
  const env = {
    DB: db.asD1(),
    TRACE_ENVIRONMENT: "development",
    TRACE_AI_PUBLIC_ENABLED: "true",
    TRACE_ASK_MODE: "deterministic",
    TRACE_VISITOR_HASH_SECRET: "engram-test-secret-that-is-long-enough-32",
    TRACE_AI_DAILY_QUESTIONS: "3",
  };
  const request = () => new Request("http://localhost:4321/api/trace/ask", {
    method: "POST",
    headers: {
      Origin: "http://localhost:4321",
      "Content-Type": "application/json",
      "Idempotency-Key": "engram-route-test-key-0001",
    },
    body: JSON.stringify({ question: "I have an RTX 3060 12 GB and 32 GB DDR4, what can I run?" }),
  });
  try {
    const first = await handleAskRequest(request(), env);
    assert.equal(first.status, 200);
    const firstPayload = await first.json() as { mode?: string; answer?: string; requestId?: string };
    assert.equal(firstPayload.mode, "deterministic_engram");
    assert.match(firstPayload.answer ?? "", /RTX 3060/);
    assert.ok(firstPayload.requestId);

    const replay = await handleAskRequest(request(), env);
    assert.equal(replay.status, 200);
    const replayPayload = await replay.json() as { mode?: string; requestId?: string };
    assert.equal(replayPayload.mode, "deterministic_engram");
    assert.equal(replayPayload.requestId, firstPayload.requestId);
    const usage = await db.prepare("SELECT COUNT(*) AS count FROM ai_usage_ledger").first<{ count: number }>();
    assert.equal(usage?.count, 0);
    const stored = await db.prepare("SELECT state FROM ai_requests WHERE request_id = ?").bind(firstPayload.requestId).first<{ state: string }>();
    assert.equal(stored?.state, "completed");
  } finally {
    db.close();
  }
});


test("detects missing OS, CPU, and storage prerequisites and merges multi-turn follow-up replies", async () => {
  const db = freshDb();
  seed(db);
  try {
    db.sqlite.prepare(
      `INSERT INTO hardware_profiles (id, slug, name, vendor, arch, vram_gib, bandwidth_gbps, notes, updated_at)
       VALUES ('rtx-pro-6000-blackwell-96gb', 'rtx-pro-6000-blackwell-96gb', 'RTX PRO 6000 Blackwell 96 GB', 'NVIDIA', 'sm_120', 96, 1792, 'Blackwell workstation 96 GB', '2026-12-22T00:00:00Z')`,
    ).run();

    const turn1 = await answerFromEngramMatrix(
      db as unknown as D1Database,
      "I have a RTX Pro 6000 and 128 GB of DDR5 6000 RAM. Can I run DeepSeek V4.1?",
    );
    assert.ok(turn1);
    assert.equal(turn1.hardwareContext.gpuModel, "RTX PRO 6000 Blackwell 96 GB");
    assert.equal(turn1.hardwareContext.systemRamGib, 128);
    assert.equal(turn1.hardwareContext.ramSpec, "DDR5 6000");
    assert.match(turn1.answer, /DeepSeek V4\.1.*not yet verified/i);
    const missingFields = turn1.missingPrerequisites.map((item) => item.field).sort();
    assert.deepEqual(missingFields, ["cpu", "os", "storage"]);
    assert.equal(turn1.unresolvedQuestions.length, 3);

    const turn2 = await answerFromEngramMatrix(
      db as unknown as D1Database,
      "Ryzen 9 9950X, 2TB NVMe, Ubuntu 24.04",
      turn1.hardwareContext,
    );
    assert.ok(turn2);
    assert.equal(turn2.hardwareContext.gpuModel, "RTX PRO 6000 Blackwell 96 GB");
    assert.equal(turn2.hardwareContext.cpu, "Ryzen 9 9950X");
    assert.equal(turn2.hardwareContext.storageGib, 2048);
    assert.equal(turn2.hardwareContext.storageType, "NVMe");
    assert.equal(turn2.hardwareContext.os, "ubuntu 24.04");
    assert.deepEqual(turn2.missingPrerequisites, []);

    // Verify unified memory, multi-GPU, modded cards, obscure/console, OS & compute stacks
    assert.equal(parseHardwareEngramIntent("Can I run 70B on DGX Spark?")?.hardwareSlug, "nvidia-dgx-spark-128gb");
    assert.equal(parseHardwareEngramIntent("What fits on Strix Halo 128 GB?")?.hardwareSlug, "amd-strix-halo-128gb");
    assert.equal(parseHardwareEngramIntent("Can a PlayStation 5 run local LLMs?")?.hardwareSlug, "playstation-5-homebrew");
    assert.equal(parseHardwareEngramIntent("2x RTX 3090 with 64GB DDR4")?.gpuCount, 2);
    assert.equal(parseHardwareEngramIntent("RTX 3080 20GB on Proxmox with ComfyUI")?.hardwareSlug, "rtx-3080-20gb-mod");
    assert.equal(parseHardwareEngramIntent("RTX 3080 20GB on Proxmox with ComfyUI")?.os, "proxmox");
    assert.equal(parseHardwareEngramIntent("Can a CMP 170HX unlock 64GB?")?.hardwareSlug, "cmp-170hx-64gb-unlock");
    assert.equal(parseHardwareEngramIntent("CMP 170HX 8GB stock card")?.hardwareSlug, "cmp-170hx-8gb");
    assert.equal(parseHardwareEngramIntent("AMD BC-250 running Wan 2.1 on Bazzite")?.hardwareSlug, "amd-bc-250-16gb");
    assert.equal(parseHardwareEngramIntent("Huawei Ascend 910B with CANN and Kimi K2")?.hardwareSlug, "huawei-ascend-910b-64gb");
    assert.deepEqual(parseHardwareEngramIntent("How do I run ComfyUI and Blender with ZLUDA on ROCm?")?.engineSlugs.sort(), ["blender-ai", "comfyui", "rocm-hip", "zluda"]);
    assert.equal(parseHardwareEngramIntent("Can iPhone 16 Pro run Kokoro on iOS?")?.os, "iOS");

    // Verify no-space GPU aliases (4060ti), coding modality filtering (no TTS/embeddings),
    // Strata + Qwen Flash Next combined fit, valid >=2020 date, and zero workstation-* leakage.
    const parsed4060 = parseHardwareEngramIntent("can i run strata and qwen flash next on a rtx 4060ti 16gb with 64gb ram?");
    assert.equal(parsed4060?.hardwareSlug, "rtx-4060-ti");
    assert.equal(parsed4060?.vramGib, 16);
    assert.equal(parsed4060?.systemRamGib, 64);
    assert.deepEqual(parsed4060?.engineSlugs, ["strata"]);
    assert.match(parsed4060?.targetModel ?? "", /qwen\s+flash\s+next/i);

    db.sqlite.prepare(
      `INSERT INTO hardware_profiles (id, slug, name, vendor, arch, vram_gib, bandwidth_gbps, notes, updated_at)
       VALUES ('rtx-4060-ti-16gb', 'rtx-4060-ti-16gb', 'RTX 4060 Ti 16 GB', 'NVIDIA', 'sm_89', 16, 288, 'Ada 16 GB', '1970-01-01T00:00:00Z')`,
    ).run();
    db.sqlite.prepare(
      `INSERT INTO model_variants (id, model_family, display_name, total_params_b, active_params_b, is_moe, quant_format, weight_size_gib, max_context, is_abliterated, tags_json, recommended_engine_slug, updated_at)
       VALUES ('kokoro-82m', 'kokoro', 'Kokoro 82M TTS', 0.082, 0.082, 0, 'FP16', 0.35, 4096, 0, '["tts","audio"]', 'llama.cpp', '1970-01-01T00:00:00Z'),
              ('qwen-3-8-flash-next-iq3-s', 'Qwen 3.8', 'Qwen 3.8 Flash Next 125B-A10B', 125, 10, 1, 'IQ3_S', 56, 131072, 0, '["moe","coding"]', 'llama.cpp', '1970-01-01T00:00:00Z')`,
    ).run();
    db.sqlite.prepare(
      `INSERT INTO verified_benchmarks (id, hardware_slug, engine_slug, model_variant_id, context_tokens, prefill_tps, decode_tps, vram_used_gib, ram_used_gib, source_label, measured_at)
       VALUES ('workstation-rtx-4060-ti-strata-qwen', 'rtx-4060-ti-16gb', 'strata', 'qwen-3-8-flash-next-iq3-s', 4096, 100, 18, 14, 44, 'private', '1970-01-01T00:00:00Z')`,
    ).run();

    const codingAns = await answerFromEngramMatrix(db.asD1(), "i have a rtx 4060ti 16gb and 64gb ddr4 ram, what models could i run for coding?");
    assert.ok(codingAns);
    assert.doesNotMatch(codingAns.answer, /Kokoro/i);
    assert.ok(codingAns.freshestObservedAt && new Date(codingAns.freshestObservedAt).getUTCFullYear() >= 2026);

    const strataAns = await answerFromEngramMatrix(db.asD1(), "can i run strata and qwen flash next on a rtx 4060ti 16gb with 64gb ram?");
    assert.ok(strataAns);
    assert.match(strataAns.answer, /Qwen 3\.8 Flash Next 125B-A10B/);
    assert.match(strataAns.answer, /recommended engine: strata/);
    assert.ok(!strataAns.citations.some((c) => c.sourceId.includes("workstation-")));
  } finally {
    db.sqlite.close();
  }
});
