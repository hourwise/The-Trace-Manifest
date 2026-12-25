-- TRACE-DOWNLOAD-PULSE (migration-0086):
-- Rolling weekly/30-day download & release popularity snapshots across
-- Hugging Face (all models + GGUF quants) and GitHub local AI engines
-- (llama.cpp, Ollama, vLLM, SGLang, ComfyUI, Strata, Project Maya, etc.).
-- Collected locally on Workstation (zero Cloudflare cron cost).

CREATE TABLE IF NOT EXISTS download_pulse_snapshots (
  id TEXT PRIMARY KEY,
  snapshot_date TEXT NOT NULL,
  source TEXT NOT NULL CHECK(source IN ('huggingface_all','huggingface_gguf','github_engines')),
  rank INTEGER NOT NULL CHECK(rank > 0),
  item_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'other',
  metric_label TEXT NOT NULL,
  metric_value INTEGER NOT NULL CHECK(metric_value >= 0),
  delta_7d INTEGER,
  url TEXT,
  notes TEXT,
  collected_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_download_pulse_source_date
  ON download_pulse_snapshots(source, snapshot_date DESC, rank ASC);
