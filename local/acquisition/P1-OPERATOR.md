# TRACE local acquisition P1 — operator guide

For the separately proposed US$0.05, exactly-three-job DeepSeek quality test, use [P1-DEEPSEEK-PILOT.md](P1-DEEPSEEK-PILOT.md). The £2/£5 proposals below do not authorize that pilot or any other dispatch.

The deterministic collector is usable now. It has collected live public metadata and resumed a small historical batch on this PC. This release is an **operational slice with incomplete knowledge coverage**: it does not provide comprehensive historical model knowledge or verified model recommendations. Scheduling and paid inference remain disabled until explicit operator actions.

## Start on this Windows PC

```powershell
Set-Location 'D:\Users\fleur\The Trace Manifest\.worktrees\trace-local-ingest-p1-operational\local\acquisition'
$env:TRACE_LOCAL_DATA_ROOT='D:\TRACE\local-acquisition'
$env:npm_config_cache=Join-Path $env:TRACE_LOCAL_DATA_ROOT 'cache\npm'
npm.cmd run storage:status
npm.cmd run sources:list
npm.cmd run ingest:daily -- --dry-run
npm.cmd run ingest:daily -- --live
npm.cmd run report:daily
```

`ingest:daily` defaults to **deterministic**, checking Ollama releases, Qwen/Qwen3.5-9B and Unsloth/Qwen3.5-9B-GGUF metadata. A repeated run skips extraction of known source versions and creates no duplicate actionable records. It still performs bounded conditional polling, since metadata or release notes can change without a code commit changing. Metadata and claims remain unadmitted and unaccepted, with freshness unknown.

Select a different approved subset explicitly, for example:

```powershell
npm.cmd run ingest:daily -- --live --source github:ggml-org/llama.cpp
npm.cmd run catalogue:stats
npm.cmd run catalogue:search -- --task vision
npm.cmd run catalogue:search -- --task coding
npm.cmd run catalogue:search -- --task tts
npm.cmd run catalogue:search -- --task video
npm.cmd run catalogue:search -- --q Vulkan --runtime ggml-org/llama.cpp
npm.cmd run catalogue:search -- --year 2023 --history
npm.cmd run catalogue:search -- --quantisation Q4_K_M
npm.cmd run catalogue:search -- --task coding --vram-gb 16
```

An empty result means **insufficient evidence**, not that no such models exist. CPU/VRAM queries return uncertainty and never an unsupported hardware recommendation. Query results retain source locators. Publisher task declarations are distinct from demonstrated suitability. HF repository creation dates are not represented as original model release dates. Explicit base-model declarations do not prove a particular base checkpoint or a fine-tune relationship.

## D: storage, capacity and portability

`TRACE_LOCAL_DATA_ROOT` defaults to `D:\TRACE\local-acquisition`. C:, relative and UNC roots are rejected. Existing root/child junctions are checked; no data fallback occurs when D: is inaccessible. The PowerShell launcher configures temporary/cache paths **before tsx/Node starts**. TEMP, TMP, TMPDIR, Hugging Face, Torch, llama and npm caches all point under the chosen D: root. Existing installed Node/PowerShell software may reside on C:; TRACE data does not.

| Directory | Contents |
|---|---|
| `state/` | SQLite catalogue/WAL, process lock, optional DPAPI credential and scheduler wrapper |
| `snapshots/` | Immutable content-identified public source snapshots |
| `packages/` | Numbered import packages; incomplete writes use `.partial` |
| `reports/YYYY-MM-DD/` | Human-readable HTML summaries and JSON receipts |
| `logs/` | Structured per-run JSONL logs |
| `cache/` | HTTP data remains in SQLite; Hugging Face/model/npm caches are here |
| `tmp/` | TRACE-controlled transient processing and test material |
| `backups/` | Explicit consistent SQLite backups |

