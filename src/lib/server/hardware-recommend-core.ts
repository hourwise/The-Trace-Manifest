/**
 * TRACE Engram Matrix — pure, D1-injectable hardware recommendation core.
 *
 * The API route in `src/pages/api/hardware/recommend.ts` is a thin wrapper
 * around `recommendForRig()`.  Keeping the logic here means the route, the
 * exhaustive matrix audit script, and unit tests all execute the exact same
 * fit, pooling, topology, ranking, benchmark-join and launch-recipe code.
 *
 * All estimates are deterministic.  Measured benchmark rows are attached
 * verbatim and never replaced by estimates.
 */
import { estimateFitAndSpeed } from "./hardware-estimator.ts";
import type { FitClass, HardwareLike, ModelVariantLike, TpsRange } from "./hardware-estimator.ts";

export const MAX_GPU_SLOTS = 4;
export const DEFAULT_CONTEXT_TOKENS = 16384;
export const DEFAULT_SYSTEM_RAM_GIB = 32;
export const DEFAULT_RAM_BANDWIDTH_GBPS = 85;

export type GpuTopology = "single" | "same_vendor_identical" | "same_vendor_mixed" | "cross_vendor_mixed";
export type MultiGpuMode = "pooled" | "dedicated";
export type SupportedFit = FitClass | "nvme_3tier_offload";

export interface GpuSlot {
  slotIndex: number;
  slug: string;
  name: string;
  vendor: string;
  arch: string;
  vramGib: number;
  bandwidthGbps: number;
  fp16Tflops: number | null;
  supportsFp8: boolean;
  notes: string;
  devicePin: string;
}

export interface RigQueryInput {
  hardware?: string | null;
  gpus?: string | string[] | null;
  gpuCount?: number | string | null;
  multiGpuMode?: string | null;
  ram?: number | string | null;
  ramBw?: number | string | null;
  os?: string | null;
  engine?: string | null;
  workload?: string | null;
  abliterated?: boolean | number | string | null;
  context?: number | string | null;
}

export interface NormalizedRigQuery {
  requestedGpuSlugs: string[];
  multiGpuMode: MultiGpuMode;
  systemRamGib: number;
  ramBwGbps: number;
  osFamily: string;
  engineFilter: string;
  workload: string;
  onlyAbliterated: boolean;
  contextTokens: number;
  legacyGpuCountMode: boolean;
}

export interface HardwareProfileRow {
  id?: string;
  slug: string;
  name: string;
  vendor: string;
  arch: string;
  vram_gib: number;
  bandwidth_gbps: number;
  fp16_tflops?: number | null;
  tdp_watts?: number | null;
  supports_cuda13?: number | boolean;
  supports_fp8?: number | boolean;
  notes?: string | null;
  [key: string]: unknown;
}

export interface PooledMetrics {
  totalVramGib: number;
  vramWeightedBandwidthGbps: number;
  effectiveBandwidthGbps: number;
  pcieEfficiency: number;
  syncPenalty: number;
  bandwidthSpreadPct: number;
  architectureFactor: number;
}

export interface ScoreJoin {
  combinedScore: number | null;
  sweVerifiedScore: number | null;
  gpqaScore: number | null;
  openEvalsScore: number | null;
  scoreSource: string | null;
  scoreEvidenceSource: string | null;
  scoreSourceName: string | null;
  scoreScope: string | null;
}

export interface RigModelRecommendation {
  id: string;
  rank: number;
  displayName: string;
  family: string;
  releaseDate: string;
  releaseSort: number;
  quantFormat: string;
  weightSizeGib: number;
  totalParamsB: number;
  activeParamsB: number;
  quantTiers: Array<{ label: string; gib: number; status: "vram_ok" | "vram_tight" | "ram_offload" | "nvme_3tier" | "too_large" }>;
  packTier: string | null;
  isMoe: boolean;
  isAbliterated: boolean;
  recommendedEngine: string;
  fit: SupportedFit;
  vramRequiredGib: number;
  ramRequiredGib: number;
  decodeTpsRange: TpsRange;
  prefillTpsRange: TpsRange | null;
  warnings: string[];
  downloadCmd: string;
  launchCmd: string;
  launchSh: string;
  llamaSwapYaml: string;
  configJson: string;
  openEvals: Record<string, unknown> | null;
  combinedScore: number | null;
  sweVerifiedScore: number | null;
  gpqaScore: number | null;
  openEvalsScore: number | null;
  scoreSource: string | null;
  scoreEvidenceSource: string | null;
  scoreSourceName: string | null;
  scoreScope: string | null;
  rankingScore: number;
}

export interface DedicatedSlotRecommendation {
  slotIndex: number;
  hardware: GpuSlot & { vram_gib: number; bandwidth_gbps: number };
  roleLabel: string;
  port: number;
  devicePin: string;
  supportedEngineSlugs: string[];
  engineCompatible: boolean;
  topModels: RigModelRecommendation[];
}

export interface DedicatedBundle {
  launchSh: string;
  llamaSwapYaml: string;
}

export interface RigRecommendationResult {
  hardware: {
    slug: string;
    name: string;
    vendor: string;
    arch: string;
    gpuCount: number;
    totalVramGib: number;
    ramBwGbps: number;
    bandwidthGbps: number;
    effectiveBandwidthGbps: number;
    contextTokens: number;
    notes: string;
    topology: GpuTopology;
    multiGpuMode: MultiGpuMode;
  };
  topology: GpuTopology;
  multiGpuMode: MultiGpuMode;
  topologyNote: string;
  gpuSlots: GpuSlot[];
  effectiveBandwidthGbps: number;
  tensorSplit: number[];
  tensorSplitCsv: string;
  vulkanDevices: string[];
  supportedEngineSlugs: string[];
  engineCompatible: boolean;
  engineWarning: string | null;
  warnings: string[];
  dedicatedSlots: DedicatedSlotRecommendation[];
  dedicatedBundle: DedicatedBundle | null;
  localStack: {
    primaryModel: string;
    companionModels: string;
    router: { name: string; why: string };
    harness: { name: string; why: string };
    promptWarning: string;
  };
  models: RigModelRecommendation[];
  creative: Array<Record<string, unknown>>;
  compatibilityRoutes: Array<Record<string, unknown>>;
  communityBenchmarks: Array<Record<string, unknown>>;
}

export class RecommendationRequestError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "RecommendationRequestError";
    this.status = status;
  }
}

const CROSS_VENDOR_VULKAN_ENGINES = ["llama-cpp", "ik-llama-cpp", "koboldcpp", "ollama"];
const NVIDIA_CUDA_ENGINES = [
  "llama-cpp", "ik-llama-cpp", "vllm", "strata", "project-maya", "exllamav3",
  "koboldcpp", "ollama", "wici", "pulsar", "dwarfstar-4",
];
const AMD_BASE_ENGINES = ["llama-cpp", "ik-llama-cpp", "strata", "project-maya"];
const AMD_TRAILING_ENGINES = ["koboldcpp"];
const APPLE_ENGINES = ["llama-cpp", "mlx", "splash-omlx", "koboldcpp", "ollama"];
const INTEL_ENGINES = ["llama-cpp", "ik-llama-cpp", "koboldcpp", "ollama", "strata"];
const GENERIC_ENGINES = ["llama-cpp", "ik-llama-cpp", "koboldcpp", "ollama"];

const THREE_TIER_ENGINES = new Set([
  "strata", "project-maya", "basalt", "basalt-ada", "lapilli", "ninfer",
  "splash-omlx", "colibri", "moe-infinity", "wici", "pulsar", "dwarfstar-4",
]);
const VRAM_ONLY_ENGINES = new Set(["vllm", "vllm-radiance", "sglang", "exllamav3", "tensorrt-llm"]);

const ENGINE_SUPPORTED_PATTERNS: Record<string, RegExp> = {
  "project-maya": /deepseek-v4|glm-5|hy4-flash|qwen 3\.8|qwen 4|nemochonk/i,
  "maya-l": /deepseek-v4|glm-5|hy4-flash|qwen 3\.8|qwen 4|nemochonk/i,
  "strata": /qwen 3\.8|qwen 4|qwen 3\.5|qwen 3|nemochonk|deepseek-v4|deepseek v3|glm-5|glm-4\.5|minimax|mimo/i,
  "strata-exl3": /qwen 3\.8|qwen 4|qwen 3|nemochonk|glm-4\.5|glm-5/i,
  "basalt": /qwen 3\.8|qwen 4|qwen 3|deepseek-v4|glm-5/i,
  "basalt-ada": /qwen 3\.8|qwen 4|qwen 3|deepseek-v4|glm-5/i,
  "radiance": /qwen 3\.8|qwen 4|qwen 3|nemochonk|deepseek-v4|gemma 4|glm-5/i,
  "brilliance": /qwen 3\.8|qwen 4|qwen 3|deepseek-v4|gemma 4|glm-5/i,
  "vllm-radiance": /qwen 4|qwen 3\.8|qwen 3|nemochonk|gemma 4/i,
  "lapilli": /qwen 3\.8|qwen 4|qwen 3|deepseek-v4/i,
  "ninfer": /qwen 3\.8|qwen 4|qwen 3|glm-5/i,
};

const FIT_RANK: Record<SupportedFit, number> = {
  full_vram: 4,
  moe_ram_offload: 3,
  nvme_3tier_offload: 2,
  too_large: 0,
};

