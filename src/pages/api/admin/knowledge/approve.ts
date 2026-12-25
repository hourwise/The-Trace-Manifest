// ADR 0017: Knowledge document approval endpoint.
// Publisher-only. Approves a knowledge document submitted for review
// (status needs_review) for Ask TRACE retrieval. CONTENT-READY-02A: a plain
// draft, or any other state, is refused; the review state and the reviewed
// evidence are re-checked inside the same batch as the write.

import type { APIRoute } from "astro";
import { authenticateAccessRequest, type AccessEnvironment } from "../../../../security/access-auth";
import { sameOriginRequest, type OriginPolicyEnvironment } from "../../../../security/origin-policy";
import { evaluateKnowledgeApproval, knowledgeEvidenceGuardStatement, materialSectionKeys } from "../../../../lib/server/knowledge-approval";

export const prerender = false;

export const PATCH: APIRoute = async ({ request, locals }) => {
  const env = locals.runtime.env;
  const identity = await authenticateAccessRequest(request, env as unknown as AccessEnvironment);
  if (!identity || identity.role !== "publisher") {
    return Response.json({ error: "Forbidden" }, { status: 403 });
  }
  if (!sameOriginRequest(request, env as unknown as OriginPolicyEnvironment)) {
    return Response.json({ error: "Origin rejected" }, { status: 403 });
  }

  const db = env.DB as D1Database;
  if (!db) {
    return Response.json({ error: "Database unavailable." }, { status: 503 });
  }

  let body: { id?: string; visibility?: string };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON." }, { status: 400 });
  }

  const docId = (body.id ?? "").trim();
  if (!docId || docId.length < 10 || docId.length > 200) {
    return Response.json({ error: "id is required." }, { status: 400 });
  }

  // Validate the document exists and is in a valid state
  const doc = await db
    .prepare("SELECT id, status, canonical_question, direct_answer, document_json FROM knowledge_documents WHERE id = ?")
    .bind(docId)
    .first<{ id: string; status: string; canonical_question: string; direct_answer: string | null; document_json: string }>();

  if (!doc) {
    return Response.json({ error: "Knowledge document not found." }, { status: 404 });
  }

  if (doc.status === "approved") {
    return Response.json({ error: "Document is already approved.", id: doc.id }, { status: 409 });
  }

  if (doc.status !== "needs_review") {
    return Response.json({
      error: `Only a document submitted for review can be approved (this document is ${doc.status}). Submit it for review first.`,
      code: "knowledge_not_submitted",
      status: doc.status,
    }, { status: 409 });
  }

  if (!doc.direct_answer || doc.direct_answer.trim().length < 10) {
    return Response.json({
      error: "Document must have a direct_answer before approval. Edit the document first.",
    }, { status: 400 });
  }

  const evidenceGate = await evaluateKnowledgeApproval(db, docId);
  if (!evidenceGate.eligible) {
    return Response.json({
      error: "Public knowledge requires reviewed evidence mappings or an explicit reviewed inference/synthesis basis.",
      code: "knowledge_evidence_required",
      gate: evidenceGate,
    }, { status: 409 });
  }

  // Determine visibility: public_knowledge (retrievable, not a public page) or public_guide
  const visibility = body.visibility === "public_guide" ? "public_guide" : "public_knowledge";

  try {
    // One batch: the state guard and the evidence guard abort it (json() of a
    // non-JSON marker raises) if the document left review or its evidence
    // stopped qualifying after the checks above.
    await db.batch([
      db.prepare(`SELECT json(CASE WHEN EXISTS (
          SELECT 1 FROM knowledge_documents WHERE id = ? AND status = 'needs_review' AND document_json = ?
        ) THEN '{}' ELSE 'knowledge_not_submitted' END)`).bind(docId, doc.document_json),
      knowledgeEvidenceGuardStatement(db, docId, materialSectionKeys(doc.document_json)),
      db.prepare(
        `UPDATE knowledge_documents SET
         status = 'approved',
         visibility = ?,
         approved_by = ?,
         approved_at = datetime('now'),
         updated_at = datetime('now')
         WHERE id = ? AND status = 'needs_review'`,
      ).bind(visibility, identity.email, docId),
      db.prepare(`
        INSERT INTO admin_audit_log
          (event_id, operator_email, operator_role, action, target_type, target_id,
           request_id, outcome, detail_code)
        VALUES (?, ?, 'publisher', 'approve_knowledge_document', 'knowledge_document',
                ?, ?, 'succeeded', ?)
      `).bind(
        crypto.randomUUID(), identity.email, docId, crypto.randomUUID(),
        `visibility=${visibility};materialClaims=${evidenceGate.materialClaimCount}`,
      ),
    ]);

    return Response.json({
      success: true,
      id: docId,
      status: "approved",
      visibility,
      canonical_question: doc.canonical_question,
      message: `Knowledge document approved as ${visibility}. It is now retrievable by Ask TRACE.`,
    });
  } catch (err) {
    if (err instanceof Error && /knowledge_not_submitted|knowledge_evidence_changed|malformed JSON/i.test(err.message)) {
      return Response.json({
        error: "The document or its evidence changed during approval. Reload and review it again.",
        code: "knowledge_changed_during_approval",
      }, { status: 409 });
    }
    console.error("knowledge_document approve failed:", err);
    return Response.json({
      error: "Failed to approve knowledge document.",
      detail: String(err),
    }, { status: 500 });
  }
};
