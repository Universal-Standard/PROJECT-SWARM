-- Additive migration for the canonical version manager. Run before deploying
-- code that writes these columns. Stop and reconcile duplicate version numbers
-- if the unique index cannot be created (do not delete historical snapshots).
BEGIN;
ALTER TABLE workflow_versions
  ADD COLUMN IF NOT EXISTS parent_version_id VARCHAR,
  ADD COLUMN IF NOT EXISTS tag TEXT,
  ADD COLUMN IF NOT EXISTS execution_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS success_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS success_rate INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS avg_duration INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS total_duration BIGINT NOT NULL DEFAULT 0;

-- Preserve a previously written rounded average as best available cumulative
-- duration for any existing metadata rows. New executions use the exact sum.
UPDATE workflow_versions
SET total_duration = avg_duration::BIGINT * execution_count
WHERE total_duration = 0 AND avg_duration > 0 AND execution_count > 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'workflow_versions'::regclass
      AND conname = 'workflow_versions_parent_version_id_fk'
  ) THEN
    ALTER TABLE workflow_versions
      ADD CONSTRAINT workflow_versions_parent_version_id_fk
      FOREIGN KEY (parent_version_id)
      REFERENCES workflow_versions(id) ON DELETE SET NULL;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_workflow_versions_unique_version
  ON workflow_versions(workflow_id, version);
COMMIT;
