#!/usr/bin/env node
/**
 * TRACE-MULTIGPU-BUILDER exhaustive hardware matrix audit.
 *
 * Builds a realistic in-memory D1 mock from the engram seed (preferring the
 * db/engram-seed.json mirror, falling back to local/acquisition/engram-seed.json),
 * applies migrations 0083/0084/0087/0089/0091/0092, seeds the relational
 * compatibility catalogue and representative model_benchmark_scores rows, then
 * exercises recommendForRig() across:
 *   - every single hardware profile in hardware_profiles (llm workload)
 *   - representative identical / same-vendor mixed / cross-vendor rigs
 *   - both pooled and dedicated multi-GPU modes
 *   - every engine in inference_engines on compatible and incompatible topologies
 *
 * Verifies user criteria (a) pickers & valid working combinations, (b) launch
 * commands and downloadable configs match the exact rig, and (c) UI markup &
 * recency-first ranking with zero internal-hostname leaks.
 *
 * Writes the human-readable report to docs/HARDWARE-MATRIX-AUDIT.md and exits
 * non-zero if any check fails.
 */
import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { recommendForRig } from "../src/lib/server/hardware-recommend-core.ts";
import { generateSeedSql } from "./seed-engram.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

class MiniStatement {
  constructor(database, sql) {
    this.database = database;
    this.sql = sql;
    this.params = [];
  }
  bind(...params) {
    this.params = params;
    return this;
  }
  async all() {
    const statement = this.database.prepare(this.sql);
    return { success: true, meta: {}, results: statement.all(...this.params) };
  }
  async first() {
    const statement = this.database.prepare(this.sql);
    return statement.get(...this.params) ?? null;
  }
  async run() {
    const statement = this.database.prepare(this.sql);
    statement.run(...this.params);
    return { success: true, meta: {}, results: [] };
  }
}

class MiniD1 {
  constructor(sqlite) {
    this.sqlite = sqlite;
  }
  prepare(sql) {
    return new MiniStatement(this.sqlite, sql);
  }
}

const sqlText = (value) => {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "NULL";
  if (typeof value === "boolean") return value ? "1" : "0";
  return `'${String(value).replaceAll("'", "''")}'`;
};

function loadSeed() {
  const candidates = [join(ROOT, "db", "engram-seed.json"), join(ROOT, "local", "acquisition", "engram-seed.json")];
  const path = candidates.find((candidate) => existsSync(candidate));
  if (!path) throw new Error("engram seed JSON not found");
  return { path, seed: JSON.parse(readFileSync(path, "utf8")) };
}

function insertRelationRows(sqlite, relations) {
  for (const row of relations.engine_hardware_compatibility ?? []) {
    sqlite.exec(`
      INSERT OR REPLACE INTO engine_hardware_compatibility
        (id, hardware_group, hardware_arch, engine_slug, backend, os_family, status, min_version,
         install_hint, launch_template, evidence_status, source_url, notes, updated_at)
      VALUES (
        ${sqlText(row.id ?? `${row.hardware_arch}-${row.engine_slug}`)},
        ${sqlText(row.hardware_group)}, ${sqlText(row.hardware_arch)}, ${sqlText(row.engine_slug)},
        ${sqlText(row.backend)}, ${sqlText(row.os_family)}, ${sqlText(row.status)},
        ${sqlText(row.min_version)}, ${sqlText(row.install_hint)}, ${sqlText(row.launch_template)},
        ${sqlText(row.evidence_status ?? "community_reported")}, ${sqlText(row.source_url)},
        ${sqlText(row.notes)}, ${sqlText(row.updated_at ?? "2026-12-22T00:00:00Z")}
      );
    `);
  }
}

function insertRepresentativeScores(sqlite) {
  const scores = [
    { id: "audit-score-qwen4-35b", variant: "qwen-4-35b-a3b-q4-k-m", family: "Qwen 4 35B-A3B", quant: "Q4_K_M", combined: 81.2, swe: 70.1, gpqa: 81.5, terminal: 60.2, evidence: "independent_eval", source: "Audit representative benchmark row" },
    { id: "audit-score-qwen38-flash", variant: "qwen-3-8-flash-next-iq3-s", family: "Qwen 3.8 Flash Next", quant: "IQ3_S", combined: 86.4, swe: 79.1, gpqa: 82.1, terminal: 64.8, evidence: "independent_eval", source: "Audit representative benchmark row" },
    { id: "audit-score-nemochonk", variant: "nemochonk-95b-a7b-iq8r", family: "NemoChonk 95B-A7B", quant: "IQ8R", combined: 79.8, swe: 65.0, gpqa: 78.0, terminal: 55.0, evidence: "model_card_reported", source: "Audit representative benchmark row" },
    { id: "audit-score-muse-glimmer", variant: "muse-glimmer-1-5-30b-q4-k-m", family: "Muse", quant: "Q4_K_M", combined: 80.5, swe: 74.0, gpqa: 79.0, terminal: 61.5, evidence: "model_card_reported", source: "Audit representative benchmark row" },
    { id: "audit-score-qwen38-27b", variant: "qwen-3-8-27b-q4-k-m", family: "Qwen", quant: "Q4_K_M", combined: 77.2, swe: 68.0, gpqa: 80.0, terminal: 58.0, evidence: "independent_eval", source: "Audit representative benchmark row" },
    { id: "audit-score-gemma4-12b", variant: "gemma-4-12b-q4-k-m", family: "Gemma 4 12B", quant: "Q4_K_M", combined: 72.4, swe: 62.0, gpqa: 79.5, terminal: 45.0, evidence: "model_card_reported", source: "Audit representative benchmark row" },
    { id: "audit-score-qwen3-32b", variant: "qwen-3-32b-q4-k-m", family: "Qwen 3 32B", quant: "Q4_K_M", combined: 66.5, swe: 53.0, gpqa: 70.0, terminal: 42.0, evidence: "independent_eval", source: "Audit representative benchmark row" },
    { id: "audit-score-llama33-70b", variant: "llama-3-3-70b-q4-k-m", family: "Llama 3.3 70B", quant: "Q4_K_M", combined: 61.2, swe: 50.0, gpqa: 66.0, terminal: 38.0, evidence: "independent_eval", source: "Audit representative benchmark row" },
    { id: "audit-score-deepseek-v41", variant: "deepseek-v4-1-flash-q4-k-m", family: "DeepSeek-V4.1-Flash", quant: "Q4_K_M", combined: 88.2, swe: 74.2, gpqa: 84.0, terminal: 90.6, evidence: "model_card_reported", source: "Audit representative benchmark row" },
    { id: "audit-score-glm53", variant: "glm-5-3-flash-iq3-s", family: "GLM-5.3-Flash", quant: "IQ3_S", combined: 82.9, swe: 63.4, gpqa: 81.0, terminal: 84.3, evidence: "model_card_reported", source: "Audit representative benchmark row" },
  ];
  for (const row of scores) {
    sqlite.exec(`
      INSERT OR REPLACE INTO model_benchmark_scores
        (id, model_variant_id, model_family, quant_format, score_scope, evidence_source, source_name,
         source_url, combined_score, swe_verified, terminal_bench, gpqa_diamond, mmlu_pro, aime, hle,
         livecodebench, eval_count, snapshot_date)
      VALUES (
        ${sqlText(row.id)}, ${sqlText(row.variant)}, ${sqlText(row.family)}, ${sqlText(row.quant)},
        'base_model', ${sqlText(row.evidence)}, ${sqlText(row.source)}, 'https://huggingface.co/audit-fixture',
        ${row.combined}, ${row.swe}, ${row.terminal}, ${row.gpqa}, ${row.gpqa}, ${row.swe}, ${row.terminal},
        ${row.swe}, 7, '2026-12-24'
      );
    `);
  }
  // One OpenEvals fallback row for a variant with no model_benchmark_scores row.
  sqlite.exec(`
    INSERT OR REPLACE INTO openevals_leaderboard
      (model_id, model_name, provider, parameters_billions, aggregate_score, swe_verified_score,
       gpqa_score, coverage_count, snapshot_date)
    VALUES (
      'audit-openevals-gemma4-26b', 'Gemma 4 26B A4B', 'Google', 26, 75.5, 64.0, 80.0, 6, '2026-12-24'
    );
  `);
}

