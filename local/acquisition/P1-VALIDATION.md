# TRACE LOCAL-INGEST-P1 validation and handoff

Validation date: 25 October 2026. Verdict: **LOCAL_INGEST_P1_PARTIALLY_OPERATIONAL**.

The deterministic daily collector, local catalogue, resumable GitHub history batch, reproducible packages and opt-in scheduler setup work on the existing Windows PC. This is the earliest tested operational slice. Historical model coverage, additional source mechanisms and real model-assisted quality evaluation remain incomplete. Scheduling is not enabled; paid inference is not approved or executed.

## A. Starting repository identities

| Identity | Verified value |
|---|---|
| Accepted main | `5cb64afb17e61cd3747147076ad13b1337a8ae85` |
| P0 branch / parent | `codex/trace-local-ingest-p0` / `caecd44a8bc9f8ef4360a903d77239f20c8bc1fc` |
| R3 design reference | `3d844d04e6cbf3592f7018f90972a4ad8376c220` |
| Frozen scheduler | `a321156a2e085b5d9570e671bc2aa6d54f79d7ec` |
| P1 branch | `codex/trace-local-ingest-p1-operational` |
| P1 source worktree | `D:\Users\fleur\The Trace Manifest\.worktrees\trace-local-ingest-p1-operational` |

P1 was created from the exact P0 commit. The original checkout was not switched, reset or edited. No PR, push, merge or deployment was performed. The P1 commit is available with `git log -1 --format=fuller` in this worktree and is reported in the handoff message; a commit cannot embed its own hash.

## B. Independent P0 validation

All original **59 offline tests passed before extension**. Isolated TypeScript validation passed. The unchanged example contains 21 snapshots, seven sources and 1,470 candidates; its deterministic payload digest independently verified as:

`1e82ec69214388058c3060e34b3576c81e2b860a4832799b78549b66cca7c4aa`

The original fixture package remains unchanged in Git. P0 request, budget, identity, replay, suppression and bounded GGUF tests still pass in the final 108-test suite.

## C. Candidate-volume findings and corrections

| P0 category | Candidates | Treatment |
|---|---:|---|
| A: structured catalogue metadata | 1,276 | Aggregate fields into source-bound catalogue records; no individual editorial task per filename, size or hash |
| B: capability/compatibility statements | 38 | Evidence-review bundles; unverified |
| C: performance/quality statements | 15 | Separate evidence-review bundles; unverified |
| D: unresolved information | 141 | Retain source statements and triage explicitly |

A includes **1,124 artefact/file fields** and 152 other structured fields. P0 kinds were release_asset 930, release_change 194, artefact_file 194, runtime_release 90, artefact_header 30, model_config 13, model_card_metadata 11 and model_release 8. These are source slots, not 1,470 independently useful semantic facts.

There are 85 repeated `(type,field,value)` pairs. This is a useful redundancy diagnostic, not evidence that different artefacts are interchangeable. The 21 snapshots represent 15 runtime release documents and two HF repository-revision groups, with separate tree/config/header representations. P1 does not collapse distinct releases, checkpoints or community artefacts into a current family row.

Reprojecting the same recording produces **249 catalogue records, 10 B/C review bundles and 15 D unresolved bundles**: 274 groups rather than 1,470 individual review items. Routing classifications are conservative extraction heuristics, not independent truth or editorial acceptance. Exact semantic uniqueness and usefulness still require review.

The deterministic P0 grammar left 226 bullets unmatched. Thirty received mock model mappings, leaving the reported 196 deferred bullets. P1 does not promote mock labels into knowledge. It retains original statement text and locators, including unresolved bullets. Mixed prose outside bullet extraction can still be missed as individual claims; complete source bodies remain available for explicit re-extraction.

P1 fixes a busy-source risk: incremental polling seeks the previous cursor across at most two pages and records an explicit coverage gap if it cannot reach it. Release-note corrections change source hashes even at the same tag. Parser-version changes require explicit re-extraction; existing rejected P0 identities remain suppressed. Supersession references prior local versions. Ordinary metadata does not create thousands of editorial tasks.

## D. Implemented operational pipeline

The CLI loads the reviewed registry, checks D: capacity, obtains a root lock, recovers interrupted receipts, reads checkpoints, performs bounded conditional public retrieval, saves immutable snapshots, suppresses unchanged source versions, extracts deterministic records, updates local SQLite/FTS5, stages and verifies numbered packages, and writes JSON/HTML summaries and logs.

