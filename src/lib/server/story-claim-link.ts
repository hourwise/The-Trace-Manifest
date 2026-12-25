/**
 * KC-PILOT-01B: a publisher links one deliberately selected captured canonical
 * claim to an existing story. KC-11C/KC-11D capture creates claims with
 * locator-backed assertions but never attaches them to a story; story-context
 * governance needs that link. This is the bounded bridge between the two.
 *
 * The link is allowed only when the selected assertion is captured evidence for
 * the claim (a stored, hashed source version and a chunk of it), its KC-11C
 * capture request and retrieval show that exact article was captured, and
 * that article URL is one of the story's live member items under a strict
 * comparison (strictArticleUrl). A shared publisher or source registration is
 * never enough: different articles are different sources.
 *
 * It writes only the story_claims row and its audit event, in one batch that
 * re-checks the story, the membership and the evidence at write time (the
 * EDITORIAL-05 guard idiom). It never admits, accepts, refreshes, merges,
 * recalculates or publishes anything: the assertion keeps its state.
 */

import { CURRENT_CLAIM_SQL, selectedStoryGuard, STALE_STORY_SELECTION } from "./canonical-claim-write";

/** The EDITORIAL-05 story-extraction bounds: at most ten members, and only
 *  items still in a live ingestion state count as membership. */
export const STORY_CLAIM_LINK_MEMBER_LIMIT = 10;
const LIVE_MEMBER_STATUSES = ["raw", "classified", "clustered", "published"] as const;
const LIVE_MEMBER_SQL = `ingestion_status IN (${LIVE_MEMBER_STATUSES.map((status) => `'${status}'`).join(", ")})`;
/** Reads at most limit + 1 membership ids from the covering primary-key index
 *  and never sorts, so an oversized story is refused after eleven index
 *  entries instead of after ordering its whole population. */
export const STORY_CLAIM_LINK_MEMBERSHIP_LOOKAHEAD_SQL =
  `SELECT feed_item_id FROM story_cluster_members WHERE cluster_id = ? LIMIT ${STORY_CLAIM_LINK_MEMBER_LIMIT + 1}`;
const RETIRED_STORY_STATUSES = ["withdrawn", "superseded"];
/** KC-11C outcomes that settle an item on a captured version, and the bound
 *  on the provenance rows one version may have (one approved plan holds at
 *  most 25 records). */
const PROVENANCE_OUTCOMES = ["captured_new_document", "captured_new_version", "unchanged"];
const PROVENANCE_ROW_LIMIT = 25;
/** Pure tracking parameters: the only query parameters that never select an
 *  article. normaliseSourceUrl also drops `ref` and `source`, which can. */
const TRACKING_PARAMETERS = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "fbclid", "gclid"];
/** Assertions a reviewer has already set aside are not evidence for a link. */
const EXCLUDED_REVIEWER_STATES = ["rejected", "duplicate", "unsupported"];
const STALE_EVIDENCE_SELECTION = "stale_claim_evidence_selection";

export type StoryClaimLinkErrorCode =
  | "forbidden"
  | "invalid_input"
  | "story_not_found"
  | "story_retired"
  | "story_too_large"
  | "story_has_no_live_members"
  | "claim_not_found"
  | "claim_inactive"
  | "evidence_not_found"
  | "source_version_unverified"
  | "source_identity_unverified"
  | "source_mismatch"
  | "selection_stale";

export class StoryClaimLinkError extends Error {
  constructor(readonly code: StoryClaimLinkErrorCode, message: string, readonly status: 400 | 403 | 404 | 409) {
    super(message);
    this.name = "StoryClaimLinkError";
  }
}

export interface StoryClaimLinkInput {
  clusterId: number;
  canonicalClaimId: string;
  /** The captured evidence the publisher selected, and the version shown with it. */
  claimAssertionId: string;
  sourceDocumentVersionId: string;
  operatorEmail: string;
  operatorRole: string;
  requestId: string;
}

export interface StoryClaimLinkResult {
  outcome: "linked" | "already_linked";
  clusterId: number;
  canonicalClaimId: string;
  claimAssertionId: string;
  sourceDocumentId: string;
  sourceDocumentVersionId: string;
  matchedFeedItemId: number;
  role: "primary" | "supporting";
}