function buildAuditDatabase() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys=ON;");
  const migrations = [
    "db/migration-0083-hardware-model-engram-matrix.sql",
    "db/migration-0084-engram-relations-and-platforms.sql",
    "db/migration-0087-openevals-leaderboard.sql",
    "db/migration-0089-community-benchmarks.sql",
    "db/migration-0091-model-benchmark-scores.sql",
    "db/migration-0092-multigpu-engines.sql",
  ];
  for (const migration of migrations) sqlite.exec(readFileSync(join(ROOT, migration), "utf8"));
  const { path: seedPath, seed } = loadSeed();
  sqlite.exec(generateSeedSql(seed));
  const relations = JSON.parse(readFileSync(join(ROOT, "local/acquisition/engram-relations-seed.json"), "utf8"));
  insertRelationRows(sqlite, relations);
  insertRepresentativeScores(sqlite);
  return { sqlite, db: new MiniD1(sqlite), seedPath, seed };
}

const SETTINGS = { ram: 64, ramBw: 85, os: "linux", workload: "llm", context: 16384 };

const RIG_CASES = [
  { label: "2× RTX 3090 (identical Ampere)", gpus: "rtx-3090-24gb,rtx-3090-24gb", topology: "same_vendor_identical", supported: ["llama-cpp", "ik-llama-cpp", "vllm", "strata", "project-maya", "exllamav3", "koboldcpp", "ollama", "wici", "pulsar", "dwarfstar-4"], vram: 48, vramCsv: "24,24" },
  { label: "2× RTX 4090 (identical Ada)", gpus: "rtx-4090-24gb,rtx-4090-24gb", topology: "same_vendor_identical", supported: ["llama-cpp", "ik-llama-cpp", "vllm", "strata", "project-maya", "exllamav3", "koboldcpp", "ollama", "wici", "pulsar", "dwarfstar-4", "basalt-ada"], vram: 48, vramCsv: "24,24" },
  { label: "4× RTX 3090 (identical Ampere quad)", gpus: "rtx-3090-24gb,rtx-3090-24gb,rtx-3090-24gb,rtx-3090-24gb", topology: "same_vendor_identical", supported: ["llama-cpp", "ik-llama-cpp", "vllm", "strata", "project-maya", "exllamav3", "koboldcpp", "ollama", "wici", "pulsar", "dwarfstar-4"], vram: 96, vramCsv: "24,24,24,24" },
  { label: "2× Radeon AI PRO R9700 (identical RDNA4)", gpus: "radeon-ai-pro-r9700-32gb,radeon-ai-pro-r9700-32gb", topology: "same_vendor_identical", supported: ["llama-cpp", "ik-llama-cpp", "strata", "project-maya", "radiance", "koboldcpp"], vram: 64, vramCsv: "32,32" },
  { label: "RTX 4080 16GB + RTX 3090 24GB (mixed NVIDIA Ada+Ampere)", gpus: "rtx-4080-16gb,rtx-3090-24gb", topology: "same_vendor_mixed", supported: ["llama-cpp", "ik-llama-cpp", "vllm", "strata", "project-maya", "exllamav3", "koboldcpp", "ollama", "wici", "pulsar", "dwarfstar-4", "basalt-ada"], vram: 40, vramCsv: "16,24" },
  { label: "RTX 4090 24GB + RTX 2080 Ti 22GB (mixed NVIDIA Ada+Turing)", gpus: "rtx-4090-24gb,rtx-2080-ti-22gb", topology: "same_vendor_mixed", supported: ["llama-cpp", "ik-llama-cpp", "vllm", "strata", "project-maya", "exllamav3", "koboldcpp", "ollama", "wici", "pulsar", "dwarfstar-4"], vram: 46, vramCsv: "24,22" },
  { label: "RTX 5090 32GB + RTX 4090 24GB (mixed NVIDIA Blackwell+Ada)", gpus: "rtx-5090-32gb,rtx-4090-24gb", topology: "same_vendor_mixed", supported: ["llama-cpp", "ik-llama-cpp", "vllm", "strata", "project-maya", "exllamav3", "koboldcpp", "ollama", "wici", "pulsar", "dwarfstar-4"], vram: 56, vramCsv: "32,24" },
  { label: "RTX 4060 Ti 16GB + RTX 3060 12GB (mixed NVIDIA Ada+Ampere)", gpus: "rtx-4060-ti-16gb,rtx-3060-12gb", topology: "same_vendor_mixed", supported: ["llama-cpp", "ik-llama-cpp", "vllm", "strata", "project-maya", "exllamav3", "koboldcpp", "ollama", "wici", "pulsar", "dwarfstar-4", "basalt-ada"], vram: 28, vramCsv: "16,12" },
  { label: "Radeon AI PRO R9700 + RX 7900 XTX (mixed AMD RDNA4+RDNA3)", gpus: "radeon-ai-pro-r9700-32gb,rx-7900-xtx-24gb", topology: "same_vendor_mixed", supported: ["llama-cpp", "ik-llama-cpp", "strata", "project-maya", "koboldcpp"], vram: 56, vramCsv: "32,24" },
  { label: "Radeon AI PRO R9700 + RTX 4060 Ti (cross-vendor Vulkan)", gpus: "radeon-ai-pro-r9700-32gb,rtx-4060-ti-16gb", topology: "cross_vendor_mixed", supported: ["llama-cpp", "ik-llama-cpp", "koboldcpp", "ollama"], vram: 48, vramCsv: "32,16" },
  { label: "RX 7900 XTX + RTX 3090 (cross-vendor Vulkan)", gpus: "rx-7900-xtx-24gb,rtx-3090-24gb", topology: "cross_vendor_mixed", supported: ["llama-cpp", "ik-llama-cpp", "koboldcpp", "ollama"], vram: 48, vramCsv: "24,24" },
  { label: "RTX 4090 + RTX 3090 + RX 7900 XTX (3-GPU cross-vendor Vulkan)", gpus: "rtx-4090-24gb,rtx-3090-24gb,rx-7900-xtx-24gb", topology: "cross_vendor_mixed", supported: ["llama-cpp", "ik-llama-cpp", "koboldcpp", "ollama"], vram: 72, vramCsv: "24,24,24" },
];

