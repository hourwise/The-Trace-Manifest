import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SQLiteD1 } from "./sqlite-d1";
import {
  captureSocialPost, linkSocialSignalToStory, reviewSocialSignal,
} from "../src/lib/server/admin-page-writes";
import {
  SOCIAL_PLATFORMS, isSocialPlatform, socialPostIdentity, validateSocialCapture,
} from "../src/lib/server/social-capture";

// TRACE V1 CONTENT-READY-03: manual social-post capture. A captured post is an
// attributed discovery signal, never proof. These fixtures are fictional and
// use the real migration files, never a hand-written copy of the schema.

let checks = 0;
function check(value: unknown, label: string) { assert.ok(value, label); checks++; }

const PUBLISHER = { email: "publisher@example.test", role: "publisher" as const };
const READER = { email: "reader@example.test", role: "reader" as const };

function database(): SQLiteD1 {
  const db = new SQLiteD1();
  db.sqlite.exec(readFileSync("db/migration-0024-social-signals.sql", "utf8"));
  db.sqlite.exec(readFileSync("db/migration-0081-social-post-capture.sql", "utf8"));
  return db;
}

const rows = (db: SQLiteD1) => db.sqlite.prepare(
  "SELECT * FROM social_signals ORDER BY id",
).all().map((row) => ({ ...row })) as Array<Record<string, any>>;
const audits = (db: SQLiteD1) => db.sqlite.prepare(
  "SELECT operator_email, action, target_type, target_id, outcome, detail_code FROM admin_audit_log ORDER BY id",
).all().map((row) => ({ ...row })) as Array<Record<string, string | null>>;

// ---------------------------------------------------------------------------
// 1. Platform/post identity: one post has one identity, two posts never merge.
// ---------------------------------------------------------------------------
const sameRedditPost = [
  "https://www.reddit.com/r/LocalLLaMA/comments/1abc23/a_fictional_post/",
  "https://old.reddit.com/r/LocalLLaMA/comments/1abc23/a_fictional_post/?utm_source=share&utm_medium=web",
  "https://www.reddit.com/r/LocalLLaMA/comments/1abc23/",
  "https://reddit.com/comments/1abc23",
];
const redditKeys = new Set<string>();
for (const url of sameRedditPost) {
  const identity = await socialPostIdentity("reddit", url);
  check(identity?.identityKey === "reddit:1abc23", `${url} is the same Reddit post`);
  if (identity) redditKeys.add(identity.identityKey);
}
check(redditKeys.size === 1, "Reddit tracking parameters and host variants collapse to one identity");
check((await socialPostIdentity("reddit", "https://redd.it/1abc23"))?.identityKey === "reddit:1abc23", "redd.it short link is the same post");

check((await socialPostIdentity("reddit", "https://www.reddit.com/r/LocalLLaMA/comments/1abc23/a_fictional_post/def456/"))?.identityKey === "reddit:1abc23/def456",
  "a Reddit comment permalink keeps its own identity and is not conflated with the post");
check((await socialPostIdentity("reddit", "https://www.reddit.com/r/LocalLLaMA/comments/999zzz/other/"))?.identityKey === "reddit:999zzz",
  "a second Reddit post is a different identity");
check((await socialPostIdentity("reddit", "https://www.reddit.com/r/LocalLLaMA/s/ShareToken1"))?.identityKey === "reddit:share/ShareToken1",
  "a Reddit share link keeps a distinct identity and is never resolved");

check((await socialPostIdentity("x", "https://twitter.com/someone/status/1234567890?s=20"))?.identityKey === "x:1234567890", "twitter.com and x.com status links are one identity");
check((await socialPostIdentity("x", "https://x.com/someone/status/1234567890/photo/1"))?.identityKey === "x:1234567890", "a status photo tab is the same post");
check((await socialPostIdentity("x", "https://x.com/someone/status/9999999999"))?.identityKey === "x:9999999999", "a different status is a different identity");

check((await socialPostIdentity("bluesky", "https://bsky.app/profile/example.test/post/3kabc"))?.identityKey === "bluesky:example.test/3kabc",
  "a Bluesky post keeps its handle and record key");
check((await socialPostIdentity("bluesky", "https://bsky.app/profile/other.test/post/3kabc"))?.identityKey === "bluesky:other.test/3kabc",
  "record keys are per repository, so another handle is a different post");

