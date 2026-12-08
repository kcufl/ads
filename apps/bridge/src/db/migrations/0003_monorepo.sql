-- 0003_monorepo.sql: Add repo_layout (SINGLE | MONOREPO) and monorepo_packages_json to workspaces

ALTER TABLE workspaces
  ADD COLUMN repo_layout TEXT NOT NULL DEFAULT 'SINGLE'
  CHECK (repo_layout IN ('SINGLE', 'MONOREPO'));

ALTER TABLE workspaces
  ADD COLUMN monorepo_packages_json TEXT;
