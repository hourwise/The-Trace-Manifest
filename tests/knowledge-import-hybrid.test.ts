import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { SQLiteD1 } from "./sqlite-d1";
import {
  canonicalJson,
  canonicalItemsJsonl,
  sha256Hex,
  validateKnowledgeBatchBody,
  stageKnowledgeBatch,
  autoApproveCatalogueItems,
  listImportQueue,
  reviewImportItem,
  ImportReviewError,
  KNOWLEDGE_BATCH_SCHEMA_VERSION,
  AUTO_APPROVE_CATALOGUE_AUDIT_ACTION,
  REVIEW_IMPORT_ITEM_AUDIT_ACTION,
} from "../src/lib/server/knowledge-import";
import { GET as reviewGet, POST as reviewPost } from "../src/pages/api/admin/knowledge/import-review";

const MIGRATION_0080 = readFileSync("db/migration-0080-local-news-import.sql", "utf8");
const MIGRATION_0082 = readFileSync("db/migration-0082-local-knowledge-import.sql", "utf8");
const ORIGIN = "https://import-review.example";
const PUBLISHER = { email: "publisher@example.test", role: "publisher" as const, subject: "pub", expiresAt: 9_999_999_999 };
const READER = { email: "reader@example.test", role: "reader" as const, subject: "read", expiresAt: 9_999_999_999 };

function freshDb(): SQLiteD1 {
  const db = new SQLiteD1();
  db.sqlite.exec(MIGRATION_0082);
  return db;
}

/** The full migrated schema stack, including the 0080 news_import_* triggers. */
function fullSchemaDb(): SQLiteD1 {
  const db = new SQLiteD1();
  db.sqlite.exec(MIGRATION_0080);
  db.sqlite.exec(MIGRATION_0082);
  return db;
}

const baseItem = (index: number, recordType: string, overrides: Record<string, unknown> = {}) => ({
  itemId: `hybrid-item-${index}`,
  idempotencyKey: index.toString(16).padStart(64, "0"),
  recordType,
  proposedAction: "create",
  canonicalUrl: `https://records.example.com/item-${index}`,
  normalizedHash: (index * 11 + 5).toString(16).padStart(64, "0"),
  payload: { index, kind: recordType },
  ...overrides,
});

async function batchBody(items: Record<string, unknown>[], options: { batchId?: string; producer?: unknown } = {}) {
  const manifest: Record<string, unknown> = {
    schemaVersion: KNOWLEDGE_BATCH_SCHEMA_VERSION,
    batchId: options.batchId ?? "TRACE-KNOW-HYBRID-0001",
    localRunId: "hybrid-local-run-0001",
    operatorIdentity: "workstation@example.test",
    producer: options.producer ?? { system: "trace-local-acquisition", version: "0.1.0", catalogueAutoPromotion: true },
    itemCount: items.length,
  };
  manifest.itemsSha256 = await sha256Hex(canonicalItemsJsonl(items));
  manifest.batchChecksum = await sha256Hex(`${canonicalJson(manifest)}\n${manifest.itemsSha256 as string}`);
  return JSON.stringify({ manifest, items });
}

async function stage(db: SQLiteD1, items: Record<string, unknown>[], options: { batchId?: string; producer?: unknown } = {}) {
  const raw = await batchBody(items, options);
  const validation = await validateKnowledgeBatchBody(raw);
  if (!validation.ok) throw new Error(validation.error);
  const result = await stageKnowledgeBatch(db.asD1(), validation.batch, {
    channel: "importer", operator: "workstation-importer@example.test", requestId: `req-${options.batchId ?? "hybrid"}`,
  });
  return result;
}

const itemsOf = (db: SQLiteD1, batchId: string) =>
  db.sqlite.prepare("SELECT * FROM knowledge_import_items WHERE batch_id = ? ORDER BY id").all(batchId) as Record<string, unknown>[];
