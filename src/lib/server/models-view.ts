export const INITIAL_MODEL_LIMIT = 25;

export const DEFAULT_SCORE_WEIGHTS = Object.freeze({
  swe_verified: 1.35,
  terminal_bench: 1.25,
  gpqa_diamond: 1.15,
  mmlu_pro: 1.0,
  aime: 1.0,
  hle: 1.1,
  livecodebench: 1.15,
});

const FALLBACK_SCORE_WEIGHTS = Object.freeze({
  swe_verified: 1.35,
  swe_pro: 1.25,
  terminal_bench: 1.25,
  gpqa_diamond: 1.15,
  mmlu_pro: 1.0,
  aime: 1.0,
  hle: 1.1,
  gsm8k: 0.45,
});

export type NumericValue = number | string | null | undefined;

export interface RawVariant {
  id: string;
  model_family: string;
  display_name: string;
  total_params_b?: NumericValue;
  active_params_b?: NumericValue;
  is_moe?: number;
  quant_format?: string;
  weight_size_gib?: NumericValue;
  max_context?: NumericValue;
  is_abliterated?: number;
  hf_repo?: string | null;
  recommended_engine_slug?: string | null;
  updated_at?: string;
}

export interface RawBenchmarkRow {
  model_variant_id: string;
  combined_score?: NumericValue;
  swe_verified?: NumericValue;
  terminal_bench?: NumericValue;
  gpqa_diamond?: NumericValue;
  mmlu_pro?: NumericValue;
  aime?: NumericValue;
  hle?: NumericValue;
  livecodebench?: NumericValue;
  eval_count?: NumericValue;
  coverage_count?: NumericValue;
  score_scope?: string;
  evidence_source?: string;
  source_name?: string;
  source_url?: string | null;
  snapshot_date?: string;
}

export interface RawOpenEvalRow {
  model_id?: string;
  model_name: string;
  parameters_billions?: NumericValue;
  aggregate_score?: NumericValue;
  aime2026_score?: NumericValue;
  gpqa_score?: NumericValue;
  gsm8k_score?: NumericValue;
  hle_score?: NumericValue;
  mmlu_pro_score?: NumericValue;
  swe_pro_score?: NumericValue;
  swe_verified_score?: NumericValue;
  terminal_bench_score?: NumericValue;
  livecodebench_score?: NumericValue;
  coverage_count?: NumericValue;
  snapshot_date?: string;
}

export interface ScoreDisplay {
  combined_score: number | null;
  swe_verified: number | null;
  terminal_bench: number | null;
  gpqa_diamond: number | null;
  mmlu_pro: number | null;
  aime: number | null;
  hle: number | null;
  livecodebench: number | null;
  eval_count: number;
  score_scope: string;
  evidence_source: string;
  source_name: string;
  source_url: string | null;
  snapshot_date: string;
}

export interface CatalogueModel {
  id: string;
  model_family: string;
  display_name: string;
  total_params_b: number | null;
  active_params_b: number | null;
  is_moe: number;
  quant_format: string;
  weight_size_gib: number | null;
  max_context: number | null;
  is_abliterated: number;
  hf_repo: string | null;
  recommended_engine_slug: string | null;
  bench: ScoreDisplay | null;
  combined: { score: number; count: number } | null;
}

export interface OpenEvalDisplay {
  model_id: string;
  model_name: string;
  parameters_billions: number | null;
  aggregate_score: number | null;
  aime2026_score: number | null;
  gpqa_score: number | null;
  gsm8k_score: number | null;
  hle_score: number | null;
  mmlu_pro_score: number | null;
  swe_pro_score: number | null;
  swe_verified_score: number | null;
  terminal_bench_score: number | null;
  livecodebench_score: number | null;
  coverage_count: number;
  snapshot_date: string;
}

export type ModelSortMode = "score" | "score_asc" | "size_desc" | "size_asc" | "ctx_desc" | "ctx_asc";