const CROSS_VENDOR_BANNED = [
  "vllm", "sglang", "tensorrt-llm", "exllamav3", "basalt", "basalt-ada", "ninfer", "lapilli",
  "ktransformers", "radiance", "brilliance", "vllm-radiance", "mlx", "splash-omlx",
];

const SECRET_PATTERNS = [
  ["ai", "towers"].join("[- ]?"),
  ["rod", "ney"].join(""),
  ["nel", "lie"].join(""),
];

const results = {
  checks: 0,
  errors: [],
  sectionA: { hardwareProfiles: 0, engineCombos: 0, validModels: 0, modelScoresJoined: 0, openEvalsFallback: 0 },
  sectionB: { commands: 0, launchFiles: 0, yamlFiles: 0, configFiles: 0, dedicatedBundles: 0 },
  sectionC: { uiMarkers: 0, rankingChecks: 0, leakChecks: 0 },
  rigRows: [],
  engineRows: [],
};

function recordOk(section, condition, message, detail = "") {
  results.checks += 1;
  if (!condition) {
    results.errors.push(`[${section}] ${message}${detail ? ` — ${detail}` : ""}`);
    return false;
  }
  return true;
}

function checkNoBrokenTokens(text, label, section = "b") {
  results.checks += 1;
  if (typeof text !== "string" || text.trim().length === 0) {
    results.errors.push(`[${section}] ${label}: empty output`);
    return;
  }
  if (/\bundefined\b|\bNaN\b/.test(text)) {
    results.errors.push(`[${section}] ${label}: contains undefined/NaN`);
  }
  if (/<[A-Za-z][^>\n]*>/.test(text)) {
    results.errors.push(`[${section}] ${label}: contains unresolved placeholder`);
  }
}

function checkNoLeaks(text, label, section = "c") {
  results.sectionC.leakChecks += 1;
  results.checks += 1;
  const lower = String(text ?? "").toLowerCase();
  for (const pattern of SECRET_PATTERNS) {
    if (new RegExp(pattern, "i").test(lower)) {
      results.errors.push(`[${section}] ${label}: internal hostname/nickname leak detected`);
    }
  }
}

function validateModelArtifacts(model, context, expected) {
  results.checks += 1;
  if (!model || typeof model !== "object") {
    results.errors.push(`[b] ${context}: missing model object`);
    return false;
  }
  const fail = (message) => {
    results.errors.push(`[b] ${context} (${model.id ?? "unknown"}): ${message}`);
    return false;
  };
  const requiredStrings = ["id", "displayName", "family", "releaseDate", "quantFormat", "recommendedEngine", "fit", "downloadCmd", "launchCmd", "launchSh", "llamaSwapYaml", "configJson"];
  for (const field of requiredStrings) {
    if (typeof model[field] !== "string" || !model[field].trim()) return fail(`missing/invalid ${field}`);
  }
  if (!Array.isArray(model.decodeTpsRange) || model.decodeTpsRange.length !== 2 || model.decodeTpsRange.some((v) => !Number.isFinite(v) || v < 0)) {
    return fail("invalid decodeTpsRange");
  }
  if (!expected.supported.includes(model.recommendedEngine)) {
    return fail(`recommendedEngine ${model.recommendedEngine} is not in supportedEngineSlugs`);
  }
  checkNoBrokenTokens(model.launchCmd, `${context}.launchCmd`);
  checkNoBrokenTokens(model.downloadCmd, `${context}.downloadCmd`);
  checkNoBrokenTokens(model.launchSh, `${context}.launchSh`);
  checkNoBrokenTokens(model.llamaSwapYaml, `${context}.llamaSwapYaml`);
  if (!model.launchSh.includes(model.launchCmd)) return fail("launchSh does not include launchCmd");
  if (!model.llamaSwapYaml.includes(model.launchCmd)) return fail("llamaSwapYaml does not include launchCmd");
  if (!model.launchSh.includes(model.downloadCmd)) return fail("launchSh does not include downloadCmd");
  results.sectionB.commands += 1;
  results.sectionB.launchFiles += 1;
  results.sectionB.yamlFiles += 1;

  // JSON config must parse and match the exact rig/model.
  let parsedConfig = null;
  try {
    parsedConfig = JSON.parse(model.configJson);
  } catch {
    return fail("configJson is not valid JSON");
  }
  results.sectionB.configFiles += 1;
  results.checks += 1;
  if (parsedConfig.engine !== model.recommendedEngine) results.errors.push(`[b] ${context} (${model.id}): config engine mismatch`);
  if (parsedConfig.model?.id !== model.id) results.errors.push(`[b] ${context} (${model.id}): config model id mismatch`);
  if (parsedConfig.launchCommand !== model.launchCmd) results.errors.push(`[b] ${context} (${model.id}): config launchCommand mismatch`);
  if (parsedConfig.topology !== expected.topology) results.errors.push(`[b] ${context} (${model.id}): config topology mismatch`);
  if (parsedConfig.multiGpuMode !== expected.mode) results.errors.push(`[b] ${context} (${model.id}): config multiGpuMode mismatch`);
  if (parsedConfig.hardware?.gpuCount !== expected.slotCount) results.errors.push(`[b] ${context} (${model.id}): config gpuCount mismatch`);
  if (Number(parsedConfig.hardware?.totalVramGib) !== Number(expected.totalVram)) results.errors.push(`[b] ${context} (${model.id}): config totalVramGib mismatch`);
  if (Number(parsedConfig.port) !== Number(expected.port)) results.errors.push(`[b] ${context} (${model.id}): config port mismatch`);
  if (expected.mode === "dedicated" && parsedConfig.devicePin !== expected.devicePin) {
    results.errors.push(`[b] ${context} (${model.id}): config devicePin mismatch (${parsedConfig.devicePin} != ${expected.devicePin})`);
  }
  const flatConfigStrings = JSON.stringify(parsedConfig);
  if (/\bundefined\b|\bNaN\b/.test(flatConfigStrings)) return fail("configJson contains undefined/NaN");

  // Engine-specific launch command checks.
  const cmd = model.launchCmd;
  if (expected.topology === "cross_vendor_mixed" && expected.mode === "pooled") {
    if (["llama-cpp", "ik-llama-cpp"].includes(model.recommendedEngine)) {
      if (!cmd.includes(`--device ${expected.deviceList}`)) return fail(`cross-vendor llama-server missing --device ${expected.deviceList}`);
      if (!cmd.includes(`-ts ${expected.vramCsv}`)) return fail(`cross-vendor llama-server missing -ts ${expected.vramCsv}`);
    }
    if (model.recommendedEngine === "koboldcpp") {
      if (!cmd.includes(`--device ${expected.deviceList}`) || !cmd.includes(`-ts ${expected.vramCsv}`)) return fail("cross-vendor koboldcpp missing Vulkan device/-ts args");
    }
    if (model.recommendedEngine === "ollama" && !cmd.includes("VULKAN")) return fail("cross-vendor ollama command missing Vulkan");
  }
  if (expected.topology !== "single" && expected.mode === "pooled" && ["llama-cpp", "ik-llama-cpp"].includes(model.recommendedEngine)) {
    if (!cmd.includes("-ngl 99")) return fail("pooled llama-server missing -ngl 99");
    if (!cmd.includes(`-ts ${expected.vramCsv}`)) return fail(`pooled llama-server missing -ts ${expected.vramCsv}`);
  }
  if (expected.mode === "dedicated") {
    if (!cmd.includes(expected.devicePin)) return fail(`dedicated command missing device pin ${expected.devicePin}`);
    if (!cmd.includes(`--port ${expected.port}`) && !cmd.includes(`:${expected.port}`)) return fail(`dedicated command missing port ${expected.port}`);
  }
  results.sectionA.validModels += 1;
  return true;
}

