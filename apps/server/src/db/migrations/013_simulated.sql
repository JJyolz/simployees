-- Task 23: simulated (demo) rows are marked on every list the UI shows, not only employees, events and messages.
ALTER TABLE tasks ADD COLUMN simulated INTEGER NOT NULL DEFAULT 0;
ALTER TABLE meetings ADD COLUMN simulated INTEGER NOT NULL DEFAULT 0;
ALTER TABLE knowledge ADD COLUMN simulated INTEGER NOT NULL DEFAULT 0;
ALTER TABLE workflows ADD COLUMN simulated INTEGER NOT NULL DEFAULT 0;
ALTER TABLE workflow_runs ADD COLUMN simulated INTEGER NOT NULL DEFAULT 0;
ALTER TABLE approvals ADD COLUMN simulated INTEGER NOT NULL DEFAULT 0;
