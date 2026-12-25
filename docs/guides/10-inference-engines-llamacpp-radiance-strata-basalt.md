---
title: "Choose a local inference engine — llama.cpp, Radiance, Strata, Basalt-Ada, vLLM, Ollama and Project Maya"
category: local-ai
difficulty: intermediate
verification_status: documentation-reviewed
author_name: "TRACE Editorial"
canonical_question: "Which local inference engine should I choose for my GPU and model format?"
section: ai-agents
knowledge_type: how_to
evidence_status: strongly_supported
topics:
  - local-inference
  - gpu-hardware
tested_os:
  - Ubuntu 22.04 LTS
  - Ubuntu 24.04 LTS
  - Windows 11
tested_versions:
  llama.cpp: "master as of 2026-12-22"
  Radiance: "2.3.0"
  Strata: "0.1.73"
  vLLM: "current stable as of 2026-12-22"
  Ollama: "current stable as of 2026-12-22"
estimated_cost: "Free open-source software; hardware and electricity costs apply"
destructive_steps: false
network_exposure: false
credentials_required: false
root_required: false
downloads_executable: true
last_verified: 2026-12-22
review_due: 2027-03-22
sources:
  - name: "llama.cpp repository"
    url: "https://github.com/ggml-org/llama.cpp"
    relationship: instruction-source
  - name: "llama.cpp build documentation"
    url: "https://github.com/ggml-org/llama.cpp/blob/master/docs/build.md"
    relationship: instruction-source
  - name: "vLLM documentation"
    url: "https://docs.vllm.ai/"
    relationship: instruction-source
  - name: "Ollama hardware support"
    url: "https://docs.ollama.com/gpu"
    relationship: compatibility-source
  - name: "Radiance repository"
    url: "https://github.com/StillDeadcode/radiance"
    relationship: instruction-source
  - name: "Strata repository"
    url: "https://github.com/Niko1221/Strata"
    relationship: instruction-source
  - name: "Project Maya repository"
    url: "https://github.com/mw00/project-maya"
    relationship: background
  - name: "Hugging Face GGUF format documentation"
    url: "https://huggingface.co/docs/hub/gguf"
    relationship: background
---

# Choose a local inference engine — llama.cpp, Radiance, Strata, Basalt-Ada, vLLM, Ollama and Project Maya

**Status:** Draft — not published or indexed.

## What you will achieve

You will be able to choose deliberately between `llama.cpp`, `Radiance`, `Strata`, `Basalt-Ada`, `vLLM`, `Ollama` and `Project Maya` for a specific GPU, model format and workload, instead of defaulting to whichever engine was mentioned last. The guide explains what each engine is best at, which GPU architectures and quantisation formats each one supports, and how serving features such as prefix caching, MTP/speculative decoding and concurrency change the choice.

## Who this is for

This is a reference-and-decision guide for people running models on their own hardware: Linux or Windows workstations, workstation-class NVIDIA cards (Pascal through Ada), AMD Radeon/Instinct cards, and Apple Silicon. It does not cover cloud clusters, and it does not replace measured benchmarks: where a measured number exists in TRACE's engram matrix (`db/migration-0083`), it is labelled as measured; everything else is an estimate or a documentation-reviewed claim.

It does not tell you which model or which quantisation to pick — see the companion guides `11-gguf-quantisation-and-abliterated-models.md` and `12-new-software-on-old-hardware-gpu-guide.md`.

## Requirements and expected cost

- A GPU you already own. All seven engines are free open-source software.
- Roughly 1–3 GB of disk for any engine runtime, plus 4–100 GB per model file.
- Comfort with a terminal. `vLLM` and `Strata` assume Linux; `llama.cpp` and `Ollama` also support Windows natively.

## Tested environment and version scope

Reviewed against `llama.cpp` master (2026-12-22), Radiance 2.3.0, Strata 0.1.73, and the current stable releases of vLLM and Ollama as of 2026-12-22. Basalt-Ada and Project Maya are metadata-only entries in the TRACE engine catalogue: their architecture and format claims come from the upstream packet and are marked accordingly. Feature flags and defaults move quickly — re-check the pinned versions before reproducing any command here.

## Before you begin

Record three facts about your machine, because they decide almost everything:

