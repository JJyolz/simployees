-- The company skill library. Imported skills are untrusted text: stored and shown, never executed.
CREATE TABLE skills (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  instructions TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  enabled INTEGER NOT NULL DEFAULT 1,
  source TEXT NOT NULL DEFAULT 'created', -- created | imported
  untrusted INTEGER NOT NULL DEFAULT 0, -- 1 for imported
  reviewed_at TEXT, -- when the CEO marked an untrusted skill reviewed
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX skills_name ON skills(lower(name));

-- The text of every version before the current one.
CREATE TABLE skill_versions (
  skill_id TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  instructions TEXT NOT NULL,
  created_at TEXT NOT NULL, -- when this version was replaced
  PRIMARY KEY (skill_id, version)
);

CREATE TABLE employee_skills (
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  skill_id TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
  PRIMARY KEY (employee_id, skill_id)
);

CREATE TABLE department_skills (
  department_id TEXT NOT NULL REFERENCES departments(id) ON DELETE CASCADE,
  skill_id TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
  PRIMARY KEY (department_id, skill_id)
);

-- MCP servers are registry entries (data only). NEXUS never starts or connects to them; adapters that support MCP
-- (Claude, Task 21) receive the assigned entries.
CREATE TABLE mcp_servers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  transport TEXT NOT NULL, -- stdio | http
  command TEXT, -- stdio: plain executable name or absolute path
  args TEXT NOT NULL DEFAULT '[]', -- JSON string[]
  url TEXT, -- http: http(s) URL
  enabled INTEGER NOT NULL DEFAULT 1,
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE employee_mcp (
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  mcp_id TEXT NOT NULL REFERENCES mcp_servers(id) ON DELETE CASCADE,
  PRIMARY KEY (employee_id, mcp_id)
);

-- Advanced Agent Studio settings.
ALTER TABLE employees ADD COLUMN tools_disabled TEXT NOT NULL DEFAULT '[]'; -- JSON string[]
ALTER TABLE employees ADD COLUMN memory_enabled INTEGER NOT NULL DEFAULT 1;
ALTER TABLE employees ADD COLUMN working_dir TEXT;
