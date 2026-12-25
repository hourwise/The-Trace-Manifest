#!/usr/bin/env node
/**
 * Nightly OpenEvals Local LLM Leaderboard Sync (MIT License)
 * Source: https://huggingface.co/datasets/OpenEvals/leaderboard-data
 *
 * Fetches the latest leaderboard JSON from Hugging Face and upserts rows into
 * `openevals_leaderboard` in D1 (Preview & Production).
 *
 * Usage:
 *   node scripts/sync-openevals-leaderboard.mjs [--apply --db trace-manifest-db]
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(fileURLToPath(new URL("../", import.meta.url)));
const DATASET_URL = "https://huggingface.co/datasets/OpenEvals/leaderboard-data/resolve/main/leaderboard.json";

function sqlText(v) {
  if (v === null || v === undefined || String(v).trim() === "") return "NULL";
  return `'${String(v).replaceAll("'", "''")}'`;
}

function sqlNum(v) {
  const n = Number(v);
  return Number.isFinite(n) ? String(n) : "NULL";
}

function scoreFrom(row, keys) {
  for (const k of keys) {
    const rawVal = row?.[k] ?? row?.scores?.[k] ?? row?.benchmarks?.[k];
    const val = rawVal && typeof rawVal === "object" ? rawVal.score : rawVal;
    if (val !== null && val !== undefined && Number.isFinite(Number(val))) {
      const n = Number(val);
      return n <= 1.0 && n > 0 ? Number((n * 100).toFixed(2)) : Number(n.toFixed(2));
    }
  }
  return null;
}

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const dbIdx = args.indexOf("--db");
  const db = dbIdx >= 0 && args[dbIdx + 1] ? args[dbIdx + 1] : "trace-manifest-db";

  const res = await fetch(DATASET_URL, { headers: { "User-Agent": "TheTraceManifest-Sync/1.0" } });
  if (!res.ok) {
    console.log(JSON.stringify({ ok: false, status: res.status, url: DATASET_URL }));
    return;
  }
  const raw = await res.json();
  const rows = Array.isArray(raw) ? raw : (Array.isArray(raw?.models) ? raw.models : Array.isArray(raw?.data) ? raw.data : []);
  const today = new Date().toISOString().slice(0, 10);
  const statements = [];

  for (const r of rows) {
    const modelName = String(r.name ?? r.model_name ?? r.model ?? r.id ?? "").trim();
    if (!modelName) continue;
    const modelId = String(r.id ?? modelName).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 96);
    const meta = r.metadata ?? {};
    const aime = scoreFrom(r, ["aime2026_score", "aime2026", "aime_2026", "aime2025", "aime"]);
    const gpqa = scoreFrom(r, ["gpqa_score", "gpqa_diamond", "gpqa"]);
    const gsm8k = scoreFrom(r, ["gsm8k_score", "gsm8k"]);
    const hle = scoreFrom(r, ["hle_score", "hle"]);
    const mmlu = scoreFrom(r, ["mmlu_pro_score", "mmlu_pro", "mmlu-pro"]);
    const swePro = scoreFrom(r, ["swe_pro_score", "swe_bench_pro", "swe_pro"]);
    const sweVer = scoreFrom(r, ["swe_verified_score", "swe_bench_verified", "swe_verified"]);
    const term = scoreFrom(r, ["terminal_bench_score", "terminal_bench", "terminalbench"]);
    const scores = [aime, gpqa, gsm8k, hle, mmlu, swePro, sweVer, term].filter((x) => x !== null);
    const rawAgg = r.aggregateScore ?? r.aggregate_score;
    if (scores.length === 0 && rawAgg == null) continue;
    const agg = rawAgg != null && Number.isFinite(Number(rawAgg))
      ? Number(rawAgg)
      : Number((scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(2));
    const cov = Number.isFinite(Number(r.coverageCount ?? r.coverage_count)) ? Number(r.coverageCount ?? r.coverage_count) : scores.length;
    const covPct = Number.isFinite(Number(r.coveragePercent ?? r.coverage_percent)) ? Number(r.coveragePercent ?? r.coverage_percent) : Number(((cov / 8) * 100).toFixed(1));
    statements.push(
      `INSERT INTO openevals_leaderboard (model_id, model_name, provider, model_type, parameters_billions, license, context_window, modality, architecture, aime2026_score, gpqa_score, gsm8k_score, hle_score, mmlu_pro_score, swe_pro_score, swe_verified_score, terminal_bench_score, aggregate_score, coverage_count, coverage_percent, source_license, source_url, snapshot_date, updated_at) ` +
      `VALUES (${sqlText(modelId)}, ${sqlText(modelName)}, ${sqlText(r.provider ?? modelName.split("/")[0])}, ${sqlText(r.type ?? r.model_type ?? "open")}, ${sqlNum(meta.parametersInBillions ?? r.parameters_billions ?? r.params_b)}, ${sqlText(meta.license ?? r.license)}, ${sqlNum(meta.contextWindow ?? r.context_window)}, ${sqlText(meta.modality ?? r.modality ?? "text")}, ${sqlText(meta.architecture ?? r.architecture)}, ${sqlNum(aime)}, ${sqlNum(gpqa)}, ${sqlNum(gsm8k)}, ${sqlNum(hle)}, ${sqlNum(mmlu)}, ${sqlNum(swePro)}, ${sqlNum(sweVer)}, ${sqlNum(term)}, ${sqlNum(agg)}, ${cov}, ${covPct}, 'MIT', 'https://huggingface.co/spaces/OpenEvals/local-llm-leaderboard', ${sqlText(today)}, datetime('now')) ` +
      `ON CONFLICT(model_id) DO UPDATE SET parameters_billions=COALESCE(excluded.parameters_billions, openevals_leaderboard.parameters_billions), aime2026_score=COALESCE(excluded.aime2026_score, openevals_leaderboard.aime2026_score), gpqa_score=COALESCE(excluded.gpqa_score, openevals_leaderboard.gpqa_score), gsm8k_score=COALESCE(excluded.gsm8k_score, openevals_leaderboard.gsm8k_score), hle_score=COALESCE(excluded.hle_score, openevals_leaderboard.hle_score), mmlu_pro_score=COALESCE(excluded.mmlu_pro_score, openevals_leaderboard.mmlu_pro_score), swe_pro_score=COALESCE(excluded.swe_pro_score, openevals_leaderboard.swe_pro_score), swe_verified_score=COALESCE(excluded.swe_verified_score, openevals_leaderboard.swe_verified_score), terminal_bench_score=COALESCE(excluded.terminal_bench_score, openevals_leaderboard.terminal_bench_score), aggregate_score=excluded.aggregate_score, coverage_count=excluded.coverage_count, coverage_percent=excluded.coverage_percent, snapshot_date=excluded.snapshot_date, updated_at=datetime('now');`,
    );
  }

  if (apply && statements.length > 0) {
    const dir = mkdtempSync(join(tmpdir(), "trace-openevals-"));
    try {
      const file = join(dir, "openevals.sql");
      writeFileSync(file, statements.join("\n") + "\n", "utf8");
      execFileSync(
        "npx",
        ["wrangler", "d1", "execute", db, "--remote", `--file=${file}`],
        { cwd: REPO_ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] },
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  console.log(JSON.stringify({ ok: true, mode: apply ? "apply" : "dry-run", db, rowsParsed: statements.length }));
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
