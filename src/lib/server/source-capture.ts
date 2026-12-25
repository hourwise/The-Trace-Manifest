/**
 * KC-03C: persist an already-admitted source version without making it public
 * evidence. Large/original bodies and structured extraction stay in private
 * R2; D1 receives identifiers, hashes, metadata, and an idempotent R2 outbox.
 */

import type { ExtractedHtmlDocument } from "./source-extraction";
import { triggerKnowledgeReview } from "./knowledge-change-proposals";
import {
  hashNormalizedSourceContent,
  hashTransportBody,
  policyVersionFor,
  SOURCE_HASH_SEMANTICS_VERSION,
} from "./source-version-identity";
import { pdfExtractionStateForStorageMode } from "./source-governance-state";

export type SourceCaptureStorageMode = "metadata_only" | "short_excerpt" | "private_full_text" | "editor_supplied_document" | "prohibited";

export interface SourceCaptureEnvironment {
  DB: D1Database;
  RAW_STORE: Pick<R2Bucket, "put" | "delete">;
}

export interface SourceCaptureInput {
  canonicalUrl: string;
  retrievedUrl: string;
  contentType: string;
  body: string;
  extraction: ExtractedHtmlDocument;
  mediaKind: "html" | "markdown" | "plain_text" | "pdf" | "image" | "other";
  admissionState: "admitted";
  copyrightStorageMode: SourceCaptureStorageMode;
  sourceId?: number | null;
  httpStatus?: number | null;
  retrievedAt?: string;
  correlationId?: string;
  maximumBytes?: number;
  /** Exact response-byte hash from the retrieval boundary, when available. */
  transportHash?: string;
  /** Replays a previously committed new-version review after a post-commit failure. */
  replayEvidenceReview?: boolean;
}

export interface SourceCaptureResult {
  sourceDocumentId: string;
  sourceDocumentVersionId: string;
  canonicalUrlHash: string;
  /** Compatibility alias: exact transport hash formerly called contentHash. */
  contentHash: string;
  transportHash: string;
  normalizedContentHash: string;
  hashSemanticsVersion: typeof SOURCE_HASH_SEMANTICS_VERSION;
  r2OriginalKey: string | null;
  r2ExtractedKey: string | null;
  extractionStatus: "captured" | "metadata_only";
  idempotencyKey: string | null;
  observationClassification: SourceObservationClassification;
}

export type SourceObservationClassification =
  | "substantive_content_change"
  | "reference_only_drift"
  | "transport_only_drift"
  | "unchanged";

export type SourceCaptureErrorCode = "invalid_input" | "storage_not_permitted" | "body_too_large" | "r2_write_failed" | "database_write_failed" | "review_trigger_failed" | "storage_reconciliation_required";

/** Bounded identities an authorised reconciliation needs: which version may
 *  have committed, and which preserved attempt objects it would reference. */
export interface SourceCaptureReconciliation {
  sourceDocumentId: string;
  sourceDocumentVersionId: string;
  r2OriginalKey: string | null;
  r2ExtractedKey: string | null;
  cause: string;
}

export class SourceCaptureError extends Error {
  reconciliation?: SourceCaptureReconciliation;
  constructor(message: string, readonly code: SourceCaptureErrorCode, readonly status: 400 | 413 | 500 = 400) {
    super(message);
    this.name = "SourceCaptureError";
  }
}

export interface PdfCaptureInput {
  canonicalUrl: string;
  retrievedUrl: string;
  bytes: Uint8Array;
  contentType: string;
  admissionState: "admitted";
  copyrightStorageMode: SourceCaptureStorageMode;
  displayName?: string | null;
  sourceId?: number | null;
  httpStatus?: number | null;
  retrievedAt?: string;
  correlationId?: string;
  maximumBytes?: number;
  transportHash?: string;
}

