/**
 * Deterministic local-inference fit and throughput estimates.
 *
 * This module intentionally has no LLM or network dependency.  Database rows
 * use the migration's snake_case names; the camelCase aliases make the pure
 * function useful to callers that already have structured objects.
 *
 * The KV calculation is a scale heuristic, not a substitute for a model's
 * layer/head configuration.  It uses the dense-transformer approximation
 * 196608 * sqrt(total_params_b) FP16 bytes per token and scales that value by
 * the requested KV quantisation.  The result is labelled as an estimate in the
 * returned packet; verified_benchmarks remains the source of measured truth.
 */

export type FitClass = "full_vram" | "moe_ram_offload" | "too_large";
export type KvQuant = "fp16" | "q8" | "fp8";
export type TpsRange = [number, number];
export type RecommendationSupportState = "verified" | "documented_fallback" | "experimental" | "unknown";

export interface HardwareRecipe {
  engineSlug: string;
  engineName: string;
  backend: string;
  osFamily: string;
  osLabel: string;
  osKnown: boolean;
  contextTokens: number;
  minVersion: string | null;
  installHint: string | null;
  command: string;
  launchTemplate: string;
  notes: string | null;
  state: RecommendationSupportState;
  label: string;
  conditional: boolean;
}

export interface HardwareLike {
  id?: string;
  slug?: string;
  name?: string;
  vendor?: string;
  arch?: string;
  vramGib?: number;
  vramGiB?: number;
  vram_gib?: number;
  bandwidthGbps?: number;
  bandwidthGBps?: number;
  bandwidth_gbps?: number;
  fp16Tflops?: number;
  fp16_tflops?: number;
  tdpWatts?: number;
  tdp_watts?: number;
  supportsCuda13?: number | boolean;
  supports_cuda13?: number | boolean;
  supportsFp8?: number | boolean;
  supports_fp8?: number | boolean;
  notes?: string | null;
  [key: string]: unknown;
}

export interface ModelVariantLike {
  id?: string;
  modelFamily?: string;
  model_family?: string;
  displayName?: string;
  display_name?: string;
  totalParamsB?: number;
  total_params_b?: number;
  activeParamsB?: number;
  active_params_b?: number;
  isMoe?: number | boolean;
  is_moe?: number | boolean;
  quantFormat?: string;
  quant_format?: string;
  weightSizeGib?: number;
  weightSizeGiB?: number;
  weight_size_gib?: number;
  maxContext?: number;
  maxContextTokens?: number;
  max_context?: number;
  isAbliterated?: number | boolean;
  is_abliterated?: number | boolean;
  tagsJson?: string;
  tags_json?: string;
  licence?: string | null;
  hfRepo?: string;
  hf_repo?: string;
  hfRevision?: string;
  hf_revision?: string;
  recommendedEngineSlug?: string;
  recommended_engine_slug?: string;
  sourceHash?: string;
  source_hash?: string;
  [key: string]: unknown;
}

export interface EstimateOptions {
  systemRamGib?: number;
  ramBandwidthGbps?: number;
  contextTokens?: number;
  kvQuant?: KvQuant;
}

export interface FitAndSpeedEstimate {
  fit: FitClass;
  fitClass: FitClass;
  classification: FitClass;
  contextTokens: number;
  kvQuant: KvQuant;
  kvCacheGib: number;
  /** Alias retained for callers that spell the unit GiB. */
  kvCacheGiB: number;
  weightSizeGib: number;
  vramRequiredGib: number;
  vramUsedGib: number;
  ramRequiredGib: number;
  estimatedVramGib: number;
  moeOffloadGib: number;
  effectiveBandwidthGbps: number;
  decodeTpsRange: TpsRange;
  prefillTpsRange: TpsRange | null;
  warnings: string[];
  compatibilityWarnings: string[];
  architecture: string;
  isMoe: boolean;
}

export interface HardwareQuery {
  vramGib: number;
  systemRamGib?: number;
  arch?: string;
  includeAbliterated?: boolean;
  onlyAbliterated?: boolean;
  minContext?: number;
  limit?: number;
  /** Optional context override for a recommendation packet. */
  contextTokens?: number;
  kvQuant?: KvQuant;
}

