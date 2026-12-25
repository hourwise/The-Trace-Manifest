import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { SQLiteD1 } from "./sqlite-d1";
import { answerFromPublishedDesk } from "../src/lib/server/ask-desk";
import {
  checkTechnicalRecord, importTechnicalRecords, isTechnicalQuestion, releaseVersion, reviewTechnicalRecords, searchExpression, searchTechnicalLibrary, supersededBy,
} from "../src/lib/server/technical-library";
import { GET } from "../src/pages/api/v1/library.json";
import { resolveReferences } from "../src/lib/server/dossier-references";

const actor = { channel: "importer" as const, operator: "importer@example.test", requestId: "r1", nonce: "n1" };
const SOURCE = "vLLM adds paged attention for all. It also fixes a memory leak in the scheduler.";
const release = (version: string, more: Record<string, unknown> = {}) => ({
  sourceId: "gh-vllm", record: "release", url: `https://github.com/vllm-project/vllm/releases/tag/v${version}`, title: `vllm-project/vllm v${version}`,
  summary: `vLLM ${version} adds paged attention.`, publishedAt: "2026-12-20T00:00:00Z", sourceText: SOURCE,
  facts: [{ claim: "Adds paged attention", quote: "adds paged attention" }, { claim: "Fixes a leak", quote: "fixes a memory leak" }], ...more,
});
const paper = { ...release("0"), sourceId: "hf-papers", record: "paper", url: "https://arxiv.org/abs/2612.1", title: "Shared KV cache" };

function freshDb() {
  const db = new SQLiteD1();
  const migration = readFileSync("db/migration-0095-technical-records.sql", "utf8");
  db.sqlite.exec(migration);
  db.sqlite.exec(migration);
  return { sqlite: db.sqlite, d1: db as unknown as D1Database };
}
const send = (d1: D1Database, records: unknown[]) => importTechnicalRecords(d1, JSON.stringify({ records }), actor);

test("only an official source on its own site goes live unreviewed", () => {
  const state = (value: unknown) => { const checked = checkTechnicalRecord(value); return typeof checked === "string" ? checked : checked.state; };
  assert.equal(state(release("0.36.0")), "live");
  assert.equal(state(release("0.36.0", { url: "https://github.com/someone/vllm/releases/tag/v0.36.0" })), "review");
  assert.equal(state(paper), "review");
  assert.equal(state(release("1", { sourceId: "made-up" })), "unknown_source");
  assert.equal(state(release("1", { url: "http://github.com/vllm-project/vllm/releases/tag/v1" })), "invalid_url");
  assert.equal(state(release("1", { facts: [{ claim: "Doubles speed", quote: "doubles the speed" }] })), "quote_not_in_source");
  assert.equal(state(release("1", { facts: [] })), "too_few_facts");
  const advisory = checkTechnicalRecord(release("1", { sourceId: "adv-vllm", record: "security", url: "https://github.com/vllm-project/vllm/security/advisories/GHSA-1", title: "GHSA-1: Crash" }));
  assert.equal(typeof advisory === "string" ? advisory : `${advisory.state} ${advisory.title}`, "live vllm: GHSA-1: Crash");
});

test("pre-releases and sub-packages never replace a stable release", () => {
  const v = (tag: string) => releaseVersion(`https://github.com/a/b/releases/tag/${encodeURIComponent(tag)}`, "a/b")!;
  assert.equal(supersededBy(v("v1.3.0"), [v("v1.3.0"), v("v1.4.0rc8")]), null);
  assert.equal(supersededBy(v("v1.4.0rc7"), [v("v1.4.0rc8"), v("v1.4.0rc7")]), "1.4.0rc8");
  assert.equal(supersededBy(v("v1.4.0rc8"), [v("v1.4.0rc8"), v("v1.4.0")]), "1.4.0");
  assert.equal(supersededBy(v("v1.9.0"), [v("v1.10.0")]), "1.10.0");
  assert.notEqual(v("sdk-typescript-v0.1.61").series, v("v0.31.0").series);
  assert.equal(releaseVersion("https://github.com/a/b/releases/tag/b13710", "a/b"), null);
});