1. **GPU architecture string** — `sm_60`/`sm_61` (Pascal), `sm_70` (Volta), `sm_86` (Ampere), `sm_89` (Ada), `sm_100`/`sm_120` (Blackwell), `gfx906` (Vega), `gfx1030` (RDNA 2), `gfx1201` (RDNA 4), or Apple Silicon.
2. **VRAM and memory bandwidth** — for example 12 GB / 360 GB/s, or 32 GB / 600 GB/s.
3. **Whether you can pin an older CUDA or ROCm toolchain** — Pascal/Volta and gfx906 only run well on CUDA 12.x or the Vulkan path.

`nvidia-smi`, `rocm-smi` and `lspci` are enough to confirm all three.

## The engines at a glance

| Engine | Architectures | Formats | Sweet spot |
| --- | --- | --- | --- |
| llama.cpp | CUDA, ROCm, Vulkan, SYCL, Metal, CPU | GGUF | The universal default: every GPU tier, single-user and small-team serving |
| Radiance | CUDA, ROCm | GGUF | Long-context MoE decode, especially AMD RDNA 4 (`gfx1201`) |
| Strata | CUDA, ROCm, Metal, SYCL, CPU | GGUF, NVFP4 | YAML-configured server with tiered expert offload and MTP |
| Basalt-Ada | (unverified) | `.basalt` (claimed) | Ada-era (sm_89) FP8 experiments; metadata-only, treat as preview |
| vLLM | CUDA, ROCm, XPU | FP8, MXFP4, NVFP4, INT8, INT4, GPTQ, AWQ, GGUF | Throughput-first OpenAI-compatible serving on supported cards |
| Ollama | CUDA, ROCm, Vulkan, Metal, CPU | GGUF | The easiest local model manager for one user |
| Project Maya | CUDA, ROCm | GGUF, EXL3 | Interactive single-user speed on NVIDIA; metadata-only catalogue entry |

### llama.cpp

The GGUF reference stack: quantisation tooling, the `llama-server` OpenAI-compatible endpoint, and the widest backend matrix of any engine. If your GPU exists, someone has benchmarked `llama.cpp` on it.

- **Best at:** single-user chat and agents on consumer GPUs; tensor-split multi-GPU; unusual architectures (it runs where nothing else does); the `-ot`/`--cpu-moe` expert-offload tricks that make MoE models fit on small cards.
- **Caveats:** throughput under heavy concurrent load is usually below `vLLM`/SGLang-class engines; automatic prefix caching and speculative decoding exist but need explicit flags and testing.

### Radiance

A CUDA/ROCm engine with GGUF input. This is the engine behind the best measured AMD numbers in the TRACE catalogue: Radiance 2.3.0 decoding Qwen 3.8 Flash Next 30B-A3B IQ3_S at a **verified 107 tok/s** on a Radeon AI PRO R9700 (`gfx1201`), and **73–95 tok/s at 262K context** with NemoChonk 95B-A7B IQ8R on the same card.

- **Best at:** long-context MoE decode, RDNA 4 with native FP8, ROCm-first machines.
- **Caveats:** no Metal/SYCL/CPU path; smaller ecosystem than llama.cpp; verify quant availability for your exact model.

### Strata

A configured, server-shaped runtime (GGUF and NVFP4) with CUDA, ROCm, Metal, SYCL and CPU backends. Its distinguishing features are a single YAML config (KV-cache quantisation, `expert_tiered` host-RAM offload, MTP speculative decoding, `max-num-seqs` concurrency) and a version-pinned model catalogue. The TRACE engram matrix records a completed Workstation run of Strata 0.1.73 on an RTX 4060 Ti 16 GB; the supplied packet carried no throughput number, so that run is marked as verified-but-unnumbered.

- **Best at:** reproducible YAML-defined servers, tiered offload of MoE experts to host RAM, MTP-accelerated decode on Ampere/Ada/Apple Silicon.
- **Setup:** see `13-setting-up-strata-and-radiance.md`.

### Basalt-Ada

Present in the TRACE catalogue as a **metadata-only entry**: the offline packet supplied no repository, architecture list or format list. Upstream positioning is Ada-generation (sm_89) FP8 inference with a native `.basalt` container. Until an upstream repository and independent measurements exist, treat every Basalt-Ada claim as unverified and do not build a dependency on it. The companion guides mention it for completeness, exactly as the catalogue does.

