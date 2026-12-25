import assert from "node:assert/strict";
import test from "node:test";
import { knowledgePlainText, renderKnowledgeHtml, restoreLineBreaks } from "../src/lib/server/knowledge-html";

test("stored literal line breaks become structure", () => {
  const html = renderKnowledgeHtml("Use **care**.\\n\\n### Steps\\n\\n- one;\\n- two\\n\\n1. first\\n2. second");
  assert.equal(html, "<p>Use <strong>care</strong>.</p>\n<h3>Steps</h3>\n<ul><li>one;</li><li>two</li></ul>\n<ol><li>first</li><li>second</li></ol>");
});

test("text with real line breaks keeps a literal backslash-n in code", () => {
  assert.equal(restoreLineBreaks("a\nprint('\\n')"), "a\nprint('\\n')");
});

test("markup in a document is always escaped and only safe links are linked", () => {
  const html = renderKnowledgeHtml('<img src=x onerror=alert(1)> [a](javascript:alert(1)) [b](https://e.test/"x) [c](/models)');
  assert.ok(!/<img|href="javascript/.test(html));
  assert.ok(html.includes('<a href="/models">c</a>'));
  assert.ok(!/href="[^"]*"x/.test(html));
});

test("tables, code blocks and plain text", () => {
  assert.match(renderKnowledgeHtml("| A | B |\n|---|---|\n| 1 | <2> |"), /<th>A<\/th>.*<td>&lt;2&gt;<\/td>/);
  assert.equal(renderKnowledgeHtml("```sh\na < b\n```"), "<pre><code>a &lt; b</code></pre>");
  assert.equal(knowledgePlainText("**Yes**.\\n\\n- [one](https://e.test)\\n- two"), "Yes. one two");
});

test("bold may wrap code, and code is still escaped", () => {
  assert.equal(renderKnowledgeHtml("**`a<b` runs** and `**x**`"), "<p><strong><code>a&lt;b</code> runs</strong> and <code>**x**</code></p>");
});