check((await socialPostIdentity("mastodon", "https://social.example/@someone/1122334455"))?.identityKey === "mastodon:social.example/1122334455",
  "a Mastodon status is scoped to its instance");
check((await socialPostIdentity("youtube", "https://youtu.be/dQw4w9WgXcQ"))?.identityKey === "youtube:dQw4w9WgXcQ", "youtu.be resolves to the video identity");
check((await socialPostIdentity("youtube", "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s"))?.identityKey === "youtube:dQw4w9WgXcQ", "watch parameters beyond v do not change identity");
check((await socialPostIdentity("linkedin", "https://www.linkedin.com/posts/example_post-activity-7123456789012345678901-abcd"))?.identityKey === "linkedin:posts/example_post-activity-7123456789012345678901-abcd",
  "a LinkedIn post keeps its slug");
check((await socialPostIdentity("linkedin", "https://www.linkedin.com/feed/update/urn:li:activity:7123456789012345678/"))?.identityKey === "linkedin:activity/7123456789012345678",
  "a LinkedIn activity URN normalises to the activity id");
check((await socialPostIdentity("github-discussion", "https://github.com/Example/Repo/discussions/42"))?.identityKey === "github-discussion:example/repo#42",
  "a GitHub discussion is case-insensitive and keeps its number");

// Unsupported sites keep the exact editor-supplied URL as their identity.
const forumUrl = "https://forum.example.org/topic/42?page=2";
const forumIdentity = await socialPostIdentity("forum", forumUrl);
check(forumIdentity?.platformShapeMatched === false && forumIdentity.identityKey.startsWith("url:"), "an unsupported platform falls back to the exact URL");
check((await socialPostIdentity("other-approved", forumUrl))?.identityKey === forumIdentity?.identityKey, "the same exact URL is stable across calls");
check((await socialPostIdentity("forum", "https://forum.example.org/topic/42?page=3"))?.identityKey !== forumIdentity?.identityKey,
  "a different unsupported URL is a different identity");
check((await socialPostIdentity("reddit", "https://example.com/not-reddit"))?.platformShapeMatched === false, "a mismatched platform URL is flagged, not silently accepted");

// ---------------------------------------------------------------------------
// 2. Unsafe destinations are rejected before anything is stored.
// ---------------------------------------------------------------------------
for (const unsafe of [
  "http://127.0.0.1/post", "http://10.2.3.4/post", "http://[::1]/post", "http://localhost/post",
  "file:///etc/passwd", "javascript:alert(1)", "https://user:secret@reddit.com/r/x/comments/1abc23",
  "https://example.local/post", "https://host.test/post", "ftp://reddit.com/r/x/comments/1abc23",
  `https://reddit.com/${"a".repeat(2100)}`,
]) {
  check(await socialPostIdentity("reddit", unsafe) === null, `unsafe URL rejected: ${unsafe.slice(0, 48)}`);
}

// ---------------------------------------------------------------------------
// 3. Manual capture validation.
// ---------------------------------------------------------------------------
const redditDraft = {
  platform: "reddit",
  url: "https://www.reddit.com/r/LocalLLaMA/comments/1abc23/a_fictional_post/?utm_source=share",
  authorDisplayName: "Fixture Author",
  authorHandle: "u/fixture-author",
  postText: "Fictional post body supplied by the editor.",
  originalPublishedAt: "2026-10-01T09:30",
  notes: "Captured from a phone screenshot; not independently checked.",
  reason: "First-hand report of a fictional outage.",
};
const accepted = await validateSocialCapture(redditDraft, new Date("2026-11-01T00:00:00Z"));
if (!accepted.ok) throw new Error(`fixture capture rejected: ${accepted.error}`);
check(accepted.record.canonicalUrl === redditDraft.url, "the exact submitted URL is what gets stored");
check(accepted.record.postIdentityKey === "reddit:1abc23", "the stored record carries the normalised identity");
check(accepted.record.originalPublishedAt === "2026-10-01T09:30:00.000Z", "a naive form time is interpreted as UTC");
check(accepted.record.postText === redditDraft.postText && accepted.record.notes === redditDraft.notes, "editor text is retained unchanged");