interface Verified {
  feedItemId: number;
  feedItemUrl: string;
  sourceDocumentId: string;
  materiality: "low" | "standard" | "high" | "critical";
  evidence: EvidencePins;
}

/** Every evidence value verification read and accepted. The write batch
 *  requires each one to be present unchanged, as well as still eligible. */
interface EvidencePins {
  chunkId: string;
  startLocator: string;
  endLocator: string;
  documentId: string;
  canonicalUrl: string;
  mediaKind: string;
  r2OriginalKey: string;
  r2ExtractedKey: string;
  transportHash: string;
  normalizedContentHash: string;
  retrievedUrl: string;
}

/** Article identity for this link. The only permitted aliases are WHATWG
 *  normalisation (host case, default port), the fragment and pure tracking
 *  parameters. Scheme, host, path, trailing slash and every other parameter
 *  (including `ref` and `source`), with its value and order, stay
 *  significant. For a URL without `ref` or `source` it equals
 *  normaliseSourceUrl, which capture used for canonical_url. */
export function strictArticleUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) return null;
    for (const parameter of TRACKING_PARAMETERS) url.searchParams.delete(parameter);
    url.hash = "";
    let normalized = url.href;
    if (normalized.endsWith("/") && !url.pathname.endsWith("/")) normalized = normalized.slice(0, -1);
    return normalized;
  } catch {
    return null;
  }
}

/** The locator prefix each capturable media kind's extraction writes. */
const LOCATOR_PREFIX_BY_MEDIA_KIND: Record<string, string> = { html: "html", markdown: "markdown", plain_text: "text" };

/** A usable extraction locator: `<kind>:<start>-<end>` with start < end, in
 *  the document's own media kind. */
function usableLocator(locator: string | null, mediaKind: string): boolean {
  const parts = /^(html|markdown|text):(\d+)-(\d+)$/.exec(locator ?? "");
  return !!parts && parts[1] === LOCATOR_PREFIX_BY_MEDIA_KIND[mediaKind]
    && Number.isSafeInteger(Number(parts[2])) && Number.isSafeInteger(Number(parts[3])) && Number(parts[2]) < Number(parts[3]);
}

/** The publisher route's body handling, separated so the role boundary is
 *  testable without an Access token. Readers are refused before any read. */
export async function storyClaimLinkResponse(
  db: D1Database,
  identity: { email: string; role: string },
  rawBody: string,
  requestId: string,
): Promise<Response> {
  if (identity.role !== "publisher") return Response.json({ error: "Forbidden" }, { status: 403 });
  if (rawBody.length > 4_000) return Response.json({ error: "Request body is too large." }, { status: 413 });
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return Response.json({ error: "Invalid JSON." }, { status: 400 });
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return Response.json({ error: "The request body must be a JSON object." }, { status: 400 });
  }
  const body = parsed as Record<string, unknown>;
  try {
    const result = await linkCapturedClaimToStory(db, {
      clusterId: Number(body.clusterId),
      canonicalClaimId: typeof body.canonicalClaimId === "string" ? body.canonicalClaimId.trim() : "",
      claimAssertionId: typeof body.claimAssertionId === "string" ? body.claimAssertionId.trim() : "",
      sourceDocumentVersionId: typeof body.sourceDocumentVersionId === "string" ? body.sourceDocumentVersionId.trim() : "",
      operatorEmail: identity.email,
      operatorRole: identity.role,
      requestId,
    });
    return Response.json({ success: true, ...result, requestId });
  } catch (error) {
    if (error instanceof StoryClaimLinkError) return Response.json({ error: error.message, code: error.code }, { status: error.status });
    console.error("story-claim link failed", error);
    return Response.json({ error: "The story link could not be saved." }, { status: 500 });
  }
}

