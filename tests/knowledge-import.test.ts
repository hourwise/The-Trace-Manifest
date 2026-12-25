import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SQLiteD1 } from "./sqlite-d1";
import { signInternalRequest, type InternalRequestIdentity, type InternalRequestRole } from "../src/security/internal-signature";
import type { OperatorRole } from "../src/security/access-auth";
import { authorisedRoute } from "../src/pages/api/admin/[...path]";
import worker from "../workers/ingestion/index";
import {
  canonicalJson,
  canonicalItemsJsonl,
  sha256Hex,
  strictPublicHttpsUrl,
  validateKnowledgeBatchBody,
  KNOWLEDGE_BATCH_SCHEMA_VERSION,
  MAX_KNOWLEDGE_IMPORT_BODY_BYTES,
} from "../src/lib/server/knowledge-import";
import { POST as importPost, GET as importGet } from "../src/pages/api/admin/knowledge/import";

const IMPORT_SECRET = "trace-import-fixture-secret-".repeat(2);
const INTERNAL_SECRET = "trace-internal-fixture-secret-".repeat(2);
const ORIGIN = "https://import-fixture.example";
const IMPORT_PATH = "/api/admin/knowledge/import";
const CF_TEAM = "import-fixture.cloudflareaccess.com";
const MIGRATION_0082 = readFileSync("db/migration-0082-local-knowledge-import.sql", "utf8");

function freshDb(): SQLiteD1 {
  const db = new SQLiteD1();
  db.sqlite.exec(MIGRATION_0082);
  return db;
}

function snapshot(db: SQLiteD1) {
  const count = (table: string) => (db.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  return {
    batches: count("knowledge_import_batches"),
    items: count("knowledge_import_items"),
    audit: count("admin_audit_log"),
    nonces: count("admin_request_nonces"),
  };
}

const item = (index: number, overrides: Record<string, unknown> = {}) => ({
  itemId: `know-item-${index}`,
  idempotencyKey: index.toString(16).padStart(64, "0"),
  recordType: "catalogue_record",
  proposedAction: "create",
  canonicalUrl: `https://records.example.com/model-card-${index}`,
  normalizedHash: (index * 7 + 3).toString(16).padStart(64, "0"),
  title: `Fixture model card ${index}`,
  ...overrides,
});

interface BatchOptions {
  batchId?: string;
  localRunId?: string;
  operatorIdentity?: string;
  schemaVersion?: string;
  producer?: unknown;
  items?: Record<string, unknown>[];
  itemCount?: number;
  itemsSha256?: string;
  batchChecksum?: string;
  envelope?: "items" | "itemsJsonl" | "both";
}

async function makeBatch(options: BatchOptions = {}): Promise<Record<string, unknown>> {
  const items = options.items ?? [item(1), item(2)];
  const manifest: Record<string, unknown> = {
    schemaVersion: options.schemaVersion ?? KNOWLEDGE_BATCH_SCHEMA_VERSION,
    batchId: options.batchId ?? "TRACE-KNOW-TEST-0001",
    localRunId: options.localRunId ?? "local-run-0001",
    operatorIdentity: options.operatorIdentity ?? "workstation@example.test",
    producer: options.producer ?? { system: "workstation", version: "0.1" },
    itemCount: options.itemCount ?? items.length,
    itemsSha256: options.itemsSha256 ?? await sha256Hex(canonicalItemsJsonl(items)),
  };
  manifest.batchChecksum = options.batchChecksum
    ?? await sha256Hex(`${canonicalJson(manifest)}\n${manifest.itemsSha256 as string}`);
  const jsonl = canonicalItemsJsonl(items);
  const body: Record<string, unknown> = { manifest };
  if (options.envelope === "itemsJsonl") body.itemsJsonl = jsonl;
  else if (options.envelope === "both") { body.items = items; body.itemsJsonl = jsonl; }
  else body.items = items;
  return body;
}

interface SignedCallOptions {
  // Deliberately plain strings: forged-role negatives must reach the route itself.
  role?: string;
  operator?: string;
  timestampMs?: number;
  nonce?: string;
  secret?: string;
  signature?: string;
  env?: Record<string, unknown>;
  omitHeaders?: string[];
}

function signedHeaders(identity: InternalRequestIdentity, signature: string, omit = new Set<string>()): Record<string, string> {
  const headers: Record<string, string> = {
    "X-Trace-Internal-Version": "v1",
    "X-Trace-Operator": identity.operator,
    "X-Trace-Role": identity.role,
    "X-Trace-Timestamp": identity.timestamp,
    "X-Trace-Nonce": identity.nonce,
    "X-Trace-Signature": signature,
  };
  for (const name of omit) delete headers[name];
  return headers;
}

async function signedPost(db: SQLiteD1, body: string, options: SignedCallOptions = {}) {
  const identity: InternalRequestIdentity = {
    operator: options.operator ?? "workstation-importer@example.test",
    role: (options.role ?? "importer") as InternalRequestRole,
    timestamp: String(options.timestampMs ?? Date.now()),
    nonce: options.nonce ?? crypto.randomUUID(),
  };
  const signature = options.signature
    ?? await signInternalRequest(options.secret ?? IMPORT_SECRET, "POST", IMPORT_PATH, body, identity);
  const env = options.env ?? { DB: db.asD1(), TRACE_IMPORTER_SECRET: IMPORT_SECRET };
  const response = await importPost({
    request: new Request(`${ORIGIN}${IMPORT_PATH}`, { method: "POST", headers: signedHeaders(identity, signature, new Set(options.omitHeaders ?? [])), body }),
    locals: { runtime: { env } },
  } as any) as Response;
  return { status: response.status, body: await response.json() as Record<string, unknown>, identity, cacheControl: response.headers.get("Cache-Control") };
}

async function signedGet(db: SQLiteD1, query: string, options: SignedCallOptions = {}) {
  const pathAndQuery = `${IMPORT_PATH}${query}`;
  const identity: InternalRequestIdentity = {
    operator: options.operator ?? "workstation-importer@example.test",
    role: (options.role ?? "importer") as InternalRequestRole,
    timestamp: String(options.timestampMs ?? Date.now()),
    nonce: options.nonce ?? crypto.randomUUID(),
  };
  const signature = options.signature
    ?? await signInternalRequest(options.secret ?? IMPORT_SECRET, "GET", pathAndQuery, "", identity);
  const env = options.env ?? { DB: db.asD1(), TRACE_IMPORTER_SECRET: IMPORT_SECRET };
  const response = await importGet({
    request: new Request(`${ORIGIN}${pathAndQuery}`, { method: "GET", headers: signedHeaders(identity, signature) }),
    locals: { runtime: { env } },
  } as any) as Response;
  return { status: response.status, body: await response.json() as Record<string, unknown>, identity };
}

const accessKeys = await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
  true, ["sign", "verify"],
);
const accessJwk = { ...(await crypto.subtle.exportKey("jwk", accessKeys.publicKey)), kid: "import-fixture-key" };

