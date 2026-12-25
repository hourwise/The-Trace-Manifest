-- Additive migration: store full 17-question Stage 2 TRACE Evidence Dossier
-- separately from the concise 3-paragraph published editorial_analysis.
ALTER TABLE story_clusters ADD COLUMN full_assessment_md TEXT;
