-- Additive LOCAL operational tables. No cloud migration or binding.
CREATE TABLE IF NOT EXISTS p1_observations (
 version_id TEXT PRIMARY KEY, identity TEXT NOT NULL, kind TEXT NOT NULL,
 source_id TEXT NOT NULL, source_version_key TEXT NOT NULL,
 record_json TEXT NOT NULL, package_id TEXT, disposition TEXT NOT NULL DEFAULT 'pending'
);
CREATE INDEX IF NOT EXISTS p1_observations_identity ON p1_observations(identity);
CREATE TABLE IF NOT EXISTS p1_heads(identity TEXT PRIMARY KEY, version_id TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS p1_labels (
 version_id TEXT NOT NULL, dimension TEXT NOT NULL, label TEXT NOT NULL,
 verification TEXT NOT NULL, PRIMARY KEY(version_id,dimension,label)
);
CREATE VIRTUAL TABLE IF NOT EXISTS p1_fts USING fts5(identity UNINDEXED,version_id UNINDEXED,content);
CREATE TABLE IF NOT EXISTS p1_processed (
 version_key TEXT PRIMARY KEY, document_id TEXT NOT NULL, contract TEXT NOT NULL,
 output_hash TEXT NOT NULL, output_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS p1_runs (
 run_id TEXT PRIMARY KEY, workload TEXT NOT NULL, started_at TEXT NOT NULL,
 state TEXT NOT NULL, summary_json TEXT, error TEXT
);
CREATE TABLE IF NOT EXISTS p1_cursors (
 source_id TEXT NOT NULL, workload TEXT NOT NULL, cursor_json TEXT NOT NULL,
 PRIMARY KEY(source_id,workload)
);
CREATE TABLE IF NOT EXISTS p1_coverage (
 coverage_id TEXT PRIMARY KEY, source_id TEXT NOT NULL, publisher TEXT NOT NULL,
 family TEXT, release_identity TEXT, from_date TEXT NOT NULL, to_date TEXT NOT NULL,
 category TEXT NOT NULL, mechanism TEXT NOT NULL, status TEXT NOT NULL,
 position_json TEXT NOT NULL, checked_at TEXT NOT NULL, details_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS p1_backfills (
 batch_id TEXT PRIMARY KEY, source_id TEXT NOT NULL, from_date TEXT NOT NULL,to_date TEXT NOT NULL,
 page INTEGER NOT NULL, item_offset INTEGER NOT NULL DEFAULT 0, per_page INTEGER NOT NULL,
 state TEXT NOT NULL, captured INTEGER NOT NULL DEFAULT 0,discovered INTEGER NOT NULL DEFAULT 0,
 last_checked_at TEXT,error TEXT
);
CREATE TABLE IF NOT EXISTS p1_workload_usage (
 id INTEGER PRIMARY KEY,workload TEXT NOT NULL,started_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS p1_model_responses (
 request_id TEXT PRIMARY KEY, provider TEXT NOT NULL,task TEXT NOT NULL,
 input_json TEXT NOT NULL,response_json TEXT, response_hash TEXT,state TEXT NOT NULL,
 tokens_json TEXT,duration_ms INTEGER,error TEXT
);
CREATE TABLE IF NOT EXISTS p1_campaigns (
 campaign_id TEXT PRIMARY KEY,config_json TEXT NOT NULL,state TEXT NOT NULL,
 approved_microusd INTEGER NOT NULL,created_at TEXT NOT NULL,approval_json TEXT
);
CREATE TABLE IF NOT EXISTS p1_queue (
 job_id TEXT PRIMARY KEY,campaign_id TEXT NOT NULL,input_json TEXT NOT NULL,state TEXT NOT NULL,
 request_id TEXT,reason TEXT
);
CREATE TABLE IF NOT EXISTS p1_campaign_requests (
 request_id TEXT PRIMARY KEY,campaign_id TEXT NOT NULL,job_id TEXT NOT NULL UNIQUE,
 state TEXT NOT NULL,reserved_microusd INTEGER NOT NULL,charged_microusd INTEGER NOT NULL,
 uncertain INTEGER NOT NULL DEFAULT 0,attempt_count INTEGER NOT NULL CHECK(attempt_count=1),
 response_json TEXT,response_hash TEXT,error TEXT
);
CREATE TABLE IF NOT EXISTS p1_campaign_request_modes(request_id TEXT PRIMARY KEY,provider TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS p1_failures(document_id TEXT PRIMARY KEY,source_id TEXT NOT NULL,error TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS p1_campaign_metrics(request_id TEXT PRIMARY KEY,duration_ms INTEGER NOT NULL,input_tokens INTEGER,output_tokens INTEGER,valid_mapping INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS p1_campaign_attempt_times(request_id TEXT PRIMARY KEY,started_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS p1_campaign_window_amendments(amendment_id TEXT PRIMARY KEY,campaign_id TEXT NOT NULL,amendment_json TEXT NOT NULL,amendment_sha256 TEXT NOT NULL);
CREATE TRIGGER IF NOT EXISTS p1_window_amendment_no_update BEFORE UPDATE ON p1_campaign_window_amendments BEGIN SELECT RAISE(ABORT,'Window amendments are append-only'); END;
CREATE TRIGGER IF NOT EXISTS p1_window_amendment_no_delete BEFORE DELETE ON p1_campaign_window_amendments BEGIN SELECT RAISE(ABORT,'Window amendments are append-only'); END;
CREATE TABLE IF NOT EXISTS p1_campaign_request_windows(request_id TEXT PRIMARY KEY,amendment_id TEXT NOT NULL);
CREATE TRIGGER IF NOT EXISTS p1_request_window_no_update BEFORE UPDATE ON p1_campaign_request_windows BEGIN SELECT RAISE(ABORT,'Request window receipts are append-only'); END;
CREATE TRIGGER IF NOT EXISTS p1_request_window_no_delete BEFORE DELETE ON p1_campaign_request_windows BEGIN SELECT RAISE(ABORT,'Request window receipts are append-only'); END;
