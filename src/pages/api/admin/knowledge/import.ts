import type { APIRoute } from "astro";
import { authenticateAccessRequest } from "../../../../security/access-auth";
import { sameOriginRequest } from "../../../../security/origin-policy";
import {
  INTERNAL_SIGNATURE_VERSION,
  verifyInternalRequestSignature,
  type InternalRequestIdentity,
} from "../../../../security/internal-signature";
import {
  MAX_KNOWLEDGE_IMPORT_BODY_BYTES,
  sha256Hex,
  validateKnowledgeBatchBody,
  stageKnowledgeBatch,
  readKnowledgeImportReceipt,
  type ImportActor,
} from "../../../../lib/server/knowledge-import";
import { importTechnicalRecords } from "../../../../lib/server/technical-library";

export const prerender = false;

// TRACE-S3-IMPORT: governed local knowledge import boundary.
//
// Authentication is fail-closed with exactly two channels:
//  1. A signed machine `importer` request (TRACE HMAC v1) verified only against
//     TRACE_IMPORTER_SECRET (falling back to TRACE_INTERNAL_SERVICE_SECRET),
//     with a ±5 minute window and a durable nonce in admin_request_nonces.
//     This channel accepts the `importer` role and nothing else; every other
//     /api/admin route authenticates via Access sessions whose roles can never
//     resolve to `importer`, and the ingestion Worker's own internal auth
//     rejects any role other than reader/publisher, so importer authority
//     cannot reach publish, admission, reviewer or freshness routes anywhere.
//  2. A Cloudflare Access session: publisher may import, reader may only read
//     receipts, unauthenticated callers are rejected.
const SIGNED_HEADERS = [
  "X-Trace-Operator", "X-Trace-Role", "X-Trace-Timestamp", "X-Trace-Nonce", "X-Trace-Signature",
] as const;
const IMPORTER_ROLE = "importer";
const IMPORTER_TIMESTAMP_WINDOW_MS = 5 * 60_000;
const SIGNED_OPERATOR = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const SIGNED_TIMESTAMP = /^\d{13}$/;
const SIGNED_NONCE = /^[0-9a-f-]{36}$/i;
const BATCH_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,199}$/;

function json(payload: unknown, status: number): Response {
  return Response.json(payload, { status, headers: { "Cache-Control": "no-store" } });
}

function hasSignedHeaders(request: Request): boolean {
  return SIGNED_HEADERS.some((header) => request.headers.get(header) !== null);
}

