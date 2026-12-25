/**
 * EDITORIAL-05: wording for story-targeted deterministic extraction in the
 * Review Queue. These helpers only describe Worker responses; eligibility and
 * writes are decided by `/admin/extract-cluster-claims`. Rule-extracted claims
 * come from the retained feed excerpt and stay proposed: admission needs a full
 * source capture (Knowledge Continuity) and a reviewer decision.
 */

export type ExtractionEligibility = "eligible" | "link_pending" | "linked" | "no_claims_found" | "no_current_claims" | "missing_source_content" | "ineligible_status";

export interface StoryExtractionPlan {
  clusterId: number;
  members: Array<{ feedItemId: number; title: string; ingestionStatus: string; eligibility: ExtractionEligibility; previousStage: string | null }>;
  eligibleCount: number;
}

export interface StoryExtractionRunResponse {
  plan: StoryExtractionPlan;
  run: { newAssertionCount: number; extractedClaimCount: number; failedCount: number; noClaimCount: number; storyLinksCreated: number; inactiveClaimsSkipped?: number } | null;
  items: Array<{ feedItemId: number; outcome: "extracted" | "no_claims" | "failed"; extractedClaimCount: number; failureCode: string | null }>;
}

/** The single state the panel shows, in the order an editor must act on it. */
export type StoryExtractionState =
  | "ready"              // at least one item can be extracted or linked now
  | "linked"             // every extracted claim is already linked to this story
  | "no_claims_found"    // extraction completed and genuinely found no claims
  | "no_current_claims"  // extracted claims exist but are corrected, superseded or retired
  | "missing_source"     // nothing usable: no retained excerpt to read
  | "ineligible"         // only archived, rejected or duplicate items
  | "no_sources"         // the story has no linked feed items
  | "extracted"          // a run just produced proposed claims
  | "failed";            // an operational failure; nothing is implied about the source

export interface StoryExtractionView {
  state: StoryExtractionState;
  message: string;
  canRun: boolean;
}

const ELIGIBILITY_LABEL: Record<ExtractionEligibility, string> = {
  eligible: "ready to extract",
  link_pending: "extracted; claims to link",
  linked: "extracted; claims linked",
  no_claims_found: "extracted; no claims found",
  no_current_claims: "extracted; claims no longer current",
  missing_source_content: "no retained excerpt",
  ineligible_status: "not eligible",
};

export function eligibilityLabel(eligibility: ExtractionEligibility): string {
  return ELIGIBILITY_LABEL[eligibility];
}

export function describeExtractionPlan(plan: StoryExtractionPlan, canRun: boolean): StoryExtractionView {
  const members = plan.members;
  if (members.length === 0) {
    return { state: "no_sources", canRun: false, message: "This story has no linked feed items, so there is nothing to extract. Link a source before reviewing evidence." };
  }
  if (plan.eligibleCount > 0) {
    return {
      state: "ready",
      canRun,
      message: `${plan.eligibleCount} of ${members.length} linked item${members.length === 1 ? "" : "s"} can be extracted or linked. Extraction reads only the retained title and excerpt and proposes claims for review; claims an item already has are linked to this story, not extracted again. Nothing is admitted.${canRun ? "" : " A publisher must run it."}`,
    };
  }
  if (members.some((member) => member.eligibility === "linked")) {
    return { state: "linked", canRun: false, message: "The extracted claims from this story's sources are already linked to it. Proposed claims still need a full source capture and reviewer decisions before they are evidence." };
  }
  if (members.some((member) => member.eligibility === "no_current_claims")) {
    return { state: "no_current_claims", canRun: false, message: "Claims were extracted from this story's sources, but they are corrected, superseded or retired, so they are not linked. Review the current claims or capture the full source." };
  }
  if (members.some((member) => member.eligibility === "no_claims_found")) {
    return { state: "no_claims_found", canRun: false, message: "Deterministic extraction has already read this story's retained excerpts and found no claim patterns. Claims can still come from a full source capture." };
  }
  if (members.some((member) => member.eligibility === "missing_source_content")) {
    return { state: "missing_source", canRun: false, message: "The linked items have no retained excerpt to read. Capture the full source through Knowledge Continuity before extracting claims." };
  }
  return { state: "ineligible", canRun: false, message: "The linked items are archived, rejected or duplicates and are not read by extraction." };
}