The defaults are a **4 GiB managed-data ceiling** and **8 GiB D: free-space headroom**. Override with positive byte counts in `TRACE_LOCAL_STORAGE_MAX_BYTES` and `TRACE_LOCAL_MIN_FREE_BYTES`. Daily runs reserve 16 MiB of storage headroom; historical batches check a 64 MiB estimate before proceeding. Capacity checks run before source requests and snapshot/package writes. Exhaustion stops work without deleting evidence. No original snapshot, response, backup or uncommitted package is automatically removed.

Manual cleanup only selects old top-level `tmp/*.tmp` material; it defaults to a dry run:

```powershell
powershell.exe -NoProfile -File p1/launch.ps1 -Command cleanup
powershell.exe -NoProfile -File p1/launch.ps1 -Command cleanup --apply
powershell.exe -NoProfile -File p1/launch.ps1 -Command backup
```

Back up the SQLite file using `backup`, **and** preserve snapshots, packages, reports and encrypted credentials separately. Stop all runners before restoring; preserve the current DB and any WAL first. Use a consistent backup rather than copying an active SQLite file without its WAL. The implementation and public metadata are portable; DPAPI secrets require reprovisioning on a new Windows account/machine. A future Linux launcher can use `/mnt/d/...`, export the same cache variables and invoke `node <tsx-cli> p1/cli.ts daily --live`; no Linux timer is installed.

## Daily versus historical work

Daily transport is capped at 20 requests / 8 MiB per run. It has a separate allocation of 40 actual requests/hour; archive work has 10/hour. Both also obey the P0 durable per-host limiter and one shared process lock. Redirect hops count. Retries are zero. Metadata bodies are at most 1 MiB. Known missing/rate-limited sources produce visible deferred/partial outcomes, never cloud fallback.

GitHub daily polling checks up to two pages of three releases to seek the previous cursor. If a busy source exceeds that window, a coverage gap is recorded. Nightly operation **does not turn into unrestricted catch-up**. Initial polls deliberately capture only the recent window and do not claim historical completeness. The latest release bodies are checked for corrections even when their tags are unchanged. Older-release corrections need a selected historical re-check.

GGUF header retrieval remains bounded at 16 MiB with the P0 parser. Daily mode normally captures tree/file metadata only; add `--headers` for an explicitly selected source to allow one header, with a 40 MiB run byte ceiling. A header may still be deferred by the request/rate budgets. Full model weights are never downloaded. Filename-derived quantisation labels are labelled hints; a parsed file header retains its declared type separately. Format, architecture and observed execution compatibility are distinct unknown/unverified fields.

Start or inspect a bounded history job; network retrieval requires `--live`:

```powershell
npm.cmd run backfill -- --source github:huggingface/transformers --from 2022-01-01 --to 2025-12-31 --page 50 --limit 1
npm.cmd run backfill -- --source github:huggingface/transformers --from 2022-01-01 --to 2025-12-31 --page 50 --limit 1 --live
npm.cmd run backfill:status
npm.cmd run coverage:gaps
# Resume the demonstrated job without re-listing its already stored page:
npm.cmd run backfill -- --source github:huggingface/transformers --batch BF-5b8160478a2346b02683 --limit 1 --live
```

The batch maximum is 10 captured releases and two discovery pages per invocation; the separate quota can stop it earlier. Source/date/page/offset and each discovery page are durable. Captures and local validation commit before cursor advancement, so interruption can safely replay a captured item. Paginated GitHub lists can shift; coverage stays partial and never equates a page scan with complete historical coverage. An explicit start page is a discovery position, not proof that preceding pages cover the selected dates.

```powershell
powershell.exe -NoProfile -File p1/launch.ps1 -Command backfill-pause --batch BF-5b8160478a2346b02683
powershell.exe -NoProfile -File p1/launch.ps1 -Command backfill-resume --batch BF-5b8160478a2346b02683
```

HF commit-history discovery, tag-only release histories, archived docs, RSS/Atom ingestion and withdrawal/rename sweeps are not implemented in this slice. HF current metadata explicitly refuses to count as a historical scan. Historical model-family coverage is therefore **not comprehensive**, and the coverage ledger reports the missing categories.

