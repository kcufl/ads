import crypto from "node:crypto";
import {
  getProjectTypeProfile,
  getRoleDefinition,
  type AgentEngineType,
  type BuiltInRoleId,
  type MonorepoPackageInfo,
  type OfficeLayoutV1,
  type OrderTrackType,
  type PipelineStageHook,
  type ProjectType,
  type RepoLayout,
  type RoleId,
  type StaffRecord,
  type StaffState,
  type WorkspaceRecord
} from "@ads/shared-types";
import type { BridgeDatabase } from "../db/database.js";

export function createDefaultOfficeLayout(
  themeId: string,
  roomCapacity: 4 | 6 | 8
): OfficeLayoutV1 {
  const slots: OfficeLayoutV1["slots"] = [
    { slotId: "slot-pm", kind: "PM", x: 1540, y: 380, rotation: 0 }
  ];
  const coords: [number, number][] = [
    [240, 400],
    [620, 500],
    [1000, 400],
    [1000, 720],
    [240, 720],
    [620, 780],
    [1360, 720],
    [1540, 760]
  ];
  for (let i = 0; i < roomCapacity; i++) {
    const [x, y] = coords[i] ?? [300 + i * 160, 540];
    slots.push({ slotId: `slot-${i + 1}`, kind: "STAFF", x, y, rotation: 0 });
  }
  return {
    version: 1,
    theme: { themeId },
    canvas: { width: 1920, height: 1080 },
    slots,
    props: [
      { propId: "prop-whiteboard", kind: "whiteboard", x: 460, y: 180, rotation: 0, z: 1 },
      { propId: "prop-rack", kind: "server_rack", x: 1740, y: 540, rotation: 0, z: 2 }
    ],
    wallBoard: { x: 120, y: 36, width: 1680, height: 120 }
  };
}

export function validateOfficeLayout(
  layout: OfficeLayoutV1,
  roomCapacity: number
): { ok: true } | { ok: false; reason: string } {
  if (!layout || layout.version !== 1) return { ok: false, reason: "layout.version must be 1" };
  const { width, height } = layout.canvas ?? {};
  if (width !== 1920 || height !== 1080) {
    return { ok: false, reason: "canvas must be 1920x1080" };
  }
  const pmSlots = layout.slots.filter((s) => s.kind === "PM");
  if (pmSlots.length !== 1 || pmSlots[0].slotId !== "slot-pm") {
    return { ok: false, reason: "slot-pm must exist exactly once" };
  }
  if (layout.slots.length > roomCapacity + 1) {
    return { ok: false, reason: `slots exceed roomCapacity(${roomCapacity}) + 1` };
  }
  for (const s of layout.slots) {
    if (s.x < 0 || s.x > width || s.y < 0 || s.y > height) {
      return { ok: false, reason: `slot ${s.slotId} out of bounds` };
    }
  }
  for (const p of layout.props) {
    if (p.x < 0 || p.x > width || p.y < 0 || p.y > height) {
      return { ok: false, reason: `prop ${p.propId} out of bounds` };
    }
  }
  return { ok: true };
}

function mapWorkspace(row: Record<string, unknown>): WorkspaceRecord {
  return {
    id: String(row.id),
    name: String(row.name),
    repoPath: String(row.repo_path),
    targetBranch: String(row.target_branch),
    projectType: (row.project_type ? String(row.project_type) : "UNITY_GAME") as ProjectType,
    repoLayout: (row.repo_layout ? String(row.repo_layout) : "SINGLE") as RepoLayout,
    monorepoPackages: row.monorepo_packages_json
      ? (JSON.parse(String(row.monorepo_packages_json)) as MonorepoPackageInfo[])
      : undefined,
    themeId: String(row.theme_id),
    roomCapacity: Number(row.room_capacity) as 4 | 6 | 8,
    requirePlanApproval: Number(row.require_plan_approval) === 1,
    executionMode: String(row.execution_mode) as WorkspaceRecord["executionMode"],
    holdAfterSec: Number(row.hold_after_sec),
    holdAction: String(row.hold_action) as "HOLD" | "REJECT",
    createdAt: String(row.created_at)
  };
}

