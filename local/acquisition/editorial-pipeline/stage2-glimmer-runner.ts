#!/usr/bin/env node
/**
 * Stage 2 Deep Editorial Analyst Runner — Meta Muse Glimmer 1.5 30B INT4 on WorkerA (:8000)
 *
 * Coordinates WorkerA via the verified Workstation V3 launcher (`launch-selected.py`),
 * respects Workstation workload interlocks, processes queued Stage 1 JSON packets
 * sequentially at `reasoning_effort: "high"` with static prefix-cache-friendly
 * system prompt, writes final editorial Markdown separately from reasoning traces,
 * records full tok/s + latency telemetry, and optionally restores WorkerA's prior
 * preset when the queue empties.
 *
 * Usage:
 *   node --experimental-strip-types local/acquisition/editorial-pipeline/stage2-glimmer-runner.ts \
 *     --queue-dir /mnt/trace-data/local-acquisition/stage1-queue \
 *     --out-dir   /mnt/trace-data/local-acquisition/stage2-reports \
 *     [--ensure-launch] [--restore-preset] [--wait-minutes 0] [--held-dir ...]
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  formatPacketForStage2UserPrompt,
  REQUIRED_TRACE_HEADINGS,
  STAGE2_SYSTEM_PROMPT,
} from "./prompts.ts";
import type { EngramFeedbackProposal, GlimmerAssessmentTelemetry, TraceBriefingPacket } from "./types.ts";

export const GLIMMER_CONFIG = {
  baseUrl: process.env.TRACE_GLIMMER_BASE_URL ?? "http://127.0.0.1:8000/v1",
  model: process.env.TRACE_GLIMMER_MODEL ?? "muse-glimmer-1.5-30b-int4",
  launchScript:
    process.env.TRACE_GLIMMER_LAUNCH_SCRIPT ??
    "/home/user/Documents/ChatGPT/Project WorkerB/MUSE-GLIMMER-WORKERA-01/launch-selected.py",
  v3ApiBase: process.env.WORKSTATION_V3_API ?? "http://127.0.0.1:8780",
  requestDefaults: {
    reasoning_effort: "high" as const,
    chat_template_kwargs: { reasoning_effort: "high" as const },
    temperature: 1.0,
    top_p: 0.95,
    top_k: 64,
    min_p: 0.0,
    max_tokens: 18000,
  },
};

export const GLIMMER_MODEL_CONTEXT_MIN = 65536;
export const GLIMMER_ASSESS_TIMEOUT_MS = 15 * 60_000;
export const GLIMMER_CONDENSE_TIMEOUT_MS = 5 * 60_000;
export const GLIMMER_LOCK_NAME = "worker-active-glimmer";
export const GLIMMER_WAIT_INTERVAL_MS = 60_000;
export const DEFAULT_HELD_UPDATES_DIR = "/mnt/trace-data/local-acquisition/held-updates";

export const WORKERA_LOCK_NAMES = [
  "worker-active",
  "worker-active-nemochonk-1",
  "worker-active-nemochonk-2",
  GLIMMER_LOCK_NAME,
] as const;

export function defaultLockDir(): string {
  return process.env.TRACE_LAB01_STATE_DIR ?? join(process.env.HOME ?? "", ".local/state/lab01");
}

export type KillImpl = (pid: number, signal: number | string) => void;

function defaultKill(pid: number, signal: number | string): void {
  process.kill(pid, signal as any);
}

/** EPERM from kill(pid, 0) means the process is alive. */
export function isProcessAlive(pid: number, killImpl: KillImpl = defaultKill): boolean {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    killImpl(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException | undefined)?.code === "EPERM";
  }
}

function readLockPid(lockPath: string): number | null {
  try {
    const parts = readFileSync(lockPath, "utf8").trim().split(/\s+/);
    const pid = Number(parts.at(-1));
    return Number.isInteger(pid) && pid > 1 ? pid : null;
  } catch {
    return null;
  }
}

export function checkWorkerAInterlocks(options: {
  lockDir?: string;
  ignoreLock?: string;
  lockNames?: readonly string[];
  killImpl?: KillImpl;
} = {}): { ok: boolean; blockedBy: string[] } {
  const lockDir = options.lockDir ?? defaultLockDir();
  const ignore = options.ignoreLock ? resolve(options.ignoreLock) : null;
  const lockNames = options.lockNames ?? WORKERA_LOCK_NAMES;
  const blockedBy: string[] = [];
  for (const name of lockNames) {
    const lock = join(lockDir, name);
    if (ignore && resolve(lock) === ignore) continue;
    if (!existsSync(lock)) continue;
    const pid = readLockPid(lock);
    if (pid !== null && isProcessAlive(pid, options.killImpl ?? defaultKill)) {
      blockedBy.push(`${basename(lock)}(pid=${pid})`);
    }
  }
  return { ok: blockedBy.length === 0, blockedBy };
}

export interface GlimmerLockHandle {
  acquired: boolean;
  path: string;
  content: string;
  job: string;
  epoch: number;
  pid: number;
  existingPid?: number;
}

/**
 * Atomically create `worker-active-glimmer` with `wx`. A live existing pid
 * blocks acquisition; a dead (stale) pid is replaced.
 */
