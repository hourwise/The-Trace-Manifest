import type { APIRoute } from "astro";

export const prerender = false;

/** Hard request/field bounds so the public endpoint stays cheap and predictable. */
export const MAX_BODY_BYTES = 16 * 1024;
export const MAX_LAUNCH_FLAGS_RAW_LENGTH = 2000;
export const MAX_LAUNCH_FLAGS_LENGTH = 1000;
export const MAX_SUBMISSIONS_PER_WINDOW = 30;
export const RATE_WINDOW_MS = 60_000;

/** Deterministic physics bounds (impossible values are rejected outright). */
export const MAX_DECODE_TPS = 2500;
export const MAX_PREFILL_TPS = 50000;
export const VRAM_OVERHEAD_FACTOR = 1.15;
/**
 * Rough floor for bytes of active weights read per decoded token, in GiB.
 * 0.4 GiB corresponds to a ~0.5B Q4-class model, the smallest plausible
 * active working set for a real LLM server. decode_tps cannot dramatically
 * exceed memory bandwidth divided by this floor; exceeding it is plausible
 * only for tiny models, so we store the row as flagged_review instead of
 * rejecting it (the packet is still useful evidence for human review).
 */
export const MIN_ACTIVE_GIB_PER_DECODE_TOKEN = 0.4;

export type SubmissionMode = "cli_verified" | "self_reported";
export type VerificationStatus = "auto_verified" | "flagged_review";

export interface HardwareProfileLike {
  slug: string;
  name: string;
  vendor?: string | null;
  vram_gib?: number | null;
  bandwidth_gbps: number;
}

export interface BenchmarkInput {
  hardware_slug: string | null;
  gpu_label: string;
  gpu_count: number;
  vram_gib: number;
  system_ram_gib: number | null;
  ram_spec: string | null;
  cpu_label: string | null;
  os_family: string;
  engine_slug: string;
  engine_version: string | null;
  model_name: string;
  quant_format: string | null;
  context_tokens: number;
  kv_quant: string | null;
  prefill_tps: number;
  decode_tps: number;
  vram_used_gib: number | null;
  ram_used_gib: number | null;
  launch_flags: string;
  submission_mode: SubmissionMode;
  submitter_handle: string | null;
}

export type ValidationResult =
  | { ok: true; value: BenchmarkInput }
  | { ok: false; error: string };

export interface SanitizedFlags {
  flags: string;
  redacted: boolean;
  redactions: string[];
}

export type PhysicsEvaluation =
  | { ok: false; error: string }
  | { ok: true; verification_status: VerificationStatus; sanity_notes: string };

const ALLOWED_OS = new Set(["linux", "windows", "macos", "bsd", "android", "ios", "ipados", "chromeos", "other"]);
const ALLOWED_MODES = new Set<SubmissionMode>(["cli_verified", "self_reported"]);
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};

const rateBuckets = new Map<string, number[]>();

/** Test hook only; production isolates keep their own short-lived Map. */
export function resetRateLimitForTests(): void {
  rateBuckets.clear();
}

function errorResponse(error: string, status = 400): Response {
  return Response.json({ ok: false, error }, { status, headers: NO_STORE_HEADERS });
}

