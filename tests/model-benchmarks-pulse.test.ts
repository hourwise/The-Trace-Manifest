import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SQLiteD1 } from "./sqlite-d1";
import { answerFromPublishedDesk } from "../src/lib/server/ask-desk";

const MIGRATION_0083 = readFileSync("db/migration-0083-hardware-model-engram-matrix.sql", "utf8");
const MIGRATION_0086 = readFileSync("db/migration-0086-download-pulse.sql", "utf8");
const MIGRATION_0091 = readFileSync("db/migration-0091-model-benchmark-scores.sql", "utf8");

const BENCHMARK_COLUMNS = [
  "id", "model_variant_id", "model_family", "quant_format", "score_scope", "evidence_source",
  "source_name", "source_url", "combined_score", "swe_verified", "terminal_bench",
  "gpqa_diamond", "mmlu_pro", "aime", "hle", "livecodebench", "eval_count", "snapshot_date",
  "updated_at",
];

// @ts-ignore -- executable .mjs exports are exercised directly by tsx test runner
const benchModule: any = await import("../scripts/sync-model-benchmarks.mjs");
// @ts-ignore -- executable .mjs exports are exercised directly by tsx test runner
const pulseModule: any = await import("../scripts/sync-download-pulse.mjs");

function freshBenchmarkDb(): SQLiteD1 {
  const db = new SQLiteD1();
  db.sqlite.exec(MIGRATION_0083);
  db.sqlite.exec(MIGRATION_0091);
  return db;
}

