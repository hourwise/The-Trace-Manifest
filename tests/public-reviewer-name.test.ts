import assert from "node:assert/strict";
import test from "node:test";
import { getPublishedStoryBySlug, PUBLIC_REVIEWER_NAME, publicReviewerName } from "../src/lib/server/d1";

test("reviewer sign-in identities never become public bylines", () => {
  for (const identity of ["someone@example.com", "Admin", "auto:policy"]) {
    assert.equal(publicReviewerName(identity), PUBLIC_REVIEWER_NAME);
  }
  for (const missing of [null, undefined, "", "  "]) assert.equal(publicReviewerName(missing), null);
});

test("a published story exposes no email address", async () => {
  const row = { id: 1, slug: "s", title: "T", evidence_status: "confirmed", publication_status: "published",
    reviewed_by: "someone@example.com", reviewed_at: "2026-12-24", source_count: 1 };
  const statement = { bind: () => statement, first: async () => row, all: async () => ({ results: [row] }) };
  const story = await getPublishedStoryBySlug({ prepare: () => statement } as unknown as D1Database, "s");
  assert.ok(story);
  assert.doesNotMatch(JSON.stringify(story), /@/);
});

test("older published addresses with a double or trailing hyphen still open", async () => {
  const row = { id: 1, slug: "s", title: "T", evidence_status: "confirmed", publication_status: "published", source_count: 1 };
  const statement = { bind: () => statement, first: async () => row, all: async () => ({ results: [row] }) };
  const db = { prepare: () => statement } as unknown as D1Database;
  assert.ok(await getPublishedStoryBySlug(db, "agents-away--2953"));
  assert.ok(await getPublishedStoryBySlug(db, "optimum-intel-and-"));
  for (const bad of ["", "-x", "../x", "A b", "x'--"]) assert.equal(await getPublishedStoryBySlug(db, bad), null);
});
