-- 0001_init.sql: AI Dev Story v3.6 initial SQLite schema

CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  repo_path TEXT NOT NULL,
  target_branch TEXT NOT NULL,
  theme_id TEXT NOT NULL,
  room_capacity INTEGER NOT NULL CHECK (room_capacity IN (4, 6, 8)),
  require_plan_approval INTEGER NOT NULL DEFAULT 1,
  execution_mode TEXT NOT NULL DEFAULT 'SEQUENTIAL',
  hold_after_sec INTEGER NOT NULL DEFAULT 86400,
  hold_action TEXT NOT NULL DEFAULT 'HOLD' CHECK (hold_action IN ('HOLD', 'REJECT')),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS office_layout (
  workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  background_asset_id TEXT,
  layout_json TEXT NOT NULL CHECK (json_valid(layout_json)),
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS staff (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  role_id TEXT NOT NULL,
  custom_role_name TEXT,
  stage_hook TEXT NOT NULL,
  engine TEXT NOT NULL,
  responsibility TEXT,
  allowed_paths_json TEXT,
  enabled_tracks_json TEXT NOT NULL,
  timeout_sec INTEGER NOT NULL DEFAULT 1200,
  desk_slot TEXT,
  state TEXT NOT NULL CHECK (state IN ('ACTIVE', 'BENCH'))
);

-- 직군당 ACTIVE 1명 보장 (CUSTOM은 제외)
CREATE UNIQUE INDEX IF NOT EXISTS ux_staff_active_role
  ON staff(workspace_id, role_id)
  WHERE state = 'ACTIVE' AND role_id <> 'CUSTOM';

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  instruction TEXT NOT NULL,
  track TEXT NOT NULL,
  status TEXT NOT NULL,
  status_revision INTEGER NOT NULL DEFAULT 0,
  queue_seq INTEGER,
  attempt INTEGER NOT NULL DEFAULT 1,
  execution_plan_json TEXT NOT NULL CHECK (json_valid(execution_plan_json)),
  base_sha TEXT,
  work_sha TEXT,
  candidate_sha TEXT,
  merged_sha TEXT,
  target_sha_at_verify TEXT,
  error_code TEXT,
  progress_percent INTEGER NOT NULL DEFAULT 0,
  held_from_status TEXT,
  awaiting_since TEXT,
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  summary_json TEXT
);

CREATE INDEX IF NOT EXISTS ix_orders_ws_status
  ON orders(workspace_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS order_nodes (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  role_id TEXT NOT NULL,
  staff_id TEXT REFERENCES staff(id) ON DELETE SET NULL,
  stage_hook TEXT NOT NULL,
  status TEXT NOT NULL,
  attempt INTEGER NOT NULL DEFAULT 1,
  included INTEGER NOT NULL DEFAULT 1,
  started_at TEXT,
  finished_at TEXT,
  duration_ms INTEGER,
  error_code TEXT,
  UNIQUE(order_id, seq, attempt)
);

CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  gate_type TEXT NOT NULL,
  attempt_id TEXT NOT NULL,
  candidate_sha TEXT,
  decision TEXT NOT NULL CHECK (decision IN ('APPROVE', 'REVISE', 'REJECT')),
  target_node_id TEXT,
  feedback TEXT,
  decided_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS artifacts (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  attempt_id TEXT NOT NULL,
  staff_id TEXT,
  role_id TEXT,
  kind TEXT NOT NULL,
  label TEXT,
  path TEXT NOT NULL,
  sha256 TEXT,
  availability TEXT NOT NULL DEFAULT 'AVAILABLE',
  expires_at TEXT
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  staff_id TEXT REFERENCES staff(id) ON DELETE SET NULL,
  role TEXT NOT NULL CHECK (role IN ('PM', 'AGENT')),
  body TEXT NOT NULL,
  attachment_artifact_id TEXT,
  converted_order_id TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS commands (
  command_id TEXT PRIMARY KEY,
  order_id TEXT,
  type TEXT NOT NULL,
  result_json TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS order_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  at TEXT NOT NULL,
  type TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT,
  message TEXT
);
