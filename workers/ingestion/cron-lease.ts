import type { D1Database } from "@cloudflare/workers-types";

// Cloudflare Cron Trigger invocations currently have a maximum wall-clock
// duration of 15 minutes. TRACE's shortest recurrence is every 30 minutes,
// so the lease must outlive a legitimate invocation while expiring before the
// next half-hour opportunity.
export const CRON_LEASE_TIMEOUT_SECONDS = 20 * 60;

// Bounded, auditable reason stored on a run whose lease expired without the
// holder reporting a terminal outcome.
export const CRON_LEASE_EXPIRED_MESSAGE = "scheduler lease expired without completion";

const CRON_JOB_IDS: Readonly<Record<string, string>> = Object.freeze({
  "*/30 * * * *": "trace-ingestion:tier-a",
  "0 6 * * *": "trace-ingestion:tier-b",
  "0 9 * * *": "trace-ingestion:daily-processing",
  "0 12 * * *": "trace-ingestion:tier-c",
  "0 18 * * *": "trace-ingestion:source-health",
});

export type CronRunStatus = "completed" | "failed";

export interface CronLeaseHandle {
  jobId: string;
  leaseId: string;
  runId: number;
  acquiredAt: string;
  expiresAt: string;
}

export interface CronLeaseAcquireOptions {
  now?: Date;
  leaseId?: string;
  staleTimeoutSeconds?: number;
}

export interface CronRunCompletion {
  status: CronRunStatus;
  errorMessage?: string | null;
  itemsProcessed: number;
  itemsFailed: number;
  itemsRejected: number;
  itemsSkipped: number;
  outcomeDetail?: string | null;
  now?: Date;
}

export function cronJobId(cronExpression: string): string | null {
  return CRON_JOB_IDS[cronExpression] ?? null;
}

