# Technical knowledge intake: design

Status: LIVE since 25 December 2026. Public list at /library, review at /admin/library, JSON at /api/v1/library.json. Not built: guide drafting from records (8).

## Purpose
Releases, security advisories, documentation changes, model cards, engineering posts and papers should be
searchable in Ask TRACE and available to the editorial model without becoming news stories.

## Local half (built)
- `knowledge-feeds.json`: 62 sources (35 GitHub release feeds, 8 GitHub advisory lists, 17 blogs and changelogs, 2 Hugging Face lists).
- `knowledge-intake.ts`: runs last in the nightly job. WorkerB writes a summary and up to 5 facts. Each fact carries a
  quote that must appear word for word in the source. Records with fewer than 2 such facts or no summary are held back.
- Stored in `knowledge_records` in the local catalogue. Nothing is sent to the site yet.

## Website half (proposed)
1. **Table `technical_records`**: address, type, project, version, title, summary, facts with quotes, source, source class,
   published date, state (`live`, `review`, `superseded`, `withdrawn`).
2. **Signed import endpoint**, using the existing importer signature, limits and audit log. The server re-checks that every
   quote is in the supplied source text. The source text is used for that check and is not published.
3. **Admission rule**
   - Official source (the project's or company's own release notes, documentation or advisory): goes live automatically,
     labelled "Recorded automatically from the official source".
   - Independent, community and paper records: wait in one admin list with tick-all approval.
   - Nothing here ever becomes a news story or changes an evidence grade.
4. **Ask TRACE**: a "Technical records" section with date and source link, ranked with the same relevance rules as stories
   and guides. "Latest version of X" and "is X affected by a vulnerability" are answered from the newest record.
5. **Superseding**: a newer stable release marks the older one superseded. Pre-releases never supersede a stable release.
6. **Engine catalogue**: latest version comes from release records, so it stops being blank.
7. **Editorial memory**: Glimmer receives up to 3 related records as `ENGRAM-TECH-*`, resolved to source links in dossiers.
8. **Guide drafting** reads the same records, with their quotes as evidence, and always waits for approval.
9. **Papers from the news feeds** scoring 6 or more are offered to the review list, up to three a night. LIVE.

## Safety
- Source text is data, never instructions. Only https addresses, no redirects, robots.txt respected for pages.
- Any record can be withdrawn; corrections are logged publicly as they are for stories.

## Decisions (Phil, 25 December 2026)
- Official sources go live automatically, labelled as automatic. Everything else waits in `/admin/library`.
- Public searchable reference list, linked from the footer, Knowledge and Changelog pages.
- Engine catalogue versions (6) are not yet filled from release records.