function cleanText(value: unknown): string {
  return String(value ?? "")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function boundedText(value: unknown, field: string, maxLength: number, required: boolean): { ok: true; value: string | null } | { ok: false; error: string } {
  if (value === undefined || value === null) {
    if (required) return { ok: false, error: `${field} is required.` };
    return { ok: true, value: null };
  }
  if (typeof value !== "string") return { ok: false, error: `${field} must be a string.` };
  const cleaned = cleanText(value);
  if (required && !cleaned) return { ok: false, error: `${field} is required.` };
  if (cleaned.length > maxLength) return { ok: false, error: `${field} must be ${maxLength} characters or fewer.` };
  return { ok: true, value: cleaned || null };
}

function finiteNumber(
  value: unknown,
  field: string,
  options: { required?: boolean; min?: number; max?: number; integer?: boolean; exclusiveMin?: boolean },
): { ok: true; value: number | null } | { ok: false; error: string } {
  if (value === undefined || value === null) {
    if (options.required) return { ok: false, error: `${field} is required.` };
    return { ok: true, value: null };
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return { ok: false, error: `${field} must be a finite number.` };
  }
  if (options.integer && !Number.isInteger(value)) {
    return { ok: false, error: `${field} must be an integer.` };
  }
  if (options.min !== undefined) {
    if (options.exclusiveMin ? value <= options.min : value < options.min) {
      return { ok: false, error: `${field} must be ${options.exclusiveMin ? "greater than" : "at least"} ${options.min}.` };
    }
  }
  if (options.max !== undefined && value > options.max) {
    return { ok: false, error: `${field} must be ${options.max} or less.` };
  }
  return { ok: true, value };
}

/**
 * Strip secrets and PII from launch flags before anything is stored.
 * Recognised secret-bearing flags/env assignments, bearer tokens, common API
 * token shapes, and email addresses are removed entirely; the caller records
 * that a redaction happened without ever echoing the secret value.
 */
export function sanitizeLaunchFlags(raw: unknown): SanitizedFlags {
  if (raw === undefined || raw === null) return { flags: "", redacted: false, redactions: [] };
  let flags = String(raw).replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  const redactions: string[] = [];
  const remove = (kind: string) => {
    if (!redactions.includes(kind)) redactions.push(kind);
    return "";
  };

  // --api-key value / --api-key=value / --api-key (at end) and variants.
  flags = flags.replace(
    /--(?:api[-_]?key|api[-_]?token|access[-_]?token|auth[-_]?token|hf[-_]?token|token|password|passwd|secret|authorization|key)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s]+)|\s+(?:"[^"]*"|'[^']*'|(?!--)[^\s]+))?/gi,
    () => remove("secret flag"),
  );
  // ENV-style assignments: HF_TOKEN=..., OPENAI_API_KEY=..., AUTHORIZATION=...
  flags = flags.replace(
    /\b[A-Za-z0-9_]*(?:API_KEY|API_TOKEN|ACCESS_TOKEN|AUTH_TOKEN|TOKEN|SECRET|PASSWORD|PASSWD|AUTHORIZATION)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s]+)/gi,
    () => remove("secret environment value"),
  );
  // HTTP auth schemes: Bearer <token>, Basic <token>.
  flags = flags.replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, () => remove("bearer token"));
  // Common provider token shapes (sk-..., hf_..., gh*_..., etc.).
  flags = flags.replace(
    /\b(?:sk-[A-Za-z0-9_-]{8,}|hf_[A-Za-z0-9]{8,}|gh[pousr]_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,}|glpat-[A-Za-z0-9_-]{8,}|xox[baprs]-[A-Za-z0-9-]{8,}|AIza[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16})\b/g,
    () => remove("token pattern"),
  );
  // PII: email addresses.
  flags = flags.replace(new RegExp(EMAIL_RE.source, "g"), () => remove("email address"));

  flags = flags.replace(/\s+/g, " ").trim();
  return { flags, redacted: redactions.length > 0, redactions };
}