export function acquireGlimmerLock(options: {
  lockDir?: string;
  now?: () => Date;
  pid?: number;
  job?: string;
  killImpl?: KillImpl;
} = {}): GlimmerLockHandle {
  const lockDir = options.lockDir ?? defaultLockDir();
  const pid = options.pid ?? process.pid;
  const job = options.job ?? "trace-stage2";
  const epoch = Math.floor((options.now ?? (() => new Date()))().getTime() / 1000);
  const content = `${job} ${epoch} ${pid}`;
  const path = join(lockDir, GLIMMER_LOCK_NAME);
  const killImpl = options.killImpl ?? defaultKill;
  mkdirSync(lockDir, { recursive: true });

  const create = (): GlimmerLockHandle | null => {
    try {
      writeFileSync(path, content, { encoding: "utf8", flag: "wx" });
      return { acquired: true, path, content, job, epoch, pid };
    } catch (err) {
      if ((err as NodeJS.ErrnoException | undefined)?.code === "EEXIST") return null;
      throw err;
    }
  };

  const first = create();
  if (first) return first;

  const existingPid = readLockPid(path);
  if (existingPid !== null && isProcessAlive(existingPid, killImpl)) {
    return { acquired: false, path, content, job, epoch, pid, existingPid };
  }

  // Existing lock is stale (dead pid or malformed): replace it only now.
  try {
    rmSync(path, { force: true });
  } catch {
    // Fall through to the wx attempt, which decides the race.
  }
  const replacement = create();
  if (replacement) return replacement;
  return {
    acquired: false,
    path,
    content,
    job,
    epoch,
    pid,
    existingPid: readLockPid(path) ?? existingPid ?? undefined,
  };
}

/** Release the glimmer lock only if it still holds our exact content. */
export function releaseGlimmerLock(content: string, options: { lockDir?: string } = {}): boolean {
  const lockDir = options.lockDir ?? defaultLockDir();
  const path = join(lockDir, GLIMMER_LOCK_NAME);
  try {
    const current = readFileSync(path, "utf8").trim();
    if (current !== content.trim()) return false;
    rmSync(path, { force: true });
    return true;
  } catch {
    return false;
  }
}

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, "");
}

