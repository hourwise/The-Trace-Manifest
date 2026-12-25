-- TRACE-COMMUNITY-BENCHMARKS (migration-0089):
-- Additive, self-curating community benchmark hub backing /benchmarks and the
-- Download Tuning Config actions.  verified_benchmarks is never dropped or
-- modified here; community rows live in their own table so the operator can
-- auto-verify deterministic, physics-bounded submissions without manual review.
--
-- verification_status:
--   auto_verified  — passed strict validation and the deterministic bounds
--   flagged_review — plausible enough to store, but exceeds the rough
--                    bandwidth-derived decode ceiling and awaits human review

CREATE TABLE IF NOT EXISTS community_benchmarks (
  id TEXT PRIMARY KEY,
  hardware_slug TEXT,
  gpu_label TEXT NOT NULL,
  gpu_count INTEGER NOT NULL DEFAULT 1 CHECK(gpu_count >= 1 AND gpu_count <= 8),
  vram_gib REAL NOT NULL CHECK(vram_gib > 0 AND vram_gib <= 4096),
  system_ram_gib REAL CHECK(system_ram_gib IS NULL OR (system_ram_gib > 0 AND system_ram_gib <= 4096)),
  ram_spec TEXT,
  cpu_label TEXT,
  os_family TEXT NOT NULL DEFAULT 'linux',
  engine_slug TEXT NOT NULL,
  engine_version TEXT,
  model_name TEXT NOT NULL,
  quant_format TEXT,
  context_tokens INTEGER NOT NULL CHECK(context_tokens > 0 AND context_tokens <= 4194304),
  kv_quant TEXT,
  prefill_tps REAL NOT NULL CHECK(prefill_tps > 0 AND prefill_tps <= 50000),
  decode_tps REAL NOT NULL CHECK(decode_tps > 0 AND decode_tps <= 2500),
  vram_used_gib REAL CHECK(vram_used_gib IS NULL OR (vram_used_gib >= 0 AND vram_used_gib <= 4096)),
  ram_used_gib REAL CHECK(ram_used_gib IS NULL OR (ram_used_gib >= 0 AND ram_used_gib <= 4096)),
  launch_flags TEXT NOT NULL DEFAULT '',
  submission_mode TEXT NOT NULL CHECK(submission_mode IN ('cli_verified','self_reported')),
  verification_status TEXT NOT NULL CHECK(verification_status IN ('auto_verified','flagged_review')),
  sanity_notes TEXT,
  submitter_handle TEXT,
  submitted_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_community_benchmarks_hardware
  ON community_benchmarks(hardware_slug, verification_status, submitted_at DESC);
CREATE INDEX IF NOT EXISTS idx_community_benchmarks_status
  ON community_benchmarks(verification_status, submitted_at DESC);
CREATE INDEX IF NOT EXISTS idx_community_benchmarks_engine
  ON community_benchmarks(engine_slug, submission_mode);
CREATE INDEX IF NOT EXISTS idx_community_benchmarks_model
  ON community_benchmarks(model_name);