const auditsOf = (db: SQLiteD1) =>
  db.sqlite.prepare("SELECT * FROM admin_audit_log ORDER BY id").all() as Record<string, unknown>[];

function reviewEnv(db: SQLiteD1) {
  return { DB: db.asD1(), TRACE_ALLOWED_ORIGINS: ORIGIN };
}

function reviewRequest(options: {
  method?: "GET" | "POST";
  query?: string;
  body?: string;
  origin?: string | null;
  operator?: typeof PUBLISHER | typeof READER;
  anonymous?: boolean;
  contentType?: string;
}) {
  const method = options.method ?? "POST";
  const headers: Record<string, string> = { "Content-Type": options.contentType ?? "application/json" };
  if (options.origin !== null) headers.Origin = options.origin ?? ORIGIN;
  return new Request(`${ORIGIN}/api/admin/knowledge/import-review${options.query ?? ""}`, {
    method,
    headers,
    body: method === "GET" ? undefined : options.body ?? "{}",
  });
}

function reviewRoute(route: typeof reviewPost, db: SQLiteD1, request: Request, operator?: typeof PUBLISHER | typeof READER) {
  return route({
    request,
    locals: { runtime: { env: reviewEnv(db) }, ...(operator ? { operator } : {}) },
  } as any) as Promise<Response>;
}

test("hybrid import auto-approves deterministic catalogue records only, with an audit trail", async () => {
  const db = freshDb();
  try {
    const result = await stage(db, [
      baseItem(1, "catalogue_record"),
      baseItem(2, "extraction_hint"),
      baseItem(3, "source_capture_request"),
      baseItem(4, "relationship_proposal"),
    ], { batchId: "TRACE-KNOW-HYBRID-0001" });
    assert.equal(result.status, 201, JSON.stringify(result.payload));
    assert.equal(result.payload.catalogueAutoApproved, 1);
    const rows = itemsOf(db, "TRACE-KNOW-HYBRID-0001");
    const byType = new Map(rows.map((row) => [String(row.record_type), row]));
    assert.equal(byType.get("catalogue_record")?.review_state, "approved");
    assert.equal(byType.get("catalogue_record")?.reviewer_required, 1, "reviewer_required stays immutable under 0082");
    for (const editorial of ["extraction_hint", "source_capture_request", "relationship_proposal"]) {
      assert.equal(byType.get(editorial)?.review_state, "pending", `${editorial} must remain pending`);
      assert.equal(byType.get(editorial)?.reviewer_required, 1, `${editorial} always requires review`);
    }
    const autoAudits = auditsOf(db).filter((row) => row.action === AUTO_APPROVE_CATALOGUE_AUDIT_ACTION);
    assert.equal(autoAudits.length, 1);
    assert.equal(autoAudits[0].operator_email, "workstation-importer@example.test");
    assert.equal(autoAudits[0].operator_role, "publisher");
    assert.equal(autoAudits[0].target_id, "TRACE-KNOW-HYBRID-0001");
    assert.equal(autoAudits[0].outcome, "succeeded");
    assert.equal(db.statementLog.every((entry) => entry.parameterCount <= 100), true);
  } finally { db.close(); }
});

