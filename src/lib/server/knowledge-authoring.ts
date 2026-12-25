/**
 * CONTENT-READY-02: manual Knowledge authoring (form editor).
 *
 * A form-authored document is stored in exactly the shape the existing ADR 0017
 * Markdown ingest produces (`document_json` = frontmatter, body, sections,
 * materialClaims, evidenceUrls), so every existing consumer works unchanged:
 * the KC-08 mapper, the approval evidence gate, the public Knowledge page and
 * Ask TRACE retrieval. Nothing here approves, publishes, maps evidence, creates
 * claims or decides assertions.
 *
 * Lifecycle (existing states only):
 *   draft ──save──▶ draft (each save is an attributable revision snapshot)
 *   draft ──submit──▶ needs_review ──edit──▶ draft (resubmission required)
 *   needs_review ──existing PATCH /api/admin/knowledge/approve──▶ approved
 *   approved ──edit──▶ existing KC-10D reviewed revision (public text unchanged
 *                      until a publisher approves the revision)
 *
 * Every write is one D1 batch that begins with a guard: the document must still
 * be in the state the editor saw, at the revision number the editor saw. A
 * concurrent save, submission or approval aborts the whole batch.
 */
import { parseKnowledgeMarkdown } from "./knowledge-markdown";
import { classifySource, matchSourceInRegistry } from "./knowledge-sources";
import { proposeKnowledgeRevision } from "./knowledge-revisions";

export const KNOWLEDGE_AUTHORING_VERSION = "content-ready-02-v1";

export const KNOWLEDGE_TYPES = [
  "definition", "explainer", "comparison", "recommendation", "how_to",
  "current_status", "timeline", "product_profile", "model_profile",
  "policy_summary", "security_advisory", "frequently_asked_question",
] as const;

export const EVIDENCE_STATUSES = [
  "confirmed", "strongly_supported", "provisionally_supported",
  "vendor_reported", "community_reported", "disputed", "unverified",
  "insufficient", "stale",
] as const;

/** States in which the document itself is the editable draft. */
const EDITABLE_DRAFT_STATES = ["draft", "needs_review"] as const;

export interface KnowledgeReference { url: string; label: string; note: string }

export interface KnowledgeDraftFields {
  title: string;
  section: string;
  topic: string | null;
  knowledgeType: string;
  evidenceStatus: string;
  directAnswer: string;
  detailedExplanation: string;
  limitations: string;
  uncertainty: string;
  references: KnowledgeReference[];
  reviewAfter: string | null;
  hardExpiry: string | null;
}

export class KnowledgeAuthoringError extends Error {
  constructor(readonly code: string, message: string, readonly status = 400) {
    super(message);
    this.name = "KnowledgeAuthoringError";
  }
}

// ----------------------------------------------------------- validation ---

const text = (value: unknown) => typeof value === "string" ? value.replace(/\r\n?/g, "\n").trim() : "";
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function bounded(field: string, value: string, min: number, max: number): string {
  if (value.length < min || value.length > max) {
    throw new KnowledgeAuthoringError(`invalid_${field}`, min > 0
      ? `${field} must be between ${min} and ${max} characters.`
      : `${field} must be at most ${max} characters.`);
  }
  return value;
}