/** Links a selected captured claim to a story; idempotent on replay. */
export async function linkCapturedClaimToStory(db: D1Database, input: StoryClaimLinkInput): Promise<StoryClaimLinkResult> {
  if (input.operatorRole !== "publisher") {
    throw new StoryClaimLinkError("forbidden", "Only a publisher can link a claim to a story.", 403);
  }
  validateInput(input);
  const verified = await verifySelection(db, input);
  const role = verified.materiality === "high" || verified.materiality === "critical" ? "primary" : "supporting";
  const result = (outcome: StoryClaimLinkResult["outcome"]): StoryClaimLinkResult => ({
    outcome,
    clusterId: input.clusterId,
    canonicalClaimId: input.canonicalClaimId,
    claimAssertionId: input.claimAssertionId,
    sourceDocumentId: verified.sourceDocumentId,
    sourceDocumentVersionId: input.sourceDocumentVersionId,
    matchedFeedItemId: verified.feedItemId,
    role,
  });
  if (await linked(db, input)) return result("already_linked");

  let results: D1Result[];
  try {
    results = await db.batch([
      // Story still current and the matched item still a member (EDITORIAL-05).
      selectedStoryGuard(db, input.clusterId, verified.feedItemId),
      // The matched item is still live at its verified URL, and the selected
      // evidence still meets the whole eligibility contract with every
      // verified value unchanged: assertion, chunk, version and document.
      db.prepare(`
        SELECT json(CASE WHEN EXISTS (
            SELECT 1 FROM feed_items WHERE id = ? AND url = ? AND ${LIVE_MEMBER_SQL}
          ) AND EXISTS (
            SELECT 1 FROM claim_assertions assertion
            JOIN source_chunks chunk ON chunk.id = assertion.source_chunk_id
            JOIN source_document_versions version ON version.id = assertion.source_document_version_id
            JOIN source_documents document ON document.id = version.source_document_id
            WHERE assertion.id = ? AND assertion.canonical_claim_id = ?
              AND assertion.source_document_version_id = ? AND assertion.source_chunk_id = ?
              AND assertion.admission_state <> 'rejected'
              AND assertion.reviewer_state NOT IN (${EXCLUDED_REVIEWER_STATES.map((state) => `'${state}'`).join(", ")})
              AND assertion.start_locator = ? AND assertion.end_locator = ?
              AND chunk.source_document_version_id = assertion.source_document_version_id
              AND chunk.start_locator = assertion.start_locator AND chunk.end_locator = assertion.end_locator
              AND version.source_document_id = ?
              AND version.storage_state = 'private_stored' AND version.r2_original_key = ? AND version.r2_extracted_key = ?
              AND version.extraction_state = 'extracted'
              AND version.transport_hash = ? AND version.normalized_content_hash = ?
              AND version.retrieved_url = ?
              AND document.canonical_url = ? AND document.media_kind = ? AND document.admission_state = 'admitted'
          ) THEN '{}' ELSE '${STALE_EVIDENCE_SELECTION}' END)
      `).bind(
        verified.feedItemId, verified.feedItemUrl,
        input.claimAssertionId, input.canonicalClaimId, input.sourceDocumentVersionId, verified.evidence.chunkId,
        verified.evidence.startLocator, verified.evidence.endLocator,
        verified.evidence.documentId,
        verified.evidence.r2OriginalKey, verified.evidence.r2ExtractedKey,
        verified.evidence.transportHash, verified.evidence.normalizedContentHash,
        verified.evidence.retrievedUrl,
        verified.evidence.canonicalUrl, verified.evidence.mediaKind,
      ),
      // Linked only if the claim is still current at write time.
      db.prepare(`
        INSERT OR IGNORE INTO story_claims
          (story_cluster_id, canonical_claim_id, role, materiality, display_order, reviewed_by, reviewed_at)
        SELECT ?, ?, ?, ?, ?, ?, datetime('now')
        WHERE EXISTS (SELECT 1 FROM canonical_claims WHERE id = ? AND ${CURRENT_CLAIM_SQL})
      `).bind(
        input.clusterId, input.canonicalClaimId, role, verified.materiality, verified.feedItemId,
        input.operatorEmail, input.canonicalClaimId,
      ),
      // Audited only when this request inserted the link: changes() is the
      // preceding INSERT's own row count.
      db.prepare(`
        INSERT INTO admin_audit_log
          (event_id, operator_email, operator_role, action, target_type, target_id, request_id, outcome, detail_code)
        SELECT ?, ?, 'publisher', 'link_story_claim', 'story_claim', ?, ?, 'succeeded', ?
        WHERE changes() = 1
        ON CONFLICT(event_id) DO NOTHING
      `).bind(
        `${input.requestId}:succeeded`, input.operatorEmail, `${input.clusterId}:${input.canonicalClaimId}`, input.requestId,
        `assertion:${input.claimAssertionId};version:${input.sourceDocumentVersionId};feed_item:${verified.feedItemId}`.slice(0, 500),
      ),
    ]);
  } catch (error: unknown) {
    if (!isGuardAbort(error)) throw error;
    // The batch rolled back. Report the specific change when it is still
    // visible; otherwise the selection simply went stale.
    const current = await verifySelection(db, input);
    if (JSON.stringify(current.evidence) !== JSON.stringify(verified.evidence)) {
      throw new StoryClaimLinkError("source_version_unverified", "The cited source version changed after it was verified; nothing was written.", 409);
    }
    throw new StoryClaimLinkError("selection_stale", "The story, its members or the selected evidence changed before this link was saved; nothing was written.", 409);
  }
  if (Number(results[2]?.meta.changes ?? 0) > 0) return result("linked");
  if (await linked(db, input)) return result("already_linked");
  // Nothing inserted and no link: the claim stopped being current.
  throw new StoryClaimLinkError("claim_inactive", "The claim is corrected, superseded or retired; it was not linked.", 409);
}

