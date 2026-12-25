-- TRACE-OPENEVALS (migration-0087):
-- Additive table storing public benchmark scores ingested from
-- Hugging Face OpenEvals/leaderboard-data (MIT License).
-- Kept strictly attributed and separate from internal/private benchmarks.

CREATE TABLE IF NOT EXISTS openevals_leaderboard (
  model_id TEXT PRIMARY KEY,
  model_name TEXT NOT NULL,
  provider TEXT,
  model_type TEXT,
  parameters_billions REAL,
  license TEXT,
  context_window INTEGER,
  modality TEXT,
  architecture TEXT,
  aime2026_score REAL,
  gpqa_score REAL,
  gsm8k_score REAL,
  hle_score REAL,
  mmlu_pro_score REAL,
  swe_pro_score REAL,
  swe_verified_score REAL,
  terminal_bench_score REAL,
  aggregate_score REAL,
  coverage_count INTEGER DEFAULT 0,
  coverage_percent REAL DEFAULT 0,
  source_license TEXT NOT NULL DEFAULT 'MIT',
  source_url TEXT NOT NULL DEFAULT 'https://huggingface.co/spaces/OpenEvals/local-llm-leaderboard',
  snapshot_date TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_openevals_agg ON openevals_leaderboard(coverage_count DESC, aggregate_score DESC);
CREATE INDEX IF NOT EXISTS idx_openevals_swe ON openevals_leaderboard(swe_verified_score DESC);
