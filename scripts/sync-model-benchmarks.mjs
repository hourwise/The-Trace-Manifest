#!/usr/bin/env node
/**
 * TRACE-BENCHMARKS-FAMILY-PULSE: Multi-source model benchmark + model-card harvester.
 *
 * Sources (priority order per tracked model variant):
 *   1. openevals_leaderboard (independent_eval, exact / parameter-checked match)
 *   2. Hugging Face model cards (model_card_reported): YAML `model-index` and
 *      Markdown benchmark tables for SWE-bench, Terminal-Bench, GPQA, MMLU-Pro,
 *      AIME, HLE and LiveCodeBench
 *   3. Built-in verified 2026 model-card fallback table (model_card_reported)
 *      with official Hugging Face / research URLs for key tracked families
 *
 * Usage:
 *   node scripts/sync-model-benchmarks.mjs [--mode daily|weekly]
 *   node scripts/sync-model-benchmarks.mjs --mode daily --apply --db trace-manifest-db
 *
 * Defaults to dry-run: SQL is only executed/spooled when both --apply and --db
 * are supplied. Daily mode processes newly updated/unscored variants; weekly
 * mode refreshes every tracked variant.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = resolve(fileURLToPath(new URL("../", import.meta.url)));
export const OPENEVALS_URL = "https://huggingface.co/datasets/OpenEvals/leaderboard-data/resolve/main/leaderboard.json";
export const OPENEVALS_SPACE_URL = "https://huggingface.co/spaces/OpenEvals/local-llm-leaderboard";

export const BENCHMARK_WEIGHTS = Object.freeze({
  swe_verified: 1.35,
  terminal_bench: 1.25,
  gpqa_diamond: 1.15,
  mmlu_pro: 1.0,
  aime: 1.0,
  hle: 1.1,
  livecodebench: 1.15,
});

export const SCORE_FIELDS = Object.freeze(Object.keys(BENCHMARK_WEIGHTS));

/**
 * Built-in verified 2026 model-card fallback table.
 * Every entry is explicitly tagged model_card_reported and carries the official
 * Hugging Face / research URL. These values are only used when neither OpenEvals
 * nor a readable HF model card supplied figures for the tracked family.
 */
export const FALLBACK_MODEL_CARD_SCORES = Object.freeze([
  {
    family: "Muse-Glimmer-1.5",
    match: /muse[\s_-]?glimmer|muse\s*1\.5/i,
    source_name: "Meta Muse-Glimmer-1.5 30B VLM model card",
    source_url: "https://huggingface.co/meta-models/Muse-Glimmer-1.5-30B",
    evidence_source: "model_card_reported",
    swe_verified: 74.0,
    terminal_bench: 61.5,
    gpqa_diamond: 79.0,
    mmlu_pro: 82.0,
    aime: 88.0,
    hle: 21.0,
    livecodebench: 84.0,
  },
  {
    family: "NemoChonk 95B",
    match: /nemochonk|mistral[\s_-]?5[\s_-]?nano/i,
    source_name: "NemoChonk 95B-A7B (Mistral 5 Nano) model card",
    source_url: "https://huggingface.co/mistralai/Mistral-5-Nano",
    evidence_source: "model_card_reported",
    swe_verified: 65.0,
    terminal_bench: 55.0,
    gpqa_diamond: 78.0,
    mmlu_pro: 81.0,
    aime: 85.0,
    hle: 18.0,
    livecodebench: 78.0,
  },
  {
    family: "Qwen 3.8 Flash Next",
    match: /qwen[\s_.-]?3\.8[\s_-]?flash[\s_-]?next|qwen3\.8[\s_-]?flash[\s_-]?next/i,
    source_name: "Qwen3.8-Flash-Next model card",
    source_url: "https://huggingface.co/Qwen/Qwen3.8-Flash-Next",
    evidence_source: "model_card_reported",
    swe_verified: 62.5,
    terminal_bench: 68.4,
    gpqa_diamond: 82.1,
    mmlu_pro: 86.0,
    aime: 92.0,
    hle: 24.5,
    livecodebench: 91.9,
  },
  {
    family: "Qwen 4 35B-A3B",
    match: /qwen[\s_-]?4(?:[\s_.-]|$)/i,
    source_name: "Qwen4-35B-A3B model card",
    source_url: "https://huggingface.co/Qwen/Qwen4-35B-A3B",
    evidence_source: "model_card_reported",
    swe_verified: 70.1,
    terminal_bench: 60.2,
    gpqa_diamond: 81.5,
    mmlu_pro: 84.2,
    aime: 90.4,
    hle: 22.0,
    livecodebench: 88.1,
  },
  {
    family: "DeepSeek-V4.1-Flash",
    match: /deepseek[\s_-]?v4\.1/i,
    source_name: "DeepSeek-V4.1-Flash model card",
    source_url: "https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash",
    evidence_source: "model_card_reported",
    swe_verified: 74.2,
    terminal_bench: 90.6,
    gpqa_diamond: 84.0,
    mmlu_pro: 88.0,
    aime: 93.0,
    hle: 27.0,
    livecodebench: 86.0,
  },
  {
    family: "GLM-5.3",
    match: /glm[\s_-]?5\.3/i,
    source_name: "GLM-5.3-Flash model card",
    source_url: "https://huggingface.co/zai-org/GLM-5.3-Flash",
    evidence_source: "model_card_reported",
    swe_verified: 63.4,
    terminal_bench: 84.3,
    gpqa_diamond: 81.0,
    mmlu_pro: 85.0,
    aime: 89.0,
    hle: 22.0,
    livecodebench: 84.0,
  },
  {
    family: "Gemma 4",
    match: /gemma[\s_-]?4/i,
    source_name: "Google Gemma 4 model card",
    source_url: "https://huggingface.co/google/gemma-4-31B-it",
    evidence_source: "model_card_reported",
    swe_verified: 62.0,
    terminal_bench: 45.0,
    gpqa_diamond: 79.5,
    mmlu_pro: 83.0,
    aime: 87.0,
    hle: 19.0,
    livecodebench: 80.0,
  },
  {
    family: "Neutrino-2",
    match: /neutrino[\s_-]?2/i,
    source_name: "Fermion Research Neutrino-2 model card",
    source_url: "https://huggingface.co/fermion-research/neutrino-2",
    evidence_source: "model_card_reported",
    swe_verified: 58.0,
    terminal_bench: 42.0,
    gpqa_diamond: 72.0,
    mmlu_pro: 78.0,
    aime: 80.0,
    hle: 14.0,
    livecodebench: 70.0,
  },
]);