/** Body text may use ### sub-headings, but never a line that would start a new section or frontmatter. */
function bodyText(field: string, value: string, min: number, max: number): string {
  bounded(field, value, min, max);
  if (/^(?:#{1,2}\s|---\s*$)/m.test(value)) {
    throw new KnowledgeAuthoringError(`invalid_${field}`, `${field} must not contain "#"/"##" headings or "---" lines; use ### for sub-headings.`);
  }
  return value;
}

function optionalDate(field: string, value: unknown): string | null {
  const raw = text(value);
  if (!raw) return null;
  if (!DATE.test(raw) || Number.isNaN(Date.parse(`${raw}T00:00:00Z`))) {
    throw new KnowledgeAuthoringError(`invalid_${field}`, `${field} must be a YYYY-MM-DD date.`);
  }
  return raw;
}

function references(value: unknown): KnowledgeReference[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > 25) {
    throw new KnowledgeAuthoringError("invalid_references", "references must be a list of at most 25 entries.");
  }
  const seen = new Set<string>();
  return value.map((item, index) => {
    const entry = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    const url = text(entry.url);
    let parsed: URL;
    try { parsed = new URL(url); } catch {
      throw new KnowledgeAuthoringError("invalid_reference_url", `Reference ${index + 1} needs a valid http(s) URL.`);
    }
    if ((parsed.protocol !== "https:" && parsed.protocol !== "http:") || parsed.username || parsed.password
      || url.length > 2_048 || /[\s()<>\[\]]/.test(url)) {
      throw new KnowledgeAuthoringError("invalid_reference_url", `Reference ${index + 1} needs a plain http(s) URL without spaces, brackets or credentials.`);
    }
    if (seen.has(url)) throw new KnowledgeAuthoringError("duplicate_reference", `Reference ${url} is listed twice.`);
    seen.add(url);
    const label = text(entry.label).replace(/[\[\]\n]/g, " ").slice(0, 200) || parsed.hostname;
    const note = text(entry.note).replace(/\n/g, " ");
    bounded("reference_note", note, 0, 500);
    return { url, label, note };
  });
}

/** Validates editor input. Section and topic existence are checked against D1 by the save functions. */
export function validateKnowledgeDraft(raw: unknown): KnowledgeDraftFields {
  const input = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const title = bounded("title", text(input.title).replace(/\n/g, " "), 5, 300);
  const section = text(input.section);
  if (!/^[a-z0-9-]{1,80}$/.test(section)) throw new KnowledgeAuthoringError("invalid_section", "section is required.");
  const topic = text(input.topic) || null;
  if (topic !== null && !/^[a-z0-9-]{1,80}$/.test(topic)) throw new KnowledgeAuthoringError("invalid_topic", "topic is not a valid slug.");
  const knowledgeType = text(input.knowledgeType);
  if (!(KNOWLEDGE_TYPES as readonly string[]).includes(knowledgeType)) {
    throw new KnowledgeAuthoringError("invalid_knowledge_type", `knowledgeType must be one of: ${KNOWLEDGE_TYPES.join(", ")}.`);
  }
  const evidenceStatus = text(input.evidenceStatus) || "unverified";
  if (!(EVIDENCE_STATUSES as readonly string[]).includes(evidenceStatus)) {
    throw new KnowledgeAuthoringError("invalid_evidence_status", `evidenceStatus must be one of: ${EVIDENCE_STATUSES.join(", ")}.`);
  }
  return {
    title,
    section,
    topic,
    knowledgeType,
    evidenceStatus,
    directAnswer: bodyText("directAnswer", text(input.directAnswer), 10, 20_000),
    detailedExplanation: bodyText("detailedExplanation", text(input.detailedExplanation), 0, 50_000),
    limitations: bodyText("limitations", text(input.limitations), 0, 20_000),
    uncertainty: bodyText("uncertainty", text(input.uncertainty), 0, 20_000),
    references: references(input.references),
    reviewAfter: optionalDate("reviewAfter", input.reviewAfter),
    hardExpiry: optionalDate("hardExpiry", input.hardExpiry),
  };
}

// ---------------------------------------------------------- composition ---

/** The ADR 0017 template Markdown for the fields; the single source of the stored document. */
export function composeKnowledgeMarkdown(fields: KnowledgeDraftFields): string {
  const frontmatter = [
    "---",
    `canonical_question: ${fields.title}`,
    `section: ${fields.section}`,
    "topics:",
    ...(fields.topic ? [`  - ${fields.topic}`] : []),
    `knowledge_type: ${fields.knowledgeType}`,
    `evidence_status: ${fields.evidenceStatus}`,
    `review_after: ${fields.reviewAfter ?? ""}`,
    `hard_expiry: ${fields.hardExpiry ?? ""}`,
    "---",
  ];
  const section = (heading: string, body: string) => body ? [`## ${heading}`, "", body, ""] : [];
  const evidence = fields.references.map((reference) =>
    `- [${reference.label}](${reference.url})${reference.note ? ` — ${reference.note}` : ""}`);
  return [
    ...frontmatter,
    "",
    `# ${fields.title}`,
    "",
    ...section("Direct answer", fields.directAnswer),
    ...section("Detailed explanation", fields.detailedExplanation),
    ...section("Important limitations", fields.limitations),
    ...section("What remains uncertain", fields.uncertainty),
    ...(evidence.length ? ["## Evidence", "", ...evidence, ""] : []),
  ].join("\n");
}

