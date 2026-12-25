-- Technical library (migration-0095): releases, advisories, documentation
-- changes, engineering posts, model cards and papers. These are reference
-- records, never news stories, and carry no evidence grade.
-- Additive and idempotent. Existing tables are unchanged.
CREATE TABLE IF NOT EXISTS technical_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  url TEXT NOT NULL UNIQUE,
  record TEXT NOT NULL CHECK(record IN ('release','security','docs','engineering','model','paper')),
  source_id TEXT NOT NULL,
  source_name TEXT NOT NULL,
  source_class TEXT NOT NULL CHECK(source_class IN ('official','independent','community')),
  project TEXT,
  version TEXT,
  series TEXT,
  superseded_by TEXT,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  facts_json TEXT NOT NULL CHECK(json_valid(facts_json)),
  search_text TEXT NOT NULL,
  published_at TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('live','review','rejected','withdrawn')),
  state_note TEXT,
  reviewed_by TEXT,
  reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_technical_records_list ON technical_records(state, published_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_technical_records_type ON technical_records(state, record, published_at DESC);
CREATE INDEX IF NOT EXISTS idx_technical_records_series ON technical_records(series, state);

CREATE VIRTUAL TABLE IF NOT EXISTS technical_records_fts USING fts5(title, project, summary, search_text, tokenize = 'unicode61');
CREATE TRIGGER IF NOT EXISTS technical_records_ai AFTER INSERT ON technical_records BEGIN
  INSERT INTO technical_records_fts(rowid, title, project, summary, search_text)
  VALUES (new.id, new.title, COALESCE(new.project, ''), new.summary, new.search_text);
END;
CREATE TRIGGER IF NOT EXISTS technical_records_ad AFTER DELETE ON technical_records BEGIN
  DELETE FROM technical_records_fts WHERE rowid = old.id;
END;
