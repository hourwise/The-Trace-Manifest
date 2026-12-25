/**
 * Dossier references — story page.
 *
 * The stored dossier (`full_assessment_md`) is model output and untrusted: it
 * is never injected as HTML. extractReferences finds the reference tokens the
 * dossier actually uses, resolveReferences looks them up in the Engram
 * catalogue with parameterised, batched SQL, and renderDossier returns plain
 * segments that the page renders with Astro's normal escaping.
 *
 * Reference forms that really occur in dossiers:
 *   - `[S1]`, `[E2]`                        bracketed story/evidence refs
 *   - `[ENGRAM-MOD-<id>]`                   bracketed Engram records
 *   - `` `ENGRAM-HW-<slug>` ``              the same records as inline code
 */

/** Resolve at most this many distinct references per dossier. */
export const MAX_DOSSIER_REFERENCES = 60;

/** Stay well under D1's 100-bound-parameter limit for one IN clause. */
const QUERY_BATCH_SIZE = 50;

const TOKEN = "(?:[SE]\\d+|ENGRAM-[A-Za-z]+(?:-[A-Za-z0-9-]+)+)";
const ENGRAM_TOKEN = "ENGRAM-[A-Za-z]+(?:-[A-Za-z0-9-]+)+";
/** Bracket form keeps the literal [ and ] as text; only the token becomes a reference. */
const BRACKET_REFERENCE_SOURCE = `\\[(${TOKEN})\\]`;
/** Inline-code form keeps the literal backticks as text around the reference. */
const CODE_REFERENCE_SOURCE = `\`(${ENGRAM_TOKEN})\``;

export interface ResolvedReference {
  /** The token exactly as the dossier wrote it, e.g. "S1" or "ENGRAM-HW-rtx-4060-ti-16gb". */
  token: string;
  resolved: boolean;
  /** Plain-English record type shown in the References list (never a table name). */
  typeLabel: string;
  /** Display name of the record, or the token itself when unresolved. */
  label: string;
  /** Safe link: external https URL or a site path ("/hardware", "/models"), else null. */
  url: string | null;
  /** Day stamp (YYYY-MM-DD) of the record when known. */
  date: string | null;
}

export type DossierInlineSegment =
  | { kind: "text"; text: string }
  | { kind: "bold"; text: string }
  | { kind: "reference"; token: string; resolved: boolean };

export interface DossierBlock {
  kind: "heading" | "paragraph";
  /** Heading level 1–6; 0 for paragraphs. */
  level: number;
  segments: DossierInlineSegment[];
}

/** The subset of the story row needed to resolve S1. */
export interface DossierStoryInput {
  id: number;
  primarySourceUrl: string | null;
  publishedAt?: string | null;
}

const UNRESOLVED_TYPE = "Internal research note, not publicly available";

function unresolvedReference(token: string): ResolvedReference {
  return { token, resolved: false, typeLabel: UNRESOLVED_TYPE, label: token, url: null, date: null };
}

/** Reference ids are opaque catalogue keys; keep them strictly path/query safe. */
function safeRecordId(value: string): string | null {
  return /^[a-z0-9][a-z0-9._-]*$/.test(value) && !value.includes("--") && value.length <= 120 ? value : null;
}

/** External http(s) URL without credentials, matching the site-wide safePublicUrl rule. */
function safePublicUrl(value: unknown): string | null {
  if (typeof value !== "string" || !value) return null;
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password
      ? url.href
      : null;
  } catch {
    return null;
  }
}

/** Engram engine repos are linked only when they are plain https URLs. */
function safeHttpsUrl(value: unknown): string | null {
  if (typeof value !== "string" || !value.startsWith("https://")) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

/** "owner/repo" only; anything else gets no Hugging Face link. */
function huggingFaceUrl(hfRepo: unknown): string | null {
  if (typeof hfRepo !== "string" || !/^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)+$/.test(hfRepo)) return null;
  return `https://huggingface.co/${hfRepo}`;
}

function dayStamp(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const match = /^\d{4}-\d{2}-\d{2}/.exec(value);
  return match ? match[0] : null;
}

function chunk<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
}

/**
 * Distinct reference tokens in order of first appearance. Both the bracketed
 * and the inline-code Engram forms occur in real dossiers, so both are found.
 */
export function extractReferences(md: string): string[] {
  const found: Array<{ index: number; token: string }> = [];
  for (const re of [new RegExp(BRACKET_REFERENCE_SOURCE, "g"), new RegExp(CODE_REFERENCE_SOURCE, "g")]) {
    let match: RegExpExecArray | null;
    while ((match = re.exec(md)) !== null) found.push({ index: match.index, token: match[1] });
  }
  const seen = new Set<string>();
  return found
    .sort((a, b) => a.index - b.index)
    .map((entry) => entry.token)
    .filter((token) => (seen.has(token) ? false : (seen.add(token), true)));
}

/**
 * Resolve references against the Engram tables. Missing tables or failed
 * queries leave every reference unresolved instead of throwing, so the story
 * page still renders. S2 and up are never resolved: their mapping is not
 * certain, and inventing a link is not allowed.
 */
