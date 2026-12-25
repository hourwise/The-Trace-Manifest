import { publicText } from "../src/lib/server/d1";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import sax from "sax";
import { getPublishedStories } from "../src/lib/server/d1";
import { formatPublicDate, parsePublicDate, sortByPublicDate } from "../src/lib/server/public-dates";
import {
  buildFeedResponse,
  capResearchItems,
  getFeedStories,
  isResearchPaper,
  researchPaperCap,
  storyContentHtml,
  storyFeedItem,
  TOPIC_FEEDS,
  type FeedStory,
} from "../src/lib/server/rss-feed";
import { GET as getJsonFeed } from "../src/pages/api/v1/feed.json";
import { SQLiteD1 } from "./sqlite-d1";

const db = new SQLiteD1();
after(() => db.close());

db.sqlite.exec(`
  INSERT OR IGNORE INTO sources (id, name, url, section, tier, treatment, ingestion_type, active)
  VALUES (1, 'Fixture publisher', 'https://example.com/', 'A', 'A', 'vendor-reported', 'manual', 1);
`);

function addStory(id: number, publishedAt: string, topic = "models"): void {
  const feedItemId = id + 10000;
  db.sqlite.prepare(`
    INSERT INTO feed_items (id, source_id, url, url_hash, title, ingestion_status, published_at)
    VALUES (?, 1, ?, ?, ?, 'published', ?)
  `).run(feedItemId, `https://example.com/source/${id}`, `fixture-${id}`, `Source ${id}`, publishedAt);
  db.sqlite.prepare(`
    INSERT INTO story_clusters (
      id, slug, title, topic, summary, evidence_status, publication_status, is_published,
      published_at, reviewed_by, reviewed_at, source_class, canonical_url, confidence_score,
      updated_at, created_at
    ) VALUES (?, ?, ?, ?, ?, 'confirmed', 'published', 1, ?, 'editor@example.test',
      '2024-01-01T00:00:00Z', 'primary_technical', ?, 0.91, '2024-02-01 12:00:00',
      '2024-01-01 00:00:00')
  `).run(id, `story-${id}`, `Story ${id}`, topic, `Summary ${id}`, publishedAt,
    `https://example.com/story/${id}`);
  db.sqlite.prepare(`INSERT INTO story_cluster_members (cluster_id, feed_item_id, is_primary) VALUES (?, ?, 1)`)
    .run(id, feedItemId);
}

addStory(9001, "2024-01-01 10:00:00");
addStory(9002, "2024-01-01T11:00:00+01:00");
addStory(9003, "2024-01-02T10:00:00.000Z");
addStory(9004, "2024-01-01T09:00:00Z", "other");

test("public dates accept SQL and ISO forms and never invent invalid dates", () => {
  const expected = "2026-12-23T14:08:43Z";
  for (const value of [
    "2026-12-23 14:08:43",
    "2026-12-23T14:08:43",
    "2026-12-23T14:08:43.000Z",
    "2026-12-23T15:08:43+01:00",
    "2026-12-23T09:08:43-05:00",
  ]) assert.equal(formatPublicDate(value), expected, value);
  assert.equal(parsePublicDate("2026-12-23T15:08:43+01:00")?.toISOString(), "2026-12-23T14:08:43.000Z");
  assert.equal(formatPublicDate("2026-12-23"), "2026-12-23T00:00:00Z");
  assert.equal(formatPublicDate("2026-12-23T14:08Z"), "2026-12-23T14:08:00Z");
  for (const value of [null, undefined, "", "not-a-date", "2026-02-30T10:00:00Z"]) {
    assert.equal(formatPublicDate(value), null);
  }
  const sorted = sortByPublicDate([
    { id: 1, publishedAt: "not-a-date" },
    { id: 2, publishedAt: null },
    { id: 3, publishedAt: "2024-01-01T00:00:00Z" },
  ]);
  assert.deepEqual(sorted.map(item => item.id), [3, 2, 1]);
});

test("RSS and public story queries order by instants then descending id", async () => {
  const expected = [9003, 9002, 9001, 9004];
  assert.deepEqual((await getFeedStories(db.asD1(), { limit: 20 })).map(story => story.id), expected);
  assert.deepEqual((await getPublishedStories(db.asD1(), { limit: 20 })).map(story => story.id), expected);
  const stories = await getFeedStories(db.asD1(), { topic: TOPIC_FEEDS.models, limit: 20 });
  assert.deepEqual(stories.map(story => story.id), [9003, 9002, 9001]);
  assert.equal(stories[0].publishedAt, "2024-01-02T10:00:00Z");
  assert.equal(stories[0].updatedAt, "2024-02-01T12:00:00Z");
});

test("source counts are honest and numeric scores stay out of feed content", async () => {
  const [story] = await getFeedStories(db.asD1(), { limit: 1 });
  const one = storyContentHtml({ ...story, sourceCount: 1 });
  const three = storyContentHtml({ ...story, sourceCount: 3 });
  assert.match(one, /1 published source/);
  assert.match(three, /3 published sources/);
  assert.doesNotMatch(one, /independent published/);
  assert.doesNotMatch(one, /confidence/i);
  assert.doesNotMatch(one, /91%/);
});

