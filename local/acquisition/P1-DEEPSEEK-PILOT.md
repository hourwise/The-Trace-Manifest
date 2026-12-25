# P1 DeepSeek three-job quality pilot preparation

Subsequent execution: the owner approved a separate Sunday-only manual window amendment. The live pilot ran immediately and paused after one mapping failed the unchanged entity validator. See [the audited execution and source-review report](P1-DEEPSEEK-PILOT-RESULTS.md). The preparation state below is the historical pre-approval record.

Prepared 25 October 2026 from P1 commit `c348b3d089bf384f6917376b166205f0a49c575d`. This work does not start P2, fetch additional source content or activate a paid campaign. STOP-BURN remains active.

## Actual state before approval

* Dedicated local credential was provisioned by the owner through the hidden PowerShell prompt. Its DPAPI CurrentUser encrypted file is `D:\TRACE\local-acquisition\state\deepseek.dpapi`. It is not a Windows Credential Manager entry. The file has a protected current-user ACL; plaintext is used only in the private child pipe/provider request memory. No key was printed, logged, committed or placed in an environment variable. Use Provision again for rotation; DPAPI requires reprovisioning on a different account/machine.
* Authenticated read-only preflight passed at **2026-10-25T16:35:36.484Z**. It made exactly two GET requests: `/models` and `/user/balance`. The account exposes `deepseek-flash` and a usable USD balance. The numerical balance is in the local receipt, not this Git document. No inference request was made.
* Campaign `trace-deepseek-quality-usd005-001` is **proposed**, `explicitly_approved:false`, configured ceiling **US$0.05**, expenditure **US$0.00**, zero request ledger entries. Three jobs are pending. The original £2 proposal remains proposed with seven pending jobs and no approval. The £5 allocation is not activated.
* Windows scheduling remains unregistered/disabled. No Cloudflare connection, Cron/configuration change, source-registry expansion, push, merge or deployment occurred.

## Independent provider and ledger review

The direct local adapter uses fixed `https://api.deepseek.com` routes, bearer authentication, a 64 KiB response cap, no redirects and a 25-second timeout. The request is a non-streaming Chat Completions JSON body with `model:'deepseek-flash'`, `thinking:{type:'disabled'}`, JSON-object response format, no tools and 2,000 output tokens. The prompt/input guard caps the reserved input at 12,000 tokens. Exact source-bullet UTF-16 offsets and quote, closed release labels and supplied source aliases are validated after response. Full historical bodies stay local; the existing request sends only the bounded bullet/aliases and system/schema instructions.

This is a **release-change mapping test**, not yet a broad capability-fact extraction benchmark. Schema/span validity does not prove a label is factually appropriate, nor that a model is independently good at a task. Existing request format was checked against official docs and mock HTTP assertions; live POST acceptance remains untested until separately approved paid dispatch.

The existing implementation already reserved before dispatch, persisted one attempt, retained uncertain billing, paused on failure and replayed stored responses. Preparation closes the following gaps without changing the P0 or Cloudflare budgets:

* Three calls are now a **lifetime pilot cap**, rather than just a per-invocation sample size. Queue membership and input/request hashes must match the immutable three-job manifest before credential access. Repeated invocation cannot expand the sample or resend attempted jobs.
* The active state alone is insufficient: recorded explicit approval must match the immutable campaign ceiling. An atomic global in-flight guard and the campaign/aggregate group ceilings still apply.
* A dedicated GET-only inspection method discards its in-memory key before returning. It cannot leave the adapter ready for inference. Invalid/NaN provider dates fail closed.
* The HTTP adapter enforces the complete no-tool/non-thinking JSON request shape and combines caller cancellation with its own timeout. No generic retry exists.
* Credential provisioning rejects C:, root/path escapes and reparse points, creates a protected current-user ACL and performs encrypted-file replacement. CLI read failures are sanitized.
* Durable request start times permit report correlation and token-based cost estimates. Source/review states remain unchanged.

Existing P0 US$0.05/day and US$0.25 lifetime limits and cloud editorial/public budgets are unchanged. The separate pilot is limited to at most three US$0.006 reservations (**US$0.018**) even though its explicit approval ceiling is US$0.05. Uncertain requests retain their entire reservation and cannot be automatically retried. A known failure or invalid response pauses the pilot, so it may stop after fewer than three calls. All consumed attempts count toward the three-call lifetime cap, including failed/uncertain attempts.

## Current documentation compatibility

Reviewed public primary sources on 25 October 2026:

* [Models and pricing](https://api-docs.deepseek.com/quick_start/pricing/): Flash peak cache-miss input/output 0.30/1.20 USD per million tokens, cache-hit input 0.006; off-peak rates are half. Reservations retain peak pricing.
* [Model listing](https://api-docs.deepseek.com/api/list-models/): authenticated `GET /models`; the live check found the exact required model id.
* [Balance contract](https://api-docs.deepseek.com/api/get-user-balance/): `is_available`, `balance_infos[]`, currency and string total balance; the live check validated a USD entry.
* [Thinking toggle](https://api-docs.deepseek.com/guides/thinking_mode/): explicit disabled mode is necessary because thinking is on by default.
* [JSON output](https://api-docs.deepseek.com/guides/json_mode/): JSON-object response format and JSON instructions in the prompt match the prepared request.

No authenticated pricing endpoint was established. Pricing compatibility is a dated documentation review, not a claim that `/models` reports a tariff or that a free call proves the POST format. Provider-side invoice reconciliation and account-wide spending prevention are not available through this local ledger. Other consumers may share the account. Read-only balance changes alone cannot establish per-request cost.

## Fixed selection from the existing ten jobs

All three come from the stored public Transformers v4.35.0 release, revision `f1185a4a73a03d238afce1b40456588d22520dd2`, [GitHub release API locator](https://api.github.com/repos/huggingface/transformers/releases/127680127). Stored source hash: `6a9d658ba8c4c7b2f351bd15d55283b01fdeaa4790ed2154eac72ef55a3266fa`.

| Job id prefix | Exact supplied bullet | Source span [start,end) | Review focus |
|---|---|---|---|
| `0bb3a507df8d` | Speech-to-text translation (S2TT) | 3344, 3377 | Preserve advertised task support; no independent performance assertion |
| `266332c742b4` | Fuyu: improve image processing  by @molbap in #27007 | 2391, 2443 | Ambiguous improvement; avoid inventing a verified bug fix, speed or quality gain |
| `32b62b487a88` | Safetensors serialization by default  by @LysandreJik in #27064 | 6841, 6904 | Default-behaviour change; do not infer universal safety guarantees |

The manifest contains full ids, source/input hashes and request hashes. Its SHA-256 is `dbc6d8c2f1c0c74adcfef8e1ae03117472666b4acf08800e33f5d1eb39a2c1c1`. Three existing queue rows were reassigned, not copied; the total prepared job count remains ten. No new source record or inference input was acquired.

## Commands and explicit stop

The following inspection commands are safe before spending approval:

```powershell
Set-Location 'D:\Users\fleur\The Trace Manifest\.worktrees\trace-local-ingest-p1-operational\local\acquisition'
$env:TRACE_LOCAL_DATA_ROOT='D:\TRACE\local-acquisition'
$env:npm_config_cache=Join-Path $env:TRACE_LOCAL_DATA_ROOT 'cache\npm'
powershell.exe -NoProfile -File p1/launch.ps1 -Command pilot-status
# Repeats two authenticated GETs, never an inference POST:
powershell.exe -NoProfile -File p1/launch.ps1 -Command provider-check
```

**Do not run the following activation/dispatch commands before the owner explicitly approves this US$0.05, maximum-three-call pilot.** An API key and read-only preflight success are not spending approval.

After that approval, use its actual reference; do not reuse an unrelated £2/£5 proposal as approval:

```powershell
powershell.exe -NoProfile -File p1/launch.ps1 -Command campaign-activate --campaign trace-deepseek-quality-usd005-001 --approve-paid-historical --reference '<actual-owner-approval-reference-for-USD0.05-three-calls>'
powershell.exe -NoProfile -File p1/launch.ps1 -Command campaign-run --campaign trace-deepseek-quality-usd005-001 --approve-paid-historical
powershell.exe -NoProfile -File p1/launch.ps1 -Command pilot-status
```

The unchanged execution window is **22:00–00:45 UTC**, including the existing timeout/closing margin. On 25 October 2026 London is on GMT, so the next opening is 22:00 London time. Outside that window the command sends zero inference requests. No task or wake-up is installed. Activation needs the reviewed tariff within 24 hours; execution also enforces tariff age. If these checks expire, stop for a new review rather than editing immutable ledger/configuration rows.

## Expected evidence after an approved run

All files remain on D: under the configured root:

| File/state | Expected output |
|---|---|
| `reports/deepseek-read-only-preflight.json` | Model, usable balance, date, two GETs and zero inference requests |
| `reports/deepseek-quality-pilot-preparation.json` | Proposed USD ceiling, frozen three-job selection and manifest hash |
| `reports/deepseek-quality-pilot-results.json` | At most three request ids, one attempt each, source bullets, returned mappings, schema/span validity, token/cache usage, duration, ledger cost, calculated token cost and errors |
| SQLite campaign request/metrics/start-time tables | Durable reservations, settled or uncertain costs, response hashes, pause/replay state |

The results file is generated by `pilot-status` now and refreshed after dispatch. Before approval it contains zero requests and zero cost. There is no claim of measured live quality yet. After an approved run, compare each mapping against the original source span and nearby release context; report label appropriateness separately from schema/span adherence. Flag false capability/performance assertions and ambiguous mappings for human review. Tokens and latency come from the provider response/local clock. Calculated off-peak token cost is an estimate from reported usage and reviewed rates; the ledger remains conservatively charged at peak rates. Do not call either an independently reconciled provider invoice.

Pause and inspect on any failure. Re-running does not retry a consumed request. Replay is offline:

```powershell
powershell.exe -NoProfile -File p1/launch.ps1 -Command campaign-pause --campaign trace-deepseek-quality-usd005-001
powershell.exe -NoProfile -File p1/launch.ps1 -Command campaign-replay --request '<stored-request-id>'
# Close after review and return to ordinary deterministic mode:
powershell.exe -NoProfile -File p1/launch.ps1 -Command campaign-close --campaign trace-deepseek-quality-usd005-001
```

## Validation

The isolated acquisition typecheck passed. All **114 offline tests passed**, including the original 108 and six new pilot tests. New coverage proves exact three-job selection/provenance and idempotent preparation, no proposed-mode credential access, three-attempt lifetime enforcement, rejection of queue/input changes before preflight, separate approval amounts, uncertain-cost retention across reactivation, GET-only checks/key disposal/clock validation and request-shape invariants. No test uses the provisioned credential or paid provider.

No paid inference has occurred. The owner must still approve this specific pilot before dispatch.
