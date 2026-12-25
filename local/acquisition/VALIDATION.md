# LOCAL-INGEST-P0 validation record

Validated locally on Windows, 25 October 2026, using Node 24.12.0 and the repository's existing tsx/TypeScript dependencies. No deployment or cloud database connection was used.

## Git and architecture identities

- Original shared checkout: clean `codex/trace-v1-scheduler-lease-0072`, `a321156a2e085b5d9570e671bc2aa6d54f79d7ec`.
- Local `main` initially pointed to `9cbad4f0d54badb3e003900fc3fe5d78ad7fee03`; it was not used as the base.
- Accepted `origin/main`, fetched and verified both at start and after the updated handoff: `5cb64afb17e61cd3747147076ad13b1337a8ae85`.
- Dedicated branch: `codex/trace-local-ingest-p0`, based directly on accepted main.
- Dedicated worktree: `D:\Users\fleur\The Trace Manifest\.worktrees\trace-local-ingest-p0`.
- Architecture read first at PR #6 `90301bb600168782d9b3010d5f7180c816b44a83`, then reconciled with the owner's R3 handoff at `3d844d04e6cbf3592f7018f90972a4ad8376c220`. The PR's documentation was read, never edited.
- All added implementation, fixture, example and documentation files are under `local/acquisition/`. Shared Worker, website, `src/ai`, Cloudflare configuration, root package manifests and `db/` files are unchanged.

The implementation commit is the commit containing this record; `git log -1 --format=fuller` on the dedicated branch reports its identity without embedding a self-referential commit hash in this file.

## Recorded inputs and example results

`fixtures/recorded.json` contains **21 actual public-source snapshots**, recorded on 2026-10-25:

- Three releases each from llama.cpp, vLLM, Ollama, LiteLLM and Transformers, with release tag resolution including annotated tags.
- Pinned HF model metadata and file trees from both approved model repositories.
- Pinned Qwen model config.
- Parsed `unsloth/Qwen3.5-9B-GGUF` `Qwen3.5-9B-Q4_K_M.gguf` header at revision `3885219b6810b007914f3a7950a8d1b469d598a5`.

The GGUF file is **5,680,522,464 bytes**. Range reads received at most 16 MiB; its parsed complete header ends at byte **10,968,288**, covering 427 tensors, 30 retained scalar facts and six array/template digest records. Full weights were not downloaded. No tokenizer arrays or template bodies are retained. Header SHA-256:

```text
c2515f5348a9a29303199c28105682892c490aff4b8e26cebb062b1caed8a2e1
```

The checked-in fixture package is `examples/TRACE-KNOW-20261025-0001/`. A run with `--mock-model` yielded:

| Measure | Result |
|---|---:|
| Verified source snapshots | 21 |
| Newly actionable candidates | 1,470 |
| Deterministic candidates | 1,440 |
| Model candidates, from the mock | 30 |
| Change bullets after template filtering | 390 |
| Deterministic grammar matches | 164 (42.05%) |
| Deferred unmatched bullets | 196 |
| Failed sources / documents | 0 / 0 |
| Simulated model starts | 30, exactly the task cap |
| Simulated settled cost | US$0.003690 |
| Actual paid inference spend | **US$0.00** |

The grammar coverage is measured on these recent releases, not on the historical Production corpus. 436 template/contributor/download bullets were excluded from the initial naive list of 826; unrecognised prose is not silently promoted to a fact. All model labels in the example are mock proposals; only the schema/span/ledger mechanics are evaluated.

## Reproducibility evidence

Two consecutive CLI runs against the delivery catalogue and the recorded fixtures returned:

```text
first:  added_candidates=1470, model_mapped=30
second: added_candidates=0,    model_mapped=30 (stored replay; no new requests)
```

Both returned `TRACE-KNOW-20261025-0001`. The second run preserves every original package byte and the ledger still has only 30 provider attempts. `model_mapped` counts accepted/replayed mappings, not fresh calls.

R3 layer-1 payload digest (canonical `extraction.json`, excluding its trailing newline):

```text
1e82ec69214388058c3060e34b3576c81e2b860a4832799b78549b66cca7c4aa
```

Additional checked-in package hashes:

| Content | SHA-256 |
|---|---|
| `deterministic.jsonl` | `d1bc4fa69d8dd2d61b4b57f442bd66aa8dd49f22ec8e9b5c06a58403d80db7c5` |
| `items.jsonl` | `cb52b1ec03f61d3dea9f76203d8b70119dff23d920d36a1a24c4843bdc7f250b` |
| `sources.jsonl` | `254e47833bc955df431566be9ffe6cd6f209b5f7bb34b08524f8b149634fee77` |
| Full actionable/replay content digest | `fbc00d458cc44f65411e76be4170209f1635ed9a462b40e328041524293c1b4a` |