const rejections = async (draft: object, label: string) => {
  const result = await validateSocialCapture({ ...redditDraft, ...draft }, new Date("2026-11-01T00:00:00Z"));
  check(!result.ok, label);
};
await rejections({ platform: "myspace" }, "unknown platform rejected");
await rejections({ url: "" }, "missing URL rejected");
await rejections({ url: "http://127.0.0.1/post" }, "private destination rejected");
await rejections({ platform: "bluesky" }, "platform/URL mismatch rejected");
await rejections({ authorDisplayName: "", authorHandle: "" }, "capture without attribution rejected");
await rejections({ postText: "x".repeat(8001) }, "oversize post text rejected");
await rejections({ notes: "x".repeat(4001) }, "oversize notes rejected");
await rejections({ reason: "too short" }, "short optional reason rejected");
await rejections({ originalPublishedAt: "not-a-date" }, "invalid publication time rejected");
await rejections({ originalPublishedAt: "2027-01-01T00:00" }, "future publication time rejected");
await rejections({ originalPublishedAt: "2026-13-45T00:00" }, "impossible publication date rejected");
check((await validateSocialCapture({ ...redditDraft, reason: "" }, new Date("2026-11-01T00:00:00Z"))).ok, "the optional reason may be omitted");
check((await validateSocialCapture({ ...redditDraft, originalPublishedAt: "" }, new Date("2026-11-01T00:00:00Z"))).ok, "an unknown publication time is allowed");
check(SOCIAL_PLATFORMS.every(isSocialPlatform) && !isSocialPlatform("myspace"), "the platform allowlist is closed");

// ---------------------------------------------------------------------------
// 4. Storage: capture, deduplicate, display fields, no automatic promotion.
// ---------------------------------------------------------------------------
const db = database();
const redditOutcome = await captureSocialPost(db.asD1(), PUBLISHER, accepted.record);
check(redditOutcome.duplicate === false, "the first Reddit capture writes a record");
const [redditRow] = rows(db);
check(redditRow.id === redditOutcome.id, "the returned id is the stored row");
check(redditRow.platform === "reddit" && redditRow.canonical_url === redditDraft.url, "the exact URL and platform are retained");
check(redditRow.author_display_name === "Fixture Author" && redditRow.author_handle === "u/fixture-author", "the author identity is retained exactly");
check(redditRow.post_text === redditDraft.postText, "the editor-supplied post text is stored");
check(redditRow.original_published_at === "2026-10-01T09:30:00.000Z", "the publication time is stored when known");
check(!!redditRow.submitted_at, "the server records the capture time");
check(redditRow.submitted_by === PUBLISHER.email, "the capture is attributed to the signed-in publisher");
check(redditRow.review_status === "pending" && redditRow.evidence_status === "unreviewed", "a capture starts pending and unreviewed");
check(redditRow.corroboration_status === "not-checked" && redditRow.related_story_cluster_id === null, "a capture claims no corroboration and no story");
const columns = (db.sqlite.prepare("PRAGMA table_info(social_signals)").all() as Array<{ name: string }>).map((column) => column.name);
check(!columns.some((name) => /verif/i.test(name)), "nothing in storage can mark editor-supplied text verified");

// A second platform, with no publication time.
const bluesky = await validateSocialCapture({
  platform: "bluesky",
  url: "https://bsky.app/profile/example.test/post/3kabc",
  authorHandle: "@example.test",
  postText: "A fictional second-platform post.",
}, new Date("2026-11-01T00:00:00Z"));
if (!bluesky.ok) throw new Error(`bluesky fixture rejected: ${bluesky.error}`);
const blueskyOutcome = await captureSocialPost(db.asD1(), PUBLISHER, bluesky.record);
check(blueskyOutcome.duplicate === false && blueskyOutcome.id === redditOutcome.id + 1, "a second-platform post is captured separately");
const stored = rows(db);
check(stored.length === 2, "both platforms are stored");
check(stored[1].platform === "bluesky" && stored[1].canonical_url === bluesky.record.canonicalUrl && stored[1].author_handle === "@example.test",
  "the second platform keeps its exact URL and author");
check(stored[1].original_published_at === null, "an unknown publication time stays unknown");

