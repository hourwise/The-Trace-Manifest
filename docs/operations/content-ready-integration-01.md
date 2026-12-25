# CONTENT-READY-INTEGRATION-01R operational handoff

Combined local integration candidate with CONTENT-READY-02A incorporated under
the owner's explicit local-integration authority. **The functional integration
gate passes; Preview rollout remains blocked by the inherited security-history
gate and the outstanding deployment/configuration authority.** This is one
combined candidate for focused integration acceptance, not Production approval
of 02A. No Release-F approval is transferred to this candidate.

01R corrects the single defect demonstrated by final acceptance: revision A
could overwrite a newer published revision B when both were proposed from the
same older base. The required new Worker regression first failed on the
unchanged `44d661f` implementation (A approval 200, public B replaced). With
01R, B still publishes with 200, A returns 409 `revision_changed`, B remains
public/retrievable and A remains pending with no document, revision, decision,
approval audit or search-index changes from the refusal.

## Candidate provenance and scope

Branch: `codex/content-ready-integration-01`.
Baseline: `26dbc63788f1b345fc9387022f316c75a44f2617`.
Preserved integration commits: `72266165a45977a028279c39044c2e953f5ab4d4`
and `44d661f903df5ebf9f427b43c7cd82cbd9b60f0c`. The latter is 01R's parent.
Worktree: `D:\Users\fleur\The Trace Manifest\.worktrees\content-ready-integration-01`.
The final commit/tree, follow-up and combined SHA-256 inventories are in this
worktree's ignored `.wrangler/content-ready-integration-01r/candidate.json` and
`file-inventory.json`. All follow-up evidence stays in this worktree. Resolve
the branch tip and compare it with that record before reviewing or using it.

Only feature diffs were transferred, without merging their ancestry:

| Feature | Verified source commit | Integration treatment |
| --- | --- | --- |
| Stories/news | `581af1c6cf32172e338702b74d746153e5ba091f` | Complete feature diff from baseline |
| Knowledge | `bcf79ce74925ed1dc32b62efc8d15fd682cd713a` | Complete diff, including `91f642972484a8064e811aef225798a8ab4300b8` authoring changes |
| Social | `2048b53ceabb98f962cd94adea750a9731d0aff8` | Feature diff excluding its package.json edit |
| Knowledge 02A | `cc72eaebf469fd1abe7bba7973bac23305c00ffe` | Exact eight-file corrective diff applied, plus the scoped atomicity/fixture corrections below; no branch ancestry imported |

The integration adds a joined HTTP runtime test, an independent mandatory
publication regression and `scripts/verify-content-ready.mjs`. It also repairs
one shared rollout contract: the ingestion Worker now returns 503
`social_capture_migration_required` instead of acknowledging a post while
discarding its text/publication time before migration 0081. URL-only legacy
submissions still work. No new editorial system or table was introduced.

The follow-up verifies 02A's parent, tree and eight changed files locally and
records SHA-256 hashes of Claude's six evidence artifacts from
`D:\TRACE\content-ready-02a`. The artifacts are implementation evidence, not
an independent acceptance record. The owner's subsequent instruction explicitly
authorised incorporating this locally verified correction into this candidate.

Independent race injection exposed three additional revision failures with
unmodified 02A: a concurrent rejection could still replace public text, a
withdrawal could still finalize pending revision history, and a competing public
edit could be overwritten. Checking row counts after committing the batch did
not undo these changes. The follow-up adds an in-batch check of the pending
revision/decision, its inspected payload, and the current approved document's
inspected content before either version is changed. The existing in-batch
evidence guard follows it. Initial approval still requires `needs_review`;
revision approval requires an undecided pending revision (`draft` or
`needs_review`) against the still-approved public version, through the existing
publisher decision endpoint. No new lifecycle state or policy exception exists.

01R additionally reads and validates the proposal's retained base JSON and
nullable source-set identity from `knowledge_revision_decisions`. Approval
requires that base to equal the authoritative public version. The same equality,
the read base identity, the pending decision and the existing current-version
snapshot are checked inside the publication batch before any update. The
existing evidence-freshness guard remains in that batch. Invalid, obsolete or
concurrently changed bases conflict; nothing is automatically rebased, approved,
superseded or rejected. This is a narrow approval/test/handoff change with no
schema, route, scheduler or configuration change.