function capItem(id: number, paper: boolean): FeedStory {
  return {
    id,
    slug: `cap-${id}`,
    headline: `Cap ${id}`,
    summary: "Summary",
    topic: "research",
    evidenceStatus: "confirmed",
    sourceClass: paper ? "primary_research" : "primary_technical",
    headlineImageUrl: null,
    canonicalUrl: paper ? `https://arxiv.org/abs/${id}` : `https://example.com/${id}`,
    publishedAt: new Date(Date.UTC(2024, 0, 1, 0, 0, id)).toISOString(),
    updatedAt: null,
    createdAt: null,
    sourceCount: 1,
    primarySourceUrl: null,
    primarySourceName: null,
  };
}

test("research cap scales and over-fetches can fill a full list", () => {
  assert.equal(researchPaperCap(20), 4);
  assert.equal(researchPaperCap(10), 2);
  assert.equal(researchPaperCap(4), 1);
  const mixed = Array.from({ length: 30 }, (_, index) => capItem(index + 1, index < 10));
  const capped = capResearchItems(mixed, 20);
  assert.equal(capped.length, 20);
  assert.ok(capped.filter(isResearchPaper).length <= 4);

  const mostlyPapers = [
    ...Array.from({ length: 5 }, (_, index) => capItem(index + 100, false)),
    ...Array.from({ length: 25 }, (_, index) => capItem(index + 200, true)),
  ];
  assert.equal(capResearchItems(mostlyPapers, 20).length, 20);
  assert.equal(isResearchPaper(capItem(1, false)), false);
  assert.equal(isResearchPaper({ ...capItem(2, false), canonicalUrl: "https://openreview.net/forum?id=x" }), true);
});

test("RSS is parseable XML with a preview comment, canonical channel link, and no invented pubDate", async () => {
  const [story] = await getFeedStories(db.asD1(), { limit: 1 });
  const invalid = { ...story, id: story.id + 1, slug: "invalid-date", publishedAt: "not-a-date" };
  const response = await buildFeedResponse({
    title: "Fixture feed",
    description: "Fixture feed",
    selfPath: "/rss/daily.xml",
    items: [storyFeedItem(story), storyFeedItem(invalid)],
  });
  const xml = await response.text();
  assert.equal(response.headers.get("content-type"), "application/xml");
  const parser = sax.parser(true);
  parser.onerror = error => { throw error; };
  parser.write(xml).close();
  assert.match(xml, /<!-- Human-readable feed preview: https:\/\/thetracemanifest\.com\/feed -->/);
  assert.match(xml, /<link>https:\/\/thetracemanifest\.com\/<\/link>/);
  assert.match(xml, /<atom:link[^>]+rel="self"/);
  assert.match(xml, /<content:encoded>/);
  assert.doesNotMatch(xml, /confidence/i);
  const items = xml.match(/<item>[\s\S]*?<\/item>/g) ?? [];
  assert.equal(items.length, 2);
  assert.ok(!items[1].includes("<pubDate>"), "an invalid publication date is omitted");
});

test("JSON feed keeps ids, normalizes dates, and removes the legacy score", async () => {
  const context = {
    url: new URL("https://thetracemanifest.com/api/v1/feed.json?topic=models"),
    locals: { runtime: { env: { DB: db.asD1() } } },
  } as any;
  const response = await getJsonFeed(context);
  const payload = await response.json() as any;
  assert.equal(response.status, 200);
  assert.equal(payload.version, "2.0");
  assert.equal(payload.site, "https://thetracemanifest.com/");
  assert.deepEqual(payload.items.map((item: any) => item.id), [9003, 9002, 9001]);
  assert.equal(payload.items[0].published_at, "2024-01-02T10:00:00Z");
  assert.equal(payload.items[0].updated_at, "2024-02-01T12:00:00Z");
  assert.ok(payload.items.every((item: any) => !("confidence_score" in item)));
  assert.doesNotMatch(JSON.stringify(payload), /confidence/i);
});

test("public documentation has the exact grade wording and no legacy score", () => {
  const text = readFileSync("public/llms.txt", "utf8");
  assert.ok(text.includes("- `provisionally_supported` — supported by at least one source independent of whoever made the claim."));
  assert.ok(text.includes("- `vendor_reported` — the claim comes from the company, project or authors behind the work (including preprints); not independently verified."));
  assert.match(text, /numeric score field has been removed/);
  assert.doesNotMatch(text, /confidence/i);
});

test("HTML preview lists linked XML feeds with copy controls", () => {
  const page = readFileSync("src/pages/feed.astro", "utf8");
  assert.match(page, /availableFeeds/);
  assert.match(page, /data-copy-url/);
  assert.match(page, /navigator\.clipboard\.writeText/);
  assert.match(page, /https:\/\/thetracemanifest\.com\/rss\/daily\.xml/);
});

test("the research cap is a maximum: an old paper never displaces newer news", () => {
  const item = (id: number, day: number, paper = false) => ({ id, sourceClass: paper ? "primary_research" : "external_source", publishedAt: `2026-12-${String(day).padStart(2, "0")}T00:00:00Z` });
  const picked = capResearchItems([item(1, 1, true), item(2, 20), item(3, 21), item(4, 22), item(5, 23)], 4);
  assert.deepEqual(picked.map((entry) => entry.id), [5, 4, 3, 2]);
});

test("raw feed markup never reaches readers", () => {
  assert.equal(publicText("<![CDATA[Samsung&#8217;s redesign leaked]]>"), "Samsung\u2019s redesign leaked");
  assert.equal(publicText("Plain & simple"), "Plain & simple");
  assert.equal(publicText(null), null);
});
