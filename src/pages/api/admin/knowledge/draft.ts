// CONTENT-READY-02: publisher-only manual Knowledge authoring.
//   POST  create an internal draft from the editor form.
//   PUT   save an edit (draft in place with a revision snapshot; an approved
//         document gets a KC-10D reviewed revision instead).
// Nothing here approves or publishes: approval stays with
// PATCH /api/admin/knowledge/approve and its evidence gate.
import type { APIRoute } from "astro";
import { authenticateAccessRequest, type AccessEnvironment } from "../../../../security/access-auth";
import { sameOriginRequest, type OriginPolicyEnvironment } from "../../../../security/origin-policy";
import { KnowledgeAuthoringError, createKnowledgeDraft, updateKnowledgeDraft } from "../../../../lib/server/knowledge-authoring";
import { KnowledgeRevisionError } from "../../../../lib/server/knowledge-revisions";

export const prerender = false;

const MAX_BODY_BYTES = 200_000;

async function authorise(request: Request, env: Record<string, unknown>) {
  const identity = await authenticateAccessRequest(request, env as unknown as AccessEnvironment);
  if (!identity || identity.role !== "publisher") return { error: Response.json({ error: "Forbidden" }, { status: 403 }) };
  if (!sameOriginRequest(request, env as unknown as OriginPolicyEnvironment)) return { error: Response.json({ error: "Origin rejected" }, { status: 403 }) };
  if (!env.DB) return { error: Response.json({ error: "Database unavailable." }, { status: 503 }) };
  return { identity };
}

async function readBody(request: Request): Promise<Record<string, unknown> | Response> {
  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) return Response.json({ error: "Request body is too large." }, { status: 413 });
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    return parsed as Record<string, unknown>;
  } catch {
    return Response.json({ error: "Invalid JSON." }, { status: 400 });
  }
}

function failure(error: unknown): Response {
  if (error instanceof KnowledgeAuthoringError || error instanceof KnowledgeRevisionError) {
    return Response.json({ error: error.message, code: error.code }, { status: error.status });
  }
  // A guarded batch aborts with this marker when the document changed concurrently.
  if (error instanceof Error && /knowledge_document_changed|malformed JSON|UNIQUE constraint failed: knowledge_document_revisions/i.test(error.message)) {
    return Response.json({ error: "The document changed since you opened it. Reload before saving.", code: "knowledge_document_changed" }, { status: 409 });
  }
  console.error("knowledge authoring failed", error);
  return Response.json({ error: "Knowledge draft could not be saved." }, { status: 500 });
}

export const POST: APIRoute = async ({ request, locals }) => {
  const env = locals.runtime.env as unknown as Record<string, unknown>;
  const auth = await authorise(request, env);
  if (auth.error) return auth.error;
  const body = await readBody(request);
  if (body instanceof Response) return body;
  try {
    const result = await createKnowledgeDraft(env.DB as D1Database, body.fields, auth.identity.email);
    return Response.json({ success: true, ...result }, { status: 201 });
  } catch (error) {
    return failure(error);
  }
};

export const PUT: APIRoute = async ({ request, locals }) => {
  const env = locals.runtime.env as unknown as Record<string, unknown>;
  const auth = await authorise(request, env);
  if (auth.error) return auth.error;
  const body = await readBody(request);
  if (body instanceof Response) return body;
  try {
    const result = await updateKnowledgeDraft(env.DB as D1Database, typeof body.id === "string" ? body.id : "", body.fields, {
      editor: auth.identity.email,
      expectedRevision: body.expectedRevision,
      changeSummary: body.changeSummary,
    });
    return Response.json({ success: true, ...result }, { status: result.mode === "revision_proposed" ? 202 : 200 });
  } catch (error) {
    return failure(error);
  }
};
