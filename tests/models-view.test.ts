import test from "node:test";
import assert from "node:assert/strict";
import {
  buildCatalogueModels,
  compareNullableNumbers,
  computeCombinedScore,
  filterCatalogueModels,
  loadModelsCatalogue,
  formatContext,
  formatScore,
  formatSize,
  modelFamilies,
  normaliseBenchmarkRow,
  normaliseOpenEvalRow,
  normaliseOpenEvals,
  plainSourceName,
  sortCatalogueModels,
  type CatalogueModel,
  type RawVariant,
} from "../src/lib/server/models-view";

// @ts-ignore -- the sync script is executable JavaScript with no declarations.
const sync: any = await import("../scripts/sync-model-benchmarks.mjs");

function variant(id: string, overrides: Partial<RawVariant> = {}): RawVariant {
  return {
    id,
    model_family: "Example family",
    display_name: `Example ${id}`,
    total_params_b: 10,
    active_params_b: 10,
    is_moe: 0,
    quant_format: "Q4_K_M",
    weight_size_gib: 6,
    max_context: 32_768,
    is_abliterated: 0,
    hf_repo: `example/${id}`,
    recommended_engine_slug: "llama-cpp",
    ...overrides,
  };
}

function benchmark(modelVariantId: string, combinedScore: number | null, evalCount: number) {
  return {
    model_variant_id: modelVariantId,
    combined_score: combinedScore,
    swe_verified: combinedScore,
    terminal_bench: null,
    gpqa_diamond: null,
    mmlu_pro: null,
    aime: null,
    hle: null,
    livecodebench: null,
    eval_count: evalCount,
    score_scope: "base_model",
    evidence_source: "independent_eval",
    source_name: "Fixture evaluation",
    source_url: null,
    snapshot_date: "2026-01-01",
  };
}

test("missing scores and stored placeholder zeros render as dashes", () => {
  assert.equal(formatScore(null), "—");
  assert.equal(formatScore(undefined), "—");
  assert.equal(formatScore(""), "—");
  assert.equal(formatScore(Number.NaN), "—");
  assert.equal(formatScore(0), "0.0");
  assert.equal(formatScore(12.34), "12.3");
  assert.equal(formatSize(0), "—");
  assert.equal(formatContext(0), "—");
  assert.equal(plainSourceName("Fixture model card (model_card_reported fallback)"), "Fixture model card");

  const legacy = normaliseBenchmarkRow(benchmark("legacy", 0, 0));
  assert.equal(legacy.combined_score, null);
  assert.equal(legacy.swe_verified, null);
  const placeholder = normaliseBenchmarkRow(benchmark("placeholder", 0, 7));
  assert.equal(placeholder.combined_score, null);
  assert.equal(placeholder.swe_verified, null);
  const unreported = normaliseBenchmarkRow(benchmark("unreported", null, 1));
  assert.equal(unreported.combined_score, null);
  const absentCount = normaliseBenchmarkRow({
    model_variant_id: "absent-count",
    combined_score: 0,
    swe_verified: 0,
    eval_count: null,
  });
  assert.equal(absentCount.combined_score, null);
  assert.equal(absentCount.swe_verified, null);

  const legacyLeaderboard = normaliseOpenEvalRow({
    model_name: "Legacy",
    aggregate_score: 0,
    gpqa_score: 0,
    parameters_billions: 0,
    coverage_count: 0,
  });
  assert.equal(legacyLeaderboard.aggregate_score, null);
  assert.equal(legacyLeaderboard.parameters_billions, null);
  assert.equal(legacyLeaderboard.gpqa_score, null);
  const measuredLeaderboard = normaliseOpenEvalRow({
    model_name: "Measured",
    aggregate_score: 0,
    gpqa_score: 0,
    coverage_count: 4,
  });
  assert.equal(measuredLeaderboard.aggregate_score, null);
  assert.equal(measuredLeaderboard.gpqa_score, null);
  const absentLeaderboardCount = normaliseOpenEvalRow({
    model_name: "Absent count",
    aggregate_score: 0,
    coverage_count: null,
  });
  assert.equal(absentLeaderboardCount.aggregate_score, null);
});

