import type { AskTracePayload, PublicCitation } from "../../ai/trace-model-gateway";
import { publicStoryEligibilitySql, publicText } from "./d1";
import { knowledgePlainText } from "./knowledge-html";
import { isTechnicalQuestion, RECORD_LABELS, technicalAnswerRecords, type TechnicalRecord } from "./technical-library";

export type DeterministicDeskAnswer = Omit<AskTracePayload, "requestId"> & {
  mode: "deterministic_desk";
  matchCount: number;
};

interface PublishedStoryRow {
  id: number | string;
  slug: string | null;
  title: string;
  summary: string | null;
  topic: string | null;
  canonical_url: string | null;
  published_at: string | null;
  created_at: string | null;
  evidence_status: string | null;
  source_class: string | null;
}

interface ApprovedKnowledgeRow {
  id: string;
  canonical_question: string;
  knowledge_type: string;
  direct_answer: string | null;
  approved_at: string | null;
}

interface RecentModelRow {
  id: string;
  display_name: string;
  model_family: string;
  total_params_b: number | null;
  active_params_b: number | null;
  quant_format: string;
  weight_size_gib: number | null;
  is_moe: number | null;
  recommended_engine_slug: string | null;
  updated_at: string | null;
}

interface DownloadPulseRow {
  snapshot_date: string;
  source: string;
  rank: number;
  item_id: string;
  display_name: string;
  category: string | null;
  metric_label: string;
  metric_value: number;
  delta_7d: number | null;
  url: string | null;
  notes: string | null;
}

const STOP_WORDS = new Set([
  "about", "after", "also", "and", "are", "been", "best", "can", "could", "does",
  "for", "from", "has", "have", "how", "into", "its", "last", "latest", "most",
  "new", "newest", "not", "past", "recent", "recently", "released", "release",
  "releases", "that", "the", "their", "this", "today", "was", "week", "what",
  "when", "where", "which", "with", "would", "your", "days", "month", "models",
  "model", "news", "stories", "published", "evidence", "trace",
]);

function extractSearchTerms(question: string): string[] {
  return [...new Set(question.toLowerCase().match(/[a-z0-9][a-z0-9.+_-]{2,}/g) ?? [])]
    .filter((term) => !STOP_WORDS.has(term))
    .sort((a, b) => b.length - a.length)
    .slice(0, 6);
}

/** Whole-word matches, title counted double, so a story that merely shares one common word ranks last. */
function relevance(terms: string[], title: string, body: string): number {
  const words = (text: string) => new Set((text.toLowerCase().match(/[a-z0-9][a-z0-9.+_-]*/g) ?? []).map(stem));
  const inTitle = words(title);
  const inBody = words(body);
  return terms.reduce((sum, term) => sum + (inTitle.has(stem(term)) ? 2 : inBody.has(stem(term)) ? 1 : 0), 0);
}

function stem(word: string): string {
  return word.replace(/[._-]+$/, "").replace(/(?:ing|ed|es|e|s)$/, "");
}

function rankByRelevance<T>(rows: T[], terms: string[], text: (row: T) => [string, string], limit: number): T[] {
  const scored = rows.map((row, index) => ({ row, index, score: relevance(terms, ...text(row)) }));
  const best = Math.max(0, ...scored.map((item) => item.score));
  return scored
    .filter((item) => best === 0 || item.score * 2 >= best)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, limit)
    .map((item) => item.row);
}

function validIsoDate(value: string | null | undefined): string | null {
  if (!value || typeof value !== "string") return null;
  const ts = Date.parse(value);
  if (!Number.isFinite(ts) || ts < Date.UTC(2020, 0, 1)) return null;
  return new Date(ts).toISOString();
}

function shortDate(value: string | null | undefined): string {
  const iso = validIsoDate(value);
  return iso ? iso.slice(0, 10) : "";
}