The package.json, lockfile, CI configuration, Wrangler configurations, 0080
migration, release tooling and other baseline files outside the reported
feature inventory remain unchanged. Scheduler 0072 and Security R3 ancestry
are absent. STOP-BURN and empty Cron lists remain in force.

Four files in the historical N4 implementation closure necessarily change:
the ingestion entry point, admin page-write helper and Desk/Review navigation.
Their exact old/new Git-blob SHA-256 values and reasons are separately recorded
in `docs/audit/content-ready-integration-n4-delta.json`. This is an explicit
source identity delta, not preservation of the old complete N4 build hash.
No N4 execution/profile/approval is reused; its migration, configuration,
manifest and core identity-maintenance implementation remain unchanged.

## Verification and its limits

Node 24 and the existing lockfile dependencies were used. Commands, logs,
HTTP responses, database snapshots and rendered HTML are under the local
evidence directory specified above. Dependencies were copied from the existing
CONTENT-READY-01 worktree; there was no package install or registry request.

```powershell
npm run typecheck
npm run build
node scripts/verify-content-ready.mjs
npm run ci
```

Build before the standalone gate. It is additive to `npm run ci`; both are
required. package.json is N4-bound and was preserved. Social tests are not
silently treated as covered by the unchanged npm test command. Knowledge's
existing test imports remain registered through the existing suite/render
entry points. Changing hosted CI registration needs a separately recorded N4
identity change; this handoff does not claim hosted CI runs the additional gate.

Local Windows build verification used the pre-existing external
`.tmp/content-ready-01/local-only-build.cjs` preload: it blocks external Node
network requests and retries a Windows mkdir EPERM beneath the designated
build directory. Miniflare tests run without that preload because they need
loopback sockets; all Worker outbound requests are intercepted by fixtures and
unexpected destinations throw. No Cloudflare service is contacted. The local
runtime uses unique persistence paths and does not delete other local data.

The rerun also repaired test repeatability: Social's old fixed state directory
caused one-time ALTERs to be replayed on a second invocation. Each invocation
now gets a fresh local database while its two runtime instances still prove
restart persistence. Native runtime persistence/temp paths are kept short under
this worktree's `.wrangler` directory to avoid Windows workerd storage failures
with deeply nested evidence paths. No old database is reset or removed.

Results:

- Typecheck and Pages build pass, including route and role-script verifiers.
- Retained `44d661f` verification includes passing full npm tests, migration,
  policy, Markdown and post-build checks. 01R reruns the ten integration gates,
  relevant publication/trigger/stabilisation tests, typecheck, build and the
  unchanged security check; it does not repeat the entire unrelated CI suite.
- Combined CONTENT-READY gate: **10/10 suites pass**. A mapped unsubmitted
  draft now returns HTTP 409 `knowledge_not_submitted`, with no approval write.
- Its independent publication suite contains sixteen state/content/base/
  evidence cases. All pass; nine injected interleavings preserve the other
  writer's committed changes and add no publication/history/audit writes.
- Retained full CI and 01R's security rerun exit nonzero at `test:security`: the unchanged baseline history
  scanner exceeds its 64 MiB buffer (`spawnSync git ENOBUFS`). Security R3 is
  deliberately not imported. A failed/incomplete security scan is not clean.
- No online dependency advisory report or hosted gitleaks run is claimed.
  The offline `audit:production` command exits zero and warns about an existing
  stale exception; offline advisory freshness is not established. The policy/
  exception file is unchanged and gitleaks is not installed locally.

| Mandatory integration gate | Result |
| --- | --- |
| Admin page write boundaries | Pass |
| Social capture/identity regression suite | Pass (90 checks) |
| Social actual-D1 persistence/restart | Pass (19 checks) |
| Knowledge authoring and 02A publication scenarios | Pass |
| Existing Knowledge/Ask suite | Pass |
| Story and registered Knowledge render suite | Pass |
| Explicit Knowledge render/evidence test | Pass |
| Manual article/story HTTP runtime | Pass |
| Joined Pages/ingestion HTTP runtime | Pass (65 recorded requests, including stale A/B publication) |
| Independent publication/atomicity regression | Pass (16 cases) |

