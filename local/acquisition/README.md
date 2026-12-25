# TRACE local acquisition P0

This is a manual, local Node.js/TypeScript prototype. It acquires public metadata from seven approved repositories, keeps a SQLite catalogue, and writes **untrusted candidate packages to disk**. Every candidate remains `not_admitted`, freshness `unknown`, and `reviewer_required: true`.

Architecture baseline: accepted main `5cb64afb17e61cd3747147076ad13b1337a8ae85`. The implementation follows [PR #6 at R3 commit 3d844d0](https://github.com/hourwise/The-Trace-Manifest/tree/3d844d04e6cbf3592f7018f90972a4ad8376c220), particularly design §§3, 5, 5.6, 10, 14.1.1, 16.1 and 17.1, ADR 0008, ADR 0019 and Proposed ADR 0021. Proposed policy changes remain inactive.

## Run on Windows

Use Node **24.12 or later**. No GPU, local model, Python, native SQLite addon, API key, Cloudflare configuration or new dependency is required. Node's `node:sqlite` experimental warning is expected. `tsx` and TypeScript are the repository's existing locked dev dependencies.

From a fresh checkout, install the repository dependencies with `npm.cmd ci --ignore-scripts`. Dependency installation needs internet; all fixture execution and tests work offline afterward. In the dedicated worktree on this PC, the existing parent `node_modules` already supplies the tools.

From the repository root:

```powershell
Set-Location local/acquisition
npm.cmd run typecheck
npm.cmd test
npm.cmd run fixtures -- --mock-model
npm.cmd run verify -- --package out/TRACE-KNOW-20261025-0001
npm.cmd run status
```

The fixture clock defaults to `2026-10-25T22:00:00Z`, and fixture mode never constructs a network transport or reads credentials. `--mock-model` exercises the capped model stage using a mock. Omit it for deterministic extraction alone. Mock mappings demonstrate the transport/schema/ledger contract; their labels are **not a semantic evaluation of DeepSeek**.

Run the same fixture command again: it should report `added_candidates: 0` and return the existing package, with unchanged bytes. For a separate database and envelope on another day:

```powershell
npm.cmd run fixtures -- --mock-model --state .state/repro-b --out out/repro-b --at 2026-10-26T22:00:00Z
```

Compare `deterministic.jsonl`, `sources.jsonl`, `validation.json` and `extraction.json`. Their hashes must match the first run. The test suite also checks independent databases, stored model replay, incremental changes and interrupted package construction.

Reconstruct a package from its durable staged bytes, for example after losing the output folder:

```powershell
npm.cmd run rebuild -- --package TRACE-KNOW-20261025-0001 --out out/rebuilt
```

To perform a **read-only, deterministic-only live acquisition** from the approved public sources:

```powershell
npm.cmd run acquire -- --state .state/live --out out/live
```

This command has no live model option. Partial acquisition or parsing failures are recorded and cause exit code 2; successfully verified documents still produce a local package. Fatal catalogue, validation or filesystem errors cause exit code 1. Sources left in `deferred` can be inspected with `status` and retried by a later manual run; no retry or scheduler runs automatically.

To deliberately refresh recorded fixtures, use `npm.cmd run record-fixtures -- --fixtures fixtures/new-recording.json --state .state/recording-new`. This is a network command and stays within the same acquisition limits. `--github-only` or `--huggingface-only` restricts that recording command. The checked-in recording already contains three real releases per runtime, two pinned HF metadata/tree snapshots, one pinned config and one parsed real Q4_K_M header.

State defaults to `.state/catalogue.sqlite`, output to `out/`. Both are ignored. Keep one state directory for an ongoing catalogue and budget. A fresh state directory represents a separate isolated test ledger, **not permission to reset a real budget**. The P0 live path is disabled, so none of these commands can spend money.

## Components and boundaries

| File | Responsibility |
|---|---|
| `core.ts` | Approved identities, canonical JSON, hashes, provenance, candidate schema and actionable keys |
| `schema.sql`, `store.ts` | Local initialization, cursors, release history, extraction runs, processing checkpoints, candidates, packages and durable usage/reservations |
| `http.ts` | Read-only GET transport, exact source routes, CDN redirect validation, conditional cache, streaming caps, timeouts and durable rate accounting |
| `adapters.ts` | GitHub release/tag resolution, HF pinned metadata/tree/config and bounded GGUF ranges |
| `gguf.ts` | Bounded GGUF v2/v3 little-endian metadata and tensor-directory parser |
| `extract.ts` | Deterministic field/locator extraction, download-template filtering and release-bullet grammar |
| `model.ts` | `map_release_change` schema, exact-span validation, mock/prepared DeepSeek clients and local governance lifecycle |
| `pipeline.ts`, `packages.ts`, `cli.ts` | Checkpoint orchestration, numbered package construction, recovery, verification and manual commands |

The pure `normalized_content_v3` identity implementation, normalisation policy identifiers, TRACE task constitution, validation-result type and deprecated-alias/model-assignment guard are reused from the accepted repository. Existing public/editorial schemas do not describe release mappings, so P0 supplies a strict task-specific schema. A narrow local type bridge lets the existing guard check `deepseek-flash`; the Worker's older model union, allow-list and default model are unchanged. Clustering and legacy claim-extraction helpers are unused in this scope.

`schema.sql` initializes **local SQLite only**. There are no new files under `db/`, no D1 binding, no Worker changes and no schema migration commands. Incompatible local catalogue versions fail with instructions to use a new test directory; there is no automatic migration. The CLI uses an exclusive process lock before crash recovery. Shared lifecycle tests use the existing **in-memory SQLite D1 emulator**, with no connection to a D1 service.

## Reproducibility and deduplication (R3)

1. **Deterministic output:** sorted UTF-8 JSON/JSONL, with explicit adapter, parser, grammar and normalisation versions. The ledger records source identity, input hash, canonical output and output hash. A mismatching output for the same input/version blocks persistence and packaging. There are no run timestamps, package numbers or usage counters in this layer.
2. **Model replay:** bounded provider responses and their SHA-256 hashes are stored in SQLite, together with task, prompt version, request id, validated mapping and usage. A replay revalidates the stored content and hash and makes no provider call. A corrupt response opens the circuit. Fresh paid generation is never represented as reproducible.
3. **Envelope and receipts:** package number, creation time, elapsed time, resource measurements and usage may vary. They are kept outside the deterministic payload.

Every actionable record has both a content-derived `candidate_id` and a separate `idempotency_key`. The latter hashes record type, canonical source/version/field locator, normalised source content hash, proposed action, and extractor or prompt version. It excludes run metadata **and the model response/value**. SQLite uniqueness prevents an alternative mapping from minting another actionable item for the same input slot. Previously packaged and rejected keys stay suppressed. Deferred, never-processed model slots can resume from checkpoints.

Parser, grammar, prompt or normalisation changes hold already-processed source versions. They do not silently re-emit candidates or call the provider. An operator can explicitly request re-extraction with `--reextract`; a changed contract then creates `supersede_proposal` records referencing prior actionable keys. This creates proposals only and grants no evidence authority. Repeating `--reextract` under the same contract produces no new keys.

GitHub observations exclude volatile download/reaction counters. Tags are resolved through Git references and bounded annotated-tag peeling, rather than trusting `target_commitish`. A release body remains editable on GitHub: its captured content hash is authoritative for the local snapshot; pinning its associated code commit does not make the release body immutable. HF facts use repository commit SHAs; file-level GGUF facts come from the header, not repository summaries.

## Package contents

`TRACE-KNOW-YYYYMMDD-NNNN` numbering is allocated atomically in SQLite using the UTC date. Package files are staged in SQLite before filesystem writes, verified in a `.partial` directory and atomically renamed. A restart can reconstruct exactly the staged bytes. The checked-in example is `examples/TRACE-KNOW-20261025-0001/`.

| File | Contract |
|---|---|
| `manifest.json` | `trace-know-batch-v1`, package id, source/extraction content digests, file checksums and explicit local/untrusted status |
| `items.jsonl` | Only newly actionable candidate or supersede proposals, with provenance and stable idempotency keys |
| `deterministic.jsonl` | Canonical deterministic extraction snapshot for the packaged sources; snapshot rows are not additional actionable import items |
| `sources.jsonl` | Version-pinned source snapshots, locators and hashes |
| `validation.json` | Deterministic validation results |
| `extraction.json` | `trace-know-extraction-v1`; digest inputs for layer 1 |
| `model-replay.jsonl` | Stored responses, response hashes and validated mappings for layer 2 |
| `usage.json`, `receipt.json` | Layer 3 processing/usage receipts, with mock costs explicitly labelled |
| `checksums.sha256` | SHA-256 for every other file, including the manifest |

The manifest's `payload_sha256` covers canonical `extraction.json` without its trailing newline. `batch_content_sha256` also binds actionable items and model replay. Source body hashes identify the canonical captured metadata projection; raw HTTP cache bodies have separate transport hashes. JSON facts use JSON pointers, prose facts use **UTF-16 character offsets in the exact stored source string**, and GGUF facts use byte spans plus header/file digests. HF file SHA-256 values are publisher-declared LFS digests; P0 does not download a full model to recompute them. Later admission requires independent receiver-side verification.

The local `.gitattributes` fixes LF line endings, including on Windows, so Git checkouts preserve the example's checksum bytes.

## Limits and DeepSeek controls

| Control | P0 value |
|---|---|
| Sources | Exactly the seven identities in `sources.json`, independently checked against the compiled allow-list |
| GitHub history per poll | Latest 3 published releases per repository; at most 3 annotated-tag peels |
| HF tree | At most 8 pages / 2,000 entries; continuation cannot change source or revision |
| Metadata body / normalised snapshot | 1 MiB |
| Source request timeout / retry | 15 seconds / zero automatic retries |
| Run transport budget | 120 requests and 64 MiB received bytes, concurrency 1 |
| Rate accounting | GitHub 50 requests/hour; each HF/CDN host 100 requests/5 minutes, persisted across process restarts |
| GGUF | One new file per HF source per run, Q4_K_M preferred; 1 MiB then doubled non-overlapping ranges; 16 MiB hard cap per file |
| GGUF parser | Strings ≤1 MiB; arrays ≤2²⁴; metadata pairs ≤4,096; tensors ≤100,000; tensor rank 1–4; checked lengths/types/alignment |
| Model | `deepseek-flash`, thinking explicitly disabled, no tools, no fallback, one provider attempt |
| Task | Only `map_release_change`; unmatched bullets, when measured corpus coverage is below 80%; ≤30 starts per UTC day |
| Model tokens / reservation | 12,000 input / 2,000 output; US$0.006 maximum request reservation at pinned peak prices |
| P0 spending | **US$0.05 per UTC day and US$0.25 lifetime**, reservations included; exhaustion leaves deterministic work running |
| Wider workstation allocation | US$2.75 per UTC ISO week, Monday–Sunday; currently dominated by the stricter P0 lifetime cap |
| Window | 22:00–00:45 UTC; start only when 25-second timeout + 60-second margin fits before close |

The limits concern this local ledger only. They are not a global Worker/account spending counter. Existing Worker allocations are unchanged. The broader combined allocation and any prepaid-account top-up policy remain owner decisions under R3 §14.1.1.

Reservations are atomic and remain charged while a request is in flight. Known pre-generation HTTP 400/401/402/429 failures settle at zero and stop the task; 402 opens the balance circuit. Timeout, 5xx, connection loss, unparseable responses and crash-in-flight retain the full reservation and open the circuit. No reservation expires or releases at midnight/week rollover. Known successful usage settles conservatively in integer micro-USD. Thinking output opens the circuit. A stale price table, backwards clock, invalid spans/JSON, corrupt replay or unavailable ledger fails closed. A crash-uncertain item is never automatically resent or financially corrected.

The DeepSeek request adapter follows the repository conventions and the [official thinking parameter](https://api-docs.deepseek.com/guides/thinking_mode/). `LIVE_COST_TRIAL_ENABLED` is **false**, checked before the credential callback or network call. No command reads an environment key or the internal-service signing secret. No paid request is authorized by running the prototype.

## Remaining P0 limits and a future live trial

- Only latest release windows are polled; historical backfill is manual and out of scope. HF tree/page caps and one-header selection can defer additional files visibly. Unknown/endian-unsupported or >16 MiB headers emit no partial header facts.
- Cards use HF `cardData`; P0 does not scrape pages, parse arbitrary YAML, follow arbitrary links, or interpret free prose/tables. The small release grammar leaves ambiguous bullets for review. Historical Production release-note corpora were not accessed.
- Tensor names/shapes/types/offsets and metadata digests are captured, but per-tensor byte-size maps, compatibility, RAM/speed estimates, clustering and stories are not implemented. Tokenizer arrays and chat templates are hashed and discarded. No local model is loaded.
- SQLite/HTTP cache retention and compaction are manual. Package checksum verification detects corruption; it is not a digital signature or evidence admission.
- A future paid trial requires separate owner authorization, a dedicated revocable credential in a secure local store, reviewed current pricing/model availability, trusted-clock comparison, and account-aware balance preflight/postflight. Those authenticated preflights are deliberately not activated in P0. Changing the constant alone is not a completed live-trial setup.
- Keep the same budget catalogue, reconcile any uncertain reservations with owner annotations, start with a single public unmatched bullet in W1, inspect its exact spans and usage, then review a package. No retry, task-volume increase, import, Worker change or deployment follows automatically.

See `VALIDATION.md` for measured outputs, resource use, hashes and verification evidence.

## Linux Workstation triage and importer handoff

On Linux, `TRACE_LOCAL_DATA_ROOT` defaults to `/mnt/trace-data/local-acquisition`; all new triage state, SQLite receipts, packages and reports stay below that root. Override it with an absolute POSIX path. The new `storage.ts`/`LocalStorage` entry point is used by triage. The legacy `p1/storage.ts` remains byte-for-byte unchanged because it is pinned by the frozen R4 executor identity; its D:-only legacy tests are explicitly skipped on non-Windows rather than altering that identity. The local provider uses `TRACE_LOCAL_LLM_URL` (default WorkerA `http://127.0.0.1:8000/v1/chat/completions`) and `TRACE_LOCAL_LLM_MODEL` (default `nemochonk`). Set `TRACE_LOCAL_LLM_FALLBACK_URL` and `TRACE_LOCAL_LLM_FALLBACK_MODEL` to opt into WorkerB (`http://127.0.0.1:8082/v1/chat/completions`, `qwen3.8-flash-next-iq3_s`). No paid provider or balance reconciliation is used.

```sh
npm run triage -- --fixtures --llm-mode mock
npm run triage -- --fixtures --llm-mode local --data-root /mnt/trace-data/local-acquisition
npm run submit -- --package /mnt/trace-data/local-acquisition/packages/triage/TRACE-KNOW-YYYYMMDD-NNNN --dry-run
```

`triage` also accepts `--out <dir>` and `--llm-mode off|local|mock`; live collection requires an explicit `--live`. The resulting `trace-know-batch-v1` directory contains canonical `manifest.json` and `items.jsonl`. `submit` reads that directory and signs the exact transmitted body with the TRACE v1 importer HMAC contract. Set `TRACE_IMPORTER_SECRET` (or `TRACE_INTERNAL_SERVICE_SECRET`), `TRACE_IMPORTER_OPERATOR`, and an absolute `TRACE_IMPORTER_ENDPOINT` or `TRACE_IMPORTER_BASE_URL` for a real submission. Dry-run and injected-`fetchImpl` tests are offline. Accepted receipts are stored in `import_receipts` in the local `state/catalogue.sqlite`; an already accepted checksum is replayed without another HTTP request.

`systemd/trace-overnight-triage.service` and `.timer` are templates only. They are not installed or enabled by this code.