test("combined scores include real zero and exclude missing values", () => {
  const result = computeCombinedScore({
    swe_verified: 80,
    terminal_bench: null,
    gpqa_diamond: 0,
    mmlu_pro: undefined,
  });
  assert.deepEqual(result, { score: 43.2, count: 2 });
  assert.equal(computeCombinedScore({ swe_verified: null, gpqa_diamond: undefined }), null);

  assert.equal(sync.parsePercent(null), null);
  assert.equal(sync.parsePercent("not reported (0)"), null);
  assert.equal(sync.parsePercent("—"), null);
  assert.equal(sync.parsePercent(0), 0);
  assert.equal(sync.hasAnyScore({ swe_verified: "" }), false);
  assert.equal(sync.hasAnyScore({ swe_verified: 0 }), true);
  assert.deepEqual(sync.computeCombinedScore({ swe_verified: 0, gpqa_diamond: null }), {
    combined_score: 0,
    eval_count: 1,
  });
  assert.deepEqual(sync.computeCombinedScore({ swe_verified: "" }), {
    combined_score: null,
    eval_count: 0,
  });
  const sql = sync.buildBenchmarkSqlStatements([{
    id: "fixture",
    model_variant_id: "fixture",
    model_family: "Fixture",
    quant_format: "Q4_K_M",
    score_scope: "base_model",
    evidence_source: "independent_eval",
    source_name: "Fixture",
    source_url: null,
    combined_score: null,
    swe_verified: 0,
    terminal_bench: null,
    gpqa_diamond: null,
    mmlu_pro: null,
    aime: null,
    hle: null,
    livecodebench: null,
    eval_count: 1,
    snapshot_date: "2026-01-01",
  }])[0];
  assert.match(sql, /combined_score[^\n]*NULL/i);
  assert.match(sql, /swe_verified[^\n]*0/i);
});

test("missing combined scores sort last in both directions", () => {
  const models = buildCatalogueModels(
    [variant("missing"), variant("zero"), variant("high")],
    [benchmark("missing", null, 0), benchmark("zero", 5, 1), benchmark("high", 90, 2)],
    [],
    true,
  );
  assert.deepEqual(sortCatalogueModels(models, "score").map((model) => model.id), ["high", "zero", "missing"]);
  assert.deepEqual(sortCatalogueModels(models, "score_asc").map((model) => model.id), ["zero", "high", "missing"]);
  assert.equal(compareNullableNumbers(null, 0, "asc"), 1);
  assert.equal(compareNullableNumbers(null, 0, "desc"), 1);
  assert.equal(compareNullableNumbers(0, null, "asc"), -1);
});

test("benchmark selection keeps valid scores and recalculates old composites", () => {
  const validThenMissing = buildCatalogueModels(
    [variant("multi")],
    [benchmark("multi", 90, 1), { ...benchmark("multi", null, 0), snapshot_date: "2026-02-01" }],
    [],
    true,
  );
  assert.equal(validThenMissing[0].bench?.combined_score, 90);

  const oldComposite = normaliseBenchmarkRow({
    ...benchmark("multi", 0, 2),
    swe_verified: 80,
    gpqa_diamond: 0,
  });
  assert.equal(oldComposite.combined_score, 80);
});