function validateInput(input: StoryClaimLinkInput): void {
  const id = /^[A-Za-z0-9_:.-]{4,240}$/;
  if (!Number.isSafeInteger(input.clusterId) || input.clusterId < 1
    || !id.test(input.canonicalClaimId) || !id.test(input.claimAssertionId) || !id.test(input.sourceDocumentVersionId)
    || !input.operatorEmail.trim() || !/^[A-Za-z0-9_-]{8,120}$/.test(input.requestId)) {
    throw new StoryClaimLinkError("invalid_input", "A story id, claim id, assertion id and source version id are required.", 400);
  }
}

/** Bounded reads (each well under D1's 100 bound parameters) that establish
 *  every precondition, or throw the first one that fails. */
async function verifySelection(db: D1Database, input: StoryClaimLinkInput): Promise<Verified> {
  const story = await db.prepare("SELECT publication_status FROM story_clusters WHERE id = ?")
    .bind(input.clusterId).first<{ publication_status: string }>();
  if (!story) throw new StoryClaimLinkError("story_not_found", "The story does not exist.", 404);
  if (RETIRED_STORY_STATUSES.includes(story.publication_status)) {
    throw new StoryClaimLinkError("story_retired", "The story is withdrawn or superseded.", 409);
  }
  const { results: lookahead } = await db.prepare(STORY_CLAIM_LINK_MEMBERSHIP_LOOKAHEAD_SQL)
    .bind(input.clusterId).all<{ feed_item_id: number }>();
  if (lookahead.length > STORY_CLAIM_LINK_MEMBER_LIMIT) {
    throw new StoryClaimLinkError("story_too_large", `The story has more than ${STORY_CLAIM_LINK_MEMBER_LIMIT} member items.`, 409);
  }
  // At most ten accepted members, loaded by id in one statement and ordered
  // here: primary first, then the lowest feed item id.
  const ids = lookahead.map((row) => Number(row.feed_item_id));
  const members = ids.length === 0 ? [] : (await db.prepare(`
    SELECT member.feed_item_id, member.is_primary, item.url, item.ingestion_status
    FROM story_cluster_members member
    JOIN feed_items item ON item.id = member.feed_item_id
    WHERE member.cluster_id = ? AND member.feed_item_id IN (${ids.map(() => "?").join(", ")})
  `).bind(input.clusterId, ...ids).all<{ feed_item_id: number; is_primary: number; url: string; ingestion_status: string }>()).results;
  members.sort((a, b) => Number(b.is_primary) - Number(a.is_primary) || Number(a.feed_item_id) - Number(b.feed_item_id));
  const live = members.filter((member) => (LIVE_MEMBER_STATUSES as readonly string[]).includes(member.ingestion_status));
  if (live.length === 0) throw new StoryClaimLinkError("story_has_no_live_members", "The story has no live member items.", 409);

  const claim = await db.prepare(`SELECT materiality, (${CURRENT_CLAIM_SQL}) AS current FROM canonical_claims WHERE id = ?`)
    .bind(input.canonicalClaimId).first<{ materiality: Verified["materiality"]; current: number }>();
  if (!claim) throw new StoryClaimLinkError("claim_not_found", "The canonical claim does not exist.", 404);
  if (Number(claim.current) !== 1) {
    throw new StoryClaimLinkError("claim_inactive", "The claim is corrected, superseded or retired; it cannot be linked.", 409);
  }

  const evidence = await db.prepare(`
    SELECT assertion.canonical_claim_id, assertion.source_document_version_id, assertion.source_chunk_id,
           assertion.admission_state, assertion.reviewer_state, assertion.start_locator, assertion.end_locator,
           version.source_document_id, version.transport_hash, version.normalized_content_hash,
           version.storage_state, version.extraction_state, version.r2_original_key, version.r2_extracted_key,
           version.retrieved_url,
           document.id AS document_id, document.canonical_url, document.media_kind,
           document.admission_state AS document_admission_state,
           chunk.id AS chunk_id, chunk.source_document_version_id AS chunk_version_id,
           chunk.start_locator AS chunk_start_locator, chunk.end_locator AS chunk_end_locator
    FROM claim_assertions assertion
    LEFT JOIN source_document_versions version ON version.id = assertion.source_document_version_id
    LEFT JOIN source_documents document ON document.id = version.source_document_id
    LEFT JOIN source_chunks chunk ON chunk.id = assertion.source_chunk_id
    WHERE assertion.id = ?
  `).bind(input.claimAssertionId).first<{
    canonical_claim_id: string; source_document_version_id: string | null; source_chunk_id: string | null;
    admission_state: string; reviewer_state: string; start_locator: string | null; end_locator: string | null;
    source_document_id: string | null; transport_hash: string | null; normalized_content_hash: string | null;
    storage_state: string | null; extraction_state: string | null; r2_original_key: string | null; r2_extracted_key: string | null;
    retrieved_url: string | null;
    document_id: string | null; canonical_url: string | null; media_kind: string | null; document_admission_state: string | null;
    chunk_id: string | null; chunk_version_id: string | null; chunk_start_locator: string | null; chunk_end_locator: string | null;
  }>();
  if (!evidence || evidence.canonical_claim_id !== input.canonicalClaimId
    || evidence.admission_state === "rejected" || EXCLUDED_REVIEWER_STATES.includes(evidence.reviewer_state)) {
    throw new StoryClaimLinkError("evidence_not_found", "The selected assertion is not current captured evidence for this claim.", 409);
  }
  if (evidence.source_document_version_id !== input.sourceDocumentVersionId) {
    throw new StoryClaimLinkError("selection_stale", "The selected assertion no longer cites the source version shown.", 409);
  }
  // The eligibility contract (the write batch re-checks it with every value
  // pinned): an admitted document; a version with stored private original and
  // extracted bytes, an extraction and content hashes; and a chunk of that
  // version whose usable locators the assertion cites exactly.
  if (!evidence.source_document_id || evidence.document_id !== evidence.source_document_id
    || !evidence.canonical_url || !evidence.media_kind || evidence.document_admission_state !== "admitted"
    || evidence.storage_state !== "private_stored" || !evidence.r2_original_key || !evidence.r2_extracted_key
    || evidence.extraction_state !== "extracted"
    || !/^[0-9a-f]{64}$/.test(evidence.transport_hash ?? "") || !/^[0-9a-f]{64}$/.test(evidence.normalized_content_hash ?? "")
    || !evidence.retrieved_url
    || !evidence.source_chunk_id || evidence.chunk_id !== evidence.source_chunk_id
    || evidence.chunk_version_id !== evidence.source_document_version_id
    || !usableLocator(evidence.chunk_start_locator, evidence.media_kind) || !usableLocator(evidence.chunk_end_locator, evidence.media_kind)
    || evidence.start_locator !== evidence.chunk_start_locator || evidence.end_locator !== evidence.chunk_end_locator) {
    throw new StoryClaimLinkError("source_version_unverified", "The cited source version is not a verified captured version.", 409);
  }
  const pins: EvidencePins = {
    chunkId: evidence.source_chunk_id,
    startLocator: evidence.chunk_start_locator!,
    endLocator: evidence.chunk_end_locator!,
    documentId: evidence.document_id,
    canonicalUrl: evidence.canonical_url,
    mediaKind: evidence.media_kind,
    r2OriginalKey: evidence.r2_original_key,
    r2ExtractedKey: evidence.r2_extracted_key,
    transportHash: evidence.transport_hash!,
    normalizedContentHash: evidence.normalized_content_hash!,
    retrievedUrl: evidence.retrieved_url,
  };

  await verifyCaptureProvenance(db, input.sourceDocumentVersionId, pins);

  // The source must be one of the story's own articles: the same verified
  // canonical URL, never merely the same publisher or source registration.
  const match = live.find((member) => strictArticleUrl(member.url) === evidence.canonical_url);
  if (!match) {
    throw new StoryClaimLinkError("source_mismatch", "The captured source is not one of this story's member articles.", 409);
  }
  return {
    feedItemId: match.feed_item_id,
    feedItemUrl: match.url,
    sourceDocumentId: evidence.source_document_id,
    materiality: claim.materiality,
    evidence: pins,
  };
}

