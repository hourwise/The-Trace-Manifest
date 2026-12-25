---
title: "Pick a modern quantisation — Q4_K_M to NVFP4, VRAM and KV-cache sizing, dense vs MoE, and abliterated models"
category: local-ai
difficulty: advanced
verification_status: documentation-reviewed
author_name: "TRACE Editorial"
canonical_question: "How should I choose a GGUF quantisation and what are abliterated models?"
section: ai-agents
knowledge_type: how_to
evidence_status: strongly_supported
topics:
  - quantisation
  - local-inference
tested_os:
  - Ubuntu 22.04 LTS
  - Ubuntu 24.04 LTS
  - Windows 11
tested_versions:
  llama.cpp: "master as of 2026-12-22"
  Ollama: "current stable as of 2026-12-22"
  vLLM: "current stable as of 2026-12-22"
estimated_cost: "Free software; hardware and electricity costs apply"
destructive_steps: false
network_exposure: false
credentials_required: false
root_required: false
downloads_executable: true
last_verified: 2026-12-22
review_due: 2027-03-22
sources:
  - name: "Hugging Face GGUF format documentation"
    url: "https://huggingface.co/docs/hub/gguf"
    relationship: instruction-source
  - name: "llama.cpp quantisation documentation"
    url: "https://github.com/ggml-org/llama.cpp/blob/master/docs/quantization.md"
    relationship: instruction-source
  - name: "Unsloth quantisation guides and requantised models"
    url: "https://docs.unsloth.ai/"
    relationship: instruction-source
  - name: "huihui-ai abliterated model builds"
    url: "https://huggingface.co/huihui-ai"
    relationship: instruction-source
  - name: "Refusal in Language Models Is Mediated by a Single Direction (Arditi et al., 2024)"
    url: "https://arxiv.org/abs/2406.11717"
    relationship: background
  - name: "vLLM quantization documentation"
    url: "https://docs.vllm.ai/"
    relationship: instruction-source
  - name: "NVIDIA technical blog on FP4/FP8 inference formats"
    url: "https://developer.nvidia.com/blog/"
    relationship: background
---

# Pick a modern quantisation — Q4_K_M to NVFP4, VRAM and KV-cache sizing, dense vs MoE, and abliterated models

**Status:** Draft — not published or indexed.

## What you will achieve

You will be able to size a model honestly before you download it: choose a quantisation family that fits your VRAM with room for the KV cache, do the dense-versus-MoE arithmetic that decides real speed, and understand what "abliterated"/uncensored builds actually change — including the quality and coherence trade-offs and where verified builds are published.

## Who this is for

People running 7B–100B-class models locally on 8–32 GB GPUs (or Apple Silicon unified memory) who are done guessing from file size alone. It assumes you know what a model checkpoint is; it does not assume you know what `IQ3_S` stands for. Hardware-specific workarounds live in `12-new-software-on-old-hardware-gpu-guide.md`.

## Requirements and expected cost

- A machine with the GPU (and host RAM) you want to plan for.
- Disk: quantised checkpoints are 4–100 GB; keep two candidates only while comparing.
- Free software: llama.cpp (`llama-quantize`, `llama-imatrix`), Ollama, vLLM, and public model repositories.

## Tested environment and version scope

Reviewed against llama.cpp master (2026-12-22) and the GGUF K-quant/I-quant set it ships, plus the FP8/MXFP4/NVFP4 format lists published by vLLM and Strata as of 2026-12-22. Bit-per-weight figures are the usual nominal values; per-tensor metadata adds a small overhead. Where this guide quotes the TRACE engram heuristic, it is labelled as an estimate, not a measurement.

## Before you begin

Gather four numbers about your target machine:

1. Usable VRAM — physical VRAM minus about 0.5 GB of runtime reserve (the TRACE estimator reserves exactly that).
2. Host RAM available for offload — physical RAM minus a ~4 GB OS reserve.
3. GPU memory bandwidth (GB/s) — this, not core count, sets decode speed.
4. The model's `total_params_b` and `active_params_b` (in billions) — for MoE models these are very different numbers, and speed follows the active one.