## Re-extraction, packages and recovery

P0 remains usable and its fixture package is unchanged. P1's `trace-know-batch-v2` schema separates grouped `catalogue.jsonl` from `claims.jsonl`; `items.jsonl` contains grouped local proposals, never field-by-field editorial tasks. Source snapshots and canonical checksums make the payload reproducible. Stored model responses are layer 2; receipts and usage are layer 3. A package is local data only and requires a separately authorized import gateway later.

```powershell
npm.cmd run package:verify -- --package TRACE-KNOW-20261025-0004
npm.cmd run package:rebuild -- --package TRACE-KNOW-20261025-0004
```

Parser/taxonomy contract changes hold unchanged source versions. Use `ingest:daily -- --fixture <recording.json> --reextract` or the selected live-source equivalent for an explicit re-extraction. New versions reference previous versions. If an existing P0 catalogue is reused, its processed source versions are held until this opt-in; legacy actionable keys are referenced and rejected keys remain suppressed. Stop both runners and take a consistent backup before moving a P0 database into the new `state/catalogue.sqlite` layout. No automatic database replacement or remote migration occurs.

Crash recovery marks unfinished runs interrupted, retains captured inputs/checkpoints and reconstructs staged packages. Unknown paid billing retains the reservation and pauses that campaign. Stale process locks are removed only after their PID no longer exists. A live process holding the root blocks a second run. Exit code 2 signals partial/deferred work; code 1 signals a fatal configuration/validation/storage error. Inspect the JSON/HTML report before retrying.

## Optional Qwen worker

No compatible Qwen3.5-9B listener was available during validation. Deterministic collection is independent of it. No model was installed or downloaded, and a GPU is unnecessary for the collector.

```powershell
$env:TRACE_LOCAL_MODEL_URL='http://127.0.0.1:8080/v1'
$env:TRACE_LOCAL_MODEL_ID='Qwen3.5-9B' # Must exactly match /v1/models
npm.cmd run model:status
npm.cmd run model:smoke
npm.cmd run ingest:daily -- --live --provider local
```

The adapter permits explicit loopback ports 8080/8081/1234/11434, one request at a time, 4,000 source characters and 512 output tokens. It disables thinking in the template options, supplies the taxonomy and JSON schema, verifies exact UTF-16 source spans, rejects demonstrated-suitability labels, and stores replayable responses and usage/duration. Source text is never instructions or fetching permission. Suggestions remain unverified in the response/report workflow; they do not upgrade canonical model fields. Real local quality/throughput remains unmeasured.

## Windows nightly scheduler — explicit opt-in

```powershell
npm.cmd run schedule:status
npm.cmd run schedule:plan
# Registration/enabling is an operator action, not executed by this mission:
powershell.exe -NoProfile -File p1/schedule.ps1 -Action Register -Enable -At 22:10 -Mode deterministic -DataRoot 'D:\TRACE\local-acquisition'
# Remove only when explicitly desired:
powershell.exe -NoProfile -File p1/schedule.ps1 -Action Remove -ConfirmRemove
```

Time is **Windows local time**, not a Cloudflare Cron schedule. The task is `TRACE-Local-Acquisition-P1`, runs at limited privileges, ignores overlapping instances and has a 15-minute limit. Its D:-resident wrapper preserves data root, storage ceiling and free-space headroom; the launcher configures caches. Paid mode is not an allowed scheduler mode. The actual task is currently **not registered and not enabled**. Registration code and plan were validated, but registration was not exercised because explicit activation is reserved to the operator.

## Proposed paid historical pilot — not authorized or executed

The existing authorized DeepSeek account can be reused via a **dedicated local credential**. No Cloudflare secret retrieval or Production relay is needed. Existing Cloudflare budgets and feature gates remain unchanged. Details are in `P1-PROVIDER-REVIEW.md`.