Default daily sources are Ollama releases, Qwen/Qwen3.5-9B metadata and Unsloth/Qwen3.5-9B-GGUF metadata. CPU-only deterministic collection needs no model or GPU. Network errors/rate limits produce observable partial outcomes without provider or cloud fallback. Workload quotas and checkpoints are durable.

## E. Model-purpose taxonomy

The extensible multi-label taxonomy separates input/output modalities, capabilities, intended purpose and demonstrated suitability. It covers general text, reasoning, coding, agents/tool use, creative writing, vision/OCR, image generation/editing, video, ASR, TTS, conversational voice, music/audio, embeddings, retrieval/reranking, scientific, spatial/3D, robotics and multimodal tasks.

Publisher pipeline tags are `publisher_stated_unverified`, with original source pointers. They do not establish useful coding performance, hardware suitability or independently verified capability. No demonstrated-suitability labels are inferred. Synthetic readiness fixtures exercise the requested use cases; they are not presented as live historical coverage or model recommendations.

## F. Historical coverage and backfill

Real bounded GitHub batch `BF-5b8160478a2346b02683` selected `github:huggingface/transformers`, window **2022-01-01 through 2025-12-31**, discovery page 50 and one capture per invocation. It captured:

| Release | Published | GitHub release id | Resolved commit |
|---|---|---:|---|
| v4.35.0 | 2023-11-02T17:00:05Z | 127680127 | `f1185a4a73a03d238afce1b40456588d22520dd2` |
| v4.34.1 | 2023-10-18T21:15:29Z | 125636016 | `acc394c4f5e1283c19783581790b3dc3105a3697` |

The second invocation resumed the frozen discovery page at offset 1, without another listing request; durable progress is page 50, offset 2. The two batches used **five HTTP requests / 65,001 bytes** in total. Recorded regression fixtures reproduce both releases offline.

The coverage ledger stores source, publisher, optional family/release, dates, category, discovery mechanism, stages, status and last position. Unknown family stays unknown. The requested interval is **partial**, not completed by these two records. The initial first-item stage-count reporting bug was corrected; its local coverage receipt was reconciled from immutable captured/validated records, without changing source snapshots or package bytes.

GitHub page changes, missing tags, unavailable sources and HF current-metadata/history distinctions are explicit. The code supports pause/resume and bounded capture/page limits. Historical corrections can be rechecked deliberately. HF commit-history, tag-only histories, archived documents, withdrawal/rename sweeps and pre-2022 foundation coverage remain future work. Nightly collection never launches archive catch-up.

## G. Quantisation catalogue

The live catalogue has **44 HF artefacts**, of which **21 have quantisation labels**. Exact repository/file identities, declared base relationships, creators, sizes/hashes where supplied and provenance are retained. Quantisation parsing accommodates GGUF Q/IQ families and common GPTQ/AWQ/EXL2/FP16/BF16/FP8/FP4 variants. Filename hints remain distinct from bounded GGUF header declarations.

Weight-format support, architecture support and verified execution compatibility are separate fields. They remain unknown unless source evidence establishes them. No real model weights or live GGUF headers were downloaded in this trial; original bounded GGUF fixtures/tests remain. Memory/context recommendations and runtime support matrices are not inferred from filenames.

## H. Inference-engine catalogue

Runtime releases/assets, versioned compatibility statements, original release notes, source locators and supersession are represented. The real catalogue has five runtime releases: three Ollama and two historical Transformers releases. Fifty-one runtime assets are separate from HF model artefacts.

The official identities investigated for llama.cpp, Ollama, vLLM, LM Studio, SGLang, ExLlamaV2/V3, MLX LM, NInfer and candidate Strata are documented in [the provider/source review](P1-PROVIDER-REVIEW.md). New sources remain disabled pending route/identity review. Repository existence is not proof of active maintenance, supported hardware or verified execution. A comprehensive current maintenance and compatibility survey remains open.

## I. Supported and approved registry

Registry v1 preserves the seven exact approved P0 identities: `ggml-org/llama.cpp`, `vllm-project/vllm`, `ollama/ollama`, `BerriAI/litellm`, `huggingface/transformers`, `unsloth/Qwen3.5-9B-GGUF`, `Qwen/Qwen3.5-9B`.

The original compiled HTTPS host/repository/route allow-list remains authoritative. Registry edits cannot silently enable new identities. Every definition has a purpose/category, processing/retention policy and review metadata. Additional runtime proposals are disabled; RSS/Atom, official versioned docs, research and independent evaluations are not operational adapters yet. No source permissions were broadened by the live trial.