export interface MeasuredBenchmark {
  id?: string;
  hardware_slug?: string;
  engine_slug?: string;
  model_variant_id?: string;
  context_tokens?: number;
  prefill_tps?: number | null;
  decode_tps?: number | null;
  vram_used_gib?: number | null;
  ram_used_gib?: number | null;
  source_label?: string;
  measured_at?: string;
  [key: string]: unknown;
}

export interface HardwareRecommendation {
  rank: number;
  score: number;
  modelVariantId: string;
  modelFamily: string;
  displayName: string;
  quantFormat: string;
  totalParamsB: number;
  activeParamsB: number;
  weightSizeGib: number;
  maxContext: number;
  isMoe: boolean;
  isAbliterated: boolean;
  tags: string[];
  engineSlug: string | null;
  engine: Record<string, unknown> | null;
  fit: FitClass;
  kvCacheGib: number;
  vramRequiredGib: number;
  ramRequiredGib: number;
  decodeTpsRange: TpsRange;
  prefillTpsRange: TpsRange | null;
  warnings: string[];
  contextTokens: number;
  estimate: FitAndSpeedEstimate;
  measuredBenchmark: MeasuredBenchmark | null;
  measuredBenchmarks: MeasuredBenchmark[];
  /** Raw rows are included for Ask TRACE's structured response adapters. */
  measured: MeasuredBenchmark | null;
  benchmarks: MeasuredBenchmark[];
  measuredDecodeTps: number | null;
  measuredPrefillTps: number | null;
  /** Additive compatibility projection; historical callers may omit it. */
  state?: RecommendationSupportState;
  compatibilityState?: RecommendationSupportState;
  stateLabel?: string;
  recipe?: HardwareRecipe | null;
  launchRecipe?: HardwareRecipe | null;
  conditional?: boolean;
  mainPick?: boolean;
  requiredSystemRamGib?: number;
  conditionalMessage?: string;
  decodeTpsSource?: "measured" | "estimated";
  compatibilityRoute?: Record<string, unknown> | null;
  variant: ModelVariantLike;
  model: ModelVariantLike;
}

export interface HardwareRecommendationPacket {
  schema: "trace-engram-recommendation-v1";
  query: HardwareQuery;
  hardware: HardwareLike;
  recommendations: HardwareRecommendation[];
  items: HardwareRecommendation[];
  results: HardwareRecommendation[];
  count: number;
  warnings: string[];
  methodology: string;
}

const GIB = 1024 ** 3;
const DEFAULT_SYSTEM_RAM_GIB = 32;
const DEFAULT_RAM_BANDWIDTH_GBPS = 25.6;
const SYSTEM_RAM_RESERVE_GIB = 4;
const VRAM_RESERVE_GIB = 0.5;

function finiteNumber(value: unknown, fallback = 0): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value.trim().replace(/,/g, ""));
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

const FIELD_ALIASES: Record<string, string[]> = {
  vramGib: ["vramGiB", "vram_gib", "vramGB"],
  bandwidthGbps: ["bandwidthGBps", "bandwidth_gbps", "bandwidthGBs"],
  fp16Tflops: ["fp16TFLOPS", "fp16_tflops"],
  totalParamsB: ["totalParamsBillions", "total_params_b", "totalParametersB"],
  activeParamsB: ["activeParamsBillions", "active_params_b", "activeParametersB"],
  weightSizeGib: ["weightSizeGiB", "weight_size_gib", "weightSizeGB"],
  maxContext: ["maxContextTokens", "max_context", "contextWindow"],
  isMoe: ["is_moe", "moe"],
  isAbliterated: ["is_abliterated", "abliterated"],
  recommendedEngineSlug: ["recommended_engine_slug", "engine_slug"],
};

function field(record: Record<string, unknown>, camel: string, snake: string): unknown {
  for (const key of [camel, snake, ...(FIELD_ALIASES[camel] ?? [])]) {
    if (record[key] !== undefined && record[key] !== null) return record[key];
  }
  return undefined;
}

