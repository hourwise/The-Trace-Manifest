import {
  EVIDENCE_SCORE_POLICY_VERSION,
  scoreCanonicalClaim,
  scoreStory,
  type ClaimScoringInput,
  type ClaimScore,
  type EvidenceStatus,
  type ScoringAssertion,
  type ScoringConflict,
  type StoryClaimForScoring,
} from "./evidence-scoring";
import { HIGH_IMPACT_EVIDENCE_STATUSES, requiresHumanStatusApproval } from "./evidence-approval";
import { triggerKnowledgeReview } from "./knowledge-change-proposals";
import {
  EVIDENCE_POLICY_CORRECTION_BY,
  buildPublishedStoryGuardStatements,
} from "./published-story-guard";

type RecalculationEvent =
  | "accepted_evidence"
  | "claim_match_accepted"
  | "provenance_changed"
  | "conflict_created"
  | "conflict_reviewed"
  | "correction_recorded"
  | "expiry_reached"
  | "story_withdrawn"
  | "story_superseded"
  | "story_archived"
  | "assertion_admitted"
  | "assertion_rejected"
  | "assertion_review_accepted"
  | "assertion_review_rejected"
  | "assertion_freshness_current"
  | "assertion_freshness_stale"
  | "historical_backfill_initial";

interface ClaimRow {
  id: string;
  current_state: ClaimScoringInput["currentState"];
  materiality: ClaimScoringInput["materiality"];
  claim_class: ClaimScoringInput["claimClass"];
}

interface AssertionRow {
  admission_state: ScoringAssertion["admissionState"];
  reviewer_state: ScoringAssertion["reviewerState"];
  freshness_state: ScoringAssertion["freshnessState"];
  relationship: ScoringAssertion["relationship"];
  source_role: ScoringAssertion["sourceRole"];
  directness: ScoringAssertion["directness"];
  evidence_treatment: ScoringAssertion["evidenceTreatment"];
  provenance_group_id: string | null;
  provenance_origin_type: ScoringAssertion["provenanceOriginType"] | null;
  confidence: number;
}

interface AttachmentRow {
  relationship: "supports" | "qualifies" | "contradicts" | "contextualises";
  confidence: number;
  source_treatment: string;
}

interface ConflictRow {
  source_claim_id: string;
  target_claim_id: string;
  status: string;
  materiality: ClaimScoringInput["materiality"];
}

interface StoryClaimRow {
  story_cluster_id: number;
  canonical_claim_id: string;
  materiality: ClaimScoringInput["materiality"];
}

interface PreviousScoreSnapshot {
  score: number;
  evidence_status: string;
  component_json: string;
}

export interface RecalculateEvidenceInput {
  claimIds?: string[];
  storyIds?: number[];
  triggeringEvent: RecalculationEvent;
  /** Optional stable identity for a replay-safe bootstrap snapshot. */
  snapshotIdentity?: string;
  /** KC-11G splits linked stories into separate durable bounded work units. */
  includeLinkedStories?: boolean;
}

export interface RecalculateEvidenceResult {
  triggeringEvent: RecalculationEvent;
  claimIds: string[];
  storyIds: number[];
  claimSnapshots: number;
  storySnapshots: number;
  statusChanges: number;
  approvalRequests: number;
}

export interface RecalculateExpiredEvidenceOptions {
  limit?: number;
  /** Last canonical claim ID returned by the previous bounded page. */
  cursor?: string | null;
}

export interface RecalculateExpiredEvidenceResult extends RecalculateEvidenceResult {
  processed: number;
  nextCursor: string | null;
  /** Null means the bounded probe found that more work may remain. */
  remaining: number | null;
}

export function deterministicScoreSnapshotId(
  kind: "claim" | "story",
  subjectId: string,
  snapshotIdentity: string,
): string {
  return `score-snapshot:${snapshotIdentity}:${kind}:${subjectId}`;
}

