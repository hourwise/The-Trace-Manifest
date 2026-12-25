# P1-ENTITY-R2 — approved single-request results

**COMPLETED_REVIEW_ONLY — one genuine paid request, contract compliance passed, no canonical admission.**

Owner approval was recorded as `OWNER-TRACE-20261025-ENTITY-R2-USD001-1CALL` after the owner explicitly approved the new R2 spend. This authorises the frozen manifest's maximum US$0.01 and one lifetime attempt, independently of the old three-job campaign. The HTTP request started at **2026-10-25T19:03:35.115Z**, inside its approved Sunday manual window.

| Identity | SHA-256 |
|---|---|
| Approved R2 manifest | `925827ef06d0988eb21eb04720f55a6f6a78c014378e1258221f2d20529ae399` |
| Dispatched HTTP body | `a273875c81010c611a12a46d10ce9b5c4ec9507ba34ba0707168c6e184217a29` |
| Genuine stored response | `cad85aeb6d7aa736115f1866cf483c849495eed5da145ad45fb5b85082287ca8` |

The request body and approved manifest were not changed during execution. The genuine response remains stored in the separate R2 ledger, with an offline replay and source-review receipt. No provider resend was made.

## Preflight issue and scoped remediation

The initial execution stopped during credential preflight, before reservation, provider HTTP checks or inference. A read-only diagnosis found that the encrypted file existed with the expected current-user owner/protected ACL, but Windows PowerShell 5.1 module autoloading failed. Its inherited `PSModulePath` listed the desktop's bundled PowerShell 7 modules before the native Windows PowerShell security module, producing `CommandNotFoundException` / `CouldNotAutoloadMatchingModule`.

The fix changes only the private credential child environment: remove case-insensitive inherited module-path variants and use the native `SystemRoot\System32\WindowsPowerShell\v1.0\Modules` directory. The parent/global environment, execution policy, credential file, ACLs, DPAPI mechanism, redirected private pipe, model contract, request and spending/time conditions remain unchanged. Installed Windows modules may reside on C:; TRACE source, data, caches and temporary processing remain on D:.

The private credential smoke check emitted only a success boolean. No key, ciphertext, raw child error or credential-bearing header was printed or persisted. After the fix, provider model availability, USD balance and HTTP Date clock checks passed. The paid execution made three authenticated read-only GETs (model list, preflight balance, postflight balance) and **exactly one** audited inference POST.

The failed preflight consumed **zero** paid attempts. The subsequent successful request consumed the single lifetime slot. The original financial approval and all frozen request artifacts remain unchanged; no additional approval or budget extension was needed for the scoped host compatibility fix.

## Genuine mapping and source comparison

The model returned:

```json
{
  "schema_version": "trace-entity-mapping-r1.1",
  "status": "candidate",
  "subject": {
    "ref": "local-review:model-family:seamlessm4t",
    "kind": "model_family",
    "alias": "SeamlessM4T"
  },
  "relation": "supports_capability",
  "object": {
    "ref": "local-review:capability:speech-to-text-translation",
    "kind": "capability",
    "alias": "Speech-to-text translation"
  },
  "evidence": {
    "start": 3344,
    "end": 3377,
    "quote": "Speech-to-text translation (S2TT)"
  },
  "uncertainty": "source_claim_unverified"
}
```

| Evaluation | Finding |
|---|---|
| JSON parse / JSON Schema | Passed the independent Ajv check |
| Typed R1 validator | Passed; no type, ref, alias or relationship errors |
| Subject | Correct supplied local model-family reference and source-grounded alias |
| Relation | Correct permitted `supports_capability` relation |
| Object | Correct capability reference and permitted full source alias |
| Evidence | Exact original source span `[3344,3377)` |
| Rejected spans / entity values | **0 / 0** |
| Unsupported factual assertions observed | **0** in this closed-schema response |
| Thinking / tools | No reasoning-content field, reasoning-token usage or tool call; non-thinking guards passed |
| Mock comparison | Same semantic tuple, different allowed alias: mock used `S2TT`; live used the full task name |
| Governance | Unadmitted, not accepted, freshness unknown, unverified, canonical subject id null |

