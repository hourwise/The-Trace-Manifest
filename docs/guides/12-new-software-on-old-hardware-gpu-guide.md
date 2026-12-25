---
title: "New software on old hardware — running modern local AI on Pascal, Volta, Vega, RDNA 2, Ampere and Ada GPUs"
category: local-ai
difficulty: advanced
verification_status: documentation-reviewed
author_name: "TRACE Editorial"
canonical_question: "Can I run modern local AI software on older GPUs such as the Tesla P40, V100, Radeon VII or RTX 3090?"
section: ai-agents
knowledge_type: how_to
evidence_status: strongly_supported
topics:
  - gpu-hardware
  - local-inference
tested_os:
  - Ubuntu 22.04 LTS
  - Ubuntu 24.04 LTS
tested_versions:
  llama.cpp: "master as of 2026-12-22"
  CUDA: "12.4–12.8 pinned for Pascal/Volta"
  Mesa: "24.x+ RADV"
  ROCm: "6.x (gfx1201 supported, gfx906 dropped)"
estimated_cost: "Used Tesla P40 ~£100–150/GPU; rest is your existing hardware; electricity applies"
destructive_steps: false
network_exposure: false
credentials_required: false
root_required: true
downloads_executable: true
last_verified: 2026-12-22
review_due: 2027-03-22
sources:
  - name: "llama.cpp build documentation"
    url: "https://github.com/ggml-org/llama.cpp/blob/master/docs/build.md"
    relationship: instruction-source
  - name: "CUDA toolkit release notes and support policy"
    url: "https://docs.nvidia.com/cuda/cuda-toolkit-release-notes/"
    relationship: compatibility-source
  - name: "NVIDIA CUDA GPUs end-of-support policy"
    url: "https://docs.nvidia.com/deploy/cuda-support-policy/"
    relationship: compatibility-source
  - name: "NVIDIA Tesla P40 user guide"
    url: "https://images.nvidia.com/content/tesla/pdf/NVIDIA-Tesla-P40-User-Guide.pdf"
    relationship: compatibility-source
  - name: "ROCm on Linux compatibility reference"
    url: "https://rocm.docs.amd.com/projects/install-on-linux/en/latest/reference/compatibility.html"
    relationship: compatibility-source
  - name: "Mesa 3D documentation (RADV Vulkan driver)"
    url: "https://docs.mesa3d.org/"
    relationship: instruction-source
  - name: "vLLM supported hardware"
    url: "https://docs.vllm.ai/"
    relationship: compatibility-source
---

# New software on old hardware — running modern local AI on Pascal, Volta, Vega, RDNA 2, Ampere and Ada GPUs

**Status:** Draft — not published or indexed.

## What you will achieve

You will get modern quantised local models running on GPUs that "current" installers have given up on: Tesla P40/P100, V100 and CMP 100HX mining cards, Radeon VII/MI50, RX 6800 XT, RTX 3060/3090, RTX 4060 Ti 16 GB/4090, and the Radeon AI PRO R9700 — with the toolchains pinned, the BIOS toggles set, the power and cooling facts checked, and realistic tokens-per-second expectations.

## Who this is for

Homelab operators and budget-workstation builders on Linux (Ubuntu 22.04/24.04). It covers second-hand datacenter cards (the cheapest GB-of-VRAM ever sold) and slightly-old consumer cards. It does **not** cover datacenter warranty, rack mounting, or Windows GPU-passthrough edge cases. Commands that need root are marked. Used-card safety checks are part of the guide, because that is where these builds actually die.

## Requirements and expected cost

- A desktop/server with working PCIe slots (x16 electrically preferred; see the CMP 100HX rule below).
- For Tesla P40/P100: a motherboard BIOS with **Above 4G Decoding**, a way to cool a passively-cooled card, and (P40) an **8-pin EPS wiring solution** — see Step 2, it is the one genuinely dangerous part of this guide.
- Software: llama.cpp (source build), pinned CUDA 12.4–12.8 for Pascal/Volta, current Mesa for the Vulkan path, ROCm 6.x only where your GPU is still supported.
- Cost: P40s sell cheap second-hand; total extra cost for a two-P40 rig is typically dominated by cooling and power adaptors, not the cards.

## Tested environment and version scope

Documentation-reviewed against llama.cpp master (2026-12-22), CUDA 12.x-era support matrices, ROCm 6.x compatibility lists, and Mesa/RADV as shipped by Ubuntu 24.04. NVIDIA removed Pascal/Volta targets in the CUDA 13 toolkit line — CUDA 12.4–12.8 remains the working pin. ROCm dropped first-class `gfx906` builds in the 6.x line. Expect these walls to get higher; the architecture of the workaround (pin the toolchain, or change backend) does not change.

## Before you begin

