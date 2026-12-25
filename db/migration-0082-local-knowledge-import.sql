-- TRACE V1.1 WORKSTREAM 8 (TRACE-S3-IMPORT): governed local knowledge import.
--
-- The local acquisition/triage pipeline packages verified records as
-- `trace-know-batch-v1` batches and submits them through the governed
-- `POST /api/admin/knowledge/import` boundary. D1 keeps the batch envelope
-- with its durable receipt plus one row per submitted item in a queue that is
-- strictly `pending` and reviewer-required on insert: importing never publishes
-- a story, admits evidence, or writes claims or assertions. The governance
-- guarantee is enforced in the schema, not only in code.
--
-- Idempotency operates at two levels. batch_id is unique, so a replay of an
-- accepted batch returns its stored receipt instead of writing again;
-- batch_checksum is stored with the batch so a different payload reusing a
-- known batch_id surfaces as a conflict instead of an overwrite. Item
-- idempotency_key values are batch-independent and unique, so a record already
-- imported inside any earlier batch can never be stored twice.
--
-- Forward-only and additive: no existing table, row, trigger or index changes.

CREATE TABLE knowledge_import_batches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  batch_id TEXT NOT NULL UNIQUE,
  local_run_id TEXT NOT NULL,
  schema_version TEXT NOT NULL,
  items_sha256 TEXT NOT NULL CHECK(length(items_sha256) = 64),
  batch_checksum TEXT NOT NULL CHECK(length(batch_checksum) = 64),
  producer_json TEXT NOT NULL CHECK(json_valid(producer_json)),
  operator_identity TEXT NOT NULL,
  item_count INTEGER NOT NULL CHECK(item_count >= 0),
  accepted_count INTEGER NOT NULL DEFAULT 0 CHECK(accepted_count >= 0),
  duplicate_count INTEGER NOT NULL DEFAULT 0 CHECK(duplicate_count >= 0),
  status TEXT NOT NULL DEFAULT 'received' CHECK(status IN ('received','rejected')),
  receipt_json TEXT NOT NULL CHECK(json_valid(receipt_json)),
  received_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE knowledge_import_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  batch_id TEXT NOT NULL REFERENCES knowledge_import_batches(batch_id),
  item_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE CHECK(length(idempotency_key) = 64),
  record_type TEXT NOT NULL CHECK(record_type IN
    ('source_capture_request','extraction_hint','catalogue_record','relationship_proposal')),
  proposed_action TEXT NOT NULL CHECK(proposed_action IN
    ('create','new_version','supersede_proposal','withdrawal_proposal','correction_proposal')),
  canonical_url TEXT NOT NULL,
  normalized_hash TEXT NOT NULL CHECK(length(normalized_hash) = 64),
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
  review_state TEXT NOT NULL DEFAULT 'pending'
    CHECK(review_state IN ('pending','approved','rejected','withdrawn')),
  reviewer_required INTEGER NOT NULL DEFAULT 1 CHECK(reviewer_required IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_knowledge_import_items_batch ON knowledge_import_items(batch_id);
CREATE INDEX idx_knowledge_import_items_review ON knowledge_import_items(review_state, created_at);

-- A staged item starts pending with a mandatory reviewer regardless of what
-- the producer claimed, and its identity columns and reviewer requirement stay
-- immutable; only the governance review flow may move review_state, and the
-- CHECK above never admits a publishing-state value.
CREATE TRIGGER knowledge_import_items_initial_state BEFORE INSERT ON knowledge_import_items
  WHEN NEW.review_state <> 'pending' OR NEW.reviewer_required <> 1
  BEGIN SELECT RAISE(ABORT,'imported knowledge must stage as pending with a required reviewer'); END;

CREATE TRIGGER knowledge_import_items_identity_immutable BEFORE UPDATE ON knowledge_import_items
  WHEN NEW.batch_id <> OLD.batch_id
    OR NEW.item_id <> OLD.item_id
    OR NEW.idempotency_key <> OLD.idempotency_key
    OR NEW.record_type <> OLD.record_type
    OR NEW.proposed_action <> OLD.proposed_action
    OR NEW.canonical_url <> OLD.canonical_url
    OR NEW.normalized_hash <> OLD.normalized_hash
    OR NEW.reviewer_required <> 1
  BEGIN SELECT RAISE(ABORT,'imported item identity and reviewer requirement are immutable'); END;

CREATE TRIGGER knowledge_import_items_no_delete BEFORE DELETE ON knowledge_import_items
  BEGIN SELECT RAISE(ABORT,'imported items are removed only by governance review'); END;

CREATE TRIGGER knowledge_import_batches_no_delete BEFORE DELETE ON knowledge_import_batches
  BEGIN SELECT RAISE(ABORT,'import receipts are durable'); END;