The joined test builds the actual ingestion Worker, runs it alongside the
built Pages Worker with shared real D1/R2 adapters and verifies a local R2
cross-worker write/read/delete probe. Source fetching and Access JWKS are
fictional outbound fixtures. It copies the actual committed schema (including
the baseline 0069/0071/0080 sidecars and the 0070-compatible columns), then
applies 0024 and 0081 locally. It does not run Cron or an ingestion schedule.

The existing reviewed fixture preserves its claim/assertion identity, accepted
decision, prior reviewer and review time. Its source fixture is strengthened
with actual private text, its SHA-256 content hash, prior retrieval time, an
extracted source chunk, exact paragraph locators and reviewed primary
provenance. The joined test stores and reads the text through actual local R2;
its stored hash matches the D1 version. This represents pre-existing reviewed
evidence, not a new acceptance of the news article or Social post. One distinct
accepted assertion is visible for the document's two mapped material sections,
with one source and one provenance group. Its reviewed quotation and source
link render publicly; private source context does not. Setting the fixture's
extraction state to metadata-only suppresses the evidence; restoring its
original extracted state restores it without changing review decisions. A
proposed assertion remains proposed and the real mapper refuses it with 409.
No production evidence or historical decision was changed.

## Joined HTTP/database scenario

`tests/content-ready-integration-runtime.test.ts` records every request/status
in `integration-smoke.json` (65 requests). The same test asserts these effects:

| Step | Routes and observed behaviour | Database effect |
| --- | --- | --- |
| News capture | POST `/admin/stories`, `action=capture`: 200; ambiguous source/ref selector: 422 | One new feed item, source document and immutable source version; submitted/resolved/canonical URL, publisher, headline and publication time retained |
| Repeat capture | Same POST: 200 | Reuses existing article/version |
| Story creation | POST `/admin/stories`, `action=create`: 303 | New draft and idempotency receipt; repeat request reuses it |
| Save/reopen/review | POST `/admin/stories?id=101`, `action=save`: 303; GET: 200 | Article membership and all manual text retained; review state saved; stale/concurrent loser refused 422 |
| Publication | Reader: 403; missing approval: 422; publisher with approval: 303 | Existing publication function/governance; public `/stories/weekend-manually-written-story`: 200 with correct source/content |
| Social capture | POST `/api/admin/social-signals`: 201 through Access + signed proxy + ingestion Worker; alias repeat: 409 | Original submitted URL and text retained; normalized `reddit:1abc23` identity unique; pending/unreviewed |
| Social review/link | POST `/admin/social`, `_action=approve` then `link`: 200 | Publisher reviewer and story-link identity recorded; pending-link attempt leaves association NULL; no claims/assertions created |
| Knowledge authoring | POST `/api/admin/knowledge/draft`: 201; PUT: 200; reopen GET: 200; duplicate: 409 | Source reference, revisions and text retained |
| Knowledge review | POST `/api/admin/knowledge/submit`: 200; reader approval: 403; unmapped approval: 409 | `needs_review` remains private until approval |
| Mapping/publication | POST `/api/admin/knowledge/map` for both material sections: 200; PATCH `/api/admin/knowledge/approve`: 200 | Existing reviewed evidence mapped; document approved; public `/knowledge/doc/<id>` and deterministic Knowledge retrieval succeed |
| Resubmission guard | Saving a mapped submission returns it to draft; approval: 409; resubmit: 200 | Current text must return through review; evidence mappings alone cannot publish it |
| Published revision | Unmapped new section: 409; stale evidence: 409; reader: 403; valid publisher review: 200 | Refusals preserve public text; the valid reviewed revision replaces it |
| Obsolete pending revision | Propose A/B from v1, approve B: 200, approve A: 409 `revision_changed` | B remains public and in deterministic Ask retrieval; A stays pending; publication, revision, decision, audit and search rows remain unchanged on refusal |
| Negative visibility | Draft public GET: 404; Social text/proposed assertion absent from public evidence | Historical story unchanged; no Social-created accepted evidence |

