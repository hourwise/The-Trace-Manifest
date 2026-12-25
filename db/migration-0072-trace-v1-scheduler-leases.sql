-- TRACE V1: durable scheduler leases with explicit stale recovery.
--
-- Candidate only. Apply after the accepted 0071 state. Historical cron_runs
-- rows remain audit evidence and are not used as lease authority.

ALTER TABLE cron_runs ADD COLUMN scheduler_lease_id TEXT;

CREATE TABLE IF NOT EXISTS cron_scheduler_leases (
  lease_id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  run_id INTEGER UNIQUE,
  acquired_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK(status IN ('active', 'released', 'recovered')),
  closed_at TEXT,
  close_reason TEXT,
  recovered_from_lease_id TEXT,
  recovered_from_run_id INTEGER,
  superseded_by_lease_id TEXT,
  FOREIGN KEY (run_id) REFERENCES cron_runs(id) ON DELETE RESTRICT,
  FOREIGN KEY (recovered_from_run_id) REFERENCES cron_runs(id) ON DELETE RESTRICT
);

-- This is the durable same-job authority. At most one active lease can exist
-- for a given job identity; completed and recovered leases remain auditable.
CREATE UNIQUE INDEX IF NOT EXISTS idx_cron_scheduler_leases_active_job
  ON cron_scheduler_leases(job_id)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_cron_scheduler_leases_job_history
  ON cron_scheduler_leases(job_id, acquired_at DESC);

CREATE INDEX IF NOT EXISTS idx_cron_scheduler_leases_expiry
  ON cron_scheduler_leases(status, expires_at);

-- Historical rows have NULL here. New authoritative runs carry their lease
-- linkage, with the partial uniqueness preventing duplicate linkage.
CREATE UNIQUE INDEX IF NOT EXISTS idx_cron_runs_scheduler_lease
  ON cron_runs(scheduler_lease_id)
  WHERE scheduler_lease_id IS NOT NULL;
