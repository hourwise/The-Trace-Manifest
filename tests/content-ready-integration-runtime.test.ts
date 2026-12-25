// Run after building the Pages Worker. Every external request is handled by
// the local outbound fixture below. D1 and R2 are real local workerd bindings.
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { SQLiteD1 } from "./sqlite-d1";
import { build } from "esbuild";
import { createWorkflowHarness, DRAFT_V1, DRAFT_V2, PUBLISHED_EDIT, UNPUBLISHED_DRAFT, EXISTING_EVIDENCE } from "./fixtures/content-ready-02/workflow";
import { getPublicKnowledgeEvidence, getPublicStoryEvidence } from "../src/lib/server/public-evidence";
import { retrieveApprovedKnowledge } from "../src/lib/server/ask-evidence";

const evidence = resolve(process.env.TRACE_CONTENT_EVIDENCE ?? ".tmp/content-ready-integration-local");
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
const runtimeId = crypto.randomUUID().slice(0, 8);
const runtimePath = resolve(".wrangler/join-" + runtimeId);
const ingestionOrigin = "https://ingestion.content-ready.test";
const secret = "local-only-content-ready-integration-secret";
const ingestion = await build({ entryPoints: ["workers/ingestion/index.ts"], bundle: true,
  format: "esm", platform: "browser", external: ["node:crypto"], write: false });
const shared = {
  compatibilityDate: "2026-07-12", compatibilityFlags: ["nodejs_compat"],
  d1Databases: { DB: "content-ready-integration-local" }, r2Buckets: { RAW_STORE: "content-ready-integration-local-raw" },
};
// Reuse the prior-reviewed Knowledge fixture, now backed by actual private
// source text, a chunk and provenance. No assertion is accepted during the
// editorial scenario and the social post never becomes a claim/assertion.
const seedHarness = await createWorkflowHarness();
const seedRows = Object.fromEntries(["editorial_sections", "editorial_topics", "source_documents", "source_document_versions", "source_chunks", "provenance_groups", "canonical_claims", "claim_assertions"]
  .map((table) => [table, seedHarness.database.sqlite.prepare("SELECT * FROM " + table).all()]));
