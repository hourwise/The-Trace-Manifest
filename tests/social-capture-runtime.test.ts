/**
 * CONTENT-READY-03 end-to-end demonstration, on the real local D1 engine and
 * an isolated local persistence path under `.wrangler`. No account, remote
 * binding or production credential is
 * used. Fixtures are fictional.
 *
 * Proves: a Reddit post and a second-platform post are captured, the exact URL
 * and author survive, a duplicate is refused, the rows survive a restart, a
 * reviewed reference can be linked to an existing story, and nothing becomes
 * published or accepted evidence.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { captureSocialPost, linkSocialSignalToStory, reviewSocialSignal } from "../src/lib/server/admin-page-writes";
import { validateSocialCapture } from "../src/lib/server/social-capture";

let checks = 0;
function check(value: unknown, label: string) { assert.ok(value, label); checks++; }

// New database per invocation; both runtime instances below share it. Never
// replay one-time ALTERs or delete rows in another run's/astro dev's database.
const persistencePath = resolve(".wrangler/social-" + crypto.randomUUID().slice(0, 8));
const databaseName = "trace-social-capture-local";
const publisher = { email: "publisher@example.test", role: "publisher" as const };

function options() {
  return convertV4MiniflareOptions({
    modules: true as const,
    script: 'export default { fetch() { return new Response("social-capture-demo"); } };',
    compatibilityDate: "2026-07-12",
    compatibilityFlags: ["nodejs_compat"],
    d1Databases: { DB: databaseName },
    host: "127.0.0.1", cf: false,
    telemetry: { enabled: false },
    resourcePersistencePath: persistencePath,
    resourceTmpPath: resolve(persistencePath, "tmp"),
    unsafeDevRegistryPath: resolve(persistencePath, "registry"),
  });
}

/**
 * Applies a committed SQL file through D1. The local D1 `exec` splits on `;`
 * and rejects a chunk that is only a comment, so statements are split here
 * with quote awareness and empty/comment-only chunks are dropped.
 */
function sqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = "";
  let inString = false;
  let inComment = false;
  for (let index = 0; index < sql.length; index++) {
    const character = sql[index];
    if (inComment) {
      if (character === "\n") { inComment = false; current += character; }
      continue;
    }
    if (!inString && character === "-" && sql[index + 1] === "-") { inComment = true; index++; continue; }
    if (character === "'") inString = !inString;
    if (character === ";" && !inString) {
      if (current.trim()) statements.push(current.trim());
      current = "";
      continue;
    }
    current += character;
  }
  if (current.trim()) statements.push(current.trim());
  return statements;
}

async function runScript(db: D1Database, path: string) {
  for (const statement of sqlStatements(readFileSync(path, "utf8"))) await db.prepare(statement).run();
}

/** Applies committed migrations once to this invocation's fresh fixture. */
async function migrate(db: D1Database) {
  for (const path of ["db/schema.sql", "db/migration-5e-publication.sql", "db/migration-stabilisation-security.sql", "db/migration-0024-social-signals.sql"]) {
    await runScript(db, path);
  }
  const columns = await db.prepare("PRAGMA table_info(social_signals)").all<{ name: string }>();
  if (!(columns.results ?? []).some((column) => column.name === "post_identity_key")) {
    await runScript(db, "db/migration-0081-social-post-capture.sql");
  }
}

const redditDraft = {
  platform: "reddit",
  url: "https://www.reddit.com/r/LocalLLaMA/comments/1abc23/fictional_outage_report/?utm_source=share&utm_medium=ios",
  authorDisplayName: "Fixture Reporter",
  authorHandle: "u/fixture-reporter",
  postText: "Fictional post: the demo endpoint has been returning 503s since 09:20 UTC.",
  originalPublishedAt: "2026-10-30T09:25",
  notes: "Copied from a screenshot; the original tab still needs checking.",
  reason: "First-hand report of an outage in a fictional product.",
};
const blueskyDraft = {
  platform: "bluesky",
  url: "https://bsky.app/profile/example.test/post/3kfictional1",
  authorDisplayName: "Fixture Maintainer",
  authorHandle: "@example.test",
  postText: "Fictional follow-up: the same outage is acknowledged upstream.",
  originalPublishedAt: "",
  notes: "",
  reason: "",
};