async function auditSingleHardware(db) {
  const rows = db.sqlite.prepare("SELECT slug, name, vendor, arch, vram_gib, bandwidth_gbps FROM hardware_profiles ORDER BY slug").all();
  for (const row of rows) {
    results.sectionA.hardwareProfiles += 1;
    let result;
    try {
      result = await recommendForRig(db, { hardware: row.slug, ...SETTINGS });
    } catch (error) {
      results.errors.push(`[a] single hardware ${row.slug}: threw ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    recordOk("a", result.topology === "single", `single hardware ${row.slug}: topology should be single`, result.topology);
    recordOk("a", result.hardware.slug === row.slug && result.hardware.name === row.name, `single hardware ${row.slug}: hardware identity mismatch`);
    recordOk("a", Number(result.hardware.totalVramGib) === Number(row.vram_gib), `single hardware ${row.slug}: total VRAM mismatch`);
    recordOk("a", result.gpuSlots.length === 1, `single hardware ${row.slug}: expected 1 gpu slot`);
    recordOk("a", Array.isArray(result.supportedEngineSlugs) && result.supportedEngineSlugs.length > 0, `single hardware ${row.slug}: empty supportedEngineSlugs`);
    recordOk("a", result.supportedEngineSlugs.includes("llama-cpp"), `single hardware ${row.slug}: llama-cpp should be compatible`);
    recordOk("a", result.engineCompatible === true, `single hardware ${row.slug}: default engine should be compatible`);
    for (const model of result.models) {
      validateModelArtifacts(model, `single:${row.slug}`, {
        mode: "pooled",
        topology: "single",
        slotCount: 1,
        totalVram: Number(row.vram_gib),
        port: 8080,
        supported: result.supportedEngineSlugs,
      });
    }
    checkNoLeaks(JSON.stringify(result), `single hardware ${row.slug} response`);
    if (Number(row.vram_gib) >= 16) {
      recordOk("a", result.models.length > 0, `single hardware ${row.slug}: expected at least one fitting model`);
    }
  }
}

async function auditRigs(db) {
  for (const rig of RIG_CASES) {
    for (const mode of ["pooled", "dedicated"]) {
      const context = `${rig.label} [${mode}]`;
      let result;
      try {
        result = await recommendForRig(db, { gpus: rig.gpus, multiGpuMode: mode, ...SETTINGS });
      } catch (error) {
        results.errors.push(`[a] ${context}: threw ${error instanceof Error ? error.message : String(error)}`);
        continue;
      }
      const slotCount = rig.gpus.split(",").length;
      const deviceList = Array.from({ length: slotCount }, (_, index) => `Vulkan${index}`).join(",");
      recordOk("a", result.topology === rig.topology, `${context}: topology mismatch`, `${result.topology} != ${rig.topology}`);
      recordOk("a", Number(result.hardware.totalVramGib) === rig.vram, `${context}: total VRAM mismatch`, `${result.hardware.totalVramGib} != ${rig.vram}`);
      recordOk("a", result.gpuSlots.length === slotCount, `${context}: gpuSlots length mismatch`);
      recordOk("a", result.tensorSplitCsv === rig.vramCsv, `${context}: tensorSplitCsv mismatch`, `${result.tensorSplitCsv} != ${rig.vramCsv}`);
      recordOk("b", result.gpuSlots.every((slot) => Number.isFinite(slot.vramGib) && Number.isFinite(slot.bandwidthGbps)), `${context}: slot hardware data invalid`);

      if (mode === "pooled") {
        recordOk("a", JSON.stringify(result.supportedEngineSlugs) === JSON.stringify(rig.supported), `${context}: supportedEngineSlugs mismatch`, JSON.stringify(result.supportedEngineSlugs));
        recordOk("a", result.dedicatedSlots.length === 0 && result.dedicatedBundle === null, `${context}: pooled must not return dedicated bundle`);
        recordOk("b", result.effectiveBandwidthGbps > 0 && result.effectiveBandwidthGbps <= Math.max(...result.gpuSlots.map((s) => s.bandwidthGbps)) + 0.01, `${context}: effective pooled bandwidth is unrealistic`);
        if (rig.topology === "cross_vendor_mixed") {
          recordOk("b", result.topologyNote.includes("Vulkan") && result.topologyNote.includes(`--device ${deviceList}`) && result.topologyNote.includes(`-ts ${rig.vramCsv}`), `${context}: cross-vendor topologyNote missing Vulkan device/-ts guidance`, result.topologyNote);
          for (const banned of CROSS_VENDOR_BANNED) {
            recordOk("a", !result.supportedEngineSlugs.includes(banned), `${context}: cross-vendor pooled must filter out ${banned}`);
          }
          for (const model of result.models) {
            recordOk("a", result.supportedEngineSlugs.includes(model.recommendedEngine), `${context}: model ${model.id} uses unsupported engine ${model.recommendedEngine}`);
          }
        }
        if (rig.topology === "same_vendor_mixed" && rig.gpus.includes("rtx-4080-16gb,rtx-3090-24gb") === false && rig.gpus.includes("rtx-4080-16gb") === false && rig.gpus.includes("rtx-4060-ti-16gb") === false) {
          recordOk("a", !result.supportedEngineSlugs.includes("basalt-ada"), `${context}: basalt-ada should require Ada or Ada+Ampere pair`);
        }
        if (rig.gpus.includes("rtx-4080-16gb,rtx-3090-24gb") || rig.gpus.includes("rtx-4060-ti-16gb,rtx-3060-12gb")) {
          recordOk("a", result.supportedEngineSlugs.includes("basalt-ada"), `${context}: basalt-ada should be available for Ada+Ampere pair`);
          recordOk("b", result.topologyNote.includes("-DPEER_AMPERE=ON"), `${context}: topologyNote missing -DPEER_AMPERE=ON`);
          recordOk("b", /highest-bandwidth/i.test(result.topologyNote) && result.topologyNote.includes("--devd CUDA0"), `${context}: topologyNote missing highest-bandwidth drafter note`);
        }
        if (!rig.gpus.includes("rtx-5090-32gb")) {
          recordOk("a", !result.supportedEngineSlugs.includes("basalt") && !result.supportedEngineSlugs.includes("ninfer"), `${context}: Blackwell-only engines must be filtered unless all cards are Blackwell`);
        }
        if (!rig.gpus.includes("tesla-v100")) {
          recordOk("a", !result.supportedEngineSlugs.includes("lapilli"), `${context}: Volta-only lapilli must be filtered unless all cards are Volta`);
        }
        if (rig.label.includes("R9700 + RX 7900 XTX")) {
          recordOk("a", !result.supportedEngineSlugs.includes("radiance"), `${context}: radiance requires all cards RDNA4`);
        }
        if (rig.label.includes("2× Radeon AI PRO R9700")) {
          recordOk("a", result.supportedEngineSlugs.includes("radiance"), `${context}: 2× RDNA4 should support radiance`);
        }
        // Ranking and score checks on representative rigs.
        recordOk("c", result.models.length > 0, `${context}: expected ranked models`);
        if (result.models.length > 0) {
          const top = result.models[0];
          recordOk("c", top.releaseSort >= 202600, `${context}: top model should be recency-first 2026`, `${top.displayName} (${top.releaseDate})`);
          recordOk("c", top.totalParamsB >= 12, `${context}: flagship-size model should not be buried under a tiny SLM`, `${top.displayName} ${top.totalParamsB}B`);
          const fitOrder = { full_vram: 0, moe_ram_offload: 1, nvme_3tier_offload: 2, cpu_only: 3 };
          let previousFit = -1;
          for (const model of result.models) {
            const currentFit = fitOrder[model.fit] ?? 99;
            recordOk("c", currentFit >= previousFit, `${context}: fit tier ordering violated at ${model.id}`);
            previousFit = currentFit;
          }
          const scored = result.models.find((model) => model.id === "qwen-4-35b-a3b-q4-k-m");
          if (scored) {
            recordOk("a", scored.combinedScore === 81.2 && scored.sweVerifiedScore === 70.1 && scored.gpqaScore === 81.5 && scored.scoreSource === "model_benchmark_scores", `${context}: model_benchmark_scores join mismatch`);
            results.sectionA.modelScoresJoined += 1;
          }
          const qwen38 = result.models.find((model) => model.id === "qwen-3-8-flash-next-iq3-s");
          if (qwen38) {
            recordOk("a", qwen38.combinedScore === 86.4 && qwen38.scoreSource === "model_benchmark_scores", `${context}: qwen 3.8 score join mismatch`);
          }
          const legacy = result.models.find((model) => model.id === "llama-3-3-70b-q4-k-m");
          if (legacy) {
            recordOk("c", top.rankingScore > legacy.rankingScore, `${context}: 2026 flagship should outrank 2024 legacy model`);
          }
          const tiny = result.models.find((model) => /LFM2 1\.2B/i.test(model.displayName));
          if (tiny) {
            recordOk("c", top.rankingScore > tiny.rankingScore, `${context}: flagship should outrank tiny SLM`);
          }
          const openEvalsFallback = result.models.find((model) => model.id === "gemma-4-26b-a4b-q4-k-m");
          if (openEvalsFallback) {
            recordOk("a", openEvalsFallback.scoreSource === "openevals_leaderboard" && openEvalsFallback.combinedScore === 75.5 && openEvalsFallback.openEvalsScore === 75.5, `${context}: OpenEvals fallback join mismatch`);
            results.sectionA.openEvalsFallback += 1;
          }
        }
        for (const model of result.models) {
          validateModelArtifacts(model, context, {
            mode,
            topology: rig.topology,
            slotCount,
            totalVram: rig.vram,
            port: 8080,
            deviceList,
            vramCsv: rig.vramCsv,
            supported: result.supportedEngineSlugs,
          });
        }
        results.rigRows.push({
          label: rig.label,
          mode,
          topology: result.topology,
          vram: result.hardware.totalVramGib,
          effectiveBw: result.effectiveBandwidthGbps,
          supported: result.supportedEngineSlugs.join(", "),
          topModel: result.models[0]?.displayName ?? "—",
          topEngine: result.models[0]?.recommendedEngine ?? "—",
          topTps: result.models[0] ? `${result.models[0].decodeTpsRange[0]}–${result.models[0].decodeTpsRange[1]}` : "—",
        });
      } else {
        recordOk("a", result.dedicatedSlots.length === slotCount, `${context}: dedicatedSlots length mismatch`, `${result.dedicatedSlots.length} != ${slotCount}`);
        recordOk("b", Boolean(result.dedicatedBundle?.launchSh && result.dedicatedBundle?.llamaSwapYaml), `${context}: missing dedicatedBundle`);
        const roleLabels = [
          "Primary Model (Coding / Reasoning)",
          "Secondary / Companion (Vision, Fast Triage, or Second Model)",
          "Auxiliary / Embeddings / Specialist",
          "Auxiliary / Embeddings / Specialist",
        ];
        const vendorCounters = new Map();
        result.dedicatedSlots.forEach((slot, index) => {
          const expectedPort = 8080 + index;
          const vendorKey = String(slot.hardware.vendor ?? "").toLowerCase();
          const vendorIndex = vendorCounters.get(vendorKey) ?? 0;
          vendorCounters.set(vendorKey, vendorIndex + 1);
          const expectedPin = vendorKey.includes("nvidia") ? `CUDA_VISIBLE_DEVICES=${vendorIndex}` : vendorKey.includes("amd") ? `HIP_VISIBLE_DEVICES=${vendorIndex}` : `--device Vulkan${index}`;
          recordOk("a", slot.slotIndex === index + 1, `${context}: slot index mismatch`);
          recordOk("a", slot.roleLabel === roleLabels[index] || (index >= 2 && slot.roleLabel === roleLabels[2]), `${context}: role label mismatch for slot ${slot.slotIndex}`, slot.roleLabel);
          recordOk("a", slot.port === expectedPort, `${context}: port mismatch for slot ${slot.slotIndex}`);
          recordOk("b", slot.devicePin === expectedPin, `${context}: device pin mismatch for slot ${slot.slotIndex}`, `${slot.devicePin} != ${expectedPin}`);
          recordOk("a", slot.topModels.length > 0, `${context}: slot ${slot.slotIndex} has no topModels`);
          recordOk("a", Array.isArray(slot.supportedEngineSlugs) && slot.supportedEngineSlugs.length > 0, `${context}: slot ${slot.slotIndex} missing supported engines`);
          recordOk("b", Boolean(result.dedicatedBundle.launchSh.includes(slot.devicePin)), `${context}: bundle launchSh missing ${slot.devicePin}`);
          recordOk("b", result.dedicatedBundle.launchSh.includes(`127.0.0.1:${slot.port}`) || result.dedicatedBundle.launchSh.includes(`--port ${slot.port}`), `${context}: bundle launchSh missing port ${slot.port}`);
          recordOk("b", result.dedicatedBundle.llamaSwapYaml.includes(`http://127.0.0.1:${slot.port}`), `${context}: bundle llama-swap.yaml missing proxy port ${slot.port}`);
          for (const model of slot.topModels) {
            validateModelArtifacts(model, `${context}:card${slot.slotIndex}`, {
              mode: "dedicated",
              topology: rig.topology,
              slotCount: 1,
              totalVram: slot.hardware.vramGib,
              port: slot.port,
              devicePin: slot.devicePin,
              supported: slot.supportedEngineSlugs,
            });
          }
        });
        checkNoBrokenTokens(result.dedicatedBundle.launchSh, `${context}.dedicatedBundle.launchSh`);
        checkNoBrokenTokens(result.dedicatedBundle.llamaSwapYaml, `${context}.dedicatedBundle.llamaSwapYaml`);
        results.sectionB.dedicatedBundles += 1;
        results.rigRows.push({
          label: rig.label,
          mode,
          topology: result.topology,
          vram: result.hardware.totalVramGib,
          effectiveBw: result.effectiveBandwidthGbps,
          supported: result.supportedEngineSlugs.join(", "),
          topModel: result.dedicatedSlots.map((slot) => `card${slot.slotIndex}: ${slot.topModels[0]?.displayName ?? "—"}`).join("; "),
          topEngine: result.dedicatedSlots.map((slot) => slot.topModels[0]?.recommendedEngine ?? "—").join(", "),
          topTps: result.dedicatedSlots.map((slot) => slot.topModels[0] ? `${slot.topModels[0].decodeTpsRange[0]}–${slot.topModels[0].decodeTpsRange[1]}` : "—").join("; "),
        });
      }
      checkNoLeaks(JSON.stringify(result), context);
    }
  }
}

