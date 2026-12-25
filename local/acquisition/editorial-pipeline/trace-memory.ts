/**
 * What TRACE has already published: approved guides and past stories. Stage 1
 * hands the closest few to the analyst so a new story is read against earlier
 * coverage. Read-only; matching is deterministic word overlap, weighted so a
 * rare shared name counts for far more than a common word.
 */
import type { EngramBriefingRow } from "./types.ts";

export interface MemoryRow {
  kind: "story" | "guide" | "tech";
  id: string;
  title: string;
  body: string;
  date: string;
  url: string | null;
}

export const MEMORY_QUERY = `SELECT 'story' AS kind, CAST(id AS TEXT) AS id, title, summary AS body, date(published_at) AS date, canonical_url AS url
    FROM story_clusters
   WHERE publication_status = 'published' AND is_published = 1 AND slug IS NOT NULL
  UNION ALL
  SELECT 'guide', id, canonical_question, substr(direct_answer, 1, 700), date(approved_at), NULL
    FROM knowledge_documents
   WHERE status = 'approved' AND visibility IN ('public_knowledge', 'public_guide')`;

/** Read separately so a site without the library still supplies stories and guides. */
export const TECHNICAL_MEMORY_QUERY = `SELECT 'tech' AS kind, CAST(id AS TEXT) AS id, title, summary AS body, date(published_at) AS date, url
    FROM technical_records WHERE state = 'live' AND superseded_by IS NULL ORDER BY published_at DESC LIMIT 1500`;

const COMMON = new Set(("about after again against also been being between could does first from have how into just more most "
  + "new now off only over says should some than that the their them then there these they this through today use used using "
  + "very what when where which while who will with would your and are for can its not one two all any has was were may "
  + "model models release released releases report reported reports community announces announced introduces article discusses "
  + "news show paper study research").split(" "));

function words(text: string): Set<string> {
  const out = new Set<string>();
  for (const match of String(text ?? "").toLowerCase().matchAll(/[a-z0-9][a-z0-9.+-]*/g)) {
    const word = match[0].replace(/[.+-]+$/, "").replace(/([a-z]{3,})s$/, "$1");
    if (word.length >= 3 && !COMMON.has(word)) out.add(word);
  }
  return out;
}

export function validMemoryRows(rows: unknown): MemoryRow[] {
  return (Array.isArray(rows) ? rows : []).filter((row): row is MemoryRow =>
    Boolean(row) && (row.kind === "story" || row.kind === "guide" || row.kind === "tech") && typeof row.id === "string" && typeof row.title === "string");
}

export function recallTraceMemory(
  memory: readonly MemoryRow[],
  story: { headline: string; text: string; excludeId?: string; excludeUrl?: string },
  limits: { stories?: number; guides?: number; tech?: number } = {},
): EngramBriefingRow[] {
  const titles = memory.map((row) => words(row.title));
  const frequency = new Map<string, number>();
  for (const title of titles) for (const word of title) frequency.set(word, (frequency.get(word) ?? 0) + 1);
  const headline = words(story.headline);
  const opening = words(story.text.slice(0, 2_000));
  const scored = memory.map((row, index) => {
    let score = 0;
    let shared = 0;
    let named = false;
    for (const word of titles[index]) {
      const weight = Math.log((memory.length + 1) / (frequency.get(word) ?? 1));
      if (headline.has(word)) { score += weight; shared += 1; named ||= weight >= 2.5; }
      else if (opening.has(word)) { score += weight / 2; shared += 1; }
    }
    return { row, score, shared, named };
  }).filter(({ row, score, shared, named }) => named && shared >= 2 && score >= 6
    && !(row.kind !== "guide" && ((row.kind === "story" && row.id === story.excludeId) || (row.url && row.url === story.excludeUrl))));
  scored.sort((a, b) => b.score - a.score || (b.row.date ?? "").localeCompare(a.row.date ?? ""));
  const take = (kind: MemoryRow["kind"], count: number) => scored.filter((item) => item.row.kind === kind).slice(0, count);
  return [...take("story", limits.stories ?? 5), ...take("guide", limits.guides ?? 2), ...take("tech", limits.tech ?? 3)].map(({ row }) => ({
    row_id: `ENGRAM-${row.kind === "story" ? "STORY" : row.kind === "tech" ? "TECH" : "GUIDE"}-${row.id}`,
    table: row.kind === "story" ? "story_clusters" as const : row.kind === "tech" ? "technical_records" as const : "knowledge_documents" as const,
    date: row.date ?? "",
    source: row.kind !== "guide" ? (row.url ?? "TRACE published story") : "TRACE approved guide",
    verbatim_text: `${row.title}. ${String(row.body ?? "").replace(/\\n/g, " ").replace(/\s+/g, " ").trim().slice(0, 500)}`,
    relevance_hint: row.kind === "story" ? "earlier_trace_coverage" : row.kind === "tech" ? "technical_record" : "trace_guide",
  }));
}
