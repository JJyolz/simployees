-- Task 21: Claude Agent SDK adapter.
-- An MCP entry the CEO explicitly trusted beyond the default launch rules (confirmed as an escalation).
ALTER TABLE mcp_servers ADD COLUMN allow_interpreter INTEGER NOT NULL DEFAULT 0; -- stdio command may be a shell/script interpreter
ALTER TABLE mcp_servers ADD COLUMN allow_private INTEGER NOT NULL DEFAULT 0; -- http url may be loopback or a private address

-- Running totals a Claude session last reported; a resumed session's result carries them, so a turn's usage is the difference.
CREATE TABLE claude_usage_totals (
  provider_session_id TEXT PRIMARY KEY,
  cost_usd REAL NOT NULL,
  input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);