export interface ComposedKnowledgeDocument {
  markdown: string;
  documentJson: string;
  directAnswer: string;
  detailedExplanation: string | null;
  evidenceUrls: string[];
  materialClaimCount: number;
}

/** Builds `document_json` with the existing parser, plus the form fields for reopening. */
export function composeKnowledgeDocument(fields: KnowledgeDraftFields): ComposedKnowledgeDocument {
  const markdown = composeKnowledgeMarkdown(fields);
  const parsed = parseKnowledgeMarkdown(markdown);
  if ("error" in parsed) throw new KnowledgeAuthoringError("compose_failed", parsed.error, 500);
  const sections = Object.fromEntries(parsed.sections.map((section) => [section.key, section.body]));
  const documentJson = JSON.stringify({
    frontmatter: parsed.frontmatter,
    body: parsed.body,
    sections,
    materialClaims: parsed.materialClaims,
    evidenceUrls: parsed.evidenceUrls,
    authoring: { version: KNOWLEDGE_AUTHORING_VERSION, fields },
  });
  return {
    markdown,
    documentJson,
    directAnswer: fields.directAnswer,
    detailedExplanation: fields.detailedExplanation || null,
    evidenceUrls: parsed.evidenceUrls.map((entry) => entry.url),
    materialClaimCount: parsed.materialClaims.length,
  };
}

/** The form fields of a stored document: authored fields when present, else read from its sections. */
export function fieldsFromDocument(row: {
  canonical_question: string; section_slug: string; topic_slug: string | null; knowledge_type: string;
  evidence_status: string; direct_answer: string | null; detailed_explanation: string | null;
  document_json: string; review_after: string | null; hard_expiry: string | null;
}): KnowledgeDraftFields {
  let document: { authoring?: { fields?: KnowledgeDraftFields }; sections?: Record<string, string>; evidenceUrls?: Array<{ url: string; name?: string; description?: string }> } = {};
  try { document = JSON.parse(row.document_json); } catch { document = {}; }
  if (document.authoring?.fields) return document.authoring.fields;
  const sections = document.sections ?? {};
  return {
    title: row.canonical_question,
    section: row.section_slug,
    topic: row.topic_slug,
    knowledgeType: row.knowledge_type,
    evidenceStatus: row.evidence_status,
    directAnswer: row.direct_answer ?? sections.direct_answer ?? "",
    detailedExplanation: row.detailed_explanation ?? sections.detailed_explanation ?? "",
    limitations: sections.important_limitations ?? "",
    uncertainty: sections.what_remains_uncertain ?? "",
    references: (document.evidenceUrls ?? []).map((entry) => ({ url: entry.url, label: entry.name ?? entry.url, note: entry.description ?? "" })),
    reviewAfter: row.review_after,
    hardExpiry: row.hard_expiry,
  };
}

// ---------------------------------------------------------------- writes ---

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The ADR 0017 ingest identity: canonical hash of the question, and the derived id. */
export async function knowledgeIdentity(title: string): Promise<{ canonicalHash: string; id: string }> {
  const canonicalHash = await sha256Hex(title.toLowerCase().trim());
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80);
  return { canonicalHash, id: `knowledge-${slug}-${canonicalHash.slice(0, 8)}` };
}