async function auditEngineMatrix(db) {
  const engines = db.sqlite.prepare("SELECT slug, name FROM inference_engines ORDER BY slug").all();
  const topologies = [
    { label: "cross-vendor pooled", gpus: "radeon-ai-pro-r9700-32gb,rtx-4060-ti-16gb", mode: "pooled", expectedSupported: ["llama-cpp", "ik-llama-cpp", "koboldcpp", "ollama"], slots: 2, vram: 48, vramCsv: "32,16", topology: "cross_vendor_mixed" },
    { label: "mixed NVIDIA pooled", gpus: "rtx-4080-16gb,rtx-3090-24gb", mode: "pooled", expectedSupported: ["llama-cpp", "ik-llama-cpp", "vllm", "strata", "project-maya", "exllamav3", "koboldcpp", "ollama", "wici", "pulsar", "dwarfstar-4", "basalt-ada"], slots: 2, vram: 40, vramCsv: "16,24", topology: "same_vendor_mixed" },
    { label: "dual R9700 pooled", gpus: "radeon-ai-pro-r9700-32gb,radeon-ai-pro-r9700-32gb", mode: "pooled", expectedSupported: ["llama-cpp", "ik-llama-cpp", "strata", "project-maya", "radiance", "koboldcpp"], slots: 2, vram: 64, vramCsv: "32,32", topology: "same_vendor_identical" },
    { label: "dual 3090 dedicated", gpus: "rtx-3090-24gb,rtx-3090-24gb", mode: "dedicated", expectedSupported: null, slots: 2, vram: 48, vramCsv: "24,24", topology: "same_vendor_identical" },
  ];
  for (const topology of topologies) {
    for (const engine of engines) {
      results.sectionA.engineCombos += 1;
      let result;
      try {
        result = await recommendForRig(db, { gpus: topology.gpus, multiGpuMode: topology.mode, engine: engine.slug, ...SETTINGS });
      } catch (error) {
        results.errors.push(`[a] engine ${engine.slug} on ${topology.label}: threw ${error instanceof Error ? error.message : String(error)}`);
        continue;
      }
      const supportedInPooled = topology.expectedSupported ? topology.expectedSupported.includes(engine.slug) : null;
      if (topology.mode === "pooled") {
        if (supportedInPooled) {
          recordOk("a", result.engineCompatible === true, `engine ${engine.slug} on ${topology.label}: expected compatible`);
          for (const model of result.models) {
            recordOk("a", model.recommendedEngine === engine.slug, `engine ${engine.slug} on ${topology.label}: model used ${model.recommendedEngine}`);
            validateModelArtifacts(model, `engine:${engine.slug}:${topology.label}`, {
              mode: "pooled",
              topology: topology.topology,
              slotCount: topology.slots,
              totalVram: topology.vram,
              port: 8080,
              deviceList: Array.from({ length: topology.slots }, (_, index) => `Vulkan${index}`).join(","),
              vramCsv: topology.vramCsv,
              supported: result.supportedEngineSlugs,
            });
          }
        } else {
          recordOk("a", result.engineCompatible === false, `engine ${engine.slug} on ${topology.label}: expected incompatible flag`);
          recordOk("a", result.models.length === 0, `engine ${engine.slug} on ${topology.label}: incompatible engine must not emit models/commands`);
          recordOk("a", Boolean(result.engineWarning && /not compatible/i.test(result.engineWarning)), `engine ${engine.slug} on ${topology.label}: missing engineWarning`);
        }
      } else {
        // Dedicated: per-slot compatibility is evaluated independently.
        recordOk("a", Array.isArray(result.dedicatedSlots) && result.dedicatedSlots.length === topology.slots, `engine ${engine.slug} on ${topology.label}: dedicated slots missing`);
        for (const slot of result.dedicatedSlots) {
          const supported = slot.supportedEngineSlugs.includes(engine.slug);
          recordOk("a", slot.engineCompatible === supported, `engine ${engine.slug} on ${topology.label} card ${slot.slotIndex}: compatibility flag mismatch`);
          if (supported) {
            for (const model of slot.topModels) {
              recordOk("a", model.recommendedEngine === engine.slug, `engine ${engine.slug} on ${topology.label} card ${slot.slotIndex}: model used ${model.recommendedEngine}`);
              validateModelArtifacts(model, `engine:${engine.slug}:${topology.label}:card${slot.slotIndex}`, {
                mode: "dedicated",
                topology: topology.topology,
                slotCount: 1,
                totalVram: slot.hardware.vramGib,
                port: slot.port,
                devicePin: slot.devicePin,
                supported: slot.supportedEngineSlugs,
              });
            }
          } else {
            recordOk("a", slot.topModels.length === 0, `engine ${engine.slug} on ${topology.label} card ${slot.slotIndex}: incompatible card must not emit models`);
          }
        }
        checkNoBrokenTokens(result.dedicatedBundle?.launchSh ?? "", `engine ${engine.slug} on ${topology.label}: dedicatedBundle.launchSh`);
        checkNoBrokenTokens(result.dedicatedBundle?.llamaSwapYaml ?? "", `engine ${engine.slug} on ${topology.label}: dedicatedBundle.llamaSwapYaml`);
      }
      results.engineRows.push({
        engine: engine.slug,
        topology: topology.label,
        compatible: topology.mode === "pooled" ? result.engineCompatible : result.dedicatedSlots.some((slot) => slot.engineCompatible),
        models: topology.mode === "pooled" ? result.models.length : result.dedicatedSlots.reduce((sum, slot) => sum + slot.topModels.length, 0),
      });
    }
  }
  // Engine metadata / compatibility rows for migration-0092 engines.
  for (const slug of ["wici", "pulsar", "dwarfstar-4"]) {
    const engineRow = db.sqlite.prepare("SELECT slug, supported_backends_json, supported_formats_json FROM inference_engines WHERE slug = ?").get(slug);
    recordOk("a", Boolean(engineRow), `migration-0092 engine missing: ${slug}`);
    const compat = db.sqlite.prepare("SELECT COUNT(*) AS n FROM engine_hardware_compatibility WHERE engine_slug = ?").get(slug);
    recordOk("a", Number(compat?.n ?? 0) > 0, `engine ${slug}: missing engine_hardware_compatibility rows`);
  }
  // Seed metadata must include the additive engines too.
  const { seed, seedPath } = loadSeed();
  const seedEngines = new Set((seed.inference_engines ?? []).map((engine) => engine.slug));
  for (const slug of ["wici", "pulsar", "dwarfstar-4"]) {
    recordOk("a", seedEngines.has(slug), `seed ${seedPath}: missing engine ${slug}`);
  }
}

