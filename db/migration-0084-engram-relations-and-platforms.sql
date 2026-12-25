-- TRACE-ENGRAM-RELATIONS (migration-0084):
-- Additive relational layer turning the Engram Matrix from a flat directory
-- into an evidence-governed local AI systems adviser:
--   1. cpu_platforms: socket, memory channels, ISA (AVX-512 / AMX), real bandwidth
--   2. os_profiles: Linux distros, Windows, WSL2, macOS, iOS, iPadOS, Android
--   3. engine_hardware_compatibility: hardware x engine x backend x OS status + launch templates
--   4. creative_workflow_profiles: image/video/audio/3D with native units (sec/image, sec/video, RTF)
--   5. verified_benchmarks provenance extensions (evidence_type, prompt_tokens, output_tokens, backend, engine_build)

CREATE TABLE IF NOT EXISTS cpu_platforms (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  vendor TEXT NOT NULL,
  socket TEXT NOT NULL,
  memory_channels INTEGER NOT NULL CHECK(memory_channels > 0),
  ddr_gen TEXT NOT NULL,
  typical_bandwidth_gbps REAL NOT NULL CHECK(typical_bandwidth_gbps > 0),
  has_avx512 INTEGER NOT NULL DEFAULT 0 CHECK(has_avx512 IN (0,1)),
  has_amx INTEGER NOT NULL DEFAULT 0 CHECK(has_amx IN (0,1)),
  evidence_status TEXT NOT NULL DEFAULT 'candidate' CHECK(evidence_status IN ('candidate','community_reported','verified')),
  notes TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS os_profiles (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  family TEXT NOT NULL CHECK(family IN ('linux','windows','macos','ios','ipados','android','bsd','chromeos')),
  cuda_status TEXT NOT NULL DEFAULT 'unsupported' CHECK(cuda_status IN ('supported','experimental','patched','unsupported','unknown')),
  rocm_status TEXT NOT NULL DEFAULT 'unsupported' CHECK(rocm_status IN ('supported','experimental','patched','unsupported','unknown')),
  vulkan_status TEXT NOT NULL DEFAULT 'unknown' CHECK(vulkan_status IN ('supported','experimental','patched','unsupported','unknown')),
  metal_status TEXT NOT NULL DEFAULT 'unsupported' CHECK(metal_status IN ('supported','experimental','patched','unsupported','unknown')),
  cann_status TEXT NOT NULL DEFAULT 'unsupported' CHECK(cann_status IN ('supported','experimental','patched','unsupported','unknown')),
  vram_overhead_pct REAL NOT NULL DEFAULT 5 CHECK(vram_overhead_pct >= 0 AND vram_overhead_pct <= 100),
  evidence_status TEXT NOT NULL DEFAULT 'candidate' CHECK(evidence_status IN ('candidate','community_reported','verified')),
  notes TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS engine_hardware_compatibility (
  id TEXT PRIMARY KEY,
  hardware_group TEXT NOT NULL,
  hardware_arch TEXT NOT NULL,
  engine_slug TEXT NOT NULL REFERENCES inference_engines(slug),
  backend TEXT NOT NULL,
  os_family TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('supported','experimental','patched','unsupported','unknown')),
  min_version TEXT,
  install_hint TEXT,
  launch_template TEXT,
  evidence_status TEXT NOT NULL DEFAULT 'candidate' CHECK(evidence_status IN ('candidate','community_reported','verified')),
  source_url TEXT,
  notes TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS creative_workflow_profiles (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  modality TEXT NOT NULL CHECK(modality IN ('image','video','audio_tts','audio_asr','mesh_3d')),
  model_slug TEXT REFERENCES model_variants(id),
  engine_slug TEXT NOT NULL REFERENCES inference_engines(slug),
  min_vram_gib REAL NOT NULL CHECK(min_vram_gib >= 0),
  recommended_vram_gib REAL NOT NULL CHECK(recommended_vram_gib >= 0),
  metric_unit TEXT NOT NULL CHECK(metric_unit IN ('sec_per_image','sec_per_video','audio_rtf','sec_per_mesh')),
  measured_value REAL,
  hardware_slug TEXT REFERENCES hardware_profiles(slug),
  resolution_or_scope TEXT,
  evidence_status TEXT NOT NULL DEFAULT 'candidate' CHECK(evidence_status IN ('candidate','community_reported','verified')),
  notes TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

ALTER TABLE verified_benchmarks ADD COLUMN evidence_type TEXT NOT NULL DEFAULT 'workstation_verified';
ALTER TABLE verified_benchmarks ADD COLUMN prompt_tokens INTEGER;
ALTER TABLE verified_benchmarks ADD COLUMN output_tokens INTEGER;
ALTER TABLE verified_benchmarks ADD COLUMN backend TEXT;
ALTER TABLE verified_benchmarks ADD COLUMN engine_build TEXT;

CREATE INDEX IF NOT EXISTS idx_cpu_platforms_socket ON cpu_platforms(socket);
CREATE INDEX IF NOT EXISTS idx_os_profiles_family ON os_profiles(family);
CREATE INDEX IF NOT EXISTS idx_engine_hw_compat_arch ON engine_hardware_compatibility(hardware_arch, engine_slug);
CREATE INDEX IF NOT EXISTS idx_engine_hw_compat_os ON engine_hardware_compatibility(os_family, status);
CREATE INDEX IF NOT EXISTS idx_creative_profiles_modality ON creative_workflow_profiles(modality, engine_slug);
