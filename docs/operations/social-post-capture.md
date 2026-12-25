# Manual social-post capture

**Status:** implemented locally (TRACE V1 `CONTENT-READY-03`). Not deployed.
**Interface:** `/admin/social`
**Storage:** `social_signals` (D1), extended by `db/migration-0081-social-post-capture.sql`
**Governing decision:** [ADR 0009](../adr/0009-governed-social-media-signal-intake-linked-source-discovery-and-outbound-linking.md)

## What this is

An editor can copy one social post into TRACE by hand. The record keeps the exact
URL, the author/account, the post text the editor supplied, the publication time
when it is known, the capture time, supporting context, and the reviewer's
decision.

A captured post is an **attributed discovery signal, never proof**. TRACE does not
crawl the platform, call a platform API, open a logged-in browser, or ask a model
what the post means. Nothing captured here can become an accepted assertion on
its own.

## Editor instructions

1. Open `/admin/social`. Capture, approve, reject and link controls are visible to
   publishers only; readers see the list and a read-only note.
2. Under **Capture a Social Post**, choose the platform, then paste the original
   post URL exactly as it appears.
   - Supported shapes: Reddit, X (Twitter), Bluesky, Mastodon, LinkedIn, YouTube,
     GitHub Discussions.
   - For any other site choose **Forum** or **Other (approved)**. TRACE keeps the
     URL you typed and never guesses or scrapes.
3. Enter the author. A name or a handle/account ID is required — a post without
   attribution is refused.
4. Paste the post text you were given. It is stored exactly as supplied and is
   always labelled **editor-supplied post text — unverified**.
5. Add the publication time if you know it (entered as UTC). Leave it empty when
   unknown; TRACE never invents one.
6. Add supporting context or notes for the reviewer.
7. Press **Capture Post**. The confirmation names the signal number, or tells you
   that the post is already captured and shows the existing record number.
8. A reviewer opens the original in a browser and presses **Approve** (with an
   optional summary) or **Reject**. Approval records the review only: it does not
   change the evidence status, create knowledge, or promote anything.
9. Only an **approved** reference shows the **Link to a story** control. Choose an
   existing story and press **Link story**. Linking records which reviewer
   associated which post with which story; the story's own evidence, publication
   state and assertions are untouched.

### What the editor will see rejected

- Non-HTTP(S) URLs, credentials in the URL, `localhost`, `.local`/`.test`/`.internal`
  names, bare IP addresses (including `127.0.0.1` and `::1`), non-standard ports,
  and URLs longer than 2048 characters.
- A URL that does not match the selected platform (for example a Bluesky post
  submitted as Reddit). Pick the matching platform, or **Other (approved)**.
- A post with no author name and no handle.
- Post text over 8000 characters, notes over 4000, a "why this matters" note
  between 1 and 9 characters, or a publication time in the future.

## What counts as the same post

`canonical_url` stores the URL exactly as submitted, because it is the original
reference. De-duplication uses a separate `post_identity_key`, derived from the
platform's own post identity:

| Platform | Identity | Example variants that collapse |
|---|---|---|
| Reddit | post id, or `post/comment` for a comment permalink | `www.`/`old.` hosts, `?utm_*`, trailing slash, `redd.it` short link |
| X | status id | `x.com` and `twitter.com`, `/photo/1`, `?s=20` |
| Bluesky | handle + record key | trailing slash, query parameters |
| Mastodon | instance host + status id | `/users/<name>/statuses/<id>` and `/@<name>/<id>` |
| YouTube | video id | `youtu.be`, `/shorts/`, `/live/`, `watch?v=` with extra parameters |
| LinkedIn | post slug, activity URN id, or pulse slug | `/feed/update/urn:li:activity:…` forms |
| GitHub Discussions | owner/repo (case-insensitive) + discussion number | trailing slash |
| Forum / Other | SHA-256 of the exact URL | none — the exact URL is the identity |

Two different posts are never merged: different Reddit post ids, different Bluesky
record keys, different Mastodon status ids and different unlisted URLs all stay
separate records. A Reddit comment permalink is its own record, not the post it
comments on. Share links (`/r/<sub>/s/<token>`) are kept as submitted and are
never resolved.

## What this deliberately does not do

- No automated crawling, no scheduled social collection, no paid platform API, no
  browser-login scraping, no thread expansion.
- No LLM interpretation, summarisation-by-default or fact-checking of post text.
- No automatic acceptance as an assertion, no evidence-status upgrade on capture
  or approval, no publication, and no change to Knowledge or story publishing.
- No new scheduling infrastructure.

## Integration dependency

`db/migration-0081-social-post-capture.sql` must be applied **before** the code
that writes the new columns. Apply it to a non-production database first, per
[DEPLOYMENT.md](../../DEPLOYMENT.md) and the
[non-production migration run sheet](./non-production-d1-migration-run-sheet.md):

```bash
npx wrangler d1 execute trace-manifest-db-preview --config wrangler.worker.toml --env preview --remote --file db/migration-0081-social-post-capture.sql
```

The migration is forward-only and additive. Until it is applied:

- `/admin/social` still captures a URL, platform, author, notes and reason, but
  refuses a capture that includes post text or a publication time rather than
  silently dropping them.
- The ingestion worker falls back to the pre-0081 insert and de-duplicates on the
  exact URL only.

Rows captured before the migration keep `post_identity_key = NULL` and are never
backfilled: their URLs were never normalised, and a guess could merge two posts.

## Verification

```bash
npm run test:social-capture          # identity, validation, storage, review, linking
npm run test:social-capture:runtime  # real local D1 on .wrangler/state, restart proof
```

`npm test` includes `test:social-capture`. The runtime demonstration uses the real
local D1 engine and the local persistence path that `astro dev` uses
(`.wrangler/state/d1/…`), with a dedicated `trace-social-capture-local` database
object so an editor's own local data is untouched.

## Demonstration (local, 2026-11-07)

Fictional fixtures, `trace-social-capture-local`, storage `.wrangler/state`:

```text
CONTENT-READY-03 capture: reddit=#1 bluesky=#2 duplicate=#1 stored=2
CONTENT-READY-03 after restart: stored=2 linked=#424242 review=approved evidence=unreviewed published=false
social capture runtime demonstration passed (19 checks, storage …/.wrangler/state)
```

- Reddit post `…/r/LocalLLaMA/comments/1abc23/fictional_outage_report/?utm_source=share&utm_medium=ios`
  captured as `#1`; the same post submitted as `https://old.reddit.com/r/LocalLLaMA/comments/1abc23/`
  returned `#1` and wrote nothing.
- Bluesky post `https://bsky.app/profile/example.test/post/3kfictional1` captured as `#2`.
- Exact URL, display name, handle, post text, publication time (UTC) and capture
  time were read back after the runtime was disposed and recreated.
- The unreviewed reference could not be linked. After approval it linked to
  existing story `#424242`; the story stayed `unverified`, unpublished, with no
  feed item created.
