# ENTITY-R4-R2 — forward-only five-case continuation

**IMPLEMENTED_OFFLINE — NOT AUTHORISED FOR SPENDING.** The continuation adapter, approval mechanism, strict accounting integration, transactional attempt ledger and evaluation/replay path are implemented. No credential, provider or paid-inference call was made. Actual remaining-case disposition is `NOT_RUN`; only synthetic HTTP simulations may report GO.

Starting commit: `f9f3000e387d10419692d665c8694af62c0b9a66`. Branch: `codex/trace-entity-r4-r2-continuation`. Worktree: `D:\Users\fleur\The Trace Manifest\.worktrees\trace-entity-r4-r2-continuation`. The local implementation commit is reported in the mission handoff. No push, merge, deployment or scheduling occurs.

## Preserved parent and scope

The adapter reconstructs and checks the original R3 manifest `1fb7fb6042bc6f9ec936c4fbe6b339873866139adda562ea4cb829f852cd3628`, R4 profile `7d3ca4d7b9f05f85779a98da9b1233cd74813e298d0c07db20af1d0f12c1c3e0`, and R4-R1 proposal `04cb07d4db09adfb5f02e1bdfba909d1a22624b36b467a0024faaf6df390535e`.

The original campaign stays halted at logical-state hash `41100a2e3222038c0a44892b02ac107e12af8a4b8e89da7331423c71742a36be`. One lifetime attempt is consumed. The genuine MOSS-to-transcription response remains `66b35b538d085feafe1b3831d5bb805515b59f3fd89e250ee9b4d5d6561b387d`, review-only and unadmitted. Historical cause remains **UNKNOWN** and the original US$0.008 liability is never released or rewritten. Original/R2 protection remains `e4f6bebde01561b1e59f6c313beb2f36333560570c896bc11de86ebb470b5652`.

Prepared live scope SHA-256: **`cdc00ef82af4b647b885f983282f66f1855d1bc20de9e92e736b6a8f0f5ff1f4`**. The LF-terminated, unactivated approval-instrument file SHA-256 is `77e2f4402bb983e8cd19f21c4ca60491f218d4e46e47124b3e28560bd3bbcc2a`. Its owner and UTC-window fields are null. Selecting and approving a future window creates a separate immutable activation receipt; this draft does not authorise spending.

Only checkpoint-purpose, coding-owner, image-owner, runtime-negation and tools-base-distinction are eligible. Their exact request JSON, source revisions, input hashes and response schema remain the frozen R3 values. No source acquisition or contract redesign occurs. R4/R1 bound source files remain unchanged; the new adapter lives in separate files and has its own source/dependency identity.

| Limit | Enforcement |
|---|---|
| Parent / additional / total attempts | 1 / maximum 5 / maximum 6 |
| Per-case attempts | One, including uncertain/failed dispatch |
| Reservation | US$0.008 per new attempt |
| Additional reservations | Maximum US$0.040 |
| Parent retained liability | US$0.008, immutable |
| Combined reservations / ceiling | US$0.048 / US$0.050 |
| Daily / lifetime ceiling | US$0.050 / US$0.250, prior spending included |
| Concurrency / retries | One / none |

These are accounting liabilities, not confirmed provider charges. Prior original/R2 charges are separately counted. Every reservation rechecks parent integrity and aggregate local budgets. The existing runner lock plus the new SQLite lease prevents local concurrent starts; shared external account consumers cannot be controlled by a local ledger.

## Complete execution pathway

The new SQLite ledger is `state/entity-r4-r2/continuation.sqlite`; accounting diagnostics are `state/entity-r4-r2/postflight-diagnostics.sqlite`, beneath `TRACE_LOCAL_DATA_ROOT`. Parent databases are opened read-only. WAL/FULL durability, immutable scope/approval/raw response/evaluation/accounting tables, hash-chained audit records, unique ordered case slots and immutable terminal attempts preserve restart safety.