async function assertTaxonomy(db: D1Database, fields: KnowledgeDraftFields): Promise<void> {
  const section = await db.prepare("SELECT slug FROM editorial_sections WHERE slug = ?").bind(fields.section).first<{ slug: string }>();
  if (!section) throw new KnowledgeAuthoringError("section_not_found", `Section "${fields.section}" does not exist.`);
  if (fields.topic) {
    const topic = await db.prepare("SELECT slug FROM editorial_topics WHERE slug = ? AND section_slug = ?").bind(fields.topic, fields.section).first<{ slug: string }>();
    if (!topic) throw new KnowledgeAuthoringError("topic_not_found", `Topic "${fields.topic}" does not exist in section "${fields.section}".`);
  }
}

/** Registry-classified source-link statements (same classification as the ingest path). */
async function sourceStatements(db: D1Database, documentId: string, urls: string[]): Promise<D1PreparedStatement[]> {
  const statements = [db.prepare("DELETE FROM knowledge_document_sources WHERE knowledge_document_id = ?").bind(documentId)];
  for (const url of urls) {
    const matched = await matchSourceInRegistry(db, url);
    const classification = classifySource(matched);
    statements.push(db.prepare(`
      INSERT INTO knowledge_document_sources
        (id, knowledge_document_id, source_reference, claim_reference, source_kind, source_role,
         admission_state, freshness_state, independent_evidence_weight, relationship)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'current', ?, 'supports')
    `).bind(crypto.randomUUID(), documentId, url, matched ? `source:${matched.id}` : "",
      classification.sourceKind, classification.sourceRole, classification.admissionState, classification.independentEvidenceWeight));
  }
  return statements;
}

/** The current reviewed evidence set, frozen into every revision snapshot. */
async function evidenceSetJson(db: D1Database, documentId: string): Promise<string> {
  const [claimLinks, assertionLinks, sourceLinks] = await Promise.all([
    db.prepare("SELECT canonical_claim_id, section_key, relationship, display_order FROM knowledge_document_claims WHERE knowledge_document_id = ? ORDER BY section_key, canonical_claim_id").bind(documentId).all(),
    db.prepare("SELECT section_key, canonical_claim_id, claim_assertion_id, relationship FROM knowledge_document_claim_assertions WHERE knowledge_document_id = ? ORDER BY section_key, canonical_claim_id, claim_assertion_id").bind(documentId).all(),
    db.prepare("SELECT source_reference, claim_reference, source_kind, source_role, admission_state, freshness_state, relationship FROM knowledge_document_sources WHERE knowledge_document_id = ? ORDER BY source_reference, claim_reference").bind(documentId).all(),
  ]);
  return JSON.stringify({ claimLinks: claimLinks.results ?? [], assertionLinks: assertionLinks.results ?? [], sourceLinks: sourceLinks.results ?? [] });
}

/**
 * Aborts the batch (json() of a non-JSON string raises) unless the document is
 * still in one of `states` at `expectedRevision`.
 */
function guard(db: D1Database, documentId: string, states: readonly string[], expectedRevision: number): D1PreparedStatement {
  return db.prepare(`
    SELECT json(CASE WHEN
      EXISTS (SELECT 1 FROM knowledge_documents WHERE id = ? AND status IN (${states.map(() => "?").join(",")}))
      AND (SELECT COALESCE(MAX(revision_number), 0) FROM knowledge_document_revisions WHERE knowledge_document_id = ?) = ?
    THEN '{}' ELSE 'knowledge_document_changed' END)
  `).bind(documentId, ...states, documentId, expectedRevision);
}

function auditStatement(db: D1Database, email: string, action: string, documentId: string, detail: string): D1PreparedStatement {
  return db.prepare(`
    INSERT INTO admin_audit_log
      (event_id, operator_email, operator_role, action, target_type, target_id, request_id, outcome, detail_code)
    VALUES (?, ?, 'publisher', ?, 'knowledge_document', ?, ?, 'succeeded', ?)
  `).bind(crypto.randomUUID(), email, action, documentId, crypto.randomUUID(), detail);
}

