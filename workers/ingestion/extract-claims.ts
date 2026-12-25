// The Trace Manifest — Claim Extraction Engine
// Phase 3: Rule-based claim extraction from feed item content
// Extracts structured claims, classifies them, scores evidence quality,
// and creates evidence records linking claims to their sources.
// Runs within Worker CPU limits; no external AI dependency.

import type { FeedItem } from "./types";
import {
  writeCanonicalClaim, selectedStoryGuard, storyClaimStatement, storyClaimExists, STALE_STORY_SELECTION,
  CURRENT_CLAIM_SQL, type CanonicalClaimWriteInput,
} from "../../src/lib/server/canonical-claim-write";
import { generateClaimRelationshipProposals } from "../../src/lib/server/claim-relationship-proposals";
import type {
  ExtractedClaim,
  ClaimClass,
  ClaimDomain,
} from "./types";
import type {
  ClaimExtractionRunStatus,
  ClaimExtractionRunTrigger,
} from "../../src/lib/server/claim-extraction-audit";

// ============================================================
// Algorithm identity
// ============================================================
const ALGORITHM_VERSION = "rule-extraction-v1";

export interface ClaimExtractionRunOptions {
  trigger: ClaimExtractionRunTrigger;
  requestId?: string | null;
  operatorEmail?: string | null;
  operatorRole?: "reader" | "publisher" | null;
}

export interface ClaimExtractionResult {
  runId: string;
  requestId: string | null;
  runStatus: ClaimExtractionRunStatus;
  processed: number;
  claimsExtracted: number;
  evidenceCreated: number;
  selectedCount: number;
  processedCount: number;
  noClaimCount: number;
  failedCount: number;
  extractedClaimCount: number;
  newAssertionCount: number;
  canonicalWriteSuccessCount: number;
}

class ExtractionLedgerWriteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExtractionLedgerWriteError";
  }
}

/** Returns a usable cluster ID, creating a placeholder cluster for unclustered items.
 *  Result is cached in-memory for the duration of the extraction run. */
let _placeholderClusterId: number | null = null;
async function ensureClusterId(db: D1Database, clusterId: number | null, itemId: number): Promise<number> {
  if (clusterId != null) return clusterId;
  if (_placeholderClusterId != null) return _placeholderClusterId;
  // Find or create a placeholder cluster for unclustered items.
  const existing = await db.prepare(
    "SELECT id FROM story_clusters WHERE title = 'Unclustered Items (placeholder)' LIMIT 1"
  ).first<{ id: number }>();
  if (existing) { _placeholderClusterId = existing.id; return existing.id; }
  const result = await db.prepare(
    `INSERT INTO story_clusters (title, summary, publication_status, evidence_status, needs_human_review)
     VALUES ('Unclustered Items (placeholder)', 'Claims extracted from items that have not yet been clustered.', 'draft', 'unverified', 0)`
  ).run();
  _placeholderClusterId = result.meta.last_row_id as number;
  return _placeholderClusterId;
}

// ============================================================
// Claim extraction rule sets
// Each rule: { domain, claimClass, patterns, severity, evidenceWeight }
// Patterns use capturing groups to extract the claim text itself
// ============================================================

interface ClaimRule {
  domain: ClaimDomain;
  claimClass: ClaimClass;
  patterns: RegExp[];
  severity: "low" | "standard" | "high" | "extraordinary";
  evidenceWeight: number; // 0-1, how much this claim type benefits from source tier
}