export interface PdfCaptureResult {
  sourceDocumentId: string;
  sourceDocumentVersionId: string;
  canonicalUrlHash: string;
  contentHash: string;
  transportHash: string;
  normalizedContentHash: string;
  r2OriginalKey: string | null;
  extractionState: "pending" | "metadata_only";
  storageState: "private_stored";
  idempotencyKey: string;
  observationClassification: SourceObservationClassification;
}

const DEFAULT_MAXIMUM_BYTES = 512 * 1024;

/** Captures one admitted source version, safely retryable for the same content. */
export async function captureAdmittedSource(
  env: SourceCaptureEnvironment,
  input: SourceCaptureInput,
): Promise<SourceCaptureResult> {
  const canonicalUrl = normaliseSourceUrl(input.canonicalUrl);
  const retrievedUrl = normaliseSourceUrl(input.retrievedUrl);
  const maximumBytes = boundedMaximum(input.maximumBytes);
  const bodyBytes = new TextEncoder().encode(input.body);
  if (!canonicalUrl || !retrievedUrl || !input.contentType || !input.body || input.admissionState !== "admitted") {
    throw new SourceCaptureError("Only an admitted, non-empty source can be captured.", "invalid_input");
  }
  if (bodyBytes.byteLength > maximumBytes) {
    throw new SourceCaptureError("The source exceeds the capture size limit.", "body_too_large", 413);
  }
  if (input.copyrightStorageMode === "prohibited") {
    throw new SourceCaptureError("This source storage mode prohibits capture.", "storage_not_permitted");
  }

  const canonicalUrlHash = await sha256(canonicalUrl);
  const transportHash = input.transportHash ?? await hashTransportBody(input.body);
  if (!/^[0-9a-f]{64}$/i.test(transportHash)) {
    throw new SourceCaptureError("The source transport hash is invalid.", "invalid_input");
  }
  const normalized = await hashNormalizedSourceContent(input.mediaKind === "html"
    ? { mediaKind: "html", body: input.body, extraction: input.extraction, canonicalUrl }
    : { mediaKind: input.mediaKind, body: input.body, extraction: input.extraction });
  const normalizedContentHash = normalized.normalizedContentHash;
  // The table's only uniqueness key is (source_document_id, content_hash). A
  // version is identified by (source document, hash semantics, normalized
  // content), so the compatibility value is derived from exactly that: the same
  // transport bytes normalized under a newer policy are a distinct version and
  // must not collide with the earlier one. Earlier rows keep their
  // transport-derived value; transport_hash keeps the response-byte identity.
  const versionContentHash = await sha256(`${SOURCE_HASH_SEMANTICS_VERSION}:${normalizedContentHash}`);
  const sourceDocumentId = `source-${canonicalUrlHash}`;
  const existingVersion = await env.DB.prepare(`
    SELECT id, r2_original_key, r2_extracted_key, extraction_status
    FROM source_document_versions
    WHERE source_document_id = ?
      AND normalized_content_hash = ?
      AND hash_semantics_version = ?
    ORDER BY created_at ASC, id ASC
    LIMIT 1
  `).bind(sourceDocumentId, normalizedContentHash, SOURCE_HASH_SEMANTICS_VERSION).first<{
    id: string;
    r2_original_key: string | null;
    r2_extracted_key: string | null;
    extraction_status: "captured" | "metadata_only" | null;
  }>();
  const sourceDocumentVersionId = existingVersion?.id
    ?? `source-version-${canonicalUrlHash}-${SOURCE_HASH_SEMANTICS_VERSION}-${normalizedContentHash}`;
  const previousObservation = existingVersion ? await env.DB.prepare(`
    SELECT transport_hash, normalized_links_hash
    FROM source_document_version_observations
    WHERE source_document_version_id = ?
    ORDER BY julianday(retrieved_at) DESC, retrieved_at DESC, id DESC
    LIMIT 1
  `).bind(existingVersion.id).first<{ transport_hash: string; normalized_links_hash: string | null }>() : null;
  const observationClassification: SourceObservationClassification = !existingVersion
    ? "substantive_content_change"
    : previousObservation?.transport_hash === transportHash
      ? "unchanged"
      : previousObservation?.normalized_links_hash !== normalized.diagnostics.normalizedLinksHash
        ? "reference_only_drift"
        : "transport_only_drift";
  const canStoreBody = input.copyrightStorageMode === "private_full_text" || input.copyrightStorageMode === "editor_supplied_document";
  const shouldStoreBody = canStoreBody && !existingVersion;
  const extractionStatus = shouldStoreBody
    ? (input.extraction.extractionState === "extracted" ? "captured" : "metadata_only")
    : (existingVersion?.extraction_status ?? "metadata_only");
  // A new version's artifacts are written under keys unique to this attempt,
  // so no attempt can overwrite, or later clean up, another version's or
  // another attempt's objects. Existing versions keep the keys they recorded.
  const attemptPrefix = `knowledge/${canonicalUrlHash}/versions/${normalizedContentHash}/${crypto.randomUUID()}`;
  const r2OriginalKey = existingVersion?.r2_original_key ?? (shouldStoreBody ? `${attemptPrefix}/original` : null);
  const r2ExtractedKey = existingVersion?.r2_extracted_key ?? (shouldStoreBody ? `${attemptPrefix}/extracted.json` : null);
  const idempotencyKey = existingVersion ? (r2OriginalKey ? `r2-put:${sourceDocumentVersionId}` : null) : (shouldStoreBody ? `r2-put:${sourceDocumentVersionId}` : null);
  const extractedBody = JSON.stringify(input.extraction);
  const retrievedAt = input.retrievedAt ?? new Date().toISOString();

  if (shouldStoreBody) {
    try {
      await env.RAW_STORE.put(r2OriginalKey!, input.body, {
        httpMetadata: { contentType: input.contentType },
        customMetadata: {
          artifact_kind: "source_original",
          content_hash: transportHash,
          source_document_id: sourceDocumentId,
          source_document_version_id: sourceDocumentVersionId,
        },
      });
      await env.RAW_STORE.put(r2ExtractedKey!, extractedBody, {
        httpMetadata: { contentType: "application/json" },
        customMetadata: {
          artifact_kind: "source_extraction",
          source_content_hash: transportHash,
          source_document_id: sourceDocumentId,
          source_document_version_id: sourceDocumentVersionId,
        },
      });
    } catch {
      // Nothing references these attempt-unique keys before the metadata batch.
      await env.RAW_STORE.delete([r2OriginalKey!, r2ExtractedKey!]).catch(() => undefined);
      throw new SourceCaptureError("The source could not be written to private storage.", "r2_write_failed", 500);
    }
  }

  // Once the metadata batch is dispatched it may commit at any later time, even
  // after it has reported an error, so this attempt's objects are never
  // deleted after that point: an absent reference is not proof of non-commit.
  let batchDispatched = false;
  try {
    const statements = [
      env.DB.prepare(`
        INSERT OR IGNORE INTO source_documents
          (id, canonical_url, canonical_url_hash, source_id, media_kind, admission_state, copyright_storage_mode)
        VALUES (?, ?, ?, ?, ?, 'admitted', ?)
      `).bind(sourceDocumentId, canonicalUrl, canonicalUrlHash, input.sourceId ?? null, input.mediaKind, input.copyrightStorageMode),
      env.DB.prepare(`
        UPDATE source_documents
        SET source_id = COALESCE(?, source_id), admission_state = 'admitted',
            copyright_storage_mode = ?, retrieval_state = 'available', retrieval_reason = NULL,
            retrieval_diagnostics_json = '{}', retrieval_retryable = 0,
            capture_state = ?, capture_reason = ?, capture_diagnostics_json = ?, capture_retryable = 0,
            last_seen_at = ?, updated_at = datetime('now')
        WHERE id = ?
      `).bind(
        input.sourceId ?? null, input.copyrightStorageMode,
        input.extraction.extractionState === "extracted" ? "captured" : "metadata_only",
        input.extraction.extractionState === "extracted" ? null : "no_usable_extracted_text",
        JSON.stringify({ warnings: input.extraction.diagnostics.warnings }),
        retrievedAt, sourceDocumentId,
      ),
      ...(existingVersion ? [] : [env.DB.prepare(`
        INSERT OR IGNORE INTO source_document_versions
          (id, source_document_id, content_hash, transport_hash, normalized_content_hash,
           hash_semantics_version, retrieved_url, retrieved_at, http_status, media_type,
           byte_length, title, author, published_at, r2_original_key, r2_extracted_key,
           extraction_status, extraction_method, extraction_version,
           extraction_state, storage_state, state_reason, state_diagnostics_json, processing_retryable)
        VALUES (
          ?, ?, ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?, ?, ?
        )
      `).bind(
        sourceDocumentVersionId, sourceDocumentId, versionContentHash, transportHash, normalizedContentHash,
        SOURCE_HASH_SEMANTICS_VERSION, retrievedUrl, retrievedAt,
        input.httpStatus ?? null, input.contentType, bodyBytes.byteLength,
        input.extraction.title, input.extraction.author, input.extraction.publishedAt,
        r2OriginalKey, r2ExtractedKey, extractionStatus,
        input.extraction.diagnostics.extractionMethod, policyVersionFor(input.mediaKind),
        input.extraction.extractionState === "extracted" ? "extracted" : "metadata_only",
        r2OriginalKey ? "private_stored" : "metadata_only",
        input.extraction.extractionState === "extracted" ? null : "no_usable_extracted_text",
        JSON.stringify({ warnings: input.extraction.diagnostics.warnings }),
        0,
      )]),
      env.DB.prepare(`
        INSERT OR IGNORE INTO source_document_version_observations
          (id, source_document_version_id, transport_hash, normalized_content_hash,
           hash_semantics_version, retrieved_url, retrieved_at, http_status, media_type,
           byte_length, extraction_version, normalized_metadata_hash,
           normalized_blocks_hash, normalized_links_hash, normalized_structure_hash,
           block_count, link_count, heading_count, extraction_container,
           extraction_truncated, normalization_policy_version)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(
        `observation-${sourceDocumentVersionId}-${transportHash}`, sourceDocumentVersionId,
        transportHash, normalizedContentHash, SOURCE_HASH_SEMANTICS_VERSION,
        retrievedUrl, retrievedAt, input.httpStatus ?? null, input.contentType,
        bodyBytes.byteLength, policyVersionFor(input.mediaKind),
        normalized.diagnostics.normalizedMetadataHash,
        normalized.diagnostics.normalizedBlocksHash,
        normalized.diagnostics.normalizedLinksHash,
        normalized.diagnostics.normalizedStructureHash,
        normalized.diagnostics.blockCount,
        normalized.diagnostics.linkCount,
        normalized.diagnostics.headingCount,
        normalized.diagnostics.extractionContainer,
        normalized.diagnostics.extractionTruncated ? 1 : 0,
        normalized.diagnostics.normalizationPolicyVersion,
      ),
      env.DB.prepare(`
        UPDATE source_documents SET current_version_id = ?, last_seen_at = ?, updated_at = datetime('now') WHERE id = ?
      `).bind(sourceDocumentVersionId, retrievedAt, sourceDocumentId),
    ];
    if (idempotencyKey) {
      statements.push(env.DB.prepare(`
        INSERT OR IGNORE INTO knowledge_index_operations
          (id, operation_kind, subject_type, subject_id, desired_content_hash, idempotency_key)
        VALUES (?, 'r2_put', 'source_document_version', ?, ?, ?)
      `).bind(`operation-${idempotencyKey}`, sourceDocumentVersionId, transportHash, idempotencyKey));
    }
    batchDispatched = true;
    await env.DB.batch(statements);
  } catch (error) {
    if (shouldStoreBody && batchDispatched) {
      throw reconciliationRequired(
        "The source metadata outcome is uncertain; its private artifacts were preserved for reconciliation.",
        { sourceDocumentId, sourceDocumentVersionId, r2OriginalKey, r2ExtractedKey, cause: boundedCause(error) },
      );
    }
    // Not dispatched: nothing can reference this attempt's unique keys.
    if (shouldStoreBody) await env.RAW_STORE.delete([r2OriginalKey!, r2ExtractedKey!]).catch(() => undefined);
    throw new SourceCaptureError("The source metadata could not be recorded.", "database_write_failed", 500);
  }

  // A concurrent attempt may have committed this same version first; its keys
  // are the version's. This attempt's own objects are then unreferenced.
  let storedOriginalKey = r2OriginalKey;
  let storedExtractedKey = r2ExtractedKey;
  if (shouldStoreBody) {
    const committed = await env.DB.prepare(
      "SELECT r2_original_key, r2_extracted_key FROM source_document_versions WHERE id = ?",
    ).bind(sourceDocumentVersionId).first<{ r2_original_key: string | null; r2_extracted_key: string | null }>().catch(() => null);
    if (!committed) {
      throw reconciliationRequired(
        "The committed source version could not be confirmed; its private artifacts were preserved for reconciliation.",
        { sourceDocumentId, sourceDocumentVersionId, r2OriginalKey, r2ExtractedKey, cause: "committed_version_unconfirmed" },
      );
    }
    if (committed.r2_original_key !== r2OriginalKey) {
      // The batch completed and the version holds another attempt's keys, so
      // this attempt's own unique keys can never be referenced.
      await env.RAW_STORE.delete([r2OriginalKey!, r2ExtractedKey!]).catch(() => undefined);
      storedOriginalKey = committed.r2_original_key;
      storedExtractedKey = committed.r2_extracted_key;
    }
  }

  if (!existingVersion || input.replayEvidenceReview) {
    try {
      await triggerKnowledgeReview(env.DB, {
        kind: "evidence_changed",
        sourceDocumentIds: [sourceDocumentId],
        sourceDocumentVersionId,
        eventId: sourceDocumentVersionId,
      });
    } catch {
      throw new SourceCaptureError(
        "The source version was committed but its evidence review trigger failed.",
        "review_trigger_failed",
        500,
      );
    }
  }

  return {
    sourceDocumentId, sourceDocumentVersionId, canonicalUrlHash,
    contentHash: transportHash, transportHash, normalizedContentHash,
    hashSemanticsVersion: SOURCE_HASH_SEMANTICS_VERSION,
    r2OriginalKey: storedOriginalKey, r2ExtractedKey: storedExtractedKey, extractionStatus, idempotencyKey, observationClassification,
  };
}

/**
 * A non-retryable stop for an outcome only an authorised reconciliation can
 * settle. Nothing is deleted or retried; the identities are carried and logged.
 */
function reconciliationRequired(message: string, reconciliation: SourceCaptureReconciliation): SourceCaptureError {
  const error = new SourceCaptureError(message, "storage_reconciliation_required", 500);
  error.reconciliation = reconciliation;
  console.warn(JSON.stringify({ event: "source_capture_reconciliation_required", ...reconciliation }));
  return error;
}

function boundedCause(error: unknown): string {
  return (error instanceof Error ? `${error.name}: ${error.message}` : "unknown_failure").slice(0, 200);
}

/**
 * KC-03H: retain an admitted PDF as an opaque private artifact. This function
 * deliberately accepts bytes, never decodes them, and never creates an
 * extraction artifact, chunk, claim, summary, embedding, or evidence record.
 */
export async function captureAdmittedPdfSource(
  env: SourceCaptureEnvironment,
  input: PdfCaptureInput,
): Promise<PdfCaptureResult> {
  const canonicalUrl = normaliseSourceUrl(input.canonicalUrl);
  const retrievedUrl = normaliseSourceUrl(input.retrievedUrl);
  const maximumBytes = boundedMaximum(input.maximumBytes);
  if (!canonicalUrl || !retrievedUrl || input.admissionState !== "admitted" || input.contentType !== "application/pdf" || input.bytes.byteLength === 0) {
    throw new SourceCaptureError("Only an admitted, non-empty PDF can be captured.", "invalid_input");
  }
  if (input.bytes.byteLength > maximumBytes) {
    throw new SourceCaptureError("The PDF exceeds the capture size limit.", "body_too_large", 413);
  }
  if (input.copyrightStorageMode === "prohibited") {
    throw new SourceCaptureError("This source storage mode prohibits capture.", "storage_not_permitted");
  }
  if (!isValidPdfEnvelope(input.bytes)) {
    throw new SourceCaptureError("The uploaded bytes are not a valid PDF envelope.", "invalid_input");
  }

  const canonicalUrlHash = await sha256(canonicalUrl);
  const transportHash = input.transportHash ?? await sha256Bytes(input.bytes);
  if (!/^[0-9a-f]{64}$/i.test(transportHash)) {
    throw new SourceCaptureError("The PDF transport hash is invalid.", "invalid_input");
  }
  const normalizedContentHash = transportHash.toLowerCase();
  const versionContentHash = await sha256(`${SOURCE_HASH_SEMANTICS_VERSION}:${transportHash}`);
  const sourceDocumentId = `source-${canonicalUrlHash}`;
  const existingVersion = await env.DB.prepare(`
    SELECT id, r2_original_key, storage_state, extraction_state
    FROM source_document_versions
    WHERE source_document_id = ? AND normalized_content_hash = ? AND hash_semantics_version = ?
    ORDER BY created_at ASC, id ASC LIMIT 1
  `).bind(sourceDocumentId, normalizedContentHash, SOURCE_HASH_SEMANTICS_VERSION).first<{
    id: string;
    r2_original_key: string | null;
    storage_state: string | null;
    extraction_state: string | null;
  }>();
  const sourceDocumentVersionId = existingVersion?.id
    ?? `source-version-${canonicalUrlHash}-${SOURCE_HASH_SEMANTICS_VERSION}-${normalizedContentHash}`;
  const extractionState = pdfExtractionStateForStorageMode(input.copyrightStorageMode);
  const observationClassification: SourceObservationClassification = existingVersion ? "unchanged" : "substantive_content_change";
  const r2OriginalKey = existingVersion?.r2_original_key ?? `knowledge/${canonicalUrlHash}/versions/${transportHash}/original`;
  const idempotencyKey = `r2-put:${sourceDocumentVersionId}`;
  const retrievedAt = input.retrievedAt ?? new Date().toISOString();
  const diagnostics = {
    artifact: "opaque_pdf_original",
    parser: "none",
    extractionState,
    displayName: input.displayName ? input.displayName.slice(0, 255) : null,
  };
  const metadataHash = await sha256(JSON.stringify({ mediaKind: "pdf", displayName: input.displayName ?? null }));
  const emptyHash = await sha256("[]");
  const structureHash = await sha256(JSON.stringify({ mediaKind: "pdf", parser: "none" }));
  const shouldSeedMetadata = !existingVersion;

  try {
    await env.DB.batch([
      env.DB.prepare(`
        INSERT OR IGNORE INTO source_documents
          (id, canonical_url, canonical_url_hash, source_id, media_kind, admission_state, copyright_storage_mode)
        VALUES (?, ?, ?, ?, 'pdf', 'admitted', ?)
      `).bind(sourceDocumentId, canonicalUrl, canonicalUrlHash, input.sourceId ?? null, input.copyrightStorageMode),
      env.DB.prepare(`
        UPDATE source_documents
        SET source_id = COALESCE(?, source_id), media_kind = 'pdf', admission_state = 'admitted',
            copyright_storage_mode = ?, retrieval_state = 'available', retrieval_reason = NULL,
            retrieval_diagnostics_json = '{}', retrieval_retryable = 0,
            capture_state = 'captured', capture_reason = ?, capture_diagnostics_json = ?, capture_retryable = 0,
            last_seen_at = ?, updated_at = datetime('now')
        WHERE id = ?
      `).bind(
        input.sourceId ?? null, input.copyrightStorageMode,
        extractionState === "pending" ? "pdf_original_stored_extraction_pending" : "pdf_original_stored_metadata_only",
        JSON.stringify(diagnostics), retrievedAt, sourceDocumentId,
      ),
      ...(shouldSeedMetadata ? [env.DB.prepare(`
        INSERT OR IGNORE INTO source_document_versions
          (id, source_document_id, content_hash, transport_hash, normalized_content_hash,
           hash_semantics_version, retrieved_url, retrieved_at, http_status, media_type,
           byte_length, title, r2_original_key, r2_extracted_key,
           extraction_status, extraction_method, extraction_version,
           extraction_state, storage_state, state_reason, state_diagnostics_json, processing_retryable)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL,
                'pending', 'none', 'kc-03h-v1', 'pending', 'private_pending', ?, ?, 0)
      `).bind(
        sourceDocumentVersionId, sourceDocumentId, versionContentHash, transportHash, normalizedContentHash,
        SOURCE_HASH_SEMANTICS_VERSION, retrievedUrl, retrievedAt, input.httpStatus ?? null, input.contentType,
        input.bytes.byteLength, input.displayName ?? null, r2OriginalKey,
        extractionState === "pending" ? "pdf_extraction_pending" : "pdf_metadata_only",
        JSON.stringify(diagnostics),
      )] : []),
      env.DB.prepare(`
        INSERT OR IGNORE INTO source_document_version_observations
          (id, source_document_version_id, transport_hash, normalized_content_hash,
           hash_semantics_version, retrieved_url, retrieved_at, http_status, media_type,
           byte_length, extraction_version, normalized_metadata_hash, normalized_blocks_hash,
           normalized_links_hash, normalized_structure_hash, block_count, link_count,
           heading_count, extraction_container, extraction_truncated, normalization_policy_version)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'kc-03h-v1', ?, ?, ?, ?, 0, 0, 0, 'not_applicable', 0, 'source-normalized-pdf-v2')
      `).bind(
        `observation-${sourceDocumentVersionId}-${transportHash}`, sourceDocumentVersionId,
        transportHash, normalizedContentHash, SOURCE_HASH_SEMANTICS_VERSION, retrievedUrl,
        retrievedAt, input.httpStatus ?? null, input.contentType, input.bytes.byteLength,
        metadataHash, emptyHash, emptyHash, structureHash,
      ),
      env.DB.prepare(`
        UPDATE source_documents SET current_version_id = ?, last_seen_at = ?, updated_at = datetime('now') WHERE id = ?
      `).bind(sourceDocumentVersionId, retrievedAt, sourceDocumentId),
      env.DB.prepare(`
        INSERT OR IGNORE INTO knowledge_index_operations
          (id, operation_kind, subject_type, subject_id, desired_content_hash, idempotency_key)
        VALUES (?, 'r2_put', 'source_document_version', ?, ?, ?)
      `).bind(`operation-${idempotencyKey}`, sourceDocumentVersionId, transportHash, idempotencyKey),
    ]);
  } catch {
    throw new SourceCaptureError("The PDF metadata could not be recorded.", "database_write_failed", 500);
  }

  const mustWriteArtifact = !existingVersion || existingVersion.storage_state !== "private_stored";
  if (mustWriteArtifact) {
    try {
      await env.RAW_STORE.put(r2OriginalKey, input.bytes, {
        httpMetadata: { contentType: "application/pdf" },
        customMetadata: {
          artifact_kind: "source_original",
          content_hash: transportHash,
          source_document_id: sourceDocumentId,
          source_document_version_id: sourceDocumentVersionId,
          parser: "none",
        },
      });
      await env.DB.batch([
        env.DB.prepare(`
        UPDATE source_document_versions
          SET extraction_status = ?, extraction_state = ?, storage_state = 'private_stored', state_reason = ?, state_diagnostics_json = ?, processing_retryable = 0
          WHERE id = ?
        `).bind(
          extractionState === "pending" ? "pending" : "metadata_only", extractionState,
          extractionState === "pending" ? "pdf_extraction_pending" : "pdf_metadata_only",
          JSON.stringify(diagnostics), sourceDocumentVersionId,
        ),
      ]);
    } catch {
      await env.DB.prepare(`
        UPDATE source_document_versions
        SET storage_state = 'reconciliation_required', state_reason = 'pdf_private_storage_failed',
            state_diagnostics_json = ?, processing_retryable = 1
        WHERE id = ?
      `).bind(JSON.stringify({ ...diagnostics, retryable: true }), sourceDocumentVersionId).run().catch(() => undefined);
      throw new SourceCaptureError("The PDF could not be written to private storage.", "r2_write_failed", 500);
    }
  }
  if (!mustWriteArtifact) {
    await env.DB.prepare(`
      UPDATE source_document_versions
      SET extraction_status = ?, extraction_state = ?, storage_state = 'private_stored',
          state_reason = ?, state_diagnostics_json = ?, processing_retryable = 0
      WHERE id = ?
    `).bind(
      extractionState === "pending" ? "pending" : "metadata_only", extractionState,
      extractionState === "pending" ? "pdf_extraction_pending" : "pdf_metadata_only",
      JSON.stringify(diagnostics), sourceDocumentVersionId,
    ).run();
  }

  if (!existingVersion) {
    try {
      await triggerKnowledgeReview(env.DB, {
        kind: "evidence_changed",
        sourceDocumentIds: [sourceDocumentId],
        sourceDocumentVersionId,
        eventId: sourceDocumentVersionId,
      });
    } catch {
      throw new SourceCaptureError("The PDF version was committed but its review trigger failed.", "review_trigger_failed", 500);
    }
  }

  return {
    sourceDocumentId, sourceDocumentVersionId, canonicalUrlHash,
    contentHash: transportHash, transportHash, normalizedContentHash,
    r2OriginalKey, extractionState, storageState: "private_stored", idempotencyKey,
    observationClassification,
  };
}

/** Minimal envelope check only; this is intentionally not a PDF parser. */
export function isValidPdfEnvelope(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 8) return false;
  const header = new TextDecoder().decode(bytes.slice(0, 5));
  if (header !== "%PDF-") return false;
  const tailStart = Math.max(0, bytes.byteLength - 1024);
  const tail = new TextDecoder().decode(bytes.slice(tailStart));
  return tail.includes("%%EOF");
}

function boundedMaximum(value: number | undefined): number {
  return Number.isInteger(value) && (value as number) > 0 ? Math.min(value as number, 10 * 1024 * 1024) : DEFAULT_MAXIMUM_BYTES;
}

export function normaliseSourceUrl(value: string): string | null {
  try {
    const url = new URL(value);
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) return null;
    for (const parameter of ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "ref", "source", "fbclid", "gclid"]) {
      url.searchParams.delete(parameter);
    }
    url.hash = "";
    let normalized = url.href;
    if (normalized.endsWith("/") && !url.pathname.endsWith("/")) normalized = normalized.slice(0, -1);
    return normalized;
  } catch {
    return null;
  }
}

async function sha256(value: string): Promise<string> {
  return sha256Bytes(new TextEncoder().encode(value));
}

async function sha256Bytes(value: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", value as unknown as BufferSource);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