const first = new Miniflare(options());
let capturedIds: { reddit: number; bluesky: number };
try {
  const db = await first.getD1Database("DB");
  await migrate(db);
  await db.prepare("DELETE FROM social_signals").run();

  const reddit = await validateSocialCapture(redditDraft, new Date("2026-10-31T00:00:00Z"));
  if (!reddit.ok) throw new Error(reddit.error);
  const redditOutcome = await captureSocialPost(db, publisher, reddit.record);
  check(!redditOutcome.duplicate, "Reddit post captured");

  const bluesky = await validateSocialCapture(blueskyDraft, new Date("2026-10-31T00:00:00Z"));
  if (!bluesky.ok) throw new Error(bluesky.error);
  const blueskyOutcome = await captureSocialPost(db, publisher, bluesky.record);
  check(!blueskyOutcome.duplicate, "second-platform post captured");

  capturedIds = { reddit: redditOutcome.id, bluesky: blueskyOutcome.id };

  const variant = await validateSocialCapture(
    { ...redditDraft, url: "https://old.reddit.com/r/LocalLLaMA/comments/1abc23/" },
    new Date("2026-10-31T00:00:00Z"),
  );
  if (!variant.ok) throw new Error(variant.error);
  const duplicate = await captureSocialPost(db, publisher, variant.record);
  check(duplicate.duplicate && duplicate.id === redditOutcome.id, "duplicate capture returns the original record");
  check(Number((await db.prepare("SELECT COUNT(*) AS n FROM social_signals").first<{ n: number }>())?.n) === 2, "duplicate capture writes no row");
  console.log(`CONTENT-READY-03 capture: reddit=#${redditOutcome.id} bluesky=#${blueskyOutcome.id} duplicate=#${duplicate.id} stored=2`);
} finally {
  await first.dispose();
}

// Restart: a new runtime instance reads the same on-disk database.
const second = new Miniflare(options());
try {
  const db = await second.getD1Database("DB");
  const stored = (await db.prepare("SELECT * FROM social_signals ORDER BY id").all<Record<string, any>>()).results ?? [];
  check(stored.length === 2, "both captures survive a restart");
  const redditRow = stored.find((row) => row.id === capturedIds.reddit)!;
  const blueskyRow = stored.find((row) => row.id === capturedIds.bluesky)!;
  check(redditRow.canonical_url === redditDraft.url, "the exact Reddit URL survives the restart");
  check(redditRow.author_display_name === "Fixture Reporter" && redditRow.author_handle === "u/fixture-reporter",
    "the exact Reddit author identity survives the restart");
  check(redditRow.post_text === redditDraft.postText, "the editor-supplied post text survives the restart");
  check(redditRow.original_published_at === "2026-10-30T09:25:00.000Z", "the publication timestamp survives the restart");
  check(!!redditRow.submitted_at, "the capture timestamp survives the restart");
  check(blueskyRow.canonical_url === blueskyDraft.url && blueskyRow.author_handle === "@example.test",
    "the second platform keeps its exact URL and author");
  check(redditRow.review_status === "pending" && redditRow.evidence_status === "unreviewed",
    "unreviewed material is still unreviewed after a restart");

  await db.prepare("INSERT OR IGNORE INTO story_clusters (id, title, evidence_status, is_published) VALUES (424242, 'Fictional demo story', 'unverified', 0)").run();

  const unreviewedLink = await linkSocialSignalToStory(db, publisher, capturedIds.reddit, 424242);
  check(unreviewedLink === false, "unreviewed material cannot be attached to a story");

  check(await reviewSocialSignal(db, publisher, capturedIds.reddit, "approve", "Demo review."), "reviewer approves the Reddit reference");
  check(await linkSocialSignalToStory(db, publisher, capturedIds.reddit, 424242), "reviewed reference links to the existing story");

  const after = await db.prepare("SELECT review_status, evidence_status, related_story_cluster_id, story_linked_by FROM social_signals WHERE id = ?")
    .bind(capturedIds.reddit).first<Record<string, any>>();
  check(after?.review_status === "approved" && after.evidence_status === "unreviewed" && after.related_story_cluster_id === 424242,
    "linking records the association without changing the evidence status");
  check(after?.story_linked_by === publisher.email, "the association names the reviewer");

  const story = await db.prepare("SELECT evidence_status, is_published, published_at FROM story_clusters WHERE id = 424242")
    .first<Record<string, any>>();
  check(story?.evidence_status === "unverified" && Number(story.is_published) === 0 && story.published_at === null,
    "the story is neither upgraded nor published by the link");
  check(Number((await db.prepare("SELECT COUNT(*) AS n FROM feed_items").first<{ n: number }>())?.n) === 0,
    "linking creates no feed item, so nothing can be published from it");
  console.log(`CONTENT-READY-03 after restart: stored=2 linked=#424242 review=approved evidence=${after?.evidence_status} published=false`);
} finally {
  await second.dispose();
}

console.log(`social capture runtime demonstration passed (${checks} checks, storage ${persistencePath})`);