function cleanSnippet(value: string | null | undefined, maxLen = 220): string {
  if (!value) return "";
  const cleaned = value.replace(/\s+/g, " ").trim();
  return cleaned.length <= maxLen ? cleaned : `${cleaned.slice(0, maxLen - 1).trimEnd()}…`;
}

function safeUrl(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const u = new URL(value);
    return (u.protocol === "https:" || u.protocol === "http:") && !u.username && !u.password ? u.href : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Deterministic retrieval over published Morning Desk stories, approved
 * Knowledge Base guides, and the live Engram model catalogue when legacy
 * claim_assertions are absent. Zero paid LLM cost, zero hallucination.
 */
export async function answerFromPublishedDesk(
  db: D1Database,
  question: string,
): Promise<DeterministicDeskAnswer | null> {
  const q = question.trim();
  if (!q) return null;
  const lower = q.toLowerCase();
  const isRecencyQuery = /\b(?:last\s+week|this\s+week|past\s+(?:\d+\s+)?days?|recent(?:ly)?|latest|new(?:est)?|released?|launched?|announced?|what(?:'s| is)\s+new)\b/.test(lower);
  const asksAboutModels = /\b(?:models?|llms?|weights?|quants?|open[- ]weight|checkpoints?|releases?)\b/.test(lower);
  const isDownloadPulseQuery = /\b(?:most\s+downloaded|top\s+(?:local|gguf|models?|engines?)|trending|popular|download\s+pulse|downloads?|stars?)\b/i.test(lower);
  const searchTerms = extractSearchTerms(q);

  try {
    let stories: PublishedStoryRow[] = [];
    if (searchTerms.length > 0) {
      const searchable = "LOWER(COALESCE(sc.title, '') || ' ' || COALESCE(sc.summary, '') || ' ' || COALESCE(sc.topic, ''))";
      const predicates = searchTerms.map(() => `${searchable} LIKE ? ESCAPE '\\'`).join(" OR ");
      const binds = searchTerms.map((t) => `%${t.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
      stories = (await db.prepare(`
        SELECT sc.id, sc.slug, sc.title, sc.summary, sc.topic, sc.canonical_url,
               sc.published_at, sc.created_at, sc.evidence_status, sc.source_class
        FROM story_clusters sc
        WHERE ${publicStoryEligibilitySql("sc")}
          AND (${predicates})
        ORDER BY COALESCE(sc.published_at, sc.created_at) DESC
        LIMIT 60
      `).bind(...binds).all<PublishedStoryRow>()).results;
      stories = rankByRelevance(stories, searchTerms, (story) => [story.title, story.summary ?? ""], 8);
    }

    let technical: TechnicalRecord[] = [];
    try { technical = await technicalAnswerRecords(db, q, searchTerms); } catch { /* the library is optional */ }
    const technicalFirst = technical.length > 0 && isTechnicalQuestion(q);

    if (isRecencyQuery && stories.length < 5 && !technicalFirst) {
      const recentStories = (await db.prepare(`
        SELECT sc.id, sc.slug, sc.title, sc.summary, sc.topic, sc.canonical_url,
               sc.published_at, sc.created_at, sc.evidence_status, sc.source_class
        FROM story_clusters sc
        WHERE ${publicStoryEligibilitySql("sc")}
        ORDER BY COALESCE(sc.published_at, sc.created_at) DESC
        LIMIT 24
      `).all<PublishedStoryRow>()).results;

      const modelFiltered = asksAboutModels
        ? recentStories.filter((s) => /\b(?:model|llm|qwen|deepseek|glm|gemma|llama|kimi|minimax|mimo|mistral|nemochonk|muse|weights|quant|gguf|release|open[- ]source|open[- ]weight|vlm|tts|speech|video|diffusion|flash|coder)\b/i.test(`${s.title} ${s.summary ?? ""}`))
        : recentStories;
      const pool = modelFiltered.length >= 2 ? modelFiltered : recentStories;
      const seen = new Set(stories.map((s) => s.id));
      for (const item of pool) {
        if (!seen.has(item.id) && stories.length < 8) {
          seen.add(item.id);
          stories.push(item);
        }
      }
    }

    // Also check approved Knowledge Base documents when topical terms exist
    let knowledgeDocs: ApprovedKnowledgeRow[] = [];
    if (searchTerms.length > 0) {
      const searchable = "LOWER(kd.canonical_question || ' ' || COALESCE(kd.direct_answer, ''))";
      const predicates = searchTerms.map(() => `${searchable} LIKE ? ESCAPE '\\'`).join(" OR ");
      const binds = searchTerms.map((t) => `%${t.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
      try {
        knowledgeDocs = (await db.prepare(`
          SELECT kd.id, kd.canonical_question, kd.knowledge_type, kd.direct_answer, kd.approved_at
          FROM knowledge_documents kd
          WHERE kd.status = 'approved'
            AND kd.visibility IN ('public_knowledge', 'public_guide')
            AND kd.direct_answer IS NOT NULL
            AND (${predicates})
          ORDER BY kd.approved_at DESC
          LIMIT 60
        `).bind(...binds).all<ApprovedKnowledgeRow>()).results;
        knowledgeDocs = rankByRelevance(knowledgeDocs, searchTerms, (doc) => [doc.canonical_question, doc.direct_answer ?? ""], 3);
      } catch {
        knowledgeDocs = [];
      }
    }

    // If asking about recent model releases, also pull latest tracked 2026 models from the Engram catalogue
    let recentModels: RecentModelRow[] = [];
    if (isRecencyQuery && asksAboutModels) {
      try {
        const allModels = (await db.prepare(`
          SELECT id, display_name, model_family, total_params_b, active_params_b,
                 quant_format, weight_size_gib, is_moe, recommended_engine_slug, updated_at
          FROM model_variants
          WHERE LOWER(COALESCE(quant_format, '')) <> 'candidate'
            AND COALESCE(weight_size_gib, 0) > 0
          ORDER BY updated_at DESC, total_params_b DESC
          LIMIT 60
        `).all<RecentModelRow>()).results;
        const modern = allModels.filter((m) =>
          /nemochonk|muse-glimmer-1\.5|deepseek-v4\.1|glm-5\.3|glm-5\.1|hy4-flash|qwen 3\.8|qwen 4|qwen 3\.6|gemma 4|kimi k2\.5|minimax m2\.7|mimo-v2|ltx-2\.3|wan 2\.2|omnivoice|z-image-turbo|glm-ocr/i.test(`${m.display_name} ${m.model_family}`),
        );
        const dedupFamily = new Set<string>();
        for (const m of (modern.length ? modern : allModels)) {
          const famKey = `${m.model_family}`.toLowerCase();
          if (dedupFamily.has(famKey)) continue;
          dedupFamily.add(famKey);
          recentModels.push(m);
          if (recentModels.length >= 6) break;
        }
      } catch {
        recentModels = [];
      }
    }

    // Download Pulse: dated public Hugging Face downloads + GitHub engine stars.
    // Answered deterministically with exact snapshot counts and /changelog links.
    let pulseRows: DownloadPulseRow[] = [];
    let pulseSnapshotDate = "";
    const pulseSelected: DownloadPulseRow[] = [];
    if (isDownloadPulseQuery) {
      try {
        const latest = await db.prepare(
          "SELECT MAX(snapshot_date) AS d FROM download_pulse_snapshots",
        ).first<{ d: string | null }>();
        if (latest?.d) {
          pulseSnapshotDate = latest.d;
          pulseRows = (await db.prepare(`
            SELECT snapshot_date, source, rank, item_id, display_name, category,
                   metric_label, metric_value, delta_7d, url, notes
            FROM download_pulse_snapshots
            WHERE snapshot_date = ?
            ORDER BY source ASC, rank ASC
            LIMIT 60
          `).bind(pulseSnapshotDate).all<DownloadPulseRow>()).results;
        }
      } catch {
        pulseRows = [];
      }
      const perSource = new Map<string, number>();
      for (const row of pulseRows) {
        const count = perSource.get(row.source) ?? 0;
        if (count >= 5) continue;
        perSource.set(row.source, count + 1);
        pulseSelected.push(row);
      }
    }

    const bestScore = (rows: Array<[string, string]>) => Math.max(0, ...rows.map(([title, body]) => relevance(searchTerms, title, body)));
    const guideScore = bestScore(knowledgeDocs.map((doc) => [doc.canonical_question, doc.direct_answer ?? ""]));
    const storyScore = bestScore(stories.map((story) => [story.title, story.summary ?? ""]));
    // A guide that matches far less well than the news is not an answer to this question.
    if (guideScore * 2 <= storyScore) knowledgeDocs = [];

    const matchCount = technical.length + stories.length + knowledgeDocs.length + recentModels.length + pulseSelected.length;
    if (matchCount === 0) return null;

    const sections: string[] = [];
    const keyPoints: string[] = [];
    const citations: PublicCitation[] = [];
    const dates: string[] = [];

    if (pulseSelected.length > 0) {
      const snapshotIso = validIsoDate(pulseSnapshotDate);
      if (snapshotIso) dates.push(snapshotIso);
      const sourceLabels: Record<string, string> = {
        huggingface_all: "Hugging Face most downloaded models (30-day public downloads)",
        huggingface_gguf: "Top local GGUF models (30-day public downloads)",
        github_engines: "GitHub local-AI engines & runtimes (public stars)",
      };
      sections.push(`Download Pulse (snapshot ${pulseSnapshotDate || "latest"}, dated ${shortDate(snapshotIso) || "unknown"}):`);
      let currentSource = "";
      for (const row of pulseSelected) {
        if (row.source !== currentSource) {
          currentSource = row.source;
          sections.push(`${sourceLabels[row.source] ?? row.source}:`);
        }
        const rowIso = validIsoDate(row.snapshot_date);
        if (rowIso) dates.push(rowIso);
        const metricValue = Number(row.metric_value ?? 0);
        const formattedMetric = metricValue.toLocaleString("en-GB");
        const rawMetric = String(metricValue);
        const displayMetric = formattedMetric === rawMetric ? formattedMetric : `${formattedMetric} (${rawMetric})`;
        const unit = row.source === "github_engines"
          ? `${displayMetric} stars`
          : `${displayMetric} downloads`;
        const delta = row.delta_7d !== null && row.delta_7d !== undefined
          ? ` (${row.delta_7d > 0 ? "+" : ""}${Number(row.delta_7d).toLocaleString("en-GB")} 7d)`
          : "";
        const line = `• #${row.rank} ${row.display_name} — ${unit}${delta}${row.url ? ` · ${row.url}` : ""}`;
        sections.push(line);
        keyPoints.push(`${row.display_name}: ${unit}`);
        citations.push({
          sourceId: `download_pulse:${row.source}:${row.item_id}`,
          claimId: `download_pulse:${row.source}:${row.item_id}`,
          sourceName: `Download Pulse — ${row.display_name}`,
          sourceUrl: safeUrl(row.url) ?? "https://thetracemanifest.com/changelog",
          sourceClassification: sourceLabels[row.source] ?? "TRACE Download Pulse Snapshot",
          observedAt: rowIso ?? undefined,
          publishedAt: rowIso ?? undefined,
        });
      }
      sections.push("Full rolling Download Pulse charts and history: https://thetracemanifest.com/changelog");
      keyPoints.push("Full Download Pulse charts: /changelog");
      citations.push({
        sourceId: "download_pulse:changelog",
        claimId: "download_pulse:changelog",
        sourceName: "TRACE Download Pulse (/changelog)",
        sourceUrl: "https://thetracemanifest.com/changelog",
        sourceClassification: "TRACE Download Pulse Snapshot",
        observedAt: snapshotIso ?? undefined,
        publishedAt: snapshotIso ?? undefined,
      });
    }

    const addGuides = () => {
      if (knowledgeDocs.length === 0) return;
      sections.push("\nApproved TRACE Knowledge Base guides:");
      for (const doc of knowledgeDocs) {
        const iso = validIsoDate(doc.approved_at);
        if (iso) dates.push(iso);
        const answerSnippet = cleanSnippet(knowledgePlainText(doc.direct_answer), 240);
        sections.push(`• ${doc.canonical_question} — ${answerSnippet}`);
        keyPoints.push(doc.canonical_question);
        citations.push({
          sourceId: `knowledge:${doc.id}`,
          claimId: `knowledge:${doc.id}`,
          sourceName: doc.canonical_question,
          sourceUrl: `https://thetracemanifest.com/knowledge/doc/${encodeURIComponent(doc.id)}`,
          sourceClassification: `TRACE Knowledge Base (${doc.knowledge_type.replaceAll("_", " ")})`,
          observedAt: iso ?? undefined,
          publishedAt: iso ?? undefined,
        });
      }
    };
    // A "how" or "what is" question is answered by a guide first, news second.
    const addTechnical = () => {
      if (!technical.length) return;
      sections.push(`${sections.length ? "\n" : ""}From the TRACE technical library:`);
      for (const record of technical) {
        const iso = validIsoDate(record.publishedAt);
        if (iso) dates.push(iso);
        const line = `[${shortDate(iso)}] ${record.title}`;
        sections.push(`• ${line} — ${cleanSnippet(record.summary, 260)}`);
        keyPoints.push(line);
        citations.push({
          sourceId: `technical:${record.id}`,
          claimId: `technical:${record.id}`,
          sourceName: record.title,
          sourceUrl: safeUrl(record.url) ?? `https://thetracemanifest.com/library/${record.id}`,
          sourceClassification: `TRACE Technical Library · ${RECORD_LABELS[record.record]}`,
          observedAt: iso ?? undefined,
          publishedAt: iso ?? undefined,
        });
      }
    };
    if (technicalFirst) {
      addTechnical();
      sections.push("More records and older versions: https://thetracemanifest.com/library");
    }
    const guidesFirst = !isRecencyQuery && guideScore >= storyScore && /^(?:how|what|why|when|which|should|can|do|does|is|are)\b/.test(lower);
    if (guidesFirst) addGuides();

    stories = stories.map((story) => ({ ...story, title: publicText(story.title), summary: publicText(story.summary) }));
    if (stories.length > 0) {
      sections.push(
        isRecencyQuery
          ? `Latest published TRACE coverage (${stories.length} recent ${stories.length === 1 ? "story" : "stories"}):`
          : `Published TRACE stories matching your query (${stories.length}):`,
      );
      for (const story of stories.slice(0, 6)) {
        const dt = shortDate(story.published_at ?? story.created_at);
        const iso = validIsoDate(story.published_at ?? story.created_at);
        if (iso) dates.push(iso);
        const snippet = cleanSnippet(story.summary, 180);
        const line = `• ${dt ? `[${dt}] ` : ""}${story.title}${snippet ? ` — ${snippet}` : ""}`;
        sections.push(line);
        keyPoints.push(`${dt ? `[${dt}] ` : ""}${story.title}`);
        citations.push({
          sourceId: `story:${story.id}`,
          claimId: `story:${story.id}`,
          sourceName: story.title,
          sourceUrl: safeUrl(story.canonical_url) ?? `https://thetracemanifest.com/stories/${encodeURIComponent(String(story.slug || story.id))}`,
          sourceClassification: story.topic
            ? `Published TRACE Story · ${story.topic}`
            : "Published TRACE Story",
          observedAt: iso ?? undefined,
          publishedAt: iso ?? undefined,
        });
      }
    }

    if (recentModels.length > 0) {
      sections.push("\nRecently tracked models in the TRACE Open-Weight Catalogue:");
      for (const m of recentModels) {
        const iso = validIsoDate(m.updated_at);
        if (iso) dates.push(iso);
        const moeTag = m.is_moe && m.active_params_b ? ` (${m.total_params_b}B total / ${m.active_params_b}B active MoE)` : m.total_params_b ? ` (${m.total_params_b}B)` : "";
        const line = `• ${m.display_name}${moeTag} — ${m.quant_format}, ~${Number(m.weight_size_gib ?? 0).toFixed(1)} GiB${m.recommended_engine_slug ? `, engine: ${m.recommended_engine_slug}` : ""}`;
        sections.push(line);
        keyPoints.push(`${m.display_name} (${m.quant_format}, ~${Number(m.weight_size_gib ?? 0).toFixed(1)} GiB)`);
        citations.push({
          sourceId: `engram:model_variants:${m.id}`,
          claimId: `engram:model_variants:${m.id}`,
          sourceName: `Model Catalogue: ${m.display_name}`,
          sourceUrl: "https://thetracemanifest.com/models",
          sourceClassification: "TRACE Open-Weight Model Catalogue",
          observedAt: iso ?? undefined,
          publishedAt: iso ?? undefined,
        });
      }
    }

    if (!technicalFirst) addTechnical();
    if (!guidesFirst) addGuides();

    dates.sort();
    const freshest = dates.at(-1) ?? new Date().toISOString();
    const answer = sections.join("\n");
    const boundedAnswer = answer.length <= 4000 ? answer : `${answer.slice(0, 3997)}...`;

    return {
      mode: "deterministic_desk",
      matchCount,
      answer: boundedAnswer,
      evidenceMode: "knowledge",
      conclusionMode: "supported",
      directAnswer: boundedAnswer,
      lean: null,
      whyLean: "Grounded directly in published TRACE stories, catalogue entries, approved guides, and dated Download Pulse snapshots.",
      positions: [],
      sourceSummaries: citations.map((c) => ({
        sourceId: c.sourceId,
        sourceName: c.sourceName,
        sourceRole: "published_desk",
        summary: c.sourceClassification,
        materialClaims: [c.sourceName],
        caveats: [],
        publishedAt: c.publishedAt ?? null,
        retrievedAt: c.observedAt ?? null,
      })),
      keyPoints: keyPoints.slice(0, 8),
      claims: citations.slice(0, 10).map((c) => ({
        text: c.sourceName,
        evidenceSourceIds: [c.sourceId],
        evidenceClaimIds: c.claimId ? [c.claimId] : [],
        claimId: c.claimId ?? c.sourceId,
        statement: c.sourceName,
        relationship: "supports",
        citationAssertionIds: [],
      })),
      citations,
      confidence: stories.length >= 2 || recentModels.length >= 2 || pulseSelected.length >= 2 ? "medium" : "low",
      confidenceScore: null,
      confidenceReasons: [
        `Retrieved ${stories.length} published TRACE ${stories.length === 1 ? "story" : "stories"}, ${recentModels.length} catalogue models, ${knowledgeDocs.length} approved guides, and ${pulseSelected.length} Download Pulse entries.`,
      ],
      limitations: [
        "Results reflect published TRACE desk coverage, the tracked Open-Weight Model Catalogue and dated Download Pulse snapshots.",
        ...(pulseSelected.length > 0 ? [`Download Pulse counts are dated public Hugging Face / GitHub telemetry from snapshot ${pulseSnapshotDate}.`] : []),
      ],
      unresolvedQuestions: [],
      freshestEvidenceAt: freshest,
      freshestObservedAt: freshest,
      hasMaterialDisagreement: false,
      disagreements: [],
      caveats: ["Answered directly from published TRACE desk records, catalogue entries, and dated Download Pulse snapshots."],
      whatCouldChange: "Newly published stories, model catalogue entries, or the next Download Pulse snapshot will update this answer.",
      nonAnswer: false,
    };
  } catch {
    return null;
  }
}
