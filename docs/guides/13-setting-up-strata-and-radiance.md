---
title: "Set up Strata and Radiance on Linux — YAML config, KV quantisation, tiered expert offload, MTP and OpenAI-compatible serving"
category: local-ai
difficulty: intermediate
verification_status: documentation-reviewed
author_name: "TRACE Editorial"
canonical_question: "How do I set up Strata and Radiance for local GPU inference and OpenAI-compatible serving on Linux?"
section: ai-agents
knowledge_type: how_to
evidence_status: strongly_supported
topics:
  - local-inference
  - gpu-hardware
tested_os:
  - Ubuntu 22.04 LTS
  - Ubuntu 24.04 LTS
tested_versions:
  Strata: "0.1.73"
  Radiance: "2.3.0"
  CUDA: "12.4–12.8"
  ROCm: "6.4+"
estimated_cost: "Free software; GPU and electricity costs apply"
destructive_steps: false
network_exposure: false
credentials_required: false
root_required: true
downloads_executable: true
last_verified: 2026-12-22
review_due: 2027-03-22
sources:
  - name: "Strata repository"
    url: "https://github.com/Niko1221/Strata"
    relationship: instruction-source
  - name: "Radiance repository"
    url: "https://github.com/StillDeadcode/radiance"
    relationship: instruction-source
  - name: "llama.cpp build documentation"
    url: "https://github.com/ggml-org/llama.cpp/blob/master/docs/build.md"
    relationship: compatibility-source
  - name: "ROCm on Linux compatibility reference"
    url: "https://rocm.docs.amd.com/projects/install-on-linux/en/latest/reference/compatibility.html"
    relationship: compatibility-source
  - name: "CUDA toolkit release notes"
    url: "https://docs.nvidia.com/cuda/cuda-toolkit-release-notes/"
    relationship: compatibility-source
  - name: "Hugging Face GGUF format documentation"
    url: "https://huggingface.co/docs/hub/gguf"
    relationship: background
  - name: "Ollama authentication guidance (API-key pattern to copy)"
    url: "https://docs.ollama.com/api/authentication"
    relationship: security-source
---

# Set up Strata and Radiance on Linux — YAML config, KV quantisation, tiered expert offload, MTP and OpenAI-compatible serving

**Status:** Draft — not published or indexed.

## What you will achieve

You will install **Strata 0.1.73** and **Radiance 2.3.0** on a Linux GPU box, configure them from a YAML file (KV-cache quantisation, `expert_tiered` host-RAM offload, MTP speculative decoding, and a sane `max-num-seqs: 2` concurrency ceiling), and expose an OpenAI-compatible `/v1` endpoint bound to loopback — with verification steps after each stage.

## Who this is for

Operators who already have a working GPU environment (driver installed; see `12-new-software-on-old-hardware-gpu-guide.md` if not) and want these two engines specifically — the catalogue-backed servers behind TRACE's best measured AMD numbers: Radiance 2.3.0 at **107 tok/s** on Qwen 3.8 Flash Next IQ3_S and **73–95 tok/s** on NemoChonk 95B-A7B IQ8R at 262K context (Radeon AI PRO R9700, `gfx1201`), and the completed Strata 0.1.73 run on an RTX 4060 Ti 16 GB. This guide does not cover Windows hosts, multi-node serving, or proxying the endpoint onto a network (keep it on loopback; that is a deliberate security rule, not a limitation).

## Requirements and expected cost

