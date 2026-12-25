// Independent integration gate. Inject another committed writer between the
// service's preflight reads and its D1 batch; refusals must change no data.
import assert from "node:assert/strict";
import { createWorkflowHarness, DRAFT_V1, DRAFT_V2, EXISTING_EVIDENCE, type WorkflowHarness } from "./fixtures/content-ready-02/workflow";
import { POST as create, PUT as save } from "../src/pages/api/admin/knowledge/draft";
import { POST as submit } from "../src/pages/api/admin/knowledge/submit";
import { POST as map } from "../src/pages/api/admin/knowledge/map";
import { PATCH as approve } from "../src/pages/api/admin/knowledge/approve";
import { PATCH as review, POST as propose } from "../src/pages/api/admin/knowledge/revisions";
import type { KnowledgeDraftFields } from "../src/lib/server/knowledge-authoring";

const results: Array<{ name: string; pass: boolean; error?: string }> = [];
async function test(name: string, run: (h: WorkflowHarness, id: string) => Promise<void>) {
  const h = await createWorkflowHarness();
  try {
    const created = await h.call(create, "POST", "/api/admin/knowledge/draft", { fields: DRAFT_V1 });
    assert.equal(created.status, 201);
    const id = String(created.body.id);
    for (const [sectionKey, claimRelationship] of [["direct_answer", "answers"], ["detailed_explanation", "supports"]]) {
      const mapped = await h.call(map, "POST", "/api/admin/knowledge/map", {
        knowledgeDocumentId: id, sectionKey, canonicalClaimId: EXISTING_EVIDENCE.claimId, claimRelationship,
        assertions: [{ claimAssertionId: EXISTING_EVIDENCE.assertionId, relationship: "supports" }],
        requestId: "integration-gate-" + sectionKey,
      });
      assert.equal(mapped.status, 200);
    }
    await run(h, id);
    results.push({ name, pass: true });
  } catch (error) { results.push({ name, pass: false, error: String(error) }); }
  finally { h.restore(); }
}
function snapshot(h: WorkflowHarness) {
  return Object.fromEntries(["knowledge_documents", "knowledge_document_revisions", "knowledge_revision_decisions",
    "knowledge_revision_evidence_snapshots", "knowledge_search_records", "claim_assertions", "admin_audit_log"]
    .map((table) => [table, h.database.sqlite.prepare("SELECT * FROM " + table + " ORDER BY rowid").all()]));
}
function beforeBatch(h: WorkflowHarness, mutate: () => void) {
  let expected: ReturnType<typeof snapshot>;
  const db = h.database.asD1();
  h.env.DB = new Proxy(db, { get(target, key) {
    if (key === "batch") return async (statements: D1PreparedStatement[]) => {
      h.env.DB = db;
      mutate(); expected = snapshot(h);
      return target.batch(statements);
    };
    const value = Reflect.get(target, key);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  return () => expected;
}
async function submitted(h: WorkflowHarness, id: string) {
  assert.equal((await h.call(submit, "POST", "/api/admin/knowledge/submit", { id, expectedRevision: 1 })).status, 200);
}
async function pendingRevision(h: WorkflowHarness, id: string, fields: KnowledgeDraftFields = DRAFT_V2) {
  await submitted(h, id);
  assert.equal((await h.call(approve, "PATCH", "/api/admin/knowledge/approve", { id })).status, 200);
  const proposed = await h.call(save, "PUT", "/api/admin/knowledge/draft", { id, expectedRevision: 1, fields, changeSummary: "Integration review fixture" });
  assert.equal(proposed.status, 202);
  return String(proposed.body.revisionId);
}
const approveDocument = (h: WorkflowHarness, id: string) => h.call(approve, "PATCH", "/api/admin/knowledge/approve", { id });
const approveRevision = (h: WorkflowHarness, revisionId: string) => h.call(review, "PATCH", "/api/admin/knowledge/revisions", { revisionId, decision: "approve" });

await test("mapped unsubmitted draft returns 409 with no writes", async (h, id) => {
  const before = snapshot(h); const result = await approveDocument(h, id);
  console.log("UNSUBMITTED_PUBLICATION_PROBE " + JSON.stringify({ beforeStatus: "draft", httpStatus: result.status, response: result.body }));
  assert.equal(result.status, 409); assert.deepEqual(snapshot(h), before);
});
for (const change of ["state", "content", "evidence"] as const) {
  await test("initial approval atomically refuses concurrent " + change + " change", async (h, id) => {
    await submitted(h, id);
    const expected = beforeBatch(h, () => {
      if (change === "state") h.database.sqlite.prepare("UPDATE knowledge_documents SET status='draft' WHERE id=?").run(id);
      if (change === "content") h.database.sqlite.prepare("UPDATE knowledge_documents SET document_json=json_set(document_json,'$.concurrentEdit',1) WHERE id=?").run(id);
      if (change === "evidence") h.database.sqlite.prepare("UPDATE claim_assertions SET freshness_state='stale' WHERE id=?").run(EXISTING_EVIDENCE.assertionId);
    });
    assert.equal((await approveDocument(h, id)).status, 409);
    assert.deepEqual(snapshot(h), expected(), "Refused publication must preserve the other writer's changes and commit nothing else");
  });
}
await test("revision with an unmapped material section returns 409 with no writes", async (h, id) => {
  const revisionId = await pendingRevision(h, id, { ...DRAFT_V2, limitations: "This material limitation has no reviewed section mapping." });
  const before = snapshot(h); assert.equal((await approveRevision(h, revisionId)).status, 409); assert.deepEqual(snapshot(h), before);
});
for (const change of ["rejection", "withdrawal", "public content", "evidence", "proposal base", "source identity"] as const) {
  await test("revision approval atomically refuses concurrent " + change, async (h, id) => {
    const revisionId = await pendingRevision(h, id);
    const expected = beforeBatch(h, () => {
      if (change === "rejection") {
        h.database.sqlite.prepare("UPDATE knowledge_document_revisions SET status='rejected' WHERE id=?").run(revisionId);
        h.database.sqlite.prepare("UPDATE knowledge_revision_decisions SET decision='rejected',reviewed_by='other@example.test' WHERE revision_id=?").run(revisionId);
      }
      if (change === "withdrawal") h.database.sqlite.prepare("UPDATE knowledge_documents SET status='needs_review',visibility='internal' WHERE id=?").run(id);
      if (change === "public content") h.database.sqlite.prepare("UPDATE knowledge_documents SET document_json=json_set(document_json,'$.concurrentRevision',1),direct_answer='A different reviewed revision won.' WHERE id=?").run(id);
      if (change === "evidence") h.database.sqlite.prepare("UPDATE claim_assertions SET freshness_state='stale' WHERE id=?").run(EXISTING_EVIDENCE.assertionId);
      if (change === "proposal base") h.database.sqlite.prepare("UPDATE knowledge_revision_decisions SET prior_document_json='{}' WHERE revision_id=?").run(revisionId);
      if (change === "source identity") h.database.sqlite.prepare("UPDATE knowledge_documents SET source_set_hash='concurrent-source-identity' WHERE id=?").run(id);
    });
    assert.equal((await approveRevision(h, revisionId)).status, 409);
    assert.deepEqual(snapshot(h), expected(), "A refused revision must not replace public text or finalize pending history");
  });
}
await test("an older pending proposal cannot replace a newer published revision", async (h, id) => {
  const olderId = await pendingRevision(h, id);
  const stored = h.database.sqlite.prepare("SELECT document_json FROM knowledge_document_revisions WHERE id=?").get(olderId);
  const oldPayload = JSON.parse(String(stored!.document_json));
  const latestAnswer = "The latest reviewed revision describes memory in the external retrieval store.";
  const proposed = await h.call(propose, "POST", "/api/admin/knowledge/revisions", { knowledgeDocumentId: id,
    payload: { ...oldPayload, directAnswer: latestAnswer, documentJson: oldPayload.documentJson.replaceAll(DRAFT_V2.directAnswer, latestAnswer) },
    rationale: "A second proposal from the same public base", changeSummary: "Newer revision" });
  assert.equal(proposed.status, 201);
  assert.equal((await approveRevision(h, String(proposed.body.revisionId))).status, 200);
  const before = snapshot(h);
  const refused = await approveRevision(h, olderId);
  assert.equal(refused.status, 409);
  assert.equal(refused.body.code, "revision_changed");
  assert.deepEqual(snapshot(h), before);
  assert.equal(h.database.sqlite.prepare("SELECT status FROM knowledge_document_revisions WHERE id=?").get(olderId)?.status, "draft");
});
for (const base of ["empty", "invalid JSON", "non-object JSON"] as const) {
  await test("unusable stored proposal base fails closed: " + base, async (h, id) => {
    const revisionId = await pendingRevision(h, id);
    if (base === "empty") {
      // Simulate an unavailable stored base without changing production schema.
      h.database.sqlite.prepare("UPDATE knowledge_revision_decisions SET prior_document_json='' WHERE revision_id=?").run(revisionId);
    } else {
      h.database.sqlite.prepare("UPDATE knowledge_revision_decisions SET prior_document_json=? WHERE revision_id=?")
        .run(base === "invalid JSON" ? "{invalid" : "[]", revisionId);
    }
    const before = snapshot(h);
    assert.equal((await approveRevision(h, revisionId)).status, 409);
    assert.deepEqual(snapshot(h), before);
  });
}
await test("valid submitted document and valid reviewed revision publish", async (h, id) => {
  const revisionId = await pendingRevision(h, id);
  assert.equal((await approveRevision(h, revisionId)).status, 200);
  assert.equal(h.database.sqlite.prepare("SELECT direct_answer FROM knowledge_documents WHERE id=?").get(id)?.direct_answer, DRAFT_V2.directAnswer);
});
console.log("PUBLICATION_ATOMICITY " + JSON.stringify(results));
assert.ok(results.every((result) => result.pass), `${results.filter((result) => !result.pass).length}/${results.length} publication regressions failed`);