const CLAIM_RULES: ClaimRule[] = [
  // ---- Model releases ----
  {
    domain: "model_release",
    claimClass: "official_vendor_claim",
    patterns: [
      /\b((?:announced?|released?|launched?|unveil(?:ed)?|introduc(?:ed|ing))[^.]*(?:model|GPT|Claude|Gemini|Llama|Mistral|DeepSeek|Qwen|Phi|Gemma|Grok|o[13])\b[^.]*\.)/gi,
      /\b((?:new|next|latest|flagship)[^.]*(?:model|GPT|Claude|Gemini|Llama|Mistral|DeepSeek)[^.]*(?:is|has|can|features|supports)[^.]*\.)/gi,
      /\b((?:release|launch)[^.]*(?:date|version|checkpoint|weights)[^.]*\.)/gi,
    ],
    severity: "high",
    evidenceWeight: 0.3,
  },
  {
    domain: "model_release",
    claimClass: "community_report",
    patterns: [
      /\b((?:rumour|leak|report|source)[^.]*(?:model|GPT|Claude|Gemini|Llama)[^.]*(?:coming|soon|expected|planned)[^.]*\.)/gi,
      /\b((?:community|users?|reddit|twitter|discord)[^.]*(?:report|notice|find|discover)[^.]*(?:model|release|update|change)[^.]*\.)/gi,
    ],
    severity: "standard",
    evidenceWeight: 0.7,
  },

  // ---- Model capabilities ----
  {
    domain: "model_capability",
    claimClass: "official_vendor_claim",
    patterns: [
      /\b((?:support|handle|process)[^.]*(?:context|window|token|parameter)[^.]*(?:\d+[kKmMbB]?)[^.]*\.)/gi,
      /\b((?:achieve|score|reach|obtain)[^.]*(?:\d+(?:\.\d+)?%?)[^.]*(?:on|in|at)[^.]*(?:benchmark|MMLU|HumanEval|GSM8K|MATH|SWE-bench)[^.]*\.)/gi,
      /\b((?:trained|fine.?tuned|optimised)[^.]*(?:on|with|using)[^.]*(?:\d+[kKmMbB]?)[^.]*(?:token|sample|example|parameter)[^.]*\.)/gi,
    ],
    severity: "standard",
    evidenceWeight: 0.3,
  },
  {
    domain: "model_capability",
    claimClass: "benchmark_result",
    patterns: [
      /\b((?:score|rank|place|achieve|obtain)[^.]*(?:\d+(?:\.\d+)?%?)[^.]*(?:on|in|at)[^.]*(?:benchmark|MMLU|HumanEval|GSM8K|MATH|SWE-bench|Chatbot Arena|LMSYS|HELM|LiveBench|ARC|HellaSwag|TruthfulQA|BBH)[^.]*\.)/gi,
      /\b((?:outperform|surpass|beat|exceed)[^.]*(?:model|baseline|human|previous|prior)[^.]*(?:on|in|at|by)[^.]*\.)/gi,
    ],
    severity: "standard",
    evidenceWeight: 0.4,
  },
  {
    domain: "model_capability",
    claimClass: "observed_implementation_behaviour",
    patterns: [
      /\b((?:we|I|researchers?|developers?|users?)[^.]*(?:test|evaluate|observe|find|notice|discover)[^.]*(?:that|how|when)?[^.]*(?:model|LLM|GPT|Claude|Gemini)[^.]*(?:behave|respond|output|generate|fail|hallucinat|refuse)[^.]*\.)/gi,
      /\b((?:in\s*(?:our|the)\s*(?:test|experiment|evaluation))[^.]*(?:model|LLM)[^.]*(?:show|demonstrate|exhibit|display)[^.]*\.)/gi,
    ],
    severity: "standard",
    evidenceWeight: 0.5,
  },

  // ---- Pricing ----
  {
    domain: "pricing",
    claimClass: "official_vendor_claim",
    patterns: [
      /\b((?:price|cost|rate|fee)[^.]*(?:\$[\d.]+|free|[\d.]+[\s]*\$)[^.]*(?:per|\/|[\s])(?:token|million|1M|1K|request|call|month|user)[^.]*\.)/gi,
      /\b((?:reduc|cut|lower|drop|slash|discount)[^.]*(?:price|cost|rate)[^.]*(?:by|to|from)[^.]*(?:\d+%?|\$[\d.]+)[^.]*\.)/gi,
      /\b((?:now|newly|become)[^.]*(?:free|cheaper|more\s*affordable|lower\s*cost)[^.]*\.)/gi,
    ],
    severity: "standard",
    evidenceWeight: 0.2,
  },
  {
    domain: "pricing",
    claimClass: "community_report",
    patterns: [
      /\b((?:users?|community|report)[^.]*(?:price|cost|rate)[^.]*(?:change|increase|decrease|hike|surprise)[^.]*\.)/gi,
    ],
    severity: "low",
    evidenceWeight: 0.7,
  },

  // ---- Security ----
  {
    domain: "security",
    claimClass: "independent_research_finding",
    patterns: [
      /\b((?:vulnerability|CVE|exploit|attack|breach|adversarial)[^.]*(?:found|discover|report|identify|disclose)[^.]*(?:in|affect|impact|allow)[^.]*\.)/gi,
      /\b((?:prompt\s*injection|jailbreak|data\s*poisoning|backdoor)[^.]*(?:demonstrat|show|prove|reveal|expose)[^.]*\.)/gi,
      /\b((?:security|safety)[^.]*(?:researcher|team|lab|firm)[^.]*(?:find|warn|alert|report)[^.]*\.)/gi,
    ],
    severity: "high",
    evidenceWeight: 0.5,
  },
  {
    domain: "security",
    claimClass: "official_vendor_claim",
    patterns: [
      /\b((?:fix|patch|mitigate|address|resolve)[^.]*(?:vulnerability|issue|bug|exploit|CVE)[^.]*\.)/gi,
      /\b((?:security|safety)[^.]*(?:audit|review|assessment|evaluation|report)[^.]*(?:complete|finish|publish)[^.]*\.)/gi,
    ],
    severity: "high",
    evidenceWeight: 0.3,
  },

  // ---- Licence ----
  {
    domain: "licence",
    claimClass: "specification_defined",
    patterns: [
      /\b((?:licen[cs]e|releas)[^.]*(?:under|as|with)[^.]*(?:Apache|MIT|GPL|BSD|CC[-\s]*BY|open[-\s]*source|open[-\s]*weight|proprietary|commercial|research[-\s]*only|non[-\s]*commercial)[^.]*\.)/gi,
      /\b((?:change|switch|migrate|update)[^.]*(?:licen[cs]e|terms)[^.]*(?:from|to)[^.]*\.)/gi,
    ],
    severity: "standard",
    evidenceWeight: 0.2,
  },

  // ---- Regulation ----
  {
    domain: "regulation",
    claimClass: "legal_or_regulatory_statement",
    patterns: [
      /\b((?:EU\s*AI\s*Act|legislation|regulation|executive\s*order|compliance|FTC|CISA|data\s*protection|GDPR)[^.]*(?:require|mandate|prohibit|restrict|allow|permit|govern|apply)[^.]*\.)/gi,
      /\b((?:law|act|bill|directive|framework)[^.]*(?:pass|approve|enact|propose|introduce)[^.]*(?:AI|artificial\s*intelligence|model|algorithm)[^.]*\.)/gi,
    ],
    severity: "high",
    evidenceWeight: 0.2,
  },

  // ---- Research findings ----
  {
    domain: "research",
    claimClass: "independent_research_finding",
    patterns: [
      /\b((?:paper|study|research|preprint|article)[^.]*(?:find|show|demonstrat|reveal|conclude|argue|propose|introduce)[^.]*(?:that|how|a\s*new|novel)[^.]*\.)/gi,
      /\b((?:researchers?|scientists?|authors?)[^.]*(?:from|at|affiliated)[^.]*(?:find|discover|develop|create|propose)[^.]*\.)/gi,
      /\b((?:novel|new|improved)[^.]*(?:method|approach|technique|architecture|mechanism|algorithm)[^.]*(?:for|to|that)[^.]*(?:improve|achieve|enable|allow)[^.]*\.)/gi,
    ],
    severity: "standard",
    evidenceWeight: 0.5,
  },

  // ---- Product changes ----
  {
    domain: "product",
    claimClass: "official_vendor_claim",
    patterns: [
      /\b((?:launch|announce|unveil|introduce|release)[^.]*(?:feature|product|platform|tool|service|API|SDK)[^.]*(?:for|to|that|which|allow)[^.]*\.)/gi,
      /\b((?:deprecat|shut\s*down|discontinu|retir|sunset|end[-\s]*of[-\s]*life)[^.]*(?:feature|product|service|API|model|version)[^.]*\.)/gi,
      /\b((?:partnership|collaboration|integration|alliance)[^.]*(?:with|between|announce)[^.]*\.)/gi,
    ],
    severity: "standard",
    evidenceWeight: 0.3,
  },

  // ---- Funding & business ----
  {
    domain: "funding",
    claimClass: "official_vendor_claim",
    patterns: [
      /\b((?:rais|secures?|closes?)[^.]*(?:\$[\d.]+|[\d.]+\s*(?:million|billion))[^.]*(?:funding|round|investment|series)[^.]*\.)/gi,
      /\b((?:valu|worth)[^.]*(?:\$[\d.]+|[\d.]+\s*(?:million|billion))[^.]*\.)/gi,
    ],
    severity: "standard",
    evidenceWeight: 0.3,
  },

  // ---- Hardware ----
  {
    domain: "hardware",
    claimClass: "official_vendor_claim",
    patterns: [
      /\b((?:GPU|TPU|NPU|chip|accelerator|processor|H100|H200|B100|B200|MI300)[^.]*(?:announce|release|launch|ship|available|benchmark|performance)[^.]*\.)/gi,
      /\b((?:NVIDIA|AMD|Intel|Groq|Cerebras|Graphcore)[^.]*(?:announce|reveal|launch|ship)[^.]*(?:GPU|chip|processor|accelerator)[^.]*\.)/gi,
    ],
    severity: "standard",
    evidenceWeight: 0.3,
  },

  // ---- Catch-all: any strong assertion about AI/ML ----
  {
    domain: "general",
    claimClass: "editorial_synthesis",
    patterns: [
      /\b((?:AI|artificial\s*intelligence|machine\s*learning|LLM|large\s*language\s*model)[^.]*(?:is|are|will|can|has|have|become|now|increasingly|increasing|growing)[^.]*\.)/gi,
    ],
    severity: "low",
    evidenceWeight: 0.8,
  },
];

// ============================================================
// Text normalisation helpers
// ============================================================
function stripHTML(text: string): string {
  return text.replace(/<[^>]*>/g, "");
}

function normaliseText(text: string): string {
  return stripHTML(text)
    .replace(/\s+/g, " ")
    .replace(/&#?[a-z0-9]+;/gi, "")
    .trim();
}

function truncateToSentence(text: string, maxLength: number = 500): string {
  // Try to end at a sentence boundary
  if (text.length <= maxLength) return text;
  const truncated = text.substring(0, maxLength);
  const lastPeriod = truncated.lastIndexOf(".");
  const lastExclaim = truncated.lastIndexOf("!");
  const lastQuestion = truncated.lastIndexOf("?");
  const bestBreak = Math.max(lastPeriod, lastExclaim, lastQuestion);
  if (bestBreak > maxLength * 0.5) {
    return truncated.substring(0, bestBreak + 1);
  }
  return truncated + "...";
}

// ============================================================
// Claim deduplication within a batch
// ============================================================
function deduplicateClaims(claims: ExtractedClaim[]): ExtractedClaim[] {
  const seen = new Set<string>();
  const unique: ExtractedClaim[] = [];

  for (const claim of claims) {
    // Normalize for comparison: lowercase, collapse whitespace
    const key = claim.claimText.toLowerCase().replace(/\s+/g, " ").trim();
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(claim);
    }
  }

  return unique;
}