Fresh-run totals include historical fixtures and pre-migration checks:
2 feed items, 2 source documents/versions, 2 stories/memberships, 3 Social
signals, 2 Knowledge documents, 2 claim mappings/assertion mappings and 2
assertions (one unchanged reviewed fixture, one proposed). The precise IDs,
audit rows and timestamps are in the JSON, not assumptions for a live database.

## Migration 0081 execution and recovery

The only new migration is `db/migration-0081-social-post-capture.sql`.
It requires the 0024 `social_signals` table and adds five nullable columns plus
two indexes. 0080 is an independent existing baseline sidecar: keep its own
approved deployment state/identity. There is no 0072 dependency, no renumbering
and no instruction to replay the repository's entire migration directory.

Before an independently authorised Preview execution:

1. Confirm account, environment and D1 identity. Expected shared Preview DB:
   `f312f662-2252-4005-8103-1a40d546e16b`; **never** substitute Production
   `1625036a-ffe2-4103-bf9d-086bae150561`. Record schema/version ledger and a
   recoverable export under that future operation's authority.
2. Inspect `PRAGMA table_info(social_signals)` and
   `SELECT name,sql FROM sqlite_master WHERE tbl_name='social_signals'`.
   The new columns are `post_text`, `platform_post_id`, `post_identity_key`,
   `story_linked_by`, `story_linked_at`. Zero present means eligible to apply
   once; all five plus correct indexes means already applied. A partial or
   conflicting shape requires reconciliation and is a hard stop.
3. Record old row count and identities. NULL identity keys intentionally remain
   NULL. The existing unique `canonical_url_hash` remains; the new unique
   `post_identity_key` index is partial and permits multiple NULLs. Old alias
   URLs can still represent the same post; no speculative backfill/conflation
   is authorised.
4. Execute the exact hash-pinned file once. For a disposable local Wrangler
   fixture, the command shape is:

   ```powershell
   node node_modules/wrangler/bin/wrangler.js d1 execute DB --local --env preview --config wrangler.worker.toml --file db/migration-0081-social-post-capture.sql
   ```

   A remote Preview execution is a separate operation and approval; it would
   replace `--local` with `--remote` only after completing the identity checks.
   No remote migration was executed in this task.
5. Verify all columns/index definitions, old rows byte-for-byte at the value
   level, and foreign-key/integrity checks. Capture a new post and its alias;
   require one normalized identity. The local test proves old rows survive,
   duplicate identity is refused, URL-only pre-migration intake works, enriched
   pre-migration intake returns 503 without a row, and replaying ALTER fails.

This migration is **not idempotent**: IF NOT EXISTS on indexes does not make
ALTER TABLE ADD COLUMN rerunnable. Do not blindly retry after an interrupted
execution. Inspect the actual schema/ledger first. Old code can ignore additive
columns after a code rollback, but its older URL-only deduplication semantics
return. Do not drop columns/indexes to roll back code or restore a database
over later editorial writes. Recovery requires a new reviewed forward repair
or an explicitly authorised restore/reconciliation; there is no down migration.

## Unified Preview configuration and order

No binding or Cloudflare configuration was changed. The smallest proposed
configuration delta is a Pages Preview RAW_STORE binding to the **existing**
Worker Preview bucket, plus environment-specific origins/Access values where
the new Preview host differs. Wrangler files remain N4-bound baseline bytes;
record fresh identity/approval before applying this delta or changing CI.

```toml
# Proposed Pages Preview scope only; not a Production binding.
[[r2_buckets]]
binding = "RAW_STORE"
bucket_name = "trace-manifest-raw-preview"
```