async function fetchJsonWithTimeout(
  url: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  init?: RequestInit,
): Promise<any | null> {
  try {
    const res = await fetchImpl(url, {
      ...init,
      method: init?.method ?? "GET",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

function modelEntries(json: any): any[] {
  if (Array.isArray(json)) return json;
  if (Array.isArray(json?.data)) return json.data;
  if (Array.isArray(json?.models)) return json.models;
  return [];
}

function modelIds(json: any): string[] {
  const ids = new Set<string>();
  const add = (value: unknown) => {
    if (typeof value === "string" && value.trim()) ids.add(value.trim());
  };
  add(json?.id);
  add(json?.model);
  add(json?.name);
  for (const entry of modelEntries(json)) {
    if (typeof entry === "string") add(entry);
    else if (entry && typeof entry === "object") {
      add(entry.id);
      add(entry.model);
      add(entry.name);
    }
  }
  return [...ids];
}

function modelIdMatches(id: string, model: string): boolean {
  const lowId = id.toLowerCase();
  const lowModel = model.toLowerCase();
  return lowId === lowModel || lowId.includes(lowModel);
}

const CONTEXT_KEYS = new Set([
  "n_ctx",
  "n_ctx_per_seq",
  "n_ctx_slot",
  "context_length",
  "max_context_length",
  "max_context",
  "context_window",
  "ctx_size",
  "max_model_len",
]);

function collectContextLengths(value: unknown, out: number[], depth = 0): void {
  if (depth > 10 || value === null || value === undefined) return;
  if (Array.isArray(value)) {
    for (const entry of value) collectContextLengths(entry, out, depth + 1);
    return;
  }
  if (typeof value !== "object") return;
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const normalizedKey = key.toLowerCase();
    if (CONTEXT_KEYS.has(normalizedKey)) {
      if (typeof child === "number" && Number.isFinite(child)) out.push(child);
      else if (typeof child === "string" && /^\d+$/.test(child.trim())) out.push(Number(child));
    }
    if (child && typeof child === "object") collectContextLengths(child, out, depth + 1);
  }
}

function servedGlimmerModels(modelsJson: any, model: string): any[] {
  const entries = modelEntries(modelsJson);
  const matching = entries.filter((entry) => {
    if (!entry || typeof entry !== "object") return false;
    return modelIds(entry).some((id) => modelIdMatches(id, model));
  });
  if (matching.length > 0) return matching;
  if (modelIds(modelsJson).some((id) => modelIdMatches(id, model))) return [modelsJson];
  return [];
}

export async function probeGlimmerReuse(options: {
  fetchImpl?: typeof fetch;
  baseUrl?: string;
  model?: string;
  timeoutMs?: number;
} = {}): Promise<{ served: boolean; context: number | null; reuse: boolean }> {
  const baseUrl = normalizeBaseUrl(options.baseUrl ?? GLIMMER_CONFIG.baseUrl);
  const model = options.model ?? GLIMMER_CONFIG.model;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 5000;
  const modelsJson = await fetchJsonWithTimeout(`${baseUrl}/models`, fetchImpl, timeoutMs);
  if (!modelsJson) return { served: false, context: null, reuse: false };
  const matching = servedGlimmerModels(modelsJson, model);
  if (matching.length === 0) return { served: false, context: null, reuse: false };

  const contexts: number[] = [];
  collectContextLengths(matching, contexts);
  let origin: string | null = null;
  try {
    origin = new URL(baseUrl).origin;
  } catch {
    origin = null;
  }
  if (origin) {
    const propsJson = await fetchJsonWithTimeout(`${origin}/props`, fetchImpl, timeoutMs);
    if (propsJson) collectContextLengths(propsJson, contexts);
  }
  // Smallest reported value wins. n_ctx_train is the model's trained limit, not
  // the loaded context, so it is deliberately not in CONTEXT_KEYS.
  const context = contexts.length > 0 ? Math.min(...contexts) : null;
  return {
    served: true,
    context,
    reuse: context !== null && context >= GLIMMER_MODEL_CONTEXT_MIN,
  };
}

export async function checkGpuBusy(options: {
  lockDir?: string;
  ignoreLock?: string;
  lockNames?: readonly string[];
  killImpl?: KillImpl;
  fetchImpl?: typeof fetch;
  baseUrl?: string;
  model?: string;
  probeTimeoutMs?: number;
} = {}): Promise<{ busy: boolean; blockedBy: string[] }> {
  const interlock = checkWorkerAInterlocks({
    lockDir: options.lockDir,
    ignoreLock: options.ignoreLock,
    lockNames: options.lockNames,
    killImpl: options.killImpl,
  });
  const blockedBy = [...interlock.blockedBy];
  const baseUrl = normalizeBaseUrl(options.baseUrl ?? GLIMMER_CONFIG.baseUrl);
  const model = options.model ?? GLIMMER_CONFIG.model;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.probeTimeoutMs ?? 5000;

  const modelsJson = await fetchJsonWithTimeout(`${baseUrl}/models`, fetchImpl, timeoutMs);
  if (modelsJson && servedGlimmerModels(modelsJson, model).length > 0) {
    let origin: string | null = null;
    try {
      origin = new URL(baseUrl).origin;
    } catch {
      origin = null;
    }
    if (origin) {
      const slotsJson = await fetchJsonWithTimeout(`${origin}/slots`, fetchImpl, timeoutMs);
      const slots = Array.isArray(slotsJson)
        ? slotsJson
        : Array.isArray(slotsJson?.slots)
          ? slotsJson.slots
          : [];
      if (slots.some((slot: any) => slot && typeof slot === "object" && slot.is_processing === true)) {
        blockedBy.push("slots(is_processing)");
      }
    }
  }
  return { busy: blockedBy.length > 0, blockedBy };
}

export function ensureGlimmerLoaded(options: { lockDir?: string; launchScript?: string } = {}): void {
  const interlock = checkWorkerAInterlocks({ lockDir: options.lockDir });
  if (!interlock.ok) {
    throw new Error(`WorkerA workload interlock active: ${interlock.blockedBy.join(", ")}`);
  }
  const out = execFileSync("python3", ["-B", options.launchScript ?? GLIMMER_CONFIG.launchScript], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 180_000,
  });
  console.log(`stage2-glimmer: launcher ready -> ${out.trim()}`);
}

/**
 * Loads WorkerA's production model again and waits until it is really ready.
 * The restore call only starts a load job. The new server can fail to bind the
 * port just after the old one closes, so a failed load is retried after the
 * port has had time to clear.
 */
export async function restoreWorkerAProductionPreset(options: {
  fetchImpl?: typeof fetch;
  v3ApiBase?: string;
  timeoutMs?: number;
  attempts?: number;
  retryDelayMs?: number;
  pollMs?: number;
  loadTimeoutMs?: number;
  /** Checked before each retry, so a job that has since claimed WorkerA is left alone. */
  mayRetry?: () => boolean;
} = {}): Promise<boolean> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const v3ApiBase = normalizeBaseUrl(options.v3ApiBase ?? GLIMMER_CONFIG.v3ApiBase);
  const signal = () => AbortSignal.timeout(options.timeoutMs ?? 30_000);
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const attempts = options.attempts ?? 3;
  const pollMs = options.pollMs ?? 5_000;
  const polls = Math.max(1, Math.ceil((options.loadTimeoutMs ?? 300_000) / Math.max(1, pollMs)));
  for (let attempt = 1; attempt <= attempts; attempt++) {
    let problem = "load did not finish in time";
    let stillLoading = false;
    try {
      const res = await fetchImpl(`${v3ApiBase}/api/production/restore`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ gpu: "workera" }),
        signal: signal(),
      });
      const started = (await res.json()) as { ok?: boolean; job_id?: string; already_loaded?: boolean; error?: string };
      if (!res.ok || started.ok === false) throw new Error(started.error ?? `HTTP ${res.status}`);
      if (started.already_loaded) {
        console.log("stage2-glimmer: workera production model already loaded");
        return true;
      }
      if (!started.job_id) throw new Error("no load job was started");
      stillLoading = true;
      for (let poll = 0; poll < polls; poll++) {
        const jobRes = await fetchImpl(`${v3ApiBase}/api/jobs/${encodeURIComponent(started.job_id)}`, { signal: signal() });
        const job = ((await jobRes.json()) as { job?: { status?: string; error?: string } }).job;
        if (job?.status === "ready") {
          console.log(`stage2-glimmer: workera production model ready (attempt ${attempt})`);
          return true;
        }
        if (job?.status === "failed") {
          stillLoading = false;
          problem = job.error ?? "load failed";
          break;
        }
        await wait(pollMs);
      }
    } catch (err) {
      problem = err instanceof Error ? err.message : String(err);
    }
    console.error(`stage2-glimmer: workera restore attempt ${attempt}/${attempts} failed (${problem})`);
    // Never start a second load on top of one that may still be running.
    if (stillLoading) break;
    if (attempt < attempts) {
      await wait(options.retryDelayMs ?? 65_000);
      if (options.mayRetry && !options.mayRetry()) {
        console.error("stage2-glimmer: workera restore stopped; another job is using the card");
        return false;
      }
    }
  }
  console.error("stage2-glimmer: WORKERA HAS NOT BEEN RESTORED; load the production model by hand");
  return false;
}