Before credentials or transport, execution verifies its exact scope, implementation and dependencies, the parent proposal/state, specific continuation approval, explicit finite UTC window, fresh tariff and local budgets. Content hashes are checked on each gate. A content-keyed cache avoids repeatedly rebuilding all 20 frozen inputs; any source/code change invalidates it. Returned cached objects are cloned so caller mutation cannot change the authority.

Preflight uses the existing private DPAPI bridge only after new approval. It checks `deepseek-flash` availability, provider HTTP Date, USD availability, conservative funds and sufficient displayed precision. A cent-rounded baseline fails before reservation/inference. Thus a detectable precision limitation consumes no paid attempt. A new baseline is captured for each case; it cannot be replaced after a request.

The executor then commits the US$0.008 reservation and lifetime slot, commits dispatch intent, records a single exact-body POST, preserves raw UTF-8 response bytes before interpretation, validates envelope/usage, R1.1 schema, exact evidence and semantic ownership, and performs the R1.1 diagnosed accounting check. Every diagnostic operation is linked to the new ledger's campaign/case/request identity; the response hash and capture time must match the stored attempt. No arbitrary new request or failed-case skip is allowed.

R1.1 diagnostic categories distinguish transport, HTTP, body/decoding, JSON/schema, clock/timing, insufficient precision, missing usage/evidence, shared-account/debit inconsistency, proof persistence and interruption. No absolute account balance, credential, authorization header or raw exception is logged. New model-preflight failures also have safe categorical audit entries. Diagnostic and final receipt persistence failures are not treated as provider success.

Raw responses, evaluations and accounting receipts must be durable before an attempt becomes completed. Known new-request evidence can settle at its conservative peak token estimate only under the separately approved conditions; insufficient/unavailable/conflicting accounting always retains the full US$0.008 and halts. The parent's unknown liability is unaffected. R1 diagnostic `retain_full` fields carry no financial authority; the continuation's approved, durable financial state governs only its new cases.

The ten-micro-USD tolerance remains unchanged. Exact integer arithmetic includes display-precision uncertainty without widening the tolerance. Coarse balances, delayed posting, unrelated consumption and ambiguous evidence cannot become success by an automatic override. No conservative-liability bypass mode is implemented. Explicit acceptance of the **historical** held liability does not permit **new** unresolved checks to advance.

The accounting rate table reuses R1's exact arithmetic. Its legacy numeric identifier `r4-sunday-off-peak` selects the half-price table only; R2 records the separately reviewed `off_peak` tariff mode and explicit execution window, without asserting that a later window is Sunday. The mode and fixed tariff are bound in the new approval. A changed tariff or uncertain applied price fails closed; no inferred holiday/calendar override is supplied.

A crash after reservation, dispatch, raw capture or during postflight cannot make that slot eligible again. Recovery refuses an active owner and marks abandoned new reservations uncertain; it never rewrites the parent or redispatches. A reserved attempt blocks even credential retrieval by a later invocation until recovery. Completed cases can be skipped only when resuming a previously interrupted run between successful cases, within the same new approved conditions. Any rejected or uncertain case stops all remaining dispatch.

## Approval instrument and manual commands

Preparation creates a frozen scope and `approval-instrument.json` with `owner_approval: null` and no execution window. **Owner acceptance of implementation is not authorisation to spend.** No dates are inferred from today's date or the old manual window. Future activation requires all of: exact scope identity (which binds the R4-R1 proposal and implementation), a new owner reference, explicit ISO UTC start/end, duration at most one hour, fresh tariff timestamp and mode, explicit parent-uncertainty acknowledgement, confirmation of only the five eligible cases, reviewed conditions and maximum US$0.04 additional liability. Model availability is independently checked before any future reservation rather than falsely asserted during offline preparation.

From this worktree's `local\acquisition`, with the D: environment configured as in the operator guide:

```powershell
npm.cmd run entity:r4:r2 -- prepare
npm.cmd run entity:r4:r2 -- status
npm.cmd run entity:r4:r2 -- replay
```

