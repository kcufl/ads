-- 0004_monorepo_project_type.sql: Allow MONOREPO_FULLSTACK in workspaces.project_type

PRAGMA foreign_keys = OFF;

CREATE TABLE workspaces_new (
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
  created_at TEXT NOT NULL,
  project_type TEXT NOT NULL DEFAULT 'UNITY_GAME' CHECK (project_type IN ('UNITY_GAME', 'WEB_APP', 'MONOREPO_FULLSTACK', 'GENERAL_APP')),
  repo_layout TEXT NOT NULL DEFAULT 'SINGLE' CHECK (repo_layout IN ('SINGLE', 'MONOREPO')),
  monorepo_packages_json TEXT
);

INSERT INTO workspaces_new (
  id, name, repo_path, target_branch, theme_id, room_capacity,
  require_plan_approval, execution_mode, hold_after_sec, hold_action,
  created_at, project_type, repo_layout, monorepo_packages_json
)
SELECT
  id, name, repo_path, target_branch, theme_id, room_capacity,
  require_plan_approval, execution_mode, hold_after_sec, hold_action,
  created_at, project_type, repo_layout, monorepo_packages_json
FROM workspaces;

DROP TABLE workspaces;
ALTER TABLE workspaces_new RENAME TO workspaces;

PRAGMA foreign_keys = ON;