async function accessJwt(email: string, expires = Math.floor(Date.now() / 1000) + 3600): Promise<string> {
  const b64 = (value: string) => Buffer.from(value).toString("base64url");
  const signingInput = `${b64(JSON.stringify({ alg: "RS256", kid: accessJwk.kid }))}.${b64(JSON.stringify({
    email, sub: "import-fixture-subject", aud: "import-fixture-aud", exp: expires, iss: `https://${CF_TEAM}`,
  }))}`;
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", accessKeys.privateKey, new TextEncoder().encode(signingInput));
  return `${signingInput}.${Buffer.from(signature).toString("base64url")}`;
}

async function withAccessFixtures<T>(run: () => Promise<T>): Promise<T> {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const request = new Request(input as RequestInfo, undefined as RequestInit | undefined);
    assert.equal(request.url, `https://${CF_TEAM}/cdn-cgi/access/certs`, "session fixtures never touch the network");
    return Response.json({ keys: [accessJwk] });
  }) as typeof fetch;
  try {
    return await run();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

function sessionEnv(db: SQLiteD1): Record<string, unknown> {
  return {
    DB: db.asD1(),
    CF_ACCESS_TEAM_DOMAIN: CF_TEAM,
    CF_ACCESS_AUD: "import-fixture-aud",
    TRACE_ADMIN_PUBLISHERS: "publisher@example.test",
    TRACE_ADMIN_READERS: "reader@example.test",
    TRACE_ALLOWED_ORIGINS: ORIGIN,
  };
}

interface SessionCallOptions {
  method?: "POST" | "GET";
  body?: string;
  email?: string;
  origin?: string;
  query?: string;
  anonymous?: boolean;
  headers?: Record<string, string>;
}

async function sessionCall(db: SQLiteD1, options: SessionCallOptions = {}) {
  const method = options.method ?? "POST";
  const headers: Record<string, string> = { "Content-Type": "application/json", Origin: options.origin ?? ORIGIN, ...(options.headers ?? {}) };
  if (!options.anonymous) headers["Cf-Access-Jwt-Assertion"] = await accessJwt(options.email ?? "publisher@example.test");
  const route = method === "GET" ? importGet : importPost;
  const response = await route({
    request: new Request(`${ORIGIN}${IMPORT_PATH}${options.query ?? ""}`, {
      method, headers, body: method === "GET" ? undefined : options.body ?? "",
    }),
    locals: { runtime: { env: sessionEnv(db) } },
  } as any) as Response;
  return { status: response.status, body: await response.json() as Record<string, unknown> };
}

const batchesOf = (db: SQLiteD1) => db.sqlite.prepare("SELECT * FROM knowledge_import_batches ORDER BY id").all() as Record<string, unknown>[];
const itemsOf = (db: SQLiteD1, batchId: string) => db.sqlite.prepare("SELECT * FROM knowledge_import_items WHERE batch_id = ? ORDER BY id").all(batchId) as Record<string, unknown>[];

// ---------------------------------------------------------------- unit checks

test("URL contract rejects non-public and non-https targets", () => {
  for (const url of [
    "http://example.com/article", "https://localhost/model", "https://app.local/model",
    "https://127.0.0.1:8443/model", "https://10.1.2.3/model", "https://192.168.0.7/model",
    "https://172.16.5.9/model", "https://169.254.9.9/model", "https://[::1]/model",
    "file:///etc/passwd", "javascript:alert(1)", "https://user:pw@example.com/model",
    "https://example.com:8443/model", "https://singlelabel/model", " https://example.com/model",
    "data:text/plain,hi", "https://example.com/model#frag",
  ]) {
    assert.equal(strictPublicHttpsUrl(url), false, `rejects ${url}`);
  }
  for (const url of ["https://example.com/model", "https://a.b.example.org/x?y=1", "https://example.com:443/x"]) {
    assert.equal(strictPublicHttpsUrl(url), true, `accepts ${url}`);
  }
});

test("canonical JSONL is deterministic and empty-safe", async () => {
  assert.equal(canonicalItemsJsonl([]), "");
  const left = [{ b: 1, a: [2, { d: "x", c: null }] }, { a: "z" }];
  assert.equal(canonicalJson({ b: 2, a: 1 }), canonicalJson({ a: 1, b: 2 }));
  const first = await sha256Hex(canonicalItemsJsonl([left[0], left[1]]));
  assert.equal(first, await sha256Hex(canonicalItemsJsonl([{ a: [2, { d: "x", c: null }], b: 1 } as never, left[1] as never])), "key order inside items does not move the digest");
  assert.notEqual(first, await sha256Hex(canonicalItemsJsonl([left[1], left[0]])), "item order does move the digest");
});

test("pure validator rejects a tampered checksum with zero side effects", async () => {
  const body = await makeBatch({ items: [item(1)] });
  const tampered = structuredClone(body) as Record<string, unknown>;
  (tampered.manifest as Record<string, unknown>).itemsSha256 = "f".repeat(64);
  const result = await validateKnowledgeBatchBody(JSON.stringify(tampered));
  assert.equal(result.ok, false);
  assert.equal((result as { error: string }).error, "items_checksum_mismatch");
});

// ---------------------------------------------------------- signed importer

test("signed importer batch lands pending rows, a durable receipt and an audit entry", async () => {
  const db = freshDb();
  try {
    const body = JSON.stringify(await makeBatch({ items: [item(1), item(2), item(3)] }));
    const response = await signedPost(db, body);
    assert.equal(response.status, 201, JSON.stringify(response.body));
    assert.equal(response.cacheControl, "no-store");
    const receipt = response.body.receipt as Record<string, unknown>;
    assert.equal(response.body.replayed, false);
    assert.equal(receipt.status, "received");
    assert.equal(receipt.reviewState, "pending");
    assert.equal(receipt.reviewerRequired, true);
    assert.equal(receipt.acceptedCount, 3);
    assert.equal(receipt.duplicateCount, 0);
    const [batch] = batchesOf(db);
    assert.equal(batch.batch_id, "TRACE-KNOW-TEST-0001");
    assert.equal(batch.status, "received");
    assert.equal(batch.operator_identity, "workstation@example.test");
    assert.equal(batch.received_at, receipt.receivedAt);
    const rows = itemsOf(db, "TRACE-KNOW-TEST-0001");
    assert.equal(rows.length, 3);
    for (const row of rows) {
      assert.equal(row.review_state, "pending", "imported item never leaves pending");
      assert.equal(row.reviewer_required, 1, "imported item always keeps a mandatory reviewer");
    }
    assert.deepEqual(JSON.parse(String(rows[0].payload_json)), item(1));
    const audit = db.sqlite.prepare("SELECT * FROM admin_audit_log WHERE action = 'knowledge_import_batch'").all() as Record<string, unknown>[];
    assert.equal(audit.length, 1);
    assert.equal(audit[0].operator_email, "workstation-importer@example.test");
    assert.equal(audit[0].target_id, "TRACE-KNOW-TEST-0001");
    assert.equal(audit[0].detail_code, "machine_signed_importer");
    assert.equal(db.statementLog.every((entry) => entry.parameterCount <= 100), true, "every statement fits D1 bound-parameter limits");
  } finally { db.close(); }
});

test("signed channel admits the importer role only and writes nothing otherwise", async () => {
  const db = freshDb();
  try {
    const body = JSON.stringify(await makeBatch());
    for (const role of ["publisher", "reader", "owner", ""]) {
      const before = snapshot(db);
      const denied = await signedPost(db, body, { role });
      assert.equal(denied.status, 403, `signed role ${role || "(blank)"} refused`);
      assert.equal(denied.body.error, "import_role_forbidden");
      assert.deepEqual(snapshot(db), before, "refused role leaves zero writes including the nonce");
    }
  } finally { db.close(); }
});

test("bad signatures, stale windows, malformed nonces and missing secrets fail closed", async () => {
  const db = freshDb();
  try {
    const body = JSON.stringify(await makeBatch());
    const before = snapshot(db);
    const forged = await signedPost(db, body, { secret: "totally-wrong-fixture-secret-0123456789ab" });
    assert.equal(forged.status, 401);
    assert.equal(forged.body.error, "import_signature_invalid");
    const stale = await signedPost(db, body, { timestampMs: Date.now() - 6 * 60_000 });
    assert.equal(stale.status, 401);
    assert.equal(stale.body.error, "import_timestamp_expired");
    const future = await signedPost(db, body, { timestampMs: Date.now() + 6 * 60_000 });
    assert.equal(future.status, 401);
    assert.equal(future.body.error, "import_timestamp_expired");
    const loose = await signedPost(db, body, { timestampMs: Date.now() - 4 * 60_000 });
    assert.equal(loose.status, 201, "the ±5 minute importer window matches the pipeline contract");
    assert.equal((await signedPost(db, JSON.stringify(await makeBatch({ batchId: "TRACE-KNOW-TEST-W2" })), { nonce: "not-a-uuid" })).status, 401);
    const unconfigured = await signedPost(db, JSON.stringify(await makeBatch({ batchId: "TRACE-KNOW-TEST-W3" })), {
      env: { DB: db.asD1() },
    });
    assert.equal(unconfigured.status, 401);
    assert.equal(unconfigured.body.error, "import_secret_unavailable");
    const headerless = await signedPost(db, body, { nonce: crypto.randomUUID(), signature: "0".repeat(64) });
    assert.equal(headerless.status, 401);
    assert.equal((await signedPost(db, body, { omitHeaders: ["X-Trace-Signature"] })).status, 401);
    void headerless;
    const replayed = await signedPost(db, body, { nonce: loose.identity.nonce });
    assert.equal(replayed.status, 401);
    assert.equal(replayed.body.error, "import_nonce_replayed");
    assert.equal(batchesOf(db).length, 1, "only the accepted within-window batch exists");
    assert.equal(itemsOf(db, "TRACE-KNOW-TEST-0001").length, 2);
    assert.ok(before.batches === 0 && before.items === 0);
  } finally { db.close(); }
});

test("TRACE_INTERNAL_SERVICE_SECRET serves as fallback importer key", async () => {
  const db = freshDb();
  try {
    const body = JSON.stringify(await makeBatch({ batchId: "TRACE-KNOW-TEST-FALLBACK" }));
    const response = await signedPost(db, body, { secret: INTERNAL_SECRET, env: { DB: db.asD1(), TRACE_INTERNAL_SERVICE_SECRET: INTERNAL_SECRET } });
    assert.equal(response.status, 201, JSON.stringify(response.body));
  } finally { db.close(); }
});

test("rejected batches never write a row", async () => {
  const db = freshDb();
  try {
    const before = snapshot(db);
    const post = async (body: Record<string, unknown> | string) =>
      (await signedPost(db, typeof body === "string" ? body : JSON.stringify(body))).body;
    assert.equal((await post("this is not json")).error, "invalid_json");
    const itemsShaTamper = structuredClone(await makeBatch()) as Record<string, unknown>;
    (itemsShaTamper.manifest as Record<string, unknown>).itemsSha256 = "f".repeat(64);
    assert.equal((await post(itemsShaTamper)).error, "items_checksum_mismatch");
    const checksumTamper = structuredClone(await makeBatch()) as Record<string, unknown>;
    (checksumTamper.manifest as Record<string, unknown>).batchChecksum = "e".repeat(64);
    assert.equal((await post(checksumTamper)).error, "batch_checksum_mismatch");
    assert.equal((await post(await makeBatch({ schemaVersion: "trace-know-batch-v2" }))).error, "unsupported_schema_version");
    assert.equal((await post(await makeBatch({ itemCount: 9 }))).error, "item_count_mismatch");
    const extraEnvelope = structuredClone(await makeBatch()) as Record<string, unknown>;
    extraEnvelope.extra = 1;
    assert.equal((await post(extraEnvelope)).error, "unexpected_envelope_field");
    assert.equal((await post(await makeBatch({ items: [item(1, { canonicalUrl: "https://127.0.0.1/model" })] }))).error, "invalid_item:0:canonical_url");
    assert.equal((await post(await makeBatch({ items: [item(1, { canonicalUrl: "file:///etc/passwd" })] }))).error, "invalid_item:0:canonical_url");
    assert.equal((await post(await makeBatch({ items: [item(1, { canonicalUrl: "javascript:alert(1)" })] }))).error, "invalid_item:0:canonical_url");
    assert.equal((await post(await makeBatch({ items: [item(1, { recordType: "published_knowledge" })] }))).error, "invalid_item:0:record_type");
    assert.equal((await post(await makeBatch({ items: [item(1, { proposedAction: "auto_publish" })] }))).error, "invalid_item:0:proposed_action");
    assert.equal((await post(await makeBatch({ items: [item(1, { idempotencyKey: "zz" })] }))).error, "invalid_item:0:idempotency_key");
    assert.deepEqual(snapshot(db), before, "every rejection stores nothing at all");
  } finally { db.close(); }
});

test("batch and evidence size bounds reject before any write", async () => {
  const db = freshDb();
  try {
    const before = snapshot(db);
    const evidenceItems = Array.from({ length: 26 }, (_, index) => item(index + 1, { recordType: "source_capture_request" }));
    const evidenceResponse = await signedPost(db, JSON.stringify(await makeBatch({ batchId: "TRACE-KNOW-TEST-EVID", items: evidenceItems })));
    assert.equal(evidenceResponse.status, 422);
    assert.equal(evidenceResponse.body.error, "evidence_item_count_exceeded");
    const bigItems = Array.from({ length: 201 }, (_, index) => item(index + 1));
    const bigManifest: Record<string, unknown> = {
      schemaVersion: KNOWLEDGE_BATCH_SCHEMA_VERSION, batchId: "TRACE-KNOW-TEST-BIG", localRunId: "run-big",
      operatorIdentity: "workstation@example.test", producer: { system: "workstation" }, itemCount: 201,
    };
    bigManifest.itemsSha256 = await sha256Hex(canonicalItemsJsonl(bigItems));
    bigManifest.batchChecksum = await sha256Hex(`${canonicalJson(bigManifest)}\n${bigManifest.itemsSha256 as string}`);
    const bigResponse = await signedPost(db, JSON.stringify({ manifest: bigManifest, items: bigItems }));
    assert.equal(bigResponse.status, 422);
    assert.equal(bigResponse.body.error, "item_count_exceeded");
    const oversized = await signedPost(db, JSON.stringify(await makeBatch()) + " ".repeat(MAX_KNOWLEDGE_IMPORT_BODY_BYTES));
    assert.equal(oversized.status, 413);
    assert.equal(oversized.body.error, "body_too_large");
    assert.deepEqual(snapshot(db), before, "size bounds never leave partial rows");
  } finally { db.close(); }
});

test("hostile review-state claims inside items are stored as pending claims only", async () => {
  const db = freshDb();
  try {
    const body = JSON.stringify(await makeBatch({
      batchId: "TRACE-KNOW-TEST-CLAIM",
      items: [item(1, { reviewState: "approved", reviewerRequired: false, status: "published" })],
    }));
    const response = await signedPost(db, body);
    assert.equal(response.status, 201, JSON.stringify(response.body));
    const [row] = itemsOf(db, "TRACE-KNOW-TEST-CLAIM");
    assert.equal(row.review_state, "pending");
    assert.equal(row.reviewer_required, 1);
    assert.equal(JSON.parse(String(row.payload_json)).reviewState, "approved", "the claim is kept verbatim for the reviewer, never trusted");
    const schema = db.sqlite.prepare("SELECT sql FROM sqlite_master WHERE name = 'knowledge_import_items'").get() as { sql: string };
    assert.match(schema.sql, /CHECK\(review_state IN \('pending','approved','rejected','withdrawn'\)\)/, "schema never admits a publishing state");
  } finally { db.close(); }
});

// -------------------------------------------------------------- idempotency

test("replay of an accepted batch returns the stored receipt with zero new writes", async () => {
  const db = freshDb();
  try {
    const body = JSON.stringify(await makeBatch({ items: [item(1), item(2)] }));
    const first = await signedPost(db, body);
    assert.equal(first.status, 201);
    const before = snapshot(db);
    const replay = await signedPost(db, body);
    assert.equal(replay.status, 200);
    assert.equal(replay.body.replayed, true);
    assert.deepEqual(replay.body.receipt, first.body.receipt, "the durable stored receipt is returned unchanged");
    const after = snapshot(db);
    assert.equal(after.batches, before.batches);
    assert.equal(after.items, before.items);
    assert.equal(after.audit, before.audit, "a replay is not re-audited");
    assert.equal(after.nonces, before.nonces + 1, "the replay still consumed its fresh nonce");
  } finally { db.close(); }
});

test("same batch id with a different checksum is a conflict, never an overwrite", async () => {
  const db = freshDb();
  try {
    const accepted = JSON.stringify(await makeBatch({ batchId: "TRACE-KNOW-TEST-DUP", items: [item(1)] }));
    assert.equal((await signedPost(db, accepted)).status, 201);
    const before = snapshot(db);
    const conflicting = JSON.stringify(await makeBatch({ batchId: "TRACE-KNOW-TEST-DUP", items: [item(1), item(2)] }));
    const conflict = await signedPost(db, conflicting);
    assert.equal(conflict.status, 409);
    assert.equal(conflict.body.error, "batch_conflict");
    assert.deepEqual(snapshot(db), before, "a conflicting batch stores nothing");
    assert.deepEqual(itemsOf(db, "TRACE-KNOW-TEST-DUP").length, 1);
  } finally { db.close(); }
});

test("item idempotency keys deduplicate across batches without failing the batch", async () => {
  const db = freshDb();
  try {
    assert.equal((await signedPost(db, JSON.stringify(await makeBatch({ batchId: "TRACE-KNOW-TEST-A", items: [item(1), item(2)] })))).status, 201);
    const second = await signedPost(db, JSON.stringify(await makeBatch({
      batchId: "TRACE-KNOW-TEST-B",
      items: [item(1), item(2), item(3, { idempotencyKey: "c".repeat(64) }), item(4, { idempotencyKey: "d".repeat(64) })],
    })));
    assert.equal(second.status, 201);
    const receipt = second.body.receipt as Record<string, unknown>;
    assert.equal(receipt.acceptedCount, 2);
    assert.equal(receipt.duplicateCount, 2);
    assert.equal(itemsOf(db, "TRACE-KNOW-TEST-B").length, 2, "already-imported records do not duplicate rows");
    const selfDup = await signedPost(db, JSON.stringify(await makeBatch({
      batchId: "TRACE-KNOW-TEST-C", items: [item(9, { idempotencyKey: "e".repeat(64) }), item(10, { idempotencyKey: "e".repeat(64) })],
    })));
    assert.equal(selfDup.status, 201);
    const selfReceipt = selfDup.body.receipt as Record<string, unknown>;
    assert.equal(selfReceipt.acceptedCount, 1);
    assert.equal(selfReceipt.duplicateCount, 1);
    assert.equal(itemsOf(db, "TRACE-KNOW-TEST-C").length, 1);
  } finally { db.close(); }
});

// -------------------------------------------------------------------- GET

test("GET returns the durable receipt, summaries and 404s for both channels", async () => {
  const db = freshDb();
  try {
    const post = await signedPost(db, JSON.stringify(await makeBatch({ batchId: "TRACE-KNOW-TEST-READ", items: [item(1)] })));
    assert.equal(post.status, 201);
    const read = await signedGet(db, "?batchId=TRACE-KNOW-TEST-READ");
    assert.equal(read.status, 200);
    assert.deepEqual(read.body.receipt, post.body.receipt, "GET reads the same durable stored receipt");
    const reuse = await signedGet(db, "?batchId=TRACE-KNOW-TEST-READ", { nonce: read.identity.nonce });
    assert.equal(reuse.status, 401, "a signed GET nonce is single-use");
    assert.equal(reuse.body.error, "import_nonce_replayed");
    const missing = await signedGet(db, "?batchId=TRACE-KNOW-NEVER-SENT");
    assert.equal(missing.status, 404);
    assert.equal(missing.body.error, "batch_not_found");
    const malformed = await signedGet(db, "?batchId=../../etc");
    assert.equal(malformed.status, 422);
    assert.equal(malformed.body.error, "invalid_batch_id");
    await signedPost(db, JSON.stringify(await makeBatch({ batchId: "TRACE-KNOW-TEST-READ2", items: [item(5), item(6)] })));
    const list = await signedGet(db, "");
    assert.equal(list.status, 200);
    const batches = list.body.batches as Record<string, unknown>[];
    assert.deepEqual(batches.map((row) => row.batch_id), ["TRACE-KNOW-TEST-READ2", "TRACE-KNOW-TEST-READ"]);
    assert.equal(batches[0].accepted_count, 2);
    assert.equal(batches[0].status, "received");
    const queryTamper = await signedGet(db, "?batchId=TRACE-KNOW-TEST-READ&extra=1", { signature: await signInternalRequest(
      IMPORT_SECRET, "GET", "?batchId=TRACE-KNOW-TEST-READ", "", { operator: "workstation-importer@example.test", role: "importer", timestamp: String(Date.now()), nonce: crypto.randomUUID() },
    ) });
    assert.equal(queryTamper.status, 401, "GET signatures bind the exact query string");
  } finally { db.close(); }
});

// ------------------------------------------------------------ session path

test("Access publisher imports, reader reads receipts only, anonymous and cross-origin are refused", async () => {
  const db = freshDb();
  try {
    await withAccessFixtures(async () => {
      const anonymous = await sessionCall(db, { body: "{}", anonymous: true });
      assert.equal(anonymous.status, 401);
      const unknownEmail = await sessionCall(db, { email: "stranger@example.test", body: "{}" });
      assert.equal(unknownEmail.status, 401);
      const readerWrite = await sessionCall(db, { email: "reader@example.test", body: "{}" });
      assert.equal(readerWrite.status, 403);
      assert.equal(readerWrite.body.error, "import_role_forbidden");
      const crossOrigin = await sessionCall(db, { origin: "https://evil.example", body: "{}" });
      assert.equal(crossOrigin.status, 403, "session imports require same-origin confirmation");
      const oversized = await sessionCall(db, { body: "x".repeat(MAX_KNOWLEDGE_IMPORT_BODY_BYTES + 7) });
      assert.equal(oversized.status, 413, "the 512 KiB bound runs before authentication or parsing");
      const imported = await sessionCall(db, { body: JSON.stringify(await makeBatch({ batchId: "TRACE-KNOW-TEST-SESSION" })) });
      assert.equal(imported.status, 201, JSON.stringify(imported.body));
      const [batch] = batchesOf(db);
      assert.equal(batch.operator_identity, "workstation@example.test", "the manifest keeps its producer identity");
      const audit = db.sqlite.prepare("SELECT * FROM admin_audit_log WHERE action = 'knowledge_import_batch'").all() as Record<string, unknown>[];
      assert.equal(audit[0].operator_email, "publisher@example.test", "the audit records the authenticated session principal");
      assert.equal(audit[0].detail_code, "publisher_session");
      const readerRead = await sessionCall(db, { method: "GET", email: "reader@example.test", query: "?batchId=TRACE-KNOW-TEST-SESSION" });
      assert.equal(readerRead.status, 200, "governance reviewers with reader access can read the durable receipt");
      assert.equal((readerRead.body.receipt as Record<string, unknown>).batchId, "TRACE-KNOW-TEST-SESSION");
      const publisherList = await sessionCall(db, { method: "GET", email: "publisher@example.test" });
      assert.equal(publisherList.status, 200);
      assert.equal((publisherList.body.batches as unknown[]).length, 1);
      const anonymousRead = await sessionCall(db, { method: "GET", anonymous: true });
      assert.equal(anonymousRead.status, 401);
      const forgedSignedHeader = await sessionCall(db, {
        method: "GET", email: "publisher@example.test", headers: { "X-Trace-Role": "importer" },
      });
      assert.equal(forgedSignedHeader.status, 401, "a stray signed header cannot ride a session or vice versa");
    });
  } finally { db.close(); }
});

test("itemsJsonl envelope imports exactly; disagreeing envelopes are refused", async () => {
  const db = freshDb();
  try {
    const jsonlOnly = await makeBatch({ batchId: "TRACE-KNOW-TEST-JSONL", items: [item(1), item(2)], envelope: "itemsJsonl" });
    assert.equal((await signedPost(db, JSON.stringify(jsonlOnly))).status, 201);
    assert.equal(itemsOf(db, "TRACE-KNOW-TEST-JSONL").length, 2);
    const mismatched = structuredClone(jsonlOnly) as Record<string, unknown>;
    mismatched.items = [(jsonlOnly.itemsJsonl as string).length, "not", "the", "same"];
    const refusal = await signedPost(db, JSON.stringify({ manifest: mismatched.manifest, items: mismatched.items, itemsJsonl: mismatched.itemsJsonl }));
    assert.equal(refusal.status, 422);
    assert.equal(refusal.body.error, "items_jsonl_mismatch", "an items array beside itemsJsonl must agree exactly");
    const bothDisagree = await makeBatch({ batchId: "TRACE-KNOW-TEST-BOTH", envelope: "both" });
    const bothTampered = structuredClone(bothDisagree) as Record<string, unknown>;
    (bothTampered.items as Record<string, unknown>[])[0].title = "silently swapped";
    const disagree = await signedPost(db, JSON.stringify(bothTampered));
    assert.equal(disagree.status, 422);
    assert.equal(disagree.body.error, "items_jsonl_mismatch:0");
  } finally { db.close(); }
});

test("importer authority never reaches any other admin boundary", () => {
  const importer = "importer" as unknown as OperatorRole;
  assert.equal(authorisedRoute("publish-story", "POST", importer), false);
  assert.equal(authorisedRoute("withdraw-story", "POST", importer), false);
  assert.equal(authorisedRoute("assertion-review", "POST", importer), false);
  assert.equal(authorisedRoute("knowledge/freshness", "POST", importer), false);
  assert.equal(authorisedRoute("approve-evidence-status", "POST", importer), false);
  assert.equal(authorisedRoute("news-import", "POST", importer), false);
});

test("the ingestion Worker rejects a signed importer request on publish-story", async () => {
  const db = freshDb();
  try {
    const identity: InternalRequestIdentity = {
      operator: "workstation-importer@example.test", role: "importer",
      timestamp: String(Date.now()), nonce: crypto.randomUUID(),
    };
    const body = JSON.stringify({ storyId: 1 });
    const signature = await signInternalRequest(INTERNAL_SECRET, "POST", "/admin/publish-story", body, identity);
    const response = await worker.fetch(new Request("https://worker.example/admin/publish-story", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Trace-Internal-Version": "v1", "X-Trace-Operator": identity.operator, "X-Trace-Role": identity.role,
        "X-Trace-Timestamp": identity.timestamp, "X-Trace-Nonce": identity.nonce, "X-Trace-Signature": signature,
      },
      body,
    }), { DB: db.asD1(), TRACE_INTERNAL_SERVICE_SECRET: INTERNAL_SECRET } as any, {} as ExecutionContext);
    assert.equal(response.status, 401, "a correctly signed importer request is still refused by the Worker");
  } finally { db.close(); }
});