Answer these before buying or booting anything:

1. Which architecture do you actually have? `lspci -d 10de: -nn` / `lspci -d 1002: -nn` gives the device IDs; the TRACE catalogue keys on `sm_60/sm_61/sm_70/sm_86/sm_89/gfx906/gfx1030/gfx1201`.
2. Does your BIOS expose **Above 4G Decoding**? (Mandatory for P40/P100; often also helps any large-BAR card.)
3. How will a **passively cooled** Tesla shed heat?
4. Is your host's PCIe generation at least 3.0 ×16? (Matters enormously for the CMP 100HX rule.)

```bash
# OS: Ubuntu 22.04/24.04; Shell: bash; Directory: any
# Admin: not required; Writes/deletes: none; Ports: none; Downloads: no; Variables: none
lspci -nn | grep -Ei 'vga|3d|display'
nvidia-smi --query-gpu=name,compute_cap,memory.total --format=csv 2>/dev/null || true
```

## Why "new" stoped working on "old"

Two separate walls, easily confused:

- **The CUDA wall:** the CUDA 13 toolchain removed the older `sm_*` targets; Maxwell/Pascal/Volta support ended in the CUDA 12.x line. Engines built against CUDA 13 simply will not compile a kernel for `sm_61`. Fix: pin CUDA 12.x, or leave CUDA entirely (Vulkan).
- **The ROCm wall:** AMD's official `gfx906` (Vega 20) builds were dropped in the ROCm 6.x era; `gfx1030` support is partial. Fix: run the **Vulkan backend via Mesa RADV** on Linux — a first-class llama.cpp target that does not care what ROCm thinks of your GPU.

vLLM and most modern servers sit behind the same walls, so "the engine doesn't support my GPU" usually means "the toolchain behind the engine dropped it."

## Step 1: Pascal — Tesla P40 (sm_61) and P100 (sm_60)

The P40 (24 GB GDDR5, ~250 GB/s) is the cheapest 24 GB of VRAM in existence; the P100 (16 GB HBM2, ~720 GB/s, fast FP16) is the quality pick. Both are end-of-support for CUDA 13 — **pin CUDA 12.4–12.8** and build llama.cpp with the matching architectures:

```bash
# OS: Ubuntu 24.04; Shell: bash; Directory: ~/src/llama.cpp
# Admin: required for apt installs of the pinned toolkit; Writes/deletes: builds locally
# Ports: none; Downloads: compiler toolchain + source; Variables: none
git clone https://github.com/ggml-org/llama.cpp && cd llama.cpp
cmake -B build -DGGML_CUDA=ON -DCMAKE_CUDA_ARCHITECTURES="60;61"
cmake --build build -j"$(nproc)"
```

Expected: `build/bin/llama-server` links against the CUDA 12 runtime you installed.

**The P40's FP16 trap:** GP102-class cards (P40) have FP16 crippled to a fraction of FP32; P100 (GP100) has full-speed FP16. Consequences:

- On a P40, **prompt processing (prefill) is the bottleneck** — expect a few tens of tok/s prefill even though decode off the 250 GB/s is tolerable. The TRACE estimator models Pascal at ~0.16× of prefill-ceiling and ~0.52× of the decode ceiling; that is the card, not your config. Run FP32/FP16-stored quants or `q8_0` with FP32 compute, keep prompts modest, and consider `--flash-attn 0` experiments if FP16 paths misbehave.
- On a P100, prefill is fine; you are bandwidth-limited at ~720 GB/s and VRAM-limited at 16 GB.

Multi-P40 rigs (2×24 GB) with tensor split are a legitimate 48 GB budget plan; expect ~double the decode but each card still prefills slowly.

## Step 2: Physical Tesla reality — cooling, Above 4G Decoding, and EPS power

This step is mandatory for P40/P100 in a desktop and is the difference between a project and a fire.

1. **BIOS: enable Above 4G Decoding** (and disable CSM if the board requires it forResizable BAR mapping). Without it the card is not mapped at all and the server will not see a usable BAR.
2. **Cooling:** P40/P100 are passively cooled for server ducting. In a desktop they will thermal-throttle in minutes. Fit a ducted blower shroud with a PWM fan on the card's blower inlet, or a ducted chassis fan arrangement that pushes real static pressure through the heatsink. `nvidia-smi -q -d TEMPERATURE,PERFORMANCE` under load must show clocks holding.
3. **P40 power is 8-pin EPS — the CPU connector, not PCIe.** The card's socket is EPS12S-style. Use a *correctly wired* 12V HP/PCIe-to-EPS adaptor from a known vendor, or a purpose-made cable. A naive "same shape fits" adapter with PCIe pinout **will miswire sense pins and can destroy the card or worse.** If you cannot identify a vendor-correct part, stop here and use a different card.
4. Set `nvidia-smi -pl 180` to cap P40 board power if your PSU and cooling are marginal (verify current max power limit).

