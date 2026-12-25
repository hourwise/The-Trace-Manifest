# P1-ENTITY-R4 — authorised live result and halted campaign

**REVISE. One genuine useful interpretation; postflight accounting unresolved; five cases unattempted.** No additional paid request or retry was made after the halt. This is a partial experiment, not a six-case accuracy result or a GO decision.

The owner explicitly approved the exact R4 manifest/profile, maximum US$0.05, at most six lifetime attempts and the immediate manual window. Approval was recorded at **2026-10-25T20:48:42.645Z**, reference `OWNER-TRACE-20261025-ENTITY-R4-USD005-6CALL`, approval SHA-256 `fd8a71a5709bb345837781875e50523654f698a8fe5f9485efef62bfdb1f81e7`.

| Identity | Preserved value |
|---|---|
| Preparation commit | `b44b0aaf03d4a672ef0987b0c023e4529590c835` |
| R3 manifest | `1fb7fb6042bc6f9ec936c4fbe6b339873866139adda562ea4cb829f852cd3628` |
| Approved R4 execution profile | `7d3ca4d7b9f05f85779a98da9b1233cd74813e298d0c07db20af1d0f12c1c3e0` |
| Paid request, audio-component-owner | `097701966c87da005128df7d71cded4182de0db7edd30fa4044de3c481a0f3cc` |
| Exact raw response | `66b35b538d085feafe1b3831d5bb805515b59f3fd89e250ee9b4d5d6561b387d` |
| Immutable evaluation | `37b546e36eea6b5e6d008b3538fb9e36f61883d5f6c24175272f399647e893e1` |

The frozen source/request/profile and executor code were not modified. This results commit adds only documentation, the small genuine-response fixture and offline regression tests. It does not alter the financial instrument, response bytes or attempt state.

## What actually ran

The system clock and current public tariff were checked; all local integrity and aggregate-budget guards passed. The API key was obtained through the established private DPAPI bridge without printing or persisting plaintext. Authenticated model availability, USD balance and HTTP Date preflight passed. The live non-thinking `deepseek-flash` request was dispatched at **20:49:03.971 UTC** on 25 October 2026, within the approved manual window.

The audit contains exactly **one inference POST** and three read-only provider GETs: model list, preflight balance and postflight balance. The exact 1,397-byte UTF-8 response was committed before parsing and scoring. There was no reasoning-content or tool-call field, and finish reason was `stop`.

The postflight accounting check then failed. The executor retained the entire US$0.008 reservation, marked the attempt `uncertain`, halted the campaign and released its run lease. No second case was dispatched. The original call was not retried. No further provider checks were made during the offline investigation.

The audit records `postflight_accounting_unresolved`, but the failed check's detailed exception and balance figures were intentionally not retained by the frozen implementation. The available evidence cannot distinguish an HTTP/transport/response error, clock/balance validation failure, or a delayed/shared-account debit discrepancy. **A balance mismatch, overcharge or particular provider failure is not established.** This observability gap must be addressed forward-only before attempting continuation; do not infer successful billing reconciliation from valid token usage.

## Source and mapping review

The response maps:

`MOSS-Transcribe-Diarize` (`model_family`, `eval:moss`) → `supports_capability` → `transcription` (`capability`, `eval:transcription`).

It retains `source_claim_unverified`. Subject, relation and object exactly match a permitted and source-supported tuple; it does not grant a canonical identity.

The unchanged source is `github:huggingface/transformers`, `release/414095490`, revision `48e4bcd72362ff4887651112dbfa8227211a393a`, raw snapshot hash `f620fcdaad2a464cc3c927fcae2dad4f221249b28f47c9ac3a15790dd773f494`. The evidence is the exact recorded source span **[4799,5325)**.

The paragraph's opening sentence attributes long-form multi-speaker transcription, diarization and timestamps to MOSS. Its next sentence describes Qwen3 as a language-model component alongside the encoder, frame merging and projector. The returned mapping correctly attaches the task to the complete MOSS model; it does not independently attribute it to that component or the Transformers software project.

| Review dimension | Observed result |
|---|---|
| JSON / generated JSON Schema | Passed |
| Strict R1.1 typed validator | Passed |
| Subject / relationship / object | Correct MOSS → supports_capability → transcription |
| Exact evidence span / aliases | Passed |
| Rejected spans / aliases | 0 / 0 |
| Unsupported assertions observed | 0 in this response |
| Strengthened baseline for this case | No resolved typed relationship |
| Additional useful interpretation | **1 source-backed review interpretation** |
| Missing-context / abstention behaviour | Not exercised by this live response |
| Canonical/editorial admission | None |