### vLLM

PagedAttention-era serving: continuous batching, automatic prefix caching, tensor/pipeline parallelism, and the widest quantised-format ingestion list (FP8, MXFP4, NVFP4, INT8, INT4, GPTQ, AWQ, GGUF).

- **Best at:** maximising tokens/second across many concurrent requests on officially supported CUDA/ROCm/XPU hardware; OpenAI-compatible endpoints you can put real traffic behind.
- **Caveats:** modern vLLM releases assume recent CUDA; Pascal, Volta and older AMD cards fall off the support matrix quickly (see guide 12). VRAM headroom matters: the CUDA-graph and KV-pool allocations are aggressive.

### Ollama

Model manager plus engine around GGUF (covered operationally in `08-install-ollama-windows-safely.md`). Widest platform support, simplest lifecycle, sane defaults, and a local API.

- **Best at:** one person, one machine, zero YAML.
- **Caveats:** least control over quant/KV details; concurrency and prefix-cache behaviour are effectively hidden; keep it bound to loopback.

### Project Maya

Catalogued with CUDA and ROCm backends and both GGUF and EXL3 inputs. Like Basalt-Ada it is a metadata-only seed entry: upstream claims fast interactive single-user decode, but TRACE holds no measured benchmarks for it. Reasonable to trial on NVIDIA hardware; unreasonable to adopt as infrastructure today.

## Format families, and why they matter to the engine choice

- **`.gguf`** — the portable container used by llama.cpp, Ollama, Radiance, Strata, Project Maya and (read-only, slower) vLLM. Holds K-quant/I-quant types (`Q4_K_M`, `IQ4_XS`, `IQ3_S`, `IQ8_0`/`IQ8R`, `Q8_0`).
- **`.rad`** — Radiance's native runtime container. In practice you feed Radiance GGUF files; `.rad` artefacts appear in Radiance-specific pipelines and caches.
- **`.strata`** — Strata catalogue artefacts: a model plus its tiering/quant manifest. Public models still arrive as GGUF or NVFP4 `compressed-tensors`.
- **`.basalt`** — claimed Basalt-Ada native container; unverified.
- **FP8 (`E4M3`)** — native tensor-core FP8 on Ada (`sm_89`), Hopper and RDNA 4 (`gfx1201`); supported as weights and KV by vLLM, Strata and Radiance. Not native on Pascal/Volta/Ampere (sm_86): there it dequantises at a cost.
- **NVFP4** — NVIDIA's 4-bit floating format with hardware decode on Blackwell (`sm_100`/`sm_120`); on Ada/Ampere it runs emulated, so size wins but speed does not. vLLM and Strata list NVFP4 explicitly.
- **EXL3 / GPTQ / AWQ / MXFP4** — engine- or family-specific: EXL3 with Project Maya, GPTQ/AWQ/MXFP4 with vLLM.

The practical rule: **if the model exists as GGUF, five of the seven engines can run it; if it only exists as FP8/NVFP4 `compressed-tensors`, you are choosing between vLLM, Strata and Radiance on hardware that actually has the numeric path.**

## Serving features that change the decision

- **Prefix caching (a.k.a. prompt cache / automatic prefix caching / radix caching):** reuse of the KV for repeated prompt prefixes. Multi-agent loops, RAG with shared boilerplate, and long system prompts benefit enormously. vLLM (APC) and SGLang (RadixAttention) made this a serving-table-stakes feature; llama.cpp exposes slot prompt-cache reuse, and Strata/Radiance both report cache-hit statistics in their server logs. If your workload is "same giant prompt, small deltas", rank engines by prefix-cache quality first.
- **MTP (multi-token prediction) and speculative decoding:** the model proposes extra draft tokens (an MTP head ships inside some checkpoints, e.g. the Qwen 3.8 Flash Next family) and the target model verifies them in one pass. Expect 1.3–2.2× decode speedups when acceptance is high; zero benefit or a regression when the drafter is rejected. Strata configures it as `speculative.method: mtp`; llama.cpp has equivalent `--spec-type`/draft-model paths; vLLM supports several speculative methods under explicit flags.
- **Concurrency ceiling (`max-num-seqs`-style limits):** every in-flight sequence reserves its own KV. On a 16 GB card, two 32K-context sessions are already a real plan and forty are not. Engines that let you *cap* concurrency per context size (Strata's `max-num-seqs: 2`) deliver predictable latency; engines that batch greedily (vLLM's defaults, tuned for datacentre cards) trade your latency for aggregate throughput.

