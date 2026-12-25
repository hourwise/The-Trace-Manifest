// CONTENT-READY-02: manual Knowledge authoring, review and publication.
// Drives the real API route handlers through Access + origin checks on the
// D1-faithful adapter, then asserts what the database holds and what the
// public retrieval paths return. Registered from tests/knowledge-10-ask-suite.test.ts
// (package.json is N4-bound and is not edited).
import assert from "node:assert/strict";
import { retrieveApprovedKnowledge } from "../src/lib/server/ask-evidence";
import { composeKnowledgeMarkdown, fieldsFromDocument, validateKnowledgeDraft, KnowledgeAuthoringError } from "../src/lib/server/knowledge-authoring";
import { parseKnowledgeMarkdown } from "../src/lib/server/knowledge-markdown";
import { knowledgeEvidenceGuardStatement } from "../src/lib/server/knowledge-approval";
import { DRAFT_V1, DRAFT_V2, EXISTING_EVIDENCE, PUBLISHED_EDIT, PUBLISHER, UNPUBLISHED_DRAFT, createWorkflowHarness, runAuthoringWorkflow } from "./fixtures/content-ready-02/workflow";

// ------------------------------------------------- validation (pure) ---
assert.throws(() => validateKnowledgeDraft({ ...DRAFT_V1, directAnswer: "## Injected heading\nbody text long enough" }), (error: unknown) =>
  error instanceof KnowledgeAuthoringError && error.code === "invalid_directAnswer", "a body field cannot open a new section");
assert.throws(() => validateKnowledgeDraft({ ...DRAFT_V1, references: [{ url: "javascript:alert(1)" }] }), /valid http\(s\) URL|plain http\(s\) URL/);
assert.throws(() => validateKnowledgeDraft({ ...DRAFT_V1, references: [{ url: "https://a.example/x" }, { url: "https://a.example/x" }] }), /listed twice/);
assert.throws(() => validateKnowledgeDraft({ ...DRAFT_V1, knowledgeType: "opinion" }), /knowledgeType must be one of/);
assert.throws(() => validateKnowledgeDraft({ ...DRAFT_V1, reviewAfter: "31/01/2027" }), /YYYY-MM-DD/);
{
  const parsed = parseKnowledgeMarkdown(composeKnowledgeMarkdown(validateKnowledgeDraft(DRAFT_V1)));
  assert.ok(!("error" in parsed), "composed Markdown parses with the existing ADR 0017 parser");
  if (!("error" in parsed)) {
    assert.deepEqual(parsed.materialClaims.map((claim) => claim.sectionKey), ["direct_answer", "detailed_explanation"]);
    assert.deepEqual(parsed.evidenceUrls.map((entry) => entry.url), [EXISTING_EVIDENCE.sourceUrl]);
    assert.equal(parsed.frontmatter.canonical_question, DRAFT_V1.title);
  }
}