/** A pre-publication draft save, recorded as an applied (superseded-by-later-saves) revision. */
function draftRevisionStatements(
  db: D1Database,
  input: { documentId: string; revisionNumber: number; documentJson: string; priorDocumentJson: string; priorEvidenceStatus: string; summary: string; editor: string; evidenceSet: string },
): D1PreparedStatement[] {
  const revisionId = `knowledge-revision-${crypto.randomUUID()}`;
  return [
    db.prepare(`INSERT INTO knowledge_document_revisions
      (id, knowledge_document_id, revision_number, status, document_json, source_set_hash, change_summary, created_by)
      VALUES (?, ?, ?, 'superseded', ?, NULL, ?, ?)`)
      .bind(revisionId, input.documentId, input.revisionNumber, input.documentJson, input.summary, input.editor),
    db.prepare(`INSERT INTO knowledge_revision_decisions
      (revision_id, proposal_id, prior_document_json, prior_source_set_hash, prior_evidence_status, prior_score_snapshot_json, rationale)
      VALUES (?, NULL, ?, NULL, ?, '[]', ?)`)
      .bind(revisionId, input.priorDocumentJson, input.priorEvidenceStatus,
        "Pre-publication draft save. Applied directly to the unpublished draft; publication still requires the approval gate."),
    db.prepare("INSERT INTO knowledge_revision_evidence_snapshots (revision_id, evidence_set_json) VALUES (?, ?)").bind(revisionId, input.evidenceSet),
  ];
}

export interface KnowledgeWriteResult {
  id: string;
  status: string;
  revisionNumber: number;
  mode: "created" | "draft_saved" | "submitted" | "revision_proposed";
  revisionId?: string;
  materialClaimCount?: number;
  sourcesLinked?: number;
}

/** Creates a new internal draft (revision 1). */
export async function createKnowledgeDraft(db: D1Database, raw: unknown, editor: string): Promise<KnowledgeWriteResult> {
  const fields = validateKnowledgeDraft(raw);
  await assertTaxonomy(db, fields);
  const { canonicalHash, id } = await knowledgeIdentity(fields.title);
  const existing = await db.prepare("SELECT id FROM knowledge_documents WHERE canonical_hash = ? OR id = ?").bind(canonicalHash, id).first<{ id: string }>();
  if (existing) throw new KnowledgeAuthoringError("duplicate_question", `A knowledge document already exists for this question (${existing.id}). Open it to edit.`, 409);
  const composed = composeKnowledgeDocument(fields);
  const sources = await sourceStatements(db, id, composed.evidenceUrls);
  await db.batch([
    db.prepare(`INSERT INTO knowledge_documents
      (id, canonical_question, canonical_hash, section_slug, topic_slug, knowledge_type, status, visibility, evidence_status,
       direct_answer, detailed_explanation, document_json, policy_version, review_after, hard_expiry, created_by)
      VALUES (?, ?, ?, ?, ?, ?, 'draft', 'internal', ?, ?, ?, ?, 'trace-knowledge-v1', ?, ?, ?)`)
      .bind(id, fields.title, canonicalHash, fields.section, fields.topic, fields.knowledgeType, fields.evidenceStatus,
        composed.directAnswer, composed.detailedExplanation, composed.documentJson, fields.reviewAfter, fields.hardExpiry, editor),
    ...sources,
    ...draftRevisionStatements(db, {
      documentId: id, revisionNumber: 1, documentJson: composed.documentJson, priorDocumentJson: "{}",
      priorEvidenceStatus: fields.evidenceStatus, summary: "Draft created", editor,
      evidenceSet: JSON.stringify({ claimLinks: [], assertionLinks: [], sourceLinks: [] }),
    }),
    auditStatement(db, editor, "create_knowledge_draft", id, `revision=1;claims=${composed.materialClaimCount}`),
  ]);
  return { id, status: "draft", revisionNumber: 1, mode: "created", materialClaimCount: composed.materialClaimCount, sourcesLinked: composed.evidenceUrls.length };
}

