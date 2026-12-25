/**
 * Publication copy gate and public correction ledger guard for published stories.
 *
 * Public stories may not be changed silently: every meaningful change to a
 * published row must be paired with a public `corrections` row in the same D1
 * batch, before the UPDATE, guarded by the old value still being in the row.
 */

export const EDITORIAL_CORRECTION_BY = "TRACE Editorial Desk";
export const EVIDENCE_POLICY_CORRECTION_BY = "TRACE evidence policy v2";

/** One public name is stored in `corrections.corrected_by`; never an email. */
export function sanitizeCorrectionBy(value: string | null | undefined): string {
  return value === EVIDENCE_POLICY_CORRECTION_BY || value === EDITORIAL_CORRECTION_BY
    ? value
    : EDITORIAL_CORRECTION_BY;
}

/** Pipeline and extraction phrases that must never reach public story copy. */
export const PIPELINE_PHRASES = [
  "Unclustered Items",
  "placeholder",
  "as an AI",
  "the source text",
  "the provided",
  "[S1]",
  "ENGRAM-",
  "not provided in the source",
] as const;

export const CORRECTION_TYPES = [
  "factual_error",
  "rating_change",
  "licence_correction",
  "pricing_correction",
  "benchmark_correction",
  "supersession",
  "deprecation",
  "methodology_update",
  "other",
] as const;

export type CorrectionType = typeof CORRECTION_TYPES[number];

const ALLOWED_CORRECTION_TYPES: ReadonlySet<string> = new Set(CORRECTION_TYPES);

const DANGLING_SENTENCE_WORDS = new Set([
  "a", "an", "the", "and", "or", "but", "nor", "so", "yet", "with", "without",
  "for", "to", "of", "in", "on", "at", "by", "from", "into", "onto", "over",
  "under", "between", "through", "during", "before", "after", "above", "below",
  "about", "against", "as", "than", "that", "which", "who", "whom", "whose",
  "where", "when", "while", "if", "because", "although", "though", "unless",
  "until", "since", "is", "are", "was", "were", "be", "been", "being", "has",
  "have", "had", "will", "would", "shall", "should", "can", "could", "may",
  "might", "must", "do", "does", "did", "its", "their", "his", "her", "our",
  "your", "my", "this", "these", "those",
]);

export type PublicationIssueField = "title" | "summary" | "source";
export type PublicationIssueSeverity = "critical" | "high" | "medium";

export interface PublicationGateIssue {
  field: PublicationIssueField;
  code: string;
  message: string;
  severity: PublicationIssueSeverity;
}

export interface PublicationGateResult {
  ok: boolean;
  errors: string[];
  issues: PublicationGateIssue[];
}

export interface PublicationCopyInput {
  title: string | null | undefined;
  summary: string | null | undefined;
  sourceUrl?: string | null;
  canonicalUrl?: string | null;
  canonical_url?: string | null;
  source_url?: string | null;
  /** Body fields are deliberately ignored by the copy gate. */
  editorialAnalysis?: string | null;
  whyItMatters?: string | null;
  fullAssessmentMd?: string | null;
  body?: string | null;
}