## J. SQLite, retrieval and D: storage

Actual root: **`D:\TRACE\local-acquisition`**. Database: `state\catalogue.sqlite`; SQLite WAL/journals stay beside it. Snapshots, packages, logs, reports, model responses/checkpoints, backups, tmp, Hugging Face/model/npm caches stay beneath the root. Source code stays in the D: P1 worktree. No runtime database/archive/package was added to Git.

`TRACE_LOCAL_DATA_ROOT` is configurable and validated before TRACE writes. C:, relative, UNC, volume-root and escaping/reparse paths fail closed. TEMP/TMP/TMPDIR and applicable model/cache variables are configured by the launcher before Node starts. There is no C: fallback. Existing installed software may reside on C:.

Final storage check measured **43,972,530,176 bytes free on D:** (about 40.95 GiB), **6,991,251 managed bytes** (about 6.67 MiB), a 4 GiB managed ceiling and 8 GiB free-space reserve. These are observations, not guaranteed future capacity. Historical runs check an additional 64 MiB estimate. Storage exhaustion stops cleanly and never automatically deletes original evidence or packages.

FTS5 and structured lookup return model purposes, quantisations, source/release history, runtime-version statements and evidence locators. Human review states and uncertainty survive queries. A vector store is unnecessary for this slice. A consistent 2,621,440-byte SQLite backup was produced at `backups\catalogue-2026-10-25T15-49-14-698Z.sqlite`. The operator guide covers retention, backup and recovery. Future workstation paths/providers are configurable; DPAPI credentials must be reprovisioned for a new account/machine.

## K. Qwen3.5-9B status

The configured `http://127.0.0.1:8080/v1` endpoint was unavailable. No usable Qwen3.5-9B endpoint was established and no weights were installed. The optional adapter validates loopback URLs, exact model identity, a schema/closed taxonomy and source spans; it bounds context/output and permits one inference at a time. Stored suggestions replay without model access and remain unverified. Real quality, tokens, duration and throughput are **unmeasured**, not assumed from mock tests.

## L. Live public acquisition evidence

Before retrieval, the original approved host/routes, request/byte allocations, deterministic provider mode and lack of any cloud write path were checked. No Production credential was needed.

| Trial | Requests | Bytes | Result |
|---|---:|---:|---|
| First Ollama + Qwen daily | 9 | 155,309 | Six new snapshots, 77 grouped records, package 0001 |
| Unchanged repeat | 8 | 59,153 | Six unchanged snapshots; zero new records; same package |
| Historical capture | 3 | 63,950 | Transformers v4.35.0; package 0002 |
| Historical resume | 2 | 1,051 | Transformers v4.34.1; package 0003 |
| Unsloth metadata-only | 3 | 55,535 | Two new snapshots, 30 records; package 0004 |
| Three-source default repeat | 11 | 206,719 | Eight unchanged snapshots; zero new records; same package 0004 |
| **Total** | **36** | **541,717** | Public metadata only |

The last run completed in 2,735 ms, with 107,282,432 bytes reported process peak memory. Trial peaks were about 104 MiB. Totals include actual source HTTP hops; loopback availability probes are separate and made no inference requests. Original source bodies, durable HTTP counters and receipts are local evidence, not claims of broader internet coverage.

## M. Repeat-run and reproducibility evidence

The second two-source run and final three-source run created **zero new actionable records**. The latter suppressed eight unchanged source snapshots (100%), retaining all 113 catalogue groups: 103 metadata, five B/C evidence bundles and five unresolved bundles. Extraction failures were zero in the successful trial. Two model repository revisions are represented; these are not two independently established original model release dates.

Independent-root fixture packages have byte-identical canonical payloads. Changed notes produce source history and explicit supersession. Package interruption/rebuild preserves numbering and bytes. Tampered values fail source reproduction even when record hashes are recomputed. Governance injection, source locators, rejection suppression and replay are tested.

## N. Nightly scheduler readiness

Actual status: **`registered:false`, `enabled:false`** for `TRACE-Local-Acquisition-P1`. No scheduled task was installed. PowerShell scripts parsed successfully and the registration plan was inspected. The explicit `Register -Enable` path is provided, with a 22:10 Windows-local default, limited privileges, ignore-overlap, 15-minute cap and a D:-resident wrapper preserving data/cache/storage settings. Paid mode is not a scheduler option. Registration itself remains an operator opt-in and was not exercised.

