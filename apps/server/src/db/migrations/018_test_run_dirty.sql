-- P0 freshness: whether the worktree had uncommitted changes when a test run started (1), was clean (0), or is
-- unknown (NULL, rows from before this migration). A run on uncommitted changes does not verify a commit.
ALTER TABLE test_runs ADD COLUMN dirty INTEGER;