/** Format a stable SHA-256 prefix as an RFC 4122-compatible UUID-shaped ID. */
export async function deterministicScoreApprovalId(snapshotId: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`trace:evidence-score-approval:${snapshotId}`),
  );
  const bytes = new Uint8Array(digest).slice(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const DEFAULT_EXPIRED_EVIDENCE_LIMIT = 25;
const MAX_EXPIRED_EVIDENCE_LIMIT = 100;

function boundedExpiredEvidenceLimit(value: number | undefined): number {
  if (!Number.isInteger(value)) return DEFAULT_EXPIRED_EVIDENCE_LIMIT;
  return Math.min(Math.max(value as number, 1), MAX_EXPIRED_EVIDENCE_LIMIT);
}

function originFromTreatment(treatment: string): ScoringAssertion["provenanceOriginType"] {
  if (treatment.includes("vendor")) return "vendor_statement";
  if (treatment.includes("community") || treatment === "discovery") return "community";
  if (treatment.includes("research")) return "research";
  if (treatment.includes("primary")) return "primary";
  return "unknown";
}

function asPlaceholders(values: string[]): string {
  return values.map(() => "?").join(", ");
}

async function loadPreviousSnapshot(
  db: D1Database,
  kind: "claim" | "story",
  subjectId: string,
): Promise<PreviousScoreSnapshot | null> {
  const table = kind === "claim" ? "canonical_claim_score_snapshots" : "evidence_score_snapshots";
  const subjectColumn = kind === "claim" ? "canonical_claim_id" : "story_cluster_id";
  return db.prepare(`
    SELECT score, evidence_status, component_json
    FROM ${table}
    WHERE ${subjectColumn} = ?
    ORDER BY created_at DESC, rowid DESC
    LIMIT 1
  `).bind(subjectId).first<PreviousScoreSnapshot>();
}

function changedComponentNames(beforeJson: string | null, afterJson: string): string[] {
  if (!beforeJson) return ["initial score components"];
  try {
    const before = JSON.parse(beforeJson) as Record<string, unknown>;
    const after = JSON.parse(afterJson) as Record<string, unknown>;
    return [...new Set([...Object.keys(before), ...Object.keys(after)])]
      .filter((key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]));
  } catch {
    return ["score components"];
  }
}

function explainSnapshot(
  kind: "claim" | "story",
  before: PreviousScoreSnapshot | null,
  afterScore: number,
  afterStatus: string,
  afterComponentJson: string,
  triggeringEvent: string,
): string {
  if (!before) {
    return `Initial ${kind} evidence score ${afterScore} (${afterStatus}) under ${EVIDENCE_SCORE_POLICY_VERSION}; ${triggeringEvent} created the first immutable snapshot.`;
  }
  const changed = changedComponentNames(before.component_json, afterComponentJson);
  const scoreChange = `${before.score} → ${afterScore}`;
  const statusChange = before.evidence_status === afterStatus
    ? `status remains ${afterStatus}`
    : `status changed ${before.evidence_status} → ${afterStatus}`;
  return `${kind} evidence score changed ${scoreChange}; ${statusChange}; changed components: ${changed.length > 0 ? changed.join(", ") : "none"}; recalculated for ${triggeringEvent} under ${EVIDENCE_SCORE_POLICY_VERSION}.`;
}