function numberField(record: Record<string, unknown>, camel: string, snake: string, fallback = 0): number {
  return finiteNumber(field(record, camel, snake), fallback);
}

function textField(record: Record<string, unknown>, camel: string, snake: string, fallback = ""): string {
  const value = field(record, camel, snake);
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

function booleanField(record: Record<string, unknown>, camel: string, snake: string): boolean {
  const value = field(record, camel, snake);
  return value === true || value === 1 || value === "1" || value === "true";
}

function positiveInteger(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

function round(value: number, digits = 3): number {
  const factor = 10 ** digits;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

function range(value: number, lowFactor: number, highFactor: number): TpsRange {
  if (!Number.isFinite(value) || value <= 0) return [0, 0];
  const min = round(value * lowFactor, 2);
  const max = round(value * highFactor, 2);
  return [min, max];
}

function parseTags(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((tag): tag is string => typeof tag === "string");
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      if (Array.isArray(parsed)) return parsed.filter((tag): tag is string => typeof tag === "string");
    } catch {
      return value.split(",").map((tag) => tag.trim()).filter(Boolean);
    }
  }
  return [];
}

function architectureFamily(arch: string): "pascal" | "volta" | "ampere" | "ada" | "rdna" | "apple" | "cpu" | "unknown" {
  const normalized = arch.toLowerCase();
  if (normalized === "sm_60" || normalized === "sm_61") return "pascal";
  if (normalized === "sm_70" || normalized === "sm_75") return "volta";
  if (/^sm_8[0-7]/.test(normalized)) return "ampere";
  if (/^sm_8[9]|^sm_9[0-9]/.test(normalized)) return "ada";
  if (normalized.startsWith("gfx")) return "rdna";
  if (normalized.startsWith("apple")) return "apple";
  if (normalized === "cpu" || normalized.startsWith("x86") || normalized.startsWith("arm")) return "cpu";
  return "unknown";
}

/** Return the deterministic KV-cache estimate in GiB. */
export function estimateKvCacheGib(totalParamsB: number, contextTokens: number, kvQuant: KvQuant = "fp16"): number {
  const params = Math.max(0, finiteNumber(totalParamsB));
  const context = Math.max(0, Math.floor(finiteNumber(contextTokens)));
  const bytesPerElement = kvQuant === "fp16" ? 2 : 1;
  const fp16BytesPerToken = 196608 * Math.sqrt(params);
  return context * fp16BytesPerToken * (bytesPerElement / 2) / GIB;
}

function compatibilityWarnings(hardware: HardwareLike, variant: ModelVariantLike, arch: string): string[] {
  const warnings: string[] = [];
  const family = architectureFamily(arch);
  const quant = textField(variant, "quantFormat", "quant_format").toUpperCase();
  const supportsFp8 = booleanField(hardware, "supportsFp8", "supports_fp8");
  if ((quant === "FP8" || quant === "NVFP4") && !supportsFp8) {
    warnings.push(`${arch}: ${quant} weights require explicit FP8/NVFP4 engine and hardware support; the profile does not confirm FP8 support.`);
  }
  if (family === "pascal") {
    warnings.push(`${arch} (Pascal): use CUDA 12; FP16 prefill is slow and CUDA 13 is not a supported target.`);
  } else if (family === "volta") {
    warnings.push(`${arch} (Volta): use CUDA 12 and verify engine support; FP16 prefill is slower than Ampere/Ada.`);
  }
  if (arch.toLowerCase() === "gfx906") {
    warnings.push("gfx906: use a Vulkan/HIP-capable engine path and verify ROCm support before recommending it.");
  }
  if (arch.toLowerCase() === "gfx1201") {
    warnings.push("gfx1201: ROCm, Radiance and Strata are supported targets; confirm the selected engine backend.");
  }
  const engineSlug = textField(variant, "recommendedEngineSlug", "recommended_engine_slug").toLowerCase();
  if ((engineSlug === "radiance" || engineSlug === "strata") && !arch.toLowerCase().startsWith("gfx") && family !== "apple") {
    warnings.push(`${engineSlug}: verify a supported backend for ${arch || "this architecture"}.`);
  }
  if (engineSlug === "vllm" && arch.toLowerCase().startsWith("gfx")) {
    warnings.push("vLLM: verify the installed ROCm build and supported gfx architecture.");
  }
  return warnings;
}

/**
 * Estimate weights + KV fit, bandwidth-bound decode and compute-bound prefill.
 * Prefill is derived from FP16 compute (roughly 2 FLOPs per active parameter
 * per token, scaled by a conservative architecture utilisation factor).  When
 * the hardware profile has no FP16 compute figure, prefill is null rather than
 * a bandwidth-derived guess.  MoE RAM offload is considered only for MoE
 * variants and only when the requested spill fits after a fixed system-RAM
 * reserve.
 */
export function estimateFitAndSpeed(
  hardware: HardwareLike,
  variant: ModelVariantLike,
  options: EstimateOptions = {},
): FitAndSpeedEstimate {
  const hardwareRecord = hardware as Record<string, unknown>;
  const variantRecord = variant as Record<string, unknown>;
  const arch = textField(hardwareRecord, "arch", "arch", "unknown").toLowerCase();
  const vramGib = Math.max(0, numberField(hardwareRecord, "vramGib", "vram_gib"));
  const bandwidthGbps = Math.max(0.001, numberField(hardwareRecord, "bandwidthGbps", "bandwidth_gbps", 100));
  const totalParamsB = Math.max(0.001, numberField(variantRecord, "totalParamsB", "total_params_b"));
  const activeParamsB = Math.max(0.001, numberField(variantRecord, "activeParamsB", "active_params_b", totalParamsB));
  const weightSizeGib = Math.max(0, numberField(variantRecord, "weightSizeGib", "weight_size_gib"));
  const isMoe = booleanField(variantRecord, "isMoe", "is_moe") || activeParamsB < totalParamsB * 0.95;
  const maxContext = positiveInteger(numberField(variantRecord, "maxContext", "max_context", 4096), 4096);
  const contextTokens = positiveInteger(options.contextTokens ?? maxContext, maxContext);
  const kvQuant = options.kvQuant ?? "fp16";
  const kvCacheGib = estimateKvCacheGib(totalParamsB, contextTokens, kvQuant);
  const totalRequiredGib = weightSizeGib + kvCacheGib;
  const usableVramGib = Math.max(0, vramGib - VRAM_RESERVE_GIB);
  const systemRamGib = Math.max(0, options.systemRamGib ?? DEFAULT_SYSTEM_RAM_GIB);
  const ramBandwidthGbps = Math.max(0.001, options.ramBandwidthGbps ?? DEFAULT_RAM_BANDWIDTH_GBPS);
  const availableRamGib = Math.max(0, systemRamGib - SYSTEM_RAM_RESERVE_GIB);

  let fit: FitClass;
  let ramRequiredGib = 0;
  if (totalRequiredGib <= usableVramGib) {
    fit = "full_vram";
  } else {
    const spillGib = totalRequiredGib - usableVramGib;
    if (isMoe && spillGib <= availableRamGib) {
      fit = "moe_ram_offload";
      ramRequiredGib = spillGib;
    } else {
      fit = "too_large";
    }
  }

  const offloadFraction = fit === "moe_ram_offload" && totalRequiredGib > 0
    ? Math.min(1, ramRequiredGib / totalRequiredGib)
    : 0;
  const effectiveBandwidthGbps = bandwidthGbps * (1 - offloadFraction) + ramBandwidthGbps * offloadFraction;
  const family = architectureFamily(arch);
  const decodeArchitectureFactor = family === "pascal" ? 0.52
    : family === "volta" ? 0.62
      : family === "ampere" ? 0.76
        : family === "ada" ? 0.82
          : family === "rdna" ? 0.70
            : family === "apple" ? 0.76
              : family === "cpu" ? 0.30 : 0.62;
  const prefillArchitectureFactor = family === "pascal" ? 0.16
    : family === "volta" ? 0.30
      : family === "ampere" ? 0.72
        : family === "ada" ? 0.90
          : family === "rdna" ? 0.62
            : family === "apple" ? 0.72
              : family === "cpu" ? 0.12 : 0.48;
  const offloadPenalty = fit === "moe_ram_offload" ? 0.62 : 1;
  const theoreticalDecode = effectiveBandwidthGbps / activeParamsB;
  const decodeBase = theoreticalDecode * decodeArchitectureFactor * offloadPenalty;
  const fp16Tflops = Math.max(0, numberField(hardwareRecord, "fp16Tflops", "fp16_tflops"));
  const hasCompute = fp16Tflops > 0;
  let prefillBase: number | null = null;
  if (hasCompute) {
    // FP16 FLOPs per token are about 2 x active parameters:
    // TFLOP/s * 1e12 / (2 * activeParamsB * 1e9) = TFLOP/s * 500 / activeParamsB.
    prefillBase = (fp16Tflops * 500 / activeParamsB) * prefillArchitectureFactor * offloadPenalty;
    if (family === "cpu") {
      // CPUs remain bandwidth/throughput-limited even when a nominal FLOPs
      // figure is present; keep them slow instead of applying datacentre GPU
      // compute scaling.
      prefillBase = Math.min(prefillBase, theoreticalDecode * prefillArchitectureFactor * offloadPenalty);
    }
  }

  const warnings = compatibilityWarnings(hardware, variant, arch);
  if (fit === "moe_ram_offload") {
    warnings.push(`MoE expert/offload path: approximately ${round(ramRequiredGib)} GiB will spill to system RAM; throughput is bandwidth blended and slower than full VRAM.`);
  }
  if (fit === "too_large") {
    warnings.push(`Model weights plus KV need approximately ${round(totalRequiredGib)} GiB, exceeding usable VRAM${isMoe ? " and the available system-RAM offload budget" : ""}.`);
  }

  return {
    fit,
    fitClass: fit,
    classification: fit,
    contextTokens,
    kvQuant,
    kvCacheGib: round(kvCacheGib),
    kvCacheGiB: round(kvCacheGib),
    weightSizeGib: round(weightSizeGib),
    vramRequiredGib: round(totalRequiredGib),
    vramUsedGib: round(Math.min(totalRequiredGib, vramGib)),
    ramRequiredGib: round(ramRequiredGib),
    estimatedVramGib: round(Math.min(totalRequiredGib, vramGib)),
    moeOffloadGib: round(ramRequiredGib),
    effectiveBandwidthGbps: round(effectiveBandwidthGbps),
    decodeTpsRange: fit === "too_large" ? [0, 0] : range(decodeBase, 0.65, 0.90),
    prefillTpsRange: prefillBase === null
      ? null
      : fit === "too_large" ? [0, 0] : range(prefillBase, 0.35, 0.85),
    warnings,
    compatibilityWarnings: warnings.filter((warning) => !warning.startsWith("MoE") && !warning.startsWith("Model weights")),
    architecture: arch,
    isMoe,
  };
}

function rows<T>(result: { results: T[] }): T[] {
  return result.results;
}

async function readRows<T extends Record<string, unknown>>(db: D1Database, sql: string): Promise<T[]> {
  return rows(await db.prepare(sql).all<T>());
}

function syntheticBandwidth(arch: string, vramGib: number): number {
  const normalized = arch.toLowerCase();
  if (normalized === "sm_60" || normalized === "sm_61") return 250;
  if (normalized === "sm_70") return 720;
  if (normalized === "sm_86") return 360;
  if (normalized === "sm_89") return 576;
  if (normalized === "gfx1201") return 600;
  if (normalized === "gfx1100") return 384;
  if (normalized.startsWith("apple")) return 400;
  return Math.max(50, vramGib * 30);
}

function benchmarkFor(
  benchmarks: MeasuredBenchmark[],
  hardwareSlug: string,
  variantId: string,
  engineSlug: string | null,
): MeasuredBenchmark[] {
  return benchmarks
    .filter((benchmark) => benchmark.hardware_slug === hardwareSlug
      && benchmark.model_variant_id === variantId
      && (!engineSlug || benchmark.engine_slug === engineSlug))
    .sort((left, right) => {
      const context = Number(right.context_tokens ?? 0) - Number(left.context_tokens ?? 0);
      return context || String(right.measured_at ?? "").localeCompare(String(left.measured_at ?? ""));
    });
}

/**
 * Build a ranked Ask TRACE packet from D1 catalogue rows.  Measured rows are
 * attached verbatim; all other speed/VRAM fields come from the pure estimator.
 */
export async function recommendForHardware(
  db: D1Database,
  query: HardwareQuery,
): Promise<HardwareRecommendationPacket> {
  if (!Number.isFinite(query.vramGib) || query.vramGib <= 0) {
    throw new Error("vramGib must be a positive finite number");
  }
  if (query.limit !== undefined && (!Number.isFinite(query.limit) || query.limit < 1)) {
    throw new Error("limit must be a positive finite number");
  }
  const limit = query.limit === undefined ? 20 : Math.max(1, Math.min(100, Math.floor(query.limit)));
  const [variantRows, engineRows, hardwareRows, benchmarkRows] = await Promise.all([
    readRows<ModelVariantLike>(db, "SELECT * FROM model_variants"),
    readRows<Record<string, unknown>>(db, "SELECT * FROM inference_engines"),
    readRows<HardwareLike>(db, "SELECT * FROM hardware_profiles"),
    readRows<MeasuredBenchmark>(db, "SELECT * FROM verified_benchmarks"),
  ]);
  const engines = new Map<string, Record<string, unknown>>();
  for (const engine of engineRows) {
    const slug = textField(engine, "slug", "slug");
    if (slug) engines.set(slug, engine);
  }

  let selectedHardware: HardwareLike | undefined;
  if (query.arch) {
    const requestedArch = query.arch.toLowerCase();
    selectedHardware = hardwareRows.find((profile) =>
      textField(profile, "arch", "arch").toLowerCase() === requestedArch
      || textField(profile, "slug", "slug").toLowerCase() === requestedArch);
  } else {
    selectedHardware = hardwareRows.reduce<HardwareLike | undefined>((best, profile) => {
      const distance = Math.abs(numberField(profile, "vramGib", "vram_gib") - query.vramGib);
      if (!best) return profile;
      const bestDistance = Math.abs(numberField(best, "vramGib", "vram_gib") - query.vramGib);
      return distance < bestDistance ? profile : best;
    }, undefined);
  }
  let hardware: HardwareLike = selectedHardware ?? {};
  const arch = query.arch ?? textField(hardware, "arch", "arch", "unknown");
  const hardwareSlug = textField(hardware, "slug", "slug", "custom");
  hardware = {
    ...hardware,
    slug: hardwareSlug,
    arch,
    vramGib: query.vramGib,
    vram_gib: query.vramGib,
    bandwidthGbps: numberField(hardware, "bandwidthGbps", "bandwidth_gbps", syntheticBandwidth(arch, query.vramGib)),
    bandwidth_gbps: numberField(hardware, "bandwidthGbps", "bandwidth_gbps", syntheticBandwidth(arch, query.vramGib)),
  };

  const onlyAbliterated = query.onlyAbliterated === true;
  const includeAbliterated = query.includeAbliterated === true;
  const minContext = Math.max(0, Math.floor(query.minContext ?? 0));
  const candidates = variantRows.filter((variant) => {
    const abliterated = booleanField(variant, "isAbliterated", "is_abliterated")
      || parseTags(field(variant, "tagsJson", "tags_json")).some((tag) => tag.toLowerCase() === "abliterated");
    if (onlyAbliterated ? !abliterated : !includeAbliterated && abliterated) return false;
    return numberField(variant, "maxContext", "max_context") >= minContext;
  });

  const recommendations: HardwareRecommendation[] = [];
  for (const variant of candidates) {
    const variantId = textField(variant, "id", "id");
    if (!variantId) continue;
    const engineSlug = textField(variant, "recommendedEngineSlug", "recommended_engine_slug") || null;
    const measuredBenchmarks = benchmarkFor(benchmarkRows, hardwareSlug, variantId, engineSlug);
    const measuredBenchmark = measuredBenchmarks[0] ?? null;
    const contextTokens = query.contextTokens
      ?? (measuredBenchmark ? Number(measuredBenchmark.context_tokens) : undefined)
      ?? Math.min(4096, positiveInteger(numberField(variant, "maxContext", "max_context", 4096), 4096));
    const estimate = estimateFitAndSpeed(hardware, variant, {
      systemRamGib: query.systemRamGib,
      contextTokens,
      kvQuant: query.kvQuant,
    });
    if (estimate.fit === "too_large") continue;
    const engine = engineSlug ? engines.get(engineSlug) ?? null : null;
    const decodeMax = estimate.decodeTpsRange[1];
    const score = (estimate.fit === "full_vram" ? 1000 : 500)
      + (measuredBenchmark ? 250 : 0) + decodeMax * 2
      + Math.min(100, estimate.contextTokens / 1000) - estimate.weightSizeGib;
    const tags = parseTags(field(variant, "tagsJson", "tags_json"));
    recommendations.push({
      rank: 0,
      score: round(score),
      modelVariantId: variantId,
      modelFamily: textField(variant, "modelFamily", "model_family"),
      displayName: textField(variant, "displayName", "display_name", variantId),
      quantFormat: textField(variant, "quantFormat", "quant_format"),
      totalParamsB: numberField(variant, "totalParamsB", "total_params_b"),
      activeParamsB: numberField(variant, "activeParamsB", "active_params_b"),
      weightSizeGib: estimate.weightSizeGib,
      maxContext: positiveInteger(numberField(variant, "maxContext", "max_context"), 0),
      isMoe: estimate.isMoe,
      isAbliterated: booleanField(variant, "isAbliterated", "is_abliterated") || tags.some((tag) => tag.toLowerCase() === "abliterated"),
      tags,
      engineSlug,
      engine,
      fit: estimate.fit,
      kvCacheGib: estimate.kvCacheGib,
      vramRequiredGib: estimate.vramRequiredGib,
      ramRequiredGib: estimate.ramRequiredGib,
      decodeTpsRange: estimate.decodeTpsRange,
      prefillTpsRange: estimate.prefillTpsRange,
      warnings: estimate.warnings,
      contextTokens: estimate.contextTokens,
      estimate,
      measuredBenchmark,
      measuredBenchmarks,
      measured: measuredBenchmark,
      benchmarks: measuredBenchmarks,
      measuredDecodeTps: measuredBenchmark?.decode_tps ?? null,
      measuredPrefillTps: measuredBenchmark?.prefill_tps ?? null,
      variant,
      model: variant,
    });
  }
  recommendations.sort((left, right) => right.score - left.score
    || left.weightSizeGib - right.weightSizeGib
    || left.modelVariantId.localeCompare(right.modelVariantId));
  const ranked = recommendations.slice(0, limit).map((recommendation, index) => ({ ...recommendation, rank: index + 1 }));
  const warnings: string[] = [];
  if (!hardwareRows.length) warnings.push("No hardware_profiles row matched; a synthetic bandwidth profile was used.");
  if (query.arch && !hardwareRows.some((profile) => textField(profile, "arch", "arch").toLowerCase() === query.arch?.toLowerCase())) {
    warnings.push(`No hardware_profiles row matched arch ${query.arch}; estimates use the requested architecture.`);
  }
  return {
    schema: "trace-engram-recommendation-v1",
    query,
    hardware,
    recommendations: ranked,
    items: ranked,
    results: ranked,
    count: ranked.length,
    warnings,
    methodology: "Deterministic weights+KV fit and bandwidth/architecture estimates; measured benchmarks are attached separately and are not estimates.",
  };
}
