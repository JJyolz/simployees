-- P1: recovery replay is scoped. A journaled call records the workspace it ran in, and a recovery activation records
-- the activation it continues, so a finished call is answered from the journal only inside that recovery lineage and
-- in the same workspace. Rows from before this migration have no workspace: they are never replayed, and an uncertain
-- one still holds every identical call until the CEO decides.
ALTER TABLE tool_ops ADD COLUMN workspace TEXT;
ALTER TABLE activations ADD COLUMN recovers_activation_id TEXT;