function mapStaff(row: Record<string, unknown>): StaffRecord {
  return {
    id: String(row.id),
    workspaceId: String(row.workspace_id),
    name: String(row.name),
    roleId: String(row.role_id) as RoleId,
    customRoleName: row.custom_role_name ? String(row.custom_role_name) : undefined,
    stageHook: String(row.stage_hook) as PipelineStageHook,
    engine: String(row.engine) as AgentEngineType,
    responsibility: row.responsibility ? String(row.responsibility) : undefined,
    allowedPaths: row.allowed_paths_json ? JSON.parse(String(row.allowed_paths_json)) : undefined,
    enabledTracks: JSON.parse(String(row.enabled_tracks_json)) as OrderTrackType[],
    timeoutSec: Number(row.timeout_sec),
    deskSlot: row.desk_slot ? String(row.desk_slot) : undefined,
    state: String(row.state) as StaffState
  };
}

export class OfficeStore {
  constructor(private readonly bridgeDb: BridgeDatabase) {}

  public listWorkspaces(): WorkspaceRecord[] {
    const rows = this.bridgeDb.db
      .prepare("SELECT * FROM workspaces ORDER BY created_at DESC")
      .all() as Record<string, unknown>[];
    return rows.map(mapWorkspace);
  }

  public getWorkspace(workspaceId: string): WorkspaceRecord | null {
    const row = this.bridgeDb.db
      .prepare("SELECT * FROM workspaces WHERE id = ?")
      .get(workspaceId) as Record<string, unknown> | undefined;
    return row ? mapWorkspace(row) : null;
  }

  public createWorkspace(input: {
    name: string;
    repoPath: string;
    targetBranch?: string;
    projectType?: ProjectType;
    repoLayout?: RepoLayout;
    monorepoPackages?: MonorepoPackageInfo[];
    themeId?: string;
    roomCapacity?: 4 | 6 | 8;
    requirePlanApproval?: boolean;
  }): WorkspaceRecord {
    const id = `ws-${crypto.randomBytes(4).toString("hex")}`;
    const now = new Date().toISOString();
    const projectType: ProjectType = input.projectType ?? "UNITY_GAME";
    const repoLayout: RepoLayout = input.repoLayout ?? "SINGLE";
    const themeId = input.themeId ?? "wood-classic";
    const roomCapacity = input.roomCapacity ?? 6;
    const layout = createDefaultOfficeLayout(themeId, roomCapacity);

    this.bridgeDb.transaction(() => {
      this.bridgeDb.db
        .prepare(
          `INSERT INTO workspaces
            (id, name, repo_path, target_branch, project_type, repo_layout, monorepo_packages_json, theme_id, room_capacity, require_plan_approval, execution_mode, hold_after_sec, hold_action, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'SEQUENTIAL', 86400, 'HOLD', ?)`
        )
        .run(
          id,
          input.name,
          input.repoPath,
          input.targetBranch ?? "main",
          projectType,
          repoLayout,
          input.monorepoPackages ? JSON.stringify(input.monorepoPackages) : null,
          themeId,
          roomCapacity,
          input.requirePlanApproval === false ? 0 : 1,
          now
        );

      this.bridgeDb.db
        .prepare(
          `INSERT INTO office_layout (workspace_id, background_asset_id, layout_json, updated_at)
           VALUES (?, NULL, ?, ?)`
        )
        .run(id, JSON.stringify(layout), now);
    });

    return this.getWorkspace(id)!;
  }

  public updateWorkspace(
    workspaceId: string,
    patch: Partial<{
      name: string;
      repoPath: string;
      targetBranch: string;
      projectType: ProjectType;
      repoLayout: RepoLayout;
      monorepoPackages: MonorepoPackageInfo[] | null;
      roomCapacity: 4 | 6 | 8;
      requirePlanApproval: boolean;
    }>
  ): WorkspaceRecord {
    const existing = this.getWorkspace(workspaceId);
    if (!existing) throw new Error("WORKSPACE_NOT_FOUND");

    const nextType = patch.projectType ?? existing.projectType;
    const nextLayout =
      patch.repoLayout ??
      (nextType === "MONOREPO_FULLSTACK" ? "MONOREPO" : existing.repoLayout);

    this.bridgeDb.db
      .prepare(
        `UPDATE workspaces SET
           name = ?,
           repo_path = ?,
           target_branch = ?,
           project_type = ?,
           repo_layout = ?,
           monorepo_packages_json = ?,
           room_capacity = ?,
           require_plan_approval = ?
         WHERE id = ?`
      )
      .run(
        patch.name ?? existing.name,
        patch.repoPath ?? existing.repoPath,
        patch.targetBranch ?? existing.targetBranch,
        nextType,
        nextLayout,
        patch.monorepoPackages !== undefined
          ? patch.monorepoPackages
            ? JSON.stringify(patch.monorepoPackages)
            : null
          : existing.monorepoPackages
            ? JSON.stringify(existing.monorepoPackages)
            : null,
        patch.roomCapacity ?? existing.roomCapacity,
        patch.requirePlanApproval !== undefined
          ? patch.requirePlanApproval
            ? 1
            : 0
          : existing.requirePlanApproval
            ? 1
            : 0,
        workspaceId
      );

    return this.getWorkspace(workspaceId)!;
  }

