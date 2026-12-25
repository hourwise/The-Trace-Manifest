export interface CanonicalClaimWriteInput {
  feedItemId: number;
  clusterId: number | null;
  sourceId: number;
  sourceUrl: string;
  sourceUrlHash?: string | null;
  title: string;
  author?: string | null;
  publishedAt?: string | null;
  content?: string | null;
  claimText: string;
  claimClass: string;
  claimDomain: string;
  materiality: "low" | "standard" | "high" | "critical";
  confidence: number;
  extractionMethod: string;
  extractionVersion: string;
  /** Story-targeted extraction: every write is conditional, inside the same
   *  batch, on the story still being current and still containing the feed
   *  item, and an already-existing assertion still gets its missing story link.
   *  The queue runner leaves this unset and keeps its original behaviour. */
  selectedStory?: boolean;
}

export interface CanonicalClaimWriteResult {
  canonicalClaimId: string;
  assertionId: string;
  sourceDocumentVersionId: string;
  sourceDocumentId: string;
  sourceDocumentInserted: boolean | null;
  sourceDocumentVersionInserted: boolean | null;
  canonicalClaimInserted: boolean;
  inserted: boolean;
  storyClaimInserted: boolean | null;
  /** Selected-story writes only: the link was refused because the canonical
   *  claim was not current (CURRENT_CLAIM_SQL) at write time. */
  storyClaimRefused?: boolean;
}

/**
 * Writes a newly extracted feed claim only to the canonical graph. Feed
 * ingestion has no immutable source version yet, so this creates a bounded
 * metadata-only version; a later KC-03 capture may replace it with a full
 * immutable version without changing the claim identifier.
 */
export async function writeCanonicalClaim(
  db: D1Database,
  input: CanonicalClaimWriteInput,
): Promise<CanonicalClaimWriteResult> {
  const sourceUrlHash = input.sourceUrlHash ?? await sha256(input.sourceUrl);
  const contentHash = await sha256(`${input.title}\n${input.author ?? ""}\n${input.publishedAt ?? ""}\n${input.content ?? ""}`);
  const sourceDocument = await db.prepare(
    "SELECT id FROM source_documents WHERE canonical_url_hash = ? LIMIT 1",
  ).bind(sourceUrlHash).first<{ id: string }>();
  const sourceDocumentId = sourceDocument?.id ?? `feed-source-${sourceUrlHash.slice(0, 32)}`;
  const sourceVersionId = `feed-source-version-${sourceUrlHash.slice(0, 20)}-${contentHash.slice(0, 20)}`;
  const claimHash = await sha256(`${input.claimClass}:${input.claimDomain}:${input.claimText}`);
  const canonicalClaimId = `feed-canonical-claim-${input.feedItemId}-${claimHash.slice(0, 24)}`;
  const assertionId = `feed-claim-assertion-${input.feedItemId}-${claimHash.slice(0, 24)}`;
  const admittedAt = new Date().toISOString();

  const existing = await db.prepare(
    "SELECT id FROM claim_assertions WHERE id = ?",
  ).bind(assertionId).first<{ id: string }>();
  if (existing && input.selectedStory && input.clusterId != null) {
    const [, link] = await db.batch([
      selectedStoryGuard(db, input.clusterId, input.feedItemId),
      storyClaimStatement(db, input.clusterId, canonicalClaimId, input.materiality, input.feedItemId, true),
    ]);
    return {
      canonicalClaimId,
      assertionId,
      sourceDocumentVersionId: sourceVersionId,
      sourceDocumentId,
      sourceDocumentInserted: null,
      sourceDocumentVersionInserted: null,
      canonicalClaimInserted: false,
      inserted: false,
      storyClaimInserted: rowInserted(link),
      storyClaimRefused: !rowInserted(link) && !await storyClaimExists(db, input.clusterId, canonicalClaimId),
    };
  }
  if (existing) {
    return {
      canonicalClaimId,
      assertionId,
      sourceDocumentVersionId: sourceVersionId,
      sourceDocumentId,
      sourceDocumentInserted: null,
      sourceDocumentVersionInserted: null,
      canonicalClaimInserted: false,
      inserted: false,
      storyClaimInserted: null,
    };
  }

  const statements = [
    db.prepare(`
      INSERT OR IGNORE INTO source_documents
        (id, canonical_url, canonical_url_hash, source_id, media_kind,
         admission_state, copyright_storage_mode)
      VALUES (?, ?, ?, ?, 'html', 'admitted', 'metadata_only')
    `).bind(sourceDocumentId, input.sourceUrl, sourceUrlHash, input.sourceId),
    db.prepare(`
      UPDATE source_documents
      SET source_id = COALESCE(?, source_id), admission_state = 'admitted',
          last_seen_at = datetime('now'), updated_at = datetime('now')
      WHERE id = ?
    `).bind(input.sourceId, sourceDocumentId),
    db.prepare(`
      INSERT OR IGNORE INTO source_document_versions
        (id, source_document_id, content_hash, retrieved_url, retrieved_at,
         http_status, media_type, title, author, published_at, extraction_status,
         extraction_method, extraction_version)
      VALUES (?, ?, ?, ?, ?, 200, 'text/html', ?, ?, ?, 'metadata_only',
              'feed_claim_compatibility', ?)
    `).bind(
      sourceVersionId, sourceDocumentId, contentHash, input.sourceUrl, admittedAt,
      input.title, input.author ?? null, input.publishedAt ?? null, input.extractionVersion,
    ),
    db.prepare(`
      UPDATE source_documents SET current_version_id = ?, updated_at = datetime('now')
      WHERE id = ?
    `).bind(sourceVersionId, sourceDocumentId),
    db.prepare(`
      INSERT OR IGNORE INTO canonical_claims
        (id, canonical_text, claim_class, claim_domain, current_state, materiality)
      VALUES (?, ?, ?, ?, 'active', ?)
    `).bind(canonicalClaimId, input.claimText, input.claimClass, input.claimDomain, input.materiality),
    db.prepare(`
      INSERT OR IGNORE INTO claim_assertions
        (id, canonical_claim_id, source_document_version_id, assertion_text,
         relationship, source_role, directness, evidence_treatment,
         admission_state, freshness_state, extraction_method, extraction_version,
         confidence, reviewer_state)
      VALUES (?, ?, ?, ?, 'reports', 'reported_claim', 'direct',
              'factual_support', 'pending', 'current', ?, ?, ?, 'proposed')
    `).bind(
      assertionId, canonicalClaimId, sourceVersionId, input.claimText,
      input.extractionMethod, input.extractionVersion, Math.max(0, Math.min(1, input.confidence)),
    ),
  ];
  const guarded = !!input.selectedStory && input.clusterId != null;
  if (input.clusterId != null) {
    statements.push(storyClaimStatement(db, input.clusterId, canonicalClaimId, input.materiality, input.feedItemId, guarded));
  }
  const results = (await db.batch(guarded
    ? [selectedStoryGuard(db, input.clusterId!, input.feedItemId), ...statements]
    : statements)).slice(guarded ? 1 : 0);
  const assertionResult = results[5];
  const storyClaimResult = input.clusterId != null ? results[6] : undefined;
  return {
    canonicalClaimId,
    assertionId,
    sourceDocumentVersionId: sourceVersionId,
    sourceDocumentId,
    sourceDocumentInserted: rowInserted(results[0]),
    sourceDocumentVersionInserted: rowInserted(results[2]),
    canonicalClaimInserted: rowInserted(results[4]),
    inserted: rowInserted(assertionResult),
    storyClaimInserted: input.clusterId != null ? rowInserted(storyClaimResult) : null,
    ...(guarded ? {
      storyClaimRefused: !rowInserted(storyClaimResult) && !await storyClaimExists(db, input.clusterId!, canonicalClaimId),
    } : {}),
  };
}

