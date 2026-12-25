# CONTENT-READY-01 manual articles and stories

The local operational slice starts from accepted integrated commit
`26dbc63788f1b345fc9387022f316c75a44f2617`, tree
`a3356a1f78a93f696d7c0d752d7328cafdb2bd6d`. The retained Release-F preparation
record identifies this code review as CLOSED_SUPPORTED. It descends from main
and excludes the frozen scheduler candidate and the Security candidates.

The implementation reuses story_clusters, story_cluster_members, feed_items,
editorial_candidates, source_documents, immutable source versions and the admin
audit log. Capture uses the existing bounded retrieval, extraction and capture
helpers. Publication uses the existing publication function and public renderer.
There are no new tables or migrations.

## Editor instructions

1. Sign in as a publisher. Open **Capture an article or create and edit a story**
   from /admin/desk, or open /admin/stories.
2. Select the article's active registered publisher/source and submit its public
   HTML URL. The page reports the stored article ID and capture outcome.
   Failed retrievals remain failed Desk candidates. New captures retain metadata
   and a policy-bounded short excerpt. Existing source storage policy is preserved.
3. Create a draft. Enter the headline, summary, article text, why-it-matters text,
   topic and optional image. Enter stored article IDs, separated by commas, with
   the primary source first. Choose an appropriate low-risk evidence assessment
   and save as Draft.
4. Reopen the saved link to continue editing. The story remains private. Source
   capture opens separately while a draft is open so the editor can keep the
   editing page. Save after changing the attached source IDs.
5. Change the workflow state to Review and save. Review the stored revision and
   its sources, tick the confirmation and choose Publish reviewed story.
   The response redirects to the existing public /stories/{slug} route.

Readers can inspect stories but cannot write or publish. High-impact evidence
changes use the existing Review Queue approval workflow. Published and retired
stories are read-only in this draft editor and retain their existing decisions.
The existing correction/review workflow continues to apply to them.

Draft creation has a durable audit receipt, including retries after publication.
Article capture deduplicates by the existing canonical feed identity. Saves use
optimistic revisions and an atomic audit receipt so a stale editor cannot change
the winning source list. Publication checks the saved revision again in its SQL
update. Existing callers can continue using the publication function without a
revision argument.

## Local runtime acceptance

Run from this worktree with its lockfile-matched dependencies.

```powershell
npm run typecheck
node node_modules/astro/astro.js build
node scripts/verify-cloudflare-routes.mjs
node scripts/verify-role-scripts.mjs
$env:TRACE_CONTENT_EVIDENCE = '<absolute local evidence directory>'
node node_modules/tsx/dist/cli.mjs tests/content-ready-runtime.test.ts
```

The smoke test runs the built Pages Worker in real local workerd with local D1
and R2. It creates the existing schema from the repository's migrated fixture
and seeds one valid historical story/source. Requests use locally signed RS256
Access tokens, with signing-key and publisher HTTP responses intercepted by an
outbound fixture. Unexpected outbound requests fail. There are zero external
requests and no Production bindings.

The retained execution evidence is under
`D:/Users/fleur/The Trace Manifest/.tmp/content-ready-01/`. It includes
typecheck.log, build.log, routes.log, roles.log, smoke.log and runtime/smoke.json.
The latter records every route, action, role, status, redirect, captured identity,
final story, database counts and the local persistence directory.
runtime/public-story.html and runtime/editor.html retain the actual responses.
The build used a local-only Node guard and scratch-scoped mkdir retry for the
previously observed Windows EPERM condition.

Verified HTTP operations use /admin/stories with form actions capture, create,
save and publish. Story edits use /admin/stories?id=101. The public result is
/stories/weekend-manually-written-story.

| Operation | Verified outcome |
|---|---|
| Unauthenticated editor request | 401 |
| Capture and repeat capture | 200, one new article and one immutable source version |
| source/ref selector URL | 422, no article linked |
| Private-address retrieval | 422, failed candidate retained |
| Create and repeat draft creation | 303 to the same draft |
| Escalate evidence directly to confirmed | 422 |
| Save, reopen and edit draft | 303 then 200 with stored text and source |
| Stale save | 422 |
| Concurrent text/source-list changes | One 303, one 422, winning text and memberships agree |
| Reader publication | 403 |
| Missing publication confirmation | 422 |
| Authorised reviewed publication | 303 to the public story |
| Public story without authentication | 200 with correct content and publisher/source URL |
| Creation retry after publication | Same story receipt, no new draft |
| Attempt to edit the historical published story | 422, historical row unchanged |
| Historical public story | 200 |

The successful fixture starts with one historical feed item, story and membership.
It adds one feed item, one source document, one source version, one story and one
membership. It retains two candidates, comprising the successful capture and the
deliberately failed private-address request. Twelve admin audit rows record the
successful capture, draft and publication work. Repeated submissions add no
article, source-version or story duplicates.

Typecheck, build, route and role verification passed. Existing
review-publish-role, admin-page-writes, assertion-governance and stabilisation
tests passed. The runtime assertion covers actual HTTP form submissions and the
public renderer, using real D1 rather than the SQLite adapter for execution.

## Operational limits and Preview changes

The known KC-11C URL normalizers remove both source and ref query parameters.
This slice detects them before invoking those helpers and refuses the URL
visibly. It does not modify the Knowledge owner's normalization code or re-key
historical identities. The publisher must provide an unambiguous article URL.

Capture accepts bounded public HTML/XHTML, at most 512 KiB with a 12-second
retrieval timeout and three redirects. Paywalls, unsupported formats, conflicting
canonical links and publisher mismatches fail visibly. Ordinary www aliases are
accepted for the same publisher. Unknown publishers require the existing source
registration process. The editor supports up to twenty article attachments and
uses the existing 8,000-character editorial-analysis field for article text.

The smallest Preview rollout is a Pages build from this slice against the
existing Preview D1, with a Pages RAW_STORE binding to the existing
trace-manifest-raw-preview bucket. The shared capture helper needs that binding,
including when preserving an existing source's private storage policy. Keep
Access audiences and publisher membership configured and set
TRACE_ALLOWED_ORIGINS to the exact chosen Preview origin. New captures default
to metadata_only. No database migration or ingestion Worker rollout is needed
for this synchronous Pages workflow.

No deployment, push, scheduler activation, automated ingestion or AI call was
performed. Concurrent Knowledge, Social, Security and shared configuration files
were left with their owners.
