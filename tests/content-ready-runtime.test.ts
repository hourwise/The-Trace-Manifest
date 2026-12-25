// Run after building the Pages Worker. Every external request is handled by
// the local outbound fixture below. D1 and R2 are real local workerd bindings.
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { SQLiteD1 } from "./sqlite-d1";

const evidence = resolve(process.env.TRACE_CONTENT_EVIDENCE ?? ".tmp/content-ready-local");
mkdirSync(evidence, { recursive: true });
const worker = resolve("dist/_worker.js/index.js");
if (!existsSync(worker)) throw new Error("Build the current Pages Worker first.");
const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...keys.publicKey.export({ format: "jwk" }), kid: "local-content-ready", alg: "RS256", use: "sig" };
const issuer = "https://local-content-ready.cloudflareaccess.com";
const origin = "https://content-ready.test";
const sourceOrigin = "https://publisher.content-ready.test";
function token(email: string) {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const payload = encode({ alg: "RS256", kid: jwk.kid }) + "." + encode({
    iss: issuer, aud: "local-content-ready", sub: email, email, exp: Math.floor(Date.now() / 1000) + 3600,
  });
  return payload + "." + sign("RSA-SHA256", Buffer.from(payload), keys.privateKey).toString("base64url");
}
const articleHtml = `<!doctype html><html><head><title>Manual capture fixture</title>
  <link rel="canonical" href="/article"><meta name="description" content="A fictional source article for local workflow verification.">
  <meta property="article:published_time" content="2026-11-07T09:00:00Z"></head><body>
  <main><h1>Fictional manual article headline</h1><p>This is a fictional article used only to demonstrate the local editorial workflow.
  It provides enough source text for deterministic capture without any AI interpretation or scheduler execution.</p></main></body></html>`;
const outbound: string[] = [];
const modulesRoot = resolve("dist/_worker.js");
function modulePaths(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? modulePaths(path) : /\.(?:m?js)$/.test(entry.name) ? [path] : [];
  });
}
const modules = [worker, ...modulePaths(modulesRoot).filter((path) => path !== worker)]
  .map((path) => ({ type: "ESModule" as const, path }));
