// CONTENT-READY-02 shared scenario: the manual Knowledge authoring workflow,
// driven through the real Astro API route handlers, the real Cloudflare Access
// verifier (local fixture keys), the real same-origin policy and the
// D1-faithful SQLite adapter. Used by the persistence test (npm test) and the
// rendered-page smoke test (after npm run build).
//
// The only pre-existing data is one already-reviewed evidence record (a
// canonical claim with one accepted, admitted, current assertion), standing in
// for evidence that existed before the editor started. The workflow associates
// it through the existing KC-08 mapper; it creates no claim and no assertion.
import { SQLiteD1 } from "../../sqlite-d1";
import { POST as createDraft, PUT as saveDraft } from "../../../src/pages/api/admin/knowledge/draft";
import { POST as submitForReview } from "../../../src/pages/api/admin/knowledge/submit";
import { PATCH as approve } from "../../../src/pages/api/admin/knowledge/approve";
import { POST as mapSection } from "../../../src/pages/api/admin/knowledge/map";
import { GET as revisionHistory, PATCH as reviewRevision } from "../../../src/pages/api/admin/knowledge/revisions";
import { retrieveApprovedKnowledge } from "../../../src/lib/server/ask-evidence";

export const ORIGIN = "https://thetracemanifest.com";
export const PUBLISHER = "editor@example.com";
export const READER = "reader@example.com";

export const EXISTING_EVIDENCE = Object.freeze({
  sourceUrl: "https://example.org/agent-memory-study",
  claimId: "canonical-cr02-agent-memory",
  assertionId: "assertion-cr02-agent-memory",
  versionId: "source-version-cr02",
  chunkId: "source-chunk-cr02",
  originalKey: "fixtures/cr02/source.txt",
  sourceText: "Production agents keep long-term memory in an external retrieval store.\nPrivate fixture context retained for reviewer inspection only.",
});

export const DRAFT_V1 = Object.freeze({
  title: "How do AI agents keep long-term memory?",
  section: "ai-agents",
  topic: null,
  knowledgeType: "explainer",
  evidenceStatus: "provisionally_supported",
  directAnswer: "Most production agents keep long-term memory in an external store that is searched before each step.",
  detailedExplanation: "The model context is short-lived, so agents write summaries or facts to a database and retrieve them later by similarity or keys.",
  limitations: "",
  uncertainty: "",
  references: [{ url: EXISTING_EVIDENCE.sourceUrl, label: "Agent memory study", note: "primary description" }],
  reviewAfter: "2027-01-31",
  hardExpiry: null,
});

/** Saved edit before publication: the published text. */
export const DRAFT_V2 = Object.freeze({
  ...DRAFT_V1,
  directAnswer: "Production agents usually keep long-term memory in an external store that is queried before each step (revised).",
});

/** Edit after publication: becomes a reviewed revision. */
export const PUBLISHED_EDIT = Object.freeze({
  ...DRAFT_V2,
  directAnswer: "Production agents usually keep long-term memory in an external store that is queried before each step, with explicit retention limits.",
});

/** Edit after publication that adds a material section with no reviewed evidence. */
export const UNMAPPED_REVISION = Object.freeze({
  ...DRAFT_V2,
  limitations: "Retention behaviour differs sharply between vendors and is rarely documented in public sources.",
});

/** Submitted for review without any evidence mapping. */
export const SUBMITTED_UNMAPPED = Object.freeze({
  ...DRAFT_V1,
  title: "Which vector stores do agent frameworks support by default?",
  directAnswer: "This submitted but unmapped document about vector stores must stay unpublished.",
});

export const UNPUBLISHED_DRAFT = Object.freeze({
  ...DRAFT_V1,
  title: "What is an unreviewed knowledge draft about agent memory?",
  directAnswer: "This unreviewed draft about agent memory must never appear publicly or in Ask TRACE.",
});

const b64 = (value: string) => Buffer.from(value).toString("base64url");

export interface WorkflowHarness {
  database: SQLiteD1;
  env: Record<string, unknown>;
  call(handler: (context: never) => Promise<Response> | Response, method: string, path: string, body?: unknown, options?: { as?: string | null; origin?: string }): Promise<{ status: number; body: Record<string, any> }>;
  restore(): void;
}