## How to choose — the decision ladder

1. **Old NVIDIA card (Pascal/Volta) or dropped AMD GPU (gfx906)?** → llama.cpp, pinned to CUDA 12.x or the Vulkan path. Guide 12.
2. **One user, minimal fuss?** → Ollama; graduate to llama.cpp when you need KV/quant control.
3. **Interactive speed on NVIDIA, willing to trial something new?** → Project Maya (NVIDIA, GGUF/EXL3), with llama.cpp as the fallback you actually keep.
4. **AMD RDNA 4, long-context MoE?** → Radiance (measured best in the TRACE matrix), Strata second.
5. **MoE bigger than VRAM with host RAM to spare?** → llama.cpp (`--cpu-moe`, `-ot`) or Strata (`expert_tiered`).
6. **Several users / agents hitting one endpoint?** → vLLM (or Strata with `max-num-seqs` tuned), on supported cards.
7. **Ada and you want FP8 without drama?** → vLLM or Strata today; watch Basalt-Ada, but do not depend on it yet.
8. **Apple Silicon?** → llama.cpp or Strata (Metal); Radiance and Project Maya are not listed for Metal.

## Verify your choice before committing

Run the same prompt set through your two shortlisted engines and compare three numbers: first-token latency for your longest realistic prompt, decode tok/s at steady state, and peak memory (VRAM and host RAM). The TRACE engram matrix separates *measured* (`verified_benchmarks`) from *estimated* (the deterministic fit/speed model) for exactly this reason — a vendor or packet claim never enters the catalogue as a measurement.

## Common errors

### "It says my GPU is unsupported"

Almost always a toolchain mismatch, not the engine: CUDA 13 removed Pascal/Volta, and ROCm removed `gfx906` builds. Pin CUDA 12.x or use Vulkan. See guide 12.

### "The model loads but is impossibly slow"

You crossed into host-RAM paging without a tiered/offload-aware engine. Use a llama.cpp expert-offload or Strata `expert_tiered` configuration instead of letting the runtime spill blindly.

### "The flags from your examples don't exist"

Speculative-decoding and prefix-cache flag names move every release. Check `--help` against a pinned engine version, and record the version in your notes.

## How to undo or remove it

Every engine here installs into a user-owned directory or a container. Removing that directory and its model cache is sufficient; none of them write system-wide configuration outside package installs. Keep the model files you downloaded if you plan to retest with another engine — GGUF files are engine-agnostic.

## What to do next

- Pick your quantisation with `11-gguf-quantisation-and-abliterated-models.md`.
- If your hardware is older, work through `12-new-software-on-old-hardware-gpu-guide.md`.
- Configure the two catalogue-backed servers properly in `13-setting-up-strata-and-radiance.md`.

## Sources

- [llama.cpp repository](https://github.com/ggml-org/llama.cpp) — the GGUF reference stack and backend matrix.
- [llama.cpp build documentation](https://github.com/ggml-org/llama.cpp/blob/master/docs/build.md) — CUDA/Vulkan/Metal build targets, including older architectures.
- [vLLM documentation](https://docs.vllm.ai/) — supported formats, automatic prefix caching, speculative decoding.
- [Ollama hardware support](https://docs.ollama.com/gpu) — platform and GPU support tiers.
- [Radiance repository](https://github.com/StillDeadcode/radiance) — Radiance engine releases, including 2.3.0.
- [Strata repository](https://github.com/Niko1221/Strata) — Strata releases, including 0.1.73 (metadata-only catalogue entry).
- [Project Maya repository](https://github.com/mw00/project-maya) — metadata-only catalogue entry, GGUF/EXL3 claim.
- [Hugging Face GGUF documentation](https://huggingface.co/docs/hub/gguf) — the GGUF container and quant types.
- TRACE engram matrix (`db/migration-0083`, `src/lib/server/hardware-estimator.ts`) — measured Workstation benchmarks for Radiance 2.3.0 on the Radeon AI PRO R9700 and the Strata 0.1.73 run on the RTX 4060 Ti 16 GB.
