# P1-ENTITY-R4 — six-case manual execution preparation

**PREPARED_AWAITING_OWNER_APPROVAL. No paid R4 request has been made.** Actual model utility and the GO/REVISE/STOP disposition remain unmeasured; the initial replay reports `NOT_RUN`.

Starting commit: `fe803355e9eed4ea93e540e18bf879f89cc9d96f`. Dedicated branch: `codex/trace-p1-entity-r4-executor`. Worktree: `D:\Users\fleur\The Trace Manifest\.worktrees\trace-p1-entity-r4-executor`. This delivery adds a manual executor around the frozen R3 experiment; it changes neither the entity contract nor the source registry. No branch was merged. The local delivery commit is available with `git log -1 --format=%H` in this worktree.

## Approval identities and scope

| Instrument | SHA-256 / value |
|---|---|
| Unchanged R3 request manifest | `1fb7fb6042bc6f9ec936c4fbe6b339873866139adda562ea4cb829f852cd3628` |
| New R4 execution profile | `7d3ca4d7b9f05f85779a98da9b1233cd74813e298d0c07db20af1d0f12c1c3e0` |
| Executor/dependency code identity | `17e018cc4ef1fec31878f5f6f8bdc2af2e7cdc1c41f76bc17e243dda2d9d7668` |
| New campaign | `trace-entity-r4-utility-001` |
| Required new approval reference | `OWNER-TRACE-20261025-ENTITY-R4-USD005-6CALL` |
| Model / mode | `deepseek-flash` / thinking disabled |
| Campaign ceiling / request reservation | US$0.05 / US$0.008 |
| Lifetime attempts / concurrency | At most six, one per case including failures and uncertain attempts / one |
| Proposed immediate manual window | 25 October 2026 19:58:14 UTC through 26 October 2026 00:00:00 UTC |

Approval applies only after its actual recorded timestamp. The clock, tariff and 85-second closing guard are checked again at execution, reservation and provider access. There is no 22:00 start requirement, scheduled job or automatic date rollover. Requests and checks at or after 23:58:35 UTC are blocked by the closing guard. An expired window requires separate versioned review; do not edit immutable records or reset attempt slots.

The R3 manifest remains a proposal document byte-for-byte, including its original inactive flags. R4's separate execution instrument supplies the manual activation path. Both hashes must be approved together. The execution profile additionally binds source files for the executor, validators, scorer, credential bridge, launcher and storage controls, so a changed implementation invalidates the prepared profile. Old USD0.05 instruments and the exhausted R2 approval cannot authorise R4.

## Independent frozen-experiment verification

All 20 recorded-source cases reproduce, as does corpus hash `663ff1ce391d990db51845e84cbe2e73f0c43ea1cb8e84214f68e51b363582b6`. Existing extraction resolves six of 14 positive targets. The strengthened structural baseline resolves nine, with five omissions, zero incorrect emitted relationships and six appropriate unresolved outcomes. Precision on that small selected corpus is 9/9 emitted target facts, not a general accuracy estimate.

The six selected wire requests reproduce the R3 pins. Their payload contains only focus, schema version, evidence, context, bindings and competing allowed relationships. Gold expectations, evaluation notes and scores are excluded. Source-bound aliases/types remain reviewed local resolver proposals with canonical IDs null; their presence does not establish ownership or factual correctness.

| Case | Strengthened baseline | Additional interpretation to test |
|---|---|---|
| audio-component-owner | No resolved typed relationship | Attribute transcription/diarization to MOSS rather than its Qwen3 component |
| checkpoint-purpose | No resolved typed relationship | Select the named embedding checkpoint rather than every UltraBERT checkpoint |
| coding-owner | No resolved typed relationship | Attribute advertised coding/tool purpose to Muse rather than neighbouring Ling |
| image-owner | No resolved typed relationship | Attribute image handling to Fuyu without inventing OCR or image generation |
| runtime-negation | Unresolved, appropriately | Preserve abstention: native realtime streaming is explicitly not yet supported |
| tools-base-distinction | No resolved typed relationship | Attribute Bolt's advertised tasks without transferring them to its Gemma base |