/** Strictly validate and normalize a submission payload. */
export function validateBenchmarkInput(body: unknown): ValidationResult {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "Request body must be a JSON object." };
  }
  const row = body as Record<string, unknown>;

  const gpuLabel = boundedText(row.gpu_label, "gpu_label", 120, true);
  if (!gpuLabel.ok) return gpuLabel;
  const gpuCount = finiteNumber(row.gpu_count === undefined || row.gpu_count === null ? 1 : row.gpu_count, "gpu_count", {
    required: true, min: 1, max: 8, integer: true,
  });
  if (!gpuCount.ok) return gpuCount;
  const vramGib = finiteNumber(row.vram_gib, "vram_gib", { required: true, min: 0, max: 4096, exclusiveMin: true });
  if (!vramGib.ok) return vramGib;
  const systemRamGib = finiteNumber(row.system_ram_gib, "system_ram_gib", { min: 0, max: 4096, exclusiveMin: true });
  if (!systemRamGib.ok) return systemRamGib;
  const ramSpec = boundedText(row.ram_spec, "ram_spec", 80, false);
  if (!ramSpec.ok) return ramSpec;
  const cpuLabel = boundedText(row.cpu_label, "cpu_label", 120, false);
  if (!cpuLabel.ok) return cpuLabel;

  let osFamily = "linux";
  if (row.os_family !== undefined && row.os_family !== null && row.os_family !== "") {
    const rawOs = boundedText(row.os_family, "os_family", 24, true);
    if (!rawOs.ok) return rawOs;
    osFamily = String(rawOs.value ?? "").toLowerCase();
  }
  if (!ALLOWED_OS.has(osFamily)) {
    return { ok: false, error: `os_family must be one of: ${[...ALLOWED_OS].join(", ")}.` };
  }

  const engineSlug = boundedText(row.engine_slug, "engine_slug", 64, true);
  if (!engineSlug.ok) return engineSlug;
  if (!/^[a-z0-9][a-z0-9._+-]*$/i.test(String(engineSlug.value))) {
    return { ok: false, error: "engine_slug contains unsupported characters." };
  }
  const engineVersion = boundedText(row.engine_version, "engine_version", 80, false);
  if (!engineVersion.ok) return engineVersion;
  const modelName = boundedText(row.model_name, "model_name", 160, true);
  if (!modelName.ok) return modelName;
  const quantFormat = boundedText(row.quant_format, "quant_format", 40, false);
  if (!quantFormat.ok) return quantFormat;
  const contextTokens = finiteNumber(row.context_tokens, "context_tokens", {
    required: true, min: 1, max: 4194304, integer: true,
  });
  if (!contextTokens.ok) return contextTokens;
  const kvQuant = boundedText(row.kv_quant, "kv_quant", 24, false);
  if (!kvQuant.ok) return kvQuant;

  const prefillTps = finiteNumber(row.prefill_tps, "prefill_tps", { required: true, min: 0, exclusiveMin: true });
  if (!prefillTps.ok) return prefillTps;
  const decodeTps = finiteNumber(row.decode_tps, "decode_tps", { required: true, min: 0, exclusiveMin: true });
  if (!decodeTps.ok) return decodeTps;
  const vramUsedGib = finiteNumber(row.vram_used_gib, "vram_used_gib", { min: 0 });
  if (!vramUsedGib.ok) return vramUsedGib;
  const ramUsedGib = finiteNumber(row.ram_used_gib, "ram_used_gib", { min: 0 });
  if (!ramUsedGib.ok) return ramUsedGib;

  const rawHardwareSlug = boundedText(row.hardware_slug, "hardware_slug", 80, false);
  if (!rawHardwareSlug.ok) return rawHardwareSlug;
  let hardwareSlug: string | null = null;
  if (rawHardwareSlug.value) {
    const normalized = String(rawHardwareSlug.value).toLowerCase();
    if (!/^[a-z0-9][a-z0-9._-]*$/.test(normalized)) {
      return { ok: false, error: "hardware_slug contains unsupported characters." };
    }
    hardwareSlug = normalized;
  }

  let launchFlags = "";
  if (row.launch_flags !== undefined && row.launch_flags !== null) {
    if (typeof row.launch_flags !== "string") return { ok: false, error: "launch_flags must be a string." };
    const cleaned = cleanText(row.launch_flags);
    if (cleaned.length > MAX_LAUNCH_FLAGS_RAW_LENGTH) {
      return { ok: false, error: `launch_flags must be ${MAX_LAUNCH_FLAGS_RAW_LENGTH} characters or fewer.` };
    }
    launchFlags = cleaned;
  }

  const rawMode = row.submission_mode === undefined || row.submission_mode === null || row.submission_mode === ""
    ? "self_reported"
    : row.submission_mode;
  if (typeof rawMode !== "string" || !ALLOWED_MODES.has(rawMode as SubmissionMode)) {
    return { ok: false, error: "submission_mode must be 'cli_verified' or 'self_reported'." };
  }
  const submissionMode = rawMode as SubmissionMode;

  let submitterHandle: string | null = null;
  if (row.submitter_handle !== undefined && row.submitter_handle !== null && row.submitter_handle !== "") {
    const handleResult = boundedText(row.submitter_handle, "submitter_handle", 64, false);
    if (!handleResult.ok) return handleResult;
    const handle = String(handleResult.value ?? "").replace(/^@+/, "").trim();
    if (handle.includes("@") || EMAIL_RE.test(handle)) {
      return { ok: false, error: "submitter_handle must be a public handle, not an email address." };
    }
    if (handle && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/.test(handle)) {
      return { ok: false, error: "submitter_handle contains unsupported characters." };
    }
    submitterHandle = handle || null;
  }

  return {
    ok: true,
    value: {
      hardware_slug: hardwareSlug,
      gpu_label: String(gpuLabel.value),
      gpu_count: Number(gpuCount.value),
      vram_gib: Number(vramGib.value),
      system_ram_gib: systemRamGib.value === null ? null : Number(systemRamGib.value),
      ram_spec: ramSpec.value,
      cpu_label: cpuLabel.value,
      os_family: osFamily,
      engine_slug: String(engineSlug.value).toLowerCase(),
      engine_version: engineVersion.value,
      model_name: String(modelName.value),
      quant_format: quantFormat.value,
      context_tokens: Number(contextTokens.value),
      kv_quant: kvQuant.value,
      prefill_tps: Number(prefillTps.value),
      decode_tps: Number(decodeTps.value),
      vram_used_gib: vramUsedGib.value === null ? null : Number(vramUsedGib.value),
      ram_used_gib: ramUsedGib.value === null ? null : Number(ramUsedGib.value),
      launch_flags: launchFlags,
      submission_mode: submissionMode,
      submitter_handle: submitterHandle,
    },
  };
}