export const STALE_STORY_SELECTION = "stale_story_selection";

/** Aborts the whole batch (json() of a non-JSON code fails) unless the story is
 *  current and still contains the feed item, so a stale selection writes
 *  nothing. The same idiom guards imported-proposal promotion. */
export function selectedStoryGuard(db: D1Database, clusterId: number, feedItemId: number): D1PreparedStatement {
  return db.prepare(`
    SELECT json(CASE WHEN EXISTS (
        SELECT 1 FROM story_clusters
        WHERE id = ? AND publication_status NOT IN ('withdrawn', 'superseded')
      ) AND EXISTS (
        SELECT 1 FROM story_cluster_members WHERE cluster_id = ? AND feed_item_id = ?
      ) THEN '{}' ELSE '${STALE_STORY_SELECTION}' END)
  `).bind(clusterId, clusterId, feedItemId);
}

/** The existing current-claim predicate (ask, public evidence, knowledge
 *  matching, related evidence): corrected, superseded and retired claims are
 *  no longer current; active, qualified and disputed claims are. */
export const INACTIVE_CLAIM_STATES = ["corrected", "superseded", "retired"] as const;
export const CURRENT_CLAIM_SQL = `current_state NOT IN (${INACTIVE_CLAIM_STATES.map((state) => `'${state}'`).join(", ")})`;

/** With `requireCurrent`, the link is written only if the claim is current at
 *  write time, inside the same batch; a non-current claim is never linked. */
export function storyClaimStatement(
  db: D1Database,
  clusterId: number,
  canonicalClaimId: string,
  materiality: CanonicalClaimWriteInput["materiality"],
  feedItemId: number,
  requireCurrent = false,
): D1PreparedStatement {
  const values = [
    clusterId, canonicalClaimId,
    materiality === "high" || materiality === "critical" ? "primary" : "supporting",
    materiality, feedItemId,
  ];
  if (!requireCurrent) {
    return db.prepare(`
      INSERT OR IGNORE INTO story_claims
        (story_cluster_id, canonical_claim_id, role, materiality, display_order)
      VALUES (?, ?, ?, ?, ?)
    `).bind(...values);
  }
  return db.prepare(`
    INSERT OR IGNORE INTO story_claims
      (story_cluster_id, canonical_claim_id, role, materiality, display_order)
    SELECT ?, ?, ?, ?, ?
    WHERE EXISTS (SELECT 1 FROM canonical_claims WHERE id = ? AND ${CURRENT_CLAIM_SQL})
  `).bind(...values, canonicalClaimId);
}

/** A conditional link that inserted nothing either already existed or was
 *  refused because the claim was not current at write time; links are not
 *  removed by extraction, so a missing link after the write means refused. */
export async function storyClaimExists(db: D1Database, clusterId: number, canonicalClaimId: string): Promise<boolean> {
  return !!await db.prepare(
    "SELECT 1 AS linked FROM story_claims WHERE story_cluster_id = ? AND canonical_claim_id = ?",
  ).bind(clusterId, canonicalClaimId).first();
}

// Each write is a single-row INSERT OR IGNORE, so any change means the row was
// inserted. D1 includes trigger-written rows in meta.changes (canonical_claims
// has a knowledge-search AFTER INSERT trigger), so an exact `=== 1` check would
// misreport a new row as reused.
function rowInserted(result: D1Result | undefined): boolean {
  return Number(result?.meta.changes ?? 0) > 0;
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
