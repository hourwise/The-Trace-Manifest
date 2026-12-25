// CONTENT-READY-02 smoke test: the manual authoring workflow, then the BUILT
// pages (dist/) rendered through Astro's container against the same local D1.
// Covers the public Knowledge page, the public Knowledge index, and the admin
// editor (publisher and reader). Run after `npm run build`; registered from
// tests/story-page-render.test.ts (package.json is N4-bound).
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { experimental_AstroContainer as AstroContainer } from "astro/container";
import { DRAFT_V2, PUBLISHED_EDIT, PUBLISHER, READER, UNPUBLISHED_DRAFT, createWorkflowHarness, runAuthoringWorkflow } from "./fixtures/content-ready-02/workflow";

const PAGES = {
  publicDocument: "dist/_worker.js/pages/knowledge/doc/_id_.astro.mjs",
  publicIndex: "dist/_worker.js/pages/knowledge.astro.mjs",
  editor: "dist/_worker.js/pages/admin/knowledge/editor.astro.mjs",
};
for (const path of Object.values(PAGES)) if (!existsSync(path)) throw new Error(`${path} not found: run npm run build first.`);
const load = async (path: string) => (await (await import(pathToFileURL(path).href)).page()).default;

const harness = await createWorkflowHarness();
try {
  const outcome = await runAuthoringWorkflow(harness);
  const container = await AstroContainer.create();
  const render = async (component: unknown, url: string, extra: { params?: Record<string, string>; operator?: { role: string; email: string } } = {}) => {
    const response = await container.renderToResponse(component as never, {
      params: extra.params,
      locals: { runtime: { env: harness.env }, ...(extra.operator ? { operator: extra.operator } : {}) } as unknown as App.Locals,
      request: new Request(url),
    });
    return { status: response.status, html: await response.text() };
  };
  const publicDocument = await load(PAGES.publicDocument);
  const publicIndex = await load(PAGES.publicIndex);
  const editor = await load(PAGES.editor);

  // Public document page: the approved revision's text, not earlier or draft text.
  const published = await render(publicDocument, `https://thetracemanifest.com/knowledge/doc/${outcome.documentId}`, { params: { id: outcome.documentId } });
  assert.equal(published.status, 200, "the published document renders");
  assert.ok(published.html.includes(PUBLISHED_EDIT.directAnswer), "the public page shows the approved revision text");
  assert.ok(!published.html.includes(DRAFT_V2.directAnswer), "the superseded published text is gone");
  assert.match(published.html, /TRACE Approved/);
  assert.ok(published.html.includes("Production agents keep long-term memory in an external retrieval store."), "the reviewed assertion is visibly represented");
  assert.ok(published.html.includes("https://example.org/agent-memory-study"), "the reviewed evidence links its original source");
  assert.ok(!published.html.includes("Private fixture context retained"), "private source body text is not projected");

  // The unreviewed draft has no public page and is absent from the index.
  const hidden = await render(publicDocument, `https://thetracemanifest.com/knowledge/doc/${outcome.unpublishedId}`, { params: { id: outcome.unpublishedId } });
  assert.equal(hidden.status, 404, "a draft has no public page");
  const index = await render(publicIndex, "https://thetracemanifest.com/knowledge");
  assert.equal(index.status, 200);
  assert.ok(index.html.includes(outcome.documentId), "the public index links the published document");
  assert.ok(!index.html.includes(outcome.unpublishedId) && !index.html.includes(UNPUBLISHED_DRAFT.title), "the public index omits the draft");

  // Admin editor: publisher sees the reopened document, its state and history.
  const editorUrl = (id: string) => `https://thetracemanifest.com/admin/knowledge/editor?id=${encodeURIComponent(id)}`;
  const reopened = await render(editor, editorUrl(outcome.documentId), { operator: { role: "publisher", email: PUBLISHER } });
  assert.equal(reopened.status, 200);
  assert.match(reopened.html, /data-status="approved"/);
  assert.match(reopened.html, /data-revision="4"/);
  assert.ok(reopened.html.includes(PUBLISHED_EDIT.directAnswer), "the editor reopens with the current text");
  for (const revision of [1, 2, 3, 4]) assert.match(reopened.html, new RegExp(`data-revision-row="${revision}"`), `history shows revision ${revision}`);
  assert.match(reopened.html, /data-gate-state="eligible"/);
  assert.match(reopened.html, /data-public-link/);
  const draftView = await render(editor, editorUrl(outcome.unpublishedId), { operator: { role: "publisher", email: PUBLISHER } });
  assert.equal(draftView.status, 200);
  assert.match(draftView.html, /data-status="draft"/);
  assert.match(draftView.html, /Internal only: not on public pages and not retrievable by Ask TRACE/);
  assert.match(draftView.html, /data-gate-state="blocked"/, "an unmapped draft shows the blocked gate");
  assert.match(draftView.html, /data-action="submit"/);
  const blank = await render(editor, "https://thetracemanifest.com/admin/knowledge/editor", { operator: { role: "publisher", email: PUBLISHER } });
  assert.equal(blank.status, 200);
  assert.match(blank.html, /New Knowledge document/);
  const reader = await render(editor, editorUrl(outcome.documentId), { operator: { role: "reader", email: READER } });
  assert.equal(reader.status, 403, "a reader cannot open the editor");
  const anonymous = await render(editor, editorUrl(outcome.documentId));
  assert.equal(anonymous.status, 403, "no operator, no editor");
} finally {
  harness.restore();
}

console.log("CONTENT-READY-02 rendered Knowledge pages smoke test passed");
