// CONTENT-READY-02: publisher-only submission of a Knowledge draft for review
// (draft → needs_review). Approval remains PATCH /api/admin/knowledge/approve.
import type { APIRoute } from "astro";
import { authenticateAccessRequest, type AccessEnvironment } from "../../../../security/access-auth";
import { sameOriginRequest, type OriginPolicyEnvironment } from "../../../../security/origin-policy";
import { KnowledgeAuthoringError, submitKnowledgeForReview } from "../../../../lib/server/knowledge-authoring";

export const prerender = false;

export const POST: APIRoute = async ({ request, locals }) => {
  const env = locals.runtime.env;
  const identity = await authenticateAccessRequest(request, env as unknown as AccessEnvironment);
  if (!identity || identity.role !== "publisher") return Response.json({ error: "Forbidden" }, { status: 403 });
  if (!sameOriginRequest(request, env as unknown as OriginPolicyEnvironment)) return Response.json({ error: "Origin rejected" }, { status: 403 });
  if (!env.DB) return Response.json({ error: "Database unavailable." }, { status: 503 });
  let body: { id?: unknown; expectedRevision?: unknown };
  try {
    const raw = await request.text();
    if (raw.length > 4_000) return Response.json({ error: "Request body is too large." }, { status: 413 });
    body = JSON.parse(raw) as typeof body;
  } catch {
    return Response.json({ error: "Invalid JSON." }, { status: 400 });
  }
  try {
    const result = await submitKnowledgeForReview(env.DB as D1Database, typeof body.id === "string" ? body.id : "", {
      editor: identity.email,
      expectedRevision: body.expectedRevision,
    });
    return Response.json({ success: true, ...result });
  } catch (error) {
    if (error instanceof KnowledgeAuthoringError) return Response.json({ error: error.message, code: error.code }, { status: error.status });
    if (error instanceof Error && /knowledge_document_changed|malformed JSON/i.test(error.message)) {
      return Response.json({ error: "The document changed since you opened it. Reload before submitting.", code: "knowledge_document_changed" }, { status: 409 });
    }
    console.error("knowledge submission failed", error);
    return Response.json({ error: "Knowledge document could not be submitted." }, { status: 500 });
  }
};
