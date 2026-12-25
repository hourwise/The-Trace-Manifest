import type { APIRoute } from "astro";
import { buildConfig } from "../../../ai/config";
import { askTrace, hashPrivateIdentifier, type AskTracePayload, type TraceAIRuntimeEnvironment } from "../../../ai/trace-model-gateway";
import { DurableAIGovernance } from "../../../ai/durable-governance";
import { validateTaskInput } from "../../../ai/schemas";
import { retrievePublishedEvidence, retrieveApprovedKnowledge } from "../../../lib/server/ask-evidence";
import { buildAskTraceDecisionPacket } from "../../../lib/server/ask-trace-decision";
import { answerFromEngramMatrix, parseHardwareEngramIntent, type DeterministicEngramAnswer, type HardwareContext } from "../../../lib/server/ask-engram";
import { answerFromPublishedDesk, type DeterministicDeskAnswer } from "../../../lib/server/ask-desk";
import { isTechnicalQuestion } from "../../../lib/server/technical-library";
import { isAnswerEligibleEvidence } from "../../../ai/task-policy";
import { corsHeaders, isAllowedOrigin, type OriginPolicyEnvironment } from "../../../security/origin-policy";

export const prerender = false;

const MAX_BODY_BYTES = 16 * 1024;
const IDEMPOTENCY_PATTERN = /^[A-Za-z0-9._:-]{16,128}$/;

type AskEnvironment = TraceAIRuntimeEnvironment & OriginPolicyEnvironment & {
  TRACE_VISITOR_HASH_SECRET?: string;
};

interface AskTraceRequest { question: string; hardwareContext?: HardwareContext }

const ALLOWED_HARDWARE_CONTEXT_KEYS = new Set([
  "gpuModel", "hardwareSlug", "gpuCount", "vramGib", "systemRamGib", "ramSpec",
  "cpu", "storageGib", "storageType", "os", "targetModel", "contextTokens",
  "kvQuant", "onlyAbliterated", "engineSlugs",
]);

function validateHardwareContext(raw: unknown): HardwareContext | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.some((key) => !ALLOWED_HARDWARE_CONTEXT_KEYS.has(key))) return null;
  const out: HardwareContext = {};
  const str = (v: unknown): string | null | undefined => (v === null || v === undefined) ? v as null | undefined : (typeof v === "string" && v.length <= 120 ? v.trim() : undefined);
  const num = (v: unknown): number | null | undefined => (v === null || v === undefined) ? v as null | undefined : (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1_000_000 ? v : undefined);
  out.gpuModel = str(record.gpuModel);
  out.hardwareSlug = str(record.hardwareSlug);
  out.gpuCount = typeof record.gpuCount === "number" && Number.isSafeInteger(record.gpuCount) && record.gpuCount >= 1 && record.gpuCount <= 8 ? record.gpuCount : undefined;
  out.vramGib = num(record.vramGib);
  out.systemRamGib = num(record.systemRamGib);
  out.ramSpec = str(record.ramSpec);
  out.cpu = str(record.cpu);
  out.storageGib = num(record.storageGib);
  out.storageType = str(record.storageType);
  out.os = str(record.os);
  out.targetModel = str(record.targetModel);
  out.contextTokens = num(record.contextTokens);
  if (record.kvQuant === "fp16" || record.kvQuant === "q8" || record.kvQuant === "fp8") out.kvQuant = record.kvQuant;
  if (typeof record.onlyAbliterated === "boolean") out.onlyAbliterated = record.onlyAbliterated;
  if (Array.isArray(record.engineSlugs)) {
    out.engineSlugs = record.engineSlugs.filter((item): item is string => typeof item === "string" && item.length <= 40).slice(0, 8);
  }
  return out;
}