// Duplicate: the same post through a different URL variant.
const duplicateDraft = await validateSocialCapture({ ...redditDraft, url: "https://old.reddit.com/r/LocalLLaMA/comments/1abc23/" }, new Date("2026-11-01T00:00:00Z"));
if (!duplicateDraft.ok) throw new Error(`duplicate fixture rejected: ${duplicateDraft.error}`);
const duplicate = await captureSocialPost(db.asD1(), PUBLISHER, duplicateDraft.record);
check(duplicate.duplicate === true && duplicate.id === redditOutcome.id, "a duplicate capture returns the original record");
check(rows(db).length === 2, "a duplicate capture writes no second row");
check(rows(db)[0].canonical_url === redditDraft.url, "a duplicate capture never rewrites the stored original URL");
const exactDuplicate = await captureSocialPost(db.asD1(), PUBLISHER, accepted.record);
check(exactDuplicate.duplicate === true && exactDuplicate.id === redditOutcome.id, "an identical repeat capture is also a duplicate");

// Readers cannot capture at all.
await assert.rejects(() => captureSocialPost(db.asD1(), READER, accepted.record), /Publisher access is required/);
check(rows(db).length === 2, "a refused role writes nothing");

// Audit: one capture row per stored signal, none for the duplicates.
const captureAudits = audits(db).filter((row) => row.action === "capture_social_post");
check(captureAudits.length === 2, "each stored capture has exactly one audit row");
check(captureAudits.every((row) => row.operator_email === PUBLISHER.email && row.outcome === "succeeded"), "capture audits name the publisher");

// ---------------------------------------------------------------------------
// 5. Review and optional story association, without publication.
// ---------------------------------------------------------------------------
db.sqlite.exec(`INSERT INTO story_clusters (id, title, evidence_status, is_published) VALUES (7, 'Fictional existing story', 'unverified', 0)`);

check(await linkSocialSignalToStory(db.asD1(), PUBLISHER, redditOutcome.id, 7) === false,
  "an unreviewed capture cannot be linked to a story");
check(rows(db)[0].related_story_cluster_id === null, "the refused link writes nothing");

check(await reviewSocialSignal(db.asD1(), PUBLISHER, redditOutcome.id, "approve", "Reviewer summary."), "the capture can be approved by a publisher");
check(rows(db)[0].review_status === "approved", "approval records the review");
check(rows(db)[0].evidence_status === "unreviewed", "approval does not upgrade the evidence status");
check(rows(db)[0].trace_summary === "Reviewer summary.", "the reviewer summary is stored");

await assert.rejects(() => linkSocialSignalToStory(db.asD1(), PUBLISHER, redditOutcome.id, 999), /no longer exists/);
check(await linkSocialSignalToStory(db.asD1(), PUBLISHER, redditOutcome.id, 7), "an approved reference links to an existing story");
const linked = rows(db)[0];
check(linked.related_story_cluster_id === 7, "the story association is stored");
check(linked.story_linked_by === PUBLISHER.email && !!linked.story_linked_at, "the association names the reviewer who made it");

// Linking changes nothing about the story itself and creates no assertion.
const story = db.sqlite.prepare("SELECT evidence_status, is_published, published_at FROM story_clusters WHERE id = 7").get() as Record<string, unknown>;
check(story.evidence_status === "unverified" && story.is_published === 0 && story.published_at === null,
  "linking a social reference neither upgrades evidence nor publishes the story");
for (const table of ["feed_items", "story_cluster_members"]) {
  const count = Number((db.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n);
  check(count === 0, `linking a social reference writes no ${table} row`);
}
const linkAudit = audits(db).find((row) => row.action === "link_social_signal_story");
check(linkAudit?.target_id === String(redditOutcome.id) && linkAudit.detail_code === "story:7" && linkAudit.operator_email === PUBLISHER.email,
  "the story association is audited against the signal");

// The rejected signal never becomes linkable, even if a story is chosen.
check(await reviewSocialSignal(db.asD1(), PUBLISHER, blueskyOutcome.id, "reject", null), "a second capture can be rejected");
check(await linkSocialSignalToStory(db.asD1(), PUBLISHER, blueskyOutcome.id, 7) === false, "a rejected capture cannot be linked");

console.log(`social post capture tests passed (${checks} checks)`);