// ---------------------------------------------- end-to-end workflow ---
const harness = await createWorkflowHarness();
try {
  const sqlite = harness.database.sqlite;
  const row = <T>(sql: string, ...params: unknown[]) => ({ ...(sqlite.prepare(sql).get(...(params as never[])) as object) }) as T;
  const rows = <T>(sql: string, ...params: unknown[]) => (sqlite.prepare(sql).all(...(params as never[])) as object[]).map((entry) => ({ ...entry })) as T[];

  const outcome = await runAuthoringWorkflow(harness);
  assert.equal(outcome.retrievedWhileDraft, false, "Ask TRACE does not retrieve a draft");
  assert.equal(outcome.retrievedWhileAwaitingReview, false, "Ask TRACE does not retrieve a document awaiting review");
  assert.equal(outcome.retrievedAfterApproval, true, "Ask TRACE retrieves the document once approved");
  const id = outcome.documentId;
  const status = (name: string) => outcome.steps.find((entry) => entry.step === name)?.status;

  assert.equal(status("reader cannot create a draft"), 403);
  assert.equal(status("unauthenticated create is refused"), 403);
  assert.equal(status("cross-origin create is refused"), 403);
  assert.equal(status("a stale save of revision 1 is refused"), 409);
  assert.equal(status("reader cannot approve"), 403);
  assert.equal(status("approval before evidence mapping is refused by the gate"), 409);
  assert.equal(outcome.steps.find((entry) => entry.step === "approval before evidence mapping is refused by the gate")?.body.code, "knowledge_evidence_required");
  assert.equal(status("reader cannot approve the revision"), 403);
  const code = (name: string) => outcome.steps.find((entry) => entry.step === name)?.body.code;

  // CONTENT-READY-02A acceptance 1: a plain draft cannot be approved, even when fully mapped.
  assert.equal(status("publisher approval of a plain (mapped) draft is refused"), 409);
  assert.equal(code("publisher approval of a plain (mapped) draft is refused"), "knowledge_not_submitted");
  // Acceptance 2: the submitted, correctly mapped draft is approved.
  assert.equal(status("publisher approves the submitted, mapped draft"), 200);
  // Acceptance 3: the published document stays visible while its revision awaits approval.
  assert.equal(outcome.retrievedWhileRevisionPending, true, "the published document stays retrievable while a revision is pending");
  assert.equal(outcome.publishedAnswerWhileRevisionPending, DRAFT_V2.directAnswer);
  // Acceptance 4: a revision with a missing or stale mapping cannot be published; the public version is unchanged.
  assert.equal(status("a revision with a missing evidence mapping cannot be published"), 409);
  assert.equal(code("a revision with a missing evidence mapping cannot be published"), "knowledge_evidence_required");
  assert.match(String(outcome.steps.find((entry) => entry.step === "a revision with a missing evidence mapping cannot be published")?.body.error), /important_limitations/);
  assert.equal(outcome.publishedAnswerAfterMissingMappingRefusal, DRAFT_V2.directAnswer, "a refused revision leaves the published text unchanged");
  assert.equal(outcome.unmappedRevisionStatusAfterRefusal, "draft", "a refused revision stays pending, unpublished");
  assert.equal(status("a revision whose mapped evidence is stale cannot be published"), 409);
  assert.equal(code("a revision whose mapped evidence is stale cannot be published"), "knowledge_evidence_required");
  assert.equal(outcome.publishedAnswerAfterStaleRefusal, DRAFT_V2.directAnswer, "a stale-evidence refusal leaves the published text unchanged");
  assert.equal(outcome.revisionStatusAfterStaleRefusal, "draft");
  // Acceptance 5: the valid reviewed revision publishes.
  assert.equal(status("publisher approves the valid reviewed revision"), 200);
  assert.equal(outcome.retrievedAfterRevisionApproval, true);

  // Persistence: the document row.
  const document = row<Record<string, any>>("SELECT * FROM knowledge_documents WHERE id = ?", id);
  assert.equal(document.status, "approved");
  assert.equal(document.visibility, "public_knowledge");
  assert.equal(document.approved_by, PUBLISHER);
  assert.ok(document.approved_at);
  assert.equal(document.created_by, PUBLISHER);
  assert.equal(document.canonical_question, DRAFT_V1.title);
  assert.equal(document.direct_answer, PUBLISHED_EDIT.directAnswer, "the approved revision is now the published text");
  assert.deepEqual(fieldsFromDocument(document as never), validateKnowledgeDraft(PUBLISHED_EDIT), "the stored document reopens with the exact form fields");

  // Version history: two draft saves, then the reviewed published revision.
  const revisions = rows<{ revision_number: number; status: string; change_summary: string; created_by: string; decision: string | null; reviewed_by: string | null }>(`
    SELECT r.revision_number, r.status, r.change_summary, r.created_by, d.decision, d.reviewed_by
    FROM knowledge_document_revisions r JOIN knowledge_revision_decisions d ON d.revision_id = r.id
    JOIN knowledge_revision_evidence_snapshots s ON s.revision_id = r.id
    WHERE r.knowledge_document_id = ? ORDER BY r.revision_number`, id);
  assert.deepEqual(revisions.map((revision) => [revision.revision_number, revision.status, revision.change_summary, revision.decision]), [
    [1, "superseded", "Draft created", null],
    [2, "superseded", "Tightened the direct answer", null],
    [3, "rejected", "Add an unmapped limitations section", "rejected"],
    [4, "approved", "Add retention limits", "approved"],
  ]);
  assert.ok(revisions.every((revision) => revision.created_by === PUBLISHER));
  const v1 = row<{ document_json: string; prior: string }>(`SELECT r.document_json, d.prior_document_json AS prior FROM knowledge_document_revisions r
    JOIN knowledge_revision_decisions d ON d.revision_id = r.id WHERE r.knowledge_document_id = ? AND r.revision_number = 2`, id);
  assert.match(v1.prior, /Most production agents keep long-term memory/, "revision 2 preserves the revision 1 text as its prior");
  assert.match(v1.document_json, /\(revised\)/);
  const historyStep = outcome.steps.find((entry) => entry.step === "revision history lists both saves");
  assert.deepEqual(historyStep?.body.history.map((entry: { revisionNumber: number }) => entry.revisionNumber), [2, 1], "the existing history API returns the draft saves");

  // Published version at each stage.
  assert.equal(outcome.publishedAnswerAfterApproval, DRAFT_V2.directAnswer, "approval published the reviewed revision 2 text");
  assert.equal(outcome.publishedAnswerWhileRevisionPending, DRAFT_V2.directAnswer, "a pending revision does not change the published text");
  assert.equal(outcome.publishedAnswerAfterRevisionApproval, PUBLISHED_EDIT.directAnswer);

  // Reference association: the string reference (classified by the existing
  // registry rule: not a registered source, so quarantined) and the reviewed
  // evidence mapping, which is what the approval gate relies on.
  assert.deepEqual(rows("SELECT source_reference, admission_state FROM knowledge_document_sources WHERE knowledge_document_id = ?", id),
    [{ source_reference: EXISTING_EVIDENCE.sourceUrl, admission_state: "quarantined" }]);
  assert.deepEqual(rows("SELECT section_key, canonical_claim_id, reviewed_by FROM knowledge_document_claims WHERE knowledge_document_id = ? ORDER BY section_key", id), [
    { section_key: "detailed_explanation", canonical_claim_id: EXISTING_EVIDENCE.claimId, reviewed_by: PUBLISHER },
    { section_key: "direct_answer", canonical_claim_id: EXISTING_EVIDENCE.claimId, reviewed_by: PUBLISHER },
  ]);
  assert.equal(row<{ n: number }>("SELECT COUNT(*) n FROM knowledge_document_claim_assertions WHERE knowledge_document_id = ? AND claim_assertion_id = ?", id, EXISTING_EVIDENCE.assertionId).n, 2);
  assert.equal(row<{ n: number }>("SELECT COUNT(*) n FROM canonical_claims").n, 1, "no claim was created");
  assert.equal(row<{ n: number }>("SELECT COUNT(*) n FROM claim_assertions").n, 1, "no assertion was created");
  assert.equal(row<{ s: string }>("SELECT reviewer_state s FROM claim_assertions").s, "accepted", "the existing assertion decision is untouched");

  // Audit trail.
  assert.deepEqual(rows<{ action: string }>("SELECT action FROM admin_audit_log WHERE target_id = ? AND target_type = 'knowledge_document' ORDER BY rowid", id).map((entry) => entry.action), [
    "create_knowledge_draft", "save_knowledge_draft",
    "map_knowledge_document_claim", "map_knowledge_document_claim", "submit_knowledge_for_review", "approve_knowledge_document",
  ]);

  const revisionAudit = (revisionId: string) => rows<{ action: string }>("SELECT action FROM admin_audit_log WHERE target_type = 'knowledge_document_revision' AND target_id = ? ORDER BY rowid", revisionId).map((entry) => entry.action);
  assert.deepEqual(revisionAudit(outcome.validRevisionId), ["propose_knowledge_revision", "review_knowledge_revision_approved"],
    "the valid revision is proposed and approved with attributable audit rows; refused attempts write none");
  assert.deepEqual(revisionAudit(outcome.unmappedRevisionId), ["propose_knowledge_revision", "review_knowledge_revision_rejected"]);
  assert.equal(row<{ n: number }>("SELECT COUNT(*) n FROM admin_audit_log WHERE action = 'approve_knowledge_document'").n, 1, "refused approvals write no approval audit");

  // Retrieval: Ask TRACE returns the published document's current text, never the draft.
  const asked = await retrieveApprovedKnowledge(harness.database.asD1(), "How do AI agents keep long-term memory?");
  const askedIds = asked.map((excerpt) => JSON.stringify(excerpt));
  assert.ok(askedIds.some((text) => text.includes(id)), "Ask TRACE retrieves the published document");
  assert.ok(askedIds.some((text) => text.includes("explicit retention limits")), "Ask TRACE returns the approved revision text");
  assert.ok(!askedIds.some((text) => text.includes("(revised)")), "the superseded text is not served");
  const draft = row<Record<string, any>>("SELECT status, visibility FROM knowledge_documents WHERE id = ?", outcome.unpublishedId);
  assert.deepEqual(draft, { status: "draft", visibility: "internal" });
  const draftAsked = await retrieveApprovedKnowledge(harness.database.asD1(), UNPUBLISHED_DRAFT.title);
  assert.ok(!draftAsked.some((excerpt) => JSON.stringify(excerpt).includes(outcome.unpublishedId)), "an unreviewed draft is never retrieved by Ask TRACE");
  // A document awaiting review is not retrieved either.
  sqlite.prepare("UPDATE knowledge_documents SET status = 'needs_review' WHERE id = ?").run(outcome.unpublishedId);
  assert.ok(!(await retrieveApprovedKnowledge(harness.database.asD1(), UNPUBLISHED_DRAFT.title)).some((excerpt) => JSON.stringify(excerpt).includes(outcome.unpublishedId)),
    "a document awaiting review is never retrieved by Ask TRACE");
  sqlite.prepare("UPDATE knowledge_documents SET status = 'draft' WHERE id = ?").run(outcome.unpublishedId);
  // Acceptance 6: unapproved content is never retrieved.
  const everything = JSON.stringify(await retrieveApprovedKnowledge(harness.database.asD1(), "agent memory vector stores retention vendors unreviewed submitted"));
  assert.ok(!everything.includes(outcome.unpublishedId) && !everything.includes(outcome.submittedUnmappedId), "neither the draft nor the refused submission is retrieved");
  assert.ok(!everything.includes("Retention behaviour differs sharply"), "the rejected revision's text is never retrieved");
  assert.deepEqual(row("SELECT status, visibility, approved_by FROM knowledge_documents WHERE id = ?", outcome.submittedUnmappedId),
    { status: "needs_review", visibility: "internal", approved_by: null }, "the gate refusal leaves the submission unpublished");

  // The in-batch evidence guard (used by both approval paths) aborts once
  // evidence stops qualifying between the gate check and the write.
  const d1 = harness.database.asD1();
  await d1.batch([knowledgeEvidenceGuardStatement(d1, id, ["direct_answer", "detailed_explanation"])]);
  await assert.rejects(d1.batch([knowledgeEvidenceGuardStatement(d1, id, ["direct_answer", "important_limitations"])]), "an unmapped section aborts the batch");
  await assert.rejects(d1.batch([knowledgeEvidenceGuardStatement(d1, id, [])]), "no material sections aborts the batch");
  sqlite.prepare("UPDATE claim_assertions SET freshness_state = 'stale' WHERE id = ?").run(EXISTING_EVIDENCE.assertionId);
  await assert.rejects(d1.batch([knowledgeEvidenceGuardStatement(d1, id, ["direct_answer"])]), "stale evidence aborts the batch");
  sqlite.prepare("UPDATE claim_assertions SET freshness_state = 'current' WHERE id = ?").run(EXISTING_EVIDENCE.assertionId);

  // The database itself refuses a public draft.
  assert.throws(() => sqlite.prepare("UPDATE knowledge_documents SET visibility = 'public_knowledge' WHERE id = ?").run(outcome.unpublishedId), /CHECK constraint failed/,
    "the schema refuses public visibility without an approval");
} finally {
  harness.restore();
}

console.log("CONTENT-READY-02 knowledge authoring tests passed");