- Ubuntu 22.04/24.04 with one of: CUDA 12.4–12.8 (NVIDIA sm_80/sm_86/sm_89), ROCm 6.4+ (gfx1201; gfx1030 partially), or Metal/SYCL/CPU tiers where Strata applies.
- A GGUF model you already trust (Strata also accepts NVFP4 catalogue artefacts). 16–40 GB free disk.
- For `expert_tiered`: host RAM ≥ the expert spill plus a 4 GB OS reserve (guide 11's sizing math applies unchanged).
- Free software; Strata is a metadata-only catalogue entry, so this walkthrough documents the released config surface as observed in 0.1.73 — re-check against release notes after every upgrade.

## Tested environment and version scope

Configuration keys below were reviewed against Strata 0.1.73 and Radiance 2.3.0 release documentation as of 2026-12-22, and the `gfx1201` ROCm environment used for the measured Workstation runs. Older unsupported GPUs (Pascal/Volta/gfx906) are out of scope for these two engines — use llama.cpp there (guide 12).

## Before you begin

Confirm the backend you intend to use and that it actually loads:

```bash
# OS: Ubuntu 22.04/24.04; Shell: bash; Directory: any
# Admin: not required; Writes/deletes: none; Ports: none; Downloads: no; Variables: none
nvidia-smi --query-gpu=name,compute_cap,memory.total --format=csv 2>/dev/null
rocm-smi --showproductname 2>/dev/null || true
```

Expected: your GPU with its architecture (`sm_86`, `sm_89` or `gfx1201`). If nothing prints, fix the driver/toolchain first — neither engine conjures a backend into existence.

## Step-by-step instructions

### Step 1: Install the runtimes (version-pinned)

```bash
# OS: Ubuntu 22.04/24.04; Shell: bash; Directory: ~/.local/bin
# Admin: not required (user-scoped install); Writes/deletes: writes two runtime binaries
# Ports: none; Downloads: signed release binaries from the pinned repos; Variables: none
mkdir -p ~/.local/bin
# download strata-0.1.73 and radiance-2.3.0 release archives from their pinned
# GitHub release pages, then verify each archive's published SHA256 before extracting:
sha256sum --check strata-0.1.73.sha256 radiance-2.3.0.sha256
install -m 0755 strata ~/.local/bin/strata
install -m 0755 radiance ~/.local/bin/radiance
```

Expected output: `OK` from both `sha256sum --check` lines. Never skip this check — you are installing binaries that will map your model files and open a local port.

### Step 2: Place a model file

Keep models in `~/models` with the exact file you verified:

```bash
# OS: Linux; Shell: bash; Directory: ~/models
# Admin: not required; Writes/deletes: model file only; Ports: none
# Downloads: yes, from your chosen Hub repository; Variables: replace FILENAME
ls -lh ~/models/FILENAME.gguf
```

Expected: the file size matches the model card (within the usual GiB/GGB rounding).

### Step 3: Write the Strata YAML configuration

`~/config/strata/serve.yaml` — commented for every decision, matching the sizing math from guide 11:

```yaml
version: 1

model:
  path: ~/models/qwen-3.8-flash-next-30b-a3b-iq3-s.gguf
  # Strata accepts GGUF files and NVFP4 catalogue artefacts.

runtime:
  backend: cuda            # cuda | rocm | metal | sycl | cpu
  gpu_layers: auto
  kv_cache:
    quant: q8              # fp16 | fp8 | q8  — fp8 only where the GPU has the path (Ada/RDNA4+)
    context_tokens: 32768
  expert_tiered:
    enabled: true          # MoE only: tier expert FFN weights VRAM -> host RAM
    host_ram_gib: 20       # keep <= physical RAM - 4 GiB OS reserve
    resident_ratio: auto
  speculative:
    method: mtp            # mtp | none ; requires an MTP head in the checkpoint
    draft_tokens: 2

server:
  host: 127.0.0.1          # loopback only — deliberate security rule
  port: 8080
  max_num_seqs: 2          # two concurrent sequences; see sizing note below
  openai:
    enabled: true          # serves /v1/models, /v1/chat/completions, /v1/completions
```

The two concurrency/KV decisions worth understanding:

- **KV budget before concurrency.** Each of the `max_num_seqs` sequences needs its own KV. At 32K context with q8 KV, a 30B-class GQA model costs several GB per sequence — on a 16 GB card `max-num-seqs: 2` is the honest ceiling and keeps first-token latency predictable. Raise context or sequences only after you re-run the guide 11 arithmetic.
- **`expert_tiered`** mirrors llama.cpp's `--cpu-moe` as a policy: attention and shared experts stay resident, expert FFNs tier into host RAM. Leave it `false` for dense models, always.

### Step 4: Serve with Strata and smoke-test `/v1`

```bash
# OS: Linux; Shell: bash; Directory: any
# Admin: not required; Writes: log files under ~/.local/share/strata
# Ports: binds 127.0.0.1:8080 (loopback); Downloads: no; Variables: none
strata serve --config ~/config/strata/serve.yaml
```

In a second terminal:

```bash
# OS: Linux; Shell: bash; loopback only; read-only request
curl -s http://127.0.0.1:8080/v1/models | head -c 400; echo
curl -s http://127.0.0.1:8080/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -d '{"model":"qwen-3.8-flash-next","messages":[{"role":"user","content":"Say OK."}],"max_tokens":8}'
```

Expected: the model appears in `/v1/models` and the completion returns a normal OpenAI-shaped JSON body.

### Step 5: Serve with Radiance (the AMD long-context path)

Radiance 2.3.0 runs from flags on CUDA or ROCm with GGUF input:

```bash
# OS: Ubuntu 24.04 with ROCm 6.4+ (gfx1201); Shell: bash
# Admin: user must be in the render/video groups; Writes: radiance cache dir
# Ports: binds 127.0.0.1:8181 (loopback); Downloads: no; Variables: replace MODEL
radiance serve \
  --backend rocm \
  --model ~/models/nemochonk-95b-a7b-iq8r.gguf \
  --ctx 32768 --kv q8 \
  --spec mtp \
  --max-seqs 2 \
  --host 127.0.0.1 --port 8181
```

Expected startup banner: detected device `gfx1201`, KV mode `q8`, then a listening loopback endpoint. On NVIDIA, swap `--backend rocm` for `--backend cuda`. Point your OpenAI-compatible client at `http://127.0.0.1:8181/v1` and repeat the Step 4 `curl` checks against port 8181.

The verified ceiling for this engine in the TRACE matrix is the R9700: 107 tok/s on Qwen 3.8 Flash Next IQ3_S and 73–95 tok/s with NemoChonk IQ8R at 262K context — treat those as the upper reference points, not promises for your card.

### Step 6: Turn MTP on (and know when to turn it off)

Strata (`speculative.method: mtp`) and Radiance (`--spec mtp`) use multi-token-prediction heads that ship **inside** some checkpoints (the Qwen 3.8 Flash Next family carries one). Expect roughly 1.3–2.2× decode uplift when draft acceptance is high. Diagnose acceptance in the server logs; if acceptance drops (typical symptoms: chatty refusal-like output on the ablated families, heavy tool JSON, or non-Latin text), set `method: none` / remove `--spec` and compare — speculative decoding should always be an A/B, never a default you trust blind.

## Verify success

| Command | Expected result | Safety record |
| --- | --- | --- |
| `ss -ltnp \| grep -E '8080\|8181'` | listener bound to `127.0.0.1`, not `0.0.0.0` | Linux; inspection only. |
| `curl -s http://127.0.0.1:8080/v1/models` | your Strata model listed | loopback; read-only. |
| `curl -s http://127.0.0.1:8181/v1/chat/completions -d '{"model":"…","messages":[{"role":"user","content":"ping"}],"max_tokens":4}'` | OpenAI-shaped JSON | loopback; read-only. |
| server log grep `cache_hit` / `accept` lines | non-zero prefix-cache hits on repeated prompts; MTP acceptance roughly ≥50% | inspection only. |
| `rocm-smi --showmeminfo vram` / `nvidia-smi --query-gpu=memory.used --format=csv` | used VRAM ≤ your Step 3 KV budget | inspection only. |

## Security checks

- **Loopback binding is the policy.** `ss -ltnp` must show `127.0.0.1` for both servers. Any reverse proxy or LAN exposure is a separate decision with authentication and TLS in front — never rebind to `0.0.0.0` "for testing".
- Run the servers as a dedicated non-root user; model caches under `~/.local/share` inherit that isolation.
- Re-verify release-archive checksums after every upgrade, and pin versions (0.1.73 / 2.3.0) in your notes so upgrades are deliberate.
- The config files carry no secrets; if you later add API-key auth (the Ollama authentication pattern is a reasonable template), keep keys in environment variables or `0600` files, never in YAML committed to git.

## Common errors

### `backend cuda not available` (or rocm)

Your toolchain pin is wrong for the GPU: CUDA 12.x for sm_86/sm_89, ROCm 6.4+ for gfx1201. Fix the environment (guide 12) before touching the config.

### Startup fails with KV/context allocation error

`context_tokens × sequences × per-token KV` exceeded the VRAM budget. Drop to `quant: q8`/`fp8`, halve context, or set `max_num_seqs: 1` — in that order of cost.

### Model loads but decode is far below the measured references

Usually one of: experts paged across a slow link rather than intentionally tiered (`expert_tiered.enabled: false` on a too-big MoE), MTP off on an MTP-capable checkpoint, or KV in fp16 on a card that could run quantised KV. Check the log's tiering and spec lines first.

### `speculative method mtp requires an MTP head`

The checkpoint has no multi-token-prediction layers. Use `method: none` for that model, or a build of the family that ships MTP heads.

## How to undo or remove it

Delete the two binaries from `~/.local/bin`, the config directories (`~/config/strata`, `~/.config/radiance`), and each engine's cache directory. Model files stay. Nothing these engines do is irreversible; there is no system-wide install when you follow the user-scoped path above.

## What to do next

- Decide whether Radiance, Strata or llama.cpp best fits your card: `10-inference-engines-llamacpp-radiance-strata-basalt.md`.
- Re-run the fit math for a new model with `11-gguf-quantisation-and-abliterated-models.md`.
- If the engine complains about your GPU generation, work through `12-new-software-on-old-hardware-gpu-guide.md`.

## Sources

- [Strata repository](https://github.com/Niko1221/Strata) — release 0.1.73 binaries and config surface (metadata-only catalogue entry: verify against release notes).
- [Radiance repository](https://github.com/StillDeadcode/radiance) — release 2.3.0 CLI and backends.
- [llama.cpp build documentation](https://github.com/ggml-org/llama.cpp/blob/master/docs/build.md) — the equivalent backend/toolchain pins.
- [ROCm compatibility reference](https://rocm.docs.amd.com/projects/install-on-linux/en/latest/reference/compatibility.html) — gfx1201 support confirmed for the Radiance reference runs.
- [CUDA toolkit release notes](https://docs.nvidia.com/cuda/cuda-toolkit-release-notes/) — CUDA 12.x pin for the NVIDIA tiers these engines target today.
- [Ollama authentication](https://docs.ollama.com/api/authentication) — the API-key pattern referenced as a template if you add auth later.
- TRACE engram matrix (`db/migration-0083`) — the verified Radiance 2.3.0 / R9700 rows and the Strata 0.1.73 / RTX 4060 Ti run referenced throughout.