Only after separate explicit financial authorisation and selection/review of the actual window and tariff:

```powershell
npm.cmd run entity:r4:r2 -- activate --scope-sha256 <printed-scope-hash> --reference OWNER-TRACE-ENTITY-R4-R2-CONTINUE-5-USD004 --from-utc <explicit-ISO-UTC> --until-utc <explicit-ISO-UTC> --tariff-verified-at <review-time-ISO-UTC> --rate-mode <peak-or-off_peak> --approve-usd004 --ack-parent-uncertainty --confirm-five-cases --conditions-reviewed --tariff-reviewed
npm.cmd run entity:r4:r2 -- run --approval-sha256 <new-activation-receipt-hash> --dispatch-remaining
npm.cmd run entity:r4:r2 -- status
npm.cmd run entity:r4:r2 -- replay
```

There is no overnight scheduling restriction. Activation stores only the new local approval; it does not retrieve a credential or contact the provider. A future run performs authenticated preflight only after that authority exists. Old R4/R2 approvals, missing flags, stale tariffs, changed sources or expired windows cannot unlock it. The real campaign is not activated by this mission.

After the old process has exited, `npm.cmd run entity:r4:r2 -- recover` preserves uncertain slots and diagnostics. It is not permission to retry. Status and replay use read-only ledger handles; report envelopes are written locally. No command publishes or admits knowledge.

## Evaluation and red/green evidence

Every remaining case has its deterministic baseline, source identity, response or explicit unattempted state, schema/type checks, exact grounding, subject/object/relationship correctness, abstention, unsupported information, additional utility, tokens, latency, conservative liability and accounting classification. Unattempted cases have null validation results, not fabricated failures. JSON/schema compliance alone never earns semantic credit.

GO is unavailable before all five remaining cases complete with strict gates and sufficient additional interpretation. REVISE records useful interpretation with unresolved accounting/reliability; STOP records insufficient or unsafe observations in the attempted continuation. The parent MOSS result is reported separately. A model utility GO does not clear the parent liability, verify a provider invoice or establish population accuracy from six curated cases.

Green simulations exercise all five frozen cases with exact sub-cent accounting, four new useful interpretations and one correct abstention. Red controls reject missing/modified approval, changed tariff/window, incorrect quoted owner, unsupported relationship, invalid span, coarse baseline, delayed debit, shared consumption, model/clock/transport failure, receipt/evaluation persistence faults and interrupted dispatch/postflight. Repeated starts, concurrent leases, stale-reservation recovery and exhausted allowance cannot create extra attempts. Synthetic credentials and injected HTTP are used throughout.

The original accounting evidence remains insufficient to establish its failure cause. Request-specific provider billing records or authorised account evidence could help future investigation, but a global shared-account balance is not proof of request-specific billing. None was retrieved here. The recommended paid-readiness gate is conditional: a future authorised preflight must demonstrate model/funds/precision/date sufficiency, and every new postflight must independently pass; otherwise stop without an override.

**All 256 offline tests passed**, including the prior 241 and 15 new continuation integration tests; isolated TypeScript validation passed. The five-case mocked campaign and red controls are executable tests rather than live-model results. A preliminary unoptimised test worker was stopped because repeated full input reconstruction consumed excessive CPU; the final content-hash-keyed implementation retained every integrity gate and passed the complete suite. Detailed final log: `D:\TRACE\local-acquisition\reports\entity-r4-r2-tests.log`.

Actual local preparation, status and offline replay succeeded with `approval_required`, `NOT_RUN`, zero new attempts/paid dispatches, zero new liability and the unchanged 8,000-micro-USD parent liability. The frozen scope and empty approval instrument are under `D:\TRACE\local-acquisition\reports\entity-r4-r2\`; no activation or run command was executed. No credential, provider, paid, Production/Preview, Cloudflare, Cron, publication, source-expansion, push or merge operation occurred. STOP-BURN remains active.
