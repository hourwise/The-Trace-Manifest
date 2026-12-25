import type { OperatorIdentity } from "../../security/access-auth";
import { retrieveRemoteSource } from "./source-retrieval";
import { extractHtmlDocument } from "./source-extraction";
import { captureAdmittedSource, normaliseSourceUrl, type SourceCaptureStorageMode } from "./source-capture";
import { publishStory } from "../../../workers/ingestion/publish";
import { requiresHumanStatusApproval } from "./evidence-approval";
import { EDITORIAL_CORRECTION_BY, buildPublishedStoryGuardStatements } from "./published-story-guard";

type Editor = Pick<OperatorIdentity, "email" | "role">;
export interface ManualEditorialEnvironment {
  DB: D1Database;
  RAW_STORE?: R2Bucket;
}

export class ManualEditorialError extends Error {}

function publisher(actor: Editor | undefined): Editor {
  if (actor?.role !== "publisher" || !actor.email) throw new ManualEditorialError("Publisher permission is required.");
  return actor;
}

async function digest(value: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function audit(db: D1Database, actor: Editor, action: string, target: string, detail: string): D1PreparedStatement {
  const id = crypto.randomUUID();
  return db.prepare(`INSERT INTO admin_audit_log
    (event_id, operator_email, operator_role, action, target_type, target_id, request_id, outcome, detail_code)
    VALUES (?, ?, ?, ?, 'manual_editorial', ?, ?, 'succeeded', ?)`)
    .bind(id, actor.email, actor.role, action, target, id, detail);
}

// KC-11C's legacy URL normalizer removes these selectors. Refuse them before
// calling shared capture code, rather than silently fetching another article.
function articleIdentity(value: string): string {
  let parsed: URL;
  try { parsed = new URL(value); } catch { throw new ManualEditorialError("Enter a complete article URL."); }
  if (parsed.searchParams.has("source") || parsed.searchParams.has("ref")) {
    throw new ManualEditorialError("Article identity is ambiguous: source/ref URL selectors are unsupported by the current capture normalizer. Nothing was linked.");
  }
  const normalized = normaliseSourceUrl(value);
  if (!normalized) throw new ManualEditorialError("A public HTTP(S) article URL without credentials is required.");
  return normalized;
}

function publisherHost(value: string): string {
  return new URL(value).hostname.toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
}

export async function captureManualArticle(
  env: ManualEditorialEnvironment, editor: Editor | undefined, submittedUrl: string, sourceId: number,
) {
  const actor = publisher(editor);
  if (!env.RAW_STORE) throw new ManualEditorialError("Manual capture needs the existing RAW_STORE binding on Pages.");
  if (submittedUrl.length > 2048) throw new ManualEditorialError("The article URL is too long.");
  const initial = articleIdentity(submittedUrl);
  const source = await env.DB.prepare(`SELECT s.id,s.name,s.url,COALESCE(p.max_excerpt_length,300) AS excerpt_limit
    FROM sources s LEFT JOIN source_policies p ON p.source_id=s.id WHERE s.id=? AND s.active=1`)
    .bind(sourceId).first<{ id: number; name: string; url: string; excerpt_limit: number }>();
  if (!source) throw new ManualEditorialError("Select an active registered publisher/source.");
  const hash = await digest(initial);
  const candidateId = [hash.slice(0, 8), hash.slice(8, 12), hash.slice(12, 16), hash.slice(16, 20), hash.slice(20, 32)].join("-");
  await env.DB.batch([
    env.DB.prepare(`INSERT OR IGNORE INTO editorial_candidates
      (id,intake_type,submitted_url,source_hash,state,created_by)
      VALUES (?,'manual_url',?,?,'enriching',?)`).bind(candidateId, submittedUrl, hash, actor.email),
    audit(env.DB, actor, "manual_article_requested", candidateId, "bounded_html_capture"),
  ]);

  try {
    const retrieved = await retrieveRemoteSource(initial, {
      allowedContentTypes: ["text/html", "application/xhtml+xml"], maximumBytes: 512 * 1024,
      timeoutMs: 12000, maxRedirects: 3, userAgent: "TheTraceManifest/0.1 (manual editorial capture)",
    });
    const resolvedUrl = articleIdentity(retrieved.finalUrl);
    const declared = new Set<string>();
    await new HTMLRewriter().on('link[rel~="canonical"]', {
      element(element) {
        const href = element.getAttribute("href");
        if (href) declared.add(new URL(href, resolvedUrl).href);
      },
    }).transform(new Response(retrieved.body)).arrayBuffer();
    if (declared.size > 1) throw new ManualEditorialError("The page declares conflicting canonical article URLs. Nothing was linked.");
    const canonicalUrl = articleIdentity([...declared][0] ?? resolvedUrl);
    if (publisherHost(canonicalUrl) !== publisherHost(resolvedUrl)
        || new URL(canonicalUrl).protocol !== new URL(resolvedUrl).protocol) {
      throw new ManualEditorialError("The canonical article points to another origin. Nothing was linked.");
    }
    if (publisherHost(source.url) !== publisherHost(canonicalUrl)) {
      throw new ManualEditorialError("The resolved article does not belong to the selected publisher/source. Nothing was linked.");
    }
    const extraction = extractHtmlDocument(retrieved.body);
    const headline = extraction.headings.find((heading) => heading.level === 1)?.text ?? extraction.title;
    if (!headline || extraction.extractionState !== "extracted") {
      throw new ManualEditorialError("No usable article headline and text were found. The capture was not linked.");
    }
    const articleHash = await digest(canonicalUrl);
    const document = await env.DB.prepare(`SELECT id, source_id, admission_state, copyright_storage_mode
      FROM source_documents WHERE canonical_url_hash=?`).bind(articleHash)
      .first<{ id: string; source_id: number | null; admission_state: string; copyright_storage_mode: SourceCaptureStorageMode }>();
    if (document && (document.admission_state !== "admitted" || document.copyright_storage_mode === "prohibited"
        || (document.source_id !== null && document.source_id !== source.id))) {
      throw new ManualEditorialError("Existing source governance or publisher identity conflicts with this capture.");
    }
    const captured = await captureAdmittedSource({ DB: env.DB, RAW_STORE: env.RAW_STORE }, {
      canonicalUrl, retrievedUrl: resolvedUrl, contentType: retrieved.contentType,
      body: retrieved.body, extraction, mediaKind: "html", admissionState: "admitted",
      copyrightStorageMode: document?.copyright_storage_mode ?? "metadata_only",
      sourceId: source.id, httpStatus: retrieved.responseStatus, transportHash: retrieved.transportHash,
    });
    const prior = await env.DB.prepare("SELECT id, source_id FROM feed_items WHERE url_hash=?")
      .bind(articleHash).first<{ id: number; source_id: number }>();
    if (prior && prior.source_id !== source.id) throw new ManualEditorialError("The stored article has a different source identity.");
    const metadata = JSON.stringify({
      manualCapture: { submittedUrl, resolvedUrl, canonicalUrl, headline, pageTitle: extraction.title, status: "captured",
        sourceDocumentId: captured.sourceDocumentId, sourceDocumentVersionId: captured.sourceDocumentVersionId },
    });
    await env.DB.batch([
      env.DB.prepare(`INSERT OR IGNORE INTO feed_items
        (source_id,url,url_hash,title,summary,content_excerpt,author,published_at,raw_metadata,ingestion_status)
        VALUES (?,?,?,?,?,?,?,?,?,'raw')`).bind(source.id, canonicalUrl, articleHash, headline.slice(0, 500),
        extraction.description?.slice(0, Math.max(0, Math.min(300, source.excerpt_limit))) ?? null,
        extraction.text.slice(0, Math.max(0, Math.min(300, source.excerpt_limit))),
        extraction.author, extraction.publishedAt, metadata),
      env.DB.prepare(`UPDATE editorial_candidates SET state='needs_review', lead_text=?, submitted_url=?, source_hash=?, updated_at=datetime('now')
        WHERE id=? AND state IN ('new','enriching','failed','needs_review')`)
        .bind(headline.slice(0, 500), canonicalUrl, articleHash, candidateId),
      audit(env.DB, actor, "manual_article_captured", candidateId, captured.sourceDocumentVersionId),
    ]);
    const article = await env.DB.prepare("SELECT id, title, url, source_id, raw_metadata FROM feed_items WHERE url_hash=?")
      .bind(articleHash).first<{ id: number; title: string; url: string; source_id: number; raw_metadata: string }>();
    if (!article || article.source_id !== source.id) throw new ManualEditorialError("The stored article identity could not be confirmed.");
    return { ...article, duplicate: prior !== null, sourceDocumentId: captured.sourceDocumentId };
  } catch (error) {
    await env.DB.batch([
      env.DB.prepare("UPDATE editorial_candidates SET state='failed', updated_at=datetime('now') WHERE id=? AND state IN ('enriching','new','failed')")
        .bind(candidateId),
      audit(env.DB, actor, "manual_article_failed", candidateId, "retrieval_or_identity_failed"),
    ]);
    throw error;
  }
}

export interface StoryDraft {
  id: number;
  title: string;
  summary: string | null;
  editorial_analysis: string | null;
  why_it_matters: string | null;
  headline_image_url: string | null;
  topic: string | null;
  evidence_status: string;
  publication_status: string;
  slug: string | null;
  updated_at: string;
}

export async function loadManualStory(db: D1Database, id: number) {
  const story = await db.prepare(`SELECT id,title,summary,editorial_analysis,why_it_matters,headline_image_url,
    topic,evidence_status,publication_status,slug,updated_at FROM story_clusters WHERE id=?`).bind(id).first<StoryDraft>();
  if (!story) throw new ManualEditorialError("Story not found.");
  const { results: articles } = await db.prepare(`SELECT fi.id,fi.title,fi.url,s.name
    FROM story_cluster_members m JOIN feed_items fi ON fi.id=m.feed_item_id JOIN sources s ON s.id=fi.source_id
    WHERE m.cluster_id=? ORDER BY m.is_primary DESC,fi.id LIMIT 100`).bind(id).all<{ id: number; title: string; url: string; name: string }>();
  return { ...story, articles };
}

export async function createManualStory(db: D1Database, editor: Editor | undefined, requestId: string) {
  const actor = publisher(editor);
  if (!/^[0-9a-f-]{36}$/i.test(requestId)) throw new ManualEditorialError("Invalid draft request. Reload the editor.");
  const slug = "draft-" + requestId;
  const receipt = "manual-story-" + requestId;
  await db.batch([
    db.prepare(`INSERT INTO story_clusters (title,slug,publication_status,evidence_status,needs_human_review)
      SELECT 'Untitled draft',?,'draft','unverified',1
      WHERE NOT EXISTS (SELECT 1 FROM admin_audit_log WHERE event_id=?)`).bind(slug, receipt),
    db.prepare(`INSERT OR IGNORE INTO admin_audit_log
      (event_id,operator_email,operator_role,action,target_type,target_id,request_id,outcome,detail_code)
      SELECT ?,?,'publisher','manual_story_created','cluster',CAST(last_insert_rowid() AS TEXT),?,'succeeded','draft_only'
      WHERE changes()=1`).bind(receipt, actor.email, requestId),
  ]);
  const stored = await db.prepare("SELECT target_id FROM admin_audit_log WHERE event_id=? AND operator_email=?")
    .bind(receipt, actor.email).first<{ target_id: string }>();
  if (!stored) throw new ManualEditorialError("The draft could not be confirmed.");
  return Number(stored.target_id);
}

export const MANUAL_EVIDENCE_STATES = [
  "unverified", "vendor_reported", "community_reported", "provisionally_supported",
  "strongly_supported", "confirmed", "disputed", "corrected", "outdated",
] as const;

export interface ManualStoryInput {
  id: number; expectedUpdatedAt: string; title: string; summary: string;
  articleText: string; whyItMatters: string; imageUrl: string; topic: string;
  evidenceStatus: string; state: string; articleIds: number[];
}

export async function saveManualStory(db: D1Database, editor: Editor | undefined, input: ManualStoryInput) {
  const actor = publisher(editor);
  if (input.title.trim().length < 5 || input.title.length > 200 || input.summary.length > 2000
      || input.articleText.length > 8000 || input.whyItMatters.length > 1000 || input.topic.length > 80
      || !["draft", "review"].includes(input.state)
      || !(MANUAL_EVIDENCE_STATES as readonly string[]).includes(input.evidenceStatus)) {
    throw new ManualEditorialError("Check the story field lengths, evidence status and draft/review state.");
  }
  if (input.imageUrl) articleIdentity(input.imageUrl);
  const ids = [...new Set(input.articleIds)];
  if (ids.length > 20 || ids.some((id) => !Number.isSafeInteger(id) || id < 1)) {
    throw new ManualEditorialError("Attach up to 20 stored article IDs.");
  }
  const current = await loadManualStory(db, input.id);
  if (!["draft", "review"].includes(current.publication_status) || current.updated_at !== input.expectedUpdatedAt) {
    throw new ManualEditorialError("The story changed or is already published. Reopen it before editing.");
  }
  if (requiresHumanStatusApproval(current.evidence_status, input.evidenceStatus)) {
    throw new ManualEditorialError("High-impact evidence changes require the existing Review Queue approval workflow.");
  }
  if (ids.length) {
    const { results } = await db.prepare(`SELECT id FROM feed_items WHERE id IN (${ids.map(() => "?").join(",")})
      AND ingestion_status NOT IN ('archived','rejected','duplicate')`).bind(...ids).all();
    if (results.length !== ids.length) throw new ManualEditorialError("One or more source articles are missing, retired or duplicates.");
  }
  const previousTime = Date.parse(current.updated_at.replace(" ", "T").replace(/(?<!Z)$/, "Z"));
  const version = new Date(Math.max(Date.now(), (Number.isFinite(previousTime) ? previousTime : 0) + 1)).toISOString();
  const updateStatement = db.prepare(`UPDATE story_clusters SET title=?,summary=?,editorial_analysis=?,why_it_matters=?,
    headline_image_url=COALESCE(?,CASE WHEN headline_image_url='none' THEN 'none' END),topic=?,evidence_status=?,publication_status=?,needs_human_review=1,updated_at=?
    WHERE id=? AND updated_at=? AND publication_status IN ('draft','review')`).bind(
      input.title.trim(), input.summary, input.articleText, input.whyItMatters, input.imageUrl || null,
      input.topic || null, input.evidenceStatus, input.state, version, input.id, input.expectedUpdatedAt);
  const updateStatements = buildPublishedStoryGuardStatements(
    db,
    {
      id: current.id,
      title: current.title,
      slug: current.slug,
      summary: current.summary,
      editorial_analysis: current.editorial_analysis,
      why_it_matters: current.why_it_matters,
      evidence_status: current.evidence_status,
      publication_status: current.publication_status,
    },
    {
      title: input.title.trim(),
      summary: input.summary,
      editorial_analysis: input.articleText,
      why_it_matters: input.whyItMatters,
      evidence_status: input.evidenceStatus,
    },
    updateStatement,
    { correctedBy: EDITORIAL_CORRECTION_BY, reason: "Manual story draft updated." },
  );
  const updateResultIndex = updateStatements.length - 1;
  const operationId = crypto.randomUUID();
  const guard = "EXISTS(SELECT 1 FROM admin_audit_log WHERE event_id=? AND target_id=?)";
  const result = await db.batch([
    ...updateStatements,
    // The audit row is the transaction's write receipt. A refused update must
    // never edit membership, even when another editor chose the same timestamp.
    db.prepare(`INSERT INTO admin_audit_log(event_id,operator_email,operator_role,action,target_type,target_id,request_id,outcome,detail_code)
      SELECT ?,?,'publisher','manual_story_saved','cluster',?,?,'succeeded','explicit_editor_save' WHERE changes()=1`)
      .bind(operationId, actor.email, String(input.id), operationId),
    db.prepare(`DELETE FROM story_cluster_members WHERE cluster_id=? AND ${guard}`).bind(input.id, operationId, String(input.id)),
    ...ids.map((id, index) => db.prepare(`INSERT INTO story_cluster_members(cluster_id,feed_item_id,is_primary)
      SELECT ?,?,? WHERE ${guard}`).bind(input.id, id, index === 0 ? 1 : 0, operationId, String(input.id))),
  ]);
  if (Number(result[updateResultIndex].meta.changes ?? 0) < 1) throw new ManualEditorialError("Another editor saved first. Reopen the story.");
  return loadManualStory(db, input.id);
}

export async function publishManualStory(db: D1Database, editor: Editor | undefined, id: number, expectedUpdatedAt: string) {
  const actor = publisher(editor);
  const story = await loadManualStory(db, id);
  if (story.updated_at !== expectedUpdatedAt || story.publication_status !== "review") {
    throw new ManualEditorialError("Save the story in Review and reopen the current revision before publication.");
  }
  const result = await publishStory({ DB: db }, {
    clusterId: story.id, headline: story.title, summary: story.summary ?? "",
    editorialAnalysis: story.editorial_analysis ?? "", whyItMatters: story.why_it_matters ?? "",
    headlineImageUrl: story.headline_image_url === "none" ? "" : story.headline_image_url ?? "", reviewedBy: actor.email,
    expectedUpdatedAt,
  });
  if (!result.success || !result.story) throw new ManualEditorialError(result.error ?? "Publication failed.");
  return result.story;
}

export async function readManualForm(request: Request): Promise<URLSearchParams> {
  if (!request.body) throw new ManualEditorialError("The form body is missing.");
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > 128 * 1024) {
        await reader.cancel();
        throw new ManualEditorialError("The form exceeds 128 KiB.");
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
    return new URLSearchParams(text + decoder.decode());
  } finally { reader.releaseLock(); }
}