export function validateAskBody(body: unknown, maximumLength = 1_000):
  | { valid: true; data: AskTraceRequest }
  | { valid: false; error: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { valid: false, error: "Request body must be a JSON object." };
  }
  const data = body as Record<string, unknown>;
  if (Object.keys(data).some((key) => key !== "question" && key !== "hardwareContext")) return { valid: false, error: "Unexpected request field." };
  if (typeof data.question !== "string") return { valid: false, error: "question is required." };
  const question = data.question.normalize("NFKC").replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim();
  if (!question) return { valid: false, error: "question must not be empty." };
  if (question.length > maximumLength) return { valid: false, error: `question must be ${maximumLength.toLocaleString("en-GB")} characters or fewer.` };
  let hardwareContext: HardwareContext | undefined;
  if (data.hardwareContext !== undefined) {
    const validated = validateHardwareContext(data.hardwareContext);
    if (!validated) return { valid: false, error: "hardwareContext is malformed." };
    hardwareContext = validated;
  }
  return { valid: true, data: hardwareContext ? { question, hardwareContext } : { question } };
}

async function readBoundedJson(request: Request): Promise<{ body?: unknown; error?: string; status?: number }> {
  const declaredLength = Number(request.headers.get("Content-Length") ?? "0");
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) return { error: "Request body too large.", status: 413 };
  if (!request.body) return { error: "Invalid JSON.", status: 400 };

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_BODY_BYTES) {
        await reader.cancel();
        return { error: "Request body too large.", status: 413 };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return { body: JSON.parse(new TextDecoder().decode(bytes)) };
  } catch {
    return { error: "Invalid JSON.", status: 400 };
  }
}

function json(message: unknown, status: number, headers: Record<string, string>, requestId?: string): Response {
  return Response.json(message, {
    status,
    headers: {
      ...headers,
      "Cache-Control": "no-store",
      ...(requestId ? { "X-Request-Id": requestId } : {}),
    },
  });
}

async function visitorIdentity(request: Request, env: AskEnvironment, dayKey: string): Promise<string | null> {
  const secret = env.TRACE_VISITOR_HASH_SECRET ?? "";
  const production = env.TRACE_ENVIRONMENT === "production";
  if (secret.length < 32) return null;
  const cloudflareIp = request.headers.get("CF-Connecting-IP")?.trim();
  if (production && !cloudflareIp) return null;
  const networkIdentity = cloudflareIp || `${new URL(request.url).hostname}:development`;
  return hashPrivateIdentifier(`${secret}:${dayKey}:${networkIdentity}`);
}

/**
 * Complete an Engram answer through the same durable governance used by Ask
 * TRACE. There is deliberately no reserve/startProvider/settle path here:
 * this branch is model-free, while idempotency, quotas, leases and audit
 * records remain identical to the existing no-model completion path.
 */
async function handleDeterministicEngramRequest(
  env: AskEnvironment,
  config: ReturnType<typeof buildConfig>,
  engram: DeterministicEngramAnswer | DeterministicDeskAnswer,
  question: string,
  requestId: string,
  idempotencyKeyHash: string,
  visitorHash: string,
  questionHash: string,
  dayKey: string,
  originHeaders: Record<string, string>,
): Promise<Response> {
  const db = env.DB!;
  const governance = new DurableAIGovernance(db);
  try {
    const evidenceIds = engram.citations.flatMap((citation) => [
      citation.sourceId,
      ...(citation.claimId ? [citation.claimId] : []),
    ]);
    const begin = await governance.begin({
      requestId,
      idempotencyKeyHash,
      visitorHash,
      questionHash,
      taskType: "ask_trace",
      evidenceIds,
    });
    if (begin.status === "duplicate_completed") {
      const replay = begin.response as AskTracePayload;
      return json(replay, 200, originHeaders, replay.requestId ?? requestId);
    }
    if (begin.status === "duplicate_in_progress") {
      return json({ message: "The original request is still processing.", requestId: begin.requestId }, 409, originHeaders, begin.requestId);
    }
    if (begin.status === "duplicate_terminal") {
      return json({ message: begin.message, requestId }, 422, originHeaders, requestId);
    }

    const quota = await governance.consumeQuota(requestId, visitorHash, dayKey, config.dailyPublicQuestionsPerVisitor);
    if (quota !== "accepted") {
      const retryAfter = quota === "daily_limit" ? "86400" : "30";
      return json({
        message: quota === "concurrency_limit" ? "Another question is already processing." : "Daily question limit reached.",
        requestId,
      }, 429, { ...originHeaders, "Retry-After": retryAfter }, requestId);
    }

    const inputValidation = validateTaskInput({
      taskType: "ask_trace",
      question,
      evidenceExcerpts: [],
      maxOutputTokens: config.maxOutputTokens,
    }, "ask_trace");
    if (!inputValidation.valid) {
      await governance.reject(requestId, "Request validation failed.");
      return json({ message: "Request validation failed.", requestId }, 422, originHeaders, requestId);
    }
    await governance.validate(requestId);
    const payload = { ...engram, requestId } as AskTracePayload & DeterministicEngramAnswer;
    await governance.completeWithoutModel(requestId, payload);
    return json(payload, 200, originHeaders, requestId);
  } catch {
    console.error(JSON.stringify({ message: "Ask TRACE Engram request failed closed", requestId }));
    return json({ message: "Ask TRACE is temporarily unavailable.", requestId }, 503, originHeaders, requestId);
  }
}

