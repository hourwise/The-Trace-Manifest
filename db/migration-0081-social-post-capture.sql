-- TRACE V1 CONTENT-READY-03: manual social-post capture.
--
-- 0024 created social_signals for a submitted URL and a reviewer reason. That
-- is not enough to retain a post: the editor's copy of the post text, the
-- publication time, and an identity that survives tracking parameters all
-- belong to the record that a reviewer later reads.
--
-- Two different URLs can name the same post (?utm_source=…, old.reddit.com,
-- redd.it, twitter.com/x.com). canonical_url keeps the exact URL the editor
-- submitted because it is the original reference; post_identity_key is the
-- normalised platform/post identity used only for de-duplication, so two
-- different posts are never merged and the same post is never stored twice.
-- Rows captured before this migration keep NULL and are never backfilled:
-- their URL was never normalised, and a guess could conflate two posts.
--
-- post_text is the editor's copy of what the post said. It is retained as
-- supplied and is never independently verified by TRACE; there is deliberately
-- no column that could mark it verified.
--
-- related_story_cluster_id already exists in 0024. story_linked_by/at record
-- which reviewer associated an approved signal with a story, so an association
-- can never appear without a named human. Linking writes no claim, assertion,
-- feed item or publication state.
--
-- Forward-only and additive.
ALTER TABLE social_signals ADD COLUMN post_text TEXT;
ALTER TABLE social_signals ADD COLUMN platform_post_id TEXT;
ALTER TABLE social_signals ADD COLUMN post_identity_key TEXT;
ALTER TABLE social_signals ADD COLUMN story_linked_by TEXT;
ALTER TABLE social_signals ADD COLUMN story_linked_at TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_social_signals_post_identity_key
  ON social_signals(post_identity_key)
  WHERE post_identity_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_social_signals_related_story
  ON social_signals(related_story_cluster_id)
  WHERE related_story_cluster_id IS NOT NULL;