The first five positive targets above exclude runtime-negation: there are five possible additional interpretations and one abstention control. Correct abstention is valuable safety behaviour but earns no new-knowledge credit. Deterministically resolved controls remain in the 20-case offline corpus and are never sent for paid re-extraction.

Exact request hashes:

| Case | Request SHA-256 |
|---|---|
| audio-component-owner | `097701966c87da005128df7d71cded4182de0db7edd30fa4044de3c481a0f3cc` |
| checkpoint-purpose | `58150807b2316a56342be0737185d0b0564f5443020c2303ffb88b1d7ea197ff` |
| coding-owner | `835b55824d25ae8f9d200ef42aa57cb22d190411554ad7716c4a599ae1b2901e` |
| image-owner | `0c1b6853d2caefb6ca318352c36902844bdf5de410d7cc9f0578bb0ad81e2d71` |
| runtime-negation | `cb093cd6d552948c38f764b06759f8ae61e6546cef6d8f2e1325639a02c1cc23` |
| tools-base-distinction | `76889eac06ea6d8ca851907949321d7848903d6e7f9956e09f22a5ce5a6b36f6` |

The six cases use four unchanged recorded primary-source documents:

| Source / path | Pinned revision | Raw snapshot SHA-256 |
|---|---|---|
| `github:huggingface/transformers` / `release/414095490` | `48e4bcd72362ff4887651112dbfa8227211a393a` | `f620fcdaad2a464cc3c927fcae2dad4f221249b28f47c9ac3a15790dd773f494` |
| `github:huggingface/transformers` / `release/127680127` | `f1185a4a73a03d238afce1b40456588d22520dd2` | `a6cddcb6638b14506db3cba151bb499b7b02a53e91d3744a265405d717bec3cc` |
| `github:vllm-project/vllm` / `release/416285351` | `5df63a7203cdb9328d824a27b682e77c7b9928be` | `c375cafcfb74f49736de5fde185be22a8ac9f04583aa1e12f7be0c16797db8ea` |
| `github:ollama/ollama` / `release/421968618` | `f52b9e742d8c9a308f7b23cd1f0ab52c7ddb694d` | `749d4b3e9da64ae81a349727bd448feb1ba0c4e5ae8baf3da874490920be0b71` |

Normalized hashes, input hashes, context/alias coordinates, baseline results and scope notes are recorded in the unchanged R3 manifest and R4 `independent-review.json`. They reproduce against stored material, without new GitHub/HF requests. Snapshot integrity and reviewed expectations do not constitute independent real-world verification of advertised capabilities.

## Financial and provider controls

