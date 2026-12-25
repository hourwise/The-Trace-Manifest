/**
 * Hardware/engine/format/OS compatibility gates for Ask TRACE.
 *
 * The public recommendation API in hardware-recommend-core.ts owns the
 * catalogue, scoring and launch-command generator.  This module adds the
 * compatibility projection used by Ask TRACE:
 *   - architecture, quant-format, engine, OS and fit gates are applied before
 *     ranking (unsupported routes never reach the answer);
 *   - a recommendation carries exactly one support state;
 *   - a launch recipe is emitted only for a resolved model+quant+engine+OS
 *     route, and its context length is rewritten to the estimate context.
 *
 * The architecture engine allow-lists are imported from the hardware builder
 * so the two surfaces cannot drift.  Rules the builder does not export (for
 * example OS-only engine constraints and hardware format capabilities) are
 * kept here explicitly.
 */
import { supportedEnginesForSlots, type GpuSlot } from "./hardware-recommend-core";
import type {
  HardwareLike,
  HardwareRecipe,
  ModelVariantLike,
  RecommendationSupportState,
} from "./hardware-estimator";

export type CompatibilityRow = Record<string, unknown> & {
  id?: string;
  hardware_arch?: string;
  engine_slug?: string;
  backend?: string;
  os_family?: string;
  status?: string;
  evidence_status?: string;
  min_version?: string | null;
  install_hint?: string | null;
  launch_template?: string | null;
  notes?: string | null;
  source_url?: string | null;
  updated_at?: string;
};

export interface EngineInfo {
  slug: string;
  name: string;
  backends: string[];
  formats: string[];
  row: Record<string, unknown>;
}

export interface CompatibilityEvaluation {
  allowed: boolean;
  state: RecommendationSupportState;
  reason?: string;
  route: CompatibilityRow | null;
  backend: string;
  osFamily: string;
  osLabel: string;
  osKnown: boolean;
  recipe: HardwareRecipe | null;
}

export interface EngineResolution {
  engine: EngineInfo;
  evaluation: CompatibilityEvaluation;
}

const LINUX_ONLY_ENGINES = new Set([
  "vllm",
  "radiance",
  "strata",
  "project-maya",
  "ktransformers",
  "ik-llama-cpp",
  "vllm-radiance",
  "basalt",
  "basalt-ada",
  "ninfer",
  "lapilli",
  "wici",
  "pulsar",
  "dwarfstar-4",
  "sglang",
  "huawei-cann",
]);
const APPLE_ONLY_ENGINES = new Set(["mlx", "splash-omlx"]);
const WINDOWS_ONLY_ENGINES = new Set(["brilliance"]);
const VRAM_ONLY_ENGINES = new Set(["vllm", "vllm-radiance", "sglang", "exllamav3", "tensorrt-llm"]);

const ENGINE_PRIORITY = [
  "llama-cpp",
  "ik-llama-cpp",
  "strata",
  "radiance",
  "vllm",
  "vllm-radiance",
  "project-maya",
  "exllamav3",
  "basalt",
  "basalt-ada",
  "ninfer",
  "lapilli",
  "mlx",
  "splash-omlx",
  "brilliance",
  "wici",
  "pulsar",
  "dwarfstar-4",
  "koboldcpp",
  "ollama",
  "comfyui",
  "huawei-cann",
];

function text(value: unknown, fallback = ""): string {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

function numberValue(value: unknown, fallback = 0): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value.trim().replace(/,/g, ""));
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function booleanValue(value: unknown): boolean {
  return value === true || value === 1 || value === "1" || value === "true";
}

function jsonArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string");
  if (typeof value !== "string" || !value.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return value.split(",").map((item) => item.trim()).filter(Boolean);
  }
}