/** Convert only genuine numeric values. In particular, null and empty text are not zero. */
export function finiteNumber(value: unknown): number | null {
  if (value === null || value === undefined || typeof value === "boolean") return null;
  if (typeof value === "string" && value.trim() === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function positiveNumber(value: unknown): number | null {
  const number = finiteNumber(value);
  // Catalogue parameters, context lengths, and weight sizes are positive
  // measurements. Older imports can turn their null values into zero.
  return number !== null && number > 0 ? number : null;
}

/** A measured zero is formatted as 0.0; an unreported value is formatted as a dash. */
export function formatScore(value: unknown): string {
  const number = finiteNumber(value);
  return number === null ? "—" : number.toFixed(1);
}

export const fmtScore = formatScore;

function evaluationCount(row: Record<string, unknown>): number | null {
  return finiteNumber(row.eval_count) ?? finiteNumber(row.coverage_count);
}

function reportedScoreCount(scores: Record<string, unknown>): number {
  return Object.values(scores).filter((value) => finiteNumber(value) !== null).length;
}

/**
 * Older imports stored missing results as 0, including on rows with a positive
 * evaluation count, and nothing in the row tells those apart from a measurement.
 * A real result of exactly 0 is implausible on these benchmarks, so a stored
 * zero is shown as "not reported" instead of publishing a false score.
 */
function readScore(value: unknown): number | null {
  const number = finiteNumber(value);
  return number === 0 ? null : number;
}

export function plainSourceName(value: string): string {
  return value
    .replace(/\s*\(model_card_reported fallback\)/gi, "")
    .replace(/\s*\(pre-\d{4} fallback\)/gi, "")
    .replace(/\bmodel_benchmark_scores\b/gi, "benchmark results")
    .replace(/\bopenevals_leaderboard\b/gi, "independent leaderboard")
    .replace(/TRACE Engram Matrix/gi, "model catalogue")
    .replace(/\bBMB\b/g, "local benchmark");
}

export function normaliseBenchmarkRow(row: RawBenchmarkRow): ScoreDisplay & { model_variant_id: string } {
  const count = evaluationCount(row as unknown as Record<string, unknown>);
  const componentScores = {
    swe_verified: readScore(row.swe_verified),
    terminal_bench: readScore(row.terminal_bench),
    gpqa_diamond: readScore(row.gpqa_diamond),
    mmlu_pro: readScore(row.mmlu_pro),
    aime: readScore(row.aime),
    hle: readScore(row.hle),
    livecodebench: readScore(row.livecodebench),
  };
  const storedCombined = readScore(row.combined_score);
  // Recalculate from reported components so old composites that discarded
  // zero cannot leak into the public table. A stored aggregate remains the
  // fallback when no component scores were reported.
  const computed = computeCombinedScore(componentScores);
  const combinedScore = computed?.score ?? storedCombined;
  const reportedCount = reportedScoreCount(componentScores);
  return {
    model_variant_id: row.model_variant_id,
    ...componentScores,
    combined_score: combinedScore,
    // Keep a positive stored count, but do not let a missing/zero count hide
    // the number of scores that were actually reported.
    eval_count: Math.max(count ?? 0, reportedCount, combinedScore !== null ? 1 : 0),
    score_scope: row.score_scope === "quant_specific" ? "quant_specific" : "base_model",
    evidence_source: row.evidence_source ?? "independent_eval",
    source_name: plainSourceName(row.source_name ?? "Evaluation result"),
    source_url: row.source_url ?? null,
    snapshot_date: row.snapshot_date ?? "",
  };
}

export function normaliseOpenEvalRow(row: RawOpenEvalRow): OpenEvalDisplay {
  const count = finiteNumber(row.coverage_count);
  const read = readScore;
  return {
    model_id: row.model_id ?? row.model_name,
    model_name: row.model_name,
    parameters_billions: positiveNumber(row.parameters_billions),
    aggregate_score: read(row.aggregate_score),
    aime2026_score: read(row.aime2026_score),
    gpqa_score: read(row.gpqa_score),
    gsm8k_score: read(row.gsm8k_score),
    hle_score: read(row.hle_score),
    mmlu_pro_score: read(row.mmlu_pro_score),
    swe_pro_score: read(row.swe_pro_score),
    swe_verified_score: read(row.swe_verified_score),
    terminal_bench_score: read(row.terminal_bench_score),
    livecodebench_score: read(row.livecodebench_score),
    coverage_count: count ?? 0,
    snapshot_date: row.snapshot_date ?? "",
  };
}

/** Weighted average of reported values only; nulls never become zero-weight parts. */
export function computeCombinedScore(
  scores: Record<string, unknown>,
  weights: Record<string, number> = DEFAULT_SCORE_WEIGHTS,
): { score: number; count: number } | null {
  const parts: Array<{ value: number; weight: number }> = [];
  for (const [field, weight] of Object.entries(weights)) {
    const value = finiteNumber(scores[field]);
    if (value !== null) parts.push({ value, weight });
  }
  if (parts.length === 0) return null;
  const weightSum = parts.reduce((sum, part) => sum + part.weight, 0);
  const weighted = parts.reduce((sum, part) => sum + part.value * part.weight, 0) / weightSum;
  return { score: Number(weighted.toFixed(1)), count: parts.length };
}

/** Missing numbers sort after real numbers in both ascending and descending order. */
export function compareNullableNumbers(a: unknown, b: unknown, direction: "asc" | "desc" = "desc"): number {
  const left = finiteNumber(a);
  const right = finiteNumber(b);
  if (left === null && right === null) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  return direction === "asc" ? left - right : right - left;
}

export function quantGroup(quant: string | null | undefined): string {
  const q = String(quant ?? "").toLowerCase();
  if (/^(?:bf16|fp16|f16|standard)$/.test(q)) return "bf16_fp16";
  if (q === "q8_0") return "q8_0";
  if (q === "q6_k") return "q6_k";
  if (q === "q4_k_m") return "q4_k_m";
  if (q.includes("iq4_xs")) return "iq4_xs";
  if (q === "iq3_s") return "iq3_s";
  if (q === "iq2_xxs") return "iq2_xxs";
  if (/nvfp4|fp8|mxfp4/.test(q)) return "nvfp4_fp8";
  return "other";
}

export function quantRank(quant: string | null | undefined): number {
  const order: Record<string, number> = {
    bf16_fp16: 8,
    q8_0: 7,
    q6_k: 6,
    q4_k_m: 5,
    iq4_xs: 4,
    iq3_s: 3,
    iq2_xxs: 2,
    nvfp4_fp8: 1,
  };
  return order[quantGroup(quant)] ?? 0;
}

export function scopeLabel(scope: string | null | undefined): string {
  return scope === "quant_specific" ? "quant" : "base";
}

export function sourceLabel(source: string | null | undefined): string {
  if (source === "model_card_reported") return "card";
  if (source === "community_verified") return "community";
  return "eval";
}

function normaliseVariant(variant: RawVariant): Omit<CatalogueModel, "bench" | "combined"> {
  return {
    id: variant.id,
    model_family: variant.model_family,
    display_name: variant.display_name,
    total_params_b: positiveNumber(variant.total_params_b),
    active_params_b: positiveNumber(variant.active_params_b),
    is_moe: Number(variant.is_moe ?? 0) === 1 ? 1 : 0,
    quant_format: variant.quant_format ?? "standard",
    weight_size_gib: positiveNumber(variant.weight_size_gib),
    max_context: positiveNumber(variant.max_context),
    is_abliterated: Number(variant.is_abliterated ?? 0) === 1 ? 1 : 0,
    hf_repo: variant.hf_repo ?? null,
    recommended_engine_slug: variant.recommended_engine_slug ?? null,
  };
}

function normaliseName(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

const NON_LLM_RE = /\b(?:ocr|tts|whisper|parakeet|kokoro|chatterbox|pockettts|omnivoice|embed|rerank|bge|flux|sdxl|wan\s*2|ltx-|hunyuan3d|z-image|ace-step)\b/i;

function matchOpenEval(variant: RawVariant, rows: OpenEvalDisplay[]): OpenEvalDisplay | null {
  if (NON_LLM_RE.test(`${variant.display_name} ${variant.model_family}`)) return null;
  const displayName = normaliseName(variant.display_name);
  const repoName = normaliseName((variant.hf_repo ?? "").split("/").pop() ?? "");
  const totalParams = finiteNumber(variant.total_params_b) ?? 0;
  const isDistill = /distill/i.test(variant.display_name);
  const isMini = /\b(?:mini|nano|flash|lite|air)\b/i.test(variant.display_name);
  let best: OpenEvalDisplay | null = null;
  let bestRank = -1;

  for (const row of rows) {
    if (NON_LLM_RE.test(row.model_name)) continue;
    if (isDistill !== /distill/i.test(row.model_name)) continue;
    const rowParams = finiteNumber(row.parameters_billions) ?? 0;
    if (totalParams > 0 && rowParams > 0) {
      const ratio = Math.max(totalParams, rowParams) / Math.min(totalParams, rowParams);
      if (ratio > 1.25) continue;
    }
    const short = normaliseName(row.model_name.split("/").pop()?.replace(/(?:instruct|chat|it|fp8|bf16|gguf|2507|2503|0528)$/i, "") ?? "");
    if (short.length < 6) continue;
    const exactRepo = Boolean(repoName && (repoName === short || repoName.includes(short) || short.includes(repoName)));
    const exactName = displayName.includes(short) || short.includes(displayName.replace(/(?:q[2-8]km|iq[1-4][a-z]*|fp16|fp8|nvfp4|standard|moe|dense|vlm|qat)+$/g, ""));
    if (!exactRepo && !exactName) continue;
    if (isMini !== /\b(?:mini|nano|flash|lite|air)\b/i.test(row.model_name) && !exactRepo) continue;
    const rank = (exactRepo ? 1000 : 500) + row.coverage_count * 50 + (finiteNumber(row.aggregate_score) ?? 0);
    if (rank > bestRank) {
      bestRank = rank;
      best = row;
    }
  }
  return best;
}

function benchFromOpenEval(row: OpenEvalDisplay): ScoreDisplay | null {
  const scores = {
    swe_verified: row.swe_verified_score,
    terminal_bench: row.terminal_bench_score,
    gpqa_diamond: row.gpqa_score,
    mmlu_pro: row.mmlu_pro_score,
    aime: row.aime2026_score,
    hle: row.hle_score,
    livecodebench: row.livecodebench_score,
  };
  const combined = computeCombinedScore({ ...scores, swe_pro: row.swe_pro_score, gsm8k: row.gsm8k_score }, FALLBACK_SCORE_WEIGHTS);
  const aggregate = finiteNumber(row.aggregate_score);
  const combinedScore = combined?.score ?? aggregate;
  if (combinedScore === null && reportedScoreCount(scores) === 0) return null;
  return {
    ...scores,
    combined_score: combinedScore,
    eval_count: combined?.count ?? (combinedScore !== null ? 1 : 0),
    score_scope: "base_model",
    evidence_source: "independent_eval",
    source_name: "Independent local-model leaderboard",
    source_url: "https://huggingface.co/spaces/OpenEvals/local-llm-leaderboard",
    snapshot_date: row.snapshot_date,
  };
}

export function buildCatalogueModels(
  variants: RawVariant[],
  benchmarkRows: RawBenchmarkRow[],
  openEvalRows: RawOpenEvalRow[],
  benchmarkTableAvailable = true,
): CatalogueModel[] {
  const benchmarks = benchmarkRows.map(normaliseBenchmarkRow);
  const benchmarkByVariant = new Map<string, ReturnType<typeof normaliseBenchmarkRow>>();
  for (const row of benchmarks) {
    const previous = benchmarkByVariant.get(row.model_variant_id);
    if (!previous) {
      benchmarkByVariant.set(row.model_variant_id, row);
      continue;
    }
    const rowScore = finiteNumber(row.combined_score);
    const previousScore = finiteNumber(previous.combined_score);
    const hasBetterScore = rowScore !== null && (previousScore === null || rowScore > previousScore);
    const hasNewerSnapshot = rowScore === previousScore && row.snapshot_date > previous.snapshot_date;
    // Missing is never a better score, regardless of the comparator direction.
    if (hasBetterScore || hasNewerSnapshot) benchmarkByVariant.set(row.model_variant_id, row);
  }
  const openEvals = openEvalRows.map(normaliseOpenEvalRow);

  return variants.map((variant) => {
    const base = normaliseVariant(variant);
    let bench: ScoreDisplay | null = benchmarkByVariant.get(variant.id) ?? null;
    if (!bench && (!benchmarkTableAvailable || benchmarkRows.length === 0)) {
      const match = matchOpenEval(variant, openEvals);
      bench = match ? benchFromOpenEval(match) : null;
    }
    const combined = bench?.combined_score !== null && bench?.combined_score !== undefined
      ? { score: bench.combined_score, count: bench.eval_count }
      : null;
    return { ...base, bench, combined };
  }).sort((a, b) => compareCatalogueModels(a, b, "score"));
}

function openEvalDetail(row: OpenEvalDisplay): number {
  return [row.aime2026_score, row.gpqa_score, row.gsm8k_score, row.hle_score, row.mmlu_pro_score,
    row.swe_pro_score, row.swe_verified_score, row.terminal_bench_score, row.livecodebench_score]
    .filter((value) => value !== null).length;
}

export function normaliseOpenEvals(rows: RawOpenEvalRow[]): OpenEvalDisplay[] {
  // The table can hold an old placeholder row and a full row for one model.
  // Keep the row that reports the most benchmarks, then the newest.
  const best = new Map<string, OpenEvalDisplay>();
  for (const row of rows.map(normaliseOpenEvalRow)) {
    const previous = best.get(row.model_name);
    const difference = previous ? openEvalDetail(row) - openEvalDetail(previous) : 1;
    if (difference > 0 || (difference === 0 && row.snapshot_date > previous!.snapshot_date)) best.set(row.model_name, row);
  }
  return [...best.values()]
    .filter((row) => row.aggregate_score !== null && row.coverage_count >= 4)
    .sort((a, b) => compareNullableNumbers(a.aggregate_score, b.aggregate_score)
      || b.coverage_count - a.coverage_count
      || a.model_name.localeCompare(b.model_name))
    .slice(0, 30);
}

export interface CatalogueFilters {
  search?: string;
  family?: string;
  quant?: string;
}

function searchText(model: CatalogueModel): string {
  return [
    model.display_name,
    model.model_family,
    model.quant_format,
    model.recommended_engine_slug ?? "",
    model.hf_repo ?? "",
  ].join(" ").toLowerCase();
}

export function filterCatalogueModels(models: CatalogueModel[], filters: CatalogueFilters = {}): CatalogueModel[] {
  const query = (filters.search ?? "").trim().toLowerCase();
  const family = filters.family ?? "all";
  const quant = filters.quant ?? "all";
  return models.filter((model) => {
    const matchesSearch = !query || searchText(model).includes(query);
    const matchesFamily = family === "all" || model.model_family === family;
    const matchesQuant = quant === "all" || quantGroup(model.quant_format) === quant;
    return matchesSearch && matchesFamily && matchesQuant;
  });
}

export function compareCatalogueModels(a: CatalogueModel, b: CatalogueModel, mode: ModelSortMode = "score"): number {
  let result = 0;
  if (mode === "score" || mode === "score_asc") {
    result = compareNullableNumbers(a.bench?.combined_score, b.bench?.combined_score, mode === "score_asc" ? "asc" : "desc");
  } else if (mode === "size_desc" || mode === "size_asc") {
    result = compareNullableNumbers(a.weight_size_gib, b.weight_size_gib, mode === "size_asc" ? "asc" : "desc");
  } else {
    result = compareNullableNumbers(a.max_context, b.max_context, mode === "ctx_asc" ? "asc" : "desc");
  }
  if (result !== 0) return result;
  const params = compareNullableNumbers(a.total_params_b, b.total_params_b, "desc");
  return params || a.display_name.localeCompare(b.display_name) || a.id.localeCompare(b.id);
}

export function sortCatalogueModels(models: CatalogueModel[], mode: ModelSortMode = "score", grouped = false): CatalogueModel[] {
  return models.slice().sort((a, b) => {
    if (grouped) {
      const family = a.model_family.localeCompare(b.model_family);
      if (family !== 0) return family;
      const quant = quantRank(b.quant_format) - quantRank(a.quant_format);
      if (quant !== 0) return quant;
    }
    return compareCatalogueModels(a, b, mode);
  });
}

export function modelFamilies(models: CatalogueModel[]): string[] {
  return [...new Set(models.map((model) => model.model_family))].sort((a, b) => a.localeCompare(b));
}

export function formatSize(value: unknown): string {
  const number = positiveNumber(value);
  return number === null ? "—" : `${number.toFixed(1)} GiB`;
}

export function formatContext(value: unknown): string {
  const number = positiveNumber(value);
  if (number === null) return "—";
  return number >= 1_000_000 ? `${(number / 1_000_000).toFixed(1)}M` : `${Math.round(number / 1024)}K`;
}

export function formatParams(model: Pick<CatalogueModel, "total_params_b" | "active_params_b" | "is_moe">): string {
  const total = positiveNumber(model.total_params_b);
  if (total === null) return "—";
  const active = positiveNumber(model.active_params_b);
  return model.is_moe && active !== null ? `${total}B (A${active}B)` : `${total}B`;
}

export interface CatalogueLoadResult {
  models: CatalogueModel[];
  openEvals: OpenEvalDisplay[];
  benchmarkTableAvailable: boolean;
}

/** Load the same complete catalogue for the HTML page and the on-demand JSON endpoint. */
export async function loadModelsCatalogue(db: D1Database): Promise<CatalogueLoadResult> {
  const variants = (await db.prepare(
    "SELECT id, model_family, display_name, total_params_b, active_params_b, is_moe, quant_format, weight_size_gib, max_context, is_abliterated, hf_repo, recommended_engine_slug, updated_at FROM model_variants WHERE weight_size_gib > 0 AND quant_format != 'candidate' ORDER BY updated_at DESC, total_params_b DESC",
  ).all<RawVariant>()).results;

  let benchmarkRows: RawBenchmarkRow[] = [];
  let benchmarkTableAvailable = false;
  try {
    // model_benchmark_scores is optional on older databases. Do not use a
    // COALESCE score here: null must remain distinguishable from a real zero.
    benchmarkRows = (await db.prepare(
      "SELECT id, model_variant_id, model_family, quant_format, score_scope, evidence_source, source_name, source_url, combined_score, swe_verified, terminal_bench, gpqa_diamond, mmlu_pro, aime, hle, livecodebench, eval_count, snapshot_date FROM model_benchmark_scores ORDER BY snapshot_date DESC",
    ).all<RawBenchmarkRow>()).results;
    benchmarkTableAvailable = true;
  } catch { /* The leaderboard fallback is used when this table is absent. */ }

  let openEvalRows: RawOpenEvalRow[] = [];
  try {
    // openevals_leaderboard is also optional. Its legacy writer may have
    // stored null as zero; readScore shows those as not reported.
    openEvalRows = (await db.prepare(
      "SELECT model_id, model_name, parameters_billions, aggregate_score, aime2026_score, gpqa_score, gsm8k_score, hle_score, mmlu_pro_score, swe_pro_score, swe_verified_score, terminal_bench_score, coverage_count, snapshot_date FROM openevals_leaderboard ORDER BY coverage_count DESC, snapshot_date DESC",
    ).all<RawOpenEvalRow>()).results;
  } catch { /* Older databases simply have no independent leaderboard rows. */ }

  return {
    models: buildCatalogueModels(variants, benchmarkRows, openEvalRows, benchmarkTableAvailable),
    openEvals: normaliseOpenEvals(openEvalRows),
    benchmarkTableAvailable,
  };
}