export async function acquireCronLease(
  db: D1Database,
  cronExpression: string,
  options: CronLeaseAcquireOptions = {},
): Promise<CronLeaseHandle | null> {
  const jobId = cronJobId(cronExpression);
  if (!jobId) {
    return null;
  }

  // This is the actual acquisition/execution timestamp. It deliberately does
  // not use a cron event's nominal scheduled timestamp, which could make a
  // delayed invocation appear stale before it starts.
  const acquisitionTime = options.now ?? new Date();
  const acquiredAt = acquisitionTime.toISOString();
  const timeoutSeconds = options.staleTimeoutSeconds ?? CRON_LEASE_TIMEOUT_SECONDS;
  const expiresAt = new Date(acquisitionTime.getTime() + timeoutSeconds * 1000).toISOString();
  const leaseId = options.leaseId ?? crypto.randomUUID();

  const results = await db.batch([
    // An expired lease proves its holder can no longer report an outcome, so
    // the run that lease owns is settled here before authority is released.
    // The lease linkage identifies the exact run: one lease owns at most one
    // authoritative run, so no other holder's run can match. The status guard
    // keeps completed history intact.
    db.prepare(`
      UPDATE cron_runs
      SET completed_at = ?,
          status = 'failed',
          error_message = ?
      WHERE status = 'running'
        AND scheduler_lease_id = (
          SELECT lease_id
          FROM cron_scheduler_leases
          WHERE job_id = ?
            AND status = 'active'
            AND expires_at <= ?
            AND run_id IS NOT NULL
          LIMIT 1
        )
    `).bind(acquiredAt, CRON_LEASE_EXPIRED_MESSAGE, jobId, acquiredAt),
    // Expired authority is closed explicitly and linked to the replacement
    // lease. Live authority is untouched and remains blocking.
    db.prepare(`
      UPDATE cron_scheduler_leases
      SET status = 'recovered',
          closed_at = ?,
          close_reason = 'stale_timeout',
          superseded_by_lease_id = ?
      WHERE job_id = ?
        AND status = 'active'
        AND expires_at <= ?
    `).bind(acquiredAt, leaseId, jobId, acquiredAt),
    // The partial unique index makes this a durable atomic authority
    // decision. The prior row is copied into the new lease for auditability.
    db.prepare(`
      INSERT INTO cron_scheduler_leases (
        lease_id,
        job_id,
        acquired_at,
        expires_at,
        status,
        recovered_from_lease_id,
        recovered_from_run_id
      )
      SELECT ?, ?, ?, ?, 'active', prior.lease_id, prior.run_id
      FROM (SELECT 1 AS marker) AS seed
      LEFT JOIN (
        SELECT lease_id, run_id
        FROM cron_scheduler_leases
        WHERE job_id = ?
          AND status = 'recovered'
          AND superseded_by_lease_id = ?
        ORDER BY closed_at DESC
        LIMIT 1
      ) AS prior ON 1 = 1
      WHERE NOT EXISTS (
        SELECT 1
        FROM cron_scheduler_leases
        WHERE job_id = ? AND status = 'active'
      )
    `).bind(leaseId, jobId, acquiredAt, expiresAt, jobId, leaseId, jobId),
    // Only the invocation that owns the active lease creates an executing
    // running audit row. Historical cron_runs rows are never consulted.
    db.prepare(`
      INSERT INTO cron_runs (cron_expression, scheduler_lease_id, status)
      SELECT ?, ?, 'running'
      WHERE EXISTS (
        SELECT 1
        FROM cron_scheduler_leases
        WHERE lease_id = ? AND job_id = ? AND status = 'active'
      )
    `).bind(cronExpression, leaseId, leaseId, jobId),
    // Link the lease to the authoritative integer cron_runs ID before the
    // batch commits, without relying on a second authority decision.
    db.prepare(`
      UPDATE cron_scheduler_leases
      SET run_id = (
        SELECT id FROM cron_runs WHERE scheduler_lease_id = ?
      )
      WHERE lease_id = ? AND job_id = ? AND status = 'active'
    `).bind(leaseId, leaseId, jobId),
  ]);

  const leaseInsert = results[2]?.meta.changes ?? 0;
  const runInsert = results[3]?.meta.changes ?? 0;
  const leaseLink = results[4]?.meta.changes ?? 0;
  if (leaseInsert === 0) return null;
  if (runInsert !== 1 || leaseLink !== 1) {
    const cleanupAt = new Date().toISOString();
    await db.batch([
      db.prepare(`
        UPDATE cron_runs
        SET completed_at = ?, status = 'failed', error_message = 'scheduler lease binding failed'
        WHERE scheduler_lease_id = ? AND status = 'running'
      `).bind(cleanupAt, leaseId),
      db.prepare(`
        UPDATE cron_scheduler_leases
        SET status = 'recovered', closed_at = ?, close_reason = 'binding_failed'
        WHERE lease_id = ? AND job_id = ? AND status = 'active'
      `).bind(cleanupAt, leaseId, jobId),
    ]);
    throw new Error("scheduler lease could not bind an authoritative run ID");
  }

  const runId = await db.prepare(
    "SELECT run_id FROM cron_scheduler_leases WHERE lease_id = ? AND job_id = ? AND status = 'active'"
  ).bind(leaseId, jobId).first<{ run_id: number | null }>();
  if (!runId?.run_id) {
    throw new Error("scheduler lease acquired without an authoritative run ID");
  }

  return { jobId, leaseId, runId: runId.run_id, acquiredAt, expiresAt };
}

export async function completeCronLease(
  db: D1Database,
  lease: CronLeaseHandle,
  completion: CronRunCompletion,
): Promise<void> {
  const closedAt = (completion.now ?? new Date()).toISOString();
  const closeReason = completion.status === "completed" ? "terminal_completed" : "terminal_failed";

  await db.batch([
    db.prepare(`
      UPDATE cron_runs
      SET completed_at = ?,
          status = ?,
          error_message = ?,
          items_processed = ?,
          items_failed = ?,
          items_rejected = ?,
          items_skipped = ?,
          outcome_detail = ?
      WHERE id = ?
        AND scheduler_lease_id = ?
        AND status = 'running'
    `).bind(
      closedAt,
      completion.status,
      completion.errorMessage ?? null,
      completion.itemsProcessed,
      completion.itemsFailed,
      completion.itemsRejected,
      completion.itemsSkipped,
      completion.outcomeDetail ?? null,
      lease.runId,
      lease.leaseId,
    ),
    db.prepare(`
      UPDATE cron_scheduler_leases
      SET status = 'released', closed_at = ?, close_reason = ?
      WHERE lease_id = ? AND job_id = ? AND run_id = ? AND status = 'active'
        AND EXISTS (
          SELECT 1
          FROM cron_runs
          WHERE id = ? AND scheduler_lease_id = ? AND status = ?
        )
    `).bind(
      closedAt,
      closeReason,
      lease.leaseId,
      lease.jobId,
      lease.runId,
      lease.runId,
      lease.leaseId,
      completion.status,
    ),
  ]);
}