export async function assessPacketWithGlimmer(
  packet: TraceBriefingPacket,
  outDir: string,
  options: {
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    baseUrl?: string;
    model?: string;
    now?: () => Date;
  } = {},
): Promise<{ telemetry: GlimmerAssessmentTelemetry; assessmentPath: string; reasoningPath: string }> {
  mkdirSync(outDir, { recursive: true });
  const startedAt = (options.now ?? (() => new Date()))();
  const t0 = performance.now();
  const baseUrl = normalizeBaseUrl(options.baseUrl ?? GLIMMER_CONFIG.baseUrl);
  const model = options.model ?? GLIMMER_CONFIG.model;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? GLIMMER_ASSESS_TIMEOUT_MS;

  const body = {
    model,
    messages: [
      { role: "system", content: STAGE2_SYSTEM_PROMPT },
      { role: "user", content: formatPacketForStage2UserPrompt(packet) },
    ],
    ...GLIMMER_CONFIG.requestDefaults,
  };

  let lastErr: unknown = null;
  let data: any = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await fetchImpl(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        throw new Error(`Glimmer HTTP ${res.status}: ${errText.slice(0, 300)}`);
      }
      data = await res.json();
      lastErr = null;
      break;
    } catch (err) {
      lastErr = err;
      if (attempt < 2) await new Promise((r) => setTimeout(r, 3000));
    }
  }

  const elapsedS = Number(((performance.now() - t0) / 1000).toFixed(2));
  const completedAt = (options.now ?? (() => new Date()))();
  const safeId = packet.packet_id.replace(/[^A-Za-z0-9._-]+/g, "_");
  const assessmentPath = join(outDir, `${safeId}.assessment.md`);
  const reasoningPath = join(outDir, `${safeId}.reasoning.txt`);
  const telemetryPath = join(outDir, `${safeId}.telemetry.json`);

  if (lastErr || !data) {
    const telemetry: GlimmerAssessmentTelemetry = {
      packet_id: packet.packet_id,
      story_id: packet.story.story_id,
      model,
      endpoint: baseUrl,
      reasoning_effort: "high",
      started_at: startedAt.toISOString(),
      completed_at: completedAt.toISOString(),
      elapsed_s: elapsedS,
      prompt_tokens: 0,
      completion_tokens: 0,
      reasoning_chars: 0,
      final_chars: 0,
      prefill_tps: null,
      decode_tps: null,
      headings_valid: false,
      missing_headings: [...REQUIRED_TRACE_HEADINGS],
      cited_engram_ids: [],
      contradiction_flagged: false,
      status: "failed",
      error: lastErr instanceof Error ? lastErr.message : String(lastErr),
    };
    writeFileSync(telemetryPath, JSON.stringify(telemetry, null, 2) + "\n", "utf8");
    return { telemetry, assessmentPath, reasoningPath };
  }

  const msg = data?.choices?.[0]?.message ?? {};
  const finalContent = String(msg.content ?? "").trim();
  const reasoningContent = String(msg.reasoning_content ?? msg.reasoning ?? "").trim();
  const usage = data?.usage ?? {};
  const timings = data?.timings ?? {};

  const missingHeadings = REQUIRED_TRACE_HEADINGS.filter(
    (h) => !finalContent.toLowerCase().includes(h.toLowerCase()),
  );
  const citedEngramIds = packet.engram_rows
    .map((r) => r.row_id)
    .filter((id) => finalContent.includes(id));
  const contradictionFlagged = /\bcontradict(?:s|ion|ed|ing)?\b/i.test(finalContent);

  writeFileSync(assessmentPath, finalContent + "\n", "utf8");
  writeFileSync(reasoningPath, reasoningContent + "\n", "utf8");

  const promptTokens = Number(usage.prompt_tokens ?? timings.prompt_n ?? 0);
  const completionTokens = Number(usage.completion_tokens ?? timings.predicted_n ?? 0);
  const prefillTps =
    typeof timings.prompt_per_second === "number" ? Number(timings.prompt_per_second.toFixed(2)) : null;
  const decodeTps =
    typeof timings.predicted_per_second === "number"
      ? Number(timings.predicted_per_second.toFixed(2))
      : completionTokens > 0 && elapsedS > 0
        ? Number((completionTokens / elapsedS).toFixed(2))
        : null;

  const telemetry: GlimmerAssessmentTelemetry = {
    packet_id: packet.packet_id,
    story_id: packet.story.story_id,
    model,
    endpoint: baseUrl,
    reasoning_effort: "high",
    started_at: startedAt.toISOString(),
    completed_at: completedAt.toISOString(),
    elapsed_s: elapsedS,
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    reasoning_chars: reasoningContent.length,
    final_chars: finalContent.length,
    prefill_tps: prefillTps,
    decode_tps: decodeTps,
    headings_valid: missingHeadings.length === 0,
    missing_headings: missingHeadings,
    cited_engram_ids: citedEngramIds,
    contradiction_flagged: contradictionFlagged,
    status: missingHeadings.length === 0 ? "ok" : "failed",
    ...(missingHeadings.length === 0
      ? {}
      : { error: `Incomplete assessment; missing headings: ${missingHeadings.join(", ")}` }),
  };
  writeFileSync(telemetryPath, JSON.stringify(telemetry, null, 2) + "\n", "utf8");
  return { telemetry, assessmentPath, reasoningPath };
}

const REPO_ROOT = resolve(fileURLToPath(new URL("../../../", import.meta.url)));

function sqlStr(v: string): string {
  return `'${v.replaceAll("'", "''")}'`;
}