export async function resolveReferences(
  db: D1Database,
  story: DossierStoryInput,
  refs: readonly string[],
): Promise<Map<string, ResolvedReference>> {
  const unique = [...new Set(refs)];
  const entries = new Map<string, ResolvedReference>(unique.map((token) => [token, unresolvedReference(token)]));
  const budget = unique.slice(0, MAX_DOSSIER_REFERENCES);

  const modelIds: string[] = [];
  const engineSlugs: string[] = [];
  const hardwareSlugs: string[] = [];
  const compatIds: string[] = [];
  const storyIds: number[] = [];
  const guideIds: string[] = [];
  const technicalIds: number[] = [];
  for (const token of budget) {
    if (token === "S1") {
      const url = safePublicUrl(story.primarySourceUrl);
      if (url) {
        entries.set(token, {
          token, resolved: true, typeLabel: "Story source (primary)",
          label: url, url, date: null,
        });
      }
      continue;
    }
    const suffix = token.startsWith("ENGRAM-") ? token.slice("ENGRAM-".length) : null;
    if (suffix === null) continue;
    const dash = suffix.indexOf("-");
    if (dash <= 0 || dash === suffix.length - 1) continue;
    const recordId = safeRecordId(suffix.slice(dash + 1));
    if (recordId === null) continue;
    switch (suffix.slice(0, dash)) {
      case "MOD": modelIds.push(recordId); break;
      case "ENG": engineSlugs.push(recordId); break;
      case "HW": hardwareSlugs.push(recordId); break;
      case "COMPAT": compatIds.push(recordId); break;
      case "STORY": if (/^\d{1,9}$/.test(recordId)) storyIds.push(Number(recordId)); break;
      case "GUIDE": guideIds.push(recordId); break;
      case "TECH": if (/^\d{1,9}$/.test(recordId)) technicalIds.push(Number(recordId)); break;
      // Any other Engram id stays unresolved.
    }
  }

  // Each block catches on its own: a missing table only leaves that kind unresolved.
  try {
    for (const ids of chunk(modelIds, QUERY_BATCH_SIZE)) {
      const result = await db.prepare(
        `SELECT id, display_name, hf_repo, updated_at FROM model_variants WHERE id IN (${ids.map(() => "?").join(",")})`,
      ).bind(...ids).all<{ id: string; display_name: string; hf_repo: string | null; updated_at: string | null }>();
      for (const row of result.results) {
        entries.set(`ENGRAM-MOD-${row.id}`, {
          token: `ENGRAM-MOD-${row.id}`, resolved: true, typeLabel: "Model record",
          label: row.display_name, url: huggingFaceUrl(row.hf_repo) ?? "/models", date: dayStamp(row.updated_at),
        });
      }
    }
  } catch { /* missing or unreadable table — stay unresolved */ }

  try {
    for (const slugs of chunk(engineSlugs, QUERY_BATCH_SIZE)) {
      const result = await db.prepare(
        `SELECT slug, name, repo_url, updated_at FROM inference_engines WHERE slug IN (${slugs.map(() => "?").join(",")})`,
      ).bind(...slugs).all<{ slug: string; name: string; repo_url: string | null; updated_at: string | null }>();
      for (const row of result.results) {
        entries.set(`ENGRAM-ENG-${row.slug}`, {
          token: `ENGRAM-ENG-${row.slug}`, resolved: true, typeLabel: "Inference engine record",
          label: row.name, url: safeHttpsUrl(row.repo_url), date: dayStamp(row.updated_at),
        });
      }
    }
  } catch { /* missing or unreadable table — stay unresolved */ }

  try {
    for (const slugs of chunk(hardwareSlugs, QUERY_BATCH_SIZE)) {
      const result = await db.prepare(
        `SELECT slug, name, updated_at FROM hardware_profiles WHERE slug IN (${slugs.map(() => "?").join(",")})`,
      ).bind(...slugs).all<{ slug: string; name: string; updated_at: string | null }>();
      for (const row of result.results) {
        entries.set(`ENGRAM-HW-${row.slug}`, {
          token: `ENGRAM-HW-${row.slug}`, resolved: true, typeLabel: "Hardware record",
          label: row.name, url: "/hardware", date: dayStamp(row.updated_at),
        });
      }
    }
  } catch { /* missing or unreadable table — stay unresolved */ }

  try {
    for (const ids of chunk(compatIds, QUERY_BATCH_SIZE)) {
      const result = await db.prepare(
        `SELECT c.id, c.hardware_arch, c.status, c.engine_slug, c.updated_at, e.name AS engine_name
         FROM engine_hardware_compatibility c
         LEFT JOIN inference_engines e ON e.slug = c.engine_slug
         WHERE c.id IN (${ids.map(() => "?").join(",")})`,
      ).bind(...ids).all<{
        id: string; hardware_arch: string; status: string; engine_slug: string;
        updated_at: string | null; engine_name: string | null;
      }>();
      for (const row of result.results) {
        entries.set(`ENGRAM-COMPAT-${row.id}`, {
          token: `ENGRAM-COMPAT-${row.id}`, resolved: true, typeLabel: "Hardware compatibility record",
          label: `${row.engine_name ?? row.engine_slug} on ${row.hardware_arch} — ${row.status.replace(/_/g, " ")}`,
          url: "/hardware", date: dayStamp(row.updated_at),
        });
      }
    }
  } catch { /* missing or unreadable table — stay unresolved */ }

  try {
    for (const ids of chunk(storyIds, QUERY_BATCH_SIZE)) {
      const result = await db.prepare(
        `SELECT id, title, slug, published_at FROM story_clusters
         WHERE publication_status = 'published' AND slug IS NOT NULL AND id IN (${ids.map(() => "?").join(",")})`,
      ).bind(...ids).all<{ id: number; title: string; slug: string; published_at: string | null }>();
      for (const row of result.results) {
        entries.set(`ENGRAM-STORY-${row.id}`, {
          token: `ENGRAM-STORY-${row.id}`, resolved: true, typeLabel: "Earlier TRACE story",
          label: row.title, url: `/stories/${encodeURIComponent(row.slug)}`, date: dayStamp(row.published_at),
        });
      }
    }
  } catch { /* missing or unreadable table — stay unresolved */ }

  try {
    for (const ids of chunk(guideIds, QUERY_BATCH_SIZE)) {
      const result = await db.prepare(
        `SELECT id, canonical_question, approved_at FROM knowledge_documents
         WHERE status = 'approved' AND visibility IN ('public_knowledge', 'public_guide') AND id IN (${ids.map(() => "?").join(",")})`,
      ).bind(...ids).all<{ id: string; canonical_question: string; approved_at: string | null }>();
      for (const row of result.results) {
        entries.set(`ENGRAM-GUIDE-${row.id}`, {
          token: `ENGRAM-GUIDE-${row.id}`, resolved: true, typeLabel: "TRACE guide",
          label: row.canonical_question, url: `/knowledge/doc/${encodeURIComponent(row.id)}`, date: dayStamp(row.approved_at),
        });
      }
    }
  } catch { /* missing or unreadable table — stay unresolved */ }

  try {
    for (const ids of chunk(technicalIds, QUERY_BATCH_SIZE)) {
      const result = await db.prepare(
        `SELECT id, title, published_at FROM technical_records WHERE state = 'live' AND id IN (${ids.map(() => "?").join(",")})`,
      ).bind(...ids).all<{ id: number; title: string; published_at: string }>();
      for (const row of result.results) {
        entries.set(`ENGRAM-TECH-${row.id}`, {
          token: `ENGRAM-TECH-${row.id}`, resolved: true, typeLabel: "Technical library record",
          label: row.title, url: `/library/${row.id}`, date: dayStamp(row.published_at),
        });
      }
    }
  } catch { /* missing or unreadable table — stay unresolved */ }

  return entries;
}

