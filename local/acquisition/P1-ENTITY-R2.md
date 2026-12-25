# P1-ENTITY-R2 — independent integration review and one-request preparation

Historical preparation record: the owner subsequently approved this exact manifest and the genuine single request completed successfully for review only. See [P1-ENTITY-R2-RESULTS.md](P1-ENTITY-R2-RESULTS.md) for the execution, actual usage, source comparison and narrowly scoped credential-child compatibility fix.

**APPROVAL_READY — PROPOSED, NO PAID REQUEST EXECUTED.**

Accepted R1 base: `3a2a6cca4870da6a4461642fbe8fe9212d7a62f0`. Integration branch: `codex/trace-p1-entity-r2`. Worktree: `D:\Users\fleur\The Trace Manifest\.worktrees\trace-p1-entity-r2`. The R1, original P1 and frozen scheduler worktrees remain separate and unchanged.

## Independent contract review

The accepted `trace-entity-mapping-r1.1` implementation, report, permanent paid-negative/mock fixtures and 17 R1 regressions were reviewed. The R1 prompt and validator were not modified. R2 independently compiles the JSON schema embedded in the **actual frozen system prompt** using repository-lockfile Ajv 8.20.0. It validates both that schema and the R1 typed validator after a response. No new dependency was installed.

The comparison corpus contains **105 positive, negative and mutated outputs across three input profiles**: the reviewed capability case, missing-owner case and software mention case. Both validators agreed on every case. This is a tested corpus, not a claim of exhaustive proof over arbitrary JSON or real-world entity truth.

The request uses DeepSeek JSON-object mode; that API option does **not** enforce the embedded schema on the server. Model adherence is the experiment. The local independent schema and typed validators reject noncompliant output. The prompt explicitly specifies scoped references/aliases, permitted relationships, exact evidence and uncertainty. Missing context requires an unresolved response rather than a guessed identity.

| Prohibited outcome | Enforcement in this frozen experiment |
|---|---|
| Invent a canonical model identity | Output fields are closed, refs are supplied constants, all input canonical ids are null and local candidates remain unadmitted |
| Treat Transformers v4.35.0 as a model release | The permitted subject is a model-family reference; no model-release subject/alias is allowed in the response. Source software-release metadata is provenance only |
| Treat S2TT as a software project | Object type is fixed to capability; aliases cannot move to a different entity binding |
| Accept source-grounded wrong-type values | Alias, ref, kind and relationship tuple must all agree, not merely appear in the source |
| Invent a relationship | The only candidate tuple is the supplied model-family `supports_capability` capability tuple |
| Promote claims to established facts | Candidate uncertainty is fixed to source-claim-unverified; canonical/admission/reviewer/freshness protections are preserved |

**Trust-boundary finding:** generic R1 intentionally trusts the supplied resolver roster. It cannot infer whether an arbitrary caller has falsely labelled a software project as a model release. R2 therefore accepts only the exact independently reviewed input, bindings, source identity and request hashes. Tests demonstrate that consistently relabelled caller inputs cannot pass the R2 freeze guard. This is a narrow reviewed experiment, not a universal automatic identity resolver.

## Source ownership verification

The existing source snapshot is the official Transformers v4.35.0 GitHub release, API locator `https://api.github.com/repos/huggingface/transformers/releases/127680127`:

* Revision: `f1185a4a73a03d238afce1b40456588d22520dd2`.
* Normalized source hash: `6a9d658ba8c4c7b2f351bd15d55283b01fdeaa4790ed2154eac72ef55a3266fa`.
* Ownership context: exact UTF-16 source slice **[2447,3755)**, **1,308 characters**, covering the SeamlessM4T section.
* Evidence: exact slice **[3344,3377)**, the S2TT task bullet.
* Context SHA-256: `c9f2b4a32155c336f4c04a3c4d7440cfac02f9361e9f918d9d8bc4c19ce8edc9`.

The captured section names SeamlessM4T, describes a collection of models and lists supported translation tasks including S2TT. This official software-release material is primary evidence of its release/integration description. It is not an independent reproduction of model capability, and the linked external model paper was not newly fetched.

The following are **reviewed local binding choices**, not literal canonical database fields asserted by the source: treating the described collection as a model family, choosing `local-review:*` reference names, and expressing the source claim as the `supports_capability` relationship. Exact checkpoint/release identity, canonical ids, runtime/hardware fit and independently verified performance remain unknown. S2TT translation is not silently merged with ASR/transcription.

