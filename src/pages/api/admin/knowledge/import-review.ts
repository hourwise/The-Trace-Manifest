import type { APIRoute } from "astro";
import { authenticateAccessRequest, type AccessEnvironment, type OperatorIdentity } from "../../../../security/access-auth";
import { sameOriginRequest, type OriginPolicyEnvironment } from "../../../../security/origin-policy";
import {
  ImportReviewError,
  listImportQueue,
  reviewImportItem,
  type ImportQueueOptions,
  type ImportReviewState,
} from "../../../../lib/server/knowledge-import";

export const prerender = false;

const MAX_REVIEW_BODY_BYTES = 16 * 1024;
const STATES = new Set<ImportQueueOptions["state"]>(["pending", "approved", "rejected", "withdrawn", "all"]);

function json(payload: unknown, status: number): Response {
  return Response.json(payload, { status, headers: { "Cache-Control": "no-store" } });
}

async function actorFor(request: Request, locals: App.Locals, env: App.Locals["runtime"]["env"]): Promise<OperatorIdentity | null> {
  if (locals.operator) return locals.operator;
  return authenticateAccessRequest(request, env as unknown as AccessEnvironment);
}

async function readBody(request: Request): Promise<string> {
  const declared = Number(request.headers.get("Content-Length") ?? "0");
  if (Number.isFinite(declared) && declared > MAX_REVIEW_BODY_BYTES) throw new ImportReviewError("body_too_large", "Request body exceeds 16 KiB.", 413);
  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > MAX_REVIEW_BODY_BYTES) {
    throw new ImportReviewError("body_too_large", "Request body exceeds 16 KiB.", 413);
  }
  return text;
}

function parseReviewBody(request: Request, raw: string): Record<string, unknown> {
  const contentType = (request.headers.get("Content-Type") ?? "").toLowerCase();
  if (contentType.includes("application/x-www-form-urlencoded")) {
    const params = new URLSearchParams(raw);
    return Object.fromEntries(params.entries());
  }
  if (contentType.includes("application/json") || raw.trim().startsWith("{")) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("shape");
      return parsed as Record<string, unknown>;
    } catch {
      throw new ImportReviewError("invalid_json", "Request body must be valid JSON.", 400);
    }
  }
  const params = new URLSearchParams(raw);
  return Object.fromEntries(params.entries());
}

function normaliseDecision(value: unknown): "approved" | "rejected" | null {
  if (value === "approved" || value === "approve") return "approved";
  if (value === "rejected" || value === "reject") return "rejected";
  return null;
}

export const GET: APIRoute = async ({ request, locals }) => {
  const env = locals.runtime.env;
  const actor = await actorFor(request, locals, env);
  if (!actor) return json({ ok: false, error: "unauthorized" }, 401);
  if (!env.DB) return json({ ok: false, error: "database_unavailable" }, 503);
  const url = new URL(request.url);
  const requestedState = url.searchParams.get("state") ?? "pending";
  if (!STATES.has(requestedState as ImportQueueOptions["state"])) {
    return json({ ok: false, error: "invalid_state" }, 400);
  }
  const limitParam = url.searchParams.get("limit");
  const limit = limitParam === null ? undefined : Number(limitParam);
  try {
    const items = await listImportQueue(env.DB as D1Database, {
      state: requestedState as ImportReviewState | "all",
      limit,
    });
    return json({ ok: true, state: requestedState, items }, 200);
  } catch (error) {
    if (error instanceof ImportReviewError) return json({ ok: false, error: error.code }, error.status);
    return json({ ok: false, error: "import_queue_unavailable" }, 503);
  }
};

export const POST: APIRoute = async ({ request, locals }) => {
  const env = locals.runtime.env;
  const actor = await actorFor(request, locals, env);
  if (!actor) return json({ ok: false, error: "unauthorized" }, 401);
  if (actor.role !== "publisher") return json({ ok: false, error: "forbidden" }, 403);
  if (!sameOriginRequest(request, env as unknown as OriginPolicyEnvironment)) {
    return json({ ok: false, error: "origin_rejected" }, 403);
  }
  if (!env.DB) return json({ ok: false, error: "database_unavailable" }, 503);
  try {
    const body = parseReviewBody(request, await readBody(request));
    const rawItemId = body.itemId ?? body.item_id ?? body.id;
    const itemId = typeof rawItemId === "number" || typeof rawItemId === "string" ? String(rawItemId).trim() : "";
    if (!itemId) throw new ImportReviewError("invalid_item_id", "An import item id is required.", 400);
    const decision = normaliseDecision(body.decision ?? body.action);
    if (!decision) throw new ImportReviewError("invalid_decision", "Decision must be approved or rejected.", 400);
    const noteValue = body.note ?? body.reviewNote;
    const note = typeof noteValue === "string" ? noteValue : null;
    const requestId = request.headers.get("X-Request-Id")?.trim() || crypto.randomUUID();
    const result = await reviewImportItem(env.DB as D1Database, itemId, decision, {
      operator: actor.email, requestId, role: actor.role,
    }, note);
    const { promotedCandidateId, ...item } = result;
    return json({ ok: true, item, promotedCandidateId, requestId }, 200);
  } catch (error) {
    if (error instanceof ImportReviewError) {
      return json({ ok: false, error: error.code, message: error.message }, error.status);
    }
    return json({ ok: false, error: "import_review_failed" }, 500);
  }
};