/** Normalize GPU names/slugs so "NVIDIA GeForce RTX 3060" matches "rtx-3060-12gb". */
export function normalizeHardwareKey(value: string): string {
  return String(value ?? "")
    .toLowerCase()
    .replace(/\b(nvidia|geforce|amd|radeon|graphics|gpu|card)\b/g, " ")
    .replace(/\b\d+(?:\.\d+)?\s*(?:gb|gib|mb)\b/g, " ")
    .replace(/[^a-z0-9]+/g, "");
}

export function matchHardwareProfile(
  input: Pick<BenchmarkInput, "hardware_slug" | "gpu_label" | "vram_gib">,
  profiles: HardwareProfileLike[],
): HardwareProfileLike | null {
  if (!Array.isArray(profiles) || profiles.length === 0) return null;
  if (input.hardware_slug) {
    const lowerSlug = input.hardware_slug.toLowerCase();
    const exact = profiles.find((profile) => String(profile.slug ?? "").toLowerCase() === lowerSlug);
    if (exact) return exact;
  }
  const labelKey = normalizeHardwareKey(input.gpu_label);
  if (!labelKey || labelKey.length < 3) return null;
  const candidates = profiles.filter((profile) => {
    const nameKey = normalizeHardwareKey(String(profile.name ?? ""));
    const slugKey = normalizeHardwareKey(String(profile.slug ?? ""));
    const keys = [nameKey, slugKey].filter((key) => key.length >= 3);
    return keys.some((key) => key === labelKey || key.includes(labelKey) || labelKey.includes(key));
  });
  if (candidates.length === 0) return null;
  const perGpuVram = Number(input.vram_gib);
  candidates.sort((a, b) => {
    const aExact = normalizeHardwareKey(String(a.name ?? "")) === labelKey ? 0 : 1;
    const bExact = normalizeHardwareKey(String(b.name ?? "")) === labelKey ? 0 : 1;
    if (aExact !== bExact) return aExact - bExact;
    return Math.abs(Number(a.vram_gib ?? 0) - perGpuVram) - Math.abs(Number(b.vram_gib ?? 0) - perGpuVram);
  });
  return candidates[0];
}

/**
 * Rough theoretical decode ceiling from memory bandwidth (tok/s).
 * Total effective bandwidth is per-GPU bandwidth × GPU count.
 */
export function decodeCeilingForHardware(profile: HardwareProfileLike, gpuCount: number): number {
  const bandwidth = Math.max(0, Number(profile.bandwidth_gbps ?? 0));
  const count = Math.max(1, Number(gpuCount) || 1);
  return Number(((bandwidth * count) / MIN_ACTIVE_GIB_PER_DECODE_TOKEN).toFixed(1));
}

/**
 * Deterministic auto-moderation gate:
 *  - impossible values are rejected outright;
 *  - when a hardware profile matches, decode_tps above the rough bandwidth
 *    ceiling marks the row flagged_review with sanity notes;
 *  - otherwise the row is auto_verified.
 */