function finiteNumber(value: unknown, fallback = 0): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value.trim().replace(/,/g, ""));
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function clamp(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

function text(value: unknown, fallback = ""): string {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

function round(value: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

function safeJsonParseArray(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (typeof raw !== "string") return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function getInputValue(input: RigQueryInput | URLSearchParams, keys: string[]): unknown {
  if (typeof URLSearchParams !== "undefined" && input instanceof URLSearchParams) {
    for (const key of keys) {
      if (input.has(key)) return input.get(key);
    }
    return undefined;
  }
  const record = input as Record<string, unknown>;
  for (const key of keys) {
    if (record[key] !== undefined && record[key] !== null) return record[key];
  }
  return undefined;
}

/** Parse `slug`, `slug:count` and comma-separated tokens into up to 4 slots. */
export function parseGpuTokens(raw: string | string[] | null | undefined): string[] {
  if (raw === null || raw === undefined) return [];
  const source = Array.isArray(raw) ? raw.join(",") : String(raw);
  const slots: string[] = [];
  for (const part of source.split(",")) {
    const token = part.trim();
    if (!token) continue;
    let slug = token;
    let count = 1;
    const match = token.match(/^(.+?):(\d+)$/);
    if (match) {
      slug = match[1].trim();
      count = Math.max(1, Math.min(MAX_GPU_SLOTS, Number(match[2]) || 1));
    }
    if (!slug) continue;
    for (let index = 0; index < count && slots.length < MAX_GPU_SLOTS; index += 1) {
      slots.push(slug);
    }
  }
  return slots;
}

export function normalizeRigQuery(input: RigQueryInput | URLSearchParams): NormalizedRigQuery {
  const rawGpus = getInputValue(input, ["gpus", "gpu"]);
  let requestedGpuSlugs = parseGpuTokens(rawGpus as string | string[] | null | undefined);
  if (requestedGpuSlugs.length === 0) {
    const hardwareSlug = text(getInputValue(input, ["hardware", "hardwareSlug", "slug"]));
    if (!hardwareSlug) {
      throw new RecommendationRequestError("hardware or gpus parameter is required.");
    }
    const rawCount = finiteNumber(getInputValue(input, ["gpuCount", "gpu_count"]), 1);
    const count = Math.floor(clamp(rawCount, 1, MAX_GPU_SLOTS, 1));
    requestedGpuSlugs = Array.from({ length: count }, () => hardwareSlug);
  }
  const modeRaw = text(getInputValue(input, ["multiGpuMode", "multi_gpu_mode", "mode"]), "pooled").toLowerCase();
  const multiGpuMode: MultiGpuMode = modeRaw === "dedicated" ? "dedicated" : "pooled";
  const systemRamGib = Math.floor(clamp(finiteNumber(getInputValue(input, ["ram", "systemRam", "system_ram_gib"]), DEFAULT_SYSTEM_RAM_GIB), 4, 2048, DEFAULT_SYSTEM_RAM_GIB));
  const ramBwGbps = clamp(finiteNumber(getInputValue(input, ["ramBw", "ram_bw", "ramBandwidthGbps"]), DEFAULT_RAM_BANDWIDTH_GBPS), 10, 1000, DEFAULT_RAM_BANDWIDTH_GBPS);
  const osFamily = text(getInputValue(input, ["os", "osFamily"])).toLowerCase() || "linux";
  const engineFilter = text(getInputValue(input, ["engine", "engineSlug"])).toLowerCase();
  const workload = text(getInputValue(input, ["workload"]), "llm").toLowerCase();
  const abliteratedRaw = getInputValue(input, ["abliterated", "onlyAbliterated"]);
  const onlyAbliterated = abliteratedRaw === true || abliteratedRaw === 1 || abliteratedRaw === "1" || abliteratedRaw === "true";
  const contextTokens = Math.floor(clamp(finiteNumber(getInputValue(input, ["context", "contextTokens"]), DEFAULT_CONTEXT_TOKENS), 2048, 262144, DEFAULT_CONTEXT_TOKENS));
  return {
    requestedGpuSlugs,
    multiGpuMode,
    systemRamGib,
    ramBwGbps,
    osFamily,
    engineFilter,
    workload,
    onlyAbliterated,
    contextTokens,
    legacyGpuCountMode: rawGpus === undefined || rawGpus === null || String(rawGpus).trim() === "",
  };
}

export function formatVramValue(value: number): number {
  return Number.isInteger(value) ? value : round(value, 2);
}

export function classifyTopology(slots: Array<{ slug: string; vendor: string }>): GpuTopology {
  if (slots.length <= 1) return "single";
  const vendors = new Set(slots.map((slot) => slot.vendor.toLowerCase()));
  if (vendors.size > 1) return "cross_vendor_mixed";
  const slugs = new Set(slots.map((slot) => slot.slug.toLowerCase()));
  return slugs.size === 1 ? "same_vendor_identical" : "same_vendor_mixed";
}

/** Architecture throughput factor mirroring hardware-estimator.ts. */
export function architectureFactor(arch: string): number {
  const normalized = arch.toLowerCase();
  if (normalized === "sm_60" || normalized === "sm_61") return 0.52;
  if (normalized === "sm_70" || normalized === "sm_75") return 0.62;
  if (/^sm_8[0-7]/.test(normalized)) return 0.76;
  if (/^sm_8[9]|^sm_9[0-9]/.test(normalized)) return 0.82;
  if (normalized.startsWith("gfx")) return 0.70;
  if (normalized.startsWith("apple")) return 0.76;
  if (normalized === "cpu" || normalized.startsWith("x86") || normalized.startsWith("arm")) return 0.30;
  return 0.62;
}

function isAdaArch(arch: string): boolean {
  return arch.toLowerCase() === "sm_89";
}

function isAmpereArch(arch: string): boolean {
  return /^sm_8[0-7]$/.test(arch.toLowerCase());
}

function isBlackwellArch(arch: string): boolean {
  return /^sm_(?:10\d|11\d|12\d)$/.test(arch.toLowerCase());
}

function isVoltaArch(arch: string): boolean {
  return arch.toLowerCase() === "sm_70";
}

function isRdna4Arch(arch: string): boolean {
  return /^gfx120[0-9]$/.test(arch.toLowerCase());
}

/**
 * Compute realistic pooled memory bandwidth.
 *
 * Identical cards scale by PCIe multi-GPU efficiency (0.82 for 2 cards,
 * 0.72 for 3–4).  Mixed cards are VRAM-weighted and receive a synchronization
 * penalty proportional to the bandwidth spread between the unequal cards.
 */
export function computePooledMetrics(
  slots: GpuSlot[],
  topology: GpuTopology,
): PooledMetrics {
  const totalVramGib = slots.reduce((sum, slot) => sum + slot.vramGib, 0);
  const bandwidths = slots.map((slot) => slot.bandwidthGbps);
  const maxBw = Math.max(...bandwidths);
  const minBw = Math.min(...bandwidths);
  const spread = maxBw > 0 ? (maxBw - minBw) / maxBw : 0;
  const efficiency = slots.length <= 1 ? 1 : slots.length === 2 ? 0.82 : 0.72;
  const weightedBw = totalVramGib > 0
    ? slots.reduce((sum, slot) => sum + slot.vramGib * slot.bandwidthGbps, 0) / totalVramGib
    : maxBw;
  const identical = topology === "same_vendor_identical" || slots.length === 1;
  const syncPenalty = identical ? 1 : 1 - 0.15 * spread;
  const effectiveBandwidthGbps = slots.length === 1
    ? (slots[0]?.bandwidthGbps ?? 0)
    : identical
      ? (slots[0]?.bandwidthGbps ?? 0) * efficiency
      : weightedBw * efficiency * syncPenalty;
  const architectureFactorValue = totalVramGib > 0
    ? slots.reduce((sum, slot) => sum + slot.vramGib * architectureFactor(slot.arch), 0) / totalVramGib
    : architectureFactor(slots[0]?.arch ?? "unknown");
  return {
    totalVramGib: formatVramValue(totalVramGib),
    vramWeightedBandwidthGbps: round(weightedBw, 2),
    effectiveBandwidthGbps: round(effectiveBandwidthGbps, 2),
    pcieEfficiency: efficiency,
    syncPenalty: round(syncPenalty, 4),
    bandwidthSpreadPct: round(spread * 100, 2),
    architectureFactor: round(architectureFactorValue, 4),
  };
}

function findHardwareProfile(rows: HardwareProfileRow[], requestedSlug: string): HardwareProfileRow | undefined {
  const query = requestedSlug.trim().toLowerCase();
  if (!query) return undefined;
  const exact = rows.find((row) => text(row.slug).toLowerCase() === query);
  if (exact) return exact;
  const mod = rows.find((row) => text(row.slug).toLowerCase() === `${query}-mod`);
  if (mod) return mod;
  const prefixed = rows.filter((row) => text(row.slug).toLowerCase().startsWith(`${query}-`));
  if (prefixed.length === 1) return prefixed[0];
  return rows.find((row) => text(row.name).toLowerCase() === query)
    ?? rows.find((row) => text(row.name).toLowerCase().replace(/[^a-z0-9]+/g, "-") === query);
}

function slotFromRow(row: HardwareProfileRow, slotIndex: number): GpuSlot {
  const vramGib = finiteNumber(row.vram_gib ?? row.vramGib ?? row.memory_gb, 0);
  const bandwidthGbps = finiteNumber(row.bandwidth_gbps ?? row.bandwidthGbps, 0);
  return {
    slotIndex,
    slug: text(row.slug, `gpu-${slotIndex}`),
    name: text(row.name, text(row.slug, `GPU ${slotIndex}`)),
    vendor: text(row.vendor, "Unknown"),
    arch: text(row.arch, "unknown"),
    vramGib: formatVramValue(vramGib),
    bandwidthGbps: round(bandwidthGbps, 2),
    fp16Tflops: row.fp16_tflops === null || row.fp16_tflops === undefined ? null : finiteNumber(row.fp16_tflops),
    supportsFp8: Boolean(row.supports_fp8),
    notes: text(row.notes),
    devicePin: "",
  };
}

function devicePinForSlot(slot: GpuSlot, allSlots: GpuSlot[], mode: MultiGpuMode): string {
  const vendor = slot.vendor.toLowerCase();
  if (mode === "dedicated") {
    const vendorIndex = allSlots.filter((candidate) => candidate.vendor.toLowerCase() === vendor && candidate.slotIndex < slot.slotIndex).length;
    if (vendor.includes("nvidia")) return `CUDA_VISIBLE_DEVICES=${vendorIndex}`;
    if (vendor.includes("amd")) return `HIP_VISIBLE_DEVICES=${vendorIndex}`;
    return `--device Vulkan${slot.slotIndex - 1}`;
  }
  if (vendor.includes("nvidia")) return `CUDA_VISIBLE_DEVICES=${slot.slotIndex - 1}`;
  if (vendor.includes("amd")) return `HIP_VISIBLE_DEVICES=${slot.slotIndex - 1}`;
  return `--device Vulkan${slot.slotIndex - 1}`;
}

function uniqueInOrder(values: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    if (!value || seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  return result;
}

/** Strict per-topology engine compatibility classification. */
export function supportedEnginesForSlots(slots: GpuSlot[], topology: GpuTopology): string[] {
  if (slots.length === 0) return [];
  if (topology === "cross_vendor_mixed") return [...CROSS_VENDOR_VULKAN_ENGINES];
  const vendor = slots[0].vendor.toLowerCase();
  if (vendor.includes("nvidia")) {
    const engines = [...NVIDIA_CUDA_ENGINES];
    const allBlackwell = slots.every((slot) => isBlackwellArch(slot.arch));
    const allVolta = slots.every((slot) => isVoltaArch(slot.arch));
    const allAdaOrAmpere = slots.every((slot) => isAdaArch(slot.arch) || isAmpereArch(slot.arch));
    const hasAda = slots.some((slot) => isAdaArch(slot.arch));
    if (allBlackwell) engines.push("basalt", "ninfer");
    if (allVolta) engines.push("lapilli");
    if (allAdaOrAmpere && hasAda) engines.push("basalt-ada");
    return uniqueInOrder(engines);
  }
  if (vendor.includes("amd")) {
    const engines = [...AMD_BASE_ENGINES];
    if (slots.every((slot) => isRdna4Arch(slot.arch))) engines.push("radiance");
    engines.push(...AMD_TRAILING_ENGINES);
    return uniqueInOrder(engines);
  }
  if (vendor.includes("apple")) return [...APPLE_ENGINES];
  if (vendor.includes("intel")) return [...INTEL_ENGINES];
  return [...GENERIC_ENGINES];
}

function effectiveHardwareFor(
  slots: GpuSlot[],
  topology: GpuTopology,
  metrics: PooledMetrics,
): HardwareLike {
  if (slots.length === 1) {
    const slot = slots[0];
    return {
      slug: slot.slug,
      name: slot.name,
      vendor: slot.vendor,
      arch: slot.arch,
      vram_gib: slot.vramGib,
      vramGib: slot.vramGib,
      bandwidth_gbps: slot.bandwidthGbps,
      bandwidthGbps: slot.bandwidthGbps,
      fp16_tflops: slot.fp16Tflops ?? undefined,
      fp16Tflops: slot.fp16Tflops ?? undefined,
      supports_fp8: slot.supportsFp8 ? 1 : 0,
      supportsFp8: slot.supportsFp8,
      notes: slot.notes,
    };
  }
  const maxFp16 = Math.max(...slots.map((slot) => slot.fp16Tflops ?? 0), 0);
  const anyFp8 = slots.some((slot) => slot.supportsFp8);
  const highestBandwidth = [...slots].sort((a, b) => b.bandwidthGbps - a.bandwidthGbps)[0];
  return {
    slug: slots.map((slot) => slot.slug).join("+"),
    name: slots.map((slot) => slot.name).join(" + "),
    vendor: topology === "cross_vendor_mixed" ? "Mixed" : slots[0].vendor,
    arch: highestBandwidth?.arch ?? slots[0].arch,
    vram_gib: metrics.totalVramGib,
    vramGib: metrics.totalVramGib,
    bandwidth_gbps: metrics.effectiveBandwidthGbps,
    bandwidthGbps: metrics.effectiveBandwidthGbps,
    fp16_tflops: maxFp16 > 0 ? maxFp16 : undefined,
    fp16Tflops: maxFp16 > 0 ? maxFp16 : undefined,
    supports_fp8: anyFp8 ? 1 : 0,
    supportsFp8: anyFp8,
    notes: "",
  };
}

function releaseInfoFor(displayName: string, family: string, variantRecord: Record<string, unknown>): { label: string; sort: number } {
  const explicit = text(variantRecord.release_date ?? variantRecord.releaseDate);
  if (explicit) {
    const parsed = Date.parse(explicit);
    if (Number.isFinite(parsed)) {
      const date = new Date(parsed);
      const year = date.getUTCFullYear();
      const month = date.getUTCMonth() + 1;
      return { label: `${year}-${String(month).padStart(2, "0")}`, sort: year * 100 + month };
    }
  }
  const modelNameStr = `${displayName} ${family}`;
  if (/nemochonk|muse-glimmer-1\.5|deepseek-v4\.1|deepseek-v4|glm-5\.3|hy4-flash|qwen 3\.8|qwen 4|qwen3\.8|ltx-2\.3|wan 2\.2|omnivoice|pocket-?tts|parakeet v3|z-image-turbo|glm-ocr|neutrino-2|mistral 5/i.test(modelNameStr)) {
    return { label: "Late 2026", sort: 202612 };
  }
  if (/gemma 4|qwen 3\.6|qwen 3\.5|glm-5\.1|kimi k2\.5|minimax m2\.7|mimo-v2|qwen3-tts|ace-step|glm-5\.1|glm-5/i.test(modelNameStr)) {
    return { label: "Mid–Late 2026", sort: 202608 };
  }
  if (/gpt-oss|kimi k2|glm-4\.5|qwen 3|llama 4|magistral|devstral|lfm2|kokoro|orpheus|chatterbox|hunyuan3d|wan 2\.1/i.test(modelNameStr)) {
    return { label: "2025", sort: 202506 };
  }
  if (/deepseek r1|deepseek v3|phi-4|mistral small 24b|llama 3\.3|gemma 3|granite|flux\.1/i.test(modelNameStr)) {
    return { label: "Late 2024 / Early 2025", sort: 202501 };
  }
  return { label: "2024–2025", sort: 202406 };
}

function normalizeKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function matchOpenEvalsRow(
  openEvalsRows: Array<Record<string, unknown>>,
  displayName: string,
  family: string,
  totalParamsB: number,
): Record<string, unknown> | null {
  if (/\b(?:ocr|tts|whisper|parakeet|kokoro|chatterbox|pockettts|embed|rerank|flux|sdxl|wan\s*2|ltx-)\b/i.test(`${displayName} ${family}`)) return null;
  const displayKey = normalizeKey(displayName);
  const isDistill = /distill/i.test(displayName);
  return openEvalsRows.find((row) => {
    const rowName = text(row.model_name);
    if (/distill/i.test(rowName) !== isDistill) return false;
    const rowParams = finiteNumber(row.parameters_billions, 0);
    if (totalParamsB > 0 && rowParams > 0 && Math.max(totalParamsB, rowParams) / Math.min(totalParamsB, rowParams) > 1.25) return false;
    const short = normalizeKey((rowName.split("/").pop() ?? rowName).replace(/-(?:instruct|chat|it|fp8|bf16|gguf|2507|2503|0528)$/i, ""));
    return short.length >= 6 && (displayKey.includes(short) || short.includes(displayKey.replace(/(?:q[2-8]km|iq[1-4][a-z]*|fp16|fp8|nvfp4|standard|moe|dense|vlm|qat)+$/g, "")));
  }) ?? null;
}

function matchBenchmarkScore(
  scoreRows: Array<Record<string, unknown>>,
  variant: ModelVariantLike,
): Record<string, unknown> | null {
  const variantId = text(variant.id ?? variant.slug);
  const variantFamily = text(variant.model_family ?? variant.family);
  const variantDisplay = text(variant.display_name ?? variant.displayName);
  const variantQuant = text(variant.quant_format ?? variant.quantFormat).toLowerCase();
  const exact = scoreRows.filter((row) => text(row.model_variant_id) === variantId);
  if (exact.length > 0) {
    return [...exact].sort((a, b) => {
      const scopeRank = (row: Record<string, unknown>) => (text(row.score_scope) === "quant_specific" ? 1 : 0);
      return scopeRank(b) - scopeRank(a)
        || finiteNumber(b.combined_score, -1) - finiteNumber(a.combined_score, -1);
    })[0];
  }
  const familyKey = normalizeKey(variantFamily);
  const displayKey = normalizeKey(variantDisplay);
  const familyMatches = scoreRows.filter((row) => {
    const rowFamily = normalizeKey(text(row.model_family));
    if (rowFamily.length < 4) return false;
    const familyHit = rowFamily === familyKey
      || familyKey.includes(rowFamily)
      || rowFamily.includes(familyKey)
      || displayKey.includes(rowFamily);
    if (!familyHit) return false;
    const rowQuant = text(row.quant_format).toLowerCase();
    if (text(row.score_scope) === "quant_specific") {
      return rowQuant.length > 0 && rowQuant === variantQuant;
    }
    return true;
  });
  if (familyMatches.length === 0) return null;
  return [...familyMatches].sort((a, b) => {
    const quantRank = (row: Record<string, unknown>) => (text(row.quant_format).toLowerCase() === variantQuant ? 1 : 0);
    const scopeRank = (row: Record<string, unknown>) => (text(row.score_scope) === "quant_specific" ? 1 : 0);
    return scopeRank(b) - scopeRank(a)
      || quantRank(b) - quantRank(a)
      || finiteNumber(b.combined_score, -1) - finiteNumber(a.combined_score, -1);
  })[0];
}

function joinScores(
  variant: ModelVariantLike,
  scoreRows: Array<Record<string, unknown>>,
  openEvalsRows: Array<Record<string, unknown>>,
): { score: ScoreJoin; openEvals: Record<string, unknown> | null } {
  const displayName = text(variant.display_name ?? variant.displayName);
  const family = text(variant.model_family ?? variant.family);
  const totalParamsB = finiteNumber(variant.total_params_b ?? variant.totalParamsB, 0);
  const openEvals = matchOpenEvalsRow(openEvalsRows, displayName, family, totalParamsB);
  const bench = matchBenchmarkScore(scoreRows, variant);
  const openEvalsScore = openEvals ? finiteNumber(openEvals.aggregate_score ?? openEvals.combined_score, NaN) : NaN;
  const cleanOpenEvalsScore = Number.isFinite(openEvalsScore) ? openEvalsScore : null;
  if (bench) {
    const combined = finiteNumber(bench.combined_score, NaN);
    const swe = finiteNumber(bench.swe_verified, NaN);
    const gpqa = finiteNumber(bench.gpqa_diamond ?? bench.gpqa_score, NaN);
    return {
      score: {
        combinedScore: Number.isFinite(combined) ? combined : null,
        sweVerifiedScore: Number.isFinite(swe) ? swe : null,
        gpqaScore: Number.isFinite(gpqa) ? gpqa : null,
        openEvalsScore: cleanOpenEvalsScore,
        scoreSource: "model_benchmark_scores",
        scoreEvidenceSource: text(bench.evidence_source) || null,
        scoreSourceName: text(bench.source_name) || null,
        scoreScope: text(bench.score_scope) || null,
      },
      openEvals,
    };
  }
  if (openEvals) {
    const aggregate = finiteNumber(openEvals.aggregate_score, NaN);
    const swe = finiteNumber(openEvals.swe_verified_score ?? openEvals.swe_pro_score, NaN);
    const gpqa = finiteNumber(openEvals.gpqa_score ?? openEvals.gpqa_diamond, NaN);
    return {
      score: {
        combinedScore: Number.isFinite(aggregate) ? aggregate : null,
        sweVerifiedScore: Number.isFinite(swe) ? swe : null,
        gpqaScore: Number.isFinite(gpqa) ? gpqa : null,
        openEvalsScore: cleanOpenEvalsScore,
        scoreSource: "openevals_leaderboard",
        scoreEvidenceSource: "independent_eval",
        scoreSourceName: "OpenEvals Local LLM Leaderboard",
        scoreScope: "base_model",
      },
      openEvals,
    };
  }
  return {
    score: {
      combinedScore: null,
      sweVerifiedScore: null,
      gpqaScore: null,
      openEvalsScore: null,
      scoreSource: null,
      scoreEvidenceSource: null,
      scoreSourceName: null,
      scoreScope: null,
    },
    openEvals: null,
  };
}

function pickEngineForModel(
  variant: ModelVariantLike,
  fit: SupportedFit,
  engineFilter: string,
  supportedEngineSlugs: string[],
): string {
  if (engineFilter && supportedEngineSlugs.includes(engineFilter)) return engineFilter;
  const recommended = text(variant.recommended_engine_slug ?? variant.recommendedEngineSlug).toLowerCase();
  if (recommended && supportedEngineSlugs.includes(recommended)) return recommended;
  if (fit === "moe_ram_offload" || fit === "nvme_3tier_offload") {
    for (const candidate of ["ik-llama-cpp", "llama-cpp", "koboldcpp"]) {
      if (supportedEngineSlugs.includes(candidate)) return candidate;
    }
  }
  for (const candidate of ["llama-cpp", "ik-llama-cpp", "koboldcpp"]) {
    if (supportedEngineSlugs.includes(candidate)) return candidate;
  }
  return supportedEngineSlugs[0] ?? "llama-cpp";
}

interface LaunchContext {
  id: string;
  displayName: string;
  modelPath: string;
  basaltPath: string;
  ninferPath: string;
  radPath: string;
  hfRepo: string;
  quant: string;
  contextTokens: number;
  engine: string;
  fit: SupportedFit;
  slots: GpuSlot[];
  topology: GpuTopology;
  mode: MultiGpuMode;
  port: number;
  vramCsv: string;
  deviceList: string;
  slotPin: string;
  isMoe: boolean;
  highestBandwidthSlot: GpuSlot | null;
  basaltAdaPeer: boolean;
}

function basePortArgs(port: number): string {
  return `--port ${port}`;
}

function buildLaunchCommand(ctx: LaunchContext): string {
  const modelPath = ctx.modelPath;
  const contextTokens = ctx.contextTokens;
  const port = ctx.port;
  const devicePrefix = ctx.mode === "dedicated" && !ctx.slotPin.startsWith("--device") ? `${ctx.slotPin} ` : "";
  const vulkanDeviceArg = ctx.mode === "dedicated" && ctx.slotPin.startsWith("--device") ? ctx.slotPin : "";
  const multiPool = ctx.mode === "pooled" && ctx.slots.length > 1;
  const crossVendorPool = multiPool && ctx.topology === "cross_vendor_mixed";
  const multiVulkanArgs = crossVendorPool ? ` --device ${ctx.deviceList}` : "";
  const multiSplitArgs = multiPool ? ` -ts ${ctx.vramCsv}` : "";
  const dedicatedVulkanSuffix = vulkanDeviceArg ? ` ${vulkanDeviceArg}` : "";
  const moeOffloadArgs = ctx.fit === "moe_ram_offload" ? " -ot 'exps=CPU'" : "";
  const llamaBase = (binary: string) => `${binary} -m ${modelPath} -ngl 99${multiVulkanArgs}${multiSplitArgs}${dedicatedVulkanSuffix} -c ${contextTokens} -fa on --cache-type-k q8_0${moeOffloadArgs} ${basePortArgs(port)}`;
  let command: string;
  switch (ctx.engine) {
    case "llama-cpp":
    case "ik-llama-cpp":
      command = llamaBase("llama-server");
      break;
    case "koboldcpp": {
      const vulkan = crossVendorPool || (ctx.mode === "dedicated" && ctx.slotPin.startsWith("--device"));
      const deviceArgs = crossVendorPool ? ` --device ${ctx.deviceList}` : dedicatedVulkanSuffix;
      const splitArgs = multiPool ? ` -ts ${ctx.vramCsv}` : "";
      command = `koboldcpp --model ${modelPath} --contextsize ${contextTokens} --gpulayers 99${vulkan ? " --usevulkan" : ""}${deviceArgs}${splitArgs}${basePortArgs(port)}`;
      break;
    }
    case "ollama": {
      const vulkan = crossVendorPool;
      const envPrefix = ctx.mode === "dedicated" && !ctx.slotPin.startsWith("--device") ? `${ctx.slotPin} ` : "";
      command = `${envPrefix}${vulkan ? "OLLAMA_VULKAN=1 " : ""}OLLAMA_HOST=127.0.0.1:${port} ollama run ${ctx.id}`;
      break;
    }
    case "vllm": {
      const multiArgs = multiPool ? ` --tensor-parallel-size ${ctx.slots.length}` : "";
      const quantArg = /fp8|nvfp4|mxfp4/i.test(`${ctx.quant}`) ? " --quantization fp8" : "";
      command = `${devicePrefix}vllm serve ${ctx.hfRepo}${multiArgs}${quantArg} --max-model-len ${contextTokens} --gpu-memory-utilization 0.90 --port ${port}${vulkanDeviceArg ? ` ${vulkanDeviceArg}` : ""}`;
      break;
    }
    case "strata": {
      command = `${devicePrefix}strata serve --model ${modelPath} --ctx-size ${contextTokens}${multiSplitArgs} --port ${port}${vulkanDeviceArg ? ` ${vulkanDeviceArg}` : ""}`;
      break;
    }
    case "project-maya": {
      command = `${devicePrefix}maya serve --model ${modelPath} --ctx-size ${contextTokens}${multiSplitArgs} --port ${port}${vulkanDeviceArg ? ` ${vulkanDeviceArg}` : ""}`;
      break;
    }
    case "exllamav3": {
      command = `${devicePrefix}python start.py --model ${ctx.hfRepo} --max-seq-len ${contextTokens} --cache-mode Q8 --port ${port}${vulkanDeviceArg ? ` ${vulkanDeviceArg}` : ""}`;
      break;
    }
    case "basalt-ada": {
      command = `${devicePrefix}basalt-ada serve --model ${ctx.basaltPath} --tier-ram --tier-nvme${multiSplitArgs} --port ${port}${vulkanDeviceArg ? ` ${vulkanDeviceArg}` : ""}`;
      break;
    }
    case "basalt": {
      command = `${devicePrefix}basalt serve --model ${ctx.basaltPath} --tier-ram --tier-nvme${multiSplitArgs} --port ${port}${vulkanDeviceArg ? ` ${vulkanDeviceArg}` : ""}`;
      break;
    }
    case "ninfer": {
      command = `${devicePrefix}ninfer serve --pack ${ctx.ninferPath} --offload-experts ram --speculative dflash2${multiSplitArgs} --port ${port}${vulkanDeviceArg ? ` ${vulkanDeviceArg}` : ""}`;
      break;
    }
    case "lapilli": {
      command = `${devicePrefix}lapilli --model ${ctx.basaltPath} --resident-experts 12 --mmap-experts --ctx-size ${contextTokens}${multiSplitArgs} --port ${port}${vulkanDeviceArg ? ` ${vulkanDeviceArg}` : ""}`;
      break;
    }
    case "radiance": {
      command = `${devicePrefix}radiance serve --model ${modelPath} --ctx-size ${contextTokens}${multiSplitArgs} --port ${port}${vulkanDeviceArg ? ` ${vulkanDeviceArg}` : ""}`;
      break;
    }
    case "wici": {
      command = `${devicePrefix}wici-server -m ${modelPath} -ngl 99${multiSplitArgs} -c ${contextTokens}${moeOffloadArgs} --port ${port}${vulkanDeviceArg ? ` ${vulkanDeviceArg}` : ""}`;
      break;
    }
    case "pulsar": {
      command = `${devicePrefix}pulsar -m ${modelPath} -ngl 99${multiSplitArgs} -c ${contextTokens}${moeOffloadArgs} --port ${port}${vulkanDeviceArg ? ` ${vulkanDeviceArg}` : ""}`;
      break;
    }
    case "dwarfstar-4": {
      command = `${devicePrefix}ds4-server --model ${modelPath} -ngl 99${multiSplitArgs} --ctx-size ${contextTokens}${moeOffloadArgs} --port ${port}${vulkanDeviceArg ? ` ${vulkanDeviceArg}` : ""}`;
      break;
    }
    case "mlx": {
      command = `${devicePrefix}mlx_lm.server --model ${ctx.hfRepo} --port ${port}`;
      break;
    }
    case "splash-omlx": {
      command = `${devicePrefix}splash serve --model ${ctx.hfRepo} --port ${port}`;
      break;
    }
    case "brilliance": {
      command = `${devicePrefix}brilliance.exe --model ${ctx.radPath} --expert-tiered --ctx-size ${contextTokens} --port ${port}`;
      break;
    }
    default: {
      command = llamaBase("llama-server");
      break;
    }
  }
  command = command.replace(/\s+/g, " ").trim();
  if (ctx.mode === "dedicated") {
    if (!ctx.slotPin.startsWith("--device") && ctx.slotPin && !command.startsWith(`${ctx.slotPin} `)) {
      command = `${ctx.slotPin} ${command}`;
    } else if (ctx.slotPin.startsWith("--device") && !command.includes(ctx.slotPin)) {
      command = `${command} ${ctx.slotPin}`;
    }
  }
  return command;
}

function buildLaunchSh(
  model: RigModelRecommendation,
  rig: {
    hardwareName: string;
    totalVramGib: number;
    effectiveBandwidthGbps: number;
    arch: string;
    systemRamGib: number;
    ramBwGbps: number;
    osFamily: string;
    workload: string;
    contextTokens: number;
    topology: GpuTopology;
    mode: MultiGpuMode;
    topologyNote: string;
    slotPin?: string;
    port: number;
  },
): string {
  const kvMatch = model.launchCmd.match(/--cache-type-k\s+(\S+)/);
  const kvQuant = kvMatch ? kvMatch[1] : "q8_0";
  const decode = Array.isArray(model.decodeTpsRange) ? `${model.decodeTpsRange[0]}–${model.decodeTpsRange[1]}` : "unknown";
  const modelDir = model.launchCmd.match(/\.\/models\/[^\s'"`]+\/[^\s'"`]+/)?.[0]?.replace(/\/[^/]+$/, "")
    ?? `./models/${model.id}`;
  return [
    "#!/usr/bin/env bash",
    "# Usage: chmod +x launch.sh && ./launch.sh",
    "set -euo pipefail",
    "",
    "# The Trace Manifest — Generated Launch Profile",
    `# Hardware: ${rig.hardwareName} — ${rig.totalVramGib} GiB total VRAM @ ${rig.effectiveBandwidthGbps} GB/s effective (arch ${rig.arch})`,
    `# Topology: ${rig.topology} · Mode: ${rig.mode}${rig.slotPin ? ` · Device: ${rig.slotPin}` : ""} · Port: ${rig.port}`,
    `# Rig: ${rig.systemRamGib} GiB system RAM (${rig.ramBwGbps} GB/s) · OS: ${rig.osFamily} · Workload: ${rig.workload}`,
    `# Engine: ${model.recommendedEngine} · Model: ${model.displayName} · Quant: ${model.quantFormat}`,
    `# Context: ${rig.contextTokens} tokens · KV cache: ${kvQuant} · Fit: ${model.fit}`,
    `# Estimated decode: ${decode} tok/s · VRAM required: ~${model.vramRequiredGib} GiB`,
    `# Topology note: ${rig.topologyNote}`,
    "",
    `mkdir -p ${modelDir}`,
    "# 1. Download weights (Hugging Face CLI: pip install -U huggingface_hub)",
    model.downloadCmd,
    "",
    "# 2. Launch",
    model.launchCmd,
    "",
  ].join("\n");
}

function buildLlamaSwapYaml(
  model: RigModelRecommendation,
  rig: {
    hardwareName: string;
    totalVramGib: number;
    effectiveBandwidthGbps: number;
    contextTokens: number;
    port: number;
    modelKey?: string;
  },
): string {
  const modelId = rig.modelKey ?? model.id.replace(/[^A-Za-z0-9._-]+/g, "-");
  const indented = model.launchCmd.split(/\r?\n/).map((line) => `      ${line}`).join("\n");
  return [
    "# llama-swap.yaml — The Trace Manifest generated profile",
    `# Hardware: ${rig.hardwareName} (${rig.totalVramGib} GiB total VRAM @ ${rig.effectiveBandwidthGbps} GB/s effective)`,
    `# Engine: ${model.recommendedEngine} · Model: ${model.displayName} (${model.quantFormat}) · Context: ${rig.contextTokens} · KV: q8_0`,
    "# Place beside the llama-swap binary and run: llama-swap llama-swap.yaml",
    "models:",
    `  ${modelId}:`,
    "    cmd: |",
    indented,
    `    proxy: http://127.0.0.1:${rig.port}`,
    "    ttl: 300",
    "",
  ].join("\n");
}

function buildEngineConfig(
  model: RigModelRecommendation,
  rig: {
    hardware: Record<string, unknown>;
    topology: GpuTopology;
    slotTopology?: GpuTopology;
    mode: MultiGpuMode;
    systemRamGib: number;
    ramBwGbps: number;
    osFamily: string;
    contextTokens: number;
    slots: GpuSlot[];
    port: number;
    slotPin?: string;
  },
): string {
  const flags = model.launchCmd.split(/\s+/).slice(1).join(" ");
  return JSON.stringify({
    profile: "the-trace-manifest",
    generator: "https://thetracemanifest.com/hardware",
    topology: rig.topology,
    slotTopology: rig.slotTopology ?? rig.topology,
    multiGpuMode: rig.mode,
    hardware: {
      ...rig.hardware,
      systemRamGib: rig.systemRamGib,
      ramBandwidthGbps: rig.ramBwGbps,
      osFamily: rig.osFamily,
      slots: rig.slots.map((slot) => ({
        slotIndex: slot.slotIndex,
        slug: slot.slug,
        name: slot.name,
        vendor: slot.vendor,
        arch: slot.arch,
        vramGib: slot.vramGib,
        bandwidthGbps: slot.bandwidthGbps,
        devicePin: slot.devicePin || rig.slotPin || null,
      })),
    },
    port: rig.port,
    devicePin: rig.slotPin ?? null,
    engine: model.recommendedEngine,
    model: {
      id: model.id,
      name: model.displayName,
      family: model.family,
      releaseDate: model.releaseDate,
      quantFormat: model.quantFormat,
      weightSizeGib: model.weightSizeGib,
      combinedScore: model.combinedScore,
      scoreSource: model.scoreSource,
    },
    contextTokens: rig.contextTokens,
    kvQuant: model.launchCmd.match(/--cache-type-k\s+(\S+)/)?.[1] ?? "q8_0",
    fit: model.fit,
    vramRequiredGib: model.vramRequiredGib,
    estimatedDecodeTpsRange: model.decodeTpsRange,
    downloadCommand: model.downloadCmd,
    launchCommand: model.launchCmd,
    flags,
  }, null, 2) + "\n";
}

function buildClusterMetadata(slots: GpuSlot[], topology: GpuTopology, metrics: PooledMetrics, supportedEngineSlugs: string[]): {
  vramCsv: string;
  deviceList: string;
  tensorSplit: number[];
  vulkanDevices: string[];
  topologyNote: string;
  basaltAdaPeer: boolean;
  highestBandwidthSlot: GpuSlot | null;
} {
  const tensorSplit = slots.map((slot) => formatVramValue(slot.vramGib));
  const vramCsv = tensorSplit.join(",");
  const vulkanDevices = slots.map((_, index) => `Vulkan${index}`);
  const deviceList = vulkanDevices.join(",");
  const highestBandwidthSlot = [...slots].sort((a, b) => b.bandwidthGbps - a.bandwidthGbps)[0] ?? null;
  const nvidiaMixed = topology === "same_vendor_mixed" && slots.every((slot) => slot.vendor.toLowerCase().includes("nvidia"));
  const adaAmperePair = nvidiaMixed
    && slots.some((slot) => isAdaArch(slot.arch))
    && slots.some((slot) => isAmpereArch(slot.arch));
  const basaltAdaPeer = supportedEngineSlugs.includes("basalt-ada") && adaAmperePair;
  let topologyNote: string;
  if (topology === "single") {
    const slot = slots[0];
    topologyNote = `Single GPU: ${slot.name} (${slot.vramGib} GiB VRAM @ ${slot.bandwidthGbps} GB/s).`;
  } else if (topology === "cross_vendor_mixed") {
    topologyNote = `Cross-vendor mixed rig pools via Vulkan only: llama-server --device ${deviceList} -ts ${vramCsv} (${slots.length}-GPU PCIe/Vulkan splitting; CUDA-only, ROCm-only and Apple-only engines are filtered out).`;
  } else if (nvidiaMixed) {
    const pieces = [
      `Mixed NVIDIA CUDA topology pools ${slots.map((slot) => slot.name).join(" + ")} with -ngl 99 -ts ${vramCsv}`,
      `Place the speculative drafter (--devd CUDA0) on the highest-bandwidth card (${highestBandwidthSlot?.name ?? "GPU 1"}, ${highestBandwidthSlot?.bandwidthGbps ?? "?"} GB/s).`,
    ];
    if (basaltAdaPeer) {
      pieces.push("Basalt-Ada supports this Ada (sm_89) + Ampere (sm_86) pair when built with -DPEER_AMPERE=ON.");
    }
    if (!slots.every((slot) => isBlackwellArch(slot.arch))) {
      pieces.push("Blackwell-only engines (basalt, ninfer) are filtered out unless all cards are Blackwell.");
    }
    if (!slots.every((slot) => isVoltaArch(slot.arch))) {
      pieces.push("Volta-only engine lapilli is filtered out unless all cards are Volta (sm_70).");
    }
    topologyNote = `${pieces.join(" ")}`;
  } else if (topology === "same_vendor_identical") {
    topologyNote = `${slots.length}× identical ${slots[0].vendor} ${slots[0].name} pooled with -ngl 99 -ts ${vramCsv}; PCIe efficiency factor ${metrics.pcieEfficiency} applied to effective memory bandwidth (${metrics.effectiveBandwidthGbps} GB/s).`;
  } else if (slots.every((slot) => slot.vendor.toLowerCase().includes("amd"))) {
    const radianceNote = supportedEngineSlugs.includes("radiance")
      ? "All cards are RDNA4, so Radiance is available."
      : "Radiance requires all cards to be RDNA4 and is filtered out for this mixed AMD pair.";
    topologyNote = `Mixed AMD ROCm/Vulkan topology pools ${slots.map((slot) => slot.name).join(" + ")} with -ngl 99 -ts ${vramCsv}; ${radianceNote}`;
  } else {
    topologyNote = `Same-vendor mixed topology pools ${slots.map((slot) => slot.name).join(" + ")} with -ts ${vramCsv}; effective bandwidth ${metrics.effectiveBandwidthGbps} GB/s.`;
  }
  return { vramCsv, deviceList, tensorSplit, vulkanDevices, topologyNote, basaltAdaPeer, highestBandwidthSlot };
}

interface EvaluateModelsOptions {
  db: D1Database;
  variants: Array<ModelVariantLike & Record<string, unknown>>;
  slots: GpuSlot[];
  topology: GpuTopology;
  metrics: PooledMetrics;
  supportedEngineSlugs: string[];
  engineFilter: string;
  workload: string;
  onlyAbliterated: boolean;
  systemRamGib: number;
  ramBwGbps: number;
  contextTokens: number;
  osFamily: string;
  engineFormats: string[];
  scoreRows: Array<Record<string, unknown>>;
  openEvalsRows: Array<Record<string, unknown>>;
  mode: MultiGpuMode;
  port: number;
  slotPin: string;
  topologyNote: string;
  reportTopology?: GpuTopology;
  basaltAdaPeer: boolean;
  highestBandwidthSlot: GpuSlot | null;
  legacyHw: HardwareLike;
}

function evaluateModels(options: EvaluateModelsOptions): RigModelRecommendation[] {
  const {
    variants, slots, topology, metrics, supportedEngineSlugs, engineFilter, workload,
    onlyAbliterated, systemRamGib, ramBwGbps, contextTokens, osFamily, scoreRows, openEvalsRows,
    mode, port, slotPin, topologyNote, basaltAdaPeer, highestBandwidthSlot, legacyHw,
    engineFormats,
  } = options;
  const reportedTopology = options.reportTopology ?? topology;
  const totalVram = metrics.totalVramGib;
  const effectiveHw = slots.length === 1
    ? legacyHw
    : effectiveHardwareFor(slots, topology, metrics);
  const vramCsv = slots.map((slot) => formatVramValue(slot.vramGib)).join(",");
  const deviceList = slots.map((_, index) => `Vulkan${index}`).join(",");
  const engineSlug = engineFilter && supportedEngineSlugs.includes(engineFilter) ? engineFilter : "";
  const matches: Array<RigModelRecommendation & { fitRank: number }> = [];

  for (const rawVariant of variants) {
    const variant = rawVariant as ModelVariantLike & Record<string, unknown>;
    const tagsRaw = text(variant.tags_json ?? variant.tagsJson);
    const tagsLower = tagsRaw.toLowerCase();
    if (onlyAbliterated && !(variant.is_abliterated || variant.isAbliterated)) continue;
    if (text(variant.quant_format ?? variant.quantFormat).toLowerCase() === "candidate") continue;
    const displayNameForFilter = text(variant.display_name ?? variant.displayName);
    const familyForFilter = text(variant.model_family ?? variant.modelFamily);
    const recommendedEngineForFilter = text(variant.recommended_engine_slug ?? variant.recommendedEngineSlug).toLowerCase();
    if (workload === "vlm" && !(tagsLower.includes("vlm") || tagsLower.includes("vision"))) continue;
    if (workload === "embedding" && !(tagsLower.includes("embedding") || tagsLower.includes("reranker"))) continue;
    if (workload === "llm") {
      const creativeEngines = new Set([
        "comfyui", "sd-webui-forge", "blender-ai", "faster-whisper-speaches",
        "audio-cpp", "tei-rag-stack", "piper-tts", "whisper-cpp", "stable-diffusion-cpp",
      ]);
      if (creativeEngines.has(recommendedEngineForFilter)) continue;
      if (["image-gen", "video-gen", "tts", "asr", "3d-gen", "embedding", "reranker"]
        .some((tag) => tagsLower.includes(tag))) continue;
      if (/\b(?:tts|whisper|asr|parakeet|kokoro|orpheus|chatterbox|omnivoice|pocket-?tts|image|video|flux|sdxl|wan\b|ltx|hunyuan|framepack|z-image|trellis|embed|rerank|ocr|music)\b/i.test(`${displayNameForFilter} ${familyForFilter}`)) continue;
    }
    const est = estimateFitAndSpeed(effectiveHw, variant, {
      systemRamGib,
      ramBandwidthGbps: ramBwGbps,
      contextTokens,
      kvQuant: "q8",
    });
    let effectiveFit: SupportedFit = est.fit as SupportedFit;
    const isMoe = Boolean(variant.is_moe ?? variant.isMoe) || Boolean(est.isMoe);
    const activeParamsB = finiteNumber(variant.active_params_b ?? variant.activeParamsB, finiteNumber(variant.total_params_b ?? variant.totalParamsB, 1));
    const totalParamsB = finiteNumber(variant.total_params_b ?? variant.totalParamsB, 0);
    if (effectiveFit === "too_large" && engineSlug && THREE_TIER_ENGINES.has(engineSlug) && isMoe && totalVram >= 12) {
      effectiveFit = "nvme_3tier_offload";
    }
    if (engineSlug && VRAM_ONLY_ENGINES.has(engineSlug) && effectiveFit !== "full_vram") {
      effectiveFit = "too_large";
    }
    if (engineSlug && ENGINE_SUPPORTED_PATTERNS[engineSlug]) {
      const modelLabel = `${text(variant.display_name ?? variant.displayName)} ${text(variant.model_family ?? variant.modelFamily)} ${text(variant.id ?? variant.slug)}`;
      if (!ENGINE_SUPPORTED_PATTERNS[engineSlug].test(modelLabel)) {
        effectiveFit = "too_large";
      }
    }
    if (engineSlug && engineFormats.length > 0 && effectiveFit !== "too_large") {
      const fmtStr = `${text(variant.quant_format ?? variant.quantFormat)} ${tagsRaw}`.toUpperCase();
      const hasGguf = engineFormats.some((format) => /GGUF|IQ|BASALT|STRATA|RAD|NINFER|MLX/i.test(format));
      const hasFp = engineFormats.some((format) => /FP8|FP16|NVFP4|MXFP4|AWQ|GPTQ|SAFETENSORS|EXL/i.test(format));
      const isGgufModel = /GGUF|Q\d|IQ\d|QAT/i.test(fmtStr);
      const isFpModel = /FP8|NVFP4|MXFP4|STANDARD|SAFETENSORS|EXL|INT8|INT4/i.test(fmtStr);
      if (["vllm", "vllm-radiance", "sglang"].includes(engineSlug)) {
        if (!isFpModel && !/MXFP4|FP8|AWQ|GPTQ|GGUF/i.test(fmtStr)) effectiveFit = "too_large";
      } else if (!hasGguf && isGgufModel && !hasFp) {
        effectiveFit = "too_large";
      }
    }
    if (effectiveFit === "too_large") continue;

    let decodeTpsRange: TpsRange = est.decodeTpsRange;
    if (effectiveFit === "moe_ram_offload" || effectiveFit === "nvme_3tier_offload") {
      if (totalParamsB > 0) {
        const activeBytesGib = Math.max(0.5, finiteNumber(variant.weight_size_gib ?? variant.weightSizeGib, 1) * (Math.max(0.001, activeParamsB) / Math.max(1, totalParamsB)));
        const effFactor = effectiveFit === "nvme_3tier_offload" ? 0.25 : 0.45;
        const low = Math.max(1, Number(((ramBwGbps * effFactor) / activeBytesGib).toFixed(1)));
        const high = Math.max(low + 0.5, Number(((ramBwGbps * (effFactor + 0.25)) / activeBytesGib).toFixed(1)));
        decodeTpsRange = [low, high];
      }
    } else if (slots.length > 1) {
      // Pooled full-VRAM decode: use effective pooled bandwidth and VRAM-weighted arch factor.
      const activeParamsSafe = Math.max(0.001, activeParamsB);
      const blendedBw = metrics.effectiveBandwidthGbps;
      const decodeBase = (blendedBw * metrics.architectureFactor) / activeParamsSafe;
      const low = Number((decodeBase * 0.65).toFixed(2));
      const high = Number((decodeBase * 0.90).toFixed(2));
      decodeTpsRange = [low, high];
    }

    const recEngine = pickEngineForModel(variant, effectiveFit, engineSlug, supportedEngineSlugs);
    const quant = text(variant.quant_format ?? variant.quantFormat, "Q4_K_M");
    const displayName = text(variant.display_name ?? variant.displayName, text(variant.id ?? variant.slug));
    const family = text(variant.model_family ?? variant.modelFamily, "unknown");
    const id = text(variant.id ?? variant.slug, "model");
    const slugFile = `${displayName.replace(/[^A-Za-z0-9._-]+/g, "-")}.gguf`;
    const hfRepo = text(variant.hf_repo ?? variant.hfRepo).trim()
      || (tagsLower.includes("unsloth") ? `unsloth/${family.replace(/\s+/g, "-")}-GGUF`
        : tagsLower.includes("bartowski") ? `bartowski/${family.replace(/\s+/g, "-")}-GGUF`
          : family.replace(/\s+/g, "-"));
    const downloadCmd = hfRepo.includes("/")
      ? `hf download ${hfRepo} --include "*${quant}*" --local-dir ./models/${id}`
      : `# Search Hugging Face for "${displayName}" (${quant})`;
    const modelPath = `./models/${id}/${slugFile}`;
    const basaltPath = `./models/${id}/${id}.basalt`;
    const ninferPath = `./models/${id}/${id}.ninfer`;
    const radPath = `./models/${id}/${id}.rad`;
    const launchCtx: LaunchContext = {
      id, displayName, modelPath, basaltPath, ninferPath, radPath, hfRepo, quant,
      contextTokens, engine: recEngine, fit: effectiveFit, slots, topology, mode, port,
      vramCsv, deviceList, slotPin, isMoe, highestBandwidthSlot, basaltAdaPeer,
    };
    const launchCmd = buildLaunchCommand(launchCtx);
    const totalP = totalParamsB;
    const kvOverhead = Math.max(1.5, Number(est.vramRequiredGib) - finiteNumber(variant.weight_size_gib ?? variant.weightSizeGib, 0));
    const quantTiers = totalP >= 1
      ? [
          { label: "BF16", bpw: 16.0 },
          { label: "Q8_0", bpw: 8.5 },
          { label: "Q6_K", bpw: 6.6 },
          { label: "Q4_K_M", bpw: 4.8 },
          { label: "IQ3_S", bpw: 3.5 },
          { label: "IQ2_XXS", bpw: 2.3 },
        ].map((q) => {
          const gib = Number(((totalP * q.bpw) / 8.0).toFixed(1));
          const withKv = gib + kvOverhead;
          let status: "vram_ok" | "vram_tight" | "ram_offload" | "nvme_3tier" | "too_large" = "too_large";
          if (withKv <= totalVram * 0.88) status = "vram_ok";
          else if (withKv <= totalVram) status = "vram_tight";
          else if (isMoe && withKv <= totalVram + systemRamGib * 0.85) status = "ram_offload";
          else if (isMoe && THREE_TIER_ENGINES.has(recEngine) && totalVram >= 12) status = "nvme_3tier";
          return { label: q.label, gib, status };
        }).filter((q) => q.status !== "too_large")
      : [];
    const packTier = recEngine === "strata"
      ? (totalVram >= 32 ? "Strata Ultra Pack" : totalVram >= 20 ? "Strata Balanced Pack" : "Strata Compact Pack")
      : (recEngine === "project-maya" || recEngine === "maya-l")
        ? (totalVram + systemRamGib >= 220 ? "Maya-L Pack" : totalVram + systemRamGib >= 140 ? "Maya-M Pack" : totalVram <= 24 ? "Maya-S24 Pack" : "Maya-XS Pack")
        : null;
    const release = releaseInfoFor(displayName, family, variant);
    const { score, openEvals } = joinScores(variant, scoreRows, openEvalsRows);
    const quality = score.combinedScore ?? score.openEvalsScore ?? 0;
    const sizeBonus = Math.min(60, Math.log2(Math.max(1, totalP) + 1) * 9);
    const vramUtilization = Math.min(35, (finiteNumber(variant.weight_size_gib ?? variant.weightSizeGib, 0) / Math.max(1, totalVram)) * 35);
    const speedBonus = Math.min(35, Math.log2(1 + Math.max(0, decodeTpsRange[1])) * 5);
    const quantBonus = quant.toLowerCase() === "standard" ? 0 : 25;
    const recencyBonus = release.sort >= 202600 ? 600 : release.sort >= 202506 ? 220 : 0;
    const rankingScore = recencyBonus + quality * 4 + sizeBonus + vramUtilization + speedBonus + quantBonus;
    const baseModel: RigModelRecommendation = {
      id,
      rank: 0,
      displayName,
      family,
      releaseDate: release.label,
      releaseSort: release.sort,
      quantFormat: quant,
      weightSizeGib: Number(finiteNumber(variant.weight_size_gib ?? variant.weightSizeGib, 0).toFixed(1)),
      totalParamsB: totalP,
      activeParamsB: Number(activeParamsB.toFixed(3)),
      quantTiers,
      packTier,
      isMoe,
      isAbliterated: Boolean(variant.is_abliterated ?? variant.isAbliterated),
      recommendedEngine: recEngine,
      fit: effectiveFit,
      vramRequiredGib: Number(Number(est.vramRequiredGib).toFixed(1)),
      ramRequiredGib: Number(Number(est.ramRequiredGib).toFixed(1)),
      decodeTpsRange,
      prefillTpsRange: est.prefillTpsRange,
      warnings: est.warnings,
      downloadCmd,
      launchCmd,
      launchSh: "",
      llamaSwapYaml: "",
      configJson: "",
      openEvals,
      combinedScore: score.combinedScore,
      sweVerifiedScore: score.sweVerifiedScore,
      gpqaScore: score.gpqaScore,
      openEvalsScore: score.openEvalsScore,
      scoreSource: score.scoreSource,
      scoreEvidenceSource: score.scoreEvidenceSource,
      scoreSourceName: score.scoreSourceName,
      scoreScope: score.scoreScope,
      rankingScore: round(rankingScore, 2),
    };
    const artifactRig = {
      hardwareName: slots.length === 1 ? slots[0].name : slots.map((slot) => slot.name).join(" + "),
      totalVramGib: totalVram,
      effectiveBandwidthGbps: metrics.effectiveBandwidthGbps,
      arch: slots.length === 1 ? slots[0].arch : "mixed",
      systemRamGib,
      ramBwGbps,
      osFamily,
      workload,
      contextTokens,
      topology: reportedTopology,
      mode,
      topologyNote,
      slotPin,
      port,
    };
    baseModel.launchSh = buildLaunchSh(baseModel, artifactRig);
    baseModel.llamaSwapYaml = buildLlamaSwapYaml(baseModel, {
      hardwareName: artifactRig.hardwareName,
      totalVramGib: totalVram,
      effectiveBandwidthGbps: metrics.effectiveBandwidthGbps,
      contextTokens,
      port,
      modelKey: mode === "dedicated" ? `${id}-slot${slots[0]?.slotIndex ?? 1}` : id.replace(/[^A-Za-z0-9._-]+/g, "-"),
    });
    baseModel.configJson = buildEngineConfig(baseModel, {
      hardware: {
        slug: legacyHw.slug ?? null,
        name: artifactRig.hardwareName,
        vendor: slots.length === 1 ? slots[0].vendor : (topology === "cross_vendor_mixed" ? "Mixed" : slots[0].vendor),
        arch: artifactRig.arch,
        gpuCount: slots.length,
        topology,
        totalVramGib: totalVram,
        bandwidthGbps: metrics.effectiveBandwidthGbps,
      },
      topology: reportedTopology,
      slotTopology: topology,
      mode,
      systemRamGib,
      ramBwGbps,
      osFamily: artifactRig.osFamily,
      contextTokens,
      slots,
      port,
      slotPin,
    });
    matches.push({ ...baseModel, fitRank: FIT_RANK[effectiveFit] ?? 0 });
  }

  const sortTier = (a: RigModelRecommendation & { fitRank: number }, b: RigModelRecommendation & { fitRank: number }) =>
    b.fitRank - a.fitRank
    || b.rankingScore - a.rankingScore
    || b.releaseSort - a.releaseSort
    || b.totalParamsB - a.totalParamsB
    || a.weightSizeGib - b.weightSizeGib
    || Number(a.isAbliterated) - Number(b.isAbliterated)
    || a.id.localeCompare(b.id);
  const sorted = [...matches].sort(sortTier);
  const fullVram = sorted.filter((m) => m.fit === "full_vram").slice(0, 20);
  const ramOffload = sorted.filter((m) => m.fit === "moe_ram_offload").slice(0, 20);
  const nvmeOffload = sorted.filter((m) => m.fit === "nvme_3tier_offload").slice(0, 10);
  const ordered = [...fullVram, ...ramOffload, ...nvmeOffload].map((item, index) => {
    const { fitRank: _fitRank, ...model } = item;
    return { ...model, rank: index + 1 };
  });
  return ordered;
}

function roleLabelForSlot(slotIndex: number): string {
  if (slotIndex === 1) return "Primary Model (Coding / Reasoning)";
  if (slotIndex === 2) return "Secondary / Companion (Vision, Fast Triage, or Second Model)";
  return "Auxiliary / Embeddings / Specialist";
}

function buildDedicatedBundle(slots: Array<DedicatedSlotRecommendation>, rig: {
  hardwareName: string;
  totalVramGib: number;
  effectiveBandwidthGbps: number;
  topology: GpuTopology;
  systemRamGib: number;
  ramBwGbps: number;
  osFamily: string;
  contextTokens: number;
}): DedicatedBundle {
  const lines: string[] = [
    "#!/usr/bin/env bash",
    "# Usage: chmod +x launch.sh && ./launch.sh",
    "set -euo pipefail",
    "",
    "# The Trace Manifest — Dedicated Multi-Card Launch Bundle",
    `# Hardware: ${rig.hardwareName} — ${rig.totalVramGib} GiB total VRAM @ ${rig.effectiveBandwidthGbps} GB/s effective (${rig.topology})`,
    `# Mode: dedicated (separate model per card) · RAM: ${rig.systemRamGib} GiB (${rig.ramBwGbps} GB/s) · OS: ${rig.osFamily}`,
    "",
    "mkdir -p ./logs",
  ];
  const yamlLines: string[] = [
    "# llama-swap.yaml — The Trace Manifest generated dedicated multi-card bundle",
    `# Hardware: ${rig.hardwareName} (${rig.totalVramGib} GiB total VRAM across ${slots.length} cards)`,
    "# Starts one model per GPU on staggered ports.",
    "models:",
  ];
  const pids: string[] = [];
  slots.forEach((slot) => {
    const top = slot.topModels[0];
    if (!top) return;
    const port = slot.port;
    const key = `card${slot.slotIndex}-${top.id}`.replace(/[^A-Za-z0-9._-]+/g, "-");
    lines.push(
      "",
      `# Card ${slot.slotIndex} — ${slot.roleLabel}`,
      `# GPU: ${slot.hardware.name} (${slot.hardware.vramGib} GiB) · Device pin: ${slot.devicePin} · Port: ${port}`,
      `# Engine: ${top.recommendedEngine} · Model: ${top.displayName} (${top.quantFormat}) · Est. decode: ${top.decodeTpsRange[0]}–${top.decodeTpsRange[1]} tok/s`,
      `# Download: ${top.downloadCmd}`,
      `${top.launchCmd} > ./logs/card${slot.slotIndex}.log 2>&1 &`,
      `CARD_${slot.slotIndex}_PID=$!`,
    );
    pids.push(`CARD_${slot.slotIndex}_PID`);
    yamlLines.push(
      `  ${key}:`,
      "    cmd: |",
      ...top.launchCmd.split(/\r?\n/).map((line) => `      ${line}`),
      `    proxy: http://127.0.0.1:${port}`,
      "    ttl: 300",
    );
  });
  lines.push(
    "",
    pids.length > 0 ? `echo "Started ${pids.length} dedicated card servers: ${slots.filter((slot) => slot.topModels.length > 0).map((slot) => `card ${slot.slotIndex} -> 127.0.0.1:${slot.port}`).join(", ")}"` : `echo "No compatible card servers to start"`,
  );
  if (pids.length > 0) {
    lines.push("trap 'kill 0' EXIT INT TERM", "wait");
  }
  lines.push("");
  return {
    launchSh: lines.join("\n"),
    llamaSwapYaml: yamlLines.join("\n") + "\n",
  };
}

async function fetchOptionalRows<T extends Record<string, unknown>>(
  db: D1Database,
  sql: string,
  bindings: unknown[] = [],
): Promise<T[]> {
  try {
    const statement = db.prepare(sql);
    const bound = bindings.length > 0 ? statement.bind(...bindings) : statement;
    const result = await bound.all<T>();
    return result.results ?? [];
  } catch {
    return [];
  }
}

async function fetchCommunityBenchmarks(
  db: D1Database,
  slots: GpuSlot[],
): Promise<Array<Record<string, unknown>>> {
  const rows: Array<Record<string, unknown>> = [];
  const seen = new Set<string>();
  for (const slot of slots) {
    const verifiedRows = await fetchOptionalRows<Record<string, unknown>>(
      db,
      `SELECT vb.id, vb.hardware_slug, vb.engine_slug, vb.model_variant_id, vb.context_tokens,
              vb.prefill_tps, vb.decode_tps, vb.vram_used_gib, vb.ram_used_gib, vb.source_label, vb.measured_at,
              mv.display_name AS model_name, mv.quant_format AS quant_format
       FROM verified_benchmarks vb
       LEFT JOIN model_variants mv ON mv.id = vb.model_variant_id
       WHERE vb.hardware_slug = ? AND LOWER(vb.id) NOT LIKE 'workstation-%'
       ORDER BY vb.measured_at DESC
       LIMIT 25`,
      [slot.slug],
    );
    for (const row of verifiedRows) {
      const key = `verified:${text(row.id)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({
        id: row.id,
        source: "verified_benchmarks",
        hardware_slug: row.hardware_slug ?? slot.slug,
        gpu_label: slot.name,
        engine_slug: row.engine_slug,
        engine_version: null,
        model_name: row.model_name ?? row.model_variant_id,
        quant_format: row.quant_format ?? null,
        context_tokens: row.context_tokens,
        kv_quant: null,
        prefill_tps: row.prefill_tps,
        decode_tps: row.decode_tps,
        vram_used_gib: row.vram_used_gib,
        ram_used_gib: row.ram_used_gib,
        launch_flags: null,
        submission_mode: "verified",
        verification_status: "verified",
        sanity_notes: row.source_label ?? null,
        submitter_handle: null,
        source_label: row.source_label ?? null,
        submitted_at: row.measured_at ?? null,
        measured_at: row.measured_at ?? null,
      });
    }
    const communityRows = await fetchOptionalRows<Record<string, unknown>>(
      db,
      `SELECT id, hardware_slug, gpu_label, gpu_count, vram_gib, system_ram_gib, ram_spec, cpu_label,
              os_family, engine_slug, engine_version, model_name, quant_format, context_tokens, kv_quant,
              prefill_tps, decode_tps, vram_used_gib, ram_used_gib, launch_flags, submission_mode,
              verification_status, sanity_notes, submitter_handle, submitted_at
       FROM community_benchmarks
       WHERE hardware_slug = ? AND verification_status = 'auto_verified'
       ORDER BY submitted_at DESC
       LIMIT 25`,
      [slot.slug],
    );
    for (const row of communityRows) {
      const key = `community:${text(row.id)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({
        ...row,
        source: "community_benchmarks",
        gpu_label: row.gpu_label ?? slot.name,
        verification_status: row.verification_status ?? "auto_verified",
        source_label: null,
        measured_at: row.submitted_at ?? null,
      });
    }
  }
  return rows;
}

function buildLocalStack(totalVram: number, workload: string, primaryModel: string): RigRecommendationResult["localStack"] {
  const companionPick = totalVram >= 24
    ? "Muse-Glimmer-1.5 30B VLM (1M ctx vision) + Parakeet V3 / Kokoro TTS"
    : totalVram >= 12
      ? "Gemma 4 12B QAT (vision/general) + Kyutai PocketTTS / Parakeet V3"
      : "Qwen 3 8B Q4_K_M + Kyutai PocketTTS (CPU-friendly)";
  const routerPick = totalVram >= 16
    ? { name: "llama-swap (or Switchyard)", why: "Swap LLMs, stable-diffusion.cpp, and audio models on one port with automatic VRAM eviction; add Switchyard for agent-aware local+cloud routing." }
    : { name: "llama-swap / llama-server route mode", why: "Evicts idle models cleanly so 8–16 GiB cards never OOM when switching between chat, vision, and TTS." };
  const harnessPick = workload === "llm"
    ? (totalVram <= 16
      ? { name: "Pi Agent (pi.dev) or Goose / Aider", why: "Tiny system-prompt footprint preserves context window on <=16 GiB VRAM rigs; avoids 10k-token cloud-harness overhead." }
      : { name: "OpenCode 2 (TUI/Remote), Pi Agent, or DeepSeek Harness (dsh)", why: "Pair a lean CLI harness in tmux/SSH with your IDE for diff review; add Open WebUI + Open Terminal for 500-page PDFs instead of lossy RAG." })
    : { name: "Open WebUI + llama-swap + ComfyUI / stable-diffusion.cpp", why: "Unified self-hosted chat, voice (Parakeet V3 + Kokoro/OmniVoice), and image/video generation over Tailscale." };
  const promptWarning = totalVram <= 16
    ? "Tight VRAM tip: Avoid heavy 10k-token cloud harnesses on <=16 GiB cards — use Pi, Goose, or Aider with Q8/Q4 KV cache."
    : "Multi-model tip: Run llama-swap on one port so OpenCode, Open WebUI, and your IDE share the same GPU without manual reloads.";
  return { primaryModel, companionModels: companionPick, router: routerPick, harness: harnessPick, promptWarning };
}

export async function recommendForRig(
  db: D1Database,
  input: RigQueryInput | URLSearchParams,
): Promise<RigRecommendationResult> {
  const query = normalizeRigQuery(input);
  const allHardware = await fetchOptionalRows<HardwareProfileRow>(db, "SELECT * FROM hardware_profiles");
  if (allHardware.length === 0) {
    throw new RecommendationRequestError("Hardware profile not found.", 404);
  }
  const slots: GpuSlot[] = [];
  for (let index = 0; index < query.requestedGpuSlugs.length && index < MAX_GPU_SLOTS; index += 1) {
    const requested = query.requestedGpuSlugs[index];
    const row = findHardwareProfile(allHardware, requested);
    if (!row) {
      throw new RecommendationRequestError(`Hardware profile not found: ${requested}`, 404);
    }
    slots.push(slotFromRow(row, index + 1));
  }
  if (slots.length === 0) {
    throw new RecommendationRequestError("hardware or gpus parameter is required.");
  }
  const topology = classifyTopology(slots);
  const mode: MultiGpuMode = query.multiGpuMode;
  const metrics = computePooledMetrics(slots, topology);
  for (const slot of slots) {
    slot.devicePin = mode === "dedicated" ? devicePinForSlot(slot, slots, mode) : "";
  }
  const pooledSupported = supportedEnginesForSlots(slots, topology);
  const meta = buildClusterMetadata(slots, topology, metrics, pooledSupported);

  const [variantRows, engineRows, compatRows, creativeRows, scoreRows, openEvalsRows] = await Promise.all([
    fetchOptionalRows<ModelVariantLike & Record<string, unknown>>(db, "SELECT * FROM model_variants ORDER BY weight_size_gib ASC"),
    fetchOptionalRows<Record<string, unknown>>(db, "SELECT * FROM inference_engines"),
    (async () => {
      const primaryArch = text(slots[0].arch);
      if (query.engineFilter) {
        return fetchOptionalRows<Record<string, unknown>>(
          db,
          "SELECT * FROM engine_hardware_compatibility WHERE engine_slug = ? ORDER BY CASE WHEN hardware_arch = ? THEN 0 ELSE 1 END, CASE WHEN os_family = ? THEN 0 ELSE 1 END LIMIT 6",
          [query.engineFilter, primaryArch, query.osFamily],
        );
      }
      return fetchOptionalRows<Record<string, unknown>>(
        db,
        "SELECT * FROM engine_hardware_compatibility WHERE hardware_arch = ? ORDER BY CASE WHEN os_family = ? THEN 0 ELSE 1 END, status ASC LIMIT 6",
        [primaryArch, query.osFamily],
      );
    })(),
    fetchOptionalRows<Record<string, unknown>>(db, "SELECT * FROM creative_workflow_profiles ORDER BY min_vram_gib ASC"),
    fetchOptionalRows<Record<string, unknown>>(db, "SELECT * FROM model_benchmark_scores"),
    fetchOptionalRows<Record<string, unknown>>(
      db,
      "SELECT model_name, parameters_billions, aggregate_score, swe_verified_score, gpqa_score, coverage_count FROM openevals_leaderboard WHERE aggregate_score IS NOT NULL ORDER BY coverage_count DESC, aggregate_score DESC",
    ),
  ]);
  const engineMap = new Map<string, Record<string, unknown>>();
  for (const engine of engineRows) {
    const slug = text(engine.slug);
    if (slug) engineMap.set(slug.toLowerCase(), engine);
  }
  const engineFormatsFor = (slug: string): string[] => {
    const row = engineMap.get(slug.toLowerCase());
    if (!row) return [];
    return safeJsonParseArray(row.supported_formats_json ?? row.formats).map((value) => String(value));
  };
  const legacyHardware = effectiveHardwareFor(slots, topology, metrics);
  const isCreative = ["image", "video", "audio_tts", "audio_asr", "mesh_3d"].includes(query.workload);
  const matchingCreative = creativeRows
    .filter((profile) => !isCreative || profile.modality === query.workload)
    .map((profile) => ({
      ...profile,
      fit: metrics.totalVramGib >= finiteNumber(profile.recommended_vram_gib, 0)
        ? "recommended"
        : metrics.totalVramGib >= finiteNumber(profile.min_vram_gib, 0)
          ? "minimum_offload"
          : "too_large",
    }));

  const warnings: string[] = [];
  if (query.requestedGpuSlugs.length > MAX_GPU_SLOTS) {
    warnings.push(`GPU list truncated to ${MAX_GPU_SLOTS} slots.`);
  }
  const communityBenchmarks = await fetchCommunityBenchmarks(db, slots);

  const hardwareSummary = {
    slug: slots.length === 1 ? slots[0].slug : slots.map((slot) => slot.slug).join("+"),
    name: slots.length === 1 ? slots[0].name : slots.map((slot) => slot.name).join(" + "),
    vendor: slots.length === 1 ? slots[0].vendor : (topology === "cross_vendor_mixed" ? "Mixed" : slots[0].vendor),
    arch: slots.length === 1 ? slots[0].arch : (topology === "cross_vendor_mixed" ? "mixed" : slots.map((slot) => slot.arch).join("+")),
    gpuCount: slots.length,
    totalVramGib: metrics.totalVramGib,
    ramBwGbps: round(query.ramBwGbps, 2),
    bandwidthGbps: metrics.effectiveBandwidthGbps,
    effectiveBandwidthGbps: metrics.effectiveBandwidthGbps,
    contextTokens: query.contextTokens,
    notes: slots.length === 1 ? slots[0].notes : meta.topologyNote,
    topology,
    multiGpuMode: mode,
  };

  if (mode === "pooled") {
    const engineCompatible = !query.engineFilter || pooledSupported.includes(query.engineFilter);
    if (!engineCompatible) {
      const engineWarning = `Engine "${query.engineFilter}" is not compatible with ${topology} pooled rigs. Supported pooled engines: ${pooledSupported.join(", ")}.`;
      warnings.push(engineWarning);
      return {
        hardware: hardwareSummary,
        topology,
        multiGpuMode: mode,
        topologyNote: meta.topologyNote,
        gpuSlots: slots,
        effectiveBandwidthGbps: metrics.effectiveBandwidthGbps,
        tensorSplit: meta.tensorSplit,
        tensorSplitCsv: meta.vramCsv,
        vulkanDevices: meta.vulkanDevices,
        supportedEngineSlugs: pooledSupported,
        engineCompatible: false,
        engineWarning,
        warnings,
        dedicatedSlots: [],
        dedicatedBundle: null,
        localStack: buildLocalStack(metrics.totalVramGib, query.workload, "No compatible model"),
        models: [],
        creative: matchingCreative,
        compatibilityRoutes: [],
        communityBenchmarks,
      };
    }
    const engineFormats = query.engineFilter ? engineFormatsFor(query.engineFilter) : [];
    const models = evaluateModels({
      db,
      variants: variantRows,
      slots,
      topology,
      metrics,
      supportedEngineSlugs: pooledSupported,
      engineFilter: query.engineFilter,
      workload: query.workload,
      onlyAbliterated: query.onlyAbliterated,
      systemRamGib: query.systemRamGib,
      ramBwGbps: query.ramBwGbps,
      contextTokens: query.contextTokens,
      osFamily: query.osFamily,
      engineFormats,
      scoreRows,
      openEvalsRows,
      mode,
      port: 8080,
      slotPin: "",
      topologyNote: meta.topologyNote,
      basaltAdaPeer: meta.basaltAdaPeer,
      highestBandwidthSlot: meta.highestBandwidthSlot,
      legacyHw: legacyHardware,
    });
    const primaryPick = models[0]?.displayName ?? "Qwen 3 14B Q4_K_M";
    return {
      hardware: hardwareSummary,
      topology,
      multiGpuMode: mode,
      topologyNote: meta.topologyNote,
      gpuSlots: slots,
      effectiveBandwidthGbps: metrics.effectiveBandwidthGbps,
      tensorSplit: meta.tensorSplit,
      tensorSplitCsv: meta.vramCsv,
      vulkanDevices: meta.vulkanDevices,
      supportedEngineSlugs: pooledSupported,
      engineCompatible: true,
      engineWarning: null,
      warnings,
      dedicatedSlots: [],
      dedicatedBundle: null,
      localStack: buildLocalStack(metrics.totalVramGib, query.workload, primaryPick),
      models,
      creative: matchingCreative,
      compatibilityRoutes: compatRows,
      communityBenchmarks,
    };
  }

  // Dedicated mode: evaluate every slot independently on its own single-card profile.
  const dedicatedSlots: DedicatedSlotRecommendation[] = [];
  let allSlotsEngineCompatible = true;
  for (const slot of slots) {
    const slotSupported = supportedEnginesForSlots([slot], "single");
    const slotEngineCompatible = !query.engineFilter || slotSupported.includes(query.engineFilter);
    if (!slotEngineCompatible) allSlotsEngineCompatible = false;
    const slotTopology: GpuTopology = "single";
    const slotMetrics = computePooledMetrics([slot], slotTopology);
    const slotTopologyNote = `Single GPU card ${slot.slotIndex}: ${slot.name} (${slot.vramGib} GiB @ ${slot.bandwidthGbps} GB/s).`;
    const port = 8080 + slot.slotIndex - 1;
    let slotModels: RigModelRecommendation[] = [];
    if (slotEngineCompatible) {
      const engineFormats = query.engineFilter ? engineFormatsFor(query.engineFilter) : [];
      const evaluated = evaluateModels({
        db,
        variants: variantRows,
        slots: [slot],
        topology: slotTopology,
        metrics: slotMetrics,
        supportedEngineSlugs: slotSupported,
        engineFilter: query.engineFilter,
        workload: query.workload,
        onlyAbliterated: query.onlyAbliterated,
        systemRamGib: query.systemRamGib,
        ramBwGbps: query.ramBwGbps,
        contextTokens: query.contextTokens,
        osFamily: query.osFamily,
        engineFormats,
        scoreRows,
        openEvalsRows,
        mode: "dedicated",
        port,
        slotPin: slot.devicePin,
        topologyNote: slotTopologyNote,
        reportTopology: topology,
        basaltAdaPeer: false,
        highestBandwidthSlot: slot,
        legacyHw: effectiveHardwareFor([slot], "single", slotMetrics),
      });
      slotModels = evaluated.slice(0, 6);
    }
    if (!slotEngineCompatible) {
      warnings.push(`Engine "${query.engineFilter}" is not compatible with dedicated card ${slot.slotIndex} (${slot.name}). Supported engines: ${slotSupported.join(", ")}.`);
    }
    dedicatedSlots.push({
      slotIndex: slot.slotIndex,
      hardware: {
        ...slot,
        vram_gib: slot.vramGib,
        bandwidth_gbps: slot.bandwidthGbps,
      },
      roleLabel: roleLabelForSlot(slot.slotIndex),
      port,
      devicePin: slot.devicePin,
      supportedEngineSlugs: slotSupported,
      engineCompatible: slotEngineCompatible,
      topModels: slotModels,
    });
  }
  const dedicatedBundle = buildDedicatedBundle(dedicatedSlots, {
    hardwareName: hardwareSummary.name,
    totalVramGib: metrics.totalVramGib,
    effectiveBandwidthGbps: metrics.effectiveBandwidthGbps,
    topology,
    systemRamGib: query.systemRamGib,
    ramBwGbps: query.ramBwGbps,
    osFamily: query.osFamily,
    contextTokens: query.contextTokens,
  });
  const engineWarning = allSlotsEngineCompatible
    ? null
    : `Engine "${query.engineFilter}" is not supported by every dedicated card; incompatible card sections are flagged with no models.`;
  if (engineWarning) warnings.push(engineWarning);
  const primaryPick = dedicatedSlots.find((slot) => slot.topModels.length > 0)?.topModels[0]?.displayName ?? "Qwen 3 14B Q4_K_M";
  return {
    hardware: hardwareSummary,
    topology,
    multiGpuMode: mode,
    topologyNote: `Dedicated multi-card mode (${slots.length} cards): each card runs its own model independently on a separate port without pooling.`,
    gpuSlots: slots,
    effectiveBandwidthGbps: metrics.effectiveBandwidthGbps,
    tensorSplit: meta.tensorSplit,
    tensorSplitCsv: meta.vramCsv,
    vulkanDevices: meta.vulkanDevices,
    supportedEngineSlugs: uniqueInOrder(dedicatedSlots.flatMap((slot) => slot.supportedEngineSlugs)),
    engineCompatible: allSlotsEngineCompatible,
    engineWarning,
    warnings,
    dedicatedSlots,
    dedicatedBundle,
    localStack: buildLocalStack(metrics.totalVramGib, query.workload, primaryPick),
    models: [],
    creative: matchingCreative,
    compatibilityRoutes: compatRows,
    communityBenchmarks,
  };
}