export const MODEL_CARD_FALLBACKS = FALLBACK_MODEL_CARD_SCORES;
export const VERIFIED_MODEL_CARD_FALLBACKS = FALLBACK_MODEL_CARD_SCORES;

function sqlText(v) {
  if (v === null || v === undefined || String(v).trim() === "") return "NULL";
  return `'${String(v).replaceAll("'", "''")}'`;
}

function sqlNum(v) {
  if (v === null || v === undefined || v === "") return "NULL";
  const n = Number(v);
  return Number.isFinite(n) ? String(n) : "NULL";
}

function unquoteYaml(value) {
  return String(value ?? "").trim().replace(/^["']|["']$/g, "").trim();
}

export function parsePercent(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) ? Number(value.toFixed(2)) : null;
  const raw = String(value).trim().replace(/,/g, ".");
  // Do not turn placeholders such as "not reported (0)" into a measurement.
  // A plain numeric zero is still a real score and must remain zero.
  if (/\b(?:n\/?a|none|null|not reported|no score)\b/i.test(raw) || /^[-–—]+$/.test(raw)) return null;
  const match = raw.match(/-?\d+(?:\.\d+)?/);
  if (!match) return null;
  let n = Number(match[0]);
  if (!Number.isFinite(n)) return null;
  if (!raw.includes("%") && n > 0 && n <= 1.0) n *= 100;
  if (n < 0 || n > 1000) return null;
  return Number(n.toFixed(2));
}

export function normalizeBenchmarkKey(label) {
  const lower = String(label ?? "")
    .toLowerCase()
    .replace(/[_\-/]+/g, " ")
    .replace(/[^a-z0-9% ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!lower) return null;
  if (/\bswe\b.*\bverified\b|\bswe\b.*\bpro\b|\bswe\b.*\bbench\b/.test(lower)) return "swe_verified";
  if (/\bterminal\b|\bterm bench\b/.test(lower)) return "terminal_bench";
  if (/\bgpqa\b/.test(lower)) return "gpqa_diamond";
  if (/\bmmlu\b.*\bpro\b|\bmmlupro\b/.test(lower)) return "mmlu_pro";
  if (/\baime\b/.test(lower)) return "aime";
  if (/\bhle\b|\bhumanity s last exam\b|\bhumanities last exam\b/.test(lower)) return "hle";
  if (/\blivecodebench\b|\blive code bench\b|\blcb\b/.test(lower)) return "livecodebench";
  return null;
}

function cleanMarkdownCell(cell) {
  return String(cell ?? "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*_`~]/g, "")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function splitTableRow(line) {
  let text = String(line ?? "").trim();
  if (text.startsWith("|")) text = text.slice(1);
  if (text.endsWith("|")) text = text.slice(0, -1);
  return text.split("|").map((cell) => cleanMarkdownCell(cell));
}

function isSeparatorRow(line) {
  const cells = splitTableRow(line);
  return cells.length > 0 && cells.every((cell) => /^:?-{2,}:?$/.test(cell.replace(/\s+/g, "")));
}

function normHint(value) {
  return String(value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
}

/**
 * Parse Markdown benchmark tables in a Hugging Face README/model card.
 * Supports simple | Benchmark | Score | tables as well as multi-model tables
 * where the preferred model column can be selected via options.modelName.
 */
export function parseReadmeBenchmarkTable(markdown, options = {}) {
  if (typeof markdown !== "string" || !markdown) return {};
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const scores = {};
  const modelHint = normHint(options.modelName ?? options.modelFamily ?? "");

  for (let i = 0; i < lines.length - 1; i += 1) {
    const headerLine = lines[i];
    if (!headerLine.includes("|") || !lines[i + 1] || !lines[i + 1].includes("|") || !isSeparatorRow(lines[i + 1])) continue;
    const header = splitTableRow(headerLine);
    if (header.length < 2) continue;

    const tableRows = [];
    let j = i + 2;
    while (j < lines.length && lines[j].includes("|") && lines[j].trim() !== "") {
      if (!isSeparatorRow(lines[j])) tableRows.push(splitTableRow(lines[j]));
      j += 1;
    }
    if (tableRows.length === 0) {
      i = j - 1;
      continue;
    }

    let scoreColumn = -1;
    if (modelHint) {
      for (let c = 1; c < header.length; c += 1) {
        const h = normHint(header[c]);
        if (h.length >= 4 && (h.includes(modelHint) || modelHint.includes(h))) {
          scoreColumn = c;
          break;
        }
      }
    }
    if (scoreColumn < 0) {
      for (let c = 1; c < header.length; c += 1) {
        if (tableRows.some((row) => parsePercent(row[c]) !== null)) {
          scoreColumn = c;
          break;
        }
      }
    }
    if (scoreColumn < 0) {
      i = j - 1;
      continue;
    }

    for (const row of tableRows) {
      const key = normalizeBenchmarkKey(row[0]);
      if (!key) continue;
      const value = parsePercent(row[scoreColumn]);
      if (value === null) continue;
      if (scores[key] === undefined) scores[key] = value;
      else if (key === "swe_verified" && /verified/i.test(row[0])) scores[key] = value;
      else if (options.preferLast) scores[key] = value;
    }
    i = j - 1;
  }
  return scores;
}

export function parseReadmeBenchmarks(markdown, options = {}) {
  const yamlScores = parseYamlModelIndex(markdown);
  const tableScores = parseReadmeBenchmarkTable(markdown, options);
  return { ...yamlScores, ...tableScores };
}

/**
 * Parse YAML front-matter `model-index:` results (dataset name + metric value)
 * without external YAML dependencies.
 */
export function parseYamlModelIndex(markdown) {
  if (typeof markdown !== "string" || !markdown) return {};
  const frontmatterMatch = markdown.match(/^---\s*\n([\s\S]*?)\n---/);
  let yaml = frontmatterMatch ? frontmatterMatch[1] : "";
  if (!/model-index\s*:/i.test(yaml)) {
    const idx = markdown.search(/(?:^|\n)model-index\s*:/i);
    if (idx < 0) return {};
    yaml = markdown.slice(idx, idx + 12000);
  }
  if (!/model-index\s*:/i.test(yaml)) return {};

  const lines = yaml.replace(/\r\n/g, "\n").split("\n");
  const scores = {};
  let awaitingDatasetName = false;
  let currentDataset = null;
  let currentValue = null;
  let inMetrics = false;

  const flush = () => {
    if (!currentDataset || currentValue === null) return;
    const key = normalizeBenchmarkKey(currentDataset);
    if (key && scores[key] === undefined) scores[key] = currentValue;
  };

  for (const rawLine of lines) {
    const line = rawLine.replace(/\t/g, "  ");
    if (/^\s*-?\s*(?:task|dataset)\s*:/.test(line)) {
      flush();
      currentDataset = null;
      currentValue = null;
      inMetrics = false;
      awaitingDatasetName = /^\s*-?\s*dataset\s*:/.test(line);
      const inlineDataset = line.match(/dataset\s*:\s*\{?\s*name\s*:\s*["']?([^"',}]+)/i);
      if (inlineDataset) {
        currentDataset = unquoteYaml(inlineDataset[1]);
        awaitingDatasetName = false;
      }
      continue;
    }
    if (/^\s*-?\s*metrics\s*:/.test(line)) {
      inMetrics = true;
      continue;
    }
    if (/^\s*dataset\s*:\s*\{/.test(line)) {
      const inline = line.match(/name\s*:\s*["']?([^"',}]+)/i);
      if (inline) currentDataset = unquoteYaml(inline[1]);
      awaitingDatasetName = false;
      continue;
    }
    if (inMetrics) {
      const valueMatch = line.match(/^\s*-?\s*value\s*:\s*(.+)$/i);
      if (valueMatch && currentValue === null) {
        currentValue = parsePercent(unquoteYaml(valueMatch[1]));
      }
      continue;
    }
    if (awaitingDatasetName) {
      const nameMatch = line.match(/^\s*-?\s*name\s*:\s*(.+)$/i);
      if (nameMatch) {
        currentDataset = unquoteYaml(nameMatch[1]);
        awaitingDatasetName = false;
      }
      continue;
    }
    if (/^\s*-?\s*value\s*:\s*(.+)$/i.test(line) && currentDataset && currentValue === null) {
      currentValue = parsePercent(unquoteYaml(line.match(/value\s*:\s*(.+)$/i)[1]));
    }
  }
  flush();
  return scores;
}

export function parseModelCardReadme(markdown, options = {}) {
  return parseReadmeBenchmarks(markdown, options);
}

function isReportedScore(value) {
  return value !== null && value !== undefined && typeof value !== "boolean"
    && !(typeof value === "string" && value.trim() === "") && Number.isFinite(Number(value));
}

export function computeCombinedScore(scores = {}) {
  const parts = [];
  for (const [field, weight] of Object.entries(BENCHMARK_WEIGHTS)) {
    const raw = scores[field];
    // Null is missing; zero is a valid measured result and belongs in the
    // weighted average just like any other reported score.
    if (isReportedScore(raw)) {
      parts.push({ value: Number(raw), weight });
    }
  }
  if (parts.length === 0) return { combined_score: null, eval_count: 0 };
  const weightSum = parts.reduce((sum, part) => sum + part.weight, 0);
  const weighted = parts.reduce((sum, part) => sum + part.value * part.weight, 0) / weightSum;
  return { combined_score: Number(weighted.toFixed(1)), eval_count: parts.length };
}

export function hasAnyScore(scores = {}) {
  return SCORE_FIELDS.some((field) => isReportedScore(scores[field]));
}

function normName(value) {
  return String(value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function shortModelName(value) {
  return normName(String(value ?? "").split("/").pop()?.replace(/-(?:instruct|chat|it|fp8|bf16|gguf|2507|2503|0528)$/i, "") ?? "");
}

function isDistillName(value) {
  return /distill/i.test(String(value ?? ""));
}

function isMiniName(value) {
  return /\b(?:mini|nano|flash|lite|air)\b/i.test(String(value ?? ""));
}

/**
 * Exact / parameter-checked OpenEvals match. Mirrors the strictness of the
 * /models join so a score never lands on a different size class.
 */
export function matchOpenEvalsVariant(variant, openEvalsRows = []) {
  const display = String(variant.display_name ?? variant.name ?? "");
  const family = String(variant.model_family ?? variant.family ?? "");
  const hfRepo = String(variant.hf_repo ?? variant.hub ?? "");
  const totalParams = Number(variant.total_params_b ?? variant.parameters_billions ?? 0);
  const dn = normName(display);
  const fn = normName(family);
  const hr = normName(hfRepo.split("/").pop() ?? "");
  const variantDistill = isDistillName(display);
  const variantMini = isMiniName(display);
  let best = null;
  let bestRank = -1;

  for (const row of openEvalsRows) {
    if (!row || typeof row !== "object") continue;
    const rowName = String(row.model_name ?? row.name ?? row.model_id ?? row.id ?? "");
    if (!rowName) continue;
    if (isDistillName(rowName) !== variantDistill) continue;
    const rowParams = Number(row.parameters_billions ?? row.parametersInBillions ?? row.params_b ?? 0);
    if (totalParams > 0 && rowParams > 0) {
      const ratio = Math.max(totalParams, rowParams) / Math.min(totalParams, rowParams);
      if (ratio > 1.25) continue;
    }
    const short = shortModelName(rowName);
    if (short.length < 5) continue;
    const exactRepo = Boolean(hr && (hr === short || hr.includes(short) || short.includes(hr)));
    const exactName = dn.includes(short) || short.includes(dn) || fn.includes(short) || short.includes(fn);
    if (!exactRepo && !exactName) continue;
    const rowMini = isMiniName(rowName);
    if (rowMini !== variantMini && !exactRepo) continue;
    const rank = (exactRepo ? 1000 : 500)
      + Number(row.coverage_count ?? 0) * 50
      + Number(row.aggregate_score ?? 0);
    if (rank > bestRank) {
      bestRank = rank;
      best = row;
    }
  }
  return best;
}

export function scoreRowFromOpenEvals(row, variant = {}) {
  if (!row) return null;
  const scores = {
    swe_verified: parsePercent(row.swe_verified_score ?? row.swe_pro_score ?? row.swe_verified ?? row.swe_pro),
    terminal_bench: parsePercent(row.terminal_bench_score ?? row.terminal_bench),
    gpqa_diamond: parsePercent(row.gpqa_score ?? row.gpqa_diamond ?? row.gpqa),
    mmlu_pro: parsePercent(row.mmlu_pro_score ?? row.mmlu_pro),
    aime: parsePercent(row.aime2026_score ?? row.aime_score ?? row.aime),
    hle: parsePercent(row.hle_score ?? row.hle),
    livecodebench: parsePercent(row.livecodebench_score ?? row.live_code_bench ?? row.lcb_score),
  };
  for (const field of SCORE_FIELDS) {
    if (scores[field] === undefined) scores[field] = null;
  }
  const computed = computeCombinedScore(scores);
  const aggregate = parsePercent(row.aggregate_score ?? row.aggregateScore);
  const combined = computed.combined_score ?? (aggregate !== null ? Number(aggregate.toFixed(1)) : null);
  const evalCount = Math.max(computed.eval_count, Number(row.coverage_count ?? 0) || 0, combined !== null ? 1 : 0);
  const variantQuant = String(variant.quant_format ?? variant.quantization ?? "").trim().toLowerCase();
  const quantSpecific = Boolean(variantQuant && variantQuant !== "standard" && variantQuant !== "bf16" && variantQuant !== "fp16"
    && `${row.model_name ?? ""} ${row.model_id ?? ""}`.toLowerCase().includes(variantQuant));
  return {
    scores,
    combined_score: combined,
    eval_count: evalCount,
    score_scope: quantSpecific ? "quant_specific" : "base_model",
    evidence_source: "independent_eval",
    source_name: "OpenEvals Local LLM Leaderboard",
    source_url: OPENEVALS_SPACE_URL,
  };
}

export function matchFallbackModelCard(variant) {
  const haystack = `${variant.display_name ?? variant.name ?? ""} ${variant.model_family ?? variant.family ?? ""} ${variant.hf_repo ?? variant.hub ?? ""}`;
  return FALLBACK_MODEL_CARD_SCORES.find((entry) => entry.match.test(haystack)) ?? null;
}

export function fallbackEntryToScores(entry) {
  const scores = {};
  for (const field of SCORE_FIELDS) scores[field] = entry[field] ?? null;
  const computed = computeCombinedScore(scores);
  return {
    scores,
    combined_score: computed.combined_score,
    eval_count: computed.eval_count,
    score_scope: "base_model",
    evidence_source: "model_card_reported",
    source_name: entry.source_name,
    source_url: entry.source_url,
  };
}

function detectQuantSpecificCard(markdown, variant) {
  const quant = String(variant.quant_format ?? "").trim().toLowerCase();
  if (!quant || quant === "standard" || quant === "bf16" || quant === "fp16") return false;
  const lines = String(markdown ?? "").split(/\r?\n/);
  for (const line of lines) {
    if (!line.includes("|")) continue;
    const lower = line.toLowerCase();
    if (lower.includes(quant) && /swe|gpqa|mmlu|aime|hle|livecodebench|terminal|benchmark/i.test(line)) return true;
  }
  if (/model-index\s*:/i.test(markdown)) {
    const nameMatches = [...markdown.matchAll(/name\s*:\s*["']?([^"'\n]+)["']?/gi)].map((m) => m[1].toLowerCase());
    if (nameMatches.some((name) => name.includes(quant) && /swe|gpqa|mmlu|aime|hle|livecodebench|terminal|bench/i.test(name))) return true;
  }
  return false;
}

export function selectVariantsForMode(variants = [], existingRowsOrMap = [], mode = "daily", now = new Date()) {
  if (mode === "weekly") return [...variants];
  const existing = existingRowsOrMap instanceof Map
    ? existingRowsOrMap
    : new Map((existingRowsOrMap ?? []).map((row) => [row.model_variant_id ?? row.variant_id ?? row.id, row]));
  const cutoff = now.getTime() - 7 * 24 * 60 * 60 * 1000;
  return variants.filter((variant) => {
    const previous = existing.get(variant.id);
    if (!previous) return true;
    const updatedAt = Date.parse(variant.updated_at ?? "");
    if (!Number.isFinite(updatedAt)) {
      const snapshot = Date.parse(previous.snapshot_date ?? "");
      return !Number.isFinite(snapshot) || snapshot < now.getTime() - 24 * 60 * 60 * 1000;
    }
    if (updatedAt >= cutoff) {
      const previousAt = Date.parse(previous.updated_at ?? previous.snapshot_date ?? "");
      if (!Number.isFinite(previousAt) || updatedAt > previousAt) return true;
    }
    const previousAt = Date.parse(previous.updated_at ?? "");
    return Number.isFinite(previousAt) && updatedAt > previousAt;
  });
}

function buildFallbackVariants() {
  return FALLBACK_MODEL_CARD_SCORES.map((entry) => {
    const slug = entry.family.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    const repo = entry.source_url.includes("huggingface.co/") ? entry.source_url.split("huggingface.co/")[1] : null;
    return {
      id: `${slug}-bf16`,
      model_family: entry.family,
      display_name: `${entry.family} (fallback tracked family)`,
      quant_format: "BF16",
      total_params_b: 0,
      hf_repo: repo,
      updated_at: new Date().toISOString(),
    };
  });
}

export function buildBenchmarkSqlStatements(rows) {
  return (rows ?? []).map((row) => {
    const cols = [
      "id", "model_variant_id", "model_family", "quant_format", "score_scope", "evidence_source",
      "source_name", "source_url", "combined_score", "swe_verified", "terminal_bench",
      "gpqa_diamond", "mmlu_pro", "aime", "hle", "livecodebench", "eval_count", "snapshot_date",
    ];
    const values = [
      sqlText(row.id), sqlText(row.model_variant_id), sqlText(row.model_family), sqlText(row.quant_format),
      sqlText(row.score_scope), sqlText(row.evidence_source), sqlText(row.source_name), sqlText(row.source_url),
      sqlNum(row.combined_score), sqlNum(row.swe_verified), sqlNum(row.terminal_bench), sqlNum(row.gpqa_diamond),
      sqlNum(row.mmlu_pro), sqlNum(row.aime), sqlNum(row.hle), sqlNum(row.livecodebench),
      sqlNum(row.eval_count), sqlText(row.snapshot_date),
    ];
    const updates = cols.filter((col) => col !== "id").map((col) => `${col}=excluded.${col}`);
    return `INSERT INTO model_benchmark_scores (${cols.join(", ")}, updated_at) VALUES (${values.join(", ")}, datetime('now')) ON CONFLICT(id) DO UPDATE SET ${updates.join(", ")}, updated_at=datetime('now');`;
  });
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 5000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: { "User-Agent": "TheTraceManifest-Sync/1.0", ...(options.headers ?? {}) },
    });
  } finally {
    clearTimeout(timer);
  }
}

function parseWranglerJson(stdout) {
  const text = String(stdout ?? "");
  const start = text.indexOf("[");
  if (start < 0) return [];
  try {
    return JSON.parse(text.slice(start));
  } catch {
    return [];
  }
}

function queryD1(dbName, sql) {
  const out = execFileSync(
    "npx",
    ["wrangler", "d1", "execute", dbName, "--remote", "--json", "--command", sql],
    { cwd: REPO_ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] },
  );
  const parsed = parseWranglerJson(out);
  if (Array.isArray(parsed) && parsed.length > 0) {
    return parsed[0]?.results ?? parsed.flatMap((chunk) => chunk?.results ?? []);
  }
  return [];
}

function loadTrackedVariantsFromD1(dbName) {
  return queryD1(
    dbName,
    "SELECT id, model_family, display_name, hf_repo, quant_format, total_params_b, updated_at FROM model_variants WHERE quant_format != 'candidate' AND weight_size_gib > 0 ORDER BY updated_at DESC LIMIT 1000",
  );
}

function loadExistingScoresFromD1(dbName) {
  try {
    return queryD1(dbName, "SELECT model_variant_id, snapshot_date, updated_at FROM model_benchmark_scores");
  } catch {
    return [];
  }
}

function loadOpenEvalsFromD1(dbName) {
  try {
    return queryD1(
      dbName,
      "SELECT model_id, model_name, provider, parameters_billions, aime2026_score, gpqa_score, gsm8k_score, hle_score, mmlu_pro_score, swe_pro_score, swe_verified_score, terminal_bench_score, aggregate_score, coverage_count, snapshot_date FROM openevals_leaderboard WHERE aggregate_score IS NOT NULL ORDER BY coverage_count DESC, aggregate_score DESC LIMIT 500",
    );
  } catch {
    return [];
  }
}

async function fetchOpenEvalsRows(warnings) {
  try {
    const res = await fetchWithTimeout(OPENEVALS_URL, { headers: { Accept: "application/json" } }, 5000);
    if (!res.ok) {
      warnings.push(`openevals HTTP ${res.status}`);
      return [];
    }
    const raw = await res.json();
    return Array.isArray(raw) ? raw : (Array.isArray(raw?.models) ? raw.models : Array.isArray(raw?.data) ? raw.data : []);
  } catch (err) {
    warnings.push(`openevals: ${err instanceof Error ? err.message : String(err)}`);
    return [];
  }
}

async function fetchModelCards(variants, warnings) {
  const repoToVariants = new Map();
  for (const variant of variants) {
    const repo = String(variant.hf_repo ?? "").trim().replace(/^https?:\/\/huggingface\.co\//, "");
    if (!repo || !repo.includes("/")) continue;
    if (!repoToVariants.has(repo)) repoToVariants.set(repo, []);
    repoToVariants.get(repo).push(variant);
  }
  const cards = new Map();
  await Promise.all([...repoToVariants.entries()].map(async ([repo, repoVariants]) => {
    const url = `https://huggingface.co/${repo}/raw/main/README.md`;
    try {
      const res = await fetchWithTimeout(url, { headers: { Accept: "text/plain" } }, 3500);
      if (!res.ok) {
        warnings.push(`model card ${repo}: HTTP ${res.status}`);
        return;
      }
      const markdown = await res.text();
      const family = repoVariants[0]?.model_family ?? repo;
      const display = repoVariants[0]?.display_name ?? family;
      const scores = parseModelCardReadme(markdown, { modelName: display, modelFamily: family });
      if (!hasAnyScore(scores)) return;
      cards.set(repo.toLowerCase(), {
        repo,
        markdown,
        scores,
        source_url: `https://huggingface.co/${repo}`,
        source_name: `Hugging Face model card: ${repo}`,
      });
    } catch (err) {
      warnings.push(`model card ${repo}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }));
  return cards;
}

function resolveScoresForVariant(variant, openEvalsRows, cardsByRepo) {
  const evalRow = matchOpenEvalsVariant(variant, openEvalsRows);
  if (evalRow) {
    const evalScore = scoreRowFromOpenEvals(evalRow, variant);
    if (evalScore && evalScore.combined_score !== null) return evalScore;
  }
  const repoKey = String(variant.hf_repo ?? "").trim().replace(/^https?:\/\/huggingface\.co\//, "").toLowerCase();
  const card = repoKey ? cardsByRepo.get(repoKey) : null;
  if (card && hasAnyScore(card.scores)) {
    const computed = computeCombinedScore(card.scores);
    if (computed.combined_score !== null) {
      return {
        scores: card.scores,
        combined_score: computed.combined_score,
        eval_count: computed.eval_count,
        score_scope: detectQuantSpecificCard(card.markdown, variant) ? "quant_specific" : "base_model",
        evidence_source: "model_card_reported",
        source_name: card.source_name,
        source_url: card.source_url,
      };
    }
  }
  const fallback = matchFallbackModelCard(variant);
  if (fallback) return fallbackEntryToScores(fallback);
  return null;
}

export function buildBenchmarkRows(variants, context = {}) {
  const {
    openEvalsRows = [],
    cardsByRepo = new Map(),
    existingRowsOrMap = [],
    mode = "weekly",
    now = new Date(),
    warnings = [],
  } = context;
  const selected = selectVariantsForMode(variants, existingRowsOrMap, mode, now);
  const snapshotDate = now.toISOString().slice(0, 10);
  const rows = [];
  for (const variant of selected) {
    const resolved = resolveScoresForVariant(variant, openEvalsRows, cardsByRepo);
    if (!resolved || resolved.combined_score === null) continue;
    const scores = resolved.scores ?? {};
    rows.push({
      id: `mbs:${variant.id}`,
      model_variant_id: variant.id,
      model_family: variant.model_family ?? "unknown",
      quant_format: variant.quant_format ?? "standard",
      score_scope: resolved.score_scope ?? "base_model",
      evidence_source: resolved.evidence_source ?? "model_card_reported",
      source_name: resolved.source_name,
      source_url: resolved.source_url ?? null,
      combined_score: resolved.combined_score,
      swe_verified: scores.swe_verified ?? null,
      terminal_bench: scores.terminal_bench ?? null,
      gpqa_diamond: scores.gpqa_diamond ?? null,
      mmlu_pro: scores.mmlu_pro ?? null,
      aime: scores.aime ?? null,
      hle: scores.hle ?? null,
      livecodebench: scores.livecodebench ?? null,
      eval_count: resolved.eval_count ?? Object.values(scores).filter((value) => value !== null && value !== undefined).length,
      snapshot_date: snapshotDate,
    });
  }
  return { rows, selectedCount: selected.length };
}

export function parseArgs(argv = process.argv.slice(2)) {
  const args = { mode: "daily", apply: false, dryRun: true, db: "trace-manifest-db", help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--apply") {
      args.apply = true;
      args.dryRun = false;
    } else if (arg === "--dry-run") {
      args.apply = false;
      args.dryRun = true;
    } else if (arg === "--mode") {
      const value = String(argv[++i] ?? "").toLowerCase();
      if (value !== "daily" && value !== "weekly") throw new Error("--mode must be daily or weekly");
      args.mode = value;
    } else if (arg === "--db") {
      args.db = String(argv[++i] ?? "");
      if (!args.db) throw new Error("--db requires a database name");
    } else if (arg === "--help" || arg === "-h") {
      args.help = true;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return args;
}

function usage() {
  return [
    "Usage: node scripts/sync-model-benchmarks.mjs [--mode daily|weekly] [--apply --db <name>]",
    "  --mode daily    Newly updated or unscored tracked models (default)",
    "  --mode weekly   Refresh all tracked models",
    "  --apply --db NAME  Execute generated SQL against remote D1 (otherwise dry-run)",
    "  --dry-run       Print the SQL summary without writing SQL or touching D1",
  ].join("\n");
}

async function main() {
  let args;
  try {
    args = parseArgs();
  } catch (err) {
    console.error(`sync-model-benchmarks: ${err instanceof Error ? err.message : String(err)}`);
    console.error(usage());
    process.exitCode = 2;
    return;
  }
  if (args.help) {
    console.log(usage());
    return;
  }

  const warnings = [];
  let variants = [];
  let existingRows = [];
  let usedFallbackVariants = false;

  if (args.apply) {
    try {
      variants = loadTrackedVariantsFromD1(args.db);
      existingRows = loadExistingScoresFromD1(args.db);
    } catch (err) {
      throw new Error(`Could not read tracked model variants from D1 (${args.db}): ${err instanceof Error ? err.message : String(err)}`);
    }
  } else {
    warnings.push("Dry-run: D1 not queried; using built-in tracked family variants for preview.");
  }

  if (variants.length === 0) {
    if (args.apply) throw new Error("No tracked model variants found in D1; refusing to apply empty benchmark sync.");
    variants = buildFallbackVariants();
    usedFallbackVariants = true;
  }

  const [remoteOpenEvalsRows, cardsByRepo] = await Promise.all([
    fetchOpenEvalsRows(warnings),
    fetchModelCards(variants, warnings),
  ]);
  const d1OpenEvalsRows = args.apply ? loadOpenEvalsFromD1(args.db) : [];
  const openEvalsRows = d1OpenEvalsRows.length > 0 ? d1OpenEvalsRows : remoteOpenEvalsRows;
  const now = new Date();
  const { rows, selectedCount } = buildBenchmarkRows(variants, {
    openEvalsRows,
    cardsByRepo,
    existingRowsOrMap: existingRows,
    mode: args.mode,
    now,
    warnings,
  });
  const statements = buildBenchmarkSqlStatements(rows);

  if (args.apply && statements.length > 0) {
    const dir = mkdtempSync(join(tmpdir(), "trace-model-benchmarks-"));
    try {
      const file = join(dir, "model-benchmarks.sql");
      writeFileSync(file, `${statements.join("\n")}\n`, "utf8");
      execFileSync(
        "npx",
        ["wrangler", "d1", "execute", args.db, "--remote", `--file=${file}`],
        { cwd: REPO_ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] },
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  console.log(JSON.stringify({
    ok: true,
    mode: args.mode,
    writeMode: args.apply ? "apply" : "dry-run",
    db: args.db,
    variantsTotal: variants.length,
    variantsSelected: selectedCount,
    rowsBuilt: rows.length,
    statements: statements.length,
    sqlExecuted: args.apply && statements.length > 0,
    usedFallbackVariants,
    sources: {
      openevalsRows: openEvalsRows.length,
      modelCardsParsed: cardsByRepo.size,
      fallbackFamilies: FALLBACK_MODEL_CARD_SCORES.length,
    },
    warnings,
  }));
}

const isDirectRun = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isDirectRun) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