/** A fresh database, Access fixture keys and a fetch stub that serves only the fixture JWKS. */
export async function createWorkflowHarness(): Promise<WorkflowHarness> {
  const database = new SQLiteD1();
  // A prior human-reviewed fixture with actual stored source text, locators and
  // provenance. This is not a metadata-only version promoted for the renderer.
  const contentHash = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(EXISTING_EVIDENCE.sourceText))).toString("hex");
  const urlHash = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(EXISTING_EVIDENCE.sourceUrl))).toString("hex");
  database.sqlite.exec(`
    INSERT INTO source_documents (id, canonical_url, canonical_url_hash, media_kind, admission_state, copyright_storage_mode)
      VALUES ('source-doc-cr02', '${EXISTING_EVIDENCE.sourceUrl}', '${urlHash}', 'html', 'admitted', 'private_full_text');
    INSERT INTO source_document_versions (id, source_document_id, content_hash, retrieved_url, retrieved_at, extraction_status,
        media_type, http_status, extraction_state, storage_state, r2_original_key, r2_extracted_key)
      VALUES ('source-version-cr02', 'source-doc-cr02', '${contentHash}', '${EXISTING_EVIDENCE.sourceUrl}', datetime('now', '-2 days'), 'captured',
        'text/plain', 200, 'extracted', 'private_stored', '${EXISTING_EVIDENCE.originalKey}', '${EXISTING_EVIDENCE.originalKey}');
    UPDATE source_documents SET current_version_id = '${EXISTING_EVIDENCE.versionId}', capture_state = 'captured'
      WHERE id = 'source-doc-cr02';
    INSERT INTO source_chunks (id, source_document_version_id, chunk_index, text_excerpt, text_hash, start_locator, end_locator)
      VALUES ('${EXISTING_EVIDENCE.chunkId}', '${EXISTING_EVIDENCE.versionId}', 0, '${EXISTING_EVIDENCE.sourceText}', '${contentHash}', 'paragraph:1', 'paragraph:1');
    INSERT INTO provenance_groups (id, root_source_document_id, origin_type, explanation, determined_by, determination_method, reviewed_at)
      VALUES ('provenance-cr02', 'source-doc-cr02', 'primary', 'The prior reviewer inspected the stored source and its exact quotation.',
        'prior-reviewer@example.com', 'editor_review', datetime('now', '-1 day'));
    INSERT INTO canonical_claims (id, canonical_text, claim_class, claim_domain, current_state, materiality)
      VALUES ('${EXISTING_EVIDENCE.claimId}', 'Production agents keep long-term memory in an external retrieval store.', 'independent_research_finding', 'research', 'active', 'standard');
    INSERT INTO claim_assertions (id, canonical_claim_id, source_document_version_id, source_chunk_id, start_locator, end_locator, provenance_group_id, assertion_text, relationship, source_role, directness,
        evidence_treatment, admission_state, freshness_state, extraction_method, extraction_version, confidence, reviewer_state, reviewed_by, reviewed_at)
      VALUES ('${EXISTING_EVIDENCE.assertionId}', '${EXISTING_EVIDENCE.claimId}', 'source-version-cr02', '${EXISTING_EVIDENCE.chunkId}', 'paragraph:1', 'paragraph:1', 'provenance-cr02',
        'Production agents keep long-term memory in an external retrieval store.', 'supports', 'evidence', 'direct',
        'factual_support', 'admitted', 'current', 'manual', 'fixture-v1', 1, 'accepted', 'prior-reviewer@example.com', datetime('now', '-1 day'));
  `);

  const keys = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const jwk = { ...await crypto.subtle.exportKey("jwk", keys.publicKey), kid: "cr02-fixture" };
  const issuer = `https://cr02-${crypto.randomUUID()}.cloudflareaccess.com`;
  const env: Record<string, unknown> = {
    DB: database.asD1(),
    CF_ACCESS_TEAM_DOMAIN: new URL(issuer).hostname,
    CF_ACCESS_AUD: "cr02-audience",
    TRACE_ADMIN_PUBLISHERS: PUBLISHER,
    TRACE_ADMIN_READERS: READER,
    TRACE_ENVIRONMENT: "production",
  };
  const jwt = async (email: string) => {
    const signing = `${b64(JSON.stringify({ alg: "RS256", kid: jwk.kid }))}.${b64(JSON.stringify({
      email, sub: `sub-${email}`, aud: "cr02-audience", exp: Math.floor(Date.now() / 1000) + 3_600, iss: issuer,
    }))}`;
    const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", keys.privateKey, new TextEncoder().encode(signing));
    return `${signing}.${Buffer.from(signature).toString("base64url")}`;
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new Request(input, init).url;
    if (url === issuer + "/cdn-cgi/access/certs") return Response.json({ keys: [jwk] });
    throw new Error(`CONTENT-READY-02 workflow made an unexpected network request: ${url}`);
  }) as typeof fetch;

  return {
    database,
    env,
    async call(handler, method, path, body, options = {}) {
      const as = options.as === undefined ? PUBLISHER : options.as;
      const headers: Record<string, string> = { "Content-Type": "application/json", Origin: options.origin ?? ORIGIN };
      if (as) headers["Cf-Access-Jwt-Assertion"] = await jwt(as);
      const request = new Request(`${ORIGIN}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      const response = await handler({ request, locals: { runtime: { env } } } as never);
      let parsed: Record<string, any> = {};
      try { parsed = await response.json() as Record<string, any>; } catch { parsed = {}; }
      return { status: response.status, body: parsed };
    },
    restore() {
      globalThis.fetch = originalFetch;
      database.close();
    },
  };
}

export interface WorkflowRecord {
  step: string;
  status: number;
  body: Record<string, any>;
}

export interface WorkflowOutcome {
  documentId: string;
  unpublishedId: string;
  /** Submitted for review but never mapped: the gate refuses it. */
  submittedUnmappedId: string;
  unmappedRevisionId: string;
  validRevisionId: string;
  publishedAnswerAfterMissingMappingRefusal: string | null;
  publishedAnswerAfterStaleRefusal: string | null;
  unmappedRevisionStatusAfterRefusal: string | null;
  revisionStatusAfterStaleRefusal: string | null;
  retrievedWhileRevisionPending: boolean;
  retrievedAfterRevisionApproval: boolean;
  steps: WorkflowRecord[];
  /** Snapshots of the published text at each stage. */
  publishedAnswerAfterApproval: string | null;
  publishedAnswerWhileRevisionPending: string | null;
  publishedAnswerAfterRevisionApproval: string | null;
  /** Whether Ask TRACE retrieval returned the document at each pre-publication stage. */
  retrievedWhileDraft: boolean;
  retrievedWhileAwaitingReview: boolean;
  retrievedAfterApproval: boolean;
}

/**
 * Runs the editor workflow end to end. Stops at the first unexpected status
 * and throws, naming the step, so a caller sees exactly where it broke.
 */
export async function runAuthoringWorkflow(harness: WorkflowHarness): Promise<WorkflowOutcome> {
  const steps: WorkflowRecord[] = [];
  const step = async (name: string, expected: number, run: () => Promise<{ status: number; body: Record<string, any> }>) => {
    const result = await run();
    steps.push({ step: name, status: result.status, body: result.body });
    if (result.status !== expected) throw new Error(`step "${name}" returned ${result.status} (expected ${expected}): ${JSON.stringify(result.body)}`);
    return result.body;
  };
  const retrieved = async () => (await retrieveApprovedKnowledge(harness.env.DB as D1Database, DRAFT_V1.title))
    .some((excerpt) => JSON.stringify(excerpt).includes(documentId));
  const revisionStatus = (revisionId: string) => (harness.database.sqlite.prepare("SELECT status FROM knowledge_document_revisions WHERE id = ?").get(revisionId) as { status: string } | undefined)?.status ?? null;
  const answer = () => (harness.database.sqlite.prepare("SELECT direct_answer FROM knowledge_documents WHERE id = ?").get(documentId) as { direct_answer: string } | undefined)?.direct_answer ?? null;

  await step("reader cannot create a draft", 403, () => harness.call(createDraft, "POST", "/api/admin/knowledge/draft", { fields: DRAFT_V1 }, { as: READER }));
  await step("unauthenticated create is refused", 403, () => harness.call(createDraft, "POST", "/api/admin/knowledge/draft", { fields: DRAFT_V1 }, { as: null }));
  await step("cross-origin create is refused", 403, () => harness.call(createDraft, "POST", "/api/admin/knowledge/draft", { fields: DRAFT_V1 }, { origin: "https://evil.example" }));
  await step("invalid draft is refused", 400, () => harness.call(createDraft, "POST", "/api/admin/knowledge/draft", { fields: { ...DRAFT_V1, directAnswer: "short" } }));

  const created = await step("editor creates a draft", 201, () => harness.call(createDraft, "POST", "/api/admin/knowledge/draft", { fields: DRAFT_V1 }));
  const documentId = String(created.id);
  await step("duplicate question is refused", 409, () => harness.call(createDraft, "POST", "/api/admin/knowledge/draft", { fields: DRAFT_V1 }));

  await step("editor saves an edit of revision 1", 200, () => harness.call(saveDraft, "PUT", "/api/admin/knowledge/draft", { id: documentId, expectedRevision: 1, changeSummary: "Tightened the direct answer", fields: DRAFT_V2 }));
  await step("a stale save of revision 1 is refused", 409, () => harness.call(saveDraft, "PUT", "/api/admin/knowledge/draft", { id: documentId, expectedRevision: 1, fields: DRAFT_V1 }));
  await step("revision history lists both saves", 200, () => harness.call(revisionHistory, "GET", `/api/admin/knowledge/revisions?documentId=${encodeURIComponent(documentId)}`));

  // Associate the existing reviewed evidence while still a draft, so the
  // refusal below is the review-state rule, not the evidence gate.
  for (const [sectionKey, claimRelationship] of [["direct_answer", "answers"], ["detailed_explanation", "supports"]] as const) {
    await step(`editor associates the existing reviewed evidence with ${sectionKey}`, 200, () => harness.call(mapSection, "POST", "/api/admin/knowledge/map", {
      knowledgeDocumentId: documentId, sectionKey, canonicalClaimId: EXISTING_EVIDENCE.claimId, claimRelationship,
      assertions: [{ claimAssertionId: EXISTING_EVIDENCE.assertionId, relationship: "supports" }],
      requestId: `cr02-map-${sectionKey}`,
    }));
  }
  const retrievedWhileDraft = await retrieved();
  await step("publisher approval of a plain (mapped) draft is refused", 409, () => harness.call(approve, "PATCH", "/api/admin/knowledge/approve", { id: documentId, visibility: "public_knowledge" }));

  await step("editor submits revision 2 for review", 200, () => harness.call(submitForReview, "POST", "/api/admin/knowledge/submit", { id: documentId, expectedRevision: 2 }));
  const retrievedWhileAwaitingReview = await retrieved();
  await step("reader cannot approve", 403, () => harness.call(approve, "PATCH", "/api/admin/knowledge/approve", { id: documentId }, { as: READER }));
  await step("unauthenticated approval is refused", 403, () => harness.call(approve, "PATCH", "/api/admin/knowledge/approve", { id: documentId }, { as: null }));

  await step("publisher approves the submitted, mapped draft", 200, () => harness.call(approve, "PATCH", "/api/admin/knowledge/approve", { id: documentId, visibility: "public_knowledge" }));
  const publishedAnswerAfterApproval = answer();
  const retrievedAfterApproval = await retrieved();

  // Revision with a new, unmapped material section: refused; public text unchanged.
  const unmapped = await step("editing the published document with an unmapped new section proposes a revision", 202, () => harness.call(saveDraft, "PUT", "/api/admin/knowledge/draft", { id: documentId, expectedRevision: 2, changeSummary: "Add an unmapped limitations section", fields: UNMAPPED_REVISION }));
  const publishedAnswerWhileRevisionPending = answer();
  const retrievedWhileRevisionPending = await retrieved();
  await step("a revision with a missing evidence mapping cannot be published", 409, () => harness.call(reviewRevision, "PATCH", "/api/admin/knowledge/revisions", { revisionId: unmapped.revisionId, decision: "approve" }));
  const publishedAnswerAfterMissingMappingRefusal = answer();
  const unmappedRevisionStatusAfterRefusal = revisionStatus(String(unmapped.revisionId));
  await step("publisher rejects the unmapped revision", 200, () => harness.call(reviewRevision, "PATCH", "/api/admin/knowledge/revisions", { revisionId: unmapped.revisionId, decision: "reject", reviewNote: "New section has no reviewed evidence" }));

  // Revision whose mapped evidence has gone stale: refused; public text unchanged.
  const proposed = await step("editing the published document proposes a reviewed revision", 202, () => harness.call(saveDraft, "PUT", "/api/admin/knowledge/draft", { id: documentId, expectedRevision: 3, changeSummary: "Add retention limits", fields: PUBLISHED_EDIT }));
  // As the KC-11D freshness pipeline would mark it.
  harness.database.sqlite.prepare("UPDATE claim_assertions SET freshness_state = 'stale' WHERE id = ?").run(EXISTING_EVIDENCE.assertionId);
  await step("a revision whose mapped evidence is stale cannot be published", 409, () => harness.call(reviewRevision, "PATCH", "/api/admin/knowledge/revisions", { revisionId: proposed.revisionId, decision: "approve" }));
  const publishedAnswerAfterStaleRefusal = answer();
  const revisionStatusAfterStaleRefusal = revisionStatus(String(proposed.revisionId));
  // Fixture event: the evidence is re-reviewed as current.
  harness.database.sqlite.prepare("UPDATE claim_assertions SET freshness_state = 'current' WHERE id = ?").run(EXISTING_EVIDENCE.assertionId);

  await step("reader cannot approve the revision", 403, () => harness.call(reviewRevision, "PATCH", "/api/admin/knowledge/revisions", { revisionId: proposed.revisionId, decision: "approve" }, { as: READER }));
  await step("publisher approves the valid reviewed revision", 200, () => harness.call(reviewRevision, "PATCH", "/api/admin/knowledge/revisions", { revisionId: proposed.revisionId, decision: "approve", reviewNote: "Checked retention wording" }));
  const publishedAnswerAfterRevisionApproval = answer();
  const retrievedAfterRevisionApproval = await retrieved();

  const unpublished = await step("a second document stays an unreviewed draft", 201, () => harness.call(createDraft, "POST", "/api/admin/knowledge/draft", { fields: UNPUBLISHED_DRAFT }));
  const submitted = await step("a third document is created", 201, () => harness.call(createDraft, "POST", "/api/admin/knowledge/draft", { fields: SUBMITTED_UNMAPPED }));
  await step("the third document is submitted for review", 200, () => harness.call(submitForReview, "POST", "/api/admin/knowledge/submit", { id: submitted.id, expectedRevision: 1 }));
  await step("approval before evidence mapping is refused by the gate", 409, () => harness.call(approve, "PATCH", "/api/admin/knowledge/approve", { id: submitted.id }));
  return {
    documentId,
    unpublishedId: String(unpublished.id),
    submittedUnmappedId: String(submitted.id),
    unmappedRevisionId: String(unmapped.revisionId),
    validRevisionId: String(proposed.revisionId),
    publishedAnswerAfterMissingMappingRefusal,
    publishedAnswerAfterStaleRefusal,
    unmappedRevisionStatusAfterRefusal,
    revisionStatusAfterStaleRefusal,
    retrievedWhileRevisionPending,
    retrievedAfterRevisionApproval,
    steps,
    publishedAnswerAfterApproval,
    publishedAnswerWhileRevisionPending,
    publishedAnswerAfterRevisionApproval,
    retrievedWhileDraft,
    retrievedWhileAwaitingReview,
    retrievedAfterApproval,
  };
}
