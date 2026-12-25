import type { APIRoute } from "astro";
import { restoreLineBreaks } from "../../../../lib/server/knowledge-html";
import { isKnowledgeHardExpired } from "../../../../lib/server/ask-evidence";

export const prerender = false;

export const GET: APIRoute = async ({ params, locals }) => {
  const id = String(params.id ?? "").trim();
  if (!id || id.length > 180) {
    return new Response("Invalid document ID.", { status: 400 });
  }
  const db = locals.runtime?.env?.DB as D1Database | undefined;
  if (!db) return new Response("Database unavailable.", { status: 503 });

  const doc = await db.prepare(
    `SELECT id, canonical_question, knowledge_type, evidence_status, section_slug,
            direct_answer, detailed_explanation, document_json, approved_at, hard_expiry
     FROM knowledge_documents
     WHERE id = ? AND status = 'approved' AND visibility IN ('public_knowledge', 'public_guide')`,
  ).bind(id).first<{
    id: string;
    canonical_question: string;
    knowledge_type: string;
    evidence_status: string;
    section_slug: string;
    direct_answer: string | null;
    detailed_explanation: string | null;
    document_json: string;
    approved_at: string | null;
    hard_expiry: string | null;
  }>();

  if (!doc || isKnowledgeHardExpired(doc.hard_expiry)) {
    return new Response("Knowledge guide not found.", { status: 404 });
  }

  let sections: Record<string, string> = {};
  try {
    const parsed = JSON.parse(doc.document_json || "{}");
    if (parsed && typeof parsed.sections === "object") sections = parsed.sections;
  } catch { /* ignore */ }

  const md: string[] = [
    `# ${doc.canonical_question}`,
    "",
    `- **Source:** The Trace Manifest (https://thetracemanifest.com/knowledge/doc/${doc.id})`,
    `- **Type:** ${doc.knowledge_type.replace(/_/g, " ")}`,
    `- **Evidence Status:** ${doc.evidence_status.replace(/_/g, " ")}`,
    ...(doc.approved_at ? [`- **Approved:** ${doc.approved_at}`] : []),
    "",
  ];
  if (doc.direct_answer) {
    md.push("## Direct Answer", "", restoreLineBreaks(doc.direct_answer), "");
  }
  if (doc.detailed_explanation) {
    md.push("## Detailed Explanation", "", restoreLineBreaks(doc.detailed_explanation), "");
  }
  for (const [k, v] of Object.entries(sections)) {
    if (typeof v === "string" && v.trim()) {
      const heading = k.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
      md.push(`## ${heading}`, "", v.trim(), "");
    }
  }

  const filename = `${doc.id.replace(/[^a-z0-9._-]+/gi, "-").slice(0, 80)}.md`;
  return new Response(md.join("\n"), {
    status: 200,
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "public, max-age=300",
    },
  });
};