## The quantisation families you will actually see

### GGUF K-quants and I-quants (llama.cpp, Ollama, Radiance, Strata, Maya)

| Type | Nominal bpw | Notes |
| --- | --- | --- |
| Q8_0 | ~8.5 | Near-lossless reference quant; the usual "quality ceiling" GGUF baseline. |
| IQ8_0 / IQ8R | ~8.5 | 8-bit re-quantised builds (IQ8R uses importance-matrix re-rounding); quality ties Q8_0 with better kernel affinity on some backends. |
| Q6_K | ~6.6 | Safe "quality-first" choice when it fits. |
| Q5_K_M | ~5.7 | Diminishing returns versus Q4_K_M on most chat/agent tasks. |
| Q4_K_M | ~4.8 | The long-standing sensible default. If it fits, start here. |
| IQ4_XS | ~4.25 | Near-Q4_K_M quality for ~10% less memory; often the 12 GB-card sweet spot. |
| IQ3_S | ~3.7 | Strong sub-4-bit I-quant; verify on your own task mix before trusting it. |
| IQ3_XXS / IQ2_* | 2–3 | Last resort; expect real degradation — calibrate with imatrix builds only. |

I-quants (IQ*) use importance-matrix (`imatrix`) calibration at conversion time. Prefer imatrix builds from reputable re-packagers (unsloth, bartowski, mlabonne) over self-converted files unless you run `llama-imatrix` yourself with representative prompts.

### FP formats and containers (vLLM, Strata, Radiance)

- **FP8 (`E4M3`)** — weights and KV at 8-bit float. Native tensor-core support on Ada (`sm_89`), Hopper and RDNA 4 (`gfx1201`); on Ampere/Pascal/Volta it is emulated, so you only win memory, not speed.
- **MXFP4** — OCP micro-scaling 4-bit with a shared 32-element block scale; the Mistral 5 Nano / NemoChonk catalogue lists MXFP4 `compressed-tensors` alongside GGUF IQ8R builds.
- **NVFP4** — NVIDIA's 4-bit float with 16-element block scales: hardware-accelerated decode on Blackwell (`sm_120`), *emulated* on Ada/Ampere. Same rule as FP8: on older cards NVFP4 is a memory play, not a speed play.
- **QAT (quantisation-aware trained)** — e.g. the Gemma 4 12B QAT artefacts: the checkpoint was trained around the quant grid, so low-bit quality holds up far better than post-training quantisation. Measured: Gemma 4 12B QAT decoded at **33 tok/s on an RTX 4060 Ti 16 GB** in the TRACE matrix.

## The sizing math that never lies to you

**Weights:** `bytes ≈ total_params_b × bpw / 8`.
- 30B model at IQ4_XS (4.25 bpw): ≈ 16 GB.
- 30B at Q4_K_M (4.8 bpw): ≈ 18 GB.
- 30B at IQ3_S (3.66 bpw): ≈ 13.7 GB.
- 95B at IQ8R (~8.5 bpw): ≈ 101 GB total — which only becomes local-inference-plausible because it is MoE (see below).

**KV cache:** every context token keeps K/V tensors. Exact size depends on layers, KV heads and head size; when the config is unknown, the TRACE engram heuristic estimates `196608 × sqrt(total_params_b)` bytes per token in FP16, halved for FP8/Q8 KV. It is deliberately conservative for modern GQA models, and it exists to stop you buying regrets:

- 8B model, 8K context, FP16 KV: ≈ 4.4 GB.
- 30B model, 32K context, FP16 KV: ≈ 32 GB (≈ 16 GB at Q8 KV) — that is why "128K on a 24 GB card" marketing quietly assumes quantised KV, sparse attention, or both.
- The verified 262K-context NemoChonk run on a 32 GB R9700 therefore necessarily runs heavily quantised (and/or sparse) KV — measured benchmarks are the source of truth; the heuristic is the panic brake.