  public deleteWorkspace(workspaceId: string): void {
    const active = this.bridgeDb.db
      .prepare(
        `SELECT id FROM orders WHERE workspace_id = ?
         AND status NOT IN ('DONE','REJECTED','FAILED','CANCELLED') LIMIT 1`
      )
      .get(workspaceId);
    if (active) throw new Error("WORKSPACE_HAS_ACTIVE_ORDER");
    this.bridgeDb.db.prepare("DELETE FROM workspaces WHERE id = ?").run(workspaceId);
  }

  public getOffice(workspaceId: string): {
    workspace: WorkspaceRecord;
    layout: OfficeLayoutV1;
    staff: StaffRecord[];
  } | null {
    const workspace = this.getWorkspace(workspaceId);
    if (!workspace) return null;
    const layoutRow = this.bridgeDb.db
      .prepare("SELECT layout_json FROM office_layout WHERE workspace_id = ?")
      .get(workspaceId) as { layout_json: string } | undefined;
    const layout = layoutRow
      ? (JSON.parse(layoutRow.layout_json) as OfficeLayoutV1)
      : createDefaultOfficeLayout(workspace.themeId, workspace.roomCapacity);
    const staff = this.listStaff(workspaceId);
    return { workspace, layout, staff };
  }

  public saveOfficeLayout(workspaceId: string, layout: OfficeLayoutV1): OfficeLayoutV1 {
    const ws = this.getWorkspace(workspaceId);
    if (!ws) throw new Error("WORKSPACE_NOT_FOUND");
    const check = validateOfficeLayout(layout, ws.roomCapacity);
    if (!check.ok) throw new Error(`INVALID_LAYOUT: ${check.reason}`);

    const now = new Date().toISOString();
    this.bridgeDb.transaction(() => {
      this.bridgeDb.db
        .prepare(
          `INSERT INTO office_layout (workspace_id, background_asset_id, layout_json, updated_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(workspace_id) DO UPDATE SET
             background_asset_id = excluded.background_asset_id,
             layout_json = excluded.layout_json,
             updated_at = excluded.updated_at`
        )
        .run(workspaceId, layout.theme.backgroundAssetId ?? null, JSON.stringify(layout), now);

      this.bridgeDb.db
        .prepare("UPDATE workspaces SET theme_id = ? WHERE id = ?")
        .run(layout.theme.themeId, workspaceId);
    });
    return layout;
  }

  public listStaff(workspaceId: string): StaffRecord[] {
    const rows = this.bridgeDb.db
      .prepare("SELECT * FROM staff WHERE workspace_id = ? ORDER BY state ASC, role_id ASC, name ASC")
      .all(workspaceId) as Record<string, unknown>[];
    return rows.map(mapStaff);
  }

  public getStaff(staffId: string): StaffRecord | null {
    const row = this.bridgeDb.db
      .prepare("SELECT * FROM staff WHERE id = ?")
      .get(staffId) as Record<string, unknown> | undefined;
    return row ? mapStaff(row) : null;
  }