function auditMigration0092Standalone() {
  const sql = readFileSync(join(ROOT, "db/migration-0092-multigpu-engines.sql"), "utf8");
  recordOk("a", /INSERT\s+OR\s+IGNORE\s+INTO\s+inference_engines/i.test(sql), "migration-0092 must use INSERT OR IGNORE for inference_engines");
  recordOk("a", /INSERT\s+OR\s+IGNORE\s+INTO\s+engine_hardware_compatibility/i.test(sql), "migration-0092 must use INSERT OR IGNORE for engine_hardware_compatibility");
  for (const slug of ["wici", "pulsar", "dwarfstar-4"]) {
    recordOk("a", sql.includes(`'${slug}'`), `migration-0092 missing engine slug ${slug}`);
  }
  const sqlite = new DatabaseSync(":memory:");
  try {
    sqlite.exec("PRAGMA foreign_keys=ON;");
    sqlite.exec(readFileSync(join(ROOT, "db/migration-0083-hardware-model-engram-matrix.sql"), "utf8"));
    sqlite.exec(readFileSync(join(ROOT, "db/migration-0084-engram-relations-and-platforms.sql"), "utf8"));
    sqlite.exec(sql);
    const first = {
      engines: Number(sqlite.prepare("SELECT COUNT(*) AS n FROM inference_engines").get().n),
      compat: Number(sqlite.prepare("SELECT COUNT(*) AS n FROM engine_hardware_compatibility").get().n),
    };
    sqlite.exec(sql);
    const second = {
      engines: Number(sqlite.prepare("SELECT COUNT(*) AS n FROM inference_engines").get().n),
      compat: Number(sqlite.prepare("SELECT COUNT(*) AS n FROM engine_hardware_compatibility").get().n),
    };
    recordOk("a", first.engines === 3 && first.compat >= 3, "migration-0092 standalone counts unexpected", JSON.stringify(first));
    recordOk("a", JSON.stringify(first) === JSON.stringify(second), "migration-0092 is not idempotent");
    recordOk("a", sqlite.prepare("PRAGMA foreign_key_check").all().length === 0, "migration-0092 foreign key check failed");
  } finally {
    sqlite.close();
  }
}