export async function handleAskRequest(request: Request, env: AskEnvironment): Promise<Response> {
  const originHeaders = corsHeaders(request, env, "POST, OPTIONS");
  const origin = request.headers.get("Origin");
  if (!isAllowedOrigin(origin, env)) return json({ error: "Origin rejected." }, 403, originHeaders);
  if (request.method !== "POST") return json({ error: "Method not allowed." }, 405, originHeaders);
  if (!(request.headers.get("Content-Type") ?? "").toLowerCase().startsWith("application/json")) {
    return json({ error: "Content-Type must be application/json." }, 415, originHeaders);
  }

  const parsed = await readBoundedJson(request);
  if (parsed.error) return json({ error: parsed.error }, parsed.status ?? 400, originHeaders);

  let config;
  try {
    config = buildConfig(env);
  } catch {
    return json({ message: "Ask TRACE is not configured." }, 503, originHeaders);
  }
  const validation = validateAskBody(parsed.body, config.maxQuestionLength);
  if (!validation.valid) return json({ error: validation.error }, 400, originHeaders);
  if (!config.publicAskTraceEnabled || config.globalKillSwitch) {
    return json({ message: "Ask TRACE is not currently enabled." }, 503, originHeaders);
  }
  if (!env.DB) return json({ message: "Ask TRACE is not configured." }, 503, originHeaders);

  const suppliedIdempotencyKey = request.headers.get("Idempotency-Key")?.trim();
  if (suppliedIdempotencyKey && !IDEMPOTENCY_PATTERN.test(suppliedIdempotencyKey)) {
    return json({ error: "Idempotency-Key is malformed." }, 400, originHeaders);
  }

  const requestId = `ask_${crypto.randomUUID()}`;
  const dayKey = new Date().toISOString().slice(0, 10);
  const visitorHash = await visitorIdentity(request, env, dayKey);
  if (!visitorHash) return json({ message: "Ask TRACE abuse controls are not configured." }, 503, originHeaders, requestId);
  const contextFingerprint = validation.data.hardwareContext ? JSON.stringify(validation.data.hardwareContext) : "";
  const questionHash = await hashPrivateIdentifier(`${env.TRACE_VISITOR_HASH_SECRET}:question:${validation.data.question.toLowerCase()}:${contextFingerprint}`);
  const stableActionKey = `${dayKey}:${visitorHash}:${suppliedIdempotencyKey || questionHash}`;
  const idempotencyKeyHash = await hashPrivateIdentifier(`${env.TRACE_VISITOR_HASH_SECRET}:${stableActionKey}`);

  // "Latest version of X" and "is X vulnerable" are answered from the technical library.
  if (isTechnicalQuestion(validation.data.question)) {
    const technicalAnswer = await answerFromPublishedDesk(env.DB, validation.data.question);
    if (technicalAnswer?.citations.some((citation) => citation.sourceId.startsWith("technical:"))) {
      return handleDeterministicEngramRequest(env, config, technicalAnswer, validation.data.question, requestId, idempotencyKeyHash, visitorHash, questionHash, dayKey, originHeaders);
    }
  }

  // Engram questions are answered locally and never reach a provider. The
  // parser returns null for ordinary news/evidence questions, so their complete
  // retrieval and governance path below is unchanged.
  if (parseHardwareEngramIntent(validation.data.question, validation.data.hardwareContext)) {
    const engram = await answerFromEngramMatrix(env.DB, validation.data.question, validation.data.hardwareContext);
    if (engram && engram.matchCount > 0) {
      return handleDeterministicEngramRequest(
        env,
        config,
        engram,
        validation.data.question,
        requestId,
        idempotencyKeyHash,
        visitorHash,
        questionHash,
        dayKey,
        originHeaders,
      );
    }
  }

  let evidence;
  try {
    const storyEvidence = await retrievePublishedEvidence(env.DB, validation.data.question, config.maxEvidenceExcerpts);
    const knowledgeEvidence = await retrieveApprovedKnowledge(env.DB, validation.data.question, 4);
    const seenSourceIds = new Set(storyEvidence.map((e) => e.sourceId));
    const uniqueKnowledge = knowledgeEvidence.filter((e) => !seenSourceIds.has(e.sourceId));
    evidence = [...storyEvidence, ...uniqueKnowledge];
  } catch {
    console.error(JSON.stringify({ message: "Ask TRACE evidence retrieval failed", requestId }));
    return json({ message: "Ask TRACE evidence is temporarily unavailable.", requestId }, 503, originHeaders, requestId);
  }

  // When no legacy claim_assertions are answer-eligible (e.g. Morning Desk
  // published stories or recent model catalogue updates), answer deterministically
  // from published stories, model catalogue entries, and approved guides.
  if (!evidence.some(isAnswerEligibleEvidence)) {
    const deskAnswer = await answerFromPublishedDesk(env.DB, validation.data.question);
    if (deskAnswer && deskAnswer.matchCount > 0) {
      return handleDeterministicEngramRequest(
        env,
        config,
        deskAnswer,
        validation.data.question,
        requestId,
        idempotencyKeyHash,
        visitorHash,
        questionHash,
        dayKey,
        originHeaders,
      );
    }
  }

  let result;
  try {
    const decisionPacket = await buildAskTraceDecisionPacket(env.DB, evidence);
    result = await askTrace(env, {
      requestId,
      idempotencyKeyHash,
      visitorHash,
      questionHash,
      question: validation.data.question,
      evidenceExcerpts: evidence,
      decisionPacket,
    });
  } catch {
    console.error(JSON.stringify({ message: "Ask TRACE request failed closed", requestId }));
    return json({ message: "Ask TRACE is temporarily unavailable.", requestId }, 503, originHeaders, requestId);
  }

  if (result.status === "ok" && result.payload) return json(result.payload, 200, originHeaders, result.payload.requestId);
  if (result.status === "rate_limited") {
    const retryAfter = result.message?.startsWith("Daily") ? "86400" : "30";
    return json({ message: result.message, requestId: result.requestId }, 429, { ...originHeaders, "Retry-After": retryAfter }, result.requestId);
  }
  if (result.status === "in_progress") return json({ message: result.message, requestId: result.requestId }, 409, originHeaders, result.requestId);
  return json({ message: result.message ?? "Ask TRACE is temporarily unavailable.", requestId: result.requestId }, result.status === "error" ? 422 : 503, originHeaders, result.requestId);
}

export const OPTIONS: APIRoute = async ({ request, locals }) => {
  const env = (locals.runtime?.env ?? {}) as AskEnvironment;
  const headers = corsHeaders(request, env, "POST, OPTIONS");
  return isAllowedOrigin(request.headers.get("Origin"), env)
    ? new Response(null, { status: 204, headers })
    : new Response(null, { status: 403, headers });
};

export const POST: APIRoute = async ({ request, locals }) => {
  return handleAskRequest(request, locals.runtime.env as AskEnvironment);
};