## Immutable one-request scope

| Parameter | Frozen value |
|---|---|
| Experiment | `trace-entity-r2-one-request-001` |
| Live integration profile | `trace-entity-r2-live-v1` |
| Mapping contract / prompt | `trace-entity-mapping-r1.1` / `typed-source-relationship-r1.1` |
| Model | `deepseek-flash` |
| Thinking / tools / stream | Disabled / absent / false |
| Input/output bounds | 12,000 reserved input tokens / 2,000 maximum output tokens |
| Provider attempt limit | **One lifetime attempt**, including rejected/failed/uncertain attempts |
| Proposed expenditure ceiling | **US$0.01 total** |
| Reservation before dispatch | **Entire US$0.01**, retained on uncertain cost/accounting |
| Expected maximum Flash token cost at reviewed peak rates | US$0.006; no automatic budget extension |
| Purpose | Schema and quality compliance; no knowledge admission |

The manifest was frozen at **2026-10-25T18:47:53.501Z**. Its proposed time conditions permit explicit manual execution on **Sunday 25 October 2026**, with no automatic scheduling. Starts must precede **23:58:35 UTC**, preserving the 25-second timeout plus 60-second closing margin before midnight. This time scope is part of the **new approval request**, not a reuse of the earlier campaign's time-only amendment. No subsequent-day rollover is automatic.

Exact hashes:

```text
Manifest SHA-256:
925827ef06d0988eb21eb04720f55a6f6a78c014378e1258221f2d20529ae399

HTTP request-body SHA-256:
a273875c81010c611a12a46d10ce9b5c4ec9507ba34ba0707168c6e184217a29
```

The HTTP-body hash matches the accepted R1 offline proposal. The new manifest binds that request to its own budget, attempt, date and approval conditions. The separate R2 input hash is `4f9acee524bb9cb2d9aeb6476bb8b45bd42029980e3ec1c2ba866ad34c4e3224`; binding-roster hash is `2090a3cc3258d5bc675542a6c4a48a18e8f9a786d17e4280a759dd4e515364d4`.

## Live path, reservations and failure behaviour

R2 has its own SQLite ledger, **`D:\TRACE\local-acquisition\state\entity-r2-one-request.sqlite`**. The ledger refuses the original catalogue filename. Its single immutable proposal and single immutable approval are separate from all old campaign tables. The attempt slot has a one-attempt constraint; terminal outcomes and audit events are immutable. Concurrent connections cannot obtain a second slot. Changing an experiment id or deleting a consumed attempt is rejected.

Approval must name the exact manifest hash, US$0.01 and one attempt. The known earlier US$0.05 approval references are rejected. Until a new approval exists, credential retrieval, authenticated provider checks and inference cannot occur. The original operational catalogue is only opened with a read-only connection to verify its protected fingerprint before and after R2 commands.

After approval, the existing `HistoricalDeepSeek` transport and secure DPAPI CurrentUser mechanism are reused unchanged: fixed direct API routes, no relay, no redirects, bounded response, non-thinking body, bearer key through the private child pipe, model/balance checks and provider HTTP Date clock validation. The inherited transport's conservative available-balance floor remains US$0.018; that is a balance prerequisite, **not** authority to spend more than US$0.01. No credential was read during preparation.

The new audited transport additionally requires the exact approved HTTP body, a durable reservation, a valid time window and zero prior POST dispatches. It records only routes, timestamps and request hashes. Headers, bearer tokens and raw fetch errors are never logged.

Response/failure evidence is durably recorded **before** the postflight balance check. Request latency excludes preflight/postflight and is measured through response receipt. Known token usage settles conservatively at reviewed peak rates. Timeouts, interruption, unknown/invalid usage, model/thinking anomalies or unresolved postflight accounting retain the full US$0.01 reservation. Known pre-generation 400/401/402/429 responses can settle at zero if accounting completes, but still consume the one attempt. No failure causes a retry or regeneration.

This remains a **local** spending ledger, not a provider-side or shared-account spending guarantee. Other consumers can use the same DeepSeek account. A provider invoice is not inferred from a balance change or token estimate. Existing P0 and Cloudflare budgets are unchanged.