```bash
# OS: Linux; Shell: bash; inspection under load
# Admin: required for nvidia-smi -pl; Writes: runtime power limit only (not persistent across reboot)
nvidia-smi -pl 180
watch -n2 nvidia-smi --query-gpu=temperature.gpu,clocks.sm,power.draw --format=csv
```

## Step 3: Volta — V100 and the CMP 100HX mining card

The V100 (16/32 GB HBM2, 720–900 GB/s, tensor cores) remains a superb card. Same CUDA pin as Pascal: build with `-DCMAKE_CUDA_ARCHITECTURES="70"`; modern engines still support Volta under CUDA 12.x, and prefill is respectable (Volta's estimator factor ~0.30 still beats Pascal's crippled FP16).

**CMP 100HX rule (no RAM offload):** the CMP 100HX mining processor is a Volta-class (`sm_70`) part whose PCIe link is crippled to **PCIe 1.1 ×4 (≈1 GB/s)**. Therefore:

- Model **load** is slow (minutes for large files) but one-time.
- **Never** use host-RAM offload, mmap streaming, or layer spilling with any model whose working set exceeds VRAM — every spill crosses a ~1 GB/s link. Keep the entire working set (weights + KV) inside the card's VRAM at all times; size your quant for the card, not for your RAM.
- `--mmap` is fine (load once), `--cpu-moe`/`-ot` CPU expert offload is not.
- Expect CUDA 12.x support only; some consumer-toolkit builds treat mining parts as unsupported — llama.cpp's explicit arch build sidesteps most of that.

## Step 4: AMD Vega 20 (`gfx906`) — Radeon VII / MI50 via Vulkan

Radeon VII (16 GB HBM2, ~1 TB/s) and MI50 (32 GB HBM2) have excellent hardware and a dying official software path: ROCm 6.x no longer ships `gfx906` targets, and `HSA_OVERRIDE_GFX_VERSION` spoofing breaks more with every release. The clean modern path is **Vulkan on Linux**:

```bash
# OS: Ubuntu 24.04; Shell: bash; Directory: ~/src/llama.cpp
# Admin: required for apt; Writes/deletes: local build; Ports: none
# Downloads: source + toolchain; Variables: none
sudo apt install mesa-vulkan-drivers vulkan-tools libvulkan-dev
vulkaninfo --summary          # expect RADV (Vega 20 / gfx906) in the device list
cmake -B build -DGGML_VULKAN=ON
cmake --build build -j"$(nproc)"
```

Run exactly like the CUDA path (`build/bin/llama-server -m model.gguf --n-gpu-layers 99 ...`). RADV handles FP16 on Vega well; keep KV in fp16 first, then test q8 KV. The RX 6800 XT (`gfx1030`, 16 GB) takes the identical Vulkan path with even fewer caveats — ROCm 6.x lists RDNA 2 only partially, so Vulkan is the "it just works" choice there too.

## Step 5: Ampere + DDR4 — MoE expert offload on RTX 3060 12 GB / RTX 3090

Ampere (`sm_86`) never left support — the modern trick on these cards is **MoE expert offload to cheap DDR4**, which turns "model too big" into "model a bit slower":

- **llama.cpp:** `--cpu-moe` keeps *all* expert FFN weights on CPU; `--n-cpu-moe N` keeps only the first N layers' experts on CPU; the surgical form is `-ot ".ffn_.*_exps.=CPU"`. Attention + shared expert stay on GPU.
- **Strata:** `expert_tiered` does the same as a policy — see guide 13.

Sizing example (matches the numbers in guide 11): Qwen 3 30B-A3B at IQ4_XS (~16 GB weights, 3B active) on a 12 GB RTX 3060 with 32 GB DDR4:

```bash
# OS: Linux; Shell: bash; Directory: wherever the model lives
# Admin: not required; Writes: none; Ports: loopback only unless you change --host
# Downloads: no; Variables: replace MODEL
build/bin/llama-server -m MODEL \
  --n-gpu-layers 99 --cpu-moe \
  -c 8192 --flash-attn 1 --host 127.0.0.1 --port 8080
```

Realistic expectations on dual-channel DDR4-3200 (~51 GB/s): **~15–30 tok/s decode** for an A3B-class model, with prefill noticeably slower (CPU+GPU split). On a 3090 (24 GB, 936 GB/s) the same file mostly fits in VRAM: decode commonly lands in the 40–70 tok/s band and prefill feels modern again. Do not offload experts of *dense* models — dense offload crosses the PCIe/DDR path for every token and crawls; MoE is what makes the trick pay.