async function loadClaim(db: D1Database, claimId: string): Promise<ClaimScoringInput | null> {
  const claim = await db.prepare(`
    SELECT id, current_state, materiality, claim_class
    FROM canonical_claims WHERE id = ?
  `).bind(claimId).first<ClaimRow>();
  if (!claim) return null;

  const assertions = await db.prepare(`
    SELECT assertion.admission_state, assertion.reviewer_state,
           assertion.freshness_state, assertion.relationship,
           assertion.source_role, assertion.directness,
           assertion.evidence_treatment, assertion.provenance_group_id,
           groups.origin_type AS provenance_origin_type, assertion.confidence
    FROM claim_assertions assertion
    LEFT JOIN provenance_groups groups ON groups.id = assertion.provenance_group_id
    WHERE assertion.canonical_claim_id = ?
  `).bind(claimId).all<AssertionRow>();

  const attachments = await db.prepare(`
    SELECT attachment.relationship, review.confidence, source.treatment AS source_treatment
    FROM story_claim_evidence_attachments attachment
    JOIN story_related_item_reviews review
      ON review.source_story_id = attachment.story_cluster_id
     AND review.target_feed_item_id = attachment.feed_item_id
     AND review.action = 'attach_evidence'
     AND review.state = 'accepted'
    JOIN feed_items item ON item.id = attachment.feed_item_id
    JOIN sources source ON source.id = item.source_id
    WHERE attachment.canonical_claim_id = ?
      AND attachment.eligibility_state = 'eligible'
  `).bind(claimId).all<AttachmentRow>();

  const conflicts = await db.prepare(`
    SELECT source_claim_id, target_claim_id, status,
           source_claim.materiality AS materiality
    FROM knowledge_claim_conflict_cases conflict
    JOIN canonical_claims source_claim ON source_claim.id = conflict.source_claim_id
    WHERE (source_claim_id = ? OR target_claim_id = ?)
  `).bind(claimId, claimId).all<ConflictRow>();

  const scoringAssertions: ScoringAssertion[] = [
    ...(assertions.results ?? []).map((assertion) => ({
      admissionState: assertion.admission_state,
      reviewerState: assertion.reviewer_state,
      freshnessState: assertion.freshness_state,
      relationship: assertion.relationship,
      sourceRole: assertion.source_role,
      directness: assertion.directness,
      evidenceTreatment: assertion.evidence_treatment,
      provenanceGroupId: assertion.provenance_group_id,
      provenanceOriginType: assertion.provenance_origin_type ?? "unknown",
      confidence: assertion.confidence,
    })),
    ...(attachments.results ?? []).map((attachment) => ({
      admissionState: "admitted" as const,
      reviewerState: "accepted" as const,
      freshnessState: "current" as const,
      relationship: attachment.relationship,
      sourceRole: "evidence" as const,
      directness: "direct" as const,
      evidenceTreatment: "factual_support" as const,
      // An attachment has not passed provenance grouping yet. It can support
      // directness and freshness, but cannot create an independent root.
      provenanceGroupId: null,
      provenanceOriginType: originFromTreatment(attachment.source_treatment),
      confidence: attachment.confidence,
    })),
  ];

  const scoringConflicts: ScoringConflict[] = (conflicts.results ?? [])
    .filter((conflict) => conflict.status === "unresolved" || conflict.status === "acknowledged")
    .map((conflict) => ({ unresolved: true, materiality: conflict.materiality }));

  return {
    id: claim.id,
    currentState: claim.current_state,
    materiality: claim.materiality,
    claimClass: claim.claim_class,
    assertions: scoringAssertions,
    conflicts: scoringConflicts,
  };
}

/** Load and score one claim. KC-11G uses this as one explicit work unit. */
export async function calculateCanonicalClaimEvidenceScore(
  db: D1Database,
  claimId: string,
): Promise<ClaimScore | null> {
  const claim = await loadClaim(db, claimId);
  return claim ? scoreCanonicalClaim(claim) : null;
}

export interface PersistCanonicalStoryScoreInput {
  storyId: number;
  score: number;
  evidenceStatus: EvidenceStatus;
  componentJson: string;
  triggeringEvent: RecalculationEvent;
  snapshotIdentity: string;
}

export interface PersistCanonicalStoryScoreResult {
  snapshotId: string;
  storySnapshots: number;
  statusChanges: number;
  approvalRequests: number;
}

/**
 * Persist one canonical story snapshot and derive all dependent governance
 * writes from the row that actually won the deterministic snapshot identity.
 */