// Keep native workerd storage paths short on Windows; evidence may be nested.
const runtimeId = crypto.randomUUID().slice(0, 8);
const runtimePath = resolve(".wrangler/story-" + runtimeId);
const mf = new Miniflare(convertV4MiniflareOptions({
  modules, modulesRoot,
  compatibilityDate: "2026-07-12", compatibilityFlags: ["nodejs_compat"],
  d1Databases: { DB: "content-ready-local" }, r2Buckets: { RAW_STORE: "content-ready-local-raw" },
  host: "127.0.0.1", cf: false, telemetry: { enabled: false },
  resourcePersistencePath: runtimePath, resourceTmpPath: resolve(".wrangler/tmp-" + runtimeId),
  unsafeDevRegistryPath: resolve(".wrangler/reg-" + runtimeId),
  bindings: {
    TRACE_ENVIRONMENT: "preview", TRACE_ALLOWED_ORIGINS: origin,
    CF_ACCESS_TEAM_DOMAIN: "local-content-ready.cloudflareaccess.com", CF_ACCESS_AUD: "local-content-ready",
    TRACE_ADMIN_PUBLISHERS: "publisher@example.test", TRACE_ADMIN_READERS: "reader@example.test",
    TRACE_AI_PUBLIC_ENABLED: "false", TRACE_AI_EDITORIAL_ENABLED: "false",
  },
  outboundService: async (request) => {
    const url = new URL(request.url);
    outbound.push(url.origin + url.pathname);
    if (request.url === issuer + "/cdn-cgi/access/certs") return Response.json({ keys: [jwk] });
    if (url.origin === sourceOrigin && url.pathname === "/submitted") {
      return new Response(null, { status: 302, headers: { location: sourceOrigin + "/article" } });
    }
    if (url.origin === sourceOrigin && url.pathname === "/article") {
      return new Response(articleHtml, { headers: { "content-type": "text/html" } });
    }
    throw new Error("Blocked unexpected outbound request in local smoke test: " + url.origin + url.pathname);
  },
  serviceBindings: { ASSETS: async () => new Response("Local asset fixture", { status: 404 }) },
}));
const steps: unknown[] = [];
try {
  const db = await mf.getD1Database("DB");
  const fixture = new SQLiteD1();
  try {
    const shadow = new Set(fixture.sqlite.prepare("PRAGMA table_list").all().filter((row) => row.type === "shadow").map((row) => row.name));
    const objects = fixture.sqlite.prepare(`SELECT type,name,sql FROM sqlite_master
      WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'
      ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 ELSE 2 END,name`).all();
    for (const object of objects) {
      if (!shadow.has(object.name)) await db.prepare(String(object.sql)).run();
    }
  } finally { fixture.close(); }
  await db.prepare(`INSERT INTO sources(id,name,url,section,tier,treatment,ingestion_type,active)
    VALUES (1,'Local fictional publisher',?,'A','A','vendor-reported','manual',1)`).bind(sourceOrigin).run();
  await db.prepare(`INSERT INTO feed_items(id,source_id,url,url_hash,title,ingestion_status)
    VALUES (50,1,?,'existing-historical-source','Existing historical source','published')`)
    .bind(sourceOrigin + "/historical").run();
  await db.prepare(`INSERT INTO story_clusters(id,title,slug,summary,evidence_status,publication_status,is_published,published_at,reviewed_by,reviewed_at)
    VALUES (100,'Existing historical story','existing-historical-story','Previously published summary.','vendor_reported','published',1,
      '2026-10-01T09:00:00Z','historic@example.test','2026-10-01T09:00:00Z')`).run();
  await db.prepare("INSERT INTO story_cluster_members(cluster_id,feed_item_id,is_primary) VALUES (100,50,1)").run();
  const historical = await db.prepare("SELECT * FROM story_clusters WHERE id=100").first();
  const unauthenticated = await mf.dispatchFetch(origin + "/admin/stories");
  assert.equal(unauthenticated.status, 401);
  steps.push({ route: "/admin/stories", method: "GET", authenticated: false, status: unauthenticated.status });
  await unauthenticated.body?.cancel();
  async function request(path: string, form?: Record<string, string>, role = "publisher") {
    const headers = { "Cf-Access-Jwt-Assertion": token(role + "@example.test"), Origin: origin,
      ...(form ? { "Content-Type": "application/x-www-form-urlencoded" } : {}) };
    const response = await mf.dispatchFetch(origin + path, {
      method: form ? "POST" : "GET", headers, body: form ? new URLSearchParams(form).toString() : undefined,
      redirect: "manual",
    });
    const body = await response.text();
    steps.push({ route: path, method: form ? "POST" : "GET", action: form?.action, role,
      status: response.status, location: response.headers.get("location") });
    return { response, body };
  }
  const initial = await request("/admin/stories");
  assert.equal(initial.response.status, 200, initial.body.slice(-2000));
  assert.ok(initial.body.includes("Existing historical story"));
  const capture = { action: "capture", sourceId: "1", url: sourceOrigin + "/submitted?utm_source=weekend" };
  const captured = await request("/admin/stories", capture);
  assert.equal(captured.response.status, 200, captured.body.slice(-3000));
  const article = await db.prepare("SELECT * FROM feed_items WHERE url=?")
    .bind(sourceOrigin + "/article").first<Record<string, unknown>>();
  assert.ok(article, captured.body);
  const metadata = JSON.parse(String(article.raw_metadata));
  assert.equal(metadata.manualCapture.submittedUrl, capture.url);
  assert.equal(metadata.manualCapture.resolvedUrl, sourceOrigin + "/article");
  assert.equal(metadata.manualCapture.canonicalUrl, sourceOrigin + "/article");
  assert.equal(article.title, "Fictional manual article headline");
  assert.equal(article.source_id, 1);
  assert.equal(Date.parse(String(article.published_at)), Date.parse("2026-11-07T09:00:00Z"));
  assert.ok(metadata.manualCapture.sourceDocumentId);
  const repeated = await request("/admin/stories", capture);
  assert.equal(repeated.response.status, 200, repeated.body);
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM feed_items").first<{ n: number }>())!.n, 2);
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM source_document_versions").first<{ n: number }>())!.n, 1);
  const sourceDocument = await db.prepare("SELECT * FROM source_documents WHERE id=?")
    .bind(metadata.manualCapture.sourceDocumentId).first();
  assert.equal(sourceDocument!.retrieval_state, "available");
  const version = await db.prepare("SELECT * FROM source_document_versions WHERE id=?")
    .bind(metadata.manualCapture.sourceDocumentVersionId).first();
  assert.equal(version!.storage_state, "metadata_only");
  const ambiguous = await request("/admin/stories", { ...capture, url: sourceOrigin + "/article?source=other-article" });
  assert.equal(ambiguous.response.status, 422);
  assert.ok(ambiguous.body.includes("Article identity is ambiguous"));
  const unavailable = await request("/admin/stories", { ...capture, url: "http://127.0.0.1/private" });
  assert.equal(unavailable.response.status, 422);
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM editorial_candidates WHERE state='failed'").first<{ n: number }>())!.n, 1);
  const create = { action: "create", requestId: crypto.randomUUID() };
  const created = await request("/admin/stories", create);
  assert.equal(created.response.status, 303, created.body);
  const location = created.response.headers.get("location")!;
  const storyId = Number(new URL(location, origin).searchParams.get("id"));
  assert.ok(storyId > 100);
  const repeatedCreate = await request("/admin/stories", create);
  assert.equal(repeatedCreate.response.headers.get("location"), location);
  const storyPath = "/admin/stories?id=" + storyId;
  let story = await db.prepare("SELECT * FROM story_clusters WHERE id=?").bind(storyId).first<Record<string, unknown>>();
  const save = {
    action: "save", expectedUpdatedAt: String(story!.updated_at), title: "Weekend manually written story",
    summary: "An editor-written summary of the fictional article, saved as a draft.",
    articleText: "The complete manually written article text. No AI-generated conclusion is used.",
    whyItMatters: "Demonstrates a functional local editorial workflow.", topic: "models", imageUrl: "",
    evidenceStatus: "vendor_reported", state: "draft", articleIds: String(article.id),
  };
  assert.equal((await request(storyPath, { ...save, evidenceStatus: "confirmed" })).response.status, 422,
    "Manual editing must not bypass high-impact evidence approval");
  assert.equal((await request(storyPath, save)).response.status, 303);
  const reopened = await request(storyPath);
  assert.ok(reopened.body.includes(save.articleText));
  assert.ok(reopened.body.includes("Fictional manual article headline"));
  story = await db.prepare("SELECT * FROM story_clusters WHERE id=?").bind(storyId).first();
  const edited = { ...save, expectedUpdatedAt: String(story!.updated_at), articleText: save.articleText + " Edited after reopening.", state: "review" };
  assert.equal((await request(storyPath, edited)).response.status, 303);
  assert.equal((await request(storyPath, save)).response.status, 422, "Stale saves must fail visibly");
  story = await db.prepare("SELECT * FROM story_clusters WHERE id=?").bind(storyId).first();
  const revision = String(story!.updated_at);
  const concurrent = await Promise.all([
    request(storyPath, { ...edited, expectedUpdatedAt: revision, articleText: "Concurrent editor A", articleIds: String(article.id) }),
    request(storyPath, { ...edited, expectedUpdatedAt: revision, articleText: "Concurrent editor B", articleIds: "" }),
  ]);
  assert.deepEqual(concurrent.map((item) => item.response.status).sort(), [303, 422]);
  story = await db.prepare("SELECT * FROM story_clusters WHERE id=?").bind(storyId).first();
  const memberCount = (await db.prepare("SELECT COUNT(*) n FROM story_cluster_members WHERE cluster_id=?").bind(storyId).first<{ n: number }>())!.n;
  assert.equal(memberCount, story!.editorial_analysis === "Concurrent editor A" ? 1 : 0, "A stale editor must never replace the winning source list");
  assert.equal((await request(storyPath, { ...edited, expectedUpdatedAt: String(story!.updated_at) })).response.status, 303);
  story = await db.prepare("SELECT * FROM story_clusters WHERE id=?").bind(storyId).first();
  const publish = { action: "publish", expectedUpdatedAt: String(story!.updated_at), approved: "yes" };
  assert.equal((await request(storyPath, publish, "reader")).response.status, 403);
  assert.equal((await request(storyPath, { ...publish, approved: "" })).response.status, 422);
  const published = await request(storyPath, publish);
  assert.equal(published.response.status, 303, published.body);
  const publicPath = published.response.headers.get("location")!;
  const publicResponse = await mf.dispatchFetch(origin + publicPath);
  const publicStory = { body: await publicResponse.text() };
  steps.push({ route: publicPath, method: "GET", status: publicResponse.status, authenticated: false });
  assert.equal(publicResponse.status, 200, publicStory.body.slice(-2000));
  for (const value of [save.title, save.summary, edited.articleText, sourceOrigin + "/article", "Local fictional publisher"]) {
    assert.ok(publicStory.body.includes(value), "Missing public content: " + value);
  }
  assert.equal((await request("/admin/stories", create)).response.headers.get("location"), location, "Creation retry after publication must reuse its receipt");
  assert.equal((await request("/admin/stories?id=100", { ...edited, expectedUpdatedAt: String(historical!.updated_at) })).response.status, 422);
  assert.deepEqual(await db.prepare("SELECT * FROM story_clusters WHERE id=100").first(), historical);
  assert.equal((await request("/stories/existing-historical-story")).response.status, 200);
  const counts = {};
  for (const table of ["feed_items", "source_documents", "source_document_versions", "story_clusters", "story_cluster_members", "editorial_candidates", "admin_audit_log"]) {
    Object.assign(counts, { [table]: (await db.prepare("SELECT COUNT(*) n FROM " + table).first<{ n: number }>())!.n });
  }
  const evidenceData = { baseline: "26dbc63788f1b345fc9387022f316c75a44f2617", runtime: "local workerd and D1", runtimePath, remoteRequests: 0,
    steps, article, metadata, sourceDocument, version, story: await db.prepare("SELECT * FROM story_clusters WHERE id=?").bind(storyId).first(),
    counts, outboundFixtureRequests: outbound, publicPath, historicalStoryUnchanged: true };
  writeFileSync(join(evidence, "smoke.json"), JSON.stringify(evidenceData, null, 2) + "\n");
  writeFileSync(join(evidence, "public-story.html"), publicStory.body);
  writeFileSync(join(evidence, "editor.html"), reopened.body);
  console.log("CONTENT_READY_SMOKE " + JSON.stringify(evidenceData, null, 2));
} finally { await mf.dispose(); }
