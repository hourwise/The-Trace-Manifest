# ENTITY-R4-R1 — postflight accounting investigation and diagnostic remediation

**Historical cause: UNKNOWN. Diagnostic remediation: implemented and tested offline. R4 remains halted; continuation is not authorised.** No provider call, credential access, paid request, financial-record update or reservation release occurred in this mission. Public documentation review is separate from provider/account access.

The work starts at `19de6945f5fbf1467ff087a5495fa6a9adf9ff9e`, on separate branch `codex/trace-entity-r4-r1-accounting`, worktree `D:\Users\fleur\The Trace Manifest\.worktrees\trace-entity-r4-r1-accounting`. The commit containing this report is the local remediation commit, available with `git log -1 --format=%H`. No merge is required or performed.

## Established sequence and root-cause limits

The investigation uses the original R4 SQLite database through a read-only handle, revalidates its schema, audit chain, frozen profile, requests and genuine response, and checks the original/R2 protection proof. It never invokes credential code or provider transport.

| UTC on 25 October 2026 | Established event |
|---|---|
| 20:48:42.645 | Specific R4 owner approval recorded |
| 20:49:01.233 | Model-list GET dispatched |
| 20:49:02.062 | Preflight balance GET dispatched |
| 20:49:02.360 | Preflight passed: model, HTTP clock and sufficient USD balance |
| 20:49:02.909 | One lifetime attempt and US$0.008 reservation committed |
| 20:49:03.265 | Dispatch intent committed |
| 20:49:03.971 | Exact frozen inference POST dispatched |
| 20:49:05.461 | Genuine raw response committed; recorded latency 2,196 ms |
| 20:49:05.563 | Valid, useful MOSS-to-transcription interpretation recorded |
| 20:49:05.911 | Postflight balance GET dispatched |
| 20:49:06.198 | Generic `postflight_accounting_unresolved` event recorded |
| 20:49:06.207 | Attempt became terminal `uncertain`; full 8,000 micro-USD retained |
| 20:49:06.210 | Run lease released; five cases remained unattempted |

The complete 15-event sequence and source hashes are in `D:\TRACE\local-acquisition\reports\entity-r4-r1\investigation-v1.1.json`. The earlier preliminary `investigation.json` is retained; v1.1 broadens the failure boundary to include proof persistence without changing the historical cause or financial evidence.

**The actual failed operation cannot be recovered from the available R4 artifacts.** The frozen catch block spans both `provider.postflight(...)` and the transaction that stores its success receipt. Therefore even a failure to persist a successful provider check could produce the same generic event. The provider balance body, postflight HTTP status/completion, precision, observed debit, exception category and failure stage were not retained. The private in-memory balance was cleared when the provider was disposed.

Confirmed defect: the generic catch lost information needed to distinguish transport/status, decoding/JSON, provider clock, USD schema, precision, debit comparison and diagnostic persistence failures. No evidence establishes an overcharge, wrong tariff, actual USD rounding, delayed billing or unrelated spending as the specific cause. Valid model usage and a successful source mapping do not reconcile an account debit.

## Precision, rounding, timing and shared consumption