interface StoredDocument {
  id: string; status: string; canonical_question: string; canonical_hash: string; section_slug: string; topic_slug: string | null;
  knowledge_type: string; evidence_status: string; direct_answer: string | null; detailed_explanation: string | null;
  document_json: string; review_after: string | null; hard_expiry: string | null; visibility: string;
  approved_by: string | null; approved_at: string | null; updated_at: string; created_by: string;
}

async function loadDocument(db: D1Database, id: string): Promise<StoredDocument & { revision: number }> {
  if (!/^[A-Za-z0-9_-]{4,240}$/.test(id)) throw new KnowledgeAuthoringError("invalid_document_id", "Invalid knowledge document id.");
  const row = await db.prepare(`
    SELECT kd.*, (SELECT COALESCE(MAX(revision_number), 0) FROM knowledge_document_revisions WHERE knowledge_document_id = kd.id) AS revision
    FROM knowledge_documents kd WHERE kd.id = ?
  `).bind(id).first<StoredDocument & { revision: number }>();
  if (!row) throw new KnowledgeAuthoringError("document_not_found", "Knowledge document not found.", 404);
  return { ...row, revision: Number(row.revision) };
}

function expected(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new KnowledgeAuthoringError("expected_revision_required", "expectedRevision (the revision number you opened) is required.");
  }
  return value;
}

/**
 * Saves an edit. A draft or a document awaiting review is changed in place,
 * with a revision snapshot (an edit returns a submitted document to draft). An
 * approved document is never changed here: the edit becomes a KC-10D reviewed
 * revision, and the public text stays as approved until a publisher reviews it.
 */