test("catalogue helper never promotes editorial record types even when invoked directly", async () => {
  const db = freshDb();
  try {
    // Ordinary producer: staging leaves everything pending, then the explicit
    // helper promotes only the catalogue record.
    const staged = await stage(db, [
      baseItem(1, "catalogue_record"),
      baseItem(2, "extraction_hint"),
      baseItem(3, "source_capture_request"),
    ], { batchId: "TRACE-KNOW-HYBRID-0002", producer: { system: "workstation", version: "0.1" } });
    assert.equal(staged.status, 201);
    assert.equal(staged.payload.catalogueAutoApproved, undefined);
    for (const row of itemsOf(db, "TRACE-KNOW-HYBRID-0002")) assert.equal(row.review_state, "pending");
    const approved = await autoApproveCatalogueItems(db.asD1(), "TRACE-KNOW-HYBRID-0002", {
      operator: "publisher@example.test", requestId: "req-direct-auto",
    });
    assert.equal(approved, 1);
    const rows = itemsOf(db, "TRACE-KNOW-HYBRID-0002");
    assert.equal(rows.find((row) => row.record_type === "catalogue_record")?.review_state, "approved");
    assert.equal(rows.find((row) => row.record_type === "extraction_hint")?.review_state, "pending");
    assert.equal(rows.find((row) => row.record_type === "source_capture_request")?.review_state, "pending");
    const autoAudits = auditsOf(db).filter((row) => row.action === AUTO_APPROVE_CATALOGUE_AUDIT_ACTION);
    assert.equal(autoAudits.length, 1);
    assert.equal(autoAudits[0].operator_email, "publisher@example.test");
    assert.equal(await autoApproveCatalogueItems(db.asD1(), "TRACE-KNOW-HYBRID-0002", "publisher@example.test"), 0, "second call is a no-op");
  } finally { db.close(); }
});

test("publisher one-click Approve/Reject updates review_state, writes audit and readers can view", async () => {
  const db = freshDb();
  try {
    await stage(db, [baseItem(1, "extraction_hint"), baseItem(2, "source_capture_request")], { batchId: "TRACE-KNOW-HYBRID-0003" });
    const rows = itemsOf(db, "TRACE-KNOW-HYBRID-0003");
    const approveId = Number(rows[0].id);
    const rejectId = Number(rows[1].id);

    const approveResponse = await reviewRoute(reviewPost, db, reviewRequest({
      body: JSON.stringify({ itemId: approveId, decision: "approved", note: "Grounded source span checked." }),
    }), PUBLISHER);
    assert.equal(approveResponse.status, 200, await approveResponse.clone().text());
    const approveBody = await approveResponse.json() as Record<string, any>;
    assert.equal(approveBody.ok, true);
    assert.equal(approveBody.item.review_state, "approved");
    assert.equal(approveBody.item.reviewer_required, 1);

    const rejectResponse = await reviewRoute(reviewPost, db, reviewRequest({
      body: new URLSearchParams({ itemId: String(rejectId), decision: "rejected", note: "Needs stronger sourcing." }).toString(),
      origin: ORIGIN, contentType: "application/x-www-form-urlencoded",
    }), PUBLISHER);
    assert.equal(rejectResponse.status, 200);
    const updated = itemsOf(db, "TRACE-KNOW-HYBRID-0003");
    assert.equal(updated.find((row) => Number(row.id) === approveId)?.review_state, "approved");
    assert.equal(updated.find((row) => Number(row.id) === rejectId)?.review_state, "rejected");

    const reviewAudits = auditsOf(db).filter((row) => row.action === REVIEW_IMPORT_ITEM_AUDIT_ACTION);
    assert.equal(reviewAudits.length, 2);
    assert.deepEqual(reviewAudits.map((row) => [row.operator_email, row.operator_role, row.target_type, row.target_id, row.outcome]),
      [
        [PUBLISHER.email, "publisher", "knowledge_import_item", String(approveId), "succeeded"],
        [PUBLISHER.email, "publisher", "knowledge_import_item", String(rejectId), "succeeded"],
      ]);
    assert.match(String(reviewAudits[0].detail_code), /^approved:/);
    assert.match(String(reviewAudits[1].detail_code), /^rejected:/);

    // Reader GET can list filtered states; pending list is empty now.
    const approvedGet = await reviewRoute(reviewGet, db, reviewRequest({ method: "GET", query: "?state=approved", origin: null }), READER);
    assert.equal(approvedGet.status, 200);
    const approvedBody = await approvedGet.json() as Record<string, any>;
    assert.equal(approvedBody.ok, true);
    assert.equal(approvedBody.items.length, 1);
    assert.equal(approvedBody.items[0].id, approveId);
    assert.equal(approvedBody.items[0].payload.itemId, "hybrid-item-1");
    assert.equal((approvedBody.items[0].payload.payload as Record<string, unknown>).kind, "extraction_hint");
    const pendingGet = await reviewRoute(reviewGet, db, reviewRequest({ method: "GET", query: "?state=pending", origin: null }), READER);
    assert.equal(pendingGet.status, 200);
    assert.equal((await pendingGet.json() as Record<string, any>).items.length, 0);

    const listed = await listImportQueue(db.asD1(), { state: "all", limit: 10 });
    assert.equal(listed.length, 2);
    assert.deepEqual((await listImportQueue(db.asD1(), { state: "pending" })).length, 0);
    assert.equal((await reviewImportItem(db.asD1(), approveId, "approved", "publisher@example.test")).review_state, "approved", "repeating the same decision is idempotent");
    await assert.rejects(
      () => reviewImportItem(db.asD1(), approveId, "rejected", "publisher@example.test"),
      (error: unknown) => error instanceof ImportReviewError && error.status === 409,
    );
  } finally { db.close(); }
});