function compact(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function sameEngineSlug(left: string | null | undefined, right: string | null | undefined): boolean {
  if (!left || !right) return false;
  return compact(left) === compact(right);
}

function allowedEngine(allowed: Set<string>, engineSlug: string): boolean {
  if (allowed.has(engineSlug.toLowerCase())) return true;
  const wanted = compact(engineSlug);
  for (const slug of allowed) {
    if (compact(slug) === wanted) return true;
  }
  return false;
}

export function toEngineInfo(row: Record<string, unknown>): EngineInfo {
  const slug = text(row.slug, text(row.id));
  return {
    slug,
    name: text(row.name, slug),
    backends: jsonArray(row.supported_backends_json ?? row.supported_backends ?? row.architectures),
    formats: jsonArray(row.supported_formats_json ?? row.supported_formats ?? row.formats),
    row,
  };
}

export function normalizeOsFamily(os: string | null | undefined): "linux" | "windows" | "macos" | "ios" | "android" | null {
  if (!os) return null;
  const value = os.toLowerCase().trim();
  if (!value) return null;
  if (/^wsl|windows subsystem/.test(value)) return "linux";
  if (/macos|mac os|osx|darwin/.test(value)) return "macos";
  if (/ipados|\bios\b/.test(value)) return "ios";
  if (/android/.test(value)) return "android";
  if (/linux|ubuntu|debian|fedora|arch\b|cachyos|endeavouros|manjaro|pop\s*os|mint|nixos|opensuse|rocky|alma|proxmox|unraid|truenas|bazzite|steamos|armbian|openeuler|jetpack|dgx\s*os/.test(value)) return "linux";
  if (/windows|win\s*(?:10|11|server)/.test(value)) return "windows";
  return null;
}

export function osFamilyLabel(family: string | null | undefined): string {
  switch ((family ?? "").toLowerCase()) {
    case "linux": return "Linux";
    case "windows": return "Windows";
    case "macos": return "macOS";
    case "ios": return "iOS/iPadOS";
    case "android": return "Android";
    default: return family ? family : "Linux";
  }
}

export function detectVendor(arch: string, hardwareVendor?: unknown): "nvidia" | "amd" | "apple" | "intel" | "huawei" | "cpu" | "other" | "unknown" {
  const normalizedArch = arch.toLowerCase();
  if (normalizedArch === "x86_64" || normalizedArch === "arm64") return "cpu";
  if (/^sm_\d+/.test(normalizedArch)) return "nvidia";
  if (/^gfx\d+/.test(normalizedArch)) return "amd";
  if (normalizedArch === "apple") return "apple";
  if (/^xe(?:-|$)/.test(normalizedArch)) return "intel";
  if (/^ascend/.test(normalizedArch)) return "huawei";
  if (["edgetpu", "wormhole", "blackhole", "hailo10h"].includes(normalizedArch)) return "other";
  const vendor = text(hardwareVendor).toLowerCase();
  if (vendor.includes("nvidia")) return "nvidia";
  if (vendor.includes("amd")) return "amd";
  if (vendor.includes("apple")) return "apple";
  if (vendor.includes("intel")) return "intel";
  if (vendor.includes("huawei")) return "huawei";
  if (!normalizedArch || normalizedArch === "unknown") return "unknown";
  return "other";
}

function nvidiaGeneration(arch: string): "kepler" | "maxwell" | "pascal" | "volta" | "turing" | "ampere" | "ada" | "hopper" | "blackwell" | "unknown" {
  const value = arch.toLowerCase();
  if (/^sm_3[57]$/.test(value)) return "kepler";
  if (/^sm_5[02-3]$/.test(value)) return "maxwell";
  if (/^sm_6[01]$/.test(value)) return "pascal";
  if (/^sm_7[02]$/.test(value)) return "volta";
  if (/^sm_7[5-6]$/.test(value)) return "turing";
  if (/^sm_8[0-7]$/.test(value)) return "ampere";
  if (value === "sm_89") return "ada";
  if (/^sm_9\d$/.test(value)) return "hopper";
  if (/^sm_(?:10\d|11\d|12\d)$/.test(value)) return "blackwell";
  return "unknown";
}

export function isBlackwellArch(arch: string): boolean {
  return /^sm_(?:10\d|11\d|12\d)$/i.test(arch);
}

export function isRdna4Arch(arch: string): boolean {
  return /^gfx120\d$/i.test(arch);
}

export function hardwareSupportsFp8(hardware: HardwareLike, arch: string): boolean {
  if (booleanValue(hardware.supports_fp8 ?? hardware.supportsFp8)) return true;
  const notes = text(hardware.notes).toUpperCase();
  if (notes.includes("FP8")) return true;
  if (detectVendor(arch, hardware.vendor) === "nvidia") {
    const generation = nvidiaGeneration(arch);
    return generation === "ada" || generation === "hopper" || generation === "blackwell";
  }
  if (detectVendor(arch, hardware.vendor) === "amd") {
    return isRdna4Arch(arch) || arch.toLowerCase() === "gfx942";
  }
  return false;
}

export function hardwareSupportsNvfp4(
  hardware: HardwareLike,
  arch: string,
  compatRows: CompatibilityRow[] = [],
): boolean {
  if (booleanValue(hardware.supports_nvfp4 ?? hardware.supportsNvfp4)) return true;
  const notes = text(hardware.notes).toUpperCase();
  if (notes.includes("NVFP4")) return true;
  const vendor = detectVendor(arch, hardware.vendor);
  if (vendor === "nvidia" && nvidiaGeneration(arch) === "blackwell") return true;
  // A seed compatibility row can explicitly document native NVFP4 support.
  return compatRows.some((row) =>
    text(row.hardware_arch).toLowerCase() === arch.toLowerCase()
    && text(row.notes).toUpperCase().includes("NVFP4")
    && !/UNSUPPORTED/i.test(text(row.status)),
  );
}

export function modelArtifactTokens(variant: ModelVariantLike): Set<string> {
  const tokens = new Set<string>();
  const rawTags = jsonArray(variant.tags_json ?? variant.tagsJson ?? variant.formats);
  for (const tag of rawTags) {
    const upper = tag.trim().toUpperCase();
    if (upper) tokens.add(upper);
  }
  const quant = text(variant.quant_format ?? variant.quantFormat).toUpperCase();
  if (quant) tokens.add(quant);
  if (/^(?:I?Q\d|DQ\d|Q\d)/i.test(quant)) tokens.add("GGUF");
  if (/NVFP4/i.test(quant)) tokens.add("NVFP4");
  if (/MXFP4/i.test(quant)) tokens.add("MXFP4");
  if (/^FP8/i.test(quant)) tokens.add("FP8");
  if (/^INT8/i.test(quant)) tokens.add("INT8");
  if (/^EXL[23]/i.test(quant)) tokens.add(quant.slice(0, 4));
  if (/^DETTA/i.test(quant)) {
    tokens.add("DETTA");
    tokens.add("COMPRESSED");
  }
  if (/^MLX/i.test(quant)) tokens.add("MLX");
  if (/^QAT/i.test(quant)) tokens.add("COMPRESSED-TENSORS");
  return tokens;
}

export function hardwareSupportsModelFormat(
  hardware: HardwareLike,
  variant: ModelVariantLike,
  arch: string,
  compatRows: CompatibilityRow[] = [],
): boolean {
  const tokens = modelArtifactTokens(variant);
  const quant = text(variant.quant_format ?? variant.quantFormat).toUpperCase();
  if (quant.includes("NVFP4") || tokens.has("NVFP4")) {
    if (!hardwareSupportsNvfp4(hardware, arch, compatRows)) return false;
  }
  if (/^FP8/.test(quant) || tokens.has("FP8")) {
    if (!hardwareSupportsFp8(hardware, arch)) return false;
  }
  if (quant.includes("MXFP4") || tokens.has("MXFP4")) {
    const vendor = detectVendor(arch, hardware.vendor);
    const modern = vendor === "nvidia"
      ? ["ampere", "ada", "hopper", "blackwell"].includes(nvidiaGeneration(arch))
      : vendor === "amd"
        ? isRdna4Arch(arch) || /^gfx(?:90\d|94\d)$/i.test(arch)
        : false;
    if (!modern) return false;
  }
  return true;
}

export function engineSupportsModelFormat(engine: EngineInfo, variant: ModelVariantLike): boolean {
  const formats = new Set(engine.formats.map((format) => format.trim().toUpperCase()).filter(Boolean));
  if (formats.size === 0) return false;
  const quant = text(variant.quant_format ?? variant.quantFormat).toUpperCase();
  const tokens = modelArtifactTokens(variant);
  const has = (token: string): boolean => {
    const wanted = compact(token);
    if (!wanted) return false;
    for (const format of formats) {
      if (compact(format) === wanted) return true;
    }
    return false;
  };

  if (quant.includes("NVFP4") || tokens.has("NVFP4")) return has("NVFP4");
  if (/^FP8/.test(quant) || tokens.has("FP8")) return has("FP8");
  if (quant.includes("MXFP4") || tokens.has("MXFP4")) {
    if (has("MXFP4")) return true;
    return has("GGUF") && (tokens.has("GGUF") || /^(?:I?Q\d|Q\d)/.test(quant));
  }
  if (/^EXL[23]/.test(quant) || tokens.has("EXL2") || tokens.has("EXL3")) {
    return has(quant) || has("EXL2") || has("EXL3");
  }
  if (/^DETTA/.test(quant) || tokens.has("DETTA")) return has("DETTA") || has("COMPRESSED");
  if (/^INT8/.test(quant) || tokens.has("INT8")) {
    return has("INT8") || has("CTRANSLATE2") || has("ONNX") || has("SAFETENSORS");
  }
  if (tokens.has("CTRANSLATE2") || tokens.has("ONNX")) {
    return has("CTRANSLATE2") || has("ONNX") || has("SAFETENSORS") || has("GGUF");
  }
  if (tokens.has("MLX") || /^MLX/.test(quant)) {
    return has("MLX") || has("4BIT") || has("8BIT");
  }
  const isGgufQuant = /^(?:I?Q\d|DQ\d|Q\d)/.test(quant) || tokens.has("GGUF");
  if (isGgufQuant) {
    if (has("GGUF")) return true;
    if (has(quant)) return true;
    for (const token of tokens) {
      if (token === "GGUF" || token.startsWith("SAFETENSORS") || token.startsWith("COMPRESSED")) continue;
      if (has(token)) return true;
    }
    return false;
  }
  if (tokens.has("SAFETENSORS") || quant === "STANDARD" || /^FP16/.test(quant) || tokens.has("FP16")) {
    if (has("SAFETENSORS") || has("FP16")) return true;
    if (engine.slug === "vllm" || engine.slug === "sglang") return true;
    return false;
  }
  for (const token of tokens) {
    if (has(token)) return true;
  }
  return false;
}

function toGpuSlot(hardware: HardwareLike, arch: string, vendor: string): GpuSlot {
  const vendorLabel = vendor === "nvidia" ? "NVIDIA"
    : vendor === "amd" ? "AMD"
      : vendor === "apple" ? "Apple"
        : vendor === "intel" ? "Intel"
          : vendor === "huawei" ? "Huawei"
            : vendor === "cpu" ? "CPU" : text(hardware.vendor, "Unknown");
  const vramGib = numberValue(hardware.vramGib ?? hardware.vram_gib);
  const bandwidthGbps = numberValue(hardware.bandwidthGbps ?? hardware.bandwidth_gbps);
  return {
    slotIndex: 1,
    slug: text(hardware.slug, "custom"),
    name: text(hardware.name, "custom hardware"),
    vendor: vendorLabel,
    arch,
    vramGib,
    bandwidthGbps,
    fp16Tflops: null,
    supportsFp8: hardwareSupportsFp8(hardware, arch),
    notes: text(hardware.notes),
    devicePin: "",
  };
}

export function allowedEngineSlugs(
  hardware: HardwareLike,
  arch: string,
  compatRows: CompatibilityRow[] = [],
): Set<string> {
  const vendor = detectVendor(arch, hardware.vendor);
  const base = new Set<string>(supportedEnginesForSlots([toGpuSlot(hardware, arch, vendor)], "single"));
  for (const row of compatRows) {
    if (text(row.hardware_arch).toLowerCase() !== arch.toLowerCase()) continue;
    if (text(row.status).toLowerCase() === "unsupported") continue;
    const slug = text(row.engine_slug).toLowerCase();
    if (slug) base.add(slug);
  }
  if (vendor === "nvidia" && nvidiaGeneration(arch) === "kepler") return new Set();
  if (vendor === "other") return new Set();
  return base;
}

function supportedBackendsFor(hardware: HardwareLike, arch: string, vendor: string, osFamily: string | null): string[] {
  const normalizedArch = arch.toLowerCase();
  if (!arch || normalizedArch === "unknown") return ["CPU"];
  if (vendor === "nvidia") {
    if (nvidiaGeneration(arch) === "kepler") return [];
    if (osFamily === "macos" || osFamily === "ios" || osFamily === "android") return [];
    return ["CUDA", "VULKAN"];
  }
  if (vendor === "amd") {
    if (osFamily === "macos" || osFamily === "ios") return [];
    if (osFamily === "windows") return ["VULKAN", "HIP"];
    if (osFamily === "android") return ["VULKAN"];
    if (["gfx803", "gfx900", "gfx1013"].includes(normalizedArch)) return ["VULKAN", "HIP"];
    return ["ROCM", "VULKAN", "HIP"];
  }
  if (vendor === "apple") {
    if (osFamily === "linux" || osFamily === "windows" || osFamily === "android") return [];
    return ["METAL"];
  }
  if (vendor === "intel") {
    if (osFamily === "macos" || osFamily === "ios" || osFamily === "android") return [];
    return ["SYCL", "VULKAN", "DIRECTML", "XPU"];
  }
  if (vendor === "huawei") {
    if (osFamily && osFamily !== "linux") return [];
    return ["CANN"];
  }
  if (vendor === "cpu") return ["CPU"];
  return [];
}

function selectBackend(
  hardware: HardwareLike,
  arch: string,
  vendor: string,
  engine: EngineInfo,
  osFamily: string | null,
): { allowed: boolean; backend: string } {
  const supported = supportedBackendsFor(hardware, arch, vendor, osFamily);
  if (!supported.length) return { allowed: false, backend: "" };
  const engineBackends = new Set(engine.backends.map((value) => value.trim().toUpperCase()).filter(Boolean));
  if (engineBackends.size === 0) {
    const generic = new Set(["llama-cpp", "ik-llama-cpp", "koboldcpp", "ollama"]);
    return [...generic].some((candidate) => sameEngineSlug(candidate, engine.slug))
      ? { allowed: true, backend: supported[0] }
      : { allowed: false, backend: "" };
  }
  const compatible = (engineBackend: string, hardwareBackend: string): boolean =>
    engineBackend === hardwareBackend
    || engineBackend.startsWith(hardwareBackend)
    || hardwareBackend.startsWith(engineBackend);
  for (const candidate of supported) {
    if ([...engineBackends].some((engineBackend) => compatible(engineBackend, candidate))) {
      return { allowed: true, backend: candidate };
    }
  }
  if (vendor === "unknown" && arch.toLowerCase() === "unknown") {
    const generic = new Set(["llama-cpp", "ik-llama-cpp", "koboldcpp", "ollama"]);
    if ([...generic].some((candidate) => sameEngineSlug(candidate, engine.slug))) {
      return { allowed: true, backend: supported[0] };
    }
  }
  return { allowed: false, backend: "" };
}

function engineOsAllowed(
  engine: EngineInfo,
  osFamily: string | null,
  compatRows: CompatibilityRow[],
  arch: string,
): boolean {
  if (!osFamily) return true;
  const slug = engine.slug.toLowerCase();
  const exactRows = compatRows.filter((row) =>
    text(row.hardware_arch).toLowerCase() === arch.toLowerCase()
    && sameEngineSlug(text(row.engine_slug), slug)
    && normalizeOsFamily(text(row.os_family)) === osFamily
    && text(row.status).toLowerCase() !== "unsupported",
  );
  if (APPLE_ONLY_ENGINES.has(slug)) return osFamily === "macos" || osFamily === "ios";
  if (WINDOWS_ONLY_ENGINES.has(slug)) return osFamily === "windows";
  if (LINUX_ONLY_ENGINES.has(slug)) return osFamily === "linux" || exactRows.length > 0;
  return true;
}

function statusRank(status: string): number {
  switch (status) {
    case "supported": return 5;
    case "patched": return 4;
    case "experimental": return 3;
    case "unknown": return 2;
    case "unsupported": return 1;
    default: return 0;
  }
}

function evidenceRank(evidence: string): number {
  switch (evidence) {
    case "verified": return 3;
    case "community_reported": return 2;
    case "candidate": return 1;
    default: return 0;
  }
}

function sortRows(rows: CompatibilityRow[], backend: string, preferredOs: string | null): CompatibilityRow[] {
  return [...rows].sort((left, right) => {
    const leftOs = normalizeOsFamily(text(left.os_family));
    const rightOs = normalizeOsFamily(text(right.os_family));
    if (preferredOs) {
      const leftPref = leftOs === preferredOs ? 1 : 0;
      const rightPref = rightOs === preferredOs ? 1 : 0;
      if (leftPref !== rightPref) return rightPref - leftPref;
    }
    const leftBackend = text(left.backend).toUpperCase() === backend.toUpperCase() ? 1 : 0;
    const rightBackend = text(right.backend).toUpperCase() === backend.toUpperCase() ? 1 : 0;
    if (leftBackend !== rightBackend) return rightBackend - leftBackend;
    const leftRank = statusRank(text(left.status).toLowerCase()) * 10 + evidenceRank(text(left.evidence_status).toLowerCase());
    const rightRank = statusRank(text(right.status).toLowerCase()) * 10 + evidenceRank(text(right.evidence_status).toLowerCase());
    if (leftRank !== rightRank) return rightRank - leftRank;
    return text(left.id).localeCompare(text(right.id));
  });
}

function stateFromRow(row: CompatibilityRow, osKnown: boolean, osMatched: boolean): RecommendationSupportState {
  const status = text(row.status, "unknown").toLowerCase();
  const evidence = text(row.evidence_status).toLowerCase();
  if (status === "experimental") return "experimental";
  if (status === "patched") return "documented_fallback";
  if (status === "unknown") return "unknown";
  if (status === "supported") {
    if (evidence === "verified" && osKnown && osMatched) return "verified";
    return "documented_fallback";
  }
  return "unknown";
}

function preferredRouteOs(vendor: string, rows: CompatibilityRow[]): string {
  const order = vendor === "apple" ? ["macos", "ios"] : ["linux", "windows", "macos"];
  for (const family of order) {
    if (rows.some((row) => normalizeOsFamily(text(row.os_family)) === family)) return family;
  }
  return vendor === "apple" ? "macos" : "linux";
}

export function stateRank(state: RecommendationSupportState | undefined): number {
  switch (state) {
    case "verified": return 4;
    case "documented_fallback": return 3;
    case "experimental": return 2;
    default: return 1;
  }
}

export function stateLabel(state: RecommendationSupportState | undefined): string {
  switch (state) {
    case "verified": return "verified";
    case "documented_fallback": return "expected to work, not tested by us";
    case "experimental": return "experimental";
    default: return "not confirmed";
  }
}

export function modelFileHint(variant: ModelVariantLike, fallbackName = "model"): string {
  const display = text(variant.display_name ?? variant.displayName, fallbackName);
  const quant = text(variant.quant_format ?? variant.quantFormat, "quant");
  const named = display.toLowerCase().endsWith(quant.toLowerCase()) ? display : `${display}-${quant}`;
  const slugged = named.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
  return `${slugged || fallbackName}.gguf`;
}

export function applyContextToLaunchTemplate(template: string, contextTokens: number, engineSlug: string): string {
  const context = String(Math.max(1, Math.floor(contextTokens)));
  let command = template.trim();
  let replaced = false;
  command = command.replace(/(--(?:ctx-size|max-model-len|max-seq-len|contextsize)(?:=|\s+))(\d+)/gi, (_match, prefix: string) => {
    replaced = true;
    return `${prefix}${context}`;
  });
  command = command.replace(/(^|\s)(-c\s+)(\d+)(?=\s|$)/g, (_match, lead: string, flag: string) => {
    replaced = true;
    return `${lead}${flag}${context}`;
  });
  const slug = engineSlug.toLowerCase();
  const flag = (() => {
    switch (slug) {
      case "llama-cpp":
      case "ik-llama-cpp":
      case "wici":
      case "pulsar":
      case "huawei-cann":
        return `-c ${context}`;
      case "koboldcpp":
        return `--contextsize ${context}`;
      case "strata":
      case "project-maya":
      case "radiance":
      case "lapilli":
      case "brilliance":
      case "dwarfstar-4":
      case "basalt":
      case "basalt-ada":
      case "ninfer":
        return `--ctx-size ${context}`;
      case "vllm":
      case "vllm-radiance":
        return `--max-model-len ${context}`;
      case "exllamav3":
        return `--max-seq-len ${context}`;
      default:
        return "";
    }
  })();
  if (!replaced && flag) command = `${command} ${flag}`;
  if (!replaced && slug === "ollama" && !/OLLAMA_CONTEXT_LENGTH=/.test(command)) {
    command = `OLLAMA_CONTEXT_LENGTH=${context} ${command}`;
  }
  return command.replace(/\s+/g, " ").trim();
}

function defaultLaunchTemplate(engine: EngineInfo, variant: ModelVariantLike, fit: string): string | null {
  const modelFile = modelFileHint(variant);
  const modelBase = modelFile.replace(/\.gguf$/i, "");
  const hfRepo = text(variant.hf_repo ?? variant.hfRepo, modelBase);
  const offload = fit === "moe_ram_offload" ? " -ot 'exps=CPU'" : "";
  switch (engine.slug.toLowerCase()) {
    case "llama-cpp":
    case "ik-llama-cpp":
      return `llama-server -m ${modelFile} -ngl 99${offload} -c 4096 --port 8080`;
    case "wici":
      return `wici-server -m ${modelFile} -ngl 99${offload} -c 4096 --port 8080`;
    case "pulsar":
      return `pulsar -m ${modelFile} -ngl 99${offload} -c 4096 --port 8080`;
    case "dwarfstar-4":
      return `ds4-server --model ${modelFile} -ngl 99${offload} --ctx-size 4096 --port 8080`;
    case "strata":
      return `strata serve --model ${modelFile} --ctx-size 4096 --port 8082`;
    case "project-maya":
      return `maya serve --model ${modelFile} --ctx-size 4096 --port 8082`;
    case "radiance":
      return `radiance serve --model ${modelFile} --ctx-size 4096 --port 8000`;
    case "vllm":
    case "vllm-radiance":
      return `vllm serve ${hfRepo} --max-model-len 4096 --port 8000`;
    case "exllamav3":
      return `python start.py --model ${hfRepo} --max-seq-len 4096 --port 8000`;
    case "koboldcpp":
      return `koboldcpp --model ${modelFile} --contextsize 4096 --port 8080`;
    case "ollama":
      return `ollama run ${hfRepo}`;
    case "mlx":
      return `mlx_lm.server --model ${hfRepo} --port 8080`;
    case "splash-omlx":
      return `splash serve --model ${hfRepo} --port 8080`;
    case "brilliance":
      return `brilliance.exe --model ${modelBase}.rad --expert-tiered --ctx-size 4096 --port 8080`;
    case "lapilli":
      return `lapilli --model ${modelBase}.basalt --resident-experts 12 --mmap-experts --ctx-size 4096`;
    case "basalt":
    case "basalt-ada":
      return `${engine.slug} serve --model ${modelBase}.basalt --tier-ram --tier-nvme --ctx-size 4096`;
    case "ninfer":
      return `ninfer serve --pack ${modelBase}.ninfer --offload-experts ram --speculative dflash2 --ctx-size 4096`;
    case "huawei-cann":
      return `llama-server -m ${modelFile} -ngl 99 -c 4096 --port 8080`;
    case "comfyui":
      return "python main.py --listen 0.0.0.0 --port 8188";
    default:
      return null;
  }
}

function buildRecipe(args: {
  engine: EngineInfo;
  variant: ModelVariantLike;
  fit: string;
  contextTokens: number;
  state: RecommendationSupportState;
  route: CompatibilityRow | null;
  backend: string;
  osFamily: string;
  osKnown: boolean;
}): HardwareRecipe | null {
  const { engine, variant, fit, contextTokens, state, route, backend, osFamily, osKnown } = args;
  if (state === "unknown") return null;
  const rawTemplate = route && text(route.launch_template)
    ? text(route.launch_template)
    : defaultLaunchTemplate(engine, variant, fit);
  if (!rawTemplate) return null;
  const modelFile = modelFileHint(variant);
  const modelBase = modelFile.replace(/\.gguf$/i, "");
  const hfRepo = text(variant.hf_repo ?? variant.hfRepo, modelBase);
  let command = rawTemplate
    .replaceAll("<model.gguf>", modelFile)
    .replaceAll("<moe-model.gguf>", modelFile)
    .replaceAll("<model.basalt>", `${modelBase}.basalt`)
    .replaceAll("<model.ninfer>", `${modelBase}.ninfer`)
    .replaceAll("<model.rad>", `${modelBase}.rad`)
    .replaceAll("<hf-org/model>", hfRepo)
    .replaceAll("<model-4bit>", hfRepo)
    .replaceAll("<100b-moe-mlx>", hfRepo)
    .replaceAll("<slm-3b-q4.gguf>", modelFile);
  const contextTemplate = applyContextToLaunchTemplate(rawTemplate, contextTokens, engine.slug);
  command = applyContextToLaunchTemplate(command, contextTokens, engine.slug);
  return {
    engineSlug: engine.slug,
    engineName: engine.name,
    backend,
    osFamily,
    osLabel: osFamilyLabel(osFamily),
    osKnown,
    contextTokens,
    minVersion: route ? text(route.min_version) || null : null,
    installHint: route ? text(route.install_hint) || null : null,
    command,
    launchTemplate: contextTemplate,
    notes: route ? text(route.notes) || null : null,
    state,
    label: state === "verified" ? "verified" : state === "documented_fallback" ? "expected to work, not tested by us" : state === "experimental" ? "experimental" : "not confirmed",
    conditional: false,
  };
}

function compatibilityReason(row: CompatibilityRow | null): Record<string, unknown> | null {
  if (!row) return null;
  return {
    id: text(row.id) || null,
    backend: text(row.backend) || null,
    osFamily: normalizeOsFamily(text(row.os_family)),
    status: text(row.status) || null,
    evidenceStatus: text(row.evidence_status) || null,
    minVersion: text(row.min_version) || null,
    sourceUrl: text(row.source_url) || null,
  };
}

export function evaluateEngineRoute(args: {
  hardware: HardwareLike;
  arch: string;
  engine: EngineInfo;
  variant: ModelVariantLike;
  compatRows: CompatibilityRow[];
  os: string | null | undefined;
  fit: string;
  contextTokens: number;
}): CompatibilityEvaluation {
  const { hardware, arch, engine, variant, compatRows, os, fit, contextTokens } = args;
  const vendor = detectVendor(arch, hardware.vendor);
  const osFamily = normalizeOsFamily(os);
  const osKnown = Boolean(osFamily);
  const empty: CompatibilityEvaluation = {
    allowed: false,
    state: "unknown",
    route: null,
    backend: "",
    osFamily: osFamily ?? (vendor === "apple" ? "macos" : "linux"),
    osLabel: osFamilyLabel(osFamily ?? (vendor === "apple" ? "macos" : "linux")),
    osKnown,
    recipe: null,
  };
  const allowed = allowedEngineSlugs(hardware, arch, compatRows);
  if (!allowedEngine(allowed, engine.slug)) return { ...empty, reason: "engine is not documented for this architecture" };
  if (!hardwareSupportsModelFormat(hardware, variant, arch, compatRows)) return { ...empty, reason: "quant format is not supported by this hardware" };
  if (!engineSupportsModelFormat(engine, variant)) return { ...empty, reason: "engine does not support this model format" };
  if (fit !== "full_vram" && VRAM_ONLY_ENGINES.has(engine.slug.toLowerCase())) {
    return { ...empty, reason: "engine requires the model to fit fully in VRAM" };
  }
  const backendSelection = selectBackend(hardware, arch, vendor, engine, osFamily);
  if (!backendSelection.allowed) return { ...empty, reason: "engine backend is not supported by this hardware/OS route" };
  if (!engineOsAllowed(engine, osFamily, compatRows, arch)) return { ...empty, reason: "engine is not documented for this OS" };

  const archRows = compatRows.filter((row) =>
    text(row.hardware_arch).toLowerCase() === arch.toLowerCase()
    && sameEngineSlug(text(row.engine_slug), engine.slug),
  );
  const exactRows = osFamily
    ? archRows.filter((row) => normalizeOsFamily(text(row.os_family)) === osFamily)
    : [];
  let route: CompatibilityRow | null = null;
  let routeOsFamily: string | null = osFamily;
  let osMatched = false;

  if (exactRows.length > 0) {
    const sorted = sortRows(exactRows, backendSelection.backend, osFamily);
    route = sorted[0] ?? null;
    routeOsFamily = osFamily;
    osMatched = true;
  } else if (!osFamily && archRows.length > 0) {
    routeOsFamily = preferredRouteOs(vendor, archRows);
    const matchingRows = archRows.filter((row) => normalizeOsFamily(text(row.os_family)) === routeOsFamily);
    const sorted = sortRows(matchingRows.length > 0 ? matchingRows : archRows, backendSelection.backend, routeOsFamily);
    route = sorted[0] ?? null;
    osMatched = false;
  } else {
    routeOsFamily = osFamily ?? (vendor === "apple" ? "macos" : "linux");
    osMatched = false;
  }

  let state: RecommendationSupportState;
  if (route) {
    const status = text(route.status, "unknown").toLowerCase();
    if (status === "unsupported") return { ...empty, reason: "compatibility row marks this route unsupported" };
    state = stateFromRow(route, osKnown && osMatched, osMatched);
  } else if (vendor === "unknown" || !arch || arch.toLowerCase() === "unknown") {
    state = "unknown";
  } else {
    state = "documented_fallback";
  }

  const backend = route ? text(route.backend, backendSelection.backend) : backendSelection.backend;
  const routeFamily = (route ? normalizeOsFamily(text(route.os_family)) : null)
    ?? routeOsFamily
    ?? (vendor === "apple" ? "macos" : "linux");
  const routeOsKnown = osKnown && osMatched && routeFamily === osFamily;
  const recipe = buildRecipe({
    engine,
    variant,
    fit,
    contextTokens,
    state,
    route: osKnown ? (osMatched ? route : null) : route,
    backend,
    osFamily: routeFamily,
    osKnown: routeOsKnown,
  });
  return {
    allowed: true,
    state,
    route,
    backend,
    osFamily: routeFamily,
    osLabel: osFamilyLabel(routeFamily),
    osKnown: routeOsKnown,
    recipe: state === "unknown" ? null : recipe,
  };
}

function enginePriority(slug: string): number {
  const normalized = slug.toLowerCase();
  const index = ENGINE_PRIORITY.findIndex((candidate) => candidate === normalized || sameEngineSlug(candidate, slug));
  return index === -1 ? ENGINE_PRIORITY.length : index;
}

export function resolveCompatibleEngines(args: {
  hardware: HardwareLike;
  arch: string;
  variant: ModelVariantLike;
  engines: EngineInfo[];
  compatRows: CompatibilityRow[];
  os: string | null | undefined;
  fit: string;
  contextTokens: number;
  requestedEngineSlugs?: string[] | null;
  preferredEngineSlug?: string | null;
}): EngineResolution[] {
  const { hardware, arch, variant, engines, compatRows, os, fit, contextTokens, requestedEngineSlugs, preferredEngineSlug } = args;
  if (!hardwareSupportsModelFormat(hardware, variant, arch, compatRows)) return [];
  const allowed = allowedEngineSlugs(hardware, arch, compatRows);
  const bySlug = new Map(engines.map((engine) => [engine.slug.toLowerCase(), engine]));
  const requested = (requestedEngineSlugs ?? []).map((slug) => slug.toLowerCase()).filter(Boolean);
  const candidateEngines: EngineInfo[] = [];
  if (requested.length > 0) {
    for (const slug of requested) {
      const engine = bySlug.get(slug);
      if (engine && allowedEngine(allowed, engine.slug)) candidateEngines.push(engine);
    }
  } else {
    const seen = new Set<string>();
    const preferred = preferredEngineSlug?.toLowerCase();
    if (preferred) {
      const engine = bySlug.get(preferred);
      if (engine && allowedEngine(allowed, engine.slug) && engineSupportsModelFormat(engine, variant)) {
        candidateEngines.push(engine);
        seen.add(preferred);
      }
    }
    const rest = engines
      .filter((engine) => allowedEngine(allowed, engine.slug) && !seen.has(engine.slug.toLowerCase()))
      .map((engine) => ({
        engine,
        evaluation: evaluateEngineRoute({ hardware, arch, engine, variant, compatRows, os, fit, contextTokens }),
      }))
      .filter((entry) => entry.evaluation.allowed)
      .sort((left, right) =>
        stateRank(right.evaluation.state) - stateRank(left.evaluation.state)
        || enginePriority(left.engine.slug) - enginePriority(right.engine.slug)
        || left.engine.slug.localeCompare(right.engine.slug),
      );
    for (const entry of rest) {
      if (!seen.has(entry.engine.slug.toLowerCase())) {
        candidateEngines.push(entry.engine);
        seen.add(entry.engine.slug.toLowerCase());
      }
    }
  }
  const resolved: EngineResolution[] = [];
  for (const engine of candidateEngines) {
    const evaluation = evaluateEngineRoute({ hardware, arch, engine, variant, compatRows, os, fit, contextTokens });
    if (evaluation.allowed) resolved.push({ engine, evaluation });
  }
  if (requested.length === 0) {
    resolved.sort((left, right) =>
      stateRank(right.evaluation.state) - stateRank(left.evaluation.state)
      || enginePriority(left.engine.slug) - enginePriority(right.engine.slug)
      || left.engine.slug.localeCompare(right.engine.slug),
    );
    if (preferredEngineSlug) {
      // Preserve the variant's stored engine when its route is valid.
      resolved.sort((left, right) => {
        const leftPreferred = left.engine.slug.toLowerCase() === preferredEngineSlug.toLowerCase() ? 1 : 0;
        const rightPreferred = right.engine.slug.toLowerCase() === preferredEngineSlug.toLowerCase() ? 1 : 0;
        return rightPreferred - leftPreferred;
      });
    }
  }
  return resolved;
}

export function resolveBestEngine(args: Parameters<typeof resolveCompatibleEngines>[0]): EngineResolution | null {
  const resolved = resolveCompatibleEngines(args);
  return resolved[0] ?? null;
}

export { compatibilityReason };