export async function updateKnowledgeDraft(
  db: D1Database,
  id: string,
  raw: unknown,
  options: { editor: string; expectedRevision: unknown; changeSummary?: unknown },
): Promise<KnowledgeWriteResult> {
  const expectedRevision = expected(options.expectedRevision);
  const fields = validateKnowledgeDraft(raw);
  await assertTaxonomy(db, fields);
  const current = await loadDocument(db, id);
  if (current.revision !== expectedRevision) {
    throw new KnowledgeAuthoringError("knowledge_document_changed", `The document changed since you opened it (revision ${current.revision}, you opened ${expectedRevision}). Reload before saving.`, 409);
  }
  const summary = bounded("changeSummary", text(options.changeSummary).replace(/\n/g, " ") || "Draft edited", 1, 500);
  const composed = composeKnowledgeDocument(fields);
  const identity = await knowledgeIdentity(fields.title);
  if (identity.canonicalHash !== current.canonical_hash) {
    const clash = await db.prepare("SELECT id FROM knowledge_documents WHERE canonical_hash = ? AND id <> ?").bind(identity.canonicalHash, id).first<{ id: string }>();
    if (clash) throw new KnowledgeAuthoringError("duplicate_question", `Another document already answers this question (${clash.id}).`, 409);
  }

  if (current.status === "approved") {
    // Route through the existing reviewed-revision workflow (KC-10D).
    const pending = await db.prepare("SELECT id FROM knowledge_document_revisions WHERE knowledge_document_id = ? AND status IN ('draft','needs_review') LIMIT 1").bind(id).first<{ id: string }>();
    if (pending) throw new KnowledgeAuthoringError("revision_pending", `A revision (${pending.id}) is already awaiting review. Approve or reject it first.`, 409);
    if (fields.title !== current.canonical_question || fields.section !== current.section_slug
      || fields.topic !== current.topic_slug || fields.knowledgeType !== current.knowledge_type) {
      throw new KnowledgeAuthoringError("published_identity_locked", "The question, section, topic and type of a published document cannot change through a revision.", 409);
    }
    const proposal = await proposeKnowledgeRevision(db, {
      knowledgeDocumentId: id,
      payload: {
        canonicalQuestion: fields.title, directAnswer: composed.directAnswer, detailedExplanation: composed.detailedExplanation,
        documentJson: composed.documentJson, evidenceStatus: fields.evidenceStatus, reviewAfter: fields.reviewAfter, hardExpiry: fields.hardExpiry,
      },
      rationale: `Form edit of published knowledge by ${options.editor}; requires publisher review before it replaces the approved text.`,
      changeSummary: summary,
      createdBy: options.editor,
    });
    // Same audit shape as POST /api/admin/knowledge/revisions.
    await db.prepare(`INSERT INTO admin_audit_log (event_id, operator_email, operator_role, action, target_type, target_id, request_id, outcome, detail_code)
      VALUES (?, ?, 'publisher', 'propose_knowledge_revision', 'knowledge_document_revision', ?, ?, 'succeeded', 'content-ready-02')`)
      .bind(crypto.randomUUID(), options.editor, proposal.revisionId, crypto.randomUUID()).run();
    return { id, status: "approved", revisionNumber: proposal.revisionNumber, mode: "revision_proposed", revisionId: proposal.revisionId, materialClaimCount: composed.materialClaimCount };
  }

  if (!(EDITABLE_DRAFT_STATES as readonly string[]).includes(current.status)) {
    throw new KnowledgeAuthoringError("document_not_editable", `A ${current.status} document cannot be edited here.`, 409);
  }
  const sources = await sourceStatements(db, id, composed.evidenceUrls);
  const revisionNumber = current.revision + 1;
  await db.batch([
    guard(db, id, EDITABLE_DRAFT_STATES, expectedRevision),
    db.prepare(`UPDATE knowledge_documents SET
        canonical_question = ?, canonical_hash = ?, section_slug = ?, topic_slug = ?, knowledge_type = ?,
        evidence_status = ?, direct_answer = ?, detailed_explanation = ?, document_json = ?,
        review_after = ?, hard_expiry = ?, status = 'draft', updated_at = datetime('now')
      WHERE id = ? AND status IN ('draft','needs_review')`)
      .bind(fields.title, identity.canonicalHash, fields.section, fields.topic, fields.knowledgeType, fields.evidenceStatus,
        composed.directAnswer, composed.detailedExplanation, composed.documentJson, fields.reviewAfter, fields.hardExpiry, id),
    ...sources,
    ...draftRevisionStatements(db, {
      documentId: id, revisionNumber, documentJson: composed.documentJson, priorDocumentJson: current.document_json,
      priorEvidenceStatus: current.evidence_status, summary, editor: options.editor, evidenceSet: await evidenceSetJson(db, id),
    }),
    auditStatement(db, options.editor, "save_knowledge_draft", id, `revision=${revisionNumber};from=${current.status}`),
  ]);
  return { id, status: "draft", revisionNumber, mode: "draft_saved", materialClaimCount: composed.materialClaimCount, sourcesLinked: composed.evidenceUrls.length };
}

/** Submits the exact revision the editor saw for publisher review (draft → needs_review). */
export async function submitKnowledgeForReview(
  db: D1Database,
  id: string,
  options: { editor: string; expectedRevision: unknown },
): Promise<KnowledgeWriteResult> {
  const expectedRevision = expected(options.expectedRevision);
  const current = await loadDocument(db, id);
  if (current.status !== "draft") throw new KnowledgeAuthoringError("document_not_draft", `Only a draft can be submitted (this document is ${current.status}).`, 409);
  if (current.revision !== expectedRevision) {
    throw new KnowledgeAuthoringError("knowledge_document_changed", "The document changed since you opened it. Reload before submitting.", 409);
  }
  if (!current.direct_answer || current.direct_answer.trim().length < 10) {
    throw new KnowledgeAuthoringError("direct_answer_required", "A direct answer is required before review.");
  }
  await db.batch([
    guard(db, id, ["draft"], expectedRevision),
    db.prepare("UPDATE knowledge_documents SET status = 'needs_review', updated_at = datetime('now') WHERE id = ? AND status = 'draft'").bind(id),
    auditStatement(db, options.editor, "submit_knowledge_for_review", id, `revision=${expectedRevision}`),
  ]);
  return { id, status: "needs_review", revisionNumber: expectedRevision, mode: "submitted" };
}