seedHarness.restore();
const mf = new Miniflare(convertV4MiniflareOptions({
  host: "127.0.0.1", cf: false, telemetry: { enabled: false },
  resourcePersistencePath: runtimePath, resourceTmpPath: resolve(".wrangler/tmp-" + runtimeId),
  unsafeDevRegistryPath: resolve(".wrangler/reg-" + runtimeId),
  workers: [{ name: "pages", ...shared, modules, modulesRoot, bindings: {
    TRACE_ENVIRONMENT: "preview", TRACE_ALLOWED_ORIGINS: origin,
    CF_ACCESS_TEAM_DOMAIN: "local-content-ready.cloudflareaccess.com", CF_ACCESS_AUD: "local-content-ready",
    TRACE_ADMIN_PUBLISHERS: "publisher@example.test", TRACE_ADMIN_READERS: "reader@example.test",
    TRACE_AI_PUBLIC_ENABLED: "false", TRACE_AI_EDITORIAL_ENABLED: "false",
    TRACE_INGESTION_WORKER_URL: ingestionOrigin, TRACE_INTERNAL_SERVICE_SECRET: secret,
  },
  outboundService: async (request) => {
    const url = new URL(request.url);
    outbound.push(url.origin + url.pathname);
    if (url.origin === ingestionOrigin) return (await mf.getWorker("ingestion")).fetch(request);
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
  }, { name: "ingestion", ...shared, modules: true, script: ingestion.outputFiles[0].text,
    bindings: { TRACE_ENVIRONMENT: "preview", TRACE_INTERNAL_SERVICE_SECRET: secret,
      TRACE_AI_PUBLIC_ENABLED: "false", TRACE_AI_EDITORIAL_ENABLED: "false" },
    outboundService: async (request) => { throw new Error("Unexpected ingestion network request: " + request.url); },
  }],
}));
const steps: unknown[] = [];
try {
  const db = await mf.getD1Database("DB", "pages");
  const raw = await mf.getR2Bucket("RAW_STORE", "pages");
  await raw.put("local-adapter-probe", "local R2");
  assert.equal(await (await mf.getR2Bucket("RAW_STORE", "ingestion")).get("local-adapter-probe").then((value) => value?.text()), "local R2");
  await raw.delete("local-adapter-probe");
  await raw.put(EXISTING_EVIDENCE.originalKey, EXISTING_EVIDENCE.sourceText);
  const fixture = new SQLiteD1();
  try {
    // SQLiteD1 already represents the 0070 column-compatible shape via 0063.
    // Include baseline sidecars that its focused evidence fixture omits.
    for (const file of ["db/migration-0069-trace-d1-reverse-membership-index.sql", "db/migration-0071-trace-v1-bounded-activation.sql", "db/migration-0080-local-news-import.sql"]) {
      fixture.sqlite.exec(readFileSync(file, "utf8"));
    }
    const shadow = new Set(fixture.sqlite.prepare("PRAGMA table_list").all().filter((row) => row.type === "shadow").map((row) => row.name));
    const objects = fixture.sqlite.prepare(`SELECT type,name,sql FROM sqlite_master
      WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'
      ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 ELSE 2 END,name`).all();
    for (const object of objects) {
      if (!shadow.has(object.name)) await db.prepare(String(object.sql)).run();
    }
  } finally { fixture.close(); }
  for (const [table, rows] of Object.entries(seedRows)) {
    for (const row of rows) {
      const fields = Object.keys(row);
      await db.prepare(`INSERT INTO ${table} (${fields.join(",")}) VALUES (${fields.map(() => "?").join(",")})`)
        .bind(...Object.values(row)).run();
    }
  }
  const reviewedFixtureBefore = await db.prepare("SELECT * FROM claim_assertions ORDER BY id").all();
  const reviewedVersion = await db.prepare("SELECT * FROM source_document_versions WHERE id=?").bind(EXISTING_EVIDENCE.versionId).first<Record<string, unknown>>();
  assert.equal(createHash("sha256").update(await (await raw.get(EXISTING_EVIDENCE.originalKey))!.text()).digest("hex"), reviewedVersion!.content_hash);
  for (const statement of readFileSync("db/migration-0024-social-signals.sql", "utf8").replace(/--[^\n]*/g, "").split(";").filter((sql) => sql.trim())) {
    await db.prepare(statement).run();
  }
  await db.prepare(`INSERT INTO social_signals(id,platform,canonical_url,canonical_url_hash,submitted_by)
    VALUES (10,'reddit','https://reddit.com/comments/legacy1','legacy-hash','historic@example.test')`).run();
  const legacyBefore = await db.prepare("SELECT * FROM social_signals WHERE id=10").first<Record<string, unknown>>();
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
    const headers = { ...(role === "public" ? {} : { "Cf-Access-Jwt-Assertion": token(role + "@example.test") }), Origin: origin,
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
  async function json(path: string, method: string, body?: unknown, role = "publisher") {
    const response = await mf.dispatchFetch(origin + path, { method,
      headers: { "Cf-Access-Jwt-Assertion": token(role + "@example.test"), Origin: origin, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body) });
    const data = await response.json() as Record<string, any>;
    steps.push({ route: path, method, role, status: response.status, body: data });
    return { status: response.status, data };
  }
  const preMigration = await json("/api/admin/social-signals", "POST", { platform: "reddit", url: "https://reddit.com/comments/pre0081", reason: "Legacy URL-only submission" });
  assert.equal(preMigration.status, 201, JSON.stringify(preMigration));
  const premature = await json("/api/admin/social-signals", "POST", { platform: "reddit", url: "https://reddit.com/comments/new0081", reason: "Preserve the original post text", authorHandle: "u/fixture", postText: "Must not silently discard text before the migration" });
  assert.equal(premature.status, 503, JSON.stringify(premature));
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM social_signals").first<{ n: number }>())!.n, 2, "A failed pre-migration capture must write no row");
  const migrationStatements = readFileSync("db/migration-0081-social-post-capture.sql", "utf8").replace(/--[^\n]*/g, "").split(";").filter((sql) => sql.trim());
  for (const sql of migrationStatements) await db.prepare(sql).run();
  await assert.rejects(db.prepare(migrationStatements[0]).run(), /duplicate column/i);
  const legacyAfter = await db.prepare("SELECT * FROM social_signals WHERE id=10").first<Record<string, unknown>>();
  for (const key of Object.keys(legacyBefore!)) assert.equal(legacyAfter![key], legacyBefore![key]);
  assert.equal(legacyAfter!.post_identity_key, null);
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
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM source_document_versions").first<{ n: number }>())!.n, 2, "One historical Knowledge version plus one captured article version");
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
  // Capture through the Pages Access gateway, signed Worker proxy and actual
  // ingestion Worker. Review/link through the existing publisher-only page.
  const post = { platform: "reddit", url: "https://www.reddit.com/r/LocalLLaMA/comments/1abc23/fictional_post/?utm_source=integration",
    authorDisplayName: "Fixture Reporter", authorHandle: "u/fixture-reporter",
    postText: "Unverified fictional social report for the integrated workflow.",
    reason: "Fictional discovery signal; assess the original separately." };
  assert.equal((await json("/api/admin/social-signals", "POST", post, "reader")).status, 403);
  const capturedPost = await json("/api/admin/social-signals", "POST", post);
  assert.equal(capturedPost.status, 201, JSON.stringify(capturedPost));
  const social = await db.prepare("SELECT * FROM social_signals WHERE post_identity_key='reddit:1abc23'").first<Record<string, unknown>>();
  assert.ok(social);
  assert.equal(social.canonical_url, post.url);
  assert.equal(social.post_text, post.postText);
  assert.equal(social.review_status, "pending");
  assert.equal((await json("/api/admin/social-signals", "POST", { ...post, url: "https://old.reddit.com/comments/1abc23/" })).status, 409);
  await request("/admin/social", { _action: "link", id: String(social.id), storyId: String(storyId) });
  assert.equal((await db.prepare("SELECT related_story_cluster_id FROM social_signals WHERE id=?").bind(social.id).first())!.related_story_cluster_id, null);
  assert.equal((await request("/admin/social", { _action: "approve", id: String(social.id), trace_summary: "Reviewed as a reference only." }, "reader")).response.status, 403);
  assert.equal((await request("/admin/social", { _action: "approve", id: String(social.id), trace_summary: "Reviewed as a reference only." })).response.status, 200);
  assert.equal((await request("/admin/social", { _action: "link", id: String(social.id), storyId: String(storyId) })).response.status, 200);
  const linkedSocial = await db.prepare("SELECT * FROM social_signals WHERE id=?").bind(social.id).first<Record<string, unknown>>();
  assert.equal(linkedSocial!.related_story_cluster_id, storyId);
  assert.equal(linkedSocial!.story_linked_by, "publisher@example.test");
  assert.equal(linkedSocial!.evidence_status, "unreviewed");
  // Neither social review nor story association may mutate reviewed claims.
  assert.deepEqual((await db.prepare("SELECT * FROM claim_assertions ORDER BY id").all()).results, reviewedFixtureBefore.results);
  const knowledgeCreate = await json("/api/admin/knowledge/draft", "POST", { fields: DRAFT_V1 });
  assert.equal(knowledgeCreate.status, 201, JSON.stringify(knowledgeCreate));
  const documentId = String(knowledgeCreate.data.id);
  assert.equal((await json("/api/admin/knowledge/draft", "POST", { fields: DRAFT_V1 })).status, 409);
  assert.equal((await json("/api/admin/knowledge/draft", "PUT", { id: documentId, fields: DRAFT_V2, expectedRevision: 1, changeSummary: "Clarify answer" })).status, 200);
  const knowledgeReopened = await request("/admin/knowledge/editor?id=" + documentId);
  assert.equal(knowledgeReopened.response.status, 200);
  assert.ok(knowledgeReopened.body.includes(DRAFT_V2.directAnswer));
  assert.ok(!(await retrieveApprovedKnowledge(db as unknown as D1Database, DRAFT_V1.title)).some((item) => JSON.stringify(item).includes(documentId)));
  assert.equal((await json("/api/admin/knowledge/submit", "POST", { id: documentId, expectedRevision: 2 })).status, 200);
  assert.equal((await json("/api/admin/knowledge/approve", "PATCH", { id: documentId }, "reader")).status, 403);
  assert.equal((await json("/api/admin/knowledge/approve", "PATCH", { id: documentId })).status, 409);
  for (const [sectionKey, claimRelationship] of [["direct_answer", "answers"], ["detailed_explanation", "supports"]]) {
    const mapped = await json("/api/admin/knowledge/map", "POST", {
      knowledgeDocumentId: documentId, sectionKey, canonicalClaimId: EXISTING_EVIDENCE.claimId, claimRelationship,
      assertions: [{ claimAssertionId: EXISTING_EVIDENCE.assertionId, relationship: "supports" }],
      requestId: "integration-map-" + sectionKey,
    });
    assert.equal(mapped.status, 200, JSON.stringify(mapped));
  }
  // Saving a mapped submission returns it to draft; mappings do not substitute
  // for submitting the actual current text for review.
  assert.equal((await json("/api/admin/knowledge/draft", "PUT", { id: documentId, fields: DRAFT_V2, expectedRevision: 2, changeSummary: "Final review copy" })).status, 200);
  const unsubmitted = await json("/api/admin/knowledge/approve", "PATCH", { id: documentId });
  assert.equal(unsubmitted.status, 409);
  assert.equal(unsubmitted.data.code, "knowledge_not_submitted");
  assert.equal((await json("/api/admin/knowledge/submit", "POST", { id: documentId, expectedRevision: 3 })).status, 200);
  assert.equal((await json("/api/admin/knowledge/approve", "PATCH", { id: documentId, visibility: "public_knowledge" })).status, 200);
  const knowledgePath = "/knowledge/doc/" + documentId;
  let knowledgePublic = await request(knowledgePath, undefined, "public");
  assert.equal(knowledgePublic.response.status, 200);
  assert.ok(knowledgePublic.body.includes(DRAFT_V2.directAnswer));
  assert.ok((await retrieveApprovedKnowledge(db as unknown as D1Database, DRAFT_V1.title)).some((item) => JSON.stringify(item).includes(documentId)));
  assert.ok(knowledgePublic.body.includes(EXISTING_EVIDENCE.sourceText.split("\n")[0]));
  assert.ok(knowledgePublic.body.includes(EXISTING_EVIDENCE.sourceUrl));
  assert.ok(!knowledgePublic.body.includes("Private fixture context retained"));
  const rejectedProposal = await json("/api/admin/knowledge/draft", "PUT", { id: documentId, expectedRevision: 3,
    fields: { ...PUBLISHED_EDIT, limitations: "This material limitation lacks its own reviewed mapping." }, changeSummary: "Unmapped material section" });
  assert.equal(rejectedProposal.status, 202);
  const beforeRefusal = await db.prepare("SELECT * FROM knowledge_documents WHERE id=?").bind(documentId).first();
  assert.equal((await json("/api/admin/knowledge/revisions", "PATCH", { revisionId: rejectedProposal.data.revisionId, decision: "approve" })).status, 409);
  assert.deepEqual(await db.prepare("SELECT * FROM knowledge_documents WHERE id=?").bind(documentId).first(), beforeRefusal);
  assert.equal((await json("/api/admin/knowledge/revisions", "PATCH", { revisionId: rejectedProposal.data.revisionId, decision: "reject" })).status, 200);
  const validProposal = await json("/api/admin/knowledge/draft", "PUT", { id: documentId, expectedRevision: 4,
    fields: PUBLISHED_EDIT, changeSummary: "Reviewed revision" });
  assert.equal(validProposal.status, 202, JSON.stringify(validProposal));
  await db.prepare("UPDATE claim_assertions SET freshness_state='stale' WHERE id=?").bind(EXISTING_EVIDENCE.assertionId).run();
  assert.equal((await json("/api/admin/knowledge/revisions", "PATCH", { revisionId: validProposal.data.revisionId, decision: "approve" })).status, 409);
  assert.deepEqual(await db.prepare("SELECT * FROM knowledge_documents WHERE id=?").bind(documentId).first(), beforeRefusal);
  await db.prepare("UPDATE claim_assertions SET freshness_state='current' WHERE id=?").bind(EXISTING_EVIDENCE.assertionId).run();
  assert.equal((await json("/api/admin/knowledge/revisions", "PATCH", { revisionId: validProposal.data.revisionId, decision: "approve" }, "reader")).status, 403);
  assert.equal((await json("/api/admin/knowledge/revisions", "PATCH", { revisionId: validProposal.data.revisionId, decision: "approve" })).status, 200);
  knowledgePublic = await request(knowledgePath, undefined, "public");
  assert.ok(knowledgePublic.body.includes(PUBLISHED_EDIT.directAnswer));
  const hidden = await json("/api/admin/knowledge/draft", "POST", { fields: UNPUBLISHED_DRAFT });
  assert.equal(hidden.status, 201);
  assert.equal((await request("/knowledge/doc/" + hidden.data.id, undefined, "public")).response.status, 404);
  // A proposed assertion remains ineligible in public evidence even if it has
  // identical source identity. Do not accept it to make the test pass.
  await db.prepare(`INSERT INTO claim_assertions(id,canonical_claim_id,source_document_version_id,source_chunk_id,start_locator,end_locator,provenance_group_id,assertion_text,relationship,source_role,directness,evidence_treatment,admission_state,freshness_state,extraction_method,extraction_version,reviewer_state)
    SELECT 'integration-proposed-assertion',canonical_claim_id,source_document_version_id,source_chunk_id,start_locator,end_locator,provenance_group_id,'UNREVIEWED ASSERTION MUST STAY PRIVATE',relationship,source_role,directness,evidence_treatment,admission_state,freshness_state,extraction_method,extraction_version,'proposed'
    FROM claim_assertions WHERE id=?`).bind(EXISTING_EVIDENCE.assertionId).run();
  assert.equal((await json("/api/admin/knowledge/map", "POST", { knowledgeDocumentId: documentId, sectionKey: "direct_answer",
    canonicalClaimId: EXISTING_EVIDENCE.claimId, claimRelationship: "answers",
    assertions: [{ claimAssertionId: "integration-proposed-assertion", relationship: "supports" }], requestId: "integration-proposed-map" })).status, 409);
  // A metadata-only fixture state must suppress this assertion; restoring the
  // original extracted state restores visibility without changing its review.
  await db.prepare("UPDATE source_document_versions SET extraction_state='metadata_only' WHERE id=?").bind(EXISTING_EVIDENCE.versionId).run();
  assert.equal((await getPublicKnowledgeEvidence(db as unknown as D1Database, documentId)).assertionCount, 0);
  assert.ok(!(await request(knowledgePath, undefined, "public")).body.includes(EXISTING_EVIDENCE.sourceText.split("\n")[0]));
  await db.prepare("UPDATE source_document_versions SET extraction_state='extracted' WHERE id=?").bind(EXISTING_EVIDENCE.versionId).run();
  const publicKnowledgeEvidence = await getPublicKnowledgeEvidence(db as unknown as D1Database, documentId);
  const publicStoryEvidence = await getPublicStoryEvidence(db as unknown as D1Database, storyId);
  assert.ok(!JSON.stringify([publicKnowledgeEvidence, publicStoryEvidence]).includes("integration-proposed-assertion"));
  assert.ok(publicKnowledgeEvidence.assertionCount > 0);
  assert.equal(publicKnowledgeEvidence.sourceCount, 1);
  assert.equal(publicKnowledgeEvidence.provenanceGroupCount, 1);
  const finalPublic = await request(publicPath);
  assert.ok(!finalPublic.body.includes(post.postText));
  assert.ok(!knowledgePublic.body.includes("UNREVIEWED ASSERTION MUST STAY PRIVATE"));
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM claim_assertions WHERE reviewer_state='accepted'").first<{ n: number }>())!.n, 1);
  // 01R: both proposals start from the same authorised public version. B is
  // published first; A must remain pending and cannot restore its older text.
  const proposalTemplate = JSON.parse(String((await db.prepare("SELECT document_json FROM knowledge_document_revisions WHERE id=?")
    .bind(validProposal.data.revisionId).first<Record<string, unknown>>())!.document_json));
  const answers = {
    A: "Revision A describes the external retrieval store in the reviewed source.",
    B: "Revision B is the latest authorised explanation of the reviewed external retrieval store.",
  };
  const proposeFromCurrent = async (label: "A" | "B") => {
    const payload = { ...proposalTemplate, directAnswer: answers[label],
      documentJson: String(proposalTemplate.documentJson).replaceAll(PUBLISHED_EDIT.directAnswer, answers[label]) };
    const result = await json("/api/admin/knowledge/revisions", "POST", { knowledgeDocumentId: documentId, payload,
      rationale: "Stale-revision regression from the same published base", changeSummary: "Revision " + label });
    assert.equal(result.status, 201, JSON.stringify(result));
    return String(result.data.revisionId);
  };
  const revisionA = await proposeFromCurrent("A");
  const revisionB = await proposeFromCurrent("B");
  const publishedB = await json("/api/admin/knowledge/revisions", "PATCH", { revisionId: revisionB, decision: "approve" });
  assert.equal(publishedB.status, 200);
  const publicB = await request(knowledgePath, undefined, "public");
  assert.equal(publicB.response.status, 200);
  assert.ok(publicB.body.includes(answers.B));
  const publicationSnapshot = async () => ({
    document: await db.prepare("SELECT * FROM knowledge_documents WHERE id=?").bind(documentId).first(),
    revisions: (await db.prepare("SELECT * FROM knowledge_document_revisions WHERE knowledge_document_id=? ORDER BY revision_number").bind(documentId).all()).results,
    decisions: (await db.prepare("SELECT decision.* FROM knowledge_revision_decisions decision JOIN knowledge_document_revisions revision ON revision.id=decision.revision_id WHERE revision.knowledge_document_id=? ORDER BY revision.revision_number").bind(documentId).all()).results,
    audit: (await db.prepare("SELECT * FROM admin_audit_log ORDER BY rowid").all()).results,
    search: (await db.prepare("SELECT * FROM knowledge_search_records ORDER BY rowid").all()).results,
  });
  const beforeStaleApproval = await publicationSnapshot();
  const staleApproval = await json("/api/admin/knowledge/revisions", "PATCH", { revisionId: revisionA, decision: "approve" });
  const afterStaleApproval = await publicationSnapshot();
  const publicAfterStale = await request(knowledgePath, undefined, "public");
  const askedAfterStale = await retrieveApprovedKnowledge(db as unknown as D1Database, DRAFT_V1.title);
  const retrievalText = JSON.stringify(askedAfterStale);
  const staleRevisionEvidence = { revisionA, revisionB, publishedBStatus: publishedB.status,
    staleApprovalStatus: staleApproval.status, staleApprovalBody: staleApproval.data,
    expectedStaleStatus: 409, before: beforeStaleApproval, after: afterStaleApproval,
    publicShowsB: publicAfterStale.body.includes(answers.B), publicShowsA: publicAfterStale.body.includes(answers.A),
    askShowsB: retrievalText.includes(answers.B), askShowsA: retrievalText.includes(answers.A),
    unchangedOnRefusal: JSON.stringify(beforeStaleApproval) === JSON.stringify(afterStaleApproval) };
  writeFileSync(join(evidence, "stale-revision.json"), JSON.stringify(staleRevisionEvidence, null, 2) + "\n");
  console.log("STALE_REVISION_01R " + JSON.stringify({ revisionA, revisionB, status: staleApproval.status,
    publicShowsB: staleRevisionEvidence.publicShowsB, unchangedOnRefusal: staleRevisionEvidence.unchangedOnRefusal }));
  assert.equal(staleApproval.status, 409, "A proposal from an obsolete public base must conflict");
  assert.equal(staleApproval.data.code, "revision_changed");
  assert.deepEqual(afterStaleApproval, beforeStaleApproval, "A stale refusal must not write publication, revision, decision, audit or search state");
  assert.equal((await db.prepare("SELECT status FROM knowledge_document_revisions WHERE id=?").bind(revisionA).first())!.status, "draft");
  assert.ok(staleRevisionEvidence.publicShowsB && !staleRevisionEvidence.publicShowsA);
  assert.ok(staleRevisionEvidence.askShowsB && !staleRevisionEvidence.askShowsA);
  knowledgePublic = publicAfterStale;
  const counts = {};
  for (const table of ["feed_items", "source_documents", "source_document_versions", "story_clusters", "story_cluster_members", "editorial_candidates", "admin_audit_log", "social_signals", "knowledge_documents", "knowledge_document_claims", "knowledge_document_claim_assertions", "claim_assertions"]) {
    Object.assign(counts, { [table]: (await db.prepare("SELECT COUNT(*) n FROM " + table).first<{ n: number }>())!.n });
  }
  const evidenceData = { baseline: "26dbc63788f1b345fc9387022f316c75a44f2617", runtime: "local workerd and D1", runtimePath, remoteRequests: 0,
    steps, article, metadata, sourceDocument, version, story: await db.prepare("SELECT * FROM story_clusters WHERE id=?").bind(storyId).first(),
    counts, outboundFixtureRequests: outbound, publicPath, knowledgePath, linkedSocial, publicKnowledgeEvidence, publicStoryEvidence, staleRevisionEvidence,
    historicalStoryUnchanged: true, migration: { legacyBefore, legacyAfter, rerunRejected: true },
    reviewedEvidenceFixture: "Prior-reviewed Knowledge fixture strengthened with private R2 text, actual hash, extracted chunk, locators and reviewer provenance; review decision preserved.",
    knowledge02A: "cc72eaebf469fd1abe7bba7973bac23305c00ffe plus integration atomic revision-state guard; local verification only." };
  writeFileSync(join(evidence, "integration-smoke.json"), JSON.stringify(evidenceData, null, 2) + "\n");
  writeFileSync(join(evidence, "integration-public-story.html"), publicStory.body);
  writeFileSync(join(evidence, "integration-public-knowledge.html"), knowledgePublic.body);
  console.log("CONTENT_READY_INTEGRATION_SMOKE " + JSON.stringify(evidenceData, null, 2));
} finally { await mf.dispose(); }
