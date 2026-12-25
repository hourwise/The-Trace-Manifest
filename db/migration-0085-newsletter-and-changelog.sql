-- TRACE-NEWSLETTER (migration-0085):
-- Additive subscriber table for weekly/daily digest signups.
-- Uses deterministic SHA-256 email hashing for idempotent deduplication and
-- random per-subscriber unsubscribe tokens. Zero Cloudflare cron usage:
-- digest compilation and dispatch run locally from Workstation.

CREATE TABLE IF NOT EXISTS newsletter_subscribers (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  email_hash TEXT NOT NULL UNIQUE,
  frequency TEXT NOT NULL DEFAULT 'weekly' CHECK(frequency IN ('weekly','daily')),
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','unsubscribed')),
  unsubscribe_token TEXT NOT NULL UNIQUE,
  source_path TEXT DEFAULT '/subscribe',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  unsubscribed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_newsletter_subscribers_status ON newsletter_subscribers(status, frequency);