/**
 * Split the dossier into safe segments: text, bold, and reference markers —
 * never an HTML string. The original wording is preserved exactly: bracket
 * and backtick delimiters stay as literal text so that rejoining every
 * segment reproduces the dossier (apart from heading `#` and `**` markers,
 * which are what make headings and bold visible on the page).
 */
export function renderDossier(md: string, resolved: ReadonlyMap<string, ResolvedReference>): DossierBlock[] {
  const blocks: DossierBlock[] = [];
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length === 0) return;
    blocks.push({ kind: "paragraph", level: 0, segments: inlineSegments(paragraph.join("\n"), resolved) });
    paragraph = [];
  };
  for (const line of md.replace(/\r\n?/g, "\n").trim().split("\n")) {
    const heading = /^(#{1,6})\s+(.+?)\s*$/.exec(line);
    if (heading) {
      flush();
      blocks.push({ kind: "heading", level: heading[1].length, segments: inlineSegments(heading[2], resolved) });
    } else if (line.trim() === "") {
      flush();
    } else {
      paragraph.push(line);
    }
  }
  flush();
  return blocks;
}

function inlineSegments(text: string, resolved: ReadonlyMap<string, ResolvedReference>): DossierInlineSegment[] {
  const markerRe = new RegExp(`\\[(${TOKEN})\\]|\`(${ENGRAM_TOKEN})\`|\\*\\*(.+?)\\*\\*`, "g");
  const segments: DossierInlineSegment[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;
  const pushText = (value: string) => {
    if (value) segments.push({ kind: "text", text: value });
  };
  while ((match = markerRe.exec(text)) !== null) {
    pushText(text.slice(cursor, match.index));
    if (match[1] !== undefined) {
      pushText("[");
      segments.push({ kind: "reference", token: match[1], resolved: resolved.get(match[1])?.resolved === true });
      pushText("]");
    } else if (match[2] !== undefined) {
      pushText("`");
      segments.push({ kind: "reference", token: match[2], resolved: resolved.get(match[2])?.resolved === true });
      pushText("`");
    } else {
      segments.push({ kind: "bold", text: match[3] });
    }
    cursor = match.index + match[0].length;
  }
  pushText(text.slice(cursor));
  return segments;
}
