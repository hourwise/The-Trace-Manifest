# EDITORIAL-05: P4 editorial continuity

**Branch:** `claude/trace-editorial-05`, based on release-D `6ea67f7`.
- Code: `03437d7`.
- Plan: `e5eee81`.
- Local only: no push, deployment, migration or remote operation.

## Findings checked

| Finding | Result |
|---|---|
| Desk promotion creates a `raw` feed item; the queue runner reads only classified, clustered or published items from the last 7 days | Confirmed. P4 items also fall outside the 7-day window, because `fetched_at` is the capture time |
| The Review Queue's extraction link runs the general queue | Confirmed |
| Headline mixes title and excerpt | Confirmed. `desk.astro` passes `lead_text` (title, blank line, excerpt) as both the headline and the summary |
| Find Related | **New defect.** The profile reads bind one parameter per candidate story. With Preview's 127 stories every request bound 127 parameters, exceeding D1's limit of 100, so **Find Related returned 500 for every story** (reproduced locally) |
| The 3 imported excerpts | Deterministic rules find **no claim patterns** in any of them. Targeted extraction therefore reports *no claims found* for #90203 and #90204; their evidence must come from source capture |

## Changes

1. **Story-targeted extraction**, `/admin/extract-cluster-claims`:
   - GET is a read-only plan, available to readers and publishers. POST runs the extraction, publishers only (Pages proxy and Worker route policy).
   - It reads only the selected story's linked feed items, in one bounded query: at most 10 items plus a lookahead. A larger story is refused with no writes.
   - `raw` items are eligible; archived, rejected and duplicate items are not.
   - It uses the unchanged `rule-extraction-v1` engine and run ledger (refactored into a shared helper). Every claim is mapped to the **selected** story, never to the item's first membership.
   - Ingestion status is never changed. With nothing eligible it records no run and writes nothing, so repeats are no-ops.
   - Withdrawn or superseded stories are refused.
2. **Evidence integrity:** the writer is unchanged. Rule claims from an excerpt are assertions with `admission_state='pending'` and `reviewer_state='proposed'`, on a `metadata_only` source version without locators. Nothing is described as admitted.
3. **Review UI:** when a story has no claims, the panel loads the plan and shows:
   - each linked item, with its status and eligibility;
   - one state: *ready*, *no claims found*, *no retained excerpt*, *not eligible*, *no linked sources*, or *operational failure*;
   - an **Extract claims for this story** button for publishers.

   After a run it reloads the evidence. When claims exist but none is admitted, a note explains that admission needs a full source capture and reviewer decisions. The wording lives in `src/lib/admin/story-extraction.ts`.
4. **Headline:** promotion of a P4 import titles the story from the reviewed article title and stores the excerpt as the summary.
   - Ordinary Desk promotion is unchanged, and so is editing.
   - Existing stories #90203 and #90204 keep their current titles. Correct them with the existing editing (the next action below).
5. **Find Related:** the 8 id-list reads run in chunks of 90 ids. Scoring, candidate limits (500 feed items, 250 stories) and rows read are unchanged.

**Publication:** unchanged. No new prerequisite. The existing evidence-status restrictions still apply.

## Verification (fictional fixtures)

**Fixtures:** Preview's source identities (Stratechery at 7; DeepMind 10 and Apple 11, inactive), plus a P4 package imported, released and Desk-promoted through the real code paths.

**`tests/editorial-05-story-extraction.test.ts` (5 tests):**
- Headline and summary come from the article title and excerpt; feed source is 10; status `raw`; editing still works.
- The queue runner selects 0 raw items. The targeted run selects only the story's item and maps claims to the selected story, even when a lower-id story is the item's first primary membership.
  - The other import is untouched; status stays `raw`.
  - Assertions are pending, proposed and metadata-only; 0 admitted.
  - The repeat writes nothing and records no run.
  - At most 40 statements, all within 100 bound parameters.
- Eligibility states (no claims, missing excerpt, archived, no sources) are distinguished. Oversized, retired and missing stories are refused with zero writes.
- **Signed routes:**
  - Readers can read the plan; a reader POST gets 403, and unknown keys or a bad id get 400. None of these extracts anything.
  - A publisher run returns the proposed-claim wording; a second run is a no-op.
  - A failure is worded as operational, not as a source finding.
- Find Related at Preview scale (127 stories) returns 200 and finds the related story and feed item, with every statement at 100 parameters or fewer.

**Mutations, each caught:**
- first-membership cluster mapping;
- lead headline;
- unchunked Find Related;
- archived items treated as eligible.

**Updated test:** `tests/editorial-evidence.test.ts` now asserts the story-scoped plan and the button-only run, instead of the old link text.

**Full `npm run ci` on an LF clone at `e5eee81`:** see the commit message and the session report.

**N4 identity:** 5 bound files changed: `package.json`, `admin-page-writes.ts`, `review.astro`, the Pages admin proxy and the Worker `index.ts`.
- New implementation `85e682e965012d0abbc5d7c2fb660187cbe866db98c36c53eeb1211a4624de51`.
- New plan `75744b2776e454bebd9b6cc5fc0afe91d4b2886e6c2747de0348594713905cd7`.
- The PR #23 pin correction must target the plan that is actually deployed.

## End-to-end evidence workflow

**Works with this change, once deployed:**
- import, release, promote, an article-title headline;
- story-scoped eligibility, extraction and an honest result;
- the Find Related search.

**Requires the existing Knowledge Continuity path:**
- Admitted, locator-backed evidence. `/admin/knowledge/capture-url` captures an admitted source version, and KC-04 structured extraction proposes locator-anchored assertions.
- Assertion review and reviewer decisions (`/admin/assertion-review`, `/admin/assertion-reviewer-decision`) admit them.
- This mission did not exercise that path for these stories.

**Before one Preview story can be published with properly reviewed evidence:**
1. Owner-approved release of this branch (Pages and Worker, gates unchanged).
2. Correct the headlines of #90203 and #90204 with the existing editing.
3. Run story extraction. It is expected to report *no claims found* for the real excerpts.
4. An owner-approved KC capture of the article URL for the chosen story, then reviewer decisions on its proposed assertions.
5. A publication decision under the existing evidence-status rules.

## Preview QA plan (browser, after an approved release)

Signed in through Access as a publisher, on `/admin/review`:

1. Open #90203 and confirm the source material lists the DeepMind item.
2. The evidence panel shows *No canonical claims*, the linked item as `raw; ready to extract`, and the **Extract claims for this story** button.
3. As a reader, confirm the same plan is shown with no button.
4. **Find Related** returns results (previously HTTP 500).
5. Run the extraction. Expect *no claim patterns*, with the item now `already extracted`.
6. In the extraction ledger, the new run lists exactly that one item.
7. Reload and run again: no new run appears in the ledger.
8. Repeat for #90204 (Apple).
9. Edit both headlines to the article titles and confirm they are saved.
10. Optional, after a separately approved KC capture: proposed assertions appear with the "No assertion is admitted yet" note until reviewer decisions are recorded.

Read-only D1 checks afterwards:
- `claim_extraction_run_items` for the new runs reference only the two stories' feed items;
- `feed_items.ingestion_status` is still `raw`;
- no `story_claims` were created for other stories.