export function isPublicSourceUrl(value: string | null | undefined): boolean {
  const raw = String(value ?? "").trim();
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    return (parsed.protocol === "https:" || parsed.protocol === "http:")
      && Boolean(parsed.hostname) && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

function hasMarkdownFence(text: string): boolean {
  return text.includes("```") || /(?:^|\n)\s*~~~/.test(text);
}

function isAllCaps(text: string): boolean {
  const letters = text.replace(/[^A-Za-z]/g, "");
  return letters.length >= 2 && letters === letters.toUpperCase();
}

function endsMidWord(text: string): boolean {
  // A trailing separator is the visible signature of a hard character cut.
  return /[A-Za-z0-9][-_/]$/.test(text.trim());
}

function hasUnfinishedEnding(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (/[,;:\u2013\u2014\/]$/.test(trimmed) || trimmed.endsWith("...")) return true;
  const lastWord = trimmed.match(/([A-Za-z']+)$/)?.[1]?.toLowerCase() ?? "";
  if (lastWord && DANGLING_SENTENCE_WORDS.has(lastWord)) return true;
  // Unclosed brackets or quotes are also unfinished copy.
  const pairs: Array<[string, string]> = [["(", ")"], ["[", "]"], ["{", "}"]];
  for (const [open, close] of pairs) {
    const opens = trimmed.split(open).length - 1;
    const closes = trimmed.split(close).length - 1;
    if (opens > closes) return true;
  }
  return false;
}

function checkCopyField(
  field: "title" | "summary",
  raw: string,
  issues: PublicationGateIssue[],
): void {
  const label = field === "title" ? "Title" : "Summary";
  const text = raw.trim();
  if (!text) {
    issues.push({
      field, code: `${field}_empty`, severity: "critical",
      message: `${label} is empty.`,
    });
    return;
  }
  if (field === "title") {
    if (text.length > 140) {
      issues.push({
        field, code: "title_too_long", severity: "high",
        message: `Title is ${text.length} characters; public titles must be 140 characters or fewer.`,
      });
    }
    if (isAllCaps(text)) {
      issues.push({
        field, code: "title_all_caps", severity: "high",
        message: "Title is written in all capitals.",
      });
    }
    if (endsMidWord(text)) {
      issues.push({
        field, code: "title_mid_word", severity: "high",
        message: "Title ends mid-word (trailing separator).",
      });
    }
  }
  const lower = text.toLowerCase();
  for (const phrase of PIPELINE_PHRASES) {
    if (lower.includes(phrase.toLowerCase())) {
      issues.push({
        field, code: "pipeline_phrase", severity: "high",
        message: `${label} contains pipeline phrase "${phrase}".`,
      });
    }
  }
  if (hasMarkdownFence(text)) {
    issues.push({
      field, code: "markdown_fence", severity: "high",
      message: `${label} contains a markdown code fence.`,
    });
  }
  if (hasUnfinishedEnding(text)) {
    issues.push({
      field, code: "unfinished_sentence", severity: "high",
      message: `${label} ends with an unfinished sentence.`,
    });
  }
}

/**
 * Validate public story copy before publication. Body fields are not checked:
 * a legitimate story about placeholders may mention one in its body.
 */
export function validatePublicationCopy(input: PublicationCopyInput): PublicationGateResult {
  const issues: PublicationGateIssue[] = [];
  const title = String(input.title ?? "");
  const summary = String(input.summary ?? "");
  checkCopyField("title", title, issues);
  checkCopyField("summary", summary, issues);
  const sourceUrl = String(input.sourceUrl ?? input.canonicalUrl ?? input.canonical_url ?? input.source_url ?? "").trim();
  if (!sourceUrl) {
    issues.push({
      field: "source", code: "source_missing", severity: "critical",
      message: "Story has no source URL.",
    });
  } else if (!isPublicSourceUrl(sourceUrl)) {
    issues.push({
      field: "source", code: "source_invalid", severity: "critical",
      message: "Story source URL is not a public HTTP(S) URL.",
    });
  }
  return {
    ok: issues.length === 0,
    errors: issues.map((issue) => issue.message),
    issues,
  };
}

export const validateStoryForPublication = validatePublicationCopy;
export const validatePublicationGate = validatePublicationCopy;

// ============================================================
// Slug generation: new slugs never end mid-word
// ============================================================

export function wordBoundarySlug(headline: string, maxLength = 72): string {
  const normalized = String(headline ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!normalized) return "";
  if (normalized.length <= maxLength) return normalized;
  if (normalized[maxLength] === "-") return normalized.slice(0, maxLength).replace(/-+$/g, "");
  const prefix = normalized.slice(0, maxLength);
  const lastHyphen = prefix.lastIndexOf("-");
  const bounded = lastHyphen > 0 ? prefix.slice(0, lastHyphen) : prefix;
  return bounded.replace(/-+$/g, "");
}

export function buildStorySlug(headline: string, id: number, maxBaseLength = 72): string {
  const base = wordBoundarySlug(headline, maxBaseLength) || "story";
  return `${base}-${id}`;
}

export const makeSlug = buildStorySlug;

// ============================================================
// Published-story correction guard
// ============================================================

export const PUBLISHED_STORY_FIELDS = [
  "title",
  "slug",
  "summary",
  "editorial_analysis",
  "why_it_matters",
  "full_assessment_md",
  "evidence_status",
  "canonical_url",
  "source_class",
] as const;

export type PublishedStoryField = typeof PUBLISHED_STORY_FIELDS[number];

export type PublishedStorySnapshot = {
  id: number;
  publication_status?: string | null;
  is_published?: number | boolean | null;
} & Partial<Record<PublishedStoryField, string | null | undefined>>;

export type PublishedStoryValues = Partial<Record<PublishedStoryField, string | null | undefined>>;

export interface CorrectionOverride {
  field: PublishedStoryField;
  correctionType?: CorrectionType;
  previousStatement?: string;
  updatedStatement?: string;
  previousEvidenceStatus?: string | null;
  updatedEvidenceStatus?: string | null;
  reason?: string;
  evidenceUrl?: string | null;
  impact?: string | null;
  claimId?: number | null;
  /** Explicit corrections record the supplied statement even when status matches. */
  force?: boolean;
}

export interface PublishedStoryGuardOptions {
  correctedBy?: string | null;
  reason?: string;
  correctionOverride?: CorrectionOverride;
}

const FIELD_LABELS: Record<PublishedStoryField, string> = {
  title: "Title",
  slug: "Slug",
  summary: "Summary",
  editorial_analysis: "TRACE analysis",
  why_it_matters: "Why it matters",
  full_assessment_md: "Full assessment",
  evidence_status: "Evidence grade",
  canonical_url: "Source URL",
  source_class: "Source type",
};

function normalizeValue(value: string | null | undefined): string {
  return value == null ? "" : String(value).replace(/\s+/g, " ").trim();
}

export function gradeLabel(status: string | null | undefined): string {
  const words = String(status ?? "").replaceAll("_", " ");
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "(none)";
}

/** Public correction statement text for a changed field value. */
export function formatStoryChangeStatement(field: PublishedStoryField, value: string | null | undefined): string {
  if (field === "evidence_status") return `Evidence grade: ${gradeLabel(value)}.`;
  if (field === "source_class") return `Source type: ${gradeLabel(value)}.`;
  const full = normalizeValue(value);
  // Long bodies are quoted in part: the page itself holds the current text.
  const shown = !full ? "(none)" : full.length > 280 ? `${full.slice(0, 277).replace(/\s+\S*$/, "")}…` : full;
  return `${FIELD_LABELS[field]}: ${shown}`;
}

export function isPublishedStory(row: PublishedStorySnapshot | null | undefined): boolean {
  if (!row) return false;
  return row.publication_status === "published" || Number(row.is_published) === 1;
}

function clearColumnCondition(column: PublishedStoryField, value: string | null | undefined): { sql: string; binds: unknown[] } {
  if (value === null || value === undefined) return { sql: `${column} IS NULL`, binds: [] };
  return { sql: `${column} = ?`, binds: [value] };
}

/**
 * For an already-published row, return one guarded `corrections` INSERT per
 * meaningful public field change followed by the caller's UPDATE statement.
 * For a first publication (or any non-published row) only the UPDATE is
 * returned. Run the returned statements in one `db.batch`.
 */
export function buildPublishedStoryGuardStatements(
  db: D1Database,
  oldStory: PublishedStorySnapshot,
  newValues: PublishedStoryValues,
  updateStatement: D1PreparedStatement,
  options: PublishedStoryGuardOptions = {},
): D1PreparedStatement[] {
  if (!isPublishedStory(oldStory)) return [updateStatement];
  const correctedBy = sanitizeCorrectionBy(options.correctedBy);
  const statements: D1PreparedStatement[] = [];
  for (const field of PUBLISHED_STORY_FIELDS) {
    const hasNewValue = Object.prototype.hasOwnProperty.call(newValues, field) && newValues[field] !== undefined;
    const override = options.correctionOverride?.field === field ? options.correctionOverride : undefined;
    if (!hasNewValue && !override) continue;
    const previous = oldStory[field] ?? null;
    const updated = hasNewValue ? (newValues[field] ?? null) : previous;
    const changed = normalizeValue(previous) !== normalizeValue(updated);
    if (!changed && !override?.force) continue;
    const correctionType: CorrectionType = override?.correctionType && ALLOWED_CORRECTION_TYPES.has(override.correctionType)
      ? override.correctionType
      : field === "evidence_status" ? "rating_change" : "other";
    const reason = override?.reason ?? options.reason ?? "Published story updated.";
    const previousStatement = override?.previousStatement ?? formatStoryChangeStatement(field, previous);
    const updatedStatement = override?.updatedStatement ?? formatStoryChangeStatement(field, updated);
    const previousEvidenceStatus = override?.previousEvidenceStatus !== undefined
      ? override.previousEvidenceStatus
      : field === "evidence_status" ? (previous == null ? null : String(previous)) : null;
    const updatedEvidenceStatus = override?.updatedEvidenceStatus !== undefined
      ? override.updatedEvidenceStatus
      : field === "evidence_status" ? (updated == null ? null : String(updated)) : null;
    const evidenceUrl = override?.evidenceUrl ?? null;
    const impact = override?.impact ?? null;
    const claimId = override?.claimId ?? null;
    const columns = [
      "cluster_id",
      ...(claimId !== null && claimId !== undefined ? ["claim_id"] : []),
      "correction_type", "previous_statement", "updated_statement",
      "previous_evidence_status", "updated_evidence_status",
      "reason", "evidence_url", "impact", "corrected_by", "published",
    ];
    const values: unknown[] = [
      oldStory.id,
      ...(claimId !== null && claimId !== undefined ? [claimId] : []),
      correctionType, previousStatement, updatedStatement,
      previousEvidenceStatus, updatedEvidenceStatus,
      reason, evidenceUrl, impact, correctedBy, 1,
    ];
    const condition = clearColumnCondition(field, previous);
    const placeholders = values.map(() => "?").join(", ");
    const sql = `INSERT INTO corrections (${columns.join(", ")})
      SELECT ${placeholders}
      FROM story_clusters
      WHERE id = ? AND ${condition.sql}`;
    statements.push(db.prepare(sql).bind(...values, oldStory.id, ...condition.binds));
  }
  statements.push(updateStatement);
  return statements;
}