  public createStaff(
    workspaceId: string,
    input: {
      name: string;
      roleId: RoleId;
      customRoleName?: string;
      stageHook?: PipelineStageHook;
      engine?: AgentEngineType;
      responsibility?: string;
      allowedPaths?: string[];
      enabledTracks?: OrderTrackType[];
      timeoutSec?: number;
      deskSlot?: string;
      state?: StaffState;
    }
  ): StaffRecord {
    const ws = this.getWorkspace(workspaceId);
    if (!ws) throw new Error("WORKSPACE_NOT_FOUND");

    const catalogDef =
      input.roleId !== "CUSTOM" ? getRoleDefinition(input.roleId as BuiltInRoleId) : undefined;
    const id = `staff-${crypto.randomBytes(4).toString("hex")}`;
    const state: StaffState = input.state ?? "ACTIVE";
    const stageHook = input.stageHook ?? catalogDef?.defaultStageHook ?? "PRODUCE";
    const engine = input.engine ?? catalogDef?.recommendedEngine ?? "codex-cli";
    const enabledTracks = input.enabledTracks ?? catalogDef?.defaultTracks ?? ["FULL"];
    const responsibility = input.responsibility ?? catalogDef?.defaultResponsibilityTemplate ?? "";
    const profile = getProjectTypeProfile(ws.projectType);
    const profilePaths =
      input.roleId !== "CUSTOM"
        ? profile.defaultAllowedPathsByRole[input.roleId as BuiltInRoleId]
        : undefined;
    const allowedPaths = input.allowedPaths ?? profilePaths ?? catalogDef?.defaultAllowedPaths;
    const timeoutSec = input.timeoutSec ?? 1200;

    // TDD §7.1 Swap 트랜잭션: 기존 ACTIVE → BENCH 먼저 UPDATE 후 신규 ACTIVE INSERT
    this.bridgeDb.transaction(() => {
      if (state === "ACTIVE" && input.roleId !== "CUSTOM") {
        this.bridgeDb.db
          .prepare(
            `UPDATE staff SET state = 'BENCH', desk_slot = NULL
             WHERE workspace_id = ? AND role_id = ? AND state = 'ACTIVE'`
          )
          .run(workspaceId, input.roleId);
      }

      this.bridgeDb.db
        .prepare(
          `INSERT INTO staff
            (id, workspace_id, name, role_id, custom_role_name, stage_hook, engine, responsibility, allowed_paths_json, enabled_tracks_json, timeout_sec, desk_slot, state)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          workspaceId,
          input.name,
          input.roleId,
          input.customRoleName ?? null,
          stageHook,
          engine,
          responsibility,
          allowedPaths ? JSON.stringify(allowedPaths) : null,
          JSON.stringify(enabledTracks),
          timeoutSec,
          input.deskSlot ?? null,
          state
        );
    });

    return this.getStaff(id)!;
  }

  public updateStaff(
    workspaceId: string,
    staffId: string,
    patch: Partial<{
      name: string;
      customRoleName: string;
      stageHook: PipelineStageHook;
      engine: AgentEngineType;
      responsibility: string;
      allowedPaths: string[];
      enabledTracks: OrderTrackType[];
      timeoutSec: number;
      deskSlot: string | null;
      state: StaffState;
    }>
  ): StaffRecord {
    const existing = this.getStaff(staffId);
    if (!existing || existing.workspaceId !== workspaceId) {
      throw new Error("STAFF_NOT_FOUND");
    }

    const nextState = patch.state ?? existing.state;

    this.bridgeDb.transaction(() => {
      if (nextState === "ACTIVE" && existing.roleId !== "CUSTOM" && existing.state !== "ACTIVE") {
        this.bridgeDb.db
          .prepare(
            `UPDATE staff SET state = 'BENCH', desk_slot = NULL
             WHERE workspace_id = ? AND role_id = ? AND state = 'ACTIVE' AND id <> ?`
          )
          .run(workspaceId, existing.roleId, staffId);
      }

      this.bridgeDb.db
        .prepare(
          `UPDATE staff SET
             name = ?,
             custom_role_name = ?,
             stage_hook = ?,
             engine = ?,
             responsibility = ?,
             allowed_paths_json = ?,
             enabled_tracks_json = ?,
             timeout_sec = ?,
             desk_slot = ?,
             state = ?
           WHERE id = ? AND workspace_id = ?`
        )
        .run(
          patch.name ?? existing.name,
          patch.customRoleName ?? existing.customRoleName ?? null,
          patch.stageHook ?? existing.stageHook,
          patch.engine ?? existing.engine,
          patch.responsibility ?? existing.responsibility ?? null,
          patch.allowedPaths !== undefined
            ? JSON.stringify(patch.allowedPaths)
            : existing.allowedPaths
              ? JSON.stringify(existing.allowedPaths)
              : null,
          JSON.stringify(patch.enabledTracks ?? existing.enabledTracks),
          patch.timeoutSec ?? existing.timeoutSec,
          patch.deskSlot !== undefined ? patch.deskSlot : (existing.deskSlot ?? null),
          nextState,
          staffId,
          workspaceId
        );
    });

    return this.getStaff(staffId)!;
  }

  public deleteStaff(workspaceId: string, staffId: string): void {
    const activeNode = this.bridgeDb.db
      .prepare(
        `SELECT n.id FROM order_nodes n
         JOIN orders o ON o.id = n.order_id
         WHERE n.staff_id = ? AND o.workspace_id = ?
           AND o.status NOT IN ('DONE','REJECTED','FAILED','CANCELLED')
         LIMIT 1`
      )
      .get(staffId, workspaceId);
    if (activeNode) {
      throw new Error("STAFF_IN_ACTIVE_ORDER");
    }
    this.bridgeDb.db
      .prepare("DELETE FROM staff WHERE id = ? AND workspace_id = ?")
      .run(staffId, workspaceId);
  }
}