function extractWhyItMatters(markdown: string, fallback: string): string {
  const m = markdown.match(/Why should a TRACE reader care\?\*\*?\s*([^\n]+(?:\n(?!\s*[-#]).+)*)/i);
  if (m && m[1]) {
    return m[1].replace(/\s+/g, " ").trim().slice(0, 320);
  }
  return fallback.slice(0, 320);
}

export async function condenseAssessmentForPublication(
  packet: TraceBriefingPacket,
  fullAssessmentMd: string,
  feedbackDir = "/mnt/trace-data/local-acquisition/engram-feedback-queue",
  options: {
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    baseUrl?: string;
    model?: string;
    now?: () => Date;
  } = {},
): Promise<{ summary: string; editorialAnalysis: string; whyItMatters: string; proposalsEmitted: number }> {
  const fallbackSummary = (packet.verbatim_claims[0]?.quote ?? packet.story.headline)
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 320);
  const fallbackWhy = extractWhyItMatters(fullAssessmentMd, fallbackSummary);
  const allowProposals = (packet.hop_count ?? 1) < 2;
  const baseUrl = normalizeBaseUrl(options.baseUrl ?? GLIMMER_CONFIG.baseUrl);
  const model = options.model ?? GLIMMER_CONFIG.model;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? GLIMMER_CONDENSE_TIMEOUT_MS;
  const now = options.now ?? (() => new Date());
  let proposalsEmitted = 0;

  try {
    const res = await fetchImpl(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        temperature: 0.35,
        max_tokens: 1100,
        reasoning_effort: "low",
        chat_template_kwargs: { reasoning_effort: "low" },
        messages: [
          {
            role: "system",
            content:
              "You are a senior editor for The Trace Manifest. Distill a deep 17-question analyst dossier into concise, publication-ready prose for the website. Return ONLY strict JSON with keys: \"summary\" (2 crisp sentences max, <=45 words), \"editorial_analysis\" (EXACTLY 3 short, readable paragraphs separated by blank lines, ~180-240 words total, plain prose with NO markdown headings, NO bullet lists, and NO raw bracket IDs like [S1] or [ENGRAM-...]: Paragraph 1 = what changed & what is verified vs unverified/contradicted; Paragraph 2 = technical & local-hardware reality/limits; Paragraph 3 = why it matters & what TRACE is watching next), \"why_it_matters\" (1-2 punchy sentences, <=35 words)" +
              (allowProposals
                ? ", and \"engram_proposals\" (array of 0 to 2 objects ONLY if the story introduces a concrete new open-weight model or inference engine with explicit specs/URL missing from Engram: {\"target_table\":\"model_variants\"|\"inference_engines\",\"proposed_id\":\"slug\",\"proposed_fields\":{...},\"evidence_quote\":\"...\",\"source_url\":\"https://...\"}). Return [] if nothing new should enter Engram."
                : "."),
          },
          {
            role: "user",
            content: `Headline: ${packet.story.headline}\nURL: ${packet.story.canonical_url}\nSource: ${packet.story.source_name}\n\nFull 17-question TRACE dossier:\n${fullAssessmentMd.slice(0, 10000)}`,
          },
        ],
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.ok) {
      const data: any = await res.json();
      const raw = String(data?.choices?.[0]?.message?.content ?? "").trim();
      const s = raw.indexOf("{");
      const e = raw.lastIndexOf("}");
      if (s >= 0 && e > s) {
        const parsed = JSON.parse(raw.slice(s, e + 1));
        const summary = typeof parsed.summary === "string" && parsed.summary.trim().length > 20
          ? parsed.summary.trim().slice(0, 420)
          : fallbackSummary;
        const editorialAnalysis = typeof parsed.editorial_analysis === "string" && parsed.editorial_analysis.trim().length > 60
          ? parsed.editorial_analysis.trim().slice(0, 2200)
          : fallbackWhy;
        const whyItMatters = typeof parsed.why_it_matters === "string" && parsed.why_it_matters.trim().length > 20
          ? parsed.why_it_matters.trim().slice(0, 320)
          : fallbackWhy;

        if (allowProposals && Array.isArray(parsed.engram_proposals) && parsed.engram_proposals.length > 0) {
          mkdirSync(feedbackDir, { recursive: true });
          for (const rawProp of parsed.engram_proposals.slice(0, 2)) {
            if (!rawProp || typeof rawProp !== "object") continue;
            const table = rawProp.target_table === "inference_engines" ? "inference_engines" : rawProp.target_table === "model_variants" ? "model_variants" : null;
            const pid = String(rawProp.proposed_id ?? "").toLowerCase().replace(/[^a-z0-9-]+/g, "-").slice(0, 64);
            const srcUrl = String(rawProp.source_url ?? packet.story.canonical_url ?? "");
            if (!table || pid.length < 3 || !/^https?:\/\//i.test(srcUrl)) continue;
            const prop: EngramFeedbackProposal = {
              proposal_id: `prop-${table}-${pid}`,
              origin_story_id: packet.story.story_id,
              origin_story_db_id: packet.update_of_story_id ?? packet.story_db_id ?? null,
              origin_url: packet.story.canonical_url,
              origin_headline: packet.story.headline,
              target_table: table,
              action: "add",
              proposed_id: pid,
              proposed_fields: typeof rawProp.proposed_fields === "object" && rawProp.proposed_fields ? rawProp.proposed_fields : {},
              evidence_quote: String(rawProp.evidence_quote ?? summary).slice(0, 400),
              source_url: srcUrl,
              hop_count: packet.hop_count ?? 1,
              created_at: now().toISOString(),
            };
            const pFile = join(feedbackDir, `${prop.proposal_id}.json`);
            if (!existsSync(pFile)) {
              writeFileSync(pFile, JSON.stringify(prop, null, 2) + "\n", "utf8");
              proposalsEmitted += 1;
            }
          }
        }
        return { summary, editorialAnalysis, whyItMatters, proposalsEmitted };
      }
    }
  } catch {
    // Graceful fallback if condensation fails
  }
  return { summary: fallbackSummary, editorialAnalysis: fallbackWhy, whyItMatters: fallbackWhy, proposalsEmitted };
}

export interface StageCondensed {
  summary: string;
  editorialAnalysis: string;
  whyItMatters: string;
}

export interface StageSqlInput {
  packet: TraceBriefingPacket;
  condensed: StageCondensed;
  fullDossier: string;
  today: string;
  options?: { updatePublished?: boolean; storyDbId?: number };
}

export interface StageSqlResult {
  sql: string;
  held: boolean;
  addendum?: string;
  dossierAddendum?: string;
}

/**
 * Pure SQL construction for staging an assessment. Published/withdrawn rows are
 * never modified unless the explicit `updatePublished` backfill option is used.
 */
export function buildStageAssessmentSql(input: StageSqlInput): StageSqlResult {
  const { packet, condensed, fullDossier, today } = input;
  const options = input.options;
  const headline = packet.story.headline.trim().slice(0, 180);
  const url = packet.story.canonical_url.trim();
  const pubSql = packet.story.published_at ? sqlStr(packet.story.published_at) : "datetime('now')";
  const ev = packet.story.source_class === "primary_research"
    ? "provisionally_supported"
    : packet.story.source_class === "community_reported"
      ? "community_reported"
      : "vendor_reported";

  if (packet.update_of_story_id) {
    const addendum = `\n\nUpdate (${today} — verified Engram addition):\n${condensed.editorialAnalysis}`;
    const dossierAddendum = `\n\n---\n### Update (${today})\n${fullDossier}`;
    const sql = `UPDATE story_clusters SET editorial_analysis = COALESCE(editorial_analysis, '') || ${sqlStr(addendum)}, full_assessment_md = COALESCE(full_assessment_md, '') || ${sqlStr(dossierAddendum)}, updated_at = datetime('now') WHERE id = ${Number(packet.update_of_story_id)} AND publication_status = 'review';`;
    return { sql, held: true, addendum, dossierAddendum };
  }

  if (options?.updatePublished && options?.storyDbId) {
    const sql = `UPDATE story_clusters SET editorial_analysis = ${sqlStr(condensed.editorialAnalysis)}, why_it_matters = ${sqlStr(condensed.whyItMatters)}, full_assessment_md = ${sqlStr(fullDossier)}, updated_at = datetime('now') WHERE id = ${Number(options.storyDbId)};`;
    return { sql, held: false };
  }

  if (packet.story_db_id !== undefined && packet.story_db_id !== null) {
    const id = Number(packet.story_db_id);
    const sql = `UPDATE story_clusters SET summary = ${sqlStr(condensed.summary)}, editorial_analysis = ${sqlStr(condensed.editorialAnalysis)}, why_it_matters = ${sqlStr(condensed.whyItMatters)}, full_assessment_md = ${sqlStr(fullDossier)}, updated_at = datetime('now') WHERE id = ${id} AND publication_status = 'review';`;
    return { sql, held: false };
  }

  const sql = [
    `INSERT INTO story_clusters (title, canonical_url, topic, source_class, evidence_status, publication_status, needs_human_review, is_published, summary, editorial_analysis, why_it_matters, full_assessment_md, published_at, created_at, updated_at)`,
    `SELECT ${sqlStr(headline)}, ${sqlStr(url)}, ${sqlStr(packet.story.topic)}, ${sqlStr(packet.story.source_class)}, ${sqlStr(ev)}, 'review', 1, 0, ${sqlStr(condensed.summary)}, ${sqlStr(condensed.editorialAnalysis)}, ${sqlStr(condensed.whyItMatters)}, ${sqlStr(fullDossier)}, ${pubSql}, datetime('now'), datetime('now')`,
    `WHERE NOT EXISTS (SELECT 1 FROM story_clusters WHERE canonical_url = ${sqlStr(url)});`,
    `UPDATE story_clusters SET summary = ${sqlStr(condensed.summary)}, editorial_analysis = ${sqlStr(condensed.editorialAnalysis)}, why_it_matters = ${sqlStr(condensed.whyItMatters)}, full_assessment_md = ${sqlStr(fullDossier)}, topic = ${sqlStr(packet.story.topic)}, source_class = ${sqlStr(packet.story.source_class)}, updated_at = datetime('now') WHERE canonical_url = ${sqlStr(url)} AND publication_status = 'review';`,
  ].join("\n");
  return { sql, held: false };
}

export const buildStageSql = buildStageAssessmentSql;

export interface StageAssessmentOptions {
  updatePublished?: boolean;
  storyDbId?: number;
  heldDir?: string;
  now?: () => Date;
  fetchImpl?: typeof fetch;
  baseUrl?: string;
  model?: string;
  execImpl?: (sql: string, db: string) => void;
  condenseImpl?: (
    packet: TraceBriefingPacket,
    assessmentMarkdown: string,
    feedbackDir?: string,
    options?: Record<string, unknown>,
  ) => Promise<{ summary: string; editorialAnalysis: string; whyItMatters: string; proposalsEmitted: number }>;
}

/**
 * Stage or enrich a story_clusters row in Production D1 (`publication_status = 'review'`,
 * mandatory human approval preserved) with a concise 3-paragraph published summary in
 * `editorial_analysis` and the full 17-question dossier preserved in `full_assessment_md`.
 * If `packet.update_of_story_id` is set (Night N+1 verified Engram update), appends a
 * dated "Update (YYYY-MM-DD)" addendum only onto a review row and always writes a held
 * update proposal for a person to apply to a published story.
 */
export async function stageAssessmentToMorningDesk(
  packet: TraceBriefingPacket,
  assessmentMarkdown: string,
  db = "trace-manifest-db",
  options: StageAssessmentOptions = {},
): Promise<{ staged: boolean; db: string; summaryLen: number; analysisLen: number; fullLen: number; proposalsEmitted: number; held: boolean }> {
  const now = options.now ?? (() => new Date());
  const condensed = options.condenseImpl
    ? await options.condenseImpl(packet, assessmentMarkdown)
    : await condenseAssessmentForPublication(
        packet,
        assessmentMarkdown,
        "/mnt/trace-data/local-acquisition/engram-feedback-queue",
        { fetchImpl: options.fetchImpl, baseUrl: options.baseUrl, model: options.model, now },
      );
  const fullDossier = assessmentMarkdown.trim().slice(0, 16000);
  const created = now();
  const today = created.toISOString().slice(0, 10);
  const built = buildStageAssessmentSql({
    packet,
    condensed,
    fullDossier,
    today,
    options: { updatePublished: options.updatePublished, storyDbId: options.storyDbId },
  });

  if (built.held) {
    const heldDir = options.heldDir ?? DEFAULT_HELD_UPDATES_DIR;
    mkdirSync(heldDir, { recursive: true });
    const timestamp = created.toISOString().replace(/[:.]/g, "-");
    const heldFile = join(heldDir, `upd-${Number(packet.update_of_story_id)}-${timestamp}.json`);
    const heldRecord = {
      story_id: Number(packet.update_of_story_id),
      headline: packet.story.headline.trim().slice(0, 180),
      url: packet.story.canonical_url.trim(),
      addendum: built.addendum ?? "",
      dossier_addendum: built.dossierAddendum ?? "",
      created_at: created.toISOString(),
    };
    writeFileSync(heldFile, JSON.stringify(heldRecord, null, 2) + "\n", "utf8");
  }

  if (options.execImpl) {
    options.execImpl(built.sql, db);
  } else {
    const dir = mkdtempSync(join(tmpdir(), "trace-stage2-desk-"));
    try {
      const file = join(dir, "stage.sql");
      writeFileSync(file, built.sql + "\n", "utf8");
      execFileSync(
        "npx",
        ["wrangler", "d1", "execute", db, "--remote", "--yes", `--file=${file}`],
        { cwd: REPO_ROOT, encoding: "utf8", maxBuffer: 16 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] },
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  return {
    staged: true,
    db,
    summaryLen: condensed.summary.length,
    analysisLen: condensed.editorialAnalysis.length,
    fullLen: fullDossier.length,
    proposalsEmitted: condensed.proposalsEmitted ?? 0,
    held: built.held,
  };
}

export interface DeferredResult {
  ok: true;
  processed: 0;
  deferred: true;
  blockedBy: string[];
}

export interface Stage2RunResult {
  ok: boolean;
  processed: number;
  deferred?: true;
  blockedBy?: string[];
  message?: string;
  succeeded?: number;
  failed?: number;
  results?: Array<GlimmerAssessmentTelemetry & { desk_staged?: boolean }>;
}

export interface Stage2RunOptions {
  queueDir?: string;
  outDir?: string;
  doneDir?: string;
  failedDir?: string;
  db?: string;
  heldDir?: string;
  ensureLaunch?: boolean;
  restorePreset?: boolean;
  stageDesk?: boolean;
  waitMinutes?: number;
  lockDir?: string;
  baseUrl?: string;
  model?: string;
  v3ApiBase?: string;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  fetchImpl?: typeof fetch;
  launchImpl?: () => void | Promise<void>;
  restoreImpl?: () => Promise<void>;
  stageAssessmentImpl?: typeof stageAssessmentToMorningDesk;
  assessImpl?: typeof assessPacketWithGlimmer;
  killImpl?: KillImpl;
  log?: (message: string) => void;
  registerSignals?: boolean;
}

function failureTelemetry(
  packetId: string,
  storyId: string,
  error: string,
  model: string,
  endpoint: string,
  now: () => Date,
): GlimmerAssessmentTelemetry {
  const stamp = now().toISOString();
  return {
    packet_id: packetId,
    story_id: storyId,
    model,
    endpoint,
    reasoning_effort: "high",
    started_at: stamp,
    completed_at: stamp,
    elapsed_s: 0,
    prompt_tokens: 0,
    completion_tokens: 0,
    reasoning_chars: 0,
    final_chars: 0,
    prefill_tps: null,
    decode_tps: null,
    headings_valid: false,
    missing_headings: [...REQUIRED_TRACE_HEADINGS],
    cited_engram_ids: [],
    contradiction_flagged: false,
    status: "failed",
    error,
  };
}

export async function runStage2Glimmer(options: Stage2RunOptions = {}): Promise<Stage2RunResult | DeferredResult> {
  const queueDir = options.queueDir ?? "/mnt/trace-data/local-acquisition/stage1-queue";
  const outDir = options.outDir ?? "/mnt/trace-data/local-acquisition/stage2-reports";
  const doneDir = options.doneDir ?? join(queueDir, "done");
  const failedDir = options.failedDir ?? join(queueDir, "failed");
  const dbName = options.db ?? "trace-manifest-db";
  const heldDir = options.heldDir ?? DEFAULT_HELD_UPDATES_DIR;
  const baseUrl = normalizeBaseUrl(options.baseUrl ?? GLIMMER_CONFIG.baseUrl);
  const model = options.model ?? GLIMMER_CONFIG.model;
  const lockDir = options.lockDir ?? defaultLockDir();
  const glimmerLockPath = join(lockDir, GLIMMER_LOCK_NAME);
  const now = options.now ?? (() => new Date());
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const log = options.log ?? ((message: string) => console.log(message));
  const waitMinutes = Math.max(0, Number(options.waitMinutes ?? 0) || 0);

  let ranLauncher = false;
  let heldLockContent: string | null = null;
  let cleaned = false;

  const cleanup = async () => {
    if (cleaned) return;
    cleaned = true;
    if (heldLockContent) {
      releaseGlimmerLock(heldLockContent, { lockDir });
      heldLockContent = null;
    }
    if (options.restorePreset && ranLauncher) {
      const interlock = checkWorkerAInterlocks({ lockDir, killImpl: options.killImpl });
      if (interlock.ok) {
        if (options.restoreImpl) await options.restoreImpl();
        else await restoreWorkerAProductionPreset({
          fetchImpl,
          v3ApiBase: options.v3ApiBase,
          mayRetry: () => checkWorkerAInterlocks({ lockDir, killImpl: options.killImpl }).ok,
        });
      } else {
        log(`stage2-glimmer: restore skipped; other interlock active: ${interlock.blockedBy.join(", ")}`);
      }
    }
  };

  const signalHandlers: Array<{ signal: NodeJS.Signals; handler: () => void }> = [];
  if (options.registerSignals !== false) {
    for (const signal of ["SIGTERM", "SIGINT"] as const) {
      const handler = () => {
        void cleanup().finally(() => {
          process.exit(signal === "SIGINT" ? 130 : 143);
        });
      };
      process.once(signal, handler);
      signalHandlers.push({ signal, handler });
    }
  }

  try {
    mkdirSync(queueDir, { recursive: true });
    mkdirSync(outDir, { recursive: true });
    mkdirSync(doneDir, { recursive: true });
    mkdirSync(failedDir, { recursive: true });

    const files = readdirSync(queueDir)
      .filter((f) => f.endsWith(".json"))
      .sort();
    if (files.length === 0) {
      return { ok: true, processed: 0, message: "Stage 1 queue is empty." };
    }

    let remainingMs = waitMinutes * GLIMMER_WAIT_INTERVAL_MS;
    while (true) {
      const busy = await checkGpuBusy({
        lockDir,
        killImpl: options.killImpl,
        fetchImpl,
        baseUrl,
        model,
      });
      if (!busy.busy) break;
      if (remainingMs <= 0) {
        return { ok: true, processed: 0, deferred: true, blockedBy: busy.blockedBy };
      }
      const step = Math.min(GLIMMER_WAIT_INTERVAL_MS, remainingMs);
      await sleep(step);
      remainingMs -= step;
    }

    if (options.ensureLaunch) {
      const probe = await probeGlimmerReuse({ fetchImpl, baseUrl, model });
      if (probe.reuse) {
        log(
          `stage2-glimmer: reusing already-served ${model} (context=${probe.context}); launcher not called`,
        );
      } else {
        const pre = checkWorkerAInterlocks({ lockDir, killImpl: options.killImpl });
        if (!pre.ok) {
          return { ok: true, processed: 0, deferred: true, blockedBy: pre.blockedBy };
        }
        try {
          if (options.launchImpl) await options.launchImpl();
          else ensureGlimmerLoaded({ lockDir });
          ranLauncher = true;
        } catch (err) {
          // The launcher stops the old model first. If it then failed and nothing
          // is being served, let cleanup put the production model back.
          const served = await fetchJsonWithTimeout(`${baseUrl}/models`, fetchImpl, 5000);
          ranLauncher = served === null;
          throw err;
        }
      }
    }

    const acquired = acquireGlimmerLock({ lockDir, now, killImpl: options.killImpl });
    if (!acquired.acquired) {
      return {
        ok: true,
        processed: 0,
        deferred: true,
        blockedBy: [`${GLIMMER_LOCK_NAME}(pid=${acquired.existingPid ?? "?"})`],
      };
    }
    heldLockContent = acquired.content;

    // Re-check every interlock right after acquiring; losing this race defers.
    const race = await checkGpuBusy({
      lockDir,
      ignoreLock: glimmerLockPath,
      killImpl: options.killImpl,
      fetchImpl,
      baseUrl,
      model,
    });
    if (race.busy) {
      return { ok: true, processed: 0, deferred: true, blockedBy: race.blockedBy };
    }

    const results: Array<GlimmerAssessmentTelemetry & { desk_staged?: boolean }> = [];
    for (const file of files) {
      const fullPath = join(queueDir, file);
      let packet: TraceBriefingPacket;
      try {
        packet = JSON.parse(readFileSync(fullPath, "utf8")) as TraceBriefingPacket;
        if (!packet || typeof packet !== "object" || typeof packet.packet_id !== "string" || !packet.story) {
          throw new Error("Invalid packet structure");
        }
      } catch (err) {
        try {
          renameSync(fullPath, join(failedDir, file));
        } catch {
          // Best-effort move; report as failed below.
        }
        const message = err instanceof Error ? err.message : String(err);
        results.push({
          ...failureTelemetry(file, file, `Invalid packet JSON: ${message}`, model, baseUrl, now),
          desk_staged: false,
        });
        continue;
      }

      try {
        const assess = options.assessImpl ?? assessPacketWithGlimmer;
        const { telemetry, assessmentPath } = await assess(packet, outDir, {
          fetchImpl,
          baseUrl,
          model,
          now,
        });
        let finalTelemetry: GlimmerAssessmentTelemetry = telemetry;
        let deskStaged = false;
        if (telemetry.status === "ok" && options.stageDesk && existsSync(assessmentPath)) {
          const md = readFileSync(assessmentPath, "utf8");
          try {
            const stageFn = options.stageAssessmentImpl ?? stageAssessmentToMorningDesk;
            const staged = await stageFn(packet, md, dbName, {
              heldDir,
              now,
              fetchImpl,
              baseUrl,
              model,
            });
            deskStaged = staged.staged;
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            finalTelemetry = {
              ...telemetry,
              status: "failed",
              error: `Desk staging failed: ${message}`,
            };
          }
        }
        results.push({ ...finalTelemetry, desk_staged: deskStaged });
        renameSync(fullPath, join(finalTelemetry.status === "ok" ? doneDir : failedDir, file));
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        try {
          renameSync(fullPath, join(failedDir, file));
        } catch {
          // Best-effort move; report as failed below.
        }
        results.push({
          ...failureTelemetry(packet.packet_id, packet.story.story_id, message, model, baseUrl, now),
          desk_staged: false,
        });
      }
    }

    return {
      ok: results.every((r) => r.status === "ok"),
      processed: results.length,
      succeeded: results.filter((r) => r.status === "ok").length,
      failed: results.filter((r) => r.status === "failed").length,
      results,
    };
  } finally {
    for (const { signal, handler } of signalHandlers) process.removeListener(signal, handler);
    await cleanup();
  }
}

async function main() {
  const args = process.argv.slice(2);
  const getArg = (flag: string, fallback: string) => {
    const i = args.indexOf(flag);
    return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
  };
  const result = await runStage2Glimmer({
    queueDir: getArg("--queue-dir", "/mnt/trace-data/local-acquisition/stage1-queue"),
    outDir: getArg("--out-dir", "/mnt/trace-data/local-acquisition/stage2-reports"),
    heldDir: getArg("--held-dir", DEFAULT_HELD_UPDATES_DIR),
    db: getArg("--db", "trace-manifest-db"),
    ensureLaunch: args.includes("--ensure-launch"),
    restorePreset: args.includes("--restore-preset"),
    stageDesk: args.includes("--stage-desk"),
    waitMinutes: Math.max(0, Number(getArg("--wait-minutes", "0")) || 0),
  });
  if ("deferred" in result && result.deferred) {
    console.log(JSON.stringify(result));
  } else {
    console.log(JSON.stringify(result, null, 2));
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