export function describeExtractionRun(response: StoryExtractionRunResponse): StoryExtractionView {
  if (!response.run) {
    return { ...describeExtractionPlan(response.plan, false), canRun: false };
  }
  if (response.run.failedCount > 0) {
    return { state: "failed", canRun: false, message: `Extraction failed for ${response.run.failedCount} item${response.run.failedCount === 1 ? "" : "s"}. This is an operational failure, not a finding about the source; see the extraction run ledger.` };
  }
  if (response.run.extractedClaimCount === 0) {
    return { state: "no_claims_found", canRun: false, message: "Extraction read the retained excerpts and found no claim patterns. Claims can still come from a full source capture." };
  }
  const links = response.run.storyLinksCreated;
  const inactive = response.run.inactiveClaimsSkipped ?? 0;
  return {
    state: "extracted",
    canRun: false,
    message: `${response.run.extractedClaimCount} claim${response.run.extractedClaimCount === 1 ? "" : "s"} from the retained excerpt were processed (${response.run.newAssertionCount} newly proposed, ${links} new story link${links === 1 ? "" : "s"}${inactive ? `; ${inactive} not linked because ${inactive === 1 ? "it is" : "they are"} corrected, superseded or retired` : ""}). Linked claims are pending: admission needs a full source capture and a reviewer decision.`,
  };
}

/** Mirrors the Worker: counts are present only when verified from the ledger. */
export type StoryExtractionCommitted =
  | { status: "verified"; runId: string; newAssertionCount: number; reusedClaimCount: number; storyLinksCreated: number; completedItemCount: number }
  | { status: "unavailable"; runId: string };

type VerifiedCommitted = Extract<StoryExtractionCommitted, { status: "verified" }>;

/** Counts are trusted only from a complete verified record; anything else is unknown. */
function verifiedCommitted(committed: StoryExtractionCommitted | undefined): VerifiedCommitted | null {
  if (committed?.status !== "verified") return null;
  const counts = [committed.newAssertionCount, committed.reusedClaimCount, committed.storyLinksCreated, committed.completedItemCount];
  return typeof committed.runId === "string" && counts.every((value) => Number.isInteger(value) && value >= 0) ? committed : null;
}

/** Error codes from the Worker route, worded for the editor. */
export function describeExtractionError(status: number, code: string | undefined, committed?: StoryExtractionCommitted): string {
  if (code === "cluster_retired") return "This story is withdrawn or superseded; extraction is not available.";
  if (code === "cluster_too_large") return "This story links more feed items than one targeted extraction reads. Nothing was processed.";
  if (code === "cluster_not_found") return "This story no longer exists.";
  if (code === "selection_stale") {
    const changed = "The story or its sources changed during extraction (withdrawn, superseded or unlinked), and the run stopped.";
    // Only verified accounting may say what did or did not change; missing or
    // unavailable accounting is unknown, never zero.
    const verified = verifiedCommitted(committed);
    if (!verified) {
      const run = typeof committed?.runId === "string" ? `extraction run ${committed.runId}` : "the latest extraction run";
      return `${changed} What had already been written could not be verified: earlier changes may have been committed before the refusal. Inspect ${run} in the extraction audit before acting again.`;
    }
    committed = verified;
    const writes = committed.newAssertionCount + committed.storyLinksCreated + committed.reusedClaimCount + committed.completedItemCount;
    if (writes === 0) return `${changed} No claim, assertion or story link was changed (verified in extraction run ${committed.runId}). Reload before acting again.`;
    return `${changed} Earlier changes were committed before the refusal (${committed.newAssertionCount} new assertion${committed.newAssertionCount === 1 ? "" : "s"}, ${committed.storyLinksCreated} story link${committed.storyLinksCreated === 1 ? "" : "s"}, ${committed.completedItemCount} item${committed.completedItemCount === 1 ? "" : "s"} completed). Inspect extraction run ${committed.runId} in the extraction audit before acting again.`;
  }
  if (status === 403) return "Only a publisher can run extraction.";
  return `Extraction is unavailable (HTTP ${status}). Nothing is implied about the source.`;
}

/**
 * Claims exist but none is admitted: rule extraction from a feed excerpt
 * gives a metadata-only source version without locators, so the claims wait
 * for a full capture and reviewer decisions. Publication rules are unchanged.
 */
export function governanceNote(claimCount: number, admittedAssertionCount: number): string | null {
  if (claimCount === 0 || admittedAssertionCount > 0) return null;
  return "No assertion is admitted yet. Claims extracted from a feed excerpt have no full source version or locators; capture the source through Knowledge Continuity and record reviewer decisions before treating them as evidence.";
}