`checksums.sha256` covers all nine other package files, including the manifest. `npm.cmd run verify -- --package examples/TRACE-KNOW-20261025-0001` independently checks those hashes, source identities, candidate uniqueness, exact locators and stored response consistency.

Local Git attributes fix LF line endings so Windows `core.autocrlf` cannot invalidate package checksums. The staged example was materialized through `git checkout-index` into an ignored local directory and independently verified there.

Tests also prove byte-identical deterministic output in independent databases with different envelopes, idempotent staged-file reconstruction, zero new items on unchanged inputs, explicit incremental updates, stable response-independent model keys, rejected-key suppression, held parser/prompt/normalisation changes, and explicit supersede proposals. A resumed model-only package retains the same deterministic snapshot and contains only the newly actionable model item.

## Tests and checks

From `local/acquisition/`:

```powershell
npm.cmd test
npm.cmd run typecheck
npm.cmd run verify -- --package examples/TRACE-KNOW-20261025-0001
```

The suite covers deterministic reproduction, no-change/incremental processing, source identities, conditional requests including 304 pagination metadata, HTTP rate/concurrency/byte/timeout limits, redirect credential isolation, ignored range responses, bounded malformed GGUF inputs, exact span/alias validation, malformed JSON, thinking mode, one attempt/no fallback, daily and lifetime caps, UTC ISO weeks and rollover, stale pricing, crash recovery, corrupt response replay, schema version suppression, rejected items and staged package recovery.

Final results: **59 tests passed, 0 failed, 0 skipped** (about 20 seconds); the isolated TypeScript check and the checked-in example package verification both passed. All fixture tests replace global fetch with a rejection and require no API keys.

The same ownership/reservation/one-attempt/settlement contract runs against local governance and the existing `DurableAIGovernance` implementation using **an in-memory SQLite D1 emulator only**. No remote database is contacted, and there is no live D1 binding.

From the repository root, the existing `tests/source-identity-v2.test.ts` passed: `normalized_content_v3 identity, reference drift, plan, authority, and v1/v2 preservation tests passed`. Full Astro/site/build/deployment testing is outside this local-only change; no site or Worker code changed.

## Security and resource evidence

- Static runtime import checks reject legacy Worker ingestion modules, routes, deployment clients and environment-secret reads. Outbound URL tests reject Cloudflare hosts, loopback, arbitrary repositories, credential-bearing URLs, unexpected ports and complete weight-file routes.
- Only the seven approved repos are allowed. HF continuation links cannot switch source/revision. Redirects are checked before transmission; credentials are not forwarded to CDNs.
- Requests use GET only, with zero automatic retries, a 15-second deadline, concurrency one, persistent per-host rate accounting, at most 120 requests / 64 MiB per run and 1 MiB metadata bodies. Headers use non-overlapping bounded ranges and reject HTTP 200 instead of 206.
- The real HF capture completed with 18 transport requests and 16,895,030 received bytes. This was read-only public acquisition; no inference call was involved. Additional development captures and a hostname-only redirect diagnostic were also public/read-only.
- Parser tests force an incomplete oversized header through exactly five non-overlapping ranges totalling 16 MiB, then reject it without caching partial facts.
- The delivery fixture run measured 2,122 ms for processing before package writing and peak RSS **98,594,816 bytes (about 94 MiB)**. The unchanged replay measured 1,597 ms and 76,222,464 bytes peak RSS. These are measurements on the available PC, not forecasts for every machine.
- The example package is **4,102,497 bytes** across ten files. No GPU, local language model or native addon is loaded. The SQLite catalogue and caches remain local; only parsed GGUF metadata/digests are retained.
- Live DeepSeek is compile-time disabled before credential acquisition or network access. Tests prove that even a supplied credential callback is never invoked. Mock budget reservations are durable and fail closed at US$0.05/day and **US$0.25 P0 lifetime**, including outstanding/uncertain reservations. A later week does not reset the P0 counter.

Production, Preview, Cron, scheduler 0072, governance/admission policy and PR #6 remain untouched. No cloud import, deployment, story publication, push or new PR was performed. STOP-BURN remains active.

The remaining limits and the separately authorized live-trial sequence are documented in `README.md`.
