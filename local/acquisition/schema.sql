-- LOCAL SQLite initialization only. Never a TRACE/D1 migration.
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sources (
 source_id TEXT PRIMARY KEY, kind TEXT NOT NULL, repo TEXT NOT NULL,
 last_revision TEXT, last_content_hash TEXT, state TEXT NOT NULL DEFAULT 'registered',
 error TEXT, observed_at TEXT
);
CREATE TABLE IF NOT EXISTS http_cache (
 url TEXT PRIMARY KEY, etag TEXT, modified TEXT, body BLOB NOT NULL,
 content_hash TEXT NOT NULL, headers_json TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS http_usage (
 id INTEGER PRIMARY KEY, host TEXT NOT NULL, started_ms INTEGER NOT NULL, bytes INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS http_usage_host_time ON http_usage(host, started_ms);
CREATE TABLE IF NOT EXISTS documents (
 document_id TEXT PRIMARY KEY, content_hash TEXT NOT NULL, document_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS releases (
 source_id TEXT NOT NULL, release_id TEXT NOT NULL, revision TEXT NOT NULL,
 content_hash TEXT NOT NULL, PRIMARY KEY(source_id, release_id, content_hash)
);
CREATE TABLE IF NOT EXISTS checkpoints (
 identity TEXT PRIMARY KEY, source_id TEXT NOT NULL, input_hash TEXT NOT NULL,
 extraction_version TEXT NOT NULL, state TEXT NOT NULL,
 output_hash TEXT, error TEXT
);
CREATE TABLE IF NOT EXISTS candidates (
 candidate_id TEXT PRIMARY KEY, document_id TEXT NOT NULL REFERENCES documents(document_id), content_hash TEXT NOT NULL,
 candidate_json TEXT NOT NULL, package_id TEXT, idempotency_key TEXT NOT NULL UNIQUE,
 disposition TEXT NOT NULL DEFAULT 'pending'
);
CREATE TABLE IF NOT EXISTS processed_versions (
 version_key TEXT PRIMARY KEY, source_id TEXT NOT NULL, normalized_content_hash TEXT NOT NULL,
 extraction_version TEXT NOT NULL, actionable_keys_json TEXT NOT NULL,
 prompt_version TEXT NOT NULL,normalization_version TEXT NOT NULL,document_id TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS extraction_runs (
 run_key TEXT PRIMARY KEY, source_version_key TEXT NOT NULL, adapter_version TEXT NOT NULL,
 parser_version TEXT NOT NULL, grammar_version TEXT NOT NULL, normalization_version TEXT NOT NULL,
 input_hash TEXT NOT NULL, deterministic_output_hash TEXT NOT NULL,deterministic_output_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS header_cache (
 file_sha256 TEXT PRIMARY KEY, header_json TEXT NOT NULL, header_hash TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS packages (
 package_id TEXT PRIMARY KEY, day TEXT NOT NULL, number INTEGER NOT NULL,
 payload_hash TEXT NOT NULL UNIQUE, state TEXT NOT NULL, files_json TEXT NOT NULL,
 UNIQUE(day, number)
);
CREATE TABLE IF NOT EXISTS ai_requests (
 request_id TEXT PRIMARY KEY, task_type TEXT NOT NULL, input_hash TEXT NOT NULL,
 state TEXT NOT NULL, day TEXT NOT NULL, week TEXT NOT NULL, started_ms INTEGER NOT NULL,
 attempt_count INTEGER NOT NULL DEFAULT 0 CHECK(attempt_count IN (0,1)),
 reserved_microusd INTEGER NOT NULL, charged_microusd INTEGER NOT NULL,
 billing_uncertain INTEGER NOT NULL DEFAULT 0, result_json TEXT,
 usage_json TEXT, error TEXT, prompt_version TEXT NOT NULL,
 response_json TEXT, response_hash TEXT
);
CREATE INDEX IF NOT EXISTS ai_requests_day ON ai_requests(day);

-- Importer-compatible local triage packages and durable submission receipts.
CREATE TABLE IF NOT EXISTS knowledge_batches (
 batch_id TEXT PRIMARY KEY, day TEXT NOT NULL, number INTEGER NOT NULL,
 items_sha256 TEXT NOT NULL, UNIQUE(day, number)
);
CREATE TABLE IF NOT EXISTS import_receipts (
 batch_id TEXT NOT NULL, batch_checksum TEXT NOT NULL,
 receipt_json TEXT NOT NULL, response_status INTEGER NOT NULL,
 received_at TEXT NOT NULL, PRIMARY KEY(batch_id, batch_checksum)
);
CREATE INDEX IF NOT EXISTS import_receipts_checksum ON import_receipts(batch_checksum);