test("filters, search, family grouping, and sorting cover every model beyond the first page", () => {
  const variants: RawVariant[] = Array.from({ length: 97 }, (_, index) => variant(`model-${index}`, {
    model_family: index % 2 === 0 ? "Even family" : "Odd family",
    display_name: index === 96 ? "Needle beyond first page" : `Model ${index}`,
    quant_format: index % 3 === 0 ? "Q4_K_M" : "BF16",
    weight_size_gib: index + 1,
  }));
  const rows = variants.map((item, index) => benchmark(item.id, index % 7 === 0 ? null : index, index % 7 === 0 ? 0 : 1));
  const models = buildCatalogueModels(variants, rows, [], true);
  assert.equal(models.length, 97);
  assert.equal(filterCatalogueModels(models, { search: "needle beyond" }).length, 1);
  assert.equal(filterCatalogueModels(models, { family: "Odd family" }).length, 48);
  assert.equal(filterCatalogueModels(models, { quant: "q4_k_m" }).length, 33);
  assert.equal(modelFamilies(models).length, 2);
  assert.equal(sortCatalogueModels(models, "size_asc").length, 97);
  const grouped = sortCatalogueModels(models, "score", true);
  assert.equal(grouped[0].model_family, "Even family");
  assert.equal(grouped.at(-1)?.model_family, "Odd family");
});

test("the shared loader returns the complete catalogue without a row limit", async () => {
  const variants = Array.from({ length: 97 }, (_, index) => variant(`loaded-${index}`));
  const rows = variants.map((item, index) => benchmark(item.id, index === 96 ? null : 75, index === 96 ? 0 : 1));
  const db = {
    prepare(sql: string) {
      return {
        all: async () => {
          if (sql.includes("FROM model_variants")) return { results: variants };
          if (sql.includes("FROM model_benchmark_scores")) return { results: rows };
          if (sql.includes("FROM openevals_leaderboard")) return { results: [] };
          throw new Error(`Unexpected fixture query: ${sql}`);
        },
      };
    },
  };
  const result = await loadModelsCatalogue(db as any);
  assert.equal(result.models.length, 97);
  assert.equal(result.models.find((model) => model.id === "loaded-96")?.bench?.combined_score, null);
});

function fixtureRow(model: CatalogueModel): string {
  return `<tr data-search="${model.display_name.toLowerCase()}"><td><strong>${model.display_name}</strong></td><td>${model.total_params_b}B</td><td><code>${model.quant_format}</code></td><td>${model.weight_size_gib} GiB</td><td>${model.max_context}</td><td>${model.recommended_engine_slug}</td><td>${formatScore(model.bench?.combined_score)}</td><td>${formatScore(model.bench?.swe_verified)}</td><td>${formatScore(model.bench?.terminal_bench)}</td><td>${formatScore(model.bench?.gpqa_diamond)}</td><td>${formatScore(model.bench?.mmlu_pro)}</td><td><a href="/hardware">Fit</a></td></tr>`;
}

test("97-model rendered fixture shows the initial-page byte reduction", () => {
  const variants = Array.from({ length: 97 }, (_, index) => variant(`fixture-${index}`, {
    display_name: `Fixture model ${index}`,
    weight_size_gib: index + 1,
  }));
  const models = buildCatalogueModels(
    variants,
    variants.map((item, index) => benchmark(item.id, index % 5 === 0 ? null : 50 + (index % 40), index % 5 === 0 ? 0 : 2)),
    [],
    true,
  );
  const table = (items: CatalogueModel[]) => `<table><tbody>${items.map(fixtureRow).join("")}</tbody></table>`;
  const before = Buffer.byteLength(table(models));
  const after = Buffer.byteLength(table(models.slice(0, 25)));
  console.log(`97-model rendered table fixture: before=${before} bytes, after=${after} bytes, saved=${before - after} bytes`);
  assert.ok(after < before);
});

test("the leaderboard shows one row per model, using the row with the most results", () => {
  const shared = { model_name: "moonshotai/Kimi-K2.5", aggregate_score: 70, gpqa_score: 87.6, aime2026_score: 95.8, snapshot_date: "2026-12-01" };
  const rows = normaliseOpenEvals([
    { ...shared, coverage_count: 7, swe_verified_score: 0, terminal_bench_score: 0 },
    { ...shared, coverage_count: 8, swe_verified_score: 70.8, terminal_bench_score: 43.2 },
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].swe_verified_score, 70.8);
});