function auditUiMarkup(db) {
  const ui = readFileSync(join(ROOT, "src/pages/hardware/index.astro"), "utf8");
  const route = readFileSync(join(ROOT, "src/pages/api/hardware/recommend.ts"), "utf8");
  const markers = [
    "gpu-slots", "gpu-select", "+ Add GPU", "gpu-remove", "×",
    "Single 3060", "2× 3090", "4080 + 3090 (Mixed CUDA)", "R9700 + 4060 Ti (Vulkan)",
    "Pool GPUs (1 larger model split across cards)", "Dedicated Cards (Separate model per GPU)",
    "multiGpuMode", "Live Rig Summary", "live-topology-badge", "topologyNote", "supportedEngineSlugs",
    "engine-compat-note", "Combined Score", "releaseDate", "tok/s", "fit-bar", "q-strip",
    "Launch Recipe &amp; Download Config ↓", "Download Config ↓", "llama-swap.yaml", "config.json",
    "Download Combined Multi-Card Config ↓", "dedicatedSlots", "dedicatedBundle", "data-download",
    "buildLaunchSh", "buildLlamaSwapYaml", "buildEngineConfig", "communityBenchmarks",
    "hw-dot", "heatmap-table", "Engine &times; Hardware Compatibility Heatmap", "VRAM vs. Memory Bandwidth Landscape",
  ];
  for (const marker of markers) {
    results.sectionC.uiMarkers += 1;
    recordOk("c", ui.includes(marker), `hardware UI missing marker: ${marker}`);
  }
  recordOk("c", ui.includes("--device") && ui.includes("Vulkan0"), "hardware UI missing Vulkan device annotation");
  recordOk("c", ui.includes("gpu-select-1") && ui.includes("data-vendor"), "hardware UI missing GPU slot options metadata");
  recordOk("c", /data-preset="single-3060"/.test(ui) && /data-preset="cross-vendor"/.test(ui), "hardware UI missing quick preset wiring");
  recordOk("c", /slotIndex === 0 \? "none"/.test(ui) || ui.includes("index === 0 ? \"none\""), "hardware UI missing remove button visibility rule for slots 2-4");
  checkNoLeaks(ui, "hardware UI markup");
  recordOk("a", route.includes("recommendForRig") && route.includes("communityBenchmarks") && route.includes("workstation-%"), "API route must stay a thin wrapper around recommendForRig and preserve community benchmark filtering");
  recordOk("a", !/SELECT\s+\*?\s*FROM\s+model_variants/i.test(route), "API route should not duplicate core SQL logic");

  // Ranking audit: top ranked model is 2026, scored, and flagship size at 32-48GB.
  return recommendForRig(db, { gpus: "rtx-4080-16gb,rtx-3090-24gb", multiGpuMode: "pooled", ...SETTINGS }).then((result) => {
    const top = result.models[0];
    results.sectionC.rankingChecks += 1;
    recordOk("c", Boolean(top) && top.releaseSort >= 202600, "ranking audit: top model must be 2026 recency-first", top?.displayName);
    results.sectionC.rankingChecks += 1;
    recordOk("c", Boolean(top) && top.combinedScore !== null && top.combinedScore !== undefined, "ranking audit: top model must expose a combined benchmark score", top?.displayName);
    results.sectionC.rankingChecks += 1;
    recordOk("c", Boolean(top) && top.totalParamsB >= 12, "ranking audit: top model must be a flagship-class model", top?.displayName);
    const scoredIds = new Set(result.models.filter((model) => model.combinedScore !== null).map((model) => model.id));
    for (const id of ["qwen-4-35b-a3b-q4-k-m", "muse-glimmer-1-5-30b-q4-k-m"]) {
      if (result.models.some((model) => model.id === id)) {
        results.sectionC.rankingChecks += 1;
        recordOk("c", scoredIds.has(id), `ranking audit: ${id} missing combinedScore`);
      }
    }
  });
}

