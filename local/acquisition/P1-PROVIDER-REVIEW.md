# Existing provider and source investigation — 25 October 2026

## Existing DeepSeek integration

Only repository implementation/configuration and official public documentation were read. No deployed secret, local `.env`, Cloudflare token or Production/Preview database was accessed. Deployed feature/credential availability remains **unverified**; committed configuration is not proof of live state.

| Concern | Existing implementation | P1 local treatment |
|---|---|---|
| Adapter | `src/ai/providers/deepseek.ts`, provider-neutral `TraceModelProvider` | Reuse pure P0/shared request, model guard, constitution, schema/span and failure contracts; no Worker refactor |
| Endpoint/auth | `https://api.deepseek.com/v1/chat/completions`; bearer `DEEPSEEK_API_KEY` | Direct fixed API endpoint; dedicated local DPAPI credential for the existing account, provisioned only by operator |
| Model ids | Public default `deepseek-v4-flash`; editorial default `deepseek-v4-pro`; historical allow-list includes those two | New local historical tasks use `deepseek-flash`; no substitution or fallback |
| Format | Messages, bounded `max_tokens`, JSON response format, `thinking:{type:'disabled'}` | Same bounded non-thinking shape; exact source-span validation |
| Timeout/retry | Configured 25 seconds (range 1–55 seconds); one provider call, no generic retry | 25 seconds plus durable reservation; no resend of uncertain jobs |
| Accounting | `DurableAIGovernance`: begin, atomic reservation, one start, usage settlement, idempotency and circuits | Separate SQLite campaign/request queue and ledger; shared ownership/settlement tests remain |
| Prices | Conservative committed Flash 1/5, Pro 2/10 USD/million | Separate reviewed local tariff; do not change Cloudflare prices or budgets |
| Budgets | Defaults all/public 1 USD/day and 10/month, per request 0.02, editorial task 0.50/day | P0 limits unchanged; paid campaigns require separate explicit allocation approval |
| Gates | `TRACE_AI_PUBLIC_ENABLED`, `TRACE_AI_EDITORIAL_ENABLED`, `TRACE_AI_SCHEDULED_ENABLED`, `TRACE_AI_GLOBAL_KILL_SWITCH`, `TRACE_ASK_MODE` | No local mode enables any cloud gate |
| Triage | `src/pages/api/admin/ai-triage.ts`: Access/origin/audit/input checks, then governed editorial generation | No relay, admin signing or triage route calls |
| Public Ask | `src/ai/trace-model-gateway.ts`: evidence policy, budgets, circuits, idempotency | No public Ask activation or local bypass |

The committed Pages Production section gates public/scheduled AI off and editorial AI on; the committed ingestion Worker gates all three off. Actual deployed settings and whether a usable key exists were not queried. Historical existence of AI triage/Ask does not prove current inference availability.

[Official pricing documentation](https://api-docs.deepseek.com/quick_start/pricing/) lists `deepseek-flash` and says legacy Flash aliases are still accepted but served by the current Flash model. The reviewed peak cache-miss input/output rates are 0.30/1.20 USD per million; cache-hit input is 0.006. P1 reserves at peak rates. A new activation must reverify the model and tariff; this review is not permanent approval.

The current [balance schema](https://api-docs.deepseek.com/api/get-user-balance/) is `is_available` plus `balance_infos[]` with currency and string balances. The old adapter's `healthCheck()` uses `/v1/user/balance` and looks for top-level balance fields. That helper was not reused, tested live or modified; its compatibility needs a separate cloud review. P1 uses the documented `/user/balance` contract locally after explicit approval.

No reliable account-wide/per-key prevention guarantee was established. The local ledger cannot see existing Worker usage. Shared-account pre/post balance comparison allows for the existing editorial allowance and flags anomalies; it is detection, not prevention. Provider prepaid balance and an owner top-up policy remain account controls. P1 never assumes exclusive access or overwrites Cloudflare budgets.

## Runtime/source identity review

All new definitions remain **disabled / pending review**, and the compiled P0 host/repo/route allow-list is unchanged. Source definitions are versioned with category, publisher, purpose, processing/retention policy and review date. RSS/Atom, documentation, research and independent-evaluation adapters are future work in this slice.

| Requested engine | Official identity investigated | Maintenance/collection status |
|---|---|---|
| llama.cpp | [ggml-org/llama.cpp](https://github.com/ggml-org/llama.cpp) | Existing approved source; real recent releases in P0 recording; selectable manually |
| Ollama | [ollama/ollama](https://github.com/ollama/ollama) | Approved and live trialled; default nightly source |
| vLLM | [vllm-project/vllm](https://github.com/vllm-project/vllm) | Existing approved source; recent release fixtures; selectable manually |
| LM Studio | [Official developer documentation](https://lmstudio.ai/docs/developer) | Official docs identified; route adapter/maintenance measurement pending |
| SGLang | [sgl-project/sglang](https://github.com/sgl-project/sglang) | Official repository verified; ingestion disabled pending route review |
| ExLlamaV2 | [turboderp-org/exllamav2](https://github.com/turboderp-org/exllamav2) | Current organization identity verified; historical support must stay versioned |
| ExLlama successor | [turboderp-org/exllamav3](https://github.com/turboderp-org/exllamav3) | Separate project/format identity; no inferred V2/V3 interchangeability |
| MLX LM | [ml-explore/mlx-lm](https://github.com/ml-explore/mlx-lm) | Official identity verified; no Windows execution compatibility inferred |
| Strata | [stratalab/strata-inference](https://github.com/stratalab/strata-inference) | Candidate official project found; intended identity still needs confirmation; not auto-admitted |
| NInfer | [Neroued/ninfer](https://github.com/Neroued/ninfer) | Official checkpoint-specific project found; broad hardware compatibility unverified |

Repository existence and publisher README statements are not independent maintenance, performance or compatibility verification. No new project's source content entered the operational catalogue through these research links. Commit/release recency sweeps and source activation are separate bounded work.