export function evaluatePhysics(
  input: Pick<BenchmarkInput, "gpu_count" | "vram_gib" | "prefill_tps" | "decode_tps" | "vram_used_gib">,
  matchedHardware: HardwareProfileLike | null,
): PhysicsEvaluation {
  const { decode_tps: decode, prefill_tps: prefill, vram_gib: vram, gpu_count: gpuCount, vram_used_gib: vramUsed } = input;
  if (!Number.isFinite(decode) || decode <= 0 || decode > MAX_DECODE_TPS) {
    return { ok: false, error: `decode_tps must be > 0 and <= ${MAX_DECODE_TPS}.` };
  }
  if (!Number.isFinite(prefill) || prefill <= 0 || prefill > MAX_PREFILL_TPS) {
    return { ok: false, error: `prefill_tps must be > 0 and <= ${MAX_PREFILL_TPS}.` };
  }
  if (!Number.isFinite(vram) || vram <= 0 || !Number.isFinite(gpuCount) || gpuCount < 1) {
    return { ok: false, error: "vram_gib and gpu_count must be positive." };
  }
  const vramBudget = vram * gpuCount;
  if (vramUsed !== null && vramUsed !== undefined) {
    if (!Number.isFinite(vramUsed) || vramUsed < 0) {
      return { ok: false, error: "vram_used_gib must be a non-negative number." };
    }
    if (vramUsed > vramBudget * VRAM_OVERHEAD_FACTOR + 1e-6) {
      return {
        ok: false,
        error: `vram_used_gib (${vramUsed}) exceeds GPU VRAM budget (${vramBudget} GiB × ${VRAM_OVERHEAD_FACTOR} overhead allowance).`,
      };
    }
  }

  if (matchedHardware && Number(matchedHardware.bandwidth_gbps) > 0) {
    const ceiling = decodeCeilingForHardware(matchedHardware, gpuCount);
    if (decode > ceiling) {
      return {
        ok: true,
        verification_status: "flagged_review",
        sanity_notes: `Decode ${decode} tok/s exceeds the rough memory-bandwidth ceiling (${ceiling} tok/s from ${matchedHardware.bandwidth_gbps} GB/s × ${gpuCount} GPU ÷ ${MIN_ACTIVE_GIB_PER_DECODE_TOKEN} GiB minimum active working set) for ${matchedHardware.slug}; flagged for human review.`,
      };
    }
    return {
      ok: true,
      verification_status: "auto_verified",
      sanity_notes: `Matched hardware_profiles/${matchedHardware.slug} (${matchedHardware.bandwidth_gbps} GB/s × ${gpuCount}); decode ${decode} tok/s is within the rough ${ceiling} tok/s bandwidth ceiling.`,
    };
  }

  return {
    ok: true,
    verification_status: "auto_verified",
    sanity_notes: "No matching hardware_profiles bandwidth entry; accepted within deterministic bounds.",
  };
}

function isAllowedOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return true; // CLI / curl submissions have no Origin header.
  try {
    const parsed = new URL(origin);
    const requestOrigin = new URL(request.url).origin;
    return parsed.origin === requestOrigin
      || parsed.origin === "https://thetracemanifest.com"
      || parsed.origin === "https://www.thetracemanifest.com";
  } catch {
    return false;
  }
}

function rateLimitKey(request: Request): string {
  const forwarded = request.headers.get("cf-connecting-ip")
    ?? request.headers.get("x-forwarded-for")?.split(",")[0]
    ?? request.headers.get("x-real-ip")
    ?? "anonymous";
  return forwarded.trim().slice(0, 64) || "anonymous";
}

function checkRateLimit(key: string, now = Date.now()): { ok: true } | { ok: false; retryAfter: number } {
  const existing = (rateBuckets.get(key) ?? []).filter((timestamp) => now - timestamp < RATE_WINDOW_MS);
  if (existing.length >= MAX_SUBMISSIONS_PER_WINDOW) {
    rateBuckets.set(key, existing);
    const retryAfter = Math.max(1, Math.ceil((RATE_WINDOW_MS - (now - existing[0])) / 1000));
    return { ok: false, retryAfter };
  }
  existing.push(now);
  rateBuckets.set(key, existing);
  if (rateBuckets.size > 5000) {
    for (const [bucketKey, timestamps] of rateBuckets) {
      if (timestamps.length === 0 || now - timestamps[timestamps.length - 1] > RATE_WINDOW_MS) {
        rateBuckets.delete(bucketKey);
      }
    }
  }
  return { ok: true };
}