export async function persistCanonicalStoryScore(
  db: D1Database,
  input: PersistCanonicalStoryScoreInput,
): Promise<PersistCanonicalStoryScoreResult> {
  const snapshotId = deterministicScoreSnapshotId("story", String(input.storyId), input.snapshotIdentity);
  const approvalId = await deterministicScoreApprovalId(snapshotId);
  const before = await loadPreviousSnapshot(db, "story", String(input.storyId));
  const explanation = explainSnapshot(
    "story", before, input.score, input.evidenceStatus, input.componentJson, input.triggeringEvent,
  );
  const payloadJson = JSON.stringify({
    policyVersion: EVIDENCE_SCORE_POLICY_VERSION,
    triggeringEvent: input.triggeringEvent,
  });
  const highImpactStatuses = [...HIGH_IMPACT_EVIDENCE_STATUSES]
    .map((status) => `'${status}'`)
    .join(",");
  const currentStory = await db.prepare(
    "SELECT id, evidence_status, publication_status, is_published FROM story_clusters WHERE id = ?",
  ).bind(input.storyId).first<{
    id: number; evidence_status: string; publication_status: string; is_published: number | null;
  }>();
  const updateStatement = db.prepare(`
      UPDATE story_clusters
      SET evidence_status = (
            SELECT snapshot.evidence_status FROM evidence_score_snapshots snapshot WHERE snapshot.id = ?
          ),
          updated_at = datetime('now')
      WHERE id = ?
        AND evidence_status <> (SELECT snapshot.evidence_status FROM evidence_score_snapshots snapshot WHERE snapshot.id = ?)
        AND evidence_status NOT IN (${highImpactStatuses})
        AND (SELECT snapshot.evidence_status FROM evidence_score_snapshots snapshot WHERE snapshot.id = ?)
              NOT IN (${highImpactStatuses})
    `).bind(snapshotId, input.storyId, snapshotId, snapshotId);
  const directUpdateEligible = currentStory
    && !HIGH_IMPACT_EVIDENCE_STATUSES.has(currentStory.evidence_status)
    && !HIGH_IMPACT_EVIDENCE_STATUSES.has(input.evidenceStatus);
  const guardedUpdate = directUpdateEligible
    ? buildPublishedStoryGuardStatements(
        db,
        currentStory,
        { evidence_status: input.evidenceStatus },
        updateStatement,
        {
          correctedBy: EVIDENCE_POLICY_CORRECTION_BY,
          reason: `Evidence recalculated under ${EVIDENCE_POLICY_CORRECTION_BY} (${input.triggeringEvent.replaceAll("_", " ")}).`,
        },
      )
    : [updateStatement];
  const statements = [
    db.prepare(`
      INSERT OR IGNORE INTO evidence_score_snapshots
        (id, story_cluster_id, score, evidence_status, component_json, policy_version, triggering_event)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).bind(
      snapshotId, input.storyId, input.score, input.evidenceStatus,
      input.componentJson, EVIDENCE_SCORE_POLICY_VERSION, input.triggeringEvent,
    ),
    db.prepare(`
      INSERT OR IGNORE INTO evidence_score_snapshot_explanations
        (id, snapshot_kind, snapshot_id, subject_id, before_score, before_evidence_status,
         before_component_json, after_score, after_evidence_status, after_component_json,
         policy_version, triggering_event, explanation)
      VALUES (?, 'story', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      `score-explanation:${snapshotId}`, snapshotId, String(input.storyId),
      before?.score ?? null, before?.evidence_status ?? null, before?.component_json ?? null,
      input.score, input.evidenceStatus, input.componentJson,
      EVIDENCE_SCORE_POLICY_VERSION, input.triggeringEvent, explanation,
    ),
    db.prepare(`
      INSERT OR IGNORE INTO evidence_change_approvals
        (id, change_kind, target_type, target_id, previous_status,
         proposed_status, snapshot_id, state, requested_by, reason,
         payload_json, idempotency_key)
      SELECT ?, 'status_change', 'story_cluster', CAST(story.id AS TEXT), story.evidence_status,
             snapshot.evidence_status, snapshot.id, 'pending', 'system:recalculation',
             explanation.explanation, ?, ?
      FROM evidence_score_snapshots snapshot
      JOIN story_clusters story ON story.id = snapshot.story_cluster_id
      JOIN evidence_score_snapshot_explanations explanation
        ON explanation.snapshot_kind = 'story' AND explanation.snapshot_id = snapshot.id
      WHERE snapshot.id = ?
        AND story.evidence_status <> snapshot.evidence_status
        AND (story.evidence_status IN (${highImpactStatuses})
             OR snapshot.evidence_status IN (${highImpactStatuses}))
    `).bind(approvalId, payloadJson, `status-change:${snapshotId}`, snapshotId),
    ...guardedUpdate,
  ];
  const results = await db.batch(statements);
  return {
    snapshotId,
    storySnapshots: Number(results[0]?.meta.changes ?? 0) > 0 ? 1 : 0,
    approvalRequests: Number(results[2]?.meta.changes ?? 0) > 0 ? 1 : 0,
    statusChanges: Number(results[results.length - 1]?.meta.changes ?? 0) > 0 ? 1 : 0,
  };
}

/** Recompute affected claims/stories from current reviewed D1 state. */
export async function recalculateEvidenceScores(
  db: D1Database,
  input: RecalculateEvidenceInput,
): Promise<RecalculateEvidenceResult> {
  const claimIds = new Set((input.claimIds ?? []).filter(Boolean));
  const storyIds = new Set((input.storyIds ?? []).filter((id) => Number.isInteger(id) && id > 0));

  if (storyIds.size > 0) {
    const ids = [...storyIds];
    const rows = await db.prepare(`
      SELECT story_cluster_id, canonical_claim_id, materiality
      FROM story_claims
      WHERE story_cluster_id IN (${asPlaceholders(ids.map(String))})
    `).bind(...ids).all<StoryClaimRow>();
    for (const row of rows.results ?? []) claimIds.add(row.canonical_claim_id);
  }

  if (claimIds.size > 0 && input.includeLinkedStories !== false) {
    const ids = [...claimIds];
    const rows = await db.prepare(`
      SELECT DISTINCT story_cluster_id
      FROM story_claims
      WHERE canonical_claim_id IN (${asPlaceholders(ids)})
    `).bind(...ids).all<{ story_cluster_id: number }>();
    for (const row of rows.results ?? []) storyIds.add(row.story_cluster_id);
  }

  const claimScores = new Map<string, ReturnType<typeof scoreCanonicalClaim>>();
  for (const claimId of claimIds) {
    const claim = await loadClaim(db, claimId);
    if (claim) claimScores.set(claimId, scoreCanonicalClaim(claim));
  }

  const storyClaims = new Map<number, StoryClaimForScoring[]>();
  if (storyIds.size > 0) {
    const ids = [...storyIds];
    const rows = await db.prepare(`
      SELECT story_cluster_id, canonical_claim_id, materiality
      FROM story_claims
      WHERE story_cluster_id IN (${asPlaceholders(ids.map(String))})
    `).bind(...ids).all<StoryClaimRow>();
    for (const row of rows.results ?? []) {
      const claim = await loadClaim(db, row.canonical_claim_id);
      if (claim) {
        storyClaims.set(row.story_cluster_id, [
          ...(storyClaims.get(row.story_cluster_id) ?? []),
          { ...claim, materiality: row.materiality },
        ]);
      }
    }
  }

  const statements: D1PreparedStatement[] = [];
  const claimSnapshotStatementIndexes: number[] = [];
  const storySnapshotStatementIndexes: number[] = [];
  const statusStatementIndexes: number[] = [];
  const approvalStatementIndexes: number[] = [];
  const snapshotInsert = input.snapshotIdentity ? "INSERT OR IGNORE" : "INSERT";
  for (const score of claimScores.values()) {
    const snapshotId = input.snapshotIdentity
      ? deterministicScoreSnapshotId("claim", score.claimId, input.snapshotIdentity)
      : crypto.randomUUID();
    const componentJson = JSON.stringify(score.components);
    const before = await loadPreviousSnapshot(db, "claim", score.claimId);
    const explanation = explainSnapshot(
      "claim", before, score.score, score.evidenceStatus, componentJson, input.triggeringEvent,
    );
    claimSnapshotStatementIndexes.push(statements.length);
    statements.push(db.prepare(`
      ${snapshotInsert} INTO canonical_claim_score_snapshots
        (id, canonical_claim_id, score, evidence_status, component_json, policy_version, triggering_event)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).bind(
      snapshotId, score.claimId, score.score, score.evidenceStatus,
      componentJson, EVIDENCE_SCORE_POLICY_VERSION, input.triggeringEvent,
    ));
    statements.push(db.prepare(`
      ${snapshotInsert} INTO evidence_score_snapshot_explanations
        (id, snapshot_kind, snapshot_id, subject_id, before_score, before_evidence_status,
         before_component_json, after_score, after_evidence_status, after_component_json,
         policy_version, triggering_event, explanation)
      VALUES (?, 'claim', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      input.snapshotIdentity ? `score-explanation:${snapshotId}` : crypto.randomUUID(), snapshotId, score.claimId,
      before?.score ?? null, before?.evidence_status ?? null, before?.component_json ?? null,
      score.score, score.evidenceStatus, componentJson,
      EVIDENCE_SCORE_POLICY_VERSION, input.triggeringEvent, explanation,
    ));
  }

  let statusChanges = 0;
  let approvalRequests = 0;
  let canonicalStorySnapshots = 0;
  for (const [storyId, claims] of storyClaims) {
    const score = scoreStory(claims);
    const snapshotId = input.snapshotIdentity
      ? deterministicScoreSnapshotId("story", String(storyId), input.snapshotIdentity)
      : crypto.randomUUID();
    const componentJson = JSON.stringify({ claimScores: score.claimScores });
    const before = await loadPreviousSnapshot(db, "story", String(storyId));
    const explanation = explainSnapshot(
      "story", before, score.score, score.evidenceStatus, componentJson, input.triggeringEvent,
    );
    if (input.snapshotIdentity) {
      const persisted = await persistCanonicalStoryScore(db, {
        storyId,
        score: score.score,
        evidenceStatus: score.evidenceStatus,
        componentJson,
        triggeringEvent: input.triggeringEvent,
        snapshotIdentity: input.snapshotIdentity,
      });
      canonicalStorySnapshots += persisted.storySnapshots;
      statusChanges += persisted.statusChanges;
      approvalRequests += persisted.approvalRequests;
      continue;
    }
    storySnapshotStatementIndexes.push(statements.length);
    statements.push(db.prepare(`
      ${snapshotInsert} INTO evidence_score_snapshots
        (id, story_cluster_id, score, evidence_status, component_json, policy_version, triggering_event)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).bind(
      snapshotId, storyId, score.score, score.evidenceStatus,
      componentJson, EVIDENCE_SCORE_POLICY_VERSION, input.triggeringEvent,
    ));
    statements.push(db.prepare(`
      ${snapshotInsert} INTO evidence_score_snapshot_explanations
        (id, snapshot_kind, snapshot_id, subject_id, before_score, before_evidence_status,
         before_component_json, after_score, after_evidence_status, after_component_json,
         policy_version, triggering_event, explanation)
      VALUES (?, 'story', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      input.snapshotIdentity ? `score-explanation:${snapshotId}` : crypto.randomUUID(), snapshotId, String(storyId),
      before?.score ?? null, before?.evidence_status ?? null, before?.component_json ?? null,
      score.score, score.evidenceStatus, componentJson,
      EVIDENCE_SCORE_POLICY_VERSION, input.triggeringEvent, explanation,
    ));
    const currentStory = await db.prepare(
      "SELECT evidence_status, publication_status, is_published FROM story_clusters WHERE id = ?",
    ).bind(storyId).first<{
      evidence_status: string; publication_status: string; is_published: number | null;
    }>();
    if (currentStory && requiresHumanStatusApproval(currentStory.evidence_status, score.evidenceStatus)) {
      approvalStatementIndexes.push(statements.length);
      statements.push(db.prepare(`
        INSERT OR IGNORE INTO evidence_change_approvals
          (id, change_kind, target_type, target_id, previous_status,
           proposed_status, snapshot_id, state, requested_by, reason,
           payload_json, idempotency_key)
        VALUES (?, 'status_change', 'story_cluster', ?, ?, ?, ?, 'pending',
                'system:recalculation', ?, ?, ?)
      `).bind(
        crypto.randomUUID(),
        String(storyId), currentStory.evidence_status,
        score.evidenceStatus, snapshotId, explanation,
        JSON.stringify({ policyVersion: EVIDENCE_SCORE_POLICY_VERSION, triggeringEvent: input.triggeringEvent }),
        `status-change:${storyId}:${score.evidenceStatus}:${input.triggeringEvent}`,
      ));
    } else {
      const updateStatement = db.prepare(`
        UPDATE story_clusters
        SET evidence_status = ?, updated_at = datetime('now')
        WHERE id = ? AND evidence_status <> ?
      `).bind(score.evidenceStatus, storyId, score.evidenceStatus);
      const guarded = buildPublishedStoryGuardStatements(
        db,
        {
          id: storyId,
          evidence_status: currentStory?.evidence_status ?? null,
          publication_status: currentStory?.publication_status ?? null,
          is_published: currentStory?.is_published ?? null,
        },
        { evidence_status: score.evidenceStatus },
        updateStatement,
        {
          correctedBy: EVIDENCE_POLICY_CORRECTION_BY,
          reason: `Evidence recalculated under ${EVIDENCE_POLICY_CORRECTION_BY} (${input.triggeringEvent.replaceAll("_", " ")}).`,
        },
      );
      statusStatementIndexes.push(statements.length + guarded.length - 1);
      statements.push(...guarded);
    }
  }

  if (statements.length > 0) {
    const results = await db.batch(statements);
    const inserted = (indexes: number[]) => indexes.reduce(
      (count, index) => count + (Number(results[index]?.meta.changes ?? 0) > 0 ? 1 : 0), 0,
    );
    const claimSnapshotCount = input.snapshotIdentity ? inserted(claimSnapshotStatementIndexes) : claimScores.size;
    const storySnapshotCount = input.snapshotIdentity
      ? canonicalStorySnapshots + inserted(storySnapshotStatementIndexes)
      : storyClaims.size;
    for (const index of statusStatementIndexes) {
      statusChanges += Number(results[index]?.meta.changes ?? 0) > 0 ? 1 : 0;
    }
    for (const index of approvalStatementIndexes) {
      approvalRequests += Number(results[index]?.meta.changes ?? 0) > 0 ? 1 : 0;
    }
    return {
      triggeringEvent: input.triggeringEvent,
      claimIds: [...claimScores.keys()],
      storyIds: [...storyClaims.keys()],
      claimSnapshots: claimSnapshotCount,
      storySnapshots: storySnapshotCount,
      statusChanges,
      approvalRequests,
    };
  }

  return {
    triggeringEvent: input.triggeringEvent,
    claimIds: [...claimScores.keys()],
    storyIds: [...storyClaims.keys()],
    claimSnapshots: 0,
    storySnapshots: canonicalStorySnapshots,
    statusChanges,
    approvalRequests,
  };
}

/**
 * Scheduled expiry hook with deterministic claim-level paging.
 *
 * Assertions are marked only after the score/review fan-out succeeds. A later
 * transition into `stale` clears that marker through migration 0066, so an
 * unchanged stale assertion is not reconsidered on every scheduled run.
 */
export async function recalculateExpiredEvidence(
  db: D1Database,
  options: RecalculateExpiredEvidenceOptions = {},
): Promise<RecalculateExpiredEvidenceResult> {
  const limit = boundedExpiredEvidenceLimit(options.limit);
  const cursor = options.cursor ?? null;
  const rows = await db.prepare(`
    SELECT canonical_claim_id
    FROM claim_assertions
    WHERE freshness_state = 'stale'
      AND expiry_recalculated_at IS NULL
      AND (? IS NULL OR canonical_claim_id > ?)
    GROUP BY canonical_claim_id
    ORDER BY canonical_claim_id ASC
    LIMIT ?
  `).bind(cursor, cursor, limit).all<{ canonical_claim_id: string }>();
  const claimIds = (rows.results ?? []).map((row) => row.canonical_claim_id);
  if (claimIds.length === 0) {
    return {
      triggeringEvent: "expiry_reached",
      claimIds: [], storyIds: [], claimSnapshots: 0, storySnapshots: 0,
      statusChanges: 0, approvalRequests: 0,
      processed: 0, nextCursor: null, remaining: 0,
    };
  }
  const result = await recalculateEvidenceScores(db, {
    claimIds,
    triggeringEvent: "expiry_reached",
  });
  await triggerKnowledgeReview(db, {
    kind: "expiry_reached",
    claimIds,
    eventId: `scheduled-expiry:${cursor ?? "start"}:${claimIds.at(-1)}`,
  });

  const placeholders = asPlaceholders(claimIds);
  await db.prepare(`
    UPDATE claim_assertions
    SET expiry_recalculated_at = datetime('now')
    WHERE freshness_state = 'stale'
      AND canonical_claim_id IN (${placeholders})
  `).bind(...claimIds).run();

  const nextCursor = claimIds.length === limit ? claimIds.at(-1)! : null;
  const remainingProbe = nextCursor
    ? await db.prepare(`
        SELECT 1 AS present
        FROM claim_assertions
        WHERE freshness_state = 'stale'
          AND expiry_recalculated_at IS NULL
          AND canonical_claim_id > ?
        LIMIT 1
      `).bind(nextCursor).first<{ present: number }>()
    : null;
  return {
    ...result,
    processed: claimIds.length,
    nextCursor,
    remaining: remainingProbe ? null : 0,
  };
}
