-- TRACE-ENGRAM-CORE: structured local inference hardware/model matrix.
--
-- This migration is deliberately additive.  It stores catalogue metadata and
-- measured results separately: a deterministic estimate is never represented
-- as a verified benchmark.  JSON columns contain arrays so D1 clients can keep
-- the matrix portable without another JSON1 extension.

CREATE TABLE inference_engines (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  repo_url TEXT,
  latest_version TEXT,
  supported_backends_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(supported_backends_json)),
  supported_formats_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(supported_formats_json)),
  setup_guide_slug TEXT,
  notes TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE model_variants (
  id TEXT PRIMARY KEY,
  model_family TEXT NOT NULL,
  display_name TEXT NOT NULL,
  total_params_b REAL NOT NULL CHECK(total_params_b > 0),
  active_params_b REAL NOT NULL CHECK(active_params_b > 0),
  is_moe INTEGER NOT NULL DEFAULT 0 CHECK(is_moe IN (0,1)),
  quant_format TEXT NOT NULL,
  weight_size_gib REAL NOT NULL CHECK(weight_size_gib >= 0),
  max_context INTEGER NOT NULL CHECK(max_context > 0),
  is_abliterated INTEGER NOT NULL DEFAULT 0 CHECK(is_abliterated IN (0,1)),
  tags_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(tags_json)),
  licence TEXT,
  hf_repo TEXT,
  hf_revision TEXT,
  recommended_engine_slug TEXT REFERENCES inference_engines(slug),
  source_hash TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE hardware_profiles (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  vendor TEXT NOT NULL,
  arch TEXT NOT NULL,
  vram_gib REAL NOT NULL CHECK(vram_gib > 0),
  bandwidth_gbps REAL NOT NULL CHECK(bandwidth_gbps > 0),
  fp16_tflops REAL,
  tdp_watts INTEGER,
  supports_cuda13 INTEGER NOT NULL DEFAULT 0 CHECK(supports_cuda13 IN (0,1)),
  supports_fp8 INTEGER NOT NULL DEFAULT 0 CHECK(supports_fp8 IN (0,1)),
  notes TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE verified_benchmarks (
  id TEXT PRIMARY KEY,
  hardware_slug TEXT NOT NULL REFERENCES hardware_profiles(slug),
  engine_slug TEXT NOT NULL REFERENCES inference_engines(slug),
  model_variant_id TEXT NOT NULL REFERENCES model_variants(id),
  context_tokens INTEGER NOT NULL CHECK(context_tokens > 0),
  prefill_tps REAL,
  decode_tps REAL,
  vram_used_gib REAL,
  ram_used_gib REAL,
  source_label TEXT NOT NULL,
  measured_at TEXT NOT NULL
);

CREATE INDEX idx_inference_engines_slug ON inference_engines(slug);
CREATE INDEX idx_model_variants_family_quant ON model_variants(model_family, quant_format);
CREATE INDEX idx_model_variants_engine ON model_variants(recommended_engine_slug);
CREATE INDEX idx_model_variants_abliterated ON model_variants(is_abliterated);
CREATE INDEX idx_model_variants_context ON model_variants(max_context);
CREATE INDEX idx_hardware_profiles_arch ON hardware_profiles(arch);
CREATE INDEX idx_hardware_profiles_vram ON hardware_profiles(vram_gib);
CREATE INDEX idx_verified_benchmarks_hardware_model
  ON verified_benchmarks(hardware_slug, model_variant_id, context_tokens);
CREATE INDEX idx_verified_benchmarks_engine
  ON verified_benchmarks(engine_slug, model_variant_id);