async function readBoundedBody(request: Request): Promise<string | null> {
  if (request.method === "GET") return "";
  const declared = Number(request.headers.get("Content-Length") ?? "0");
  if (Number.isFinite(declared) && declared > MAX_KNOWLEDGE_IMPORT_BODY_BYTES) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_KNOWLEDGE_IMPORT_BODY_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

type SignedAuth =
  | { ok: true; actor: ImportActor }
  | { ok: false; status: number; error: string };

async function authenticateSignedImporter(
  request: Request,
  rawBody: string,
  env: App.Locals["runtime"]["env"],
): Promise<SignedAuth> {
  const headers = request.headers;
  const version = headers.get("X-Trace-Internal-Version");
  const operator = (headers.get("X-Trace-Operator") ?? "").trim().toLowerCase();
  const role = headers.get("X-Trace-Role") ?? "";
  const timestamp = headers.get("X-Trace-Timestamp") ?? "";
  const nonce = headers.get("X-Trace-Nonce") ?? "";
  const signature = headers.get("X-Trace-Signature") ?? "";
  if (SIGNED_HEADERS.some((header) => headers.get(header) === null) || (version !== null && version !== INTERNAL_SIGNATURE_VERSION)) {
    return { ok: false, status: 401, error: "import_identity_required" };
  }
  if (!operator || operator.length > 200 || !SIGNED_OPERATOR.test(operator)) {
    return { ok: false, status: 401, error: "import_identity_invalid" };
  }
  // The signed machine channel is importer-only. Signed reader/publisher
  // requests are refused here and signed importer requests are refused by
  // every other admin boundary, so the two role spaces never mix.
  if (role !== IMPORTER_ROLE) return { ok: false, status: 403, error: "import_role_forbidden" };
  const secret = env.TRACE_IMPORTER_SECRET?.trim() || env.TRACE_INTERNAL_SERVICE_SECRET?.trim() || "";
  if (secret.length < 32) return { ok: false, status: 401, error: "import_secret_unavailable" };
  if (!SIGNED_TIMESTAMP.test(timestamp) || !Number.isFinite(Number(timestamp))
    || Math.abs(Date.now() - Number(timestamp)) > IMPORTER_TIMESTAMP_WINDOW_MS) {
    return { ok: false, status: 401, error: "import_timestamp_expired" };
  }
  if (!SIGNED_NONCE.test(nonce)) return { ok: false, status: 401, error: "import_nonce_invalid" };
  const url = new URL(request.url);
  const identity: InternalRequestIdentity = { operator, role: IMPORTER_ROLE, timestamp, nonce };
  if (!await verifyInternalRequestSignature(
    secret, request.method, `${url.pathname}${url.search}`, rawBody, identity, signature,
  )) {
    return { ok: false, status: 401, error: "import_signature_invalid" };
  }
  return { ok: true, actor: { channel: "importer", operator, requestId: nonce, nonce } };
}

async function nonceAlreadyUsed(db: D1Database, nonce: string): Promise<boolean> {
  const row = await db.prepare("SELECT nonce FROM admin_request_nonces WHERE nonce = ? LIMIT 1").bind(nonce).first();
  return row !== null;
}

/** Durable single-use consumption for signed GETs, which have no batch transaction. */
async function consumeNonce(db: D1Database, actor: ImportActor): Promise<boolean> {
  const inserted = await db.prepare(
    "INSERT OR IGNORE INTO admin_request_nonces (nonce, operator_hash, expires_at) VALUES (?, ?, datetime('now', '+10 minutes'))",
  ).bind(actor.nonce!, await sha256Hex(actor.operator)).run();
  return Number(inserted.meta.changes ?? 0) === 1;
}

export const POST: APIRoute = async ({ request, locals }) => {
  const env = locals.runtime.env;
  if (!env.DB) return json({ ok: false, error: "import_service_unavailable" }, 503);
  const rawBody = await readBoundedBody(request);
  if (rawBody === null) return json({ ok: false, error: "body_too_large" }, 413);

  let actor: ImportActor;
  if (hasSignedHeaders(request)) {
    const signed = await authenticateSignedImporter(request, rawBody, env);
    if (!signed.ok) return json({ ok: false, error: signed.error }, signed.status);
    actor = signed.actor;
    // A spent transport nonce is refused before any batch lookup or write.
    if (await nonceAlreadyUsed(env.DB, actor.nonce!)) {
      return json({ ok: false, error: "import_nonce_replayed" }, 401);
    }
  } else {
    const identity = await authenticateAccessRequest(request, env);
    if (!identity) return json({ ok: false, error: "unauthorized" }, 401);
    if (identity.role !== "publisher" || !sameOriginRequest(request, env)) {
      return json({ ok: false, error: "import_role_forbidden" }, 403);
    }
    actor = { channel: "publisher", operator: identity.email, requestId: crypto.randomUUID() };
  }
  // Reference-library records share this boundary but never touch story tables.
  if (new URL(request.url).searchParams.get("kind") === "technical") {
    if (actor.nonce && !await consumeNonce(env.DB, actor)) return json({ ok: false, error: "import_nonce_replayed" }, 401);
    const imported = await importTechnicalRecords(env.DB, rawBody, actor);
    return json(imported.payload, imported.status);
  }
  const validation = await validateKnowledgeBatchBody(rawBody);
  if (!validation.ok) return json({ ok: false, error: validation.error }, validation.status);
  const result = await stageKnowledgeBatch(env.DB, validation.batch, actor);
  if (result.payload.replayed === true && actor.nonce) {
    // The replay path short-circuits before the batch transaction, so record
    // the transport nonce on its own: a replayed request still burns its nonce
    // and stays out of the audit trail.
    if (!await consumeNonce(env.DB, actor)) {
      return json({ ok: false, error: "import_nonce_replayed" }, 401);
    }
  }
  return json(result.payload, result.status);
};

export const GET: APIRoute = async ({ request, locals }) => {
  const env = locals.runtime.env;
  if (!env.DB) return json({ ok: false, error: "import_service_unavailable" }, 503);
  const url = new URL(request.url);

  if (hasSignedHeaders(request)) {
    const signed = await authenticateSignedImporter(request, "", env);
    if (!signed.ok) return json({ ok: false, error: signed.error }, signed.status);
    if (!await consumeNonce(env.DB, signed.actor)) {
      return json({ ok: false, error: "import_nonce_replayed" }, 401);
    }
  } else {
    const identity = await authenticateAccessRequest(request, env);
    if (!identity) return json({ ok: false, error: "unauthorized" }, 401);
  }

  if (url.searchParams.has("batchId")) {
    const batchId = url.searchParams.get("batchId") ?? "";
    if (!BATCH_ID.test(batchId)) return json({ ok: false, error: "invalid_batch_id" }, 422);
    const result = await readKnowledgeImportReceipt(env.DB, batchId);
    return json(result.payload, result.status);
  }
  const result = await readKnowledgeImportReceipt(env.DB);
  return json(result.payload, result.status);
};