test("reader, unauthenticated and cross-origin review requests fail closed with zero writes", async () => {
  const db = freshDb();
  try {
    await stage(db, [baseItem(1, "extraction_hint")], { batchId: "TRACE-KNOW-HYBRID-0004" });
    const [row] = itemsOf(db, "TRACE-KNOW-HYBRID-0004");
    const id = Number(row.id);
    const beforeAudits = auditsOf(db).length;

    const anonymous = await reviewRoute(reviewPost, db, reviewRequest({ body: JSON.stringify({ itemId: id, decision: "approved" }) }));
    assert.equal(anonymous.status, 401);
    const anonymousGet = await reviewRoute(reviewGet, db, reviewRequest({ method: "GET", origin: null }));
    assert.equal(anonymousGet.status, 401);

    const reader = await reviewRoute(reviewPost, db, reviewRequest({ body: JSON.stringify({ itemId: id, decision: "approved" }) }), READER);
    assert.equal(reader.status, 403);
    assert.equal((await reader.json() as Record<string, any>).error, "forbidden");

    const crossOrigin = await reviewRoute(reviewPost, db, reviewRequest({
      body: JSON.stringify({ itemId: id, decision: "approved" }), origin: "https://evil.example",
    }), PUBLISHER);
    assert.equal(crossOrigin.status, 403);
    assert.equal((await crossOrigin.json() as Record<string, any>).error, "origin_rejected");

    const invalidDecision = await reviewRoute(reviewPost, db, reviewRequest({
      body: JSON.stringify({ itemId: id, decision: "publish" }),
    }), PUBLISHER);
    assert.equal(invalidDecision.status, 400);

    assert.equal(itemsOf(db, "TRACE-KNOW-HYBRID-0004")[0].review_state, "pending");
    assert.equal(auditsOf(db).length, beforeAudits, "refused reviews write nothing");
  } finally { db.close(); }
});

const promotedRows = (db: SQLiteD1) =>
  db.sqlite.prepare("SELECT * FROM editorial_candidates ORDER BY id").all() as Record<string, unknown>[];
