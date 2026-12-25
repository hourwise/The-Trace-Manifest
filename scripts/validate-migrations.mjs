import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";

const db = new DatabaseSync(":memory:");
try {
  db.exec("PRAGMA foreign_keys = ON");
  for (const file of ["db/schema.sql", "db/migration-5e-publication.sql"]) db.exec(readFileSync(file, "utf8"));

  // Representative pre-stabilisation state: existing rows must survive and default closed.
  db.exec(`
    INSERT INTO models (id, name, slug, provider, openness) VALUES (1, 'Existing model', 'existing-model', 'Existing provider', 'api_only');
    INSERT INTO providers (id, name, slug) VALUES (1, 'Existing provider', 'existing-provider');
    INSERT INTO provider_models (id, provider_id, model_id) VALUES (1, 1, 1);
    INSERT INTO benchmarks (id, name, slug, purpose, domain) VALUES (1, 'Existing benchmark', 'existing-benchmark', 'Migration fixture', 'general');
    INSERT INTO benchmark_runs (id, benchmark_id, model_id, score, test_date) VALUES (1, 1, 1, 1.0, '2026-07-01');
    INSERT INTO ingestion_jobs (id, job_type, status) VALUES (1, 'fetch', 'completed');
    INSERT INTO cron_runs (id, cron_expression, status) VALUES (1, '0 0 * * *', 'completed');
  `);
  db.exec(readFileSync("db/migration-stabilisation-security.sql", "utf8"));
  db.exec(readFileSync("db/migration-0015-editorial-desk.sql", "utf8"));
  db.exec(readFileSync("db/migration-0016-knowledge-builder-foundation.sql", "utf8"));
  db.exec(readFileSync("db/migration-0017-multilingual-source-provenance.sql", "utf8"));
  db.exec(readFileSync("db/migration-0032-knowledge-continuity.sql", "utf8"));
  db.exec(readFileSync("db/migration-0032-knowledge-continuity.sql", "utf8"));
  db.exec(readFileSync("db/migration-0033-knowledge-reconciliation-state.sql", "utf8"));
  db.exec(readFileSync("db/migration-0033-knowledge-reconciliation-state.sql", "utf8"));
  db.exec(readFileSync("db/migration-0034-structured-source-extraction.sql", "utf8"));
  db.exec(readFileSync("db/migration-0034-structured-source-extraction.sql", "utf8"));
  db.exec(readFileSync("db/migration-0035-extraction-run-metadata.sql", "utf8"));
  db.exec(readFileSync("db/migration-0035-extraction-run-metadata.sql", "utf8"));
  db.exec(readFileSync("db/migration-0036-extraction-review-history.sql", "utf8"));
  db.exec(readFileSync("db/migration-0036-extraction-review-history.sql", "utf8"));
  db.exec(readFileSync("db/migration-0037-claim-match-candidates.sql", "utf8"));
  db.exec(readFileSync("db/migration-0037-claim-match-candidates.sql", "utf8"));
  db.exec(readFileSync("db/migration-0038-claim-match-review.sql", "utf8"));
  db.exec(readFileSync("db/migration-0038-claim-match-review.sql", "utf8"));
  db.exec(readFileSync("db/migration-0039-claim-provenance-proposals.sql", "utf8"));
  db.exec(readFileSync("db/migration-0039-claim-provenance-proposals.sql", "utf8"));
  db.exec(readFileSync("db/migration-0040-provenance-group-proposals.sql", "utf8"));
  db.exec(readFileSync("db/migration-0040-provenance-group-proposals.sql", "utf8"));
  db.exec(readFileSync("db/migration-0041-claim-relationship-proposals.sql", "utf8"));
  db.exec(readFileSync("db/migration-0041-claim-relationship-proposals.sql", "utf8"));
  db.exec(readFileSync("db/migration-0042-claim-conflict-cases.sql", "utf8"));
  db.exec(readFileSync("db/migration-0042-claim-conflict-cases.sql", "utf8"));
  db.exec(readFileSync("db/migration-0043-legacy-claims-cutover.sql", "utf8"));
  db.exec(readFileSync("db/migration-0043-legacy-claims-cutover.sql", "utf8"));
  db.exec(readFileSync("db/migration-0044-story-related-item-reviews.sql", "utf8"));
  db.exec(readFileSync("db/migration-0044-story-related-item-reviews.sql", "utf8"));
  db.exec(readFileSync("db/migration-0045-claim-score-snapshots.sql", "utf8"));
  db.exec(readFileSync("db/migration-0045-claim-score-snapshots.sql", "utf8"));
  db.exec(readFileSync("db/migration-0046-score-snapshot-explanations.sql", "utf8"));
  db.exec(readFileSync("db/migration-0046-score-snapshot-explanations.sql", "utf8"));
  db.exec(readFileSync("db/migration-0047-evidence-change-approvals.sql", "utf8"));
  db.exec(readFileSync("db/migration-0047-evidence-change-approvals.sql", "utf8"));
  db.exec(readFileSync("db/migration-0048-knowledge-source-link-audit.sql", "utf8"));
  db.exec(readFileSync("db/migration-0048-knowledge-source-link-audit.sql", "utf8"));
  db.exec(readFileSync("db/migration-0049-knowledge-change-proposal-index.sql", "utf8"));
  db.exec(readFileSync("db/migration-0049-knowledge-change-proposal-index.sql", "utf8"));
  db.exec(readFileSync("db/migration-0050-knowledge-retrieval-indexes.sql", "utf8"));
  db.exec(readFileSync("db/migration-0050-knowledge-retrieval-indexes.sql", "utf8"));
  db.exec(readFileSync("db/migration-0051-knowledge-embedding-index-state.sql", "utf8"));
  db.exec(readFileSync("db/migration-0051-knowledge-embedding-index-state.sql", "utf8"));
  db.exec(readFileSync("db/migration-0052-knowledge-impact-proposals.sql", "utf8"));
  db.exec(readFileSync("db/migration-0052-knowledge-impact-proposals.sql", "utf8"));
  db.exec(readFileSync("db/migration-0053-knowledge-revision-decisions.sql", "utf8"));
  db.exec(readFileSync("db/migration-0053-knowledge-revision-decisions.sql", "utf8"));
  db.exec(readFileSync("db/migration-0054-knowledge-revision-immutability.sql", "utf8"));
  db.exec(readFileSync("db/migration-0054-knowledge-revision-immutability.sql", "utf8"));
  db.exec(readFileSync("db/migration-0055-knowledge-embedding-confirmation.sql", "utf8"));
  db.exec(readFileSync("db/migration-0055-knowledge-embedding-confirmation.sql", "utf8"));
  db.exec(readFileSync("db/migration-0056-kc-11c-bounded-source-backfill.sql", "utf8"));
  db.exec(readFileSync("db/migration-0056-kc-11c-bounded-source-backfill.sql", "utf8"));
  db.exec(readFileSync("db/migration-0057-kc-11c-backfill-integrity.sql", "utf8"));
  db.exec(readFileSync("db/migration-0057-kc-11c-backfill-integrity.sql", "utf8"));
  db.exec(readFileSync("db/migration-0058-kc-11c-final-integrity.sql", "utf8"));
  db.exec(readFileSync("db/migration-0058-kc-11c-final-integrity.sql", "utf8"));
  // 0059 uses additive ALTER TABLE statements and is intentionally applied
  // once here; D1 applies each numbered migration once in production.
  db.exec(readFileSync("db/migration-0059-source-version-hash-semantics.sql", "utf8"));
  db.exec(readFileSync("db/migration-0060-source-identity-component-diagnostics.sql", "utf8"));
  db.exec(readFileSync("db/migration-0061-normalized-content-v2.sql", "utf8"));
  db.exec(readFileSync("db/migration-0062-normalized-content-v3-reference-drift.sql", "utf8"));
  db.exec(readFileSync("db/migration-0063-kc-03f-upload-source-states.sql", "utf8"));
  db.exec(readFileSync("db/migration-0064-kc-03h-pdf-upload-state.sql", "utf8"));
  db.exec(readFileSync("db/migration-0065-public-evidence-graph-indexes.sql", "utf8"));
  db.exec(readFileSync("db/migration-0066-kc-11d-bounded-expiry.sql", "utf8"));
  db.exec(readFileSync("db/migration-0067-kc-11g-h-remediation.sql", "utf8"));
  db.exec(readFileSync("db/migration-0068-v1-freshness-review.sql", "utf8"));
  db.exec(readFileSync("db/migration-0069-trace-d1-reverse-membership-index.sql", "utf8"));
  db.exec(readFileSync("db/migration-0071-trace-v1-bounded-activation.sql", "utf8"));
  db.exec(readFileSync("db/migration-0072-trace-v1-scheduler-leases.sql", "utf8"));
  db.exec(readFileSync("db/migration-0073-assertion-governance.sql", "utf8"));
  db.exec(readFileSync("db/migration-0074-assertion-reviewer-governance.sql", "utf8"));
  db.exec(readFileSync("db/migration-0075-claim-extraction-run-ledger.sql", "utf8"));
  db.exec(readFileSync("db/migration-0076-evidence-library-governance.sql", "utf8"));
  db.exec(readFileSync("db/migration-0077-editorial-source-identity.sql", "utf8"));
  db.exec(readFileSync("db/migration-0080-local-news-import.sql", "utf8"));
  db.exec(readFileSync("db/migration-0082-local-knowledge-import.sql", "utf8"));
  db.exec(readFileSync("db/migration-0083-hardware-model-engram-matrix.sql", "utf8"));
  // 0077 must also apply where 0069 already created the reverse membership index.
  db.exec(readFileSync("db/migration-0069-trace-d1-reverse-membership-index.sql", "utf8"));
  const clusterColumns = new Set(db.prepare("PRAGMA table_info(story_clusters)").all().map((row) => row.name));
  if (!clusterColumns.has("primary_source_key")) throw new Error("Missing story_clusters.primary_source_key");
  const sourceKeyIndex = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_story_clusters_primary_source_key'").get()?.sql ?? "";
  if (!/UNIQUE/i.test(sourceKeyIndex) || !/primary_source_key IS NOT NULL/i.test(sourceKeyIndex)) throw new Error("primary_source_key must have a unique partial index");

  const requiredTables = [
    "ai_requests", "ai_budget_reservations", "ai_usage_ledger", "ai_quota_usage",
    "ai_concurrency_leases", "ai_circuit_breakers", "admin_request_nonces", "admin_audit_log",
    "question_gaps", "question_gap_examples", "knowledge_documents", "knowledge_document_revisions",
    "knowledge_document_sources", "knowledge_document_relationships", "knowledge_generation_jobs",
    "feed_item_translations", "source_documents", "source_document_versions", "source_chunks",
    "provenance_groups", "source_provenance_memberships", "canonical_claims", "claim_assertions",
    "story_claims", "knowledge_document_claims", "knowledge_document_claim_assertions",
    "story_relationships", "knowledge_change_proposals", "evidence_score_snapshots",
    "knowledge_processing_jobs", "knowledge_index_operations", "knowledge_index_operation_receipts",
    "knowledge_reconciliation_runs",
    "knowledge_source_backfill_batches", "knowledge_source_backfill_items", "knowledge_source_backfill_item_events",
    "knowledge_source_backfill_inventory_snapshots", "knowledge_source_backfill_inventory_authority",
    "knowledge_source_backfill_attempts",
    "source_document_version_observations",
    "source_upload_intakes",
    "knowledge_extraction_runs", "knowledge_extraction_run_outputs",
    "knowledge_extraction_reviews",
    "knowledge_claim_match_candidates",
    "knowledge_claim_match_reviews",
    "knowledge_claim_provenance_proposals", "knowledge_claim_provenance_reviews",
    "knowledge_provenance_group_proposals", "knowledge_provenance_group_reviews",
    "knowledge_claim_relationship_proposals", "knowledge_claim_relationship_reviews",
    "knowledge_claim_conflict_cases", "knowledge_claim_conflict_reviews",
    "legacy_claim_cutover", "legacy_claim_evidence_map",
    "story_related_item_reviews", "story_claim_evidence_attachments",
    "canonical_claim_score_snapshots",
    "evidence_score_snapshot_explanations",
    "evidence_change_approvals",
    "evidence_freshness_reviews",
    "trace_v1_activation_receipts",
    "trace_runtime_resource_identity",
    "kc11g_story_claim_score_work",
    "kc11g_deferred_score_work",
    "knowledge_source_link_migration_audit",
    "knowledge_search_records",
    "knowledge_search_fts",
    "knowledge_embedding_runs",
    "knowledge_embedding_index_items",
    "knowledge_impact_proposals",
    "knowledge_revision_decisions",
    "knowledge_revision_evidence_snapshots",
    "assertion_governance_events", "assertion_governance_recalculation_jobs",
    "claim_extraction_runs", "claim_extraction_run_items", "claim_extraction_run_effects",
    "cron_scheduler_leases",
    "knowledge_import_batches", "knowledge_import_items",
    "inference_engines", "model_variants", "hardware_profiles", "verified_benchmarks",
  ];
  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name));
  for (const table of requiredTables) if (!tables.has(table)) throw new Error(`Missing table ${table}`);

  const engramColumns = {
    inference_engines: ["id", "slug", "name", "repo_url", "latest_version", "supported_backends_json", "supported_formats_json", "setup_guide_slug", "notes", "updated_at"],
    model_variants: ["id", "model_family", "display_name", "total_params_b", "active_params_b", "is_moe", "quant_format", "weight_size_gib", "max_context", "is_abliterated", "tags_json", "licence", "hf_repo", "hf_revision", "recommended_engine_slug", "source_hash", "updated_at"],
    hardware_profiles: ["id", "slug", "name", "vendor", "arch", "vram_gib", "bandwidth_gbps", "fp16_tflops", "tdp_watts", "supports_cuda13", "supports_fp8", "notes", "updated_at"],
    verified_benchmarks: ["id", "hardware_slug", "engine_slug", "model_variant_id", "context_tokens", "prefill_tps", "decode_tps", "vram_used_gib", "ram_used_gib", "source_label", "measured_at"],
  };
  for (const [table, columns] of Object.entries(engramColumns)) {
    const actual = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name));
    for (const column of columns) if (!actual.has(column)) throw new Error(`Missing ${table}.${column}`);
  }
  const engramIndexes = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_%engram%' OR name LIKE 'idx_verified_benchmarks%' OR name LIKE 'idx_model_variants%' OR name LIKE 'idx_hardware_profiles%' OR name LIKE 'idx_inference_engines%'").all().map((row) => row.name));
  for (const index of ["idx_model_variants_family_quant", "idx_verified_benchmarks_hardware_model", "idx_verified_benchmarks_engine"]) {
    if (!engramIndexes.has(index)) throw new Error(`Missing engram index ${index}`);
  }

  const embeddingItemColumns = new Set(db.prepare("PRAGMA table_info(knowledge_embedding_index_items)").all().map((row) => row.name));
  for (const column of ["confirmation_attempt_count"]) {
    if (!embeddingItemColumns.has(column)) throw new Error(`Missing embedding confirmation column ${column}`);
  }
  const embeddingRunColumns = new Set(db.prepare("PRAGMA table_info(knowledge_embedding_runs)").all().map((row) => row.name));
  for (const column of ["confirmation_pending_count", "reconciled_count"]) {
    if (!embeddingRunColumns.has(column)) throw new Error(`Missing embedding run counter column ${column}`);
  }
  const sourceVersionColumns = new Set(db.prepare("PRAGMA table_info(source_document_versions)").all().map((row) => row.name));
  const sourceDocumentColumns = new Set(db.prepare("PRAGMA table_info(source_documents)").all().map((row) => row.name));
  for (const column of ["transport_hash", "normalized_content_hash", "hash_semantics_version"]) {
    if (!sourceVersionColumns.has(column)) throw new Error(`Missing source version hash column ${column}`);
  }
  const observationColumns = new Set(db.prepare("PRAGMA table_info(source_document_version_observations)").all().map((row) => row.name));
  for (const column of [
    "normalized_metadata_hash", "normalized_blocks_hash", "normalized_links_hash", "normalized_structure_hash",
    "block_count", "link_count", "heading_count", "extraction_container", "extraction_truncated",
    "normalization_policy_version",
  ]) {
    if (!observationColumns.has(column)) throw new Error(`Missing source identity diagnostic column ${column}`);
  }
  for (const column of ["retrieval_state", "retrieval_reason", "retrieval_diagnostics_json", "retrieval_retryable", "capture_state", "capture_reason", "capture_diagnostics_json", "capture_retryable"]) {
    if (!sourceDocumentColumns.has(column)) throw new Error(`Missing source document state column ${column}`);
  }
  for (const column of ["extraction_state", "storage_state", "state_reason", "state_diagnostics_json", "processing_retryable"]) {
    if (!sourceVersionColumns.has(column)) throw new Error(`Missing source version state column ${column}`);
  }
  const uploadIntakeSql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'source_upload_intakes'").get()?.sql ?? "";
  if (!uploadIntakeSql.includes("'pdf'") || !uploadIntakeSql.includes("'extraction_pending'")) {
    throw new Error("KC-03H upload intake state contract is missing");
  }
  const backfillItemColumns = new Set(db.prepare("PRAGMA table_info(knowledge_source_backfill_items)").all().map((row) => row.name));
  for (const column of ["transport_hash", "normalized_content_hash", "hash_semantics_version"]) {
    if (!backfillItemColumns.has(column)) throw new Error(`Missing backfill item hash column ${column}`);
  }
  const assertionColumns = new Set(db.prepare("PRAGMA table_info(claim_assertions)").all().map((row) => row.name));
  for (const column of ["expiry_recalculated_at", "assertion_governance_revision"]) {
    if (!assertionColumns.has(column)) throw new Error(`Missing assertion column ${column}`);
  }
  const assertionGovernanceEventSql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'assertion_governance_events'").get()?.sql ?? "";
  if (!assertionGovernanceEventSql.includes("'admit'") || !assertionGovernanceEventSql.includes("'reject'")
    || !assertionGovernanceEventSql.includes("'accept_review'")
    || !assertionGovernanceEventSql.includes("'reject_review'")
    || !assertionGovernanceEventSql.includes("previous_governance_revision")
    || !assertionGovernanceEventSql.includes("idempotency_key")) {
    throw new Error("Assertion governance event constraints are missing");
  }
  const preservedLegacyEventTable = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('assertion_governance_events_0073', 'assertion_governance_recalculation_jobs_0073')").all();
  if (preservedLegacyEventTable.length !== 0) throw new Error("0073 compatibility tables were not fully cut over");

  const extractionRunColumns = new Set(db.prepare("PRAGMA table_info(claim_extraction_runs)").all().map((row) => row.name));
  for (const column of [
    "id", "trigger", "algorithm_version", "request_id", "operator_email", "operator_role",
    "started_at", "completed_at", "status", "selected_count", "processed_count",
    "no_claim_count", "failed_count", "extracted_claim_count", "new_assertion_count",
    "canonical_write_success_count", "failure_code", "failure_message", "created_at", "updated_at",
  ]) {
    if (!extractionRunColumns.has(column)) throw new Error(`Missing extraction run ledger column ${column}`);
  }
  const extractionItemColumns = new Set(db.prepare("PRAGMA table_info(claim_extraction_run_items)").all().map((row) => row.name));
  for (const column of ["id", "run_id", "feed_item_id", "ordinal", "selected_at", "outcome", "pipeline_stage_id", "extracted_claim_count", "new_assertion_count", "canonical_write_success_count", "failure_code", "failure_message", "completed_at"]) {
    if (!extractionItemColumns.has(column)) throw new Error(`Missing extraction run item column ${column}`);
  }
  const extractionEffectColumns = new Set(db.prepare("PRAGMA table_info(claim_extraction_run_effects)").all().map((row) => row.name));
  for (const column of ["id", "run_id", "run_item_id", "feed_item_id", "effect_ordinal", "claim_text", "claim_class", "claim_domain", "attempt_outcome", "canonical_claim_id", "assertion_id", "canonical_claim_inserted", "assertion_inserted", "story_claim_inserted", "failure_code", "failure_message"]) {
    if (!extractionEffectColumns.has(column)) throw new Error(`Missing extraction run effect column ${column}`);
  }
  const extractionRunSql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'claim_extraction_runs'").get()?.sql ?? "";
  if (!extractionRunSql.includes("manual_admin") || !extractionRunSql.includes("completed_with_failures") || !extractionRunSql.includes("failure_message")) {
    throw new Error("Extraction run lifecycle constraints are missing");
  }
  const extractionItemSql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'claim_extraction_run_items'").get()?.sql ?? "";
  if (!extractionItemSql.includes("pending") || !extractionItemSql.includes("no_claims") || !extractionItemSql.includes("UNIQUE(run_id, feed_item_id)")) {
    throw new Error("Extraction run item constraints are missing");
  }
  const extractionEffectSql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'claim_extraction_run_effects'").get()?.sql ?? "";
  if (!extractionEffectSql.includes("inserted") || !extractionEffectSql.includes("reused") || !extractionEffectSql.includes("UNIQUE(run_item_id, effect_ordinal)")) {
    throw new Error("Extraction run effect constraints are missing");
  }
  const extractionTriggers = new Set(db.prepare(`
    SELECT name FROM sqlite_master
    WHERE type = 'trigger' AND name LIKE 'prevent_claim_extraction_run%'
  `).all().map((row) => row.name));
  for (const trigger of [
    "prevent_claim_extraction_run_delete", "prevent_claim_extraction_run_identity_update",
    "prevent_claim_extraction_run_item_delete", "prevent_claim_extraction_run_item_identity_update",
    "prevent_claim_extraction_run_effect_delete", "prevent_claim_extraction_run_effect_identity_update",
  ]) {
    if (!extractionTriggers.has(trigger)) throw new Error(`Missing extraction ledger immutability trigger ${trigger}`);
  }

  const jobColumns = new Set(db.prepare("PRAGMA table_info(ingestion_jobs)").all().map((row) => row.name));
  for (const column of ["result_status", "items_rejected", "items_skipped", "outcome_detail"]) {
    if (!jobColumns.has(column)) throw new Error(`Missing ingestion job outcome column ${column}`);
  }
  const cronColumns = new Set(db.prepare("PRAGMA table_info(cron_runs)").all().map((row) => row.name));
  for (const column of ["items_failed", "items_rejected", "items_skipped", "outcome_detail", "scheduler_lease_id"]) {
    if (!cronColumns.has(column)) throw new Error(`Missing cron outcome column ${column}`);
  }
  const activeLeaseIndexSql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_cron_scheduler_leases_active_job'").get()?.sql ?? "";
  if (!activeLeaseIndexSql.includes("WHERE status = 'active'")) {
    throw new Error("Scheduler lease active-job uniqueness is missing");
  }
  const feedItemColumns = new Set(db.prepare("PRAGMA table_info(feed_items)").all().map((row) => row.name));
  for (const column of ["source_language", "detected_language", "original_title", "original_content_hash", "translation_status"]) {
    if (!feedItemColumns.has(column)) throw new Error(`Missing feed item language column ${column}`);
  }
  for (const table of ["models", "providers", "provider_models", "benchmarks", "benchmark_runs"]) {
    const row = db.prepare(`SELECT publication_status FROM ${table} WHERE id = 1`).get();
    if (row?.publication_status !== "draft") throw new Error(`${table} existing row did not default to draft`);
  }
  if (db.prepare("SELECT result_status FROM ingestion_jobs WHERE id = 1").get()?.result_status !== "legacy_completed_unknown") {
    throw new Error("existing ingestion job was presented as a newly verified outcome");
  }

  db.prepare(`
    INSERT INTO knowledge_documents
      (id, canonical_question, canonical_hash, section_slug, knowledge_type, policy_version, created_by)
    VALUES ('knowledge-1', 'What is TRACE?', 'knowledge-hash-1', 'ai-agents', 'definition', 'test-policy', 'test-editor')
  `).run();
  const knowledge = db.prepare("SELECT status, visibility FROM knowledge_documents WHERE id = 'knowledge-1'").get();
  if (knowledge?.status !== "draft" || knowledge?.visibility !== "internal") {
    throw new Error("knowledge documents did not default closed");
  }
  let publicKnowledgeConstraintHeld = false;
  try {
    db.prepare(`
      INSERT INTO knowledge_documents
        (id, canonical_question, canonical_hash, section_slug, knowledge_type, visibility, policy_version, created_by)
      VALUES ('knowledge-public', 'Unsafe public knowledge', 'knowledge-hash-public', 'ai-agents', 'definition', 'public_knowledge', 'test-policy', 'test-editor')
    `).run();
  } catch { publicKnowledgeConstraintHeld = true; }
  if (!publicKnowledgeConstraintHeld) throw new Error("unreviewed knowledge could be made public");
  let traceEvidenceConstraintHeld = false;
  try {
    db.prepare(`
      INSERT INTO knowledge_document_sources
        (id, knowledge_document_id, source_reference, source_kind, source_role, admission_state, freshness_state, independent_evidence_weight)
      VALUES ('source-invalid', 'knowledge-1', 'trace-story-1', 'trace_story', 'evidence', 'admitted', 'current', 1)
    `).run();
  } catch { traceEvidenceConstraintHeld = true; }
  if (!traceEvidenceConstraintHeld) throw new Error("TRACE synthesis could be recorded as independent evidence");

  db.prepare(`
    INSERT INTO canonical_claims
      (id, canonical_text, claim_class, subject_entity_id)
    VALUES ('search-claim', 'Vector retrieval keeps D1 authoritative', 'editorial_synthesis', NULL)
  `).run();
  const lexicalHit = db.prepare(`
    SELECT records.record_type, records.record_id
    FROM knowledge_search_fts fts
    JOIN knowledge_search_records records ON records.rowid = fts.rowid
    WHERE knowledge_search_fts MATCH 'authoritative'
  `).get();
  if (lexicalHit?.record_type !== "canonical_claim" || lexicalHit?.record_id !== "search-claim") {
    throw new Error("knowledge FTS lexical index did not resolve back to D1");
  }

  db.prepare(`
    INSERT INTO feed_items
      (id, source_id, url, url_hash, title, original_title, original_content_hash, source_language, detected_language, translation_status)
    VALUES (501, 1, 'https://example.com/original', 'multilingual-url-hash', 'Original title', 'Original title', 'original-content-hash', 'ja', 'ja', 'detected')
  `).run();
  db.prepare(`
    INSERT INTO feed_item_translations
      (id, feed_item_id, target_language, original_content_hash, translated_title, translation_content_hash, translation_status)
    VALUES ('translation-valid', 501, 'en', 'original-content-hash', 'Translated title', 'translation-content-hash', 'translated_unreviewed')
  `).run();
  const translation = db.prepare("SELECT independent_evidence_weight FROM feed_item_translations WHERE id = 'translation-valid'").get();
  if (translation?.independent_evidence_weight !== 0) throw new Error("translation did not default to zero independent-evidence weight");
  let translationHashConstraintHeld = false;
  try {
    db.prepare(`
      INSERT INTO feed_item_translations
        (id, feed_item_id, target_language, original_content_hash, translation_content_hash, translation_status)
      VALUES ('translation-invalid', 501, 'fr', 'original-content-hash', 'original-content-hash', 'translated_unreviewed')
    `).run();
  } catch { translationHashConstraintHeld = true; }
  if (!translationHashConstraintHeld) throw new Error("translation hash could equal original hash");

  db.prepare("INSERT INTO ai_requests (request_id, idempotency_key_hash, task_type, state) VALUES (?, ?, 'ask_trace', 'received')").run("request-1", "idem-1");
  let constraintHeld = false;
  try {
    db.prepare("INSERT INTO ai_requests (request_id, idempotency_key_hash, task_type, state, attempt_count) VALUES (?, ?, 'ask_trace', 'received', 2)").run("request-2", "idem-2");
  } catch { constraintHeld = true; }
  if (!constraintHeld) throw new Error("AI attempt-count constraint did not hold");

  // TRACE-S3-IMPORT: local knowledge import staging stays pending and unique.
  const importBatchColumns = new Set(db.prepare("PRAGMA table_info(knowledge_import_batches)").all().map((row) => row.name));
  for (const column of ["batch_id", "local_run_id", "schema_version", "items_sha256", "batch_checksum",
    "producer_json", "operator_identity", "item_count", "accepted_count", "duplicate_count", "status", "receipt_json", "received_at"]) {
    if (!importBatchColumns.has(column)) throw new Error(`Missing knowledge import batch column ${column}`);
  }
  const importItemColumns = new Set(db.prepare("PRAGMA table_info(knowledge_import_items)").all().map((row) => row.name));
  for (const column of ["batch_id", "item_id", "idempotency_key", "record_type", "proposed_action",
    "canonical_url", "normalized_hash", "payload_json", "review_state", "reviewer_required", "created_at"]) {
    if (!importItemColumns.has(column)) throw new Error(`Missing knowledge import item column ${column}`);
  }
  const importIndexes = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'knowledge_import_items'").all().map((row) => row.name));
  if (!importIndexes.has("idx_knowledge_import_items_batch")) throw new Error("knowledge import item batch index is missing");
  if (!importIndexes.has("idx_knowledge_import_items_review")) throw new Error("knowledge import item review index is missing");
  db.prepare(`
    INSERT INTO knowledge_import_batches
      (batch_id, local_run_id, schema_version, items_sha256, batch_checksum, producer_json, operator_identity, item_count, receipt_json)
    VALUES ('TRACE-KNOW-VALIDATION-0001', 'run-validation', 'trace-know-batch-v1', ?, ?, '{"system":"validation"}', 'operator@example.test', 1, '{}')
  `).run("0".repeat(64), "1".repeat(64));
  const importBatchDefaults = db.prepare("SELECT status, accepted_count, duplicate_count, received_at FROM knowledge_import_batches WHERE batch_id = 'TRACE-KNOW-VALIDATION-0001'").get();
  if (importBatchDefaults?.status !== "received" || importBatchDefaults.accepted_count !== 0 || importBatchDefaults.duplicate_count !== 0 || !importBatchDefaults.received_at) {
    throw new Error("knowledge import batch did not default to a received durable receipt");
  }
  db.prepare(`
    INSERT INTO knowledge_import_items
      (batch_id, item_id, idempotency_key, record_type, proposed_action, canonical_url, normalized_hash, payload_json)
    VALUES ('TRACE-KNOW-VALIDATION-0001', 'TRACE-KNOW-VALIDATION-0001:1', ?, 'catalogue_record', 'create', 'https://example.com/model-card', ?, '{}')
  `).run("2".repeat(64), "3".repeat(64));
  const importItemDefaults = db.prepare("SELECT review_state, reviewer_required, created_at FROM knowledge_import_items WHERE idempotency_key = ?").get("2".repeat(64));
  if (importItemDefaults?.review_state !== "pending" || importItemDefaults.reviewer_required !== 1 || !importItemDefaults.created_at) {
    throw new Error("imported knowledge did not stage as pending with a required reviewer");
  }
  let importStageConstraintHeld = false;
  try {
    db.prepare(`
      INSERT INTO knowledge_import_items
        (batch_id, item_id, idempotency_key, record_type, proposed_action, canonical_url, normalized_hash, payload_json, review_state, reviewer_required)
      VALUES ('TRACE-KNOW-VALIDATION-0001', 'TRACE-KNOW-VALIDATION-0001:2', ?, 'catalogue_record', 'create', 'https://example.com/self-publishing', ?, '{}', 'approved', 0)
    `).run("4".repeat(64), "5".repeat(64));
  } catch { importStageConstraintHeld = true; }
  if (!importStageConstraintHeld) throw new Error("imported knowledge could self-approve or drop the reviewer requirement");
  let importKeyUniquenessHeld = false;
  try {
    db.prepare(`
      INSERT INTO knowledge_import_items
        (batch_id, item_id, idempotency_key, record_type, proposed_action, canonical_url, normalized_hash, payload_json)
      VALUES ('TRACE-KNOW-VALIDATION-0001', 'TRACE-KNOW-VALIDATION-0001:3', ?, 'catalogue_record', 'create', 'https://example.com/retry-copy', ?, '{}')
    `).run("2".repeat(64), "6".repeat(64));
  } catch { importKeyUniquenessHeld = true; }
  if (!importKeyUniquenessHeld) throw new Error("a replayed import item key could duplicate a staged row");
  let importBatchIdUniquenessHeld = false;
  try {
    db.prepare(`
      INSERT INTO knowledge_import_batches
        (batch_id, local_run_id, schema_version, items_sha256, batch_checksum, producer_json, operator_identity, item_count, receipt_json)
      VALUES ('TRACE-KNOW-VALIDATION-0001', 'run-conflict', 'trace-know-batch-v1', ?, ?, '{"system":"validation"}', 'operator@example.test', 1, '{}')
    `).run("7".repeat(64), "8".repeat(64));
  } catch { importBatchIdUniquenessHeld = true; }
  if (!importBatchIdUniquenessHeld) throw new Error("a conflicting batch could overwrite an accepted batch identity");

  const quickCheck = db.prepare("PRAGMA quick_check").get();
  if (quickCheck.quick_check !== "ok") throw new Error(`SQLite quick check failed: ${quickCheck.quick_check}`);
  if (db.prepare("PRAGMA foreign_key_check").all().length) throw new Error("Foreign-key check failed");
  console.log("Schema and additive migrations apply cleanly with required constraints.");
} finally {
  db.close();
}