// ============================================================
// Evidence quality scoring
// ============================================================
function scoreEvidenceQuality(
  sourceTier: string,
  sourceTreatment: string,
  claimClass: ClaimClass,
  evidenceWeight: number,
): { quality: "weak" | "moderate" | "strong" | "very_strong"; score: number } {
  // Base score from source tier
  let baseScore = 0;
  switch (sourceTier) {
    case "A": baseScore = 70; break;
    case "B": baseScore = 50; break;
    case "C": baseScore = 30; break;
    default: baseScore = 20;
  }

  // Boost for primary sources making claims about their own domain
  const isPrimary = sourceTreatment?.includes("primary");
  if (isPrimary) baseScore += 15;

  // Vendor claims about their own products need more corroboration — discount
  if (claimClass === "official_vendor_claim") baseScore -= 10;

  // Independent research gets a boost
  if (claimClass === "independent_research_finding") baseScore += 10;

  // Community reports need corroboration — discount
  if (claimClass === "community_report") baseScore -= 10;

  // Weight adjustment: high evidenceWeight means the claim type depends more
  // on source quality; low means the claim type is more self-evident
  const adjustedScore = Math.round(baseScore * (0.6 + evidenceWeight * 0.4));

  // Clamp to 0-100
  const clampedScore = Math.max(0, Math.min(100, adjustedScore));

  // Map to quality label
  let quality: "weak" | "moderate" | "strong" | "very_strong";
  if (clampedScore >= 80) quality = "very_strong";
  else if (clampedScore >= 60) quality = "strong";
  else if (clampedScore >= 35) quality = "moderate";
  else quality = "weak";

  return { quality, score: clampedScore };
}

