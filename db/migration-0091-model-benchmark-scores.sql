-- TRACE-MODEL-BENCHMARKS (migration-0091):
-- Additive multi-source model benchmark and model-card score ledger.
-- Separates independent evals (OpenEvals), vendor model-card figures, and
-- community-verified scores while preserving scope (base_model vs quant_specific)
-- so quant ladders never present a base-model score as a quant-specific result.

CREATE TABLE IF NOT EXISTS model_benchmark_scores (
  id TEXT PRIMARY KEY,
  model_variant_id TEXT NOT NULL,
  model_family TEXT NOT NULL,
  quant_format TEXT NOT NULL,
  score_scope TEXT NOT NULL CHECK(score_scope IN ('quant_specific','base_model')),
  evidence_source TEXT NOT NULL CHECK(evidence_source IN ('independent_eval','model_card_reported','community_verified')),
  source_name TEXT NOT NULL,
  source_url TEXT,
  combined_score REAL,
  swe_verified REAL,
  terminal_bench REAL,
  gpqa_diamond REAL,
  mmlu_pro REAL,
  aime REAL,
  hle REAL,
  livecodebench REAL,
  eval_count INTEGER DEFAULT 0,
  snapshot_date TEXT NOT NULL,
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_model_benchmark_scores_variant
  ON model_benchmark_scores(model_variant_id);
CREATE INDEX IF NOT EXISTS idx_model_benchmark_scores_family
  ON model_benchmark_scores(model_family);
CREATE INDEX IF NOT EXISTS idx_model_benchmark_scores_combined
  ON model_benchmark_scores(combined_score DESC);