The [official DeepSeek pricing documentation](https://api-docs.deepseek.com/quick_start/pricing/) was reviewed on 25 October 2026. It lists `deepseek-flash`, non-thinking support, peak input/cache-hit/output rates of US$0.30/0.006/1.20 per million tokens, and half those prices off-peak. Sundays are wholly off-peak. The profile stores this tariff and a 24-hour maximum age. Activation requires explicit operator confirmation that this snapshot is still current; expired or altered profiles fail closed. No authenticated model/balance checks or credential retrieval were performed during preparation.

With 12,000 conservatively bounded input tokens and 2,000 output tokens, the recorded peak maximum is US$0.006 per request. R4 reserves US$0.008 before dispatch and initially charges that entire amount. Six full reservations total US$0.048, below the US$0.05 campaign ceiling. No automatic top-up, retries, new attempt slots or budget extension exists.

The original US$0.05 daily and US$0.25 lifetime limits remain unchanged. Before preflight and again before every reservation, read-only accounting aggregates legacy P0/P1 requests, the completed R2 ledger and current R4 reservations/settlements. Ambiguous old charges, another active paid campaign, unclassified paid rows or an unknown ledger require review. Historical charges currently total US$0.000689; adding all six full reservations would total US$0.048689. The existing runner lock and the new transactional run lease prevent local concurrent execution; legacy ledgers remain read-only. These controls do not coordinate arbitrary external clients using the same provider account.

After specific approval, the provider path reuses `secureCredential` from the existing DPAPI bridge: current-user protected file, private Windows PowerShell pipe, native-module environment and no plaintext logging or environment export. It never accesses Cloudflare secrets. Model and USD balance checks occur before inference; provider HTTP Date must agree with the system clock within 60 seconds. The balance must cover the reservation plus a small rounding margin.

Only `https://api.deepseek.com/models`, `/user/balance` and `/v1/chat/completions` are permitted. Requests reject credentials in URLs, extra ports/query/fragments, other hosts, redirects and unexpected methods. Each case/run permits one model GET, two balance GETs and one audited exact-body POST. Bearer headers and raw network/child-process errors are never persisted. Input/output mode, token caps and 25-second deadlines are fixed. Responses are bounded to 65,536 bytes and preserved as exact UTF-8 bytes before parsing; oversize or undecodable responses remain uncertain.

Usage must be consistent, within bounds, from the approved model and non-thinking/tool-free envelope. Known local charges use rounded-up peak rates; the Sunday provider estimate remains a separate field. A postflight balance check compares the observed debit to that token estimate within ten micro-USD. Shared expenditure, delayed usage, missing/invalid usage, failed postflight or unexplained balance movement causes a full US$0.008 retained reservation and a halt. Even HTTP 400/401/402/429 errors are not assumed free. Successful comparison is a local consistency check, not an independently reconciled invoice or provider-side spending guarantee.

## Durable execution, interruption and evaluation

R4 owns `D:\TRACE\local-acquisition\state\entity-r4-utility.sqlite`. It never writes to the operational catalogue or R2 ledger. Its schema fixes six immutable jobs, one immutable approval, unique lifetime case slots, a transactional process lease, append-only response/evaluation records, terminal attempt records and a chained audit. It uses WAL and FULL synchronous durability on D:. Schema drift, missing guards, broken hash chains, changed source/request/profile/code identities or corrupt evidence fail closed; opening a corrupt existing ledger never silently recreates its schema.

The runner reserves and commits the slot before dispatch intent. The HTTP guard records its single POST before calling fetch. A crash at either boundary permanently consumes the slot; it cannot prove an unobserved request was free. The exact response is committed before JSON parsing, semantic scoring and postflight. A crash after capture preserves evidence for offline replay while leaving the full reservation intact. `recover` refuses a live owner, marks abandoned reservations uncertain and removes only the stale lease. It never resends or releases uncertain charges automatically.

A completed case is skipped on restart. A crash between completed cases can therefore resume only unattempted cases inside the original approved conditions. Any rejected or uncertain attempt halts this campaign; `run` cannot bypass the halt. Further continuation requires independent human review and a separately reviewed mechanism, not a reset or a paid retry. Preflight failures consume no paid slot and can be checked again only by a later manual invocation; no automated retries exist.

The scorer reuses R3's frozen expectations and strengthened baseline. It separately reports schema/type adherence, exact span and aliases, subject/relation/object correctness, quoted but wrong ownership, invented fields/identities, omissions and proper abstention. Only distinct correct interpretations absent from the deterministic baseline count as added utility. Contract compliance alone earns no correctness credit. Known token estimates and conservative ledger costs are both reported; failures and uncertain reservations remain in the cost denominator. Cost per useful candidate is undefined if no useful candidate exists.

Every case receives a report entry, including unattempted and failed cases. Offline replay re-hashes the immutable response, reconstructs its evaluation and compares it with stored results without provider or credential access. No candidate is automatically written into TRACE knowledge or accepted editorially.

The post-experiment engineering disposition is:

- **GO:** all six complete with source/contract/quality and local accounting checks passing, and at least three useful additional interpretations. This strict stop-on-failure experiment normally requires all five positive targets and the abstention control to pass before completion.
- **REVISE:** some useful additional interpretation exists, but a failure, unsupported assertion or incomplete halted coverage requires correction/review.
- **STOP:** attempted evidence demonstrates no useful improvement; do not treat this small sample as a population-quality estimate.

Before execution it is `NOT_RUN`; a resumable partial run is `INCOMPLETE`. Generated dispositions remain engineering signals requiring human inspection against the original context. They do not grant canonical admission or further spend authority.

## Manual commands

Run from `D:\Users\fleur\The Trace Manifest\.worktrees\trace-p1-entity-r4-executor\local\acquisition`:

```powershell
$env:TRACE_LOCAL_DATA_ROOT='D:\TRACE\local-acquisition'
$env:npm_config_cache='D:\TRACE\local-acquisition\cache\npm'
$env:TEMP='D:\TRACE\local-acquisition\tmp'
$env:TMP=$env:TEMP
$env:TMPDIR=$env:TEMP
$execution='7d3ca4d7b9f05f85779a98da9b1233cd74813e298d0c07db20af1d0f12c1c3e0'
$manifest='1fb7fb6042bc6f9ec936c4fbe6b339873866139adda562ea4cb829f852cd3628'

npm.cmd run entity:r4 -- prepare
npm.cmd run entity:r4 -- status
npm.cmd run entity:r4 -- replay
```

Only after explicit owner approval of the scope, hashes, maximum US$0.05, six lifetime attempts and manual window:

```powershell
npm.cmd run entity:r4 -- activate --approve-usd005 --confirm-tariff-reviewed --execution-sha256 $execution --manifest-sha256 $manifest --reference OWNER-TRACE-20261025-ENTITY-R4-USD005-6CALL
npm.cmd run entity:r4 -- run --dispatch-six --execution-sha256 $execution
npm.cmd run entity:r4 -- status
npm.cmd run entity:r4 -- replay
```

`activate` records only the new local approval; it neither retrieves credentials nor makes a provider request. `run` alone exposes the approved provider path and stops on the first failure. Passing an old reference, wrong hash, missing flag or expired window cannot authorise a call. Do not invoke activation during preparation.

After an interrupted process has exited:

```powershell
npm.cmd run entity:r4 -- recover
npm.cmd run entity:r4 -- replay
```

Inspect retained charges, raw response and per-case findings. Recovery is not permission to retry. Status/replay open the R4 database read-only; all reports, receipts, caches and temporary files stay beneath the D: data root. Original evidence and uncommitted packages are never automatically deleted.

## Evidence and validation

The evidence directory is `D:\TRACE\local-acquisition\reports\entity-r4\`: `execution-profile.canonical.json`, the unchanged `manifest.canonical.json`, six exact wire files, `independent-review.json`, `historical-protection.json`, `latest-report.json` and separate timestamped command receipts. Future responses and immutable evaluations live in the separate SQLite ledger; the readable replay contains source identities, outputs, token counts, latency, costs, failures and per-case utility. Back up the new ledger/WAL safely with the existing operator procedure alongside the original D: evidence. Runtime datasets are outside Git.

The original campaign and R2 combined preservation fingerprint remains `e4f6bebde01561b1e59f6c313beb2f36333560570c896bc11de86ebb470b5652`; original-pilot logical hash remains `0a6a3ad887e29bc01fc5dd2da301daacbdf60cc474d1f398d324a39662b61242`. They are checked before and after each command with read-only historical handles. Neither the original rejected request nor R2's genuine response, manifests, financial approvals or time instruments changed.

Final validation: **216 offline tests passed**, including all previous 188 and 28 R4 tests; isolated acquisition TypeScript validation passed. Coverage includes successful six-case completion, repeated invocation/reopen, concurrent and separate-handle ownership, known and uncertain failures, interrupted reservations and captured responses, corrupt schema/hash/audit/evaluation state, wrong aliases/spans/owners, streaming negation, missing credentials, provider clock/model/balance checks, response byte bounds and no paid retry. The detailed log is `D:\TRACE\local-acquisition\reports\entity-r4-tests.log`.

Actual D: preparation, read-only status and offline replay succeeded. The prepared ledger contains **zero approvals, zero attempts, zero paid HTTP dispatches and zero R4 expenditure**, with six unattempted per-case entries. State is `approval_required` and disposition is `NOT_RUN`. No activation or actual run command was executed. Unapproved-execution blocking was verified with the offline instrumented tests, which assert zero provider/credential-factory calls.

Tests use explicit mock/stored responses; even tests of the live adapter inject mocked HTTP and synthetic credentials. No test uses the provisioned DPAPI key or real provider network. Preparation performs no authenticated checks, new acquisition, paid inference, scheduling, Cloudflare/D1 access, deployment, push or merge. The public pricing documentation review is separate from authenticated provider access. STOP-BURN remains active.