## O. Resources, provider reuse and budgets

Daily acquisition: 20 requests / 8 MiB per run, 40 actual requests/hour; historical: 10 requests/hour / 8 MiB per batch, separate allocations. A root lock prevents overlapping collectors. Source-specific P0 bounds and durable rate limits remain. No automatic retries or unrestricted crawling exists.

The existing Cloudflare DeepSeek adapter, contracts, timeouts, billing and feature gates were inspected without secrets. P1 reuses pure request/validation/lifecycle contracts and a narrow local direct adapter. Worker code/configuration is unchanged. Current public documentation supports the Flash model and documented balance schema; the legacy Worker health helper requires a separate compatibility review. Actual deployed feature gates and credentials remain unverified. See [provider findings and official references](P1-PROVIDER-REVIEW.md).

Final API inference expenditure: **US$0.00**. Paid/local inference requests: **0 / 0**. The local pilot campaign is **proposed, explicitly_approved=0**, with 10 pending jobs and no request ledger entries. No credential was provisioned or read.

The £2 pilot proposes US$2.40 and the £5 campaign US$6.00 total including the pilot, at an explicit conservative 1.20 USD/GBP assumption (not a spot quote). Peak Flash 0.30 input / 1.20 output USD/million yields a US$0.006 maximum-token reservation for the fixed 12k/2k request. These are proposals, not spending authorization. Tariff/model review, recorded owner approval, manual local DPAPI provisioning, activation and authenticated model/balance/clock checks are required before a first dispatch. P0's US$0.05/day and US$0.25 lifetime limits remain unchanged unless a separately approved allocation is activated.

Atomic group/campaign reservations include settled, outstanding and uncertain costs; a second campaign id cannot reset the £5 aggregate ceiling. Unknown failures retain the reservation and pause. No automatic retry/top-up exists. The first quality sample is capped at three requests. Local accounting cannot guarantee a provider-side or shared-account spending ceiling; existing Worker consumers remain independent. No Cloudflare relay is used.

Historical workload: the two recorded releases contain 323 extracted bullets, 173 handled by deterministic grammar (**53.56%**) and **150 potentially language-assisted unmatched bullets**. All structured metadata was handled without inference. Ten queue jobs were prepared; repeated preparation does not duplicate them. At maximum-token reservations, £2 covers up to 400 requests and £5 up to 1,000 in aggregate; neither number predicts valid records. Cost per valid record, local-versus-DeepSeek quality/throughput and post-pilot coverage gains remain **unmeasured** because no pilot ran. Most historical coverage gaps would remain even if these 150 bullets were interpreted.

To return to local-only after any future approved campaign: pause/close it, reconcile uncertain reservations, archive metrics/responses, and run the deterministic daily command in section V. Packages/entities do not depend on the inference provider.

## P. Tests

Final result: **108/108 offline tests passed**, including the original 59 and 49 P1 tests; zero failed/skipped. `npm.cmd run typecheck` passed. The repository's `tests/source-identity-v2.test.ts` regression passed (normalized-content-v3 identity, reference drift, plan authority and v1/v2 preservation). All P1 PowerShell scripts passed parser validation; scheduler status/plan ran successfully.

Coverage includes storage/root/capacity/cache guards; unchanged registry/routes; bounded HTTP/pagination/quotas; historical checkpoints/date windows/resume; source history/re-extraction/rejections/supersession; grouped metadata/claims; taxonomy and the 18 Ask readiness scenarios; quantisation/runtime uncertainty; FTS injection-safe queries; deterministic packages/source reproduction; interruption/recovery; missing local model; replay; disabled paid mode/no credential retrieval; stale pricing/approval checks; retries/uncertain billing/concurrency/aggregate budgets; missing credentials; provider balance/clock contract; no cloud runtime dependencies. Test providers are mocks and no test performs real paid inference.

TypeScript checks are isolated to acquisition. No full application build or cloud deployment validation is claimed; deployed application files did not change.

## Q. Generated example package

Latest: **`D:\TRACE\local-acquisition\packages\TRACE-KNOW-20261025-0004`**, 30 grouped records, 118,859 bytes. Verified with the final verifier:

| Digest | SHA-256 |
|---|---|
| Canonical payload | `4b00755f478e426f8a4a2423761bfe5da8f94e72c5384c41992c83d3043a047d` |
| Checksum manifest | `8cc33aa805c1251f3e82cfcc4e9a6dc7d3f040b4a64ab61cd0f349eed2962109` |

