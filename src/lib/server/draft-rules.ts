/**
 * Shared drafting rules and deterministic draft checks.
 *
 * The same guidance text is used by the DeepSeek editorial prompt and the
 * local editorial-pipeline prompts.  `checkDraft` is intentionally small and
 * deterministic: it catches bounded formatting problems before a draft is
 * sent to review, without calling any model.
 */

export type DraftKind = "news" | "paper" | "analysis" | "editorial" | (string & {});

export interface DraftCheckInput {
  title: string;
  summary: string;
  kind?: DraftKind;
}

export const DRAFTING_RULES = `Drafting rules:
- Headline: say who did or claims what, in plain words, at most 110 characters. Never start with "Report:", "Article discusses", "Community discussion", or "Show HN:". Use "says" or "claims" when the only source is the party itself.
- Summary: 60-120 words in complete sentences. State what happened, what is measured or claimed and by whom, why it matters to someone running or buying AI, and what is not known. No filler, never write "in the source text", and never include pipeline ids.
- Papers: name the problem, describe the method in one plain sentence, give the main reported number with its baseline and test setting, state one limitation the authors report, and say it is a preprint when it is. Never call work "groundbreaking" and never report a result without its comparison.
- Every number and quote must appear in the supplied source. If a fact is missing, say what is not stated once.`;

/** Alias kept for callers that prefer the shorter name. */
export const DRAFT_RULES = DRAFTING_RULES;
/** Alias kept for callers that refer to the guidance as guidelines. */
export const DRAFTING_GUIDELINES = DRAFTING_RULES;

const BANNED_HEADLINE_OPENINGS = [
  "report:",
  "article discusses",
  "community discussion",
  "show hn:",
];

const PIPELINE_PATTERNS: RegExp[] = [
  /\bin the source text\b/i,
  /\bsource text\b/i,
  /\[\s*(?:SOURCE|CLAIM|ENGRAM|[SE]\d+)[^\]]*\]/i,
  /\b(?:story_id|story_db_id|packet_id|claim_id|row_id|source_id|hop_count)\b/i,
  /\bENGRAM[-_][A-Z0-9_-]+/i,
  /\b(?:claim|row|source|story|packet)\s+[A-Z]{1,3}\d{1,4}\b/i,
  /\brv-\d+\b/i,
  /\bpipeline\s+id\b/i,
];

function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).filter(Boolean).length;
}

/**
 * Return deterministic drafting problems for a title/summary pair.
 *
 * An empty list means the draft passed the mechanical checks.  The prompt
 * rules about sourcing, attribution and paper comparisons still require
 * editorial review.
 */
export function checkDraft(input: DraftCheckInput): string[] {
  const problems: string[] = [];
  const title = typeof input.title === "string" ? input.title.trim() : "";
  const summary = typeof input.summary === "string" ? input.summary.trim() : "";
  const kind = typeof input.kind === "string" ? input.kind.toLowerCase() : "news";

  if (!title) {
    problems.push("Headline is missing.");
  } else if (title.length > 110) {
    problems.push(`Headline is ${title.length} characters; the maximum is 110.`);
  }

  const normalizedTitle = title.toLowerCase();
  for (const opening of BANNED_HEADLINE_OPENINGS) {
    if (normalizedTitle.startsWith(opening)) {
      problems.push(`Headline starts with banned opening "${opening}".`);
    }
  }

  const words = countWords(summary);
  if (words < 60 || words > 120) {
    problems.push(`Summary is ${words} words; required length is 60-120 words.`);
  }

  if (summary && !/[.!?][)\]"'’”]*$/.test(summary)) {
    problems.push("Summary is missing a sentence end.");
  }

  const seenPipeline = new Set<string>();
  for (const pattern of PIPELINE_PATTERNS) {
    if (pattern.test(title) || pattern.test(summary)) {
      const label = pattern.source;
      if (!seenPipeline.has(label)) {
        seenPipeline.add(label);
        problems.push("Draft contains a pipeline phrase or pipeline id; remove internal source/pipeline references.");
        break;
      }
    }
  }

  if (kind === "paper" || kind === "preprint") {
    if (/\bgroundbreaking\b/i.test(`${title} ${summary}`)) {
      problems.push('Paper draft uses banned hype word "groundbreaking"; state the measured result and comparison instead.');
    }
  }

  return problems;
}