Pages and ingestion Worker must share the Preview DB above, Preview RAW_STORE
bucket and the same server-only `TRACE_INTERNAL_SERVICE_SECRET` (32+ chars).
Pages `TRACE_INGESTION_WORKER_URL` remains the Preview Worker HTTPS origin.
Set `TRACE_ALLOWED_ORIGINS` to the exact chosen Pages Preview HTTPS origin(s),
using the existing comma-separated parser; no wildcard. Configure Pages
`CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD`, `TRACE_ADMIN_READERS` and
`TRACE_ADMIN_PUBLISHERS`. Access protection covers admin and admin APIs; the
application still verifies tokens, origin and publisher role. Do not send
Access tokens/secrets to browsers or bypass signed Worker authorization.

Existing Pages Knowledge draft/submit/map/approve/revision routes need no new
Worker proxy allowlist. `/api/admin/social-signals` is the existing Pages
proxy to Worker `/admin/social-signals`; GET is read-authorized and POST is
publisher-only. Social review/link remain authenticated SSR page writes.
Manual story capture/publication is also a Pages/D1/R2 workflow. Public story
and Knowledge routes remain public projections with their existing exclusions.

After essential blockers are resolved and fresh Preview approval is obtained:
freeze candidate + hashes, verify configuration/DB/export, apply 0081 once,
deploy the matching Preview Worker first, verify signed Social intake/list,
then deploy Pages with Preview RAW_STORE and the exact allowed origin. Repeat
the joined scenario on Preview under that new authority. The migration is
backward-compatible with old code; the fixed new Worker refuses enriched
capture before migration. Roll back Pages/Worker code together if necessary,
leaving additive schema/data intact for reconciliation. Keep existing disabled
AI/scheduled flags and both empty Cron lists; no queue/scheduler activation is
needed for this manual slice. Existing unrelated queue bindings are not changed.

## Editor guide: news, stories, Social and Knowledge

1. Sign in to the chosen Preview admin host through Access with publisher
   permission. A reader can inspect permitted queues but cannot publish.
2. **News:** open `/admin/stories` (linked from Desk/Review), select the correct
   registered publisher/source, paste the article URL and capture. Check the
   returned headline, publisher and identity. Resolve a source/ref ambiguity
   yourself rather than stripping a selector and guessing the article.
3. **Stories:** create a draft there, fill headline/summary/article/editorial
   fields, select source articles and save. Reopen, review, save as review-ready
   and explicitly approve publication. Follow the returned public story link.
   Handle a stale-save warning by reloading, not overwriting another editor.
4. **Social:** open `/admin/social`, choose platform, paste its post permalink,
   author/handle, exact editor-supplied text, optional UTC publication time and
   provenance notes. Capture, inspect the original independently, then approve
   or reject the reference. Link an approved reference to the published story.
   Review/linking does not establish truth or make it accepted public evidence.
5. **Knowledge:** open `/admin/knowledge/editor` via `/admin/knowledge`, create
   a draft with source references, save and reopen. In
   `/admin/knowledge/mappings?id=<document-id>`, map every material section to
   real existing reviewed evidence or its explicitly reviewed synthesis basis.
   Submit for review, check the gate, then a publisher approves publication.
   Public link: `/knowledge/doc/<id>`. Editing approved content proposes a
   revision; review it separately before it replaces public text. Use the final
   combined build only after the focused integration acceptance and the fresh
   Preview rollout decision; the local verification is not deployment approval.

## Outstanding decisions

The demonstrated stale-proposal defect is corrected locally in 01R, including
the required before/after actual-Worker proof. Unsubmitted approval, concurrent
rejection/withdrawal and stale evidence remain refused. The corrected combined
candidate is ready for focused confirmation of this final functional correction;
no wider feature review or remediation programme is proposed.

Essential before rollout: obtain a successful complete security gate from an
accepted Security candidate (and adjudicate historical findings independently),
complete current dependency/hosted CI checks, approve the precise Pages binding/
origin identity delta and migration execution, and obtain a fresh deployment
decision. No existing Release-F/N4 approval authorizes this new content build.

Optional: bounded review of old Social aliases and clearer operator messaging
for legacy records. Neither requires identity guessing, scheduled ingestion,
AI conclusions, new tables or changes to historical editorial decisions.
