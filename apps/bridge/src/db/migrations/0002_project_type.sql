-- 0002_project_type.sql: Add project_type column to workspaces (UNITY_GAME | WEB_APP | GENERAL_APP)

ALTER TABLE workspaces
  ADD COLUMN project_type TEXT NOT NULL DEFAULT 'UNITY_GAME'
  CHECK (project_type IN ('UNITY_GAME', 'WEB_APP', 'GENERAL_APP'));
