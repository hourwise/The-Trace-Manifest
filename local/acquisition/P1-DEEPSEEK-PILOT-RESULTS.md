# DeepSeek manual pilot — 25 October 2026

**Outcome: PAUSED_VALIDATION_FAILURE. One paid attempt, zero accepted mappings, two fixed jobs unattempted.** The pilot ran immediately under the owner's separately recorded time-only amendment. It did not wait for 22:00. Its existing stop-on-validation-failure control then paused the campaign.

## Approval and time policy audit

Owner reference: `OWNER-TRACE-20261025-DS-USD005-3CALL`. The original financial approval JSON remains byte-identical, including its earlier recorded `owner-chat-2026-10-25-USD0.05-maximum-three-fixed-calls` reference. The owner-supplied formal reference is linked by the new amendment rather than replacing that original record.

The append-only amendment `OWNER-TRACE-20261025-DS-USD005-3CALL-TIME-ONLY` was recorded at **2026-10-25T17:25:41.845Z**. It applies only to the manual three-job campaign `trace-deepseek-quality-usd005-001`, only on Sunday 25 October 2026, and expires at 2026-10-26T00:00:00Z with the existing timeout/closing margin. It records original approval/configuration hashes, current pricing review, scope and `financial_changes:false`. Separate append-only request-window receipts link attempted requests to it.

| Preserved identity | SHA-256 |
|---|---|
| Original approval JSON | `64b01efa9f44a5b1b0d29a5818f5a9e25641fde666caa23444ff087761d29177` |
| Original campaign configuration | `284b40b4cb8e19c8c758624b45149bf69d8d5005d21b8a435d0f23d504e717c7` |
| Frozen three-job manifest | `dbc6d8c2f1c0c74adcfef8e1ae03117472666b4acf08800e33f5d1eb39a2c1c1` |

The code requires an explicit `--window-amendment` on manual dispatch. Default `inWindow`, nightly scheduling, provider HTTP Date verification, tariff age, clock rollback, finite budgets, credential access and validation were not bypassed. No original approval, request or response record was edited to make a rejected result pass.

[Official pricing](https://api-docs.deepseek.com/quick_start/pricing/) was rechecked: all Sunday hours are off-peak; Flash off-peak input/cache-hit/output rates are 0.15/0.003/0.60 USD per million tokens. Peak rates remain the conservative reservation/ledger basis.

## Validation and execution

Before live dispatch, the isolated typecheck and all **117 offline tests passed**. Three new amendment regressions prove preserved approval/configuration, append-only audit records, unchanged default windows, date/clock/closing boundaries, campaign isolation, explicit authority and three-attempt lifetime enforcement. A test initially placed execution before its fixture tariff review; the fixture chronology was corrected while retaining the tariff/clock guards.

Authenticated model/balance/clock preflight passed immediately before dispatch; a separate read-only receipt was captured at 17:25:44.063Z. The existing runner then repeated its own preflight. Credentials remained private to the DPAPI child pipe and provider request memory.

The executed manual command was:

```powershell
powershell.exe -NoProfile -File p1/launch.ps1 -Command campaign-run --campaign trace-deepseek-quality-usd005-001 --approve-paid-historical --window-amendment OWNER-TRACE-20261025-DS-USD005-3CALL-TIME-ONLY
```

The command returned `requests:1`, `valid:0`, `state:paused`. It made no automatic retry or replacement request. The remaining jobs were not attempted.

## Actual source comparison

Attempted job: `0bb3a507df8d05b15065b89390b85cfaca8f492213afce0e55bb52819bfa2b49`.

Local request id: `753ebd2c6d2d787618c5697d37a91fd1087aca992b98fdf9aced058fb85d8ed4`.

Original source: stored [Transformers v4.35.0 release](https://api.github.com/repos/huggingface/transformers/releases/127680127), revision `f1185a4a73a03d238afce1b40456588d22520dd2`. The original SeamlessM4T section lists speech-to-text translation among its supported tasks.

| Aspect | Actual response and review |
|---|---|
| Model / finish | `deepseek-flash`, one choice, `finish_reason:stop` |
| Thinking / tools | No reasoning-content field, reasoning-token usage or tool call; guards passed |
| Label | `adds_support`; supported by the surrounding release context |
| Span | `[3344,3377)`, exact quote `Speech-to-text translation (S2TT)` |
| Rejected spans | **0**; offsets and quote matched the original stored source |
| Entities returned | `Speech-to-text translation`, `S2TT` |
| Supplied aliases | `huggingface/transformers`, `transformers` |
| Rejected entity values | **2**, because neither returned value belongs to the supplied alias list |
| Overall mapping | **Rejected**, despite a plausible label and exact source span |

The returned entity strings occur in the source quote, so this is not evidence of an invented source fact. It is a failure to obey the allowed entity vocabulary. The existing validator correctly rejects the entire mapping. No entity was stripped or repaired, and no mapping was admitted, accepted, promoted or packaged as validated knowledge.

The next two jobs—Fuyu image-processing changes and the Safetensors default change—remain pending. No quality claim is made about them.

## Usage, latency and expenditure

| Metric | Observed value |
|---|---:|
| Lifetime paid attempts consumed | **1 of 3** |
| Input tokens | 285 |
| Output tokens | 46 |
| Total tokens | 331 |
| Cache-hit input tokens | 0 |
| Request duration | **912 ms**, excluding preflight/postflight |
| Original maximum reservation | US$0.006 |
| Settled conservative ledger amount | **US$0.000141** |
| Calculated Sunday token cost | **US$0.00007035** |
| Billing uncertainty flag | false; provider usage was available |
| Approved campaign ceiling | US$0.05 |

The Sunday calculation is `(285 × 0.15 + 46 × 0.60) / 1,000,000`. The ledger uses peak prices and rounds upward to whole micro-USD. Neither figure is presented as an independently reconciled provider invoice. Shared-account balance reporting is not a per-request billing guarantee. The failed validation does not make the provider's token generation free.

## Durable evidence and final state

All runtime evidence remains on D: under `D:\TRACE\local-acquisition\reports\`:

* `deepseek-quality-pilot-window-amendment.json`: separate time-only authority and original hashes.
* `deepseek-quality-pilot-results.json`: attempt, token/latency/cost and paused state.
* `deepseek-quality-pilot-review.json`: offline agent source comparison, exact-span checks and rejected entities; no editorial acceptance.
* `deepseek-read-only-preflight.json`: successful authenticated GET checks immediately before dispatch.

The stored response SHA-256 is `ce73e80cdc8ab31a8c282b8eb320ba61b4dd30d606c03531a412317f17db3cc7` and matches the ledger. The original financial approval, immutable configuration and frozen manifest hashes were verified unchanged after the attempt.

Campaign state is **paused**, not silently reactivated. No retry, prompt change or validation relaxation was made. The fixed request hash must not be changed to conceal this failure. A future prompt revision should explicitly constrain `entities` to the supplied aliases, evaluate that behaviour offline and undergo review before any changed paid request. This report does not authorize another campaign or a replacement attempt.

Windows scheduling remains disabled/unregistered. Cloudflare, Cron, Production/Preview, source registry, model weights and the frozen scheduler worktree were untouched. There was no push, merge or deployment. Ordinary deterministic collection remains independent of this failed optional model mapping.