**Reserve** roughly 10–15% on top of weights+KV for activation buffers, CUDA graphs and the runtime itself. If weights+KV ≥ usable VRAM, you are not "tight" — you are offloading (MoE) or failing (dense).

## Dense vs MoE: two different sizing questions

A dense 30B reads ~30B parameters' worth of quantised bytes per token. A 30B-A3B MoE reads ~3B active parameters plus the always-resident attention/shared-expert weights — bandwidth-wise it behaves like a 3–5B model. That is why:

- **Fit** is governed by `total_params_b` (all expert weights must live somewhere — VRAM, host RAM, or disk).
- **Speed** is governed by `active_params_b` (bytes read per token ≈ active params × bpw / 8).

The TRACE estimator's decode model is exactly `bandwidth_GBps ÷ active_params_b` scaled by an architecture factor (Pascal 0.52, Volta 0.62, Ampere 0.76, Ada 0.82, RDNA 0.70 of the theoretical ceiling; a 0.62 penalty when experts spill to host RAM). Worked example — Qwen 3 30B-A3B IQ4_XS (~16 GB weights, 3B active) on an RTX 3060 12 GB with 32 GB DDR4:

- ~10 GB of experts spill to RAM; effective bandwidth blends 360 GB/s VRAM with ~25–50 GB/s DDR4 weighted by the spill share.
- Realistic steady-state decode: roughly 15–30 tok/s — brilliant versus a dense model that would not run at all, but plan for prefill (prompt processing) to be the bottleneck in long-document workflows.
- On the RTX 3090 (24 GB, 936 GB/s), the same model fits mostly or entirely in VRAM: expect multiple times that, and prefill that actually feels fast.

Rule: **MoE lets total size stop being the barrier; active size and where the experts live set your speed.**

## KV-cache quantisation, briefly

FP8/Q8 KV halves (or keeps at parity) the KV estimate above and is exposed as `q8`/`fp8` KV options in llama.cpp, vLLM, Strata and Radiance. On modern hardware (Ada/RDNA 4/Hopper/Blackwell) FP8 KV is nearly free; on Pascal/Volta/Ampere-sm_86 it falls back to dequantised kernels, so measure it. Quantised KV is the first lever to pull when long context is the goal.

## What "abliterated" / uncensored models actually are

**Abliteration** is representation engineering, not fine-tuning. The published finding (Arditi et al., 2024) is that refusal behaviour in instruction-tuned LLMs is mediated by a one-dimensional "refusal direction" in the residual stream. The standard recipe:

1. Probe activations on contrastive prompt pairs (compliant request → refusal continuation vs. the same request → compliant continuation).
2. Extract the refusal direction by difference-of-means.
3. Orthogonalise (patch) the weights so activations cannot project onto that direction — the model loses the ability to steer into refusal.

The result is a checkpoint (no adapter, no extra files) that answers the same prompts a base refusal-tuned model declines. Public **`-abliterated`** builds in the wild are dominated by the `huihui-ai` repository family, and the TRACE model catalogue tracks them explicitly (`is_abliterated = 1`, hub `huihui-ai`): Qwen 3 14B, Llama 3.3 70B and Mistral Small 24B abliterated variants all sit in the matrix beside their standard twins.

### The trade-offs, honestly

- Refusal-direction ablation is a blunt instrument: removing one direction perturbs the geometry around it. Expect measurable drift in formatting reliability, instruction-following edge cases, and "personality" calibration even when task scores barely move.
- Hallucination and sycophancy can increase on some task mixes; the model never says "no", so it also never says "I don't know" as reliably.
- Heavily-ablated builds ("abliterated + re-DPO" variants) recover much of the lost coherence — some maintainers ship both, so check which lineage a file follows.
- Quantising an abliterated checkpoint compounds drift: quantise **the abliterated checkpoint** (never assume a quant of the standard model inherits the ablation, or vice versa), and prefer imatrix builds whose calibration set matches the ablated behaviour.
- Legally and ethically, the model's licence still applies after ablation. Abliteration changes behaviour, not permission.