// ============================================================
// Main claim extraction for a single feed item
// ============================================================
export function extractClaimsFromItem(
  item: FeedItem,
  sourceTier: string = "C",
  sourceTreatment: string = "",
): ExtractedClaim[] {
  const text = normaliseText(
    [item.title, item.summary ?? "", item.content_excerpt ?? ""].join(". ")
  );

  const extracted: ExtractedClaim[] = [];

  for (const rule of CLAIM_RULES) {
    for (const pattern of rule.patterns) {
      // Reset lastIndex for global regexes
      pattern.lastIndex = 0;

      let match: RegExpExecArray | null;
      while ((match = pattern.exec(text)) !== null) {
        const rawClaim = (match[1] || match[0]).trim();
        // Skip very short matches (likely false positives)
        if (rawClaim.length < 25) continue;
        // Skip matches that are just titles (too generic)
        if (rawClaim.length < 40 && rawClaim === item.title.trim()) continue;
        // Skip claims that are just URLs, file paths, or download links
        if (/^(https?:\/\/|ftp:\/\/|\/.*\/.*\.(tar|gz|zip|dmg|exe|pkg|bin|sha256|asc))/.test(rawClaim)) continue;
        if (/^[\w./-]+\/(?:releases|download|bin)\//.test(rawClaim)) continue;
        // Skip claims that are just version numbers or build identifiers
        if (/^(b\d{4,6}|v?\d+\.\d+\.\d+(-rc\.?\d+)?|[\d.]+\.\d+)$/.test(rawClaim)) continue;
        // Skip claims dominated by non-alphabetic characters (URLs, paths, JSON fragments)
        const alphaRatio = (rawClaim.match(/[a-zA-Z]/g) ?? []).length / rawClaim.length;
        if (alphaRatio < 0.4) continue;

        const claimText = truncateToSentence(rawClaim, 500);
        const { quality, score } = scoreEvidenceQuality(
          sourceTier,
          sourceTreatment,
          rule.claimClass,
          rule.evidenceWeight,
        );

        extracted.push({
          claimText,
          claimClass: rule.claimClass,
          claimDomain: rule.domain,
          severity: rule.severity,
          evidenceQuality: quality,
          confidenceScore: score,
          supportingPhrase: rawClaim.substring(0, 200),
        });
      }
    }
  }

  // Deduplicate and limit per item (avoid overwhelming the DB)
  const unique = deduplicateClaims(extracted);
  return unique.slice(0, 20);
}

// ============================================================
// Database-backed extraction — fetches clustered items, extracts
// claims, stores them, and creates evidence records.
// ============================================================
export async function runClaimExtraction(
  db: D1Database,
  onProgress?: (processed: number, total: number) => void,
  options: ClaimExtractionRunOptions = { trigger: "manual_admin" },
): Promise<ClaimExtractionResult> {
  const runId = crypto.randomUUID();
  const requestId = options.requestId ?? null;
  let runCreated = false;

  try {
    await createExtractionRun(db, runId, options);
    runCreated = true;

  // Fetch clustered items with source info, excluding already-extracted.
  // Require at least some content — items with only a title cannot produce claims.
    const { results } = await db.prepare(
      `SELECT fi.*, s.tier as source_tier, s.treatment as source_treatment
       FROM feed_items fi
       JOIN sources s ON fi.source_id = s.id
       LEFT JOIN pipeline_stages ps ON ps.feed_item_id = fi.id AND ps.stage = 'claim_extracted'
       WHERE fi.ingestion_status IN ('clustered', 'classified', 'published')
       AND ps.id IS NULL
       AND fi.fetched_at >= datetime('now', '-7 days')
       AND (fi.summary IS NOT NULL OR fi.content_excerpt IS NOT NULL)
       ORDER BY fi.fetched_at DESC
       LIMIT 50`
    ).all<FeedItem & { source_tier: string; source_treatment: string }>();

    await extractSelectedRows(db, runId, results, null, onProgress);

    const summary = await refreshExtractionRunCounters(db, runId, true);
    return {
      runId,
      requestId,
      runStatus: summary.status,
      processed: summary.processed_count,
      claimsExtracted: summary.new_assertion_count,
      evidenceCreated: summary.canonical_write_success_count,
      selectedCount: summary.selected_count,
      processedCount: summary.processed_count,
      noClaimCount: summary.no_claim_count,
      failedCount: summary.failed_count,
      extractedClaimCount: summary.extracted_claim_count,
      newAssertionCount: summary.new_assertion_count,
      canonicalWriteSuccessCount: summary.canonical_write_success_count,
    };
  } catch (error: unknown) {
    if (runCreated) {
      try {
        await markExtractionRunFailed(db, runId, error);
      } catch {
        // A stale running row is more honest than claiming failed finalization
        // when the database could not record the failure.
      }
    }
    throw error;
  }
}

// ============================================================
// Story-targeted extraction — a publisher runs the same deterministic
// extraction for the explicitly selected story cluster only. Unlike the
// queue runner, it includes the story's raw items (such as P4 Desk
// promotions) and has no age window, but it never changes ingestion status
// and never touches items outside the story.
//
// Extraction is complete per feed item (its claim_extracted stage); linkage is
// per story (story_claims). A feed item shared with a story extracted earlier
// is not extracted again: its existing claims are linked to this story.
// ============================================================
export const CLUSTER_EXTRACTION_MEMBER_LIMIT = 10;
const CLUSTER_EXTRACTABLE_STATUSES = ["raw", "classified", "clustered", "published"];
/** writeCanonicalClaim keeps at most 20 claims per item; one lookahead row. */
const ITEM_CLAIM_LOOKUP_LIMIT = 21;

export type ClusterExtractionEligibility =
  | "eligible"                // extraction has not completed for this item
  | "link_pending"            // extracted earlier; some claims are not linked to this story
  | "linked"                  // extracted earlier; every claim is linked to this story
  | "no_claims_found"         // extraction completed and found no claims
  | "no_current_claims"       // extracted claims exist, but all are corrected, superseded or retired
  | "missing_source_content"
  | "ineligible_status";

export interface ClusterExtractionMember {
  feedItemId: number;
  title: string;
  url: string;
  ingestionStatus: string;
  eligibility: ClusterExtractionEligibility;
  /** The previous claim_extracted stage, if any: completed, failed, ... */
  previousStage: string | null;
  /** Current rule claims already extracted from this item, and how many link to this story. */
  existingClaimCount: number;
  linkedClaimCount: number;
  /** Extracted claims that are no longer current and are never linked. */
  inactiveClaimCount: number;
}

export interface ClusterExtractionPlan {
  clusterId: number;
  clusterTitle: string;
  publicationStatus: string;
  members: ClusterExtractionMember[];
  /** Items the run would extract or link. */
  eligibleCount: number;
}

export interface ClusterExtractionItemResult {
  feedItemId: number;
  outcome: "extracted" | "no_claims" | "failed";
  extractedClaimCount: number;
  newAssertionCount: number;
  storyLinksCreated: number;
  inactiveClaimsSkipped: number;
  failureCode: string | null;
}

export interface ClusterExtractionResult {
  plan: ClusterExtractionPlan;
  run: (ClaimExtractionResult & { storyLinksCreated: number; inactiveClaimsSkipped: number }) | null;
  items: ClusterExtractionItemResult[];
}

/** What a refused run had committed. Counts exist only when they were
 *  verified from the durable ledger; otherwise accounting is unavailable and
 *  earlier writes may have committed. Never read an unavailable value as zero. */
export type ClusterExtractionCommitted =
  | { status: "verified"; runId: string; newAssertionCount: number; reusedClaimCount: number; storyLinksCreated: number; completedItemCount: number }
  | { status: "unavailable"; runId: string };

export const CLAIM_INACTIVE = "claim_inactive";
const CLAIM_INACTIVE_MESSAGE = "The canonical claim is corrected, superseded or retired; it was not linked to this story.";
const SELECTION_STALE_MESSAGE = "Refused: the story was withdrawn or superseded, or the item was unlinked, before this write.";

export class ClusterExtractionError extends Error {
  /** For a refusal during a run: what had already committed, from durable records. */
  committed?: ClusterExtractionCommitted;
  constructor(
    readonly code: "cluster_not_found" | "cluster_retired" | "cluster_too_large" | "selection_stale",
    readonly status: number,
  ) {
    super(code);
    this.name = "ClusterExtractionError";
  }
}

function isStaleStorySelection(error: unknown): boolean {
  return String(error instanceof Error ? error.message : error).includes(STALE_STORY_SELECTION)
    || /malformed JSON/i.test(String(error instanceof Error ? error.message : error));
}

interface ItemClaim {
  id: string;
  current: number;
  materiality: CanonicalClaimWriteInput["materiality"];
  canonical_text: string;
  claim_class: string;
  claim_domain: string;
  assertion_id: string | null;
  source_document_version_id: string | null;
  source_document_id: string | null;
  linked: number;
}
type PlannedRow = SelectedExtractionRow & { previous_stage: string | null };

/** Canonical claim ids written for a feed item share the prefix
 *  `feed-canonical-claim-<id>-`; a primary-key range reads exactly them. */
function itemClaimRange(feedItemId: number): [string, string] {
  return [`feed-canonical-claim-${feedItemId}-`, `feed-canonical-claim-${feedItemId}.`];
}

async function loadClusterExtraction(
  db: D1Database,
  clusterId: number,
): Promise<{ plan: ClusterExtractionPlan; extractRows: SelectedExtractionRow[]; linkRows: Array<{ row: PlannedRow; claims: ItemClaim[] }> }> {
  const cluster = await db.prepare(
    "SELECT id, title, publication_status FROM story_clusters WHERE id = ?",
  ).bind(clusterId).first<{ id: number; title: string; publication_status: string }>();
  if (!cluster) throw new ClusterExtractionError("cluster_not_found", 404);
  if (["withdrawn", "superseded"].includes(cluster.publication_status)) {
    throw new ClusterExtractionError("cluster_retired", 409);
  }
  // At most limit+1 member ids, read only from the (cluster_id, feed_item_id)
  // primary-key index: no sort and no content before the size check.
  const { results: membership } = await db.prepare(
    "SELECT feed_item_id FROM story_cluster_members WHERE cluster_id = ? LIMIT ?",
  ).bind(clusterId, CLUSTER_EXTRACTION_MEMBER_LIMIT + 1).all<{ feed_item_id: number }>();
  if (membership.length > CLUSTER_EXTRACTION_MEMBER_LIMIT) throw new ClusterExtractionError("cluster_too_large", 409);

  let rows: PlannedRow[] = [];
  if (membership.length > 0) {
    const { results } = await db.prepare(`
      SELECT fi.*, s.tier AS source_tier, s.treatment AS source_treatment, scm.is_primary AS member_primary,
             (SELECT ps.status FROM pipeline_stages ps
               WHERE ps.feed_item_id = fi.id AND ps.stage = 'claim_extracted'
               ORDER BY ps.id DESC LIMIT 1) AS previous_stage
      FROM feed_items fi
      JOIN sources s ON s.id = fi.source_id
      JOIN story_cluster_members scm ON scm.cluster_id = ? AND scm.feed_item_id = fi.id
      WHERE fi.id IN (${membership.map(() => "?").join(",")})
    `).bind(clusterId, ...membership.map((member) => member.feed_item_id)).all<PlannedRow & { member_primary: number }>();
    // The accepted population is at most ten rows, ordered here: primary first, then id.
    rows = results.sort((a, b) => Number(b.member_primary) - Number(a.member_primary) || a.id - b.id);
  }

  const extractRows: SelectedExtractionRow[] = [];
  const linkRows: Array<{ row: PlannedRow; claims: ItemClaim[] }> = [];
  const members: ClusterExtractionMember[] = [];
  for (const row of rows) {
    let claims: ItemClaim[] = [];
    if (row.previous_stage === "completed") {
      const [from, to] = itemClaimRange(row.id);
      claims = (await db.prepare(`
        SELECT cc.id, cc.materiality, cc.canonical_text, cc.claim_class, cc.claim_domain,
               (cc.${CURRENT_CLAIM_SQL}) AS current,
               ca.id AS assertion_id, ca.source_document_version_id, v.source_document_id,
               EXISTS (SELECT 1 FROM story_claims sc
                        WHERE sc.story_cluster_id = ? AND sc.canonical_claim_id = cc.id) AS linked
        FROM canonical_claims cc
        LEFT JOIN claim_assertions ca ON ca.id = 'feed-claim-assertion-' || substr(cc.id, 22)
        LEFT JOIN source_document_versions v ON v.id = ca.source_document_version_id
        WHERE cc.id >= ? AND cc.id < ?
        ORDER BY cc.id LIMIT ?
      `).bind(clusterId, from, to, ITEM_CLAIM_LOOKUP_LIMIT).all<ItemClaim>()).results ?? [];
    }
    const inactive = claims.filter((claim) => Number(claim.current) !== 1).length;
    claims = claims.filter((claim) => Number(claim.current) === 1);
    const linked = claims.filter((claim) => Number(claim.linked) === 1).length;
    const eligibility: ClusterExtractionEligibility =
      !CLUSTER_EXTRACTABLE_STATUSES.includes(row.ingestion_status) ? "ineligible_status"
        : row.previous_stage === "completed"
          ? claims.length === 0 ? inactive > 0 ? "no_current_claims" : "no_claims_found"
            : linked < claims.length ? "link_pending" : "linked"
          : !(row.summary?.trim() || row.content_excerpt?.trim()) ? "missing_source_content"
            : "eligible";
    if (eligibility === "eligible") extractRows.push(row);
    if (eligibility === "link_pending") linkRows.push({ row, claims: claims.filter((claim) => Number(claim.linked) !== 1) });
    members.push({
      feedItemId: row.id,
      title: row.title,
      url: row.url,
      ingestionStatus: row.ingestion_status,
      eligibility,
      previousStage: row.previous_stage,
      existingClaimCount: claims.length,
      linkedClaimCount: linked,
      inactiveClaimCount: inactive,
    });
  }
  return {
    plan: {
      clusterId: cluster.id,
      clusterTitle: cluster.title,
      publicationStatus: cluster.publication_status,
      members,
      eligibleCount: extractRows.length + linkRows.length,
    },
    extractRows,
    linkRows,
  };
}

/** Read-only: what a story-targeted extraction would process, and why not. */
export async function planClusterClaimExtraction(db: D1Database, clusterId: number): Promise<ClusterExtractionPlan> {
  return (await loadClusterExtraction(db, clusterId)).plan;
}

/** Links an already-extracted item's missing claims to the selected story in
 *  one guarded batch, and records the reuse in the run ledger. The item's
 *  claim_extracted stage is already complete and is not touched. */
async function linkExtractedItem(
  db: D1Database,
  runId: string,
  runItemId: number,
  clusterId: number,
  row: PlannedRow,
  claims: ItemClaim[],
): Promise<void> {
  let results: D1Result[];
  try {
    // Each link is also conditional on the claim still being current.
    results = await db.batch([
      selectedStoryGuard(db, clusterId, row.id),
      ...claims.map((claim) => storyClaimStatement(db, clusterId, claim.id, claim.materiality, row.id, true)),
    ]);
  } catch (error: unknown) {
    if (!isStaleStorySelection(error)) throw error;
    // The whole link batch rolled back: nothing for this item committed.
    await updateExtractionRunItem(db, {
      runItemId, outcome: "failed", pipelineStageId: null, extractedClaimCount: claims.length,
      newAssertionCount: 0, canonicalWriteSuccessCount: 0,
      failureCode: "selection_stale", failureMessage: SELECTION_STALE_MESSAGE,
    });
    throw new ClusterExtractionError("selection_stale", 409);
  }
  for (const [ordinal, claim] of claims.entries()) {
    const inserted = Number(results[ordinal + 1]?.meta?.changes ?? 0) > 0;
    const refused = !inserted && !await storyClaimExists(db, clusterId, claim.id);
    await recordExtractionEffect(db, {
      runId,
      runItemId,
      feedItemId: row.id,
      effectOrdinal: ordinal,
      claimText: claim.canonical_text,
      claimClass: claim.claim_class,
      claimDomain: claim.claim_domain,
      attemptOutcome: "reused",
      sourceDocumentId: claim.source_document_id,
      sourceDocumentVersionId: claim.source_document_version_id,
      canonicalClaimId: claim.id,
      assertionId: claim.assertion_id,
      canonicalClaimInserted: false,
      assertionInserted: false,
      storyClaimInserted: inserted,
      failureCode: refused ? CLAIM_INACTIVE : null,
      failureMessage: refused ? CLAIM_INACTIVE_MESSAGE : null,
    });
  }
  await updateExtractionRunItem(db, {
    runItemId,
    outcome: "extracted",
    pipelineStageId: null,
    extractedClaimCount: claims.length,
    newAssertionCount: 0,
    canonicalWriteSuccessCount: claims.length,
    failureCode: null,
    failureMessage: null,
  });
}

/** Extracts the story's unextracted items and links already-extracted ones,
 *  mapping every claim to this story. Each story link is written under a guard
 *  that the story is current and still contains the item; a stale selection
 *  stops the run (409) with nothing written for that item. With nothing to do
 *  it records no run and writes nothing, so a repeated request is a no-op. */
export async function runClusterClaimExtraction(
  db: D1Database,
  clusterId: number,
  options: ClaimExtractionRunOptions,
): Promise<ClusterExtractionResult> {
  const { plan, extractRows, linkRows } = await loadClusterExtraction(db, clusterId);
  if (extractRows.length === 0 && linkRows.length === 0) return { plan, run: null, items: [] };

  const runId = crypto.randomUUID();
  let runCreated = false;
  try {
    await createExtractionRun(db, runId, options);
    runCreated = true;
    await extractSelectedRows(db, runId, extractRows, clusterId);
    if (linkRows.length > 0) {
      await db.batch(linkRows.map(({ row }, index) => db.prepare(`
        INSERT INTO claim_extraction_run_items (run_id, feed_item_id, ordinal) VALUES (?, ?, ?)
      `).bind(runId, row.id, extractRows.length + index)));
      for (const { row, claims } of linkRows) {
        const runItem = await db.prepare(
          "SELECT id FROM claim_extraction_run_items WHERE run_id = ? AND feed_item_id = ?",
        ).bind(runId, row.id).first<{ id: number }>();
        if (!runItem) throw new Error(`Missing extraction ledger membership for feed item ${row.id}`);
        await linkExtractedItem(db, runId, Number(runItem.id), clusterId, row, claims);
      }
    }
    const summary = await refreshExtractionRunCounters(db, runId, true);
    const { results } = await db.prepare(`
      SELECT i.feed_item_id, i.outcome, i.extracted_claim_count, i.new_assertion_count, i.failure_code,
             (SELECT COUNT(*) FROM claim_extraction_run_effects e
               WHERE e.run_item_id = i.id AND e.story_claim_inserted = 1) AS story_links_created,
             (SELECT COUNT(*) FROM claim_extraction_run_effects e
               WHERE e.run_item_id = i.id AND e.failure_code = '${CLAIM_INACTIVE}') AS inactive_claims_skipped
      FROM claim_extraction_run_items i WHERE i.run_id = ? ORDER BY i.ordinal ASC
    `).bind(runId).all<{
      feed_item_id: number; outcome: ClusterExtractionItemResult["outcome"];
      extracted_claim_count: number; new_assertion_count: number; failure_code: string | null;
      story_links_created: number; inactive_claims_skipped: number;
    }>();
    const items = (results ?? []).map((row) => ({
      feedItemId: Number(row.feed_item_id),
      outcome: row.outcome,
      extractedClaimCount: Number(row.extracted_claim_count),
      newAssertionCount: Number(row.new_assertion_count),
      storyLinksCreated: Number(row.story_links_created),
      inactiveClaimsSkipped: Number(row.inactive_claims_skipped),
      failureCode: row.failure_code,
    }));
    return {
      plan,
      run: {
        runId,
        requestId: options.requestId ?? null,
        runStatus: summary.status,
        processed: summary.processed_count,
        claimsExtracted: summary.new_assertion_count,
        evidenceCreated: summary.canonical_write_success_count,
        selectedCount: summary.selected_count,
        processedCount: summary.processed_count,
        noClaimCount: summary.no_claim_count,
        failedCount: summary.failed_count,
        extractedClaimCount: summary.extracted_claim_count,
        newAssertionCount: summary.new_assertion_count,
        canonicalWriteSuccessCount: summary.canonical_write_success_count,
        storyLinksCreated: items.reduce((total, item) => total + item.storyLinksCreated, 0),
        inactiveClaimsSkipped: items.reduce((total, item) => total + item.inactiveClaimsSkipped, 0),
      },
      items,
    };
  } catch (error: unknown) {
    if (runCreated) {
      if (error instanceof ClusterExtractionError) {
        // Earlier batches stay committed: refresh the run's counters from the
        // durable item and effect records and report what committed. Until
        // that succeeds, accounting is explicitly unavailable, not zero.
        error.committed = { status: "unavailable", runId };
        try {
          await refreshExtractionRunCounters(db, runId, false);
          const committed = await db.prepare(`
            SELECT COALESCE(SUM(assertion_inserted = 1), 0) AS new_assertions,
                   COALESCE(SUM(attempt_outcome = 'reused'), 0) AS reused,
                   COALESCE(SUM(story_claim_inserted = 1), 0) AS links,
                   (SELECT COUNT(*) FROM claim_extraction_run_items WHERE run_id = ? AND outcome IN ('extracted', 'no_claims')) AS completed
            FROM claim_extraction_run_effects WHERE run_id = ?
          `).bind(runId, runId).first<{ new_assertions: number; reused: number; links: number; completed: number }>();
          const counts = committed
            ? [committed.new_assertions, committed.reused, committed.links, committed.completed].map(Number)
            : [];
          if (counts.length === 4 && counts.every((value) => Number.isInteger(value) && value >= 0)) {
            const [newAssertionCount, reusedClaimCount, storyLinksCreated, completedItemCount] = counts;
            error.committed = { status: "verified", runId, newAssertionCount, reusedClaimCount, storyLinksCreated, completedItemCount };
          }
        } catch { /* accounting stays unavailable; the refusal itself is still reported */ }
      }
      try { await markExtractionRunFailed(db, runId, error); } catch { /* see runClaimExtraction */ }
    }
    throw error;
  }
}

type SelectedExtractionRow = FeedItem & { source_tier: string; source_treatment: string };

/** Records the run membership, then extracts each selected item in order. A
 *  fixed cluster maps every claim to that story; without one, each item's
 *  first membership (or the placeholder) is used, as the queue runner always has. */
async function extractSelectedRows(
  db: D1Database,
  runId: string,
  results: SelectedExtractionRow[],
  fixedClusterId: number | null,
  onProgress?: (processed: number, total: number) => void,
): Promise<void> {
  // Membership is persisted before any canonical processing. This is the
  // durable answer to which exact bounded population this run selected.
  await persistSelectedItems(db, runId, results);
  const runItems = await db.prepare(
    "SELECT id, feed_item_id FROM claim_extraction_run_items WHERE run_id = ? ORDER BY ordinal ASC",
  ).bind(runId).all<{ id: number; feed_item_id: number }>();
  const runItemIds = new Map(
    (runItems.results ?? []).map((row) => [Number(row.feed_item_id), Number(row.id)]),
  );

  const total = results.length;
  let processed = 0;

  for (const row of results) {
  const item: FeedItem = {
    id: row.id,
    source_id: row.source_id,
    external_id: row.external_id,
    url: row.url,
    url_hash: row.url_hash,
    title: row.title,
    summary: row.summary,
    content_excerpt: row.content_excerpt,
    author: row.author,
    published_at: row.published_at,
    fetched_at: row.fetched_at,
    raw_metadata: row.raw_metadata,
    ingestion_status: row.ingestion_status,
    duplicate_of: row.duplicate_of,
    created_at: row.created_at,
  };
    const runItemId = runItemIds.get(item.id);
    if (runItemId === undefined) throw new Error(`Missing extraction ledger membership for feed item ${item.id}`);

    let stageId: number | null = null;
    let extractedClaimCount = 0;
    let newAssertionCount = 0;
    let canonicalWriteSuccessCount = 0;
    let failureCode: string | null = null;
    let failureMessage: string | null = null;
    let outcome: "extracted" | "no_claims" | "failed" = "failed";

    try {

      // Use effective cluster ID (cached, creates placeholder for unclustered items)
      let clusterId: number | null = fixedClusterId;
      if (clusterId == null) try {
        const clusterRow = await db.prepare(
          "SELECT cluster_id FROM story_cluster_members WHERE feed_item_id = ? LIMIT 1"
        ).bind(item.id).first<{ cluster_id: number }>();
        clusterId = clusterRow?.cluster_id ?? null;
      } catch { /* unclustered — handled below */ }

      // Skip DB call if we already have the placeholder cached and clusterId is null
      const effectiveClusterId = clusterId != null ? clusterId : (_placeholderClusterId ?? await ensureClusterId(db, null, item.id));

      // Extract claims. This remains the pure deterministic rule engine.
      const claims = extractClaimsFromItem(
        item,
        row.source_tier ?? "C",
        row.source_treatment ?? "",
      );
      extractedClaimCount = claims.length;

      if (claims.length === 0) {
        // Mark as processed even if no claims found
        stageId = await recordPipelineStage(db, item.id, "claim_extracted", "completed",
          `No claims extracted — item content too short or no patterns matched`);
        outcome = "no_claims";
      } else {
        // Store claims and source assertions in the canonical graph. Legacy
        // claims/claim_evidence are frozen by KC-05G and must never receive new
        // writes.
        let hadFailure = false;
        for (let effectOrdinal = 0; effectOrdinal < claims.length; effectOrdinal++) {
          const claim = claims[effectOrdinal];
          try {
            const materiality = claim.severity === "extraordinary"
              ? "critical" : claim.severity === "high" ? "high"
                : claim.severity === "low" ? "low" : "standard";
            const written = await writeCanonicalClaim(db, {
              feedItemId: item.id,
              clusterId: effectiveClusterId,
              sourceId: row.source_id,
              sourceUrl: item.url,
              sourceUrlHash: item.url_hash,
              title: item.title,
              author: item.author,
              publishedAt: item.published_at,
              content: item.content_excerpt ?? item.summary,
              claimText: claim.claimText,
              claimClass: claim.claimClass,
              claimDomain: claim.claimDomain,
              materiality,
              confidence: claim.confidenceScore,
              extractionMethod: "rule_based",
              extractionVersion: ALGORITHM_VERSION,
              selectedStory: fixedClusterId != null,
            });
            await recordExtractionEffect(db, {
              runId,
              runItemId,
              feedItemId: item.id,
              effectOrdinal,
              claimText: claim.claimText,
              claimClass: claim.claimClass,
              claimDomain: claim.claimDomain,
              attemptOutcome: written.inserted ? "inserted" : "reused",
              sourceDocumentId: written.sourceDocumentId,
              sourceDocumentVersionId: written.sourceDocumentVersionId,
              canonicalClaimId: written.canonicalClaimId,
              assertionId: written.assertionId,
              canonicalClaimInserted: written.canonicalClaimInserted,
              assertionInserted: written.inserted,
              storyClaimInserted: written.storyClaimInserted,
              failureCode: written.storyClaimRefused ? CLAIM_INACTIVE : null,
              failureMessage: written.storyClaimRefused ? CLAIM_INACTIVE_MESSAGE : null,
            });
            if (written.inserted) {
              newAssertionCount++;
            }
            canonicalWriteSuccessCount++;
          } catch (error: unknown) {
            if (error instanceof ExtractionLedgerWriteError) throw error;
            if (fixedClusterId != null && isStaleStorySelection(error)) {
              // Only the refused batch rolled back. Earlier claims of this item
              // committed: record the refusal and finalise the item as failed
              // with what actually committed, never as completed.
              await recordExtractionEffect(db, {
                runId, runItemId, feedItemId: item.id, effectOrdinal,
                claimText: claim.claimText, claimClass: claim.claimClass, claimDomain: claim.claimDomain,
                attemptOutcome: "failed", sourceDocumentId: null, sourceDocumentVersionId: null,
                canonicalClaimId: null, assertionId: null, canonicalClaimInserted: null,
                assertionInserted: null, storyClaimInserted: null,
                failureCode: "selection_stale", failureMessage: SELECTION_STALE_MESSAGE,
              });
              if (canonicalWriteSuccessCount > 0) {
                stageId = await recordPipelineStage(db, item.id, "claim_extracted", "failed",
                  `Stopped after ${canonicalWriteSuccessCount} of ${claims.length} claims: the story selection changed`);
              }
              await updateExtractionRunItem(db, {
                runItemId, outcome: "failed", pipelineStageId: stageId, extractedClaimCount,
                newAssertionCount, canonicalWriteSuccessCount,
                failureCode: "selection_stale", failureMessage: SELECTION_STALE_MESSAGE,
              });
              throw new ClusterExtractionError("selection_stale", 409);
            }
            hadFailure = true;
            failureCode ??= "canonical_write_failed";
            failureMessage ??= boundedExtractionError(error);
            await recordExtractionEffect(db, {
              runId,
              runItemId,
              feedItemId: item.id,
              effectOrdinal,
              claimText: claim.claimText,
              claimClass: claim.claimClass,
              claimDomain: claim.claimDomain,
              attemptOutcome: "failed",
              sourceDocumentId: null,
              sourceDocumentVersionId: null,
              canonicalClaimId: null,
              assertionId: null,
              canonicalClaimInserted: null,
              assertionInserted: null,
              storyClaimInserted: null,
              failureCode: "canonical_write_failed",
              failureMessage: boundedExtractionError(error),
            });
            stageId = await recordPipelineStage(db, item.id, "claim_extracted", "failed",
              `Claim insert failed: ${boundedExtractionError(error, 200)}`);
          }
        }
        outcome = hadFailure ? "failed" : "extracted";
        if (!hadFailure) {
          stageId = await recordPipelineStage(db, item.id, "claim_extracted", "completed",
            `${claims.length} claims extracted, ${canonicalWriteSuccessCount} canonical writer calls`);
        }
      }
    } catch (error: unknown) {
      if (error instanceof ExtractionLedgerWriteError || error instanceof ClusterExtractionError) throw error;
      failureCode ??= "extraction_failed";
      failureMessage ??= boundedExtractionError(error);
      stageId = await recordPipelineStage(db, item.id, "claim_extracted", "failed",
        `Claim extraction failed: ${boundedExtractionError(error, 200)}`);
      outcome = "failed";
    }

    await updateExtractionRunItem(db, {
      runItemId,
      outcome,
      pipelineStageId: stageId,
      extractedClaimCount,
      newAssertionCount,
      canonicalWriteSuccessCount,
      failureCode,
      failureMessage,
    });
    await refreshExtractionRunCounters(db, runId, false);
  processed++;
  onProgress?.(processed, total);
}
}

interface ExtractionRunRow {
  status: ClaimExtractionRunStatus;
  selected_count: number;
  processed_count: number;
  no_claim_count: number;
  failed_count: number;
  extracted_claim_count: number;
  new_assertion_count: number;
  canonical_write_success_count: number;
}

interface RunItemMembership {
  id: number;
  feed_item_id: number;
}

interface ExtractionEffectInput {
  runId: string;
  runItemId: number;
  feedItemId: number;
  effectOrdinal: number;
  claimText: string;
  claimClass: string;
  claimDomain: string;
  attemptOutcome: "inserted" | "reused" | "failed";
  sourceDocumentId: string | null;
  sourceDocumentVersionId: string | null;
  canonicalClaimId: string | null;
  assertionId: string | null;
  canonicalClaimInserted: boolean | null;
  assertionInserted: boolean | null;
  storyClaimInserted: boolean | null;
  failureCode: string | null;
  failureMessage: string | null;
}

async function createExtractionRun(
  db: D1Database,
  runId: string,
  options: ClaimExtractionRunOptions,
): Promise<void> {
  await db.prepare(`
    INSERT INTO claim_extraction_runs
      (id, trigger, algorithm_version, request_id, operator_email, operator_role, status)
    VALUES (?, ?, ?, ?, ?, ?, 'running')
  `).bind(
    runId,
    options.trigger,
    ALGORITHM_VERSION,
    options.requestId ?? null,
    options.operatorEmail ?? null,
    options.operatorRole ?? null,
  ).run();
}

async function persistSelectedItems(
  db: D1Database,
  runId: string,
  results: Array<FeedItem & { source_tier: string; source_treatment: string }>,
): Promise<void> {
  if (results.length === 0) return;
  await db.batch(results.map((row, ordinal) => db.prepare(`
    INSERT INTO claim_extraction_run_items (run_id, feed_item_id, ordinal)
    VALUES (?, ?, ?)
  `).bind(runId, row.id, ordinal)));
}

async function recordExtractionEffect(db: D1Database, effect: ExtractionEffectInput): Promise<void> {
  try {
    await db.prepare(`
      INSERT INTO claim_extraction_run_effects
        (run_id, run_item_id, feed_item_id, effect_ordinal, claim_text, claim_class,
         claim_domain, attempt_outcome, source_document_id, source_document_version_id,
         canonical_claim_id, assertion_id, canonical_claim_inserted, assertion_inserted,
         story_claim_inserted, failure_code, failure_message)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      effect.runId,
      effect.runItemId,
      effect.feedItemId,
      effect.effectOrdinal,
      effect.claimText.substring(0, 500),
      effect.claimClass,
      effect.claimDomain,
      effect.attemptOutcome,
      effect.sourceDocumentId,
      effect.sourceDocumentVersionId,
      effect.canonicalClaimId,
      effect.assertionId,
      effect.canonicalClaimInserted === null ? null : effect.canonicalClaimInserted ? 1 : 0,
      effect.assertionInserted === null ? null : effect.assertionInserted ? 1 : 0,
      effect.storyClaimInserted === null ? null : effect.storyClaimInserted ? 1 : 0,
      effect.failureCode,
      effect.failureMessage?.substring(0, 1000) ?? null,
    ).run();
  } catch (error: unknown) {
    throw new ExtractionLedgerWriteError(
      `Unable to record extraction effect: ${boundedExtractionError(error, 900)}`,
    );
  }
}

async function updateExtractionRunItem(
  db: D1Database,
  item: {
    runItemId: number;
    outcome: "extracted" | "no_claims" | "failed";
    pipelineStageId: number | null;
    extractedClaimCount: number;
    newAssertionCount: number;
    canonicalWriteSuccessCount: number;
    failureCode: string | null;
    failureMessage: string | null;
  },
): Promise<void> {
  await db.prepare(`
    UPDATE claim_extraction_run_items
    SET outcome = ?, pipeline_stage_id = ?, extracted_claim_count = ?,
        new_assertion_count = ?, canonical_write_success_count = ?,
        failure_code = ?, failure_message = ?, completed_at = datetime('now')
    WHERE id = ?
  `).bind(
    item.outcome,
    item.pipelineStageId,
    item.extractedClaimCount,
    item.newAssertionCount,
    item.canonicalWriteSuccessCount,
    item.failureCode,
    item.failureMessage,
    item.runItemId,
  ).run();
}

async function refreshExtractionRunCounters(
  db: D1Database,
  runId: string,
  finalize: boolean,
): Promise<ExtractionRunRow> {
  await db.prepare(`
    UPDATE claim_extraction_runs
    SET selected_count = (SELECT COUNT(*) FROM claim_extraction_run_items WHERE run_id = ?),
        processed_count = (SELECT COUNT(*) FROM claim_extraction_run_items WHERE run_id = ? AND outcome <> 'pending'),
        no_claim_count = (SELECT COUNT(*) FROM claim_extraction_run_items WHERE run_id = ? AND outcome = 'no_claims'),
        failed_count = (SELECT COUNT(*) FROM claim_extraction_run_items WHERE run_id = ? AND outcome = 'failed'),
        extracted_claim_count = (SELECT COALESCE(SUM(extracted_claim_count), 0) FROM claim_extraction_run_items WHERE run_id = ?),
        new_assertion_count = (SELECT COUNT(*) FROM claim_extraction_run_effects WHERE run_id = ? AND assertion_inserted = 1),
        canonical_write_success_count = (SELECT COUNT(*) FROM claim_extraction_run_effects WHERE run_id = ? AND attempt_outcome IN ('inserted', 'reused')),
        status = CASE WHEN ? = 1 THEN CASE
          WHEN (SELECT COUNT(*) FROM claim_extraction_run_items WHERE run_id = ? AND outcome = 'failed') > 0
            THEN 'completed_with_failures' ELSE 'completed' END ELSE status END,
        completed_at = CASE WHEN ? = 1 THEN datetime('now') ELSE completed_at END,
        updated_at = datetime('now')
    WHERE id = ?
  `).bind(
    runId, runId, runId, runId, runId, runId, runId,
    finalize ? 1 : 0, runId, finalize ? 1 : 0, runId,
  ).run();
  const row = await db.prepare(`
    SELECT status, selected_count, processed_count, no_claim_count, failed_count,
           extracted_claim_count, new_assertion_count, canonical_write_success_count
    FROM claim_extraction_runs WHERE id = ?
  `).bind(runId).first<ExtractionRunRow>();
  if (!row) throw new Error(`Extraction run ${runId} disappeared during finalization`);
  return {
    status: row.status,
    selected_count: Number(row.selected_count),
    processed_count: Number(row.processed_count),
    no_claim_count: Number(row.no_claim_count),
    failed_count: Number(row.failed_count),
    extracted_claim_count: Number(row.extracted_claim_count),
    new_assertion_count: Number(row.new_assertion_count),
    canonical_write_success_count: Number(row.canonical_write_success_count),
  };
}

async function markExtractionRunFailed(db: D1Database, runId: string, error: unknown): Promise<void> {
  const message = boundedExtractionError(error);
  await db.prepare(`
    UPDATE claim_extraction_runs
    SET status = 'failed', failure_code = 'run_failed', failure_message = ?,
        completed_at = datetime('now'), updated_at = datetime('now')
    WHERE id = ? AND status = 'running'
  `).bind(message, runId).run();
}

function boundedExtractionError(error: unknown, maximum = 1000): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.substring(0, maximum) || "Unknown extraction failure";
}

// ============================================================
// Pipeline stage tracking
// ============================================================
async function recordPipelineStage(
  db: D1Database,
  feedItemId: number,
  stage: string,
  status: string,
  summary: string,
  error?: string,
): Promise<number | null> {
  try {
    // Check if a record already exists
    const existing = await db.prepare(
      "SELECT id FROM pipeline_stages WHERE feed_item_id = ? AND stage = ?"
    ).bind(feedItemId, stage).first<{ id: number }>();

    if (existing) {
      await db.prepare(
        `UPDATE pipeline_stages
         SET completed_at = datetime('now'), status = ?, result_summary = ?, error_message = ?
         WHERE id = ?`
      ).bind(status, summary, error ?? null, existing.id).run();
      return existing.id;
    } else {
      const result = await db.prepare(
        `INSERT INTO pipeline_stages (feed_item_id, stage, algorithm_version, status, result_summary, error_message, completed_at)
         VALUES (?, ?, ?, ?, ?, ?, datetime('now'))`
      ).bind(feedItemId, stage, ALGORITHM_VERSION, status, summary, error ?? null).run();
      return result.meta.last_row_id == null ? null : Number(result.meta.last_row_id);
    }
  } catch {
    console.error("Claim pipeline stage tracking failed.");
    return null;
  }
}

// ============================================================
// Claim relationship discovery — run after extraction. KC-05G routes this
// work into review-gated canonical relationship proposals; the legacy
// claim_conflicts table is compatibility-only and is never mutated.
// ============================================================
export async function detectClaimConflicts(
  db: D1Database,
): Promise<{ conflictsDetected: number }> {
  const { results } = await db.prepare(
    `SELECT DISTINCT assertion.id
     FROM claim_assertions assertion
     JOIN canonical_claims claim ON claim.id = assertion.canonical_claim_id
     WHERE assertion.created_at >= datetime('now', '-3 days')
       AND assertion.reviewer_state <> 'rejected'
       AND claim.current_state <> 'retired'`
  ).all<{ id: string }>();
  let conflictsDetected = 0;
  for (const assertion of results ?? []) {
    const generated = await generateClaimRelationshipProposals(db, {
      sourceAssertionId: assertion.id,
      maxCandidates: 10,
    });
    conflictsDetected += generated.proposalsCreated;
  }
  return { conflictsDetected };
}

// ============================================================
// Conflict detection helpers
// ============================================================
function detectConflictType(
  textA: string,
  textB: string,
  classA: string,
  classB: string,
): string | null {
  const a = textA.toLowerCase();
  const b = textB.toLowerCase();

  // Vendor claim vs independent finding = potential source disagreement
  if (
    (classA === "official_vendor_claim" && classB === "independent_research_finding") ||
    (classA === "independent_research_finding" && classB === "official_vendor_claim")
  ) {
    return "source_disagreement";
  }

  // Check for direct contradiction signals
  const contradictionWords = [
    /\b(not|no|never|false|incorrect|wrong|misleading|inaccurate)\b/gi,
    /\b(contradict|refute|debunk|disprove|challenge|dispute)\b/gi,
    /\b(however|although|despite|contrary|unlike)\b/gi,
  ];

  let contradictionSignals = 0;
  for (const pattern of contradictionWords) {
    if (pattern.test(a)) contradictionSignals++;
    if (pattern.test(b)) contradictionSignals++;
    pattern.lastIndex = 0;
  }

  if (contradictionSignals >= 2) {
    return "direct_contradiction";
  }

  // Different methodologies or versions
  if (classA !== classB) {
    if (classA === "benchmark_result" || classB === "benchmark_result") {
      return "methodology_difference";
    }
    return "interpretation_difference";
  }

  return null;
}

function assessConflictSeverity(
  classA: string,
  classB: string,
  conflictType: string,
): "low" | "standard" | "high" | "critical" {
  if (conflictType === "direct_contradiction") return "high";
  if (conflictType === "source_disagreement") {
    // Vendor vs independent disagreement is high severity
    if (
      (classA === "official_vendor_claim" && classB === "independent_research_finding") ||
      (classA === "independent_research_finding" && classB === "official_vendor_claim")
    ) {
      return "high";
    }
    return "standard";
  }
  if (conflictType === "methodology_difference") return "standard";
  return "low";
}
