-- TRACE living evidence (migration-0094):
-- Additive independent-test records attached to a published story. A test is
-- reviewed by a publisher before it can support a grade; a contradicting test
-- never lowers a grade automatically. Existing tables are unchanged.
CREATE TABLE IF NOT EXISTS story_independent_tests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  story_id INTEGER NOT NULL REFERENCES story_clusters(id) ON DELETE CASCADE,
  feed_item_id INTEGER REFERENCES feed_items(id) ON DELETE SET NULL,
  url TEXT NOT NULL,
  tester TEXT NOT NULL,
  hardware TEXT NOT NULL,
  settings TEXT NOT NULL,
  result TEXT NOT NULL,
  claim_tested TEXT NOT NULL,
  supports TEXT NOT NULL CHECK(supports IN ('supports','contradicts','mixed')),
  state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','accepted','rejected')),
  reviewed_by TEXT,
  reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(story_id, url),
  CHECK((state = 'pending') OR (reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS idx_story_independent_tests_story
  ON story_independent_tests(story_id, state, supports);
CREATE INDEX IF NOT EXISTS idx_story_independent_tests_review
  ON story_independent_tests(state, reviewed_at);