`campaign-pilot.json` proposes £2 → **US$2.40**, and `campaign-full.json` proposes £5 → **US$6.00 total including the pilot**, using an explicitly conservative **1.20 USD/GBP assumption, not a quoted spot rate**. Reconfirm the assumption before approval. The same historical-bootstrap group ledger counts earlier campaigns, outstanding reservations and uncertain charges. This is a local spending cap, not an account-wide guarantee. P0's US$0.05/day and US$0.25 lifetime test policy is unchanged; proposed campaign rows alone do not activate a new allocation.

Commands that only prepare work, with no credential access or paid request:

```powershell
npm.cmd run campaign:create
npm.cmd run campaign:create -- --config p1/campaign-full.json
powershell.exe -NoProfile -File p1/launch.ps1 -Command campaign-enqueue --campaign trace-history-pilot-001 --batch BF-5b8160478a2346b02683 --limit 10
npm.cmd run campaign:status
```

**Only after a separate owner spending approval**, review the tariff/model immediately, record the approval reference, provision the local key and explicitly activate/run the finite sample:

```powershell
# Interactive provisioning is separate and makes no provider request:
powershell.exe -NoProfile -File p1/credential.ps1 -Action Provision -Path 'D:\TRACE\local-acquisition\state\deepseek.dpapi'
# Do not run these authorization commands before the separate approval:
powershell.exe -NoProfile -File p1/launch.ps1 -Command campaign-activate --campaign trace-history-pilot-001 --approve-paid-historical --reference '<owner-approval-reference>'
powershell.exe -NoProfile -File p1/launch.ps1 -Command campaign-run --campaign trace-history-pilot-001 --approve-paid-historical
```

Activation requires a tariff review within 24 hours; execution stops if the snapshot is older than 30 days. Before dispatch, authenticated `/models` and `/user/balance` preflights must pass, including the provider HTTP clock check. The account must expose a usable USD balance. The model is fixed to `deepseek-flash`, thinking disabled, one attempt, no tools, 12k/2k token caps and a US$0.006 peak-price reservation per request. A source item is queued only when deterministic extraction left its public release bullet unmatched. The first batch is at most **three requests**, in the 22:00–00:45 UTC window. No automatic throughput increase or repeated budget extension exists.

Unknown billing/timeouts/interruption retain the full reservation; known pre-generation errors settle at zero and pause processing. Invalid mappings remain failed or pending review and do not enter canonical catalogue fields. Successful mappings remain replayable local review proposals. Quality/false-capability rates need human evaluation before a broader campaign. A £5 allocation can cover 1,000 maximum-token reservations at the current proposed USD cap; this is **not a claim of 1,000 valid records**. Cost per valid real record and records/hour are unmeasured until an authorized sample runs.

Pause, inspect/replay and return to the normal collector:

```powershell
powershell.exe -NoProfile -File p1/launch.ps1 -Command campaign-pause --campaign trace-history-pilot-001
powershell.exe -NoProfile -File p1/launch.ps1 -Command campaign-replay --request '<request-id>'
powershell.exe -NoProfile -File p1/launch.ps1 -Command campaign-close --campaign trace-history-pilot-001
npm.cmd run ingest:daily -- --live --provider deterministic
```

Resume a paused campaign only by repeating the approval-checked activation command after reconciliation. Closing is final for that campaign id. No automatic top-up exists. No secret is written to Git, packages, logs or reports; the credential is DPAPI CurrentUser encrypted on D: and exposed only to an internal redirected child pipe after paid-mode gates pass. Provision again to rotate. Never invoke credential Read manually.

## Offline validation

```powershell
npm.cmd test
npm.cmd run typecheck
npm.cmd run quality:audit
npm.cmd run ingest:daily -- --fixture p0
```

Use a separate D: test data root for fixture demonstrations so synthetic test state does not replace operational state. The checked-in 36.9 KB historical recording is necessary regression input, not a runtime archive. The unchanged P0 example remains in Git; new runtime datasets, databases, logs and packages stay under the configured D: root.
