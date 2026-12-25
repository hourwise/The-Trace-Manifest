-- Additive migration 0088: Apache-2.0 Harness Leaderboard (harness-hub/harness-leaderboard)
-- Stores open-source & commercial AI agent harnesses (Pi, OpenCode, Hermes, Codex CLI,
-- Cline, Goose, Aider, etc.) with explicit Apache-2.0 attribution.

CREATE TABLE IF NOT EXISTS harness_leaderboard_entries (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  vendor TEXT NOT NULL DEFAULT '',
  tagline TEXT NOT NULL DEFAULT '',
  repo TEXT,
  homepage TEXT,
  source_kind TEXT NOT NULL DEFAULT 'open',
  board_keys_json TEXT NOT NULL DEFAULT '[]',
  is_ranked INTEGER NOT NULL DEFAULT 0,
  source_revision TEXT,
  source_licence TEXT NOT NULL DEFAULT 'Apache-2.0',
  source_url TEXT NOT NULL DEFAULT 'https://huggingface.co/spaces/harness-hub/harness-leaderboard',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_harness_leaderboard_ranked
  ON harness_leaderboard_entries(is_ranked DESC, source_kind, name);