test("migration 0091 creates the additive model_benchmark_scores schema and indexes", () => {
  const db = freshBenchmarkDb();
  try {
    const columns = db.sqlite.prepare("PRAGMA table_info(model_benchmark_scores)").all() as Array<{ name: string }>;
    assert.deepEqual(columns.map((column) => column.name), BENCHMARK_COLUMNS);

    const indexes = new Set(
      (db.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'model_benchmark_scores'").all() as Array<{ name: string }>)
        .map((row) => row.name),
    );
    for (const index of [
      "idx_model_benchmark_scores_variant",
      "idx_model_benchmark_scores_family",
      "idx_model_benchmark_scores_combined",
    ]) {
      assert.ok(indexes.has(index), `missing ${index}`);
    }

    const indexSql = db.sqlite.prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_model_benchmark_scores_combined'",
    ).get() as { sql: string };
    assert.match(indexSql.sql, /combined_score\s+DESC/i);

    assert.match(MIGRATION_0091, /CREATE TABLE IF NOT EXISTS model_benchmark_scores/i);
    assert.doesNotMatch(MIGRATION_0091, /DROP\s+TABLE/i);

    const insert = (overrides: Record<string, unknown> = {}) => {
      const row = {
        id: "mbs-test",
        model_variant_id: "qwen-4-35b-a3b-q4-k-m",
        model_family: "Qwen 4 35B-A3B",
        quant_format: "Q4_K_M",
        score_scope: "base_model",
        evidence_source: "model_card_reported",
        source_name: "Test model card",
        source_url: "https://huggingface.co/Qwen/Qwen4-35B-A3B",
        combined_score: 81.2,
        swe_verified: 70.1,
        terminal_bench: 60.2,
        gpqa_diamond: 81.5,
        mmlu_pro: 84.2,
        aime: 90.4,
        hle: 22.0,
        livecodebench: 88.1,
        eval_count: 7,
        snapshot_date: "2026-12-24",
        ...overrides,
      };
      db.sqlite.prepare(`
        INSERT INTO model_benchmark_scores
          (id, model_variant_id, model_family, quant_format, score_scope, evidence_source, source_name,
           source_url, combined_score, swe_verified, terminal_bench, gpqa_diamond, mmlu_pro, aime, hle,
           livecodebench, eval_count, snapshot_date)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        row.id, row.model_variant_id, row.model_family, row.quant_format, row.score_scope,
        row.evidence_source, row.source_name, row.source_url, row.combined_score, row.swe_verified,
        row.terminal_bench, row.gpqa_diamond, row.mmlu_pro, row.aime, row.hle, row.livecodebench,
        row.eval_count, row.snapshot_date,
      );
    };

    insert();
    const stored = db.sqlite.prepare("SELECT score_scope, evidence_source, combined_score, updated_at FROM model_benchmark_scores WHERE id = 'mbs-test'").get() as Record<string, unknown>;
    assert.equal(stored.score_scope, "base_model");
    assert.equal(stored.evidence_source, "model_card_reported");
    assert.equal(stored.combined_score, 81.2);
    assert.ok(stored.updated_at);

    assert.throws(() => insert({ id: "mbs-bad-scope", score_scope: "estimated" }), /CHECK constraint/i);
    assert.throws(() => insert({ id: "mbs-bad-source", evidence_source: "rumour" }), /CHECK constraint/i);

    const count = db.sqlite.prepare("SELECT COUNT(*) AS n FROM model_benchmark_scores").get() as { n: number };
    assert.equal(count.n, 1);
  } finally {
    db.close();
  }
});

test("model-card README parser extracts YAML model-index and Markdown benchmark tables", () => {
  const readme = `---
model-index:
- name: Demo Model
  results:
  - task:
      type: text-generation
    dataset:
      name: SWE-bench Verified
      type: benchmark
    metrics:
    - type: accuracy
      value: 71.25
      name: pass@1
  - task:
      type: text-generation
    dataset:
      name: GPQA Diamond
    metrics:
    - type: accuracy
      value: 0.803
---

# Demo Model

| Benchmark | Qwen3.6-35B-A3B | Qwen3.8-Flash-Next |
|---|---:|---:|
| SWE-bench Verified | 73.4% | 79.1% |
| Terminal-Bench 2.0 | 51.5 | 64.8 |
| GPQA Diamond | 80.0 | 82.1 |
| MMLU-Pro | 84.0 | 86.0 |
| AIME 2025 | 89.0 | 92.0 |
| HLE | 18.0 | 24.5 |
| LiveCodeBench v6 | 79.0 | 91.9 |
`;
  const yamlScores = benchModule.parseYamlModelIndex(readme);
  assert.equal(yamlScores.swe_verified, 71.25);
  assert.equal(yamlScores.gpqa_diamond, 80.3);

  const tableScores = benchModule.parseReadmeBenchmarkTable(readme, { modelName: "Qwen3.8-Flash-Next" });
  assert.equal(tableScores.swe_verified, 79.1);
  assert.equal(tableScores.terminal_bench, 64.8);
  assert.equal(tableScores.gpqa_diamond, 82.1);
  assert.equal(tableScores.mmlu_pro, 86.0);
  assert.equal(tableScores.aime, 92.0);
  assert.equal(tableScores.hle, 24.5);
  assert.equal(tableScores.livecodebench, 91.9);

  const merged = benchModule.parseModelCardReadme(readme, { modelName: "Demo Model" });
  assert.equal(merged.swe_verified, 73.4, "Markdown benchmark table supplies the preferred model column");
  assert.equal(merged.gpqa_diamond, 80.0);
  assert.equal(merged.terminal_bench, 51.5);
  assert.equal(merged.livecodebench, 79.0);

  const combined = benchModule.computeCombinedScore(tableScores);
  assert.equal(combined.eval_count, 7);
  assert.equal(typeof combined.combined_score, "number");
  assert.ok(combined.combined_score > 70 && combined.combined_score < 100);

  const singleTable = `
| Benchmark | Score |
|---|---|
| SWE-bench Verified | 75% |
| Terminal-Bench | 61.2 |
| GPQA | 80.1 |
| MMLU-Pro | 85 |
| AIME | 90 |
| HLE | 20 |
| LiveCodeBench | 82 |
`;
  const parsed = benchModule.parseReadmeBenchmarkTable(singleTable);
  assert.equal(parsed.swe_verified, 75);
  assert.equal(parsed.terminal_bench, 61.2);
  assert.equal(parsed.gpqa_diamond, 80.1);
  assert.equal(parsed.mmlu_pro, 85);
  assert.equal(parsed.aime, 90);
  assert.equal(parsed.hle, 20);
  assert.equal(parsed.livecodebench, 82);
});

test("built-in 2026 model-card fallback covers key tracked families with official URLs", () => {
  const out = readFileSync("scripts/sync-model-benchmarks.mjs", "utf8");
  const expectedFamilies = [
    "Muse-Glimmer-1.5", "NemoChonk 95B", "Qwen 3.8 Flash Next", "Qwen 4 35B-A3B",
    "DeepSeek-V4.1-Flash", "GLM-5.3", "Gemma 4", "Neutrino-2",
  ];
  for (const family of expectedFamilies) {
    assert.ok(out.includes(family), `fallback table missing ${family}`);
  }
  const fallbacks = benchModule.FALLBACK_MODEL_CARD_SCORES as Array<Record<string, any>>;
  assert.equal(fallbacks.length, expectedFamilies.length);
  for (const entry of fallbacks) {
    assert.equal(entry.evidence_source, "model_card_reported");
    assert.match(entry.source_url, /^https:\/\/huggingface\.co\//);
    const computed = benchModule.computeCombinedScore(entry);
    assert.ok(computed.combined_score !== null && computed.combined_score > 0, entry.family);
    assert.ok(computed.eval_count >= 5, entry.family);
  }
  for (const marker of [
    "openevals_leaderboard", "model_benchmark_scores", "model-index", "README.md",
    "raw/main/README.md", "--mode", "--apply", "--db", "dry-run", "quant_specific", "base_model",
  ]) {
    assert.ok(out.includes(marker), `sync-model-benchmarks.mjs missing ${marker}`);
  }

  const variants = [
    { id: "new", model_family: "Qwen 4 35B-A3B", display_name: "Qwen 4 35B-A3B", hf_repo: null, quant_format: "Q4_K_M", updated_at: "2026-12-24T00:00:00Z" },
    { id: "old", model_family: "Old", display_name: "Old", hf_repo: null, quant_format: "Q4_K_M", updated_at: "2026-01-01T00:00:00Z" },
  ];
  const daily = benchModule.selectVariantsForMode(variants, [{ model_variant_id: "old", snapshot_date: "2026-01-02", updated_at: "2026-01-02T00:00:00Z" }], "daily", new Date("2026-12-24T00:00:00Z"));
  assert.deepEqual(daily.map((variant: any) => variant.id), ["new"]);
  const weekly = benchModule.selectVariantsForMode(variants, [], "weekly", new Date("2026-12-24T00:00:00Z"));
  assert.equal(weekly.length, 2);
});

test("ask-desk Download Pulse retrieval returns dated exact counts and /changelog links", async () => {
  const db = new SQLiteD1();
  try {
    db.sqlite.exec(MIGRATION_0086);
    const insertPulse = db.sqlite.prepare(`
      INSERT INTO download_pulse_snapshots
        (id, snapshot_date, source, rank, item_id, display_name, category, metric_label, metric_value, delta_7d, url, notes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertPulse.run("pulse:all:1", "2026-12-22", "huggingface_all", 1, "unsloth/Qwen4-35B-A3B-GGUF", "Qwen4-35B-A3B-GGUF", "llm_gguf", "downloads_30d", 41164875, null, "https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF", "HF 30-day downloads");
    insertPulse.run("pulse:gguf:1", "2026-12-22", "huggingface_gguf", 1, "unsloth/Qwen4-35B-A3B-GGUF", "Qwen4-35B-A3B-GGUF", "llm_gguf", "downloads_30d", 41164875, null, "https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF", "HF GGUF downloads");
    insertPulse.run("pulse:gh:1", "2026-12-22", "github_engines", 1, "ggml-org/llama.cpp", "llama.cpp", "engine", "stars", 140245, null, "https://github.com/ggml-org/llama.cpp", "140,245 GitHub stars");

    const answer = await answerFromPublishedDesk(
      db.asD1(),
      "What are the most downloaded local GGUF models and top GitHub engines by stars?",
    );
    assert.ok(answer, "Download Pulse question should produce a deterministic answer");
    assert.equal(answer.mode, "deterministic_desk");
    assert.ok(answer.matchCount >= 3);
    assert.match(answer.answer, /Download Pulse/);
    assert.match(answer.answer, /snapshot 2026-12-22/);
    assert.ok(answer.answer.includes("Qwen4-35B-A3B-GGUF"));
    assert.ok(answer.answer.includes("41,164,875"));
    assert.ok(answer.answer.includes("llama.cpp"));
    assert.ok(answer.answer.includes("140,245"));
    assert.ok(answer.answer.includes("/changelog"));
    assert.ok(answer.citations.some((citation) => citation.sourceUrl === "https://thetracemanifest.com/changelog"));
    assert.ok(answer.citations.some((citation) => citation.sourceId.startsWith("download_pulse:huggingface_gguf:")));
    assert.ok(answer.citations.some((citation) => citation.sourceId === "download_pulse:github_engines:ggml-org/llama.cpp"));
  } finally {
    db.close();
  }
});

test("ask-desk degrades gracefully when download_pulse_snapshots is absent", async () => {
  const db = new SQLiteD1();
  try {
    const answer = await answerFromPublishedDesk(db.asD1(), "What is the download pulse for the most downloaded models?");
    assert.equal(answer, null);
  } finally {
    db.close();
  }
});

test("models page exposes family grouping, quant filter, scope/source pills and pre-0091 fallback", () => {
  const page = readFileSync("src/pages/models/index.astro", "utf8");
  for (const marker of [
    "model_benchmark_scores",
    "openevals_leaderboard",
    "benchmarkTableAvailable",
    "Group by Family",
    "group-family-toggle",
    "family-filter",
    "modelFamilies",
    "quant-filter",
    "BF16/FP16",
    "Q8_0",
    "Q6_K",
    "Q4_K_M",
    "IQ4_XS",
    "IQ3_S",
    "IQ2_XXS",
    "NVFP4/FP8",
    "data-family",
    "data-quant",
    "data-quant-group",
    "data-scope",
    "data-source",
    "score-pill",
    "scope-base",
    "scope-quant",
    "source-independent_eval",
    "source-model_card_reported",
    "base",
    "quant",
    "eval",
    "card",
    "BMB",
    "Combined",
    "SWE",
    "Terminal",
    "GPQA",
    "MMLU-Pro",
    "family-group-row",
  ]) {
    assert.ok(page.includes(marker), `/models page missing ${marker}`);
  }
});

test("sync-download-pulse flags untracked trending GGUF models and overnight runner wires syncs", () => {
  const script = readFileSync("scripts/sync-download-pulse.mjs", "utf8");
  for (const marker of [
    "download_pulse_snapshots", "model_variants", "huggingface_all", "huggingface_gguf",
    "github_engines", "--apply", "--db", "flagUntrackedGguf", "api.github.com/repos",
    "filter=gguf", "sort=downloads", "trendingScore", "untrackedGguf",
  ]) {
    assert.ok(script.includes(marker), `sync-download-pulse.mjs missing ${marker}`);
  }

  const untracked = pulseModule.flagUntrackedGguf(
    [
      { id: "unsloth/Qwen4-35B-A3B-GGUF", downloads: 41164875 },
      { id: "someone/Brand-New-GGUF", downloads: 1000 },
    ],
    [{ id: "qwen-4-35b-a3b-q4-k-m", model_family: "Qwen 4 35B-A3B", hf_repo: "unsloth/Qwen4-35B-A3B-GGUF" }],
  );
  assert.equal(untracked.length, 1);
  assert.equal(untracked[0].item_id, "someone/Brand-New-GGUF");

  const rows = pulseModule.buildPulseRows({
    snapshotDate: "2026-12-24",
    hfAll: [{ id: "unsloth/Qwen4-35B-A3B-GGUF", downloads: 41164875, tags: ["gguf"] }],
    hfGguf: [{ id: "unsloth/Qwen4-35B-A3B-GGUF", downloads: 41164875, tags: ["gguf"] }],
    github: [{ repo: "ggml-org/llama.cpp", name: "llama.cpp", category: "engine", stars: 140245 }],
  });
  assert.equal(rows.length, 3);
  assert.equal(rows.find((row: any) => row.source === "github_engines").metric_value, 140245);
  const sql = pulseModule.buildPulseSql(rows);
  assert.ok(sql.every((statement: string) => statement.includes("ON CONFLICT(id) DO UPDATE")));

  const runner = readFileSync("local/acquisition/overnight-run.sh", "utf8");
  for (const marker of [
    "scripts/sync-model-benchmarks.mjs --mode daily --apply --db trace-manifest-db",
    "scripts/sync-model-benchmarks.mjs --mode weekly --apply --db trace-manifest-db",
    "scripts/sync-download-pulse.mjs --apply --db trace-manifest-db",
    "date -u +%u",
    "non-fatal",
  ]) {
    assert.ok(runner.includes(marker), `overnight-run.sh missing ${marker}`);
  }
});

console.log("model benchmarks and download pulse tests passed");