Packages 0001–0004 use the persistent local numbering ledger. A separate root/database has its own ledger; preserve it during migration. Canonical extraction, stored model responses and envelopes/receipts remain separate. Import compatibility is local schema validation only; a Preview-first gateway is a separately approved milestone.

Latest readable report: `D:\TRACE\local-acquisition\reports\2026-10-25\99552dfd-1b2f-4324-be9a-be3997d8cd1f.html`. Local machine-readable supplemental evidence: `reports\p1-validation-evidence.json`. Neither is Git-tracked.

## R. Remaining knowledge coverage gaps

* Broad 2022-onward model-family/release history, selective pre-2022 foundations, hosted/API releases, withdrawals/renames and successor lineage need additional approved sources and backfills.
* Current capabilities are sparse publisher declarations. Independent performance, intended-workload evidence, hardware memory/speed and verified execution compatibility remain insufficient for recommendations.
* RSS/Atom, official versioned documentation, tag-only GitHub projects and historical HF commit discovery are not adapters in this slice.
* Pending runtime identities/routes and current maintenance status need bounded review before activation.
* Optional Qwen endpoint, real inference quality evaluation and paid extraction beyond the prepared release-bullet mapping path remain unverified. No paid pilot or Qwen comparison has occurred.
* Mixed prose, semantic contradictions and cross-source factual duplication need reviewed evaluation; preserved full sources permit later re-extraction.

## S. Files and local commit

All changes are under `local/acquisition/`: new `p1/` runner/storage/registry/catalogue/taxonomy/history/package/local-model/campaign/HTTP/CLI/PowerShell modules, schema, proposed campaign configurations, operator/provider/validation documents, a 36.9 KB historical fixture and 49 P1 tests. Four existing files change: adapters, package scripts, test temporary-root helper and isolated tsconfig. Original P0 example bytes are preserved.

Use `git show --stat --oneline HEAD` for the exact committed file inventory. No runtime datasets, SQLite files, model weights, caches, secrets or generated operational packages are staged. Parent identity is the exact P0 commit in section A.

## T. Protection evidence

No Production/Preview D1 connection or mutation, R2/Queue write, Cloudflare API control-plane action, Cron activation, scheduler deployment, public Ask activation, governance policy modification, paid inference, secret retrieval, model-weight download, PR #6 update, push or merge occurred. Frozen scheduler and P0 source worktrees retain their original heads. Source acquisition uses only original approved public routes. Root application/deployment/database code is unchanged. The only shared Git metadata addition is a local exclude entry for the P1 nested worktree, preventing it from appearing as an untracked project in the frozen checkout.

## U. Operational classification

**LOCAL_INGEST_P1_PARTIALLY_OPERATIONAL**. Demonstrated: live bounded public collection, durable source checkpoints, unchanged suppression, searchable purpose/modality declarations, real historical runtime releases and resume, quantisation/engine metadata, reproducible numbered packages, failure recovery, D: storage safeguards, and an explicit opt-in scheduling mechanism. The full mission's historical model catalogue and real model-worker evaluation remain incomplete; do not represent this as comprehensive Ask TRACE readiness. Locally usable does not mean scheduled/enabled or canonically admitted.

## V. Exact next nightly command

This is a manual bounded collection, without registering a task or enabling paid inference:

```powershell
Set-Location 'D:\Users\fleur\The Trace Manifest\.worktrees\trace-local-ingest-p1-operational\local\acquisition'
$env:TRACE_LOCAL_DATA_ROOT='D:\TRACE\local-acquisition'
$env:npm_config_cache=Join-Path $env:TRACE_LOCAL_DATA_ROOT 'cache\npm'
npm.cmd run ingest:daily -- --live --provider deterministic
```

If the hourly allocation is exhausted, inspect the deferred receipt and wait for quota renewal; do not reset counters or turn nightly polling into history traversal. See [the operator guide](P1-OPERATOR.md) for dry-run, search, history resume, scheduling opt-in, backup and proposed paid pilot commands.

## W. Recommended next bounded mission

Review a small official publisher/source set covering coding, TTS/STT, image/video, music, embeddings and tool use. Add historical HF commit/tag discovery under explicit route approval, then backfill a short measured model-release sample with source-linked purpose/lineage facts. Recheck pending runtime identities/maintenance and collect a small version-specific compatibility sample. Independently establish a D:-cached Qwen endpoint and evaluate exact-span extraction quality. Keep paid mode proposed until a separate £2 sample approval; broader spending or source activation is not implied by this handoff.