The comparison used the unchanged captured Transformers v4.35.0 release, source revision `f1185a4a73a03d238afce1b40456588d22520dd2`, normalized hash `6a9d658ba8c4c7b2f351bd15d55283b01fdeaa4790ed2154eac72ef55a3266fa`. Its exact 1,308-character SeamlessM4T section supplies the ownership context. No new source retrieval was necessary.

The source supports the reported task statement and the reviewed binding proposal. Matching the source, schema and offline fixture is **not independent factual verification**, canonical identity resolution or a benchmark of model capability. The local model-family abstraction/ref names remain reviewed inputs. This single context-present sample does not measure real-model behaviour when context is missing; that case was tested only offline. Broader extraction accuracy and throughput remain unmeasured.

The local review candidate id is `95ff9eb7c0b1599dcdff377de113df44204c9a05a4a0749fb15e331f324e2fb7`, matching the R1 fact identity despite the equivalent alias choice. The genuine response is recorded separately from the mock; no mock output was relabelled as live evidence.

## Tokens, latency and expenditure

| Metric | Observed value |
|---|---:|
| Genuine paid POSTs / lifetime attempts | **1 / 1** |
| Input tokens | **1,325** |
| Output tokens | **125** |
| Total tokens | **1,450** |
| Cache-hit input tokens | **0** |
| Request latency | **1,224 ms** through response receipt, excluding preflight/postflight |
| Initial reservation | **US$0.01** |
| Settled conservative ledger charge | **US$0.000548** |
| Calculated Sunday provider token cost | **US$0.00027375** |
| Billing uncertainty / postflight reconciliation issue | **false / false** |

The Sunday estimate uses `(1325 × 0.15 + 125 × 0.60) / 1,000,000`; the ledger uses peak rates and rounds up to whole micro-USD. The [reviewed provider tariff](https://api-docs.deepseek.com/quick_start/pricing/) supports those rates. Neither calculation is an independently reconciled provider invoice or an account-wide spending guarantee. Other consumers can share the account.

Unused reservation is not authority for another request. The attempt slot is consumed permanently, including across restart. No further paid calls were made or scheduled.

## Regression and evidence

The scoped environment fix adds four regressions: native-module selection, case-insensitive variable handling, failure on missing/nonlocal runtime, and preservation of private-pipe/DPAPI/ACL/execution-policy protections. A small permanent **genuine-response** fixture adds one regression for the actual response bytes, both validators, exact span, permitted alias variation and unverified status. All **170 offline tests** and the isolated acquisition typecheck passed after these additions. Tests use mocks/recordings and make no provider calls.

Runtime evidence remains under `D:\TRACE\local-acquisition\reports\entity-r2\`:

* `manifest.canonical.json` and `request.wire.json`: original exact approved/dispatched bytes.
* `result.json`: genuine run outcome, usage, ledger charge and review-only candidate.
* `replay.json`: independent stored-response revalidation, without provider access.
* `source-review.json`: agent source comparison, semantic/mock differences and protected-state proof; no editorial acceptance.
* `status.json`: final one-attempt state and original-pilot preservation receipt.

The separate ledger is `D:\TRACE\local-acquisition\state\entity-r2-one-request.sqlite`. The original campaign remains paused with its original failed response, one old attempt, two pending jobs and US$0.000141 ledger expenditure. Its protected logical-state hash is still `0a6a3ad887e29bc01fc5dd2da301daacbdf60cc474d1f398d324a39662b61242`.

No canonical admission, Production/Preview access, Cloudflare operation, Cron/scheduler change, source expansion, push, merge or deployment occurred. STOP-BURN protections remain active. The result establishes successful typed-contract compliance for **one reviewed sample**, sufficient to inform the next design decision without authorising further inference.