test("import, supersede, search, review and withdraw", async () => {
  const { sqlite, d1 } = freshDb();
  const first = await send(d1, [release("0.36.0"), release("0.35.0"), paper, { sourceId: "x" }]);
  assert.deepEqual((first.payload.results as Array<{ result: string }>).map((r) => r.result), ["live", "live", "review", "unknown_source"]);
  await send(d1, [release("0.36.0")]);
  assert.equal((sqlite.prepare("SELECT COUNT(*) AS n FROM technical_records").get() as { n: number }).n, 3, "sending twice adds nothing");

  const all = await searchTechnicalLibrary(d1, { q: "vllm paged" });
  assert.equal(all.total, 2, "records waiting for review stay hidden");
  assert.equal(all.records.find((r) => r.version === "0.35.0")?.supersededBy, "0.36.0");
  assert.equal((await searchTechnicalLibrary(d1, { q: "vllm", currentOnly: true })).total, 1);
  for (const hostile of ['" OR 1=1 --', "NEAR(", "title:*", "vllm AND NOT x", "'"]) await searchTechnicalLibrary(d1, { q: hostile });
  assert.equal(searchExpression("()"), null);

  const waiting = await searchTechnicalLibrary(d1, { state: "review" });
  assert.equal(await reviewTechnicalRecords(d1, [waiting.records[0].id], "live", { ...actor, channel: "publisher" }, null), 1);
  const current = all.records.find((r) => r.version === "0.36.0")!;
  await assert.rejects(reviewTechnicalRecords(d1, [current.id], "withdrawn", actor, " "), /reason/);
  await reviewTechnicalRecords(d1, [current.id], "withdrawn", actor, "Wrong");
  assert.equal((await searchTechnicalLibrary(d1, { q: "vllm", type: "release" })).records[0].supersededBy, null, "the older release is current again");
  assert.equal((sqlite.prepare("SELECT COUNT(*) AS n FROM admin_audit_log WHERE target_type = 'technical_records'").get() as { n: number }).n, 4);
});

test("Ask TRACE names the current release and dossiers link to the record", async () => {
  const { d1 } = freshDb();
  await send(d1, [release("0.36.0"), release("0.35.0")]);
  for (const question of ["What is the latest version of vLLM?", "What changed in SGLang 1.0?", "Is Ollama vulnerable?"]) assert.ok(isTechnicalQuestion(question), question);
  for (const question of ["Which version runs on an RTX 4060 Ti?", "What can I run in 16GB?", "How do I choose a quantisation?"]) assert.ok(!isTechnicalQuestion(question), question);
  const answer = await answerFromPublishedDesk(d1, "What is the latest version of vLLM?");
  assert.match(answer!.answer, /technical library/);
  assert.match(answer!.answer, /v0\.36\.0/);
  assert.doesNotMatch(answer!.answer, /v0\.35\.0/);
  const { records } = await searchTechnicalLibrary(d1, { q: "0.36.0" });
  const token = `ENGRAM-TECH-${records[0].id}`;
  assert.equal((await resolveReferences(d1, { id: 1, primarySourceUrl: null }, [token])).get(token)?.url, `/library/${records[0].id}`);
});

test("the public API searches, pages and refuses bad input", async () => {
  const { d1 } = freshDb();
  await send(d1, [release("0.36.0"), release("0.35.0"), paper]);
  const call = async (search: string) => {
    const response = await GET({ url: new URL(`https://t.test/api/v1/library.json${search}`), locals: { runtime: { env: { DB: d1 } } } } as never);
    return { status: response.status, body: await response.json() as any };
  };
  const found = await call("?q=vllm&limit=1");
  assert.equal(found.body.total, 2);
  assert.equal(found.body.next_offset, 1);
  assert.equal(found.body.records[0].facts[0].quote, "adds paged attention");
  for (const bad of ["?type=news", "?limit=0", "?since=yesterday", "?project=x"]) assert.equal((await call(bad)).status, 400);
});