export const POST: APIRoute = async ({ request, locals }) => {
  const env = (locals.runtime?.env ?? {}) as { DB?: D1Database };
  if (!env.DB) return errorResponse("Database unavailable.", 503);
  if (!isAllowedOrigin(request)) return errorResponse("Origin is not allowed to submit benchmarks.", 403);

  const contentLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
    return errorResponse("Request body is too large.", 413);
  }

  let rawBody: string;
  try {
    rawBody = await request.text();
  } catch {
    return errorResponse("Unable to read request body.", 400);
  }
  if (new TextEncoder().encode(rawBody).byteLength > MAX_BODY_BYTES) {
    return errorResponse("Request body is too large.", 413);
  }

  const limited = checkRateLimit(rateLimitKey(request));
  if (!limited.ok) {
    const headers = { ...NO_STORE_HEADERS, "Retry-After": String(limited.retryAfter) };
    return Response.json({ ok: false, error: "Too many submissions; please retry shortly." }, { status: 429, headers });
  }

  let parsedBody: unknown;
  try {
    parsedBody = JSON.parse(rawBody);
  } catch {
    return errorResponse("Invalid JSON payload.", 400);
  }

  const validated = validateBenchmarkInput(parsedBody);
  if (!validated.ok) return errorResponse(validated.error, 400);
  const input = validated.value;

  const sanitizedFlags = sanitizeLaunchFlags(input.launch_flags);
  if (sanitizedFlags.flags.length > MAX_LAUNCH_FLAGS_LENGTH) {
    return errorResponse(`launch_flags must be ${MAX_LAUNCH_FLAGS_LENGTH} characters or fewer after sanitization.`, 400);
  }
  input.launch_flags = sanitizedFlags.flags;

  let matchedHardware: HardwareProfileLike | null = null;
  try {
    const profiles = (await env.DB.prepare(
      "SELECT slug, name, vendor, vram_gib, bandwidth_gbps FROM hardware_profiles LIMIT 500",
    ).all<HardwareProfileLike>()).results;
    matchedHardware = matchHardwareProfile(input, profiles);
  } catch {
    // Pre-0083 schemas may not have hardware_profiles; bounds-only verification still applies.
  }

  const physics = evaluatePhysics(input, matchedHardware);
  if (!physics.ok) return errorResponse(physics.error, 400);

  const notes: string[] = [];
  if (sanitizedFlags.redacted) {
    notes.push(`Launch flags were sanitized before storage (removed: ${sanitizedFlags.redactions.join(", ")}).`);
  }
  if (physics.sanity_notes) notes.push(physics.sanity_notes);
  const sanityNotes = notes.join(" ").slice(0, 1000);

  const id = `cb_${crypto.randomUUID()}`;
  const hardwareSlug = matchedHardware?.slug ?? input.hardware_slug ?? null;

  try {
    await env.DB.prepare(
      `INSERT INTO community_benchmarks
        (id, hardware_slug, gpu_label, gpu_count, vram_gib, system_ram_gib, ram_spec, cpu_label, os_family,
         engine_slug, engine_version, model_name, quant_format, context_tokens, kv_quant, prefill_tps, decode_tps,
         vram_used_gib, ram_used_gib, launch_flags, submission_mode, verification_status, sanity_notes,
         submitter_handle, submitted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`,
    ).bind(
      id,
      hardwareSlug,
      input.gpu_label,
      input.gpu_count,
      input.vram_gib,
      input.system_ram_gib,
      input.ram_spec,
      input.cpu_label,
      input.os_family,
      input.engine_slug,
      input.engine_version,
      input.model_name,
      input.quant_format,
      input.context_tokens,
      input.kv_quant,
      input.prefill_tps,
      input.decode_tps,
      input.vram_used_gib,
      input.ram_used_gib,
      input.launch_flags,
      input.submission_mode,
      physics.verification_status,
      sanityNotes,
      input.submitter_handle,
    ).run();
  } catch {
    return errorResponse("Unable to save benchmark submission right now.", 500);
  }

  return Response.json({
    ok: true,
    id,
    verification_status: physics.verification_status,
    sanity_notes: sanityNotes,
    launch_flags_redacted: sanitizedFlags.redacted,
  }, { status: 201, headers: NO_STORE_HEADERS });
};