Current [official pricing](https://api-docs.deepseek.com/quick_start/pricing/) was reviewed: Sunday is off-peak; the proposed rates remain compatible with the pinned Flash tariff. [JSON mode](https://api-docs.deepseek.com/guides/json_mode/) and [thinking controls](https://api-docs.deepseek.com/guides/thinking_mode/) match the request. Before dispatch, recheck any pricing/model change; the code also requires a pricing review no older than 24 hours. A changed tariff/date requires a new review and proposal, not alteration of this immutable manifest.

## Validation results

**165/165 offline tests passed**, including all accepted 134 tests plus 31 R2 tests. The isolated acquisition typecheck passed. Tests use synthetic credentials/mock HTTP only; no test opens the real DPAPI credential or calls a real provider.

Coverage includes independent schema agreement, stored ownership context, reviewed-roster freezing, model/software/capability type separation, missing-context uncertainty, manifest/approval immutability, old-approval rejection, date/price/clock guards, reservation before POST, one attempt across reopen/concurrency, missing credentials/model/balance, HTTP failures, provider timeout/cancellation, interrupted recovery, usage anomalies, wrong model/thinking/tools, malformed/oversized JSON, span/type/relation/factual-promotion rejection, response capture before postflight, conservative accounting, replay/tampering, and audited route/body/credential-URL guards.

Missing-context handling is tested **offline**. The single genuine request includes ownership context and cannot establish real-model performance on a second missing-context condition. No live R2 quality, token usage, latency or cost has been measured.

## Files and operator handoff

All runtime artifacts are under `D:\TRACE\local-acquisition\reports\entity-r2\`:

| File | Role |
|---|---|
| `manifest.canonical.json` | Exact canonical bytes; file hash equals approval manifest hash above |
| `request.wire.json` | Exact HTTP-body bytes; file hash equals request hash above |
| `manifest.json`, `request.json` | LF-terminated display copies; their file hashes differ because of the final LF |
| `integration-review.json` | Source locators, context/schema/binding hashes and reviewed-binding trust boundary |
| `status.json` | Proposed/unapproved status and original-pilot preservation receipt |
| `result.json` after an approved run | Genuine provider outcome, schema/type/source review, usage, cost estimate and canonical-admission false |
| `replay.json` after offline replay | Revalidated genuine response, response hash, latency and unchanged governance |

Source changes are limited to the new `p1/entity-r2.ts`, `p1/entity-r2-review.ts`, `p1/entity-r2-cli.ts`, `tests/entity-r2.test.ts`, the isolated launcher/npm alias and this report. The accepted R1 validator/prompt/fixtures, legacy mapping/provider/campaign/time policies and original financial records remain unchanged.

Safe preparation/inspection commands:

```powershell
Set-Location 'D:\Users\fleur\The Trace Manifest\.worktrees\trace-p1-entity-r2\local\acquisition'
$env:TRACE_LOCAL_DATA_ROOT='D:\TRACE\local-acquisition'
$env:npm_config_cache=Join-Path $env:TRACE_LOCAL_DATA_ROOT 'cache\npm'
$env:npm_config_offline='true'
$env:npm_config_update_notifier='false'
npm.cmd run entity:r2 -- status
```

**Only after separate explicit owner approval of this new manifest/scope**, record its actual approval reference and dispatch once:

```powershell
npm.cmd run entity:r2 -- approve --manifest-sha256 925827ef06d0988eb21eb04720f55a6f6a78c014378e1258221f2d20529ae399 --approve-usd001 --reference '<actual-owner-reference-for-ENTITY-R2-USD0.01-one-call>'
npm.cmd run entity:r2 -- run --manifest-sha256 925827ef06d0988eb21eb04720f55a6f6a78c014378e1258221f2d20529ae399 --dispatch-one
npm.cmd run entity:r2 -- replay
```

Do not run approval/dispatch commands based on the old US$0.05 instrument. `recover` may conservatively mark a dead owner's interrupted attempt uncertain; it never requeues or grants another attempt. Successful schema compliance produces only a local review candidate, not canonical evidence.

## Current protection and decision

Actual state: **proposed, explicitly unapproved, zero attempts, zero POST dispatches, US$0.00 R2 expenditure**. The original campaign remains paused at one consumed attempt, two pending jobs and US$0.000141 conservative expenditure. Its protected fingerprint remains `0a6a3ad887e29bc01fc5dd2da301daacbdf60cc474d1f398d324a39662b61242`.

No new paid inference, DPAPI read, Cloudflare operation, Production/Preview D1 access, Cron/scheduler change, source expansion, push or merge occurred. The experiment is ready for a separate owner decision on the exact manifest and scope above.