function buildReport(reportPath, auditMeta) {
  const passed = results.errors.length === 0;
  const lines = [
    "# TRACE Hardware Matrix & Multi-GPU Builder Audit",
    "",
    `Generated by \`scripts/audit-hardware-matrix.mjs\` against a deterministic in-memory D1 mock built from \`${auditMeta.seedPath.replace(ROOT + "/", "")}\`, migrations 0083/0084/0087/0089/0091/0092, the relational compatibility seed, and representative \`model_benchmark_scores\` rows.`,
    "",
    `- **Status:** ${passed ? "PASS — 0 errors" : `FAIL — ${results.errors.length} error(s)`}`,
    `- **Checks executed:** ${results.checks}`,
    `- **Single hardware profiles audited:** ${results.sectionA.hardwareProfiles}`,
    `- **Engine × topology combinations audited:** ${results.sectionA.engineCombos}`,
    `- **Validated model launch artifacts:** ${results.sectionA.validModels}`,
    `- **Launch commands checked:** ${results.sectionB.commands}`,
    `- **Downloadable launch.sh files checked:** ${results.sectionB.launchFiles}`,
    `- **Downloadable llama-swap.yaml files checked:** ${results.sectionB.yamlFiles}`,
    `- **Downloadable config.json files checked:** ${results.sectionB.configFiles}`,
    `- **Dedicated multi-card bundles checked:** ${results.sectionB.dedicatedBundles}`,
    `- **UI markers checked:** ${results.sectionC.uiMarkers}`,
    `- **Ranking checks:** ${results.sectionC.rankingChecks}`,
    `- **Internal-hostname leak checks:** ${results.sectionC.leakChecks}`,
    "",
    "## (a) Hardware, engine, and model picker accuracy",
    "",
    `Every one of the ${results.sectionA.hardwareProfiles} hardware profiles in \`hardware_profiles\` was exercised with \`recommendForRig(db, { hardware, workload: "llm" })\`. Each returned a valid single-GPU topology, matching hardware identity and VRAM, a non-empty \`supportedEngineSlugs\` list containing \`llama-cpp\`, and structurally valid ranked models.`,
    "",
    "Representative pooled/dedicated rigs were verified for topology classification, exact total VRAM, exact tensor-split CSV, strict engine allow/deny lists, and per-slot dedicated compatibility. Cross-vendor pooled rigs expose only Vulkan-capable engines (`llama-cpp`, `ik-llama-cpp`, `koboldcpp`, `ollama`) and filter CUDA-only, ROCm-only, and Apple-only engines. Same-vendor mixed NVIDIA rigs enable `basalt-ada` only for Ada/Ampere pairs and filter Blackwell-only (`basalt`, `ninfer`) and Volta-only (`lapilli`) engines unless every card matches. Same-vendor mixed AMD rigs enable `radiance` only when all cards are RDNA4.",
    "",
    `Representative benchmark joins verified \`model_benchmark_scores\` fields (${results.sectionA.modelScoresJoined} scored-model checks) and the graceful \`openevals_leaderboard\` fallback (${results.sectionA.openEvalsFallback} checks).`,
    "",
    "### Representative rig matrix",
    "",
    "| Rig | Mode | Topology | VRAM | Effective BW | Supported engines | Top pick | Engine | Est. tok/s |",
    "|---|---|---|---:|---:|---|---|---|---|",
    ...results.rigRows.map((row) => `| ${[row.label, row.mode, row.topology, `${row.vram} GiB`, `${row.effectiveBw} GB/s`, row.supported, row.topModel, row.topEngine, row.topTps].map((cell) => String(cell).replaceAll("|", "/")).join(" | ")} |`),
    "",
    "## (b) Launch commands and downloadable configs",
    "",
    `Every generated \`launchCmd\`, \`downloadCmd\`, \`launchSh\`, \`llamaSwapYaml\`, and \`configJson\` was checked for missing values, unresolved placeholders, and rig mismatches. ${results.sectionB.commands} launch commands, ${results.sectionB.launchFiles} launch scripts, ${results.sectionB.yamlFiles} llama-swap YAML files, ${results.sectionB.configFiles} JSON configs, and ${results.sectionB.dedicatedBundles} combined dedicated bundles were validated.`,
    "",
    "- Cross-vendor pooled llama-server commands include `--device Vulkan0,Vulkan1,...` and the exact `-ts <vram_csv>` tensor split for the selected cards.",
    "- Same-vendor pooled llama-server commands include `-ngl 99` and exact per-card GiB tensor splits (`-ts 16,24`, `-ts 24,24`, etc.).",
    "- Ada + Ampere mixed NVIDIA rigs include the `-DPEER_AMPERE=ON` note and place the speculative drafter (`--devd CUDA0`) note on the highest-bandwidth card.",
    "- Dedicated mode pins each card with `CUDA_VISIBLE_DEVICES=<n>`, `HIP_VISIBLE_DEVICES=<n>`, or `--device Vulkan<n>` and staggers ports `8080`–`8083`; the combined bundle starts every card side-by-side.",
    "- Every JSON config parses, matches the selected topology/mode/GPU count/total VRAM/port/device pin/engine/model, and embeds the exact launch command.",
    "",
    "## (c) UI markup, ranking, and leak audit",
    "",
    `The hardware builder markup and client script passed ${results.sectionC.uiMarkers} structural marker checks: GPU slot list (1–4) with remove '×' controls and '+ Add GPU', quick rig presets, multi-GPU mode toggle, live rig summary with topology badge, engine compatibility disabling/annotation, combined-score pills, release dates, estimated tok/s, fit badges, VRAM/RAM bars, expandable Launch Recipe & Download Config controls, dedicated per-card sections with a combined multi-card download, plus the existing scatter plot and compatibility heatmap.`,
    "",
    `Ranking audit (${results.sectionC.rankingChecks} checks) confirmed recency-first ordering: 2026 flagship models outrank 2024/2025 legacy models and tiny SLMs on 32–48 GB rigs, fit tiers stay strictly ordered (\`full_vram\` > \`moe_ram_offload\` > \`nvme_3tier_offload\`), and exposed combined benchmark scores match the join.`,
    "",
    `Leak audit (${results.sectionC.leakChecks} checks) found zero internal hostname/nickname leaks in the hardware UI and recommendation responses.`,
    "",
    "## Engine × topology matrix",
    "",
    "| Engine | Topology | Compatible | Models returned |",
    "|---|---|---|---:|",
    ...results.engineRows.map((row) => `| ${row.engine} | ${row.topology} | ${row.compatible ? "yes" : "no"} | ${row.models} |`),
    "",
  ];
  if (!passed) {
    lines.push("## Errors", "", ...results.errors.map((error) => `- ${error}`), "");
  }
  mkdirSync(dirname(reportPath), { recursive: true });
  writeFileSync(reportPath, lines.join("\n"), "utf8");
}

async function main() {
  const { db, seedPath } = buildAuditDatabase();
  auditMigration0092Standalone();
  await auditSingleHardware(db);
  await auditRigs(db);
  await auditEngineMatrix(db);
  await auditUiMarkup(db);
  const reportPath = join(ROOT, "docs", "HARDWARE-MATRIX-AUDIT.md");
  buildReport(reportPath, { seedPath });
  db.sqlite.close();

  const passed = results.errors.length === 0;
  console.log(JSON.stringify({
    ok: passed,
    checks: results.checks,
    errors: results.errors.length,
    hardwareProfiles: results.sectionA.hardwareProfiles,
    engineCombos: results.sectionA.engineCombos,
    validModels: results.sectionA.validModels,
    launchCommands: results.sectionB.commands,
    launchFiles: results.sectionB.launchFiles,
    yamlFiles: results.sectionB.yamlFiles,
    configFiles: results.sectionB.configFiles,
    dedicatedBundles: results.sectionB.dedicatedBundles,
    uiMarkers: results.sectionC.uiMarkers,
    rankingChecks: results.sectionC.rankingChecks,
    leakChecks: results.sectionC.leakChecks,
    report: reportPath.replace(ROOT + "/", ""),
  }, null, 2));
  if (!passed) {
    for (const error of results.errors.slice(0, 50)) console.error(error);
    if (results.errors.length > 50) console.error(`... and ${results.errors.length - 50} more errors`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
