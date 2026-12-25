-- TRACE-MULTIGPU-BUILDER (migration-0092):
-- Additive community offload/hybrid engines not yet present in inference_engines
-- plus their engine_hardware_compatibility rows. Uses INSERT OR IGNORE so the
-- migration is safe to replay and never mutates existing engine metadata.

INSERT OR IGNORE INTO inference_engines
  (id, slug, name, repo_url, latest_version, supported_backends_json, supported_formats_json, setup_guide_slug, notes, updated_at)
VALUES
  (
    'wici', 'wici', 'WICI', NULL, NULL,
    '["CUDA","ROCm","Vulkan"]', '["GGUF","FP8"]', 'wici',
    'Community hybrid VRAM/RAM offload runtime for mixed consumer GPUs; CUDA multi-card on NVIDIA and Vulkan/HIP pooling.',
    datetime('now')
  ),
  (
    'pulsar', 'pulsar', 'Pulsar', NULL, NULL,
    '["CUDA","Vulkan"]', '["GGUF","MXFP4","FP8"]', 'pulsar',
    'Community high-throughput inference runtime with hybrid CPU+GPU expert offload and multi-GPU CUDA/Vulkan serving.',
    datetime('now')
  ),
  (
    'dwarfstar-4', 'dwarfstar-4', 'DwarfStar-4 (DS4)', 'https://github.com/antirez/ds4', NULL,
    '["CUDA","ROCm","Vulkan"]', '["GGUF","Q2_K","Q4_K_M","IQ2_XXS","MXFP4"]', 'dwarfstar-4',
    'Community hybrid SSD/VRAM/RAM expert-streaming engine for DeepSeek V4/V4.1, GLM-5.x and Qwen 3.8 Flash Next; multi-CUDA serving.',
    datetime('now')
  );

INSERT OR IGNORE INTO engine_hardware_compatibility
  (id, hardware_group, hardware_arch, engine_slug, backend, os_family, status, min_version, install_hint, launch_template, evidence_status, source_url, notes, updated_at)
VALUES
  (
    'compat-wici-nvidia-ampere', 'NVIDIA Ampere (RTX 30/A-series)', 'sm_86', 'wici', 'CUDA', 'linux', 'supported', NULL,
    'Build WICI with the CUDA 12.x backend for SM 8.6 cards.',
    'wici-server -m <model.gguf> -ngl 99 -c 32768 --port 8080', 'community_reported', NULL,
    'Community hybrid offload runtime; pools VRAM across multi-GPU CUDA rigs.', datetime('now')
  ),
  (
    'compat-wici-nvidia-ada', 'NVIDIA Ada (RTX 40/L40S)', 'sm_89', 'wici', 'CUDA', 'linux', 'supported', NULL,
    'Build WICI with CUDA 12.x/13 for Ada SM 8.9 cards.',
    'wici-server -m <model.gguf> -ngl 99 -c 32768 --port 8080', 'community_reported', NULL,
    'Community hybrid offload runtime; Ada + Ampere mixed CUDA pooling supported.', datetime('now')
  ),
  (
    'compat-wici-nvidia-blackwell', 'NVIDIA Blackwell (RTX 50/PRO 6000)', 'sm_120', 'wici', 'CUDA', 'linux', 'experimental', NULL,
    'Build WICI with CUDA 12.8+ for Blackwell SM 12.0 cards.',
    'wici-server -m <model.gguf> -ngl 99 -c 32768 --port 8080', 'community_reported', NULL,
    'Community hybrid offload runtime; validate kernels on Blackwell before production use.', datetime('now')
  ),
  (
    'compat-pulsar-nvidia-ampere', 'NVIDIA Ampere (RTX 30/A-series)', 'sm_86', 'pulsar', 'CUDA', 'linux', 'supported', NULL,
    'Build Pulsar with the CUDA backend for SM 8.6 cards.',
    'pulsar -m <model.gguf> -ngl 99 -c 32768 --port 8080', 'community_reported', NULL,
    'Community hybrid CPU+GPU expert offload runtime with pooled tensor split.', datetime('now')
  ),
  (
    'compat-pulsar-nvidia-ada', 'NVIDIA Ada (RTX 40/L40S)', 'sm_89', 'pulsar', 'CUDA', 'linux', 'supported', NULL,
    'Build Pulsar with the CUDA backend for Ada SM 8.9 cards.',
    'pulsar -m <model.gguf> -ngl 99 -c 32768 --port 8080', 'community_reported', NULL,
    'Community hybrid runtime; supports Ada + Ampere mixed CUDA pairs.', datetime('now')
  ),
  (
    'compat-pulsar-nvidia-blackwell', 'NVIDIA Blackwell (RTX 50/PRO 6000)', 'sm_120', 'pulsar', 'CUDA', 'linux', 'experimental', NULL,
    'Build Pulsar with CUDA 12.8+ for Blackwell SM 12.0 cards.',
    'pulsar -m <model.gguf> -ngl 99 -c 32768 --port 8080', 'community_reported', NULL,
    'Community hybrid runtime; Blackwell kernels remain experimental.', datetime('now')
  ),
  (
    'compat-dwarfstar-4-nvidia-ampere', 'NVIDIA Ampere (RTX 30/A-series)', 'sm_86', 'dwarfstar-4', 'CUDA', 'linux', 'supported', NULL,
    'Install ds4 from antirez/ds4 and build the CUDA backend.',
    'ds4-server --model <model.gguf> --ctx-size 32768 --port 8080', 'community_reported', 'https://github.com/antirez/ds4',
    'Community SSD/VRAM/RAM expert-streaming engine; multi-CUDA serving supported.', datetime('now')
  ),
  (
    'compat-dwarfstar-4-nvidia-ada', 'NVIDIA Ada (RTX 40/L40S)', 'sm_89', 'dwarfstar-4', 'CUDA', 'linux', 'supported', NULL,
    'Install ds4 from antirez/ds4 and build the CUDA backend.',
    'ds4-server --model <model.gguf> --ctx-size 32768 --port 8080', 'community_reported', 'https://github.com/antirez/ds4',
    'Community SSD/VRAM/RAM expert-streaming engine; Ada + Ampere mixed CUDA pairs supported.', datetime('now')
  ),
  (
    'compat-dwarfstar-4-nvidia-blackwell', 'NVIDIA Blackwell (RTX 50/PRO 6000)', 'sm_120', 'dwarfstar-4', 'CUDA', 'linux', 'experimental', NULL,
    'Install ds4 from antirez/ds4; validate Blackwell build before production.',
    'ds4-server --model <model.gguf> --ctx-size 32768 --port 8080', 'community_reported', 'https://github.com/antirez/ds4',
    'Community engine; Blackwell CUDA serving is experimental.', datetime('now')
  ),
  (
    'compat-dwarfstar-4-amd-strix', 'AMD Strix Halo (Ryzen AI Max)', 'gfx1151', 'dwarfstar-4', 'ROCm', 'linux', 'experimental', NULL,
    'Build ds4 with the ROCm backend for gfx1151 unified-memory systems.',
    'ds4-server --model <model.gguf> --ctx-size 32768 --port 8080', 'community_reported', 'https://github.com/antirez/ds4',
    'Community engine with ROCm support on Strix Halo; desktop RDNA cards vary.', datetime('now')
  );