## Step 6: Ada (sm_89) and RDNA 4 (gfx1201) — the FP8-native tier

The RTX 4060 Ti 16 GB and RTX 4090 (Ada, `sm_89`) have native FP8 tensor paths; FP8 weights and FP8 KV are first-class in vLLM/Strata/Radiance on these cards. NVFP4, however, decodes in hardware only on Blackwell — on Ada it is an emulated, memory-only win. The TRACE matrix measures Gemma 4 12B QAT at 33 tok/s on the 4060 Ti 16 GB and a completed Strata 0.1.73 run (Qwen 3.8 Flash Next) on the same card.

The AMD side of the same tier is the **Radeon AI PRO R9700 (`gfx1201`, 32 GB, ~600 GB/s)**: current ROCm 6.x targets, FP8-capable compute, and the verified home of Radiance: **107 tok/s on Qwen 3.8 Flash Next IQ3_S** and **73–95 tok/s with NemoChonk 95B-A7B IQ8R at 262K context**. If you are buying a used-plus-new hybrid box today, R9700 + Radiance (guide 13) is the documented AMD path.

## Verify success

| Command | Expected result | Safety record |
| --- | --- | --- |
| `nvidia-smi --query-gpu=name,compute_cap --format=csv` | your pinned arch appears | Linux; inspection only. |
| `vulkaninfo --summary` | RADV device listed for gfx906/gfx1030 | Linux; inspection only. |
| `build/bin/llama-cli -m tiny.gguf -p "hi" -n 8 --n-gpu-layers 99` | offloaded-layer count > 0, sensible tokens | Linux; loopback; inspection of tiny file. |
| `watch -n2 nvidia-smi --query-gpu=temperature.gpu,clocks.sm --format=csv` under load | clocks stable near boost, temps < ~85 °C | Linux; inspection only. |
| `curl -s http://127.0.0.1:8080/v1/models` | your model listed | loopback only. |

## Common errors

### `unsupported gpu architecture 'compute_61'` (or 60/70)

Your CMake picked a CUDA 13 toolkit. Install CUDA 12.4–12.8 and reconfigure; verify with `nvcc --version` before rebuilding.

### GPU missing entirely on Tesla cards

Above 4G Decoding off, or (P40) wrong EPS power wiring with no sense lines. Check BIOS first, then the adaptor part number.

### `Error: no compatible Vulkan device found`

Mesa RADV not installed or running as root inside a container without `/dev/dri`. Install `mesa-vulkan-drivers`, retest as your desktop user, and confirm with `vulkaninfo --summary`.

### ROCm says `no compatible GPUs were discovered` on Radeon VII

That is the gfx906 drop talking. Switch to the Vulkan build (Step 4) instead of fighting version spoofing.

### Model loads then everything crawls to ~1 tok/s

You are paging across PCIe 1.1 (CMP 100HX) or CPU-offloading a dense model. Re-fit to a smaller quant that keeps the working set on-card, or move to MoE with intentional expert offload.

## How to undo or remove it

Uninstall the pinned CUDA/ROCm toolkit through your package manager, delete the local build directory, and remove any BIOS Above-4G change if the card is retired. The model files and build directory are self-contained. Keep a note of every pin (CUDA version, CMake arch, driver) — you will need it on the next rebuild.

## What to do next

- Choose quants and offload budgets with `11-gguf-quantisation-and-abliterated-models.md`.
- For the two modern catalogue-backed servers, follow `13-setting-up-strata-and-radiance.md`.
- Compare engines at `10-inference-engines-llamacpp-radiance-strata-basalt.md`.

## Sources

- [llama.cpp build documentation](https://github.com/ggml-org/llama.cpp/blob/master/docs/build.md) — CUDA arch pinning and Vulkan/Metal build flags.
- [CUDA toolkit release notes](https://docs.nvidia.com/cuda/cuda-toolkit-release-notes/) and [CUDA support policy](https://docs.nvidia.com/deploy/cuda-support-policy/) — which generations left support and when.
- [NVIDIA Tesla P40 user guide (PDF)](https://images.nvidia.com/content/tesla/pdf/NVIDIA-Tesla-P40-User-Guide.pdf) — cooling and power requirements for passive cards in non-server chassis.
- [ROCm compatibility reference](https://rocm.docs.amd.com/projects/install-on-linux/en/latest/reference/compatibility.html) — current gfx support tiers, including dropped gfx906 and supported gfx1201.
- [Mesa documentation](https://docs.mesa3d.org/) — RADV Vulkan driver for Linux AMD GPUs.
- TRACE engram matrix (`db/migration-0083`) — hardware profiles (P40/P100/V100/3060/3090/4060 Ti/R9700), FP8/CUDA-13 support flags, and the measured R9700 Radiance rows cited above.