### Where to find verified builds

- **huihui-ai** on the Hub is the canonical source for the `-abliterated` naming convention, usually publishing both safetensors and GGUF conversions with the ablation applied.
- **unsloth / bartowski / mlabonne** republish requantisations — check the model card's *base model* line to confirm whether the base was standard or abliterated.
- **TRACE Ask TRACE** accepts `includeAbliterated` / `onlyAbliterated` filters against the catalogue, and every abliterated row carries its hub and licence fields, so you can verify provenance before downloading.
- Verify: base-model lineage in the model card, file sizes/hashes against the repository listing, and the presence of the ablation note in `config.json`/model card rather than a filename alone.

## A practical choosing procedure

1. Write down usable VRAM, host RAM, and bandwidth.
2. Look up `total_params_b`, `active_params_b`, and max context for your candidate model family.
3. Compute weights at **two** quant levels (e.g. Q4_K_M and IQ4_XS) and KV at your target context with Q8 KV.
4. If weights+KV fit with ≥15% headroom → run it. If only the smaller quant fits → check for IQ4_XS/IQ3_S imatrix builds. If MoE and the spill fits in available RAM → configure tiered offload (llama.cpp `--cpu-moe`/`-ot`, or Strata `expert_tiered`).
5. Benchmark your own five hardest task examples at both quants. Personal task mix beats every headline benchmark.
6. Only after step 5, decide whether an abliterated twin is appropriate for your use case and licence position.

## Common errors

### "It fitted on paper but OOMed at runtime"

You forgot activation buffers, CUDA graphs, multi-sequence KV, or the 0.5 GB runtime reserve. Reduce context first, then KV quant, then weights.

### "The IQ2 build is terrible"

Sub-3-bit without careful imatrix calibration is lossy in exactly the ways that matter for tool use. Use reputable calibration'd repacks or stay at IQ3_S and above.

### "The abliterated model behaves oddly even at Q8_0"

Expected family behaviour: ablation drift is a property of the checkpoint, not the quant. Try the re-aligned variant of the same family.

## How to undo or remove it

Quant choices are per-file: delete the quantised file you no longer want. Abliterated checkpoints are ordinary files — deletion removes them completely; nothing is installed into the model at runtime.

## What to do next

- Match your quant to your hardware generation in `12-new-software-on-old-hardware-gpu-guide.md`.
- Wire the chosen build into a configured server with `13-setting-up-strata-and-radiance.md`.
- Compare engines with `10-inference-engines-llamacpp-radiance-strata-basalt.md`.

## Sources

- [Hugging Face GGUF documentation](https://huggingface.co/docs/hub/gguf) — container layout and quant type registry.
- [llama.cpp quantisation documentation](https://github.com/ggml-org/llama.cpp/blob/master/docs/quantization.md) — K-quant/I-quant families and per-type bpw guidance.
- [Unsloth documentation](https://docs.unsloth.ai/) — imatrix requantisation workflow (unsloth is the hub for the IQ4_XS/IQ3_S/IQ8R builds in the TRACE catalogue).
- [huihui-ai](https://huggingface.co/huihui-ai) — the canonical `-abliterated` build family tracked by the catalogue.
- [Arditi et al., 2024 — Refusal in Language Models Is Mediated by a Single Direction](https://arxiv.org/abs/2406.11717) — the refusal-direction ablation method abliteration is built on.
- [vLLM quantization documentation](https://docs.vllm.ai/) — FP8/MXFP4/NVFP4/INT/ GPTQ/AWQ support matrix.
- [NVIDIA developer blog](https://developer.nvidia.com/blog/) — FP8/NVFP4 format explanations and hardware acceleration requirements.
- TRACE engram matrix (`db/migration-0083`, `local/acquisition/engram-seed.json`) and `src/lib/server/hardware-estimator.ts` — catalogue bpw/MoE fields, the KV heuristic, and the measured QAT/GGUF decode rows cited above.
