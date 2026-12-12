-- Task 19 review: the last merge outcome per worktree, shown in the Code tab (not only as a toast).
ALTER TABLE workspaces ADD COLUMN last_merge_status TEXT; -- merged | refused | conflicts
ALTER TABLE workspaces ADD COLUMN last_merge_note TEXT;
ALTER TABLE workspaces ADD COLUMN last_merge_at TEXT;