The old code converts balance strings with `Number(...)`, discarding their lexical decimal precision, then requires the observed decrease to match the token estimate within **ten micro-USD**, or US$0.00001. The [official balance API documentation](https://api-docs.deepseek.com/api/get-user-balance/) defines string-valued balances and illustrates two decimals for CNY; it does not guarantee USD precision, update latency, exclusive consumption or request-level debit attribution. That example is not evidence of the actual R4 USD response format.

The genuine token estimate is US$0.00052785. With synthetic cent-rounded balances showing the same value before and after, the old comparison rejects the difference even though such a debit could be hidden by display rounding. Synthetic six-decimal balances can reconcile that sub-cent debit. These demonstrate a conditional weakness of the old assumption, not the historical cause.

Other separately tested possibilities are a debit not yet visible, unrelated account consumption, credits/increases, inconsistent USD rows or components, invalid responses and transport failures. A valid HTTP Date only checks clock proximity; it cannot prove account usage has finished updating. Small binary floating-point differences also should not decide a monetary boundary; the new comparison uses exact integers.

The ten-micro-USD tolerance is **not widened**. The new policy treats lexical display quantum as a conservative comparison interval and requires the whole interval to fit inside that tolerance before reporting evidence consistency. Coarse precision, stale or missing evidence, a boundary interval, or unexplained movement remains fail-closed. Displayed precision is not a guarantee of internal provider resolution, and even matching display evidence is not a verified invoice or proof that no other account consumer was active.

## Implemented forward-only diagnostic component

New policy: `trace-postflight-accounting-r1.1`. New record schema: `trace-postflight-diagnostics-r1.1`. The implementation is in `p1/postflight-r1.ts` and `p1/postflight-journal-r1.ts`. It has no provider, credential, inference-dispatch or financial-writer import. A future separately authorised adapter can inject a balance-only transport. This mission's CLI injects synthetic receipts only and blocks network access.

The component records baseline and postflight stages for transport, HTTP status, bounded UTF-8 body, JSON, clock, USD balance schema, precision, usage/timing evidence, reconciliation and completion. It distinguishes a failure to obtain accounting evidence from insufficient or conflicting evidence. Persistence failure has its own sanitised category; if durable diagnostics cannot be written, the component throws a sanitised failure and cannot report successful reconciliation.

Diagnostics preserve operation/request identity, local timestamps, safe HTTP status, byte count, clock skew, precision and bounded **relative** debit evidence. They do not store credentials, authorization headers, raw exceptions, response bodies, absolute account balances, grants or top-up totals. Large account movements are classified without retaining their exact amount. A strict runtime allowlist prevents arbitrary text from entering either records or outcomes.

USD strings are parsed exactly into integer pico-USD, with bounded length and up to nine fractional digits. Missing, negative, numeric/coerced, exponent-form, duplicate, contradictory or unsupported-precision evidence is rejected categorically rather than silently rounded. Tokens, cache usage and total usage must be consistent. A response hash and correctly ordered baseline/response/postflight timing bind the comparison to a single frozen request. The baseline cannot be replaced after inference.

The separate append-only diagnostic SQLite journal uses WAL/FULL durability and hash-chained records. Schema drift, unsafe fields, corrupted hashes or immutable-record modifications fail closed. Interruption recovery refuses a live process, records unavailable accounting evidence for abandoned sessions and retains the liability. Late transport completion cannot overwrite a recovered terminal outcome. Offline replay rechecks relative evidence and returns no redispatch or credential authority.

Every outcome explicitly carries `reservation_action: retain_full`, 8,000 micro-USD, zero historical financial updates and `continuation_authorised: false`. A successful synthetic reconciliation therefore does not release the original uncertain reservation. These diagnostic labels are not additional reservations and must not be summed as financial expenditure.

## Preserved evaluation and financial evidence

| Preserved instrument | SHA-256 |
|---|---|
| R3 request manifest | `1fb7fb6042bc6f9ec936c4fbe6b339873866139adda562ea4cb829f852cd3628` |
| Approved R4 execution profile | `7d3ca4d7b9f05f85779a98da9b1233cd74813e298d0c07db20af1d0f12c1c3e0` |
| R4 code/dependency identity | `17e018cc4ef1fec31878f5f6f8bdc2af2e7cdc1c41f76bc17e243dda2d9d7668` |
| R4 approval | `fd8a71a5709bb345837781875e50523654f698a8fe5f9485efef62bfdb1f81e7` |
| Genuine MOSS response | `66b35b538d085feafe1b3831d5bb805515b59f3fd89e250ee9b4d5d6561b387d` |
| R4 complete logical state | `41100a2e3222038c0a44892b02ac107e12af8a4b8e89da7331423c71742a36be` |
| Original/R2 preservation proof | `e4f6bebde01561b1e59f6c313beb2f36333560570c896bc11de86ebb470b5652` |

All 16 source files bound by the approved R4 code identity remain unchanged, including its launcher, provider, executor and financial ledger. The only existing source configuration edited is `local/acquisition/package.json`, which adds a separate offline command and is not in that frozen code bundle. The new launcher keeps the existing D: storage checks and cache policy without modifying the old launcher.

The genuine MOSS → supports_capability → transcription result remains source-claim-unverified, review-only and unadmitted. Its exact span, raw response, usage, evaluation and source identity reproduce. There is still one paid lifetime attempt, one uncertain US$0.008 liability and five unattempted cases. No old approval, financial entry, terminal state, response or package has been rewritten.

## Five-case continuation proposal

`continuation-proposal.json` is a proposal only, with no active window, approval or dispatch path. Its canonical SHA-256 is **`04cb07d4db09adfb5f02e1bdfba909d1a22624b36b467a0024faaf6df390535e`**. It binds the parent state/approval, original manifest and diagnostic implementation identity `02dcdf02c95e7cb1a55bdb6089ccb4c53bda0b1ef4aaf82194de416bafe84816`. It excludes the consumed MOSS request and preserves these five requests:

| Case | Exact original request SHA-256 |
|---|---|
| checkpoint-purpose | `58150807b2316a56342be0737185d0b0564f5443020c2303ffb88b1d7ea197ff` |
| coding-owner | `835b55824d25ae8f9d200ef42aa57cb22d190411554ad7716c4a599ae1b2901e` |
| image-owner | `0c1b6853d2caefb6ca318352c36902844bdf5de410d7cc9f0578bb0ad81e2d71` |
| runtime-negation | `cb093cd6d552948c38f764b06759f8ae61e6546cef6d8f2e1325639a02c1cc23` |
| tools-base-distinction | `76889eac06ea6d8ca851907949321d7848903d6e7f9956e09f22a5ce5a6b36f6` |

The parent limit remains **six lifetime attempts total**, with one already consumed and no retry. The proposal permits at most five additional attempts, one per remaining case, concurrency one, `deepseek-flash`, non-thinking and unchanged token bounds. Five new reservations are at most **US$0.04**. Keeping the old US$0.008 liability gives at most **US$0.048** combined campaign reservations under the original US$0.05 ceiling. Including prior original/R2 charges gives US$0.048689 of known local charges and maximum reservations. The US$0.05 daily and US$0.25 lifetime limits remain; all consumers must be rechecked before every reservation.

Safe continuation is technically possible only after separate review and explicit owner authorisation **following this stop condition**, a finite immediate manual UTC window, a fresh model/tariff check, and adequate fresh accounting evidence. The original window is informational and is not silently reused or rolled forward. No overnight scheduling restriction is introduced. The retained historical uncertainty must be explicitly acknowledged and fully budgeted, not cleared.

The diagnostic component is implemented, but a separately reviewed continuation executor/approval adapter remains an integration gate. The original R4 executor correctly refuses to resume its uncertain terminal attempt. A future forward-only adapter must inherit both the consumed slot and full liability, prevent duplicate attempts across parent/continuation state, use these exact five hashes and stop on insufficient/conflicting evidence or quality failure. The current CLI has no activation, paid-run or continuation command. Existing approval cannot authorise it.

## Offline operation and validation

Run from this worktree's `local\acquisition` directory:

```powershell
$env:TRACE_LOCAL_DATA_ROOT='D:\TRACE\local-acquisition'
$env:npm_config_cache='D:\TRACE\local-acquisition\cache\npm'
$env:TEMP='D:\TRACE\local-acquisition\tmp'
$env:TMP=$env:TEMP
$env:TMPDIR=$env:TEMP
npm.cmd run entity:r4:r1 -- investigate
npm.cmd run entity:r4:r1 -- fixtures
npm.cmd run entity:r4:r1 -- replay
npm.cmd run entity:r4:r1 -- proposal
```

The eight balance scenarios are clearly labelled synthetic and are not inferred historical account balances. Two precise sub-cent examples produce consistent accounting evidence; coarse, delayed, credit or unrelated-spending cases remain blocked. Replay uses stored sanitised diagnostics only. The CLI verifies unchanged historical fingerprints before and after each command and writes under `D:\TRACE\local-acquisition\reports\entity-r4-r1\`. It neither opens a historical database for writes nor reads the DPAPI file. TEMP/TMP, npm/HF/model caches and the new diagnostic journal remain on D: under the existing storage ceiling/headroom policy.

The regression suite covers exact sub-cent arithmetic, unchanged tolerance, coarse precision, transport/HTTP/body/UTF-8/JSON/clock/schema failures, missing/contradictory evidence, unrelated spending, secret redaction, transient/permanent diagnostic persistence failure, process interruption, immutable/replayed diagnostics, retained reservations, five-case budget inheritance and rejection of activation/dispatch commands. **All 241 offline tests passed**: the prior 219 plus 22 new accounting regressions. Isolated acquisition TypeScript validation passed. Detailed log: `D:\TRACE\local-acquisition\reports\entity-r4-r1-tests.log`.

The actual offline investigation, synthetic fixture run, persistent diagnostic replay and proposal generation succeeded on D:. Each verified that R4 still has one consumed attempt and the unchanged US$0.008 liability, with the same parent financial/response fingerprints. All eight synthetic scenarios produced their expected categories; only the two sufficiently precise matching cases reported consistent accounting evidence. No real balance was fetched or inferred.

The mission performed no paid calls, credential access, Production/Preview operations, Cloudflare changes, scheduling, source-registry expansion, push or merge. R4 is not resumed. STOP-BURN remains active.