Unlike R2's single supplied tuple, this request contained four competing hypotheses: two MOSS task mappings and two Qwen3-component task mappings. The genuine response agrees with the offline expected interpretation. This is evidence of useful owner selection for this specific passage, not proof of broad inference quality or independent verification that the advertised model performs the task well. Additional deterministic prose rules might also resolve such passages; this test does not establish that a paid model is the cheapest universal method.

## Per-case disposition

| Frozen case | Actual outcome | Incremental utility evidence |
|---|---|---|
| audio-component-owner | Genuine correct response; billing uncertain | One interpretation absent from frozen deterministic baseline |
| checkpoint-purpose | Unattempted | Unknown |
| coding-owner | Unattempted | Unknown |
| image-owner | Unattempted | Unknown |
| runtime-negation | Unattempted | No live evidence for appropriate abstention |
| tools-base-distinction | Unattempted | Unknown |

The five unattempted cases are not failures, rejected outputs or model omissions. Some low-level replay placeholders contain validation flags for absent data; the explicit `unattempted` status controls their interpretation. They are excluded from the attempted-case aggregate. No aggregate population accuracy claim is appropriate.

## Tokens, latency and expenditure

| Measure | Value |
|---|---:|
| Lifetime attempts / paid POSTs consumed | 1 / 1 |
| Unattempted slots | 5, blocked by campaign halt |
| Input tokens | 2,619 |
| Output tokens | 225 |
| Total / input cache-hit tokens | 2,844 / 0 |
| Recorded response latency | 2,196 ms |
| Sunday token-based provider estimate | **US$0.00052785** |
| Rounded-up conservative peak token estimate | **US$0.001056** |
| Retained R4 ledger reservation | **US$0.008** |
| Actual provider debit / invoice | **Unreconciled** |

Latency is measured through response receipt, including local dispatch checks, excluding preflight and postflight; it is not pure model-generation time. The Sunday estimate is `(2619 × 0.15 + 225 × 0.60) / 1,000,000`, using the reviewed [official tariff](https://api-docs.deepseek.com/quick_start/pricing/). The peak estimate is rounded up to whole micro-USD. Neither is an independently verified provider invoice.

US$0.008 is a retained conservative liability, not proof that the provider charged that amount. Because only one useful interpretation was observed, the token-estimated cost per useful interpretation is US$0.00052785 and the retained-liability aggregate is US$0.008 per useful interpretation; **actual billed cost per useful interpretation is unknown**. The immutable analysis also retains its peak token estimate; do not conflate that field with the larger retained reservation.

Including original/R2 ledger charges of US$0.000689, total locally accounted charges/liability are US$0.008689, below the unchanged daily ceiling. No budget increase, automatic top-up, released reservation or additional spend authority was created. Provider-side account-wide guarantees remain unavailable.

## Engineering decision and next action

**REVISE the execution/accounting path before further paid evaluation.** One response demonstrates a useful, correctly typed, source-grounded interpretation beyond the frozen baseline. The unresolved postflight check and five untested cases prevent GO. The observed mapping does not justify redesigning or weakening the entity contract.

The next bounded work should diagnose reconciliation using explicitly authorised read-only evidence, add safe categorical postflight-failure telemetry and preserve the current immutable audit. No raw secrets, headers or credential-bearing exceptions should be logged. Any implementation/window/continuation change requires separate review of a forward-only instrument; do not edit the approved profile, clear the uncertain attempt, retry it or reset six-case lifetime accounting. This delivery does not implement or run a continuation.

## Offline validation and preservation

The genuine response is preserved in `fixtures/entity-r4/recorded-live-response.json`, labelled as a completed live request. Three new offline regressions check exact identities/spans, genuine source ownership, deterministic analysis/usage/cost replay, continued billing uncertainty and rejection of a correctly quoted but wrong component owner. They never contact the provider or retrieve credentials. **All 219 offline tests passed**, including the prior 216 and these three genuine-response regressions. Isolated acquisition TypeScript validation passed. Detailed log: `D:\TRACE\local-acquisition\reports\entity-r4-live-result-tests.log`.

Read-only source-review receipt: `D:\TRACE\local-acquisition\reports\entity-r4\source-review.json`. It records the human source comparison and preserved R4 logical-state hash `41100a2e3222038c0a44892b02ac107e12af8a4b8e89da7331423c71742a36be`. Offline replay reproduces the immutable evaluation without provider access.

Original/R2 combined protection remains `e4f6bebde01561b1e59f6c313beb2f36333560570c896bc11de86ebb470b5652`. Their sources, rejected/genuine responses, approvals and financial ledgers remain unchanged. All new runtime data, evidence, logs and temporary files remain on D:. No catalogue expansion, canonical admission, Cloudflare/D1 operation, Cron/scheduler change, push, merge or deployment occurred. STOP-BURN remains active.