/** The provenance read: every KC-11C item settled on this version, with its
 *  approved plan. There is no index on source_document_version_id, so this
 *  scans the governed KC-11C ledger (human-approved batches of at most 25). */
export const STORY_CLAIM_LINK_PROVENANCE_SQL = `
    SELECT item.inventory_record_id, item.retrieved_url, batch.plan_json
    FROM knowledge_source_backfill_items item
    JOIN knowledge_source_backfill_batches batch ON batch.id = item.batch_id
    WHERE item.source_document_version_id = ?
      AND item.outcome IN (${PROVENANCE_OUTCOMES.map((outcome) => `'${outcome}'`).join(", ")})
    LIMIT ${PROVENANCE_ROW_LIMIT + 1}
  `;

/** Capture normalisation drops `ref` and `source` and follows redirects, so a
 *  version's canonical URL alone cannot show which article was captured. The
 *  retained KC-11C request and retrieval must: every item settled on the
 *  version was requested at exactly the canonical URL (no selector
 *  discarded) and retrieved there (no redirect to another article), and the
 *  version itself was retrieved at that URL. Other capture paths keep no
 *  request URL and are refused. */
async function verifyCaptureProvenance(db: D1Database, versionId: string, pins: EvidencePins): Promise<void> {
  const refuse = (): never => {
    throw new StoryClaimLinkError("source_identity_unverified", "The captured version has no consistent KC-11C request and retrieval at its canonical URL.", 409);
  };
  if (pins.retrievedUrl !== pins.canonicalUrl) refuse();
  const { results: rows } = await db.prepare(STORY_CLAIM_LINK_PROVENANCE_SQL)
    .bind(versionId).all<{ inventory_record_id: string; retrieved_url: string | null; plan_json: string }>();
  if (rows.length === 0 || rows.length > PROVENANCE_ROW_LIMIT) refuse();
  for (const row of rows) {
    let selected: unknown;
    try {
      selected = (JSON.parse(row.plan_json) as { selected?: unknown }).selected;
    } catch {
      refuse();
    }
    if (!Array.isArray(selected) || selected.length > PROVENANCE_ROW_LIMIT) refuse();
    const records = (selected as Array<{ id?: unknown; url?: unknown }>).filter((record) => record?.id === row.inventory_record_id);
    if (records.length !== 1 || typeof records[0].url !== "string") refuse();
    if (strictArticleUrl(records[0].url as string) !== pins.canonicalUrl) refuse();
    if (strictArticleUrl(row.retrieved_url) !== pins.canonicalUrl) refuse();
  }
}

async function linked(db: D1Database, input: StoryClaimLinkInput): Promise<boolean> {
  return !!await db.prepare("SELECT 1 AS linked FROM story_claims WHERE story_cluster_id = ? AND canonical_claim_id = ?")
    .bind(input.clusterId, input.canonicalClaimId).first();
}

/** A guard's json() of a non-JSON code aborts and rolls back the whole batch. */
function isGuardAbort(error: unknown): boolean {
  const message = String(error instanceof Error ? error.message : error);
  return message.includes(STALE_STORY_SELECTION) || message.includes(STALE_EVIDENCE_SELECTION) || /malformed JSON/i.test(message);
}