const tableCount = (db: SQLiteD1, table: string) =>
  (db.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

const publisherActor = (requestId: string) => ({
  operator: PUBLISHER.email, role: "publisher" as const, requestId,
});

function newsPayload(kind: string) {
  return {
    kind,
    title: "Local lab ships low-power AI inference chip",
    summary: "A regional research lab announced a low-power inference chip, independently confirmed by three sources.",
    category: "ai",
    source: { id: "example-feed", name: "Example Technology Feed", feed_url: "https://feeds.example.com/ai.xml", source_type: "media" },
    grounded_claims: [
      { claim: "The chip ships in 2026.", quote: "The chip will ship in 2026.", start: 120, end: 146 },
      { claim: "Power draw is halved.", quote: "power draw is halved versus the predecessor", start: 200, end: 242 },
    ],
    trace_score: {
      provisional_local_score: 64,
      evidence_status: "corroborated",
      policy_version: "v1",
      provisional: true,
      authority: "local_provisional_not_canonical",
      overrides_canonical: false,
      score: 64,
      breakdown: {
        aggregate: { score: 68, evidence_status: "corroborated", policy_version: "v1" },
        claims: [],
        primary_claim: null,
        inputs: { claim_count: 2, category: "ai", source_type: "media", materiality: "standard", freshness: "current", confidence: 0.6 },
      },
    },
    reviewer_required: true,
    review_state: "pending",
  };
}

test("publisher Approve promotes a pending source_capture_request into editorial_candidates with the full 0080+0082 schema", async () => {
  const db = fullSchemaDb();
  try {
    const staged = await stage(db, [
      baseItem(1, "source_capture_request", { payload: newsPayload("news_story") }),
      baseItem(2, "extraction_hint", { payload: newsPayload("news_claim_hint") }),
    ], { batchId: "TRACE-KNOW-HYBRID-0005" });
    assert.equal(staged.status, 201, JSON.stringify(staged.payload));
    assert.equal(tableCount(db, "knowledge_import_items"), 2);
    assert.equal(promotedRows(db).length, 0, "staging alone never creates Desk candidates");

    const itemPk = Number(itemsOf(db, "TRACE-KNOW-HYBRID-0005").find((row) => row.record_type === "source_capture_request")?.id);
    const result = await reviewImportItem(db.asD1(), itemPk, "approved", publisherActor("req-promote-1"), "Grounded spans verified.");
    assert.equal(result.review_state, "approved");
    assert.equal(result.promotedCandidateId, `import-${itemPk}`);

    const candidates = promotedRows(db);
    assert.equal(candidates.length, 1, "exactly one governed Desk candidate despite the 0080 news_import_* triggers");
    const candidate = candidates[0];
    assert.equal(candidate.id, `import-${itemPk}`, "deterministic id = 'import-' || item id");
    assert.equal(candidate.intake_type, "manual_url");
    assert.equal(candidate.state, "needs_review");
    assert.equal(candidate.submitted_url, "https://records.example.com/item-1");
    assert.equal(String(candidate.source_hash), String(itemsOf(db, "TRACE-KNOW-HYBRID-0005").find((row) => Number(row.id) === itemPk)?.normalized_hash));
    assert.equal(candidate.created_by, PUBLISHER.email);
    assert.equal(candidate.reviewed_by, PUBLISHER.email);
    assert.ok(typeof candidate.reviewed_at === "string" && String(candidate.reviewed_at).length > 0);
    const leadText = String(candidate.lead_text);
    assert.match(leadText, /Local lab ships low-power AI inference chip/);
    assert.match(leadText, /provisional TRACE score 64\/100/);
    assert.match(leadText, /Feed source: Example Technology Feed/);

    // Governance invariants survive the promotion: the queue row keeps its
    // mandatory reviewer and no news_import_* machinery is involved.
    assert.equal(itemsOf(db, "TRACE-KNOW-HYBRID-0005").find((row) => Number(row.id) === itemPk)?.reviewer_required, 1, "0082 keeps reviewer_required immutable");
    assert.equal(tableCount(db, "news_import_versions"), 0, "the manual Desk row never touches news_import_versions");
    assert.equal(tableCount(db, "news_import_proposals"), 0);
  } finally { db.close(); }
});

test("re-approving an approved editorial item is idempotent and creates zero duplicate candidates", async () => {
  const db = fullSchemaDb();
  try {
    await stage(db, [baseItem(1, "source_capture_request", { payload: newsPayload("news_story") })], { batchId: "TRACE-KNOW-HYBRID-0006" });
    const itemPk = Number(itemsOf(db, "TRACE-KNOW-HYBRID-0006")[0].id);
    const first = await reviewImportItem(db.asD1(), itemPk, "approved", publisherActor("req-promote-a"));
    const second = await reviewImportItem(db.asD1(), itemPk, "approved", publisherActor("req-promote-b"));
    assert.equal(first.promotedCandidateId, `import-${itemPk}`);
    assert.equal(second.promotedCandidateId, `import-${itemPk}`);
    assert.equal(second.review_state, "approved");
    assert.equal(promotedRows(db).length, 1, "still exactly one editorial_candidates row");
    const reviewAudits = auditsOf(db).filter((row) => row.action === REVIEW_IMPORT_ITEM_AUDIT_ACTION);
    assert.equal(reviewAudits.length, 1, "the idempotent replay writes no second audit entry");
  } finally { db.close(); }
});

test("Reject creates zero editorial_candidates rows and catalogue approvals never promote to the Desk", async () => {
  const db = fullSchemaDb();
  try {
    await stage(db, [
      baseItem(1, "source_capture_request", { payload: newsPayload("news_story") }),
      baseItem(2, "extraction_hint", { payload: newsPayload("news_claim_hint") }),
      baseItem(3, "relationship_proposal"),
      baseItem(4, "catalogue_record"),
    ], { batchId: "TRACE-KNOW-HYBRID-0007", producer: { system: "workstation", version: "0.1" } });

    for (const recordType of ["source_capture_request", "extraction_hint", "relationship_proposal"]) {
      const itemPk = Number(itemsOf(db, "TRACE-KNOW-HYBRID-0007").find((row) => row.record_type === recordType)?.id);
      const result = await reviewImportItem(db.asD1(), itemPk, "rejected", publisherActor(`req-reject-${recordType}`));
      assert.equal(result.review_state, "rejected");
      assert.equal(result.promotedCandidateId, null, `${recordType} rejection never promotes`);
    }
    const cataloguePk = Number(itemsOf(db, "TRACE-KNOW-HYBRID-0007").find((row) => row.record_type === "catalogue_record")?.id);
    const catalogueResult = await reviewImportItem(db.asD1(), cataloguePk, "approved", publisherActor("req-approve-catalogue"));
    assert.equal(catalogueResult.review_state, "approved");
    assert.equal(catalogueResult.promotedCandidateId, null, "catalogue records are not Desk candidates");
    assert.equal(promotedRows(db).length, 0, "rejections and catalogue approvals create zero candidates");
  } finally { db.close(); }
});

test("the API review route surfaces promotedCandidateId with the full migrated schema", async () => {
  const db = fullSchemaDb();
  try {
    await stage(db, [baseItem(1, "source_capture_request", { payload: newsPayload("news_story") })], { batchId: "TRACE-KNOW-HYBRID-0008" });
    const itemPk = Number(itemsOf(db, "TRACE-KNOW-HYBRID-0008")[0].id);
    const response = await reviewRoute(reviewPost, db, reviewRequest({
      body: JSON.stringify({ itemId: itemPk, decision: "approved" }),
    }), PUBLISHER);
    assert.equal(response.status, 200, await response.clone().text());
    const body = await response.json() as Record<string, any>;
    assert.equal(body.ok, true);
    assert.equal(body.item.review_state, "approved");
    assert.equal(body.promotedCandidateId, `import-${itemPk}`);
    assert.equal(promotedRows(db).length, 1);
  } finally { db.close(); }
});

test("overnight-run.sh is executable, passes bash -n, and the systemd template invokes it", () => {
  execFileSync("bash", ["-n", "local/acquisition/overnight-run.sh"], { stdio: "pipe" });
  assert.notEqual(statSync("local/acquisition/overnight-run.sh").mode & 0o111, 0, "overnight-run.sh must carry an executable bit");
  const service = readFileSync("local/acquisition/systemd/trace-overnight-triage.service", "utf8");
  assert.match(service, /^ExecStart=.*overnight-run\.sh$/m, "the template runs the runner script");
  assert.match(service, /TRACE_LOCAL_DATA_ROOT/, "the template keeps the data-root declaration");
});
