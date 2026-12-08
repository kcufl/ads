import {
  getRoleDefinition,
  type BuiltInRoleId,
  type ExecutionPlan,
  type ExecutionPlanNode,
  type OrderTrackType,
  type PipelineStageHook,
  type StaffRecord
} from "@ads/shared-types";

const STAGE_ORDER: PipelineStageHook[] = [
  "PRE_PLAN",
  "PLAN",
  "PRODUCE",
  "POST_PRODUCE",
  "VERIFY",
  "POST_VERIFY"
];

export interface BuildPlanOptions {
  track: OrderTrackType;
  activeStaff: StaffRecord[];
  requirePlanApproval: boolean;
  directStaffId?: string;
  nodeOverrides?: Record<string, boolean>; // nodeId -> included
  targetPackages?: string[];
}

export function buildExecutionPlan(opts: BuildPlanOptions): ExecutionPlan {
  const nodes: ExecutionPlanNode[] = [];
  let seq = 1;

  const pushStaffNode = (staff: StaffRecord, included: boolean, optional: boolean) => {
    const def =
      staff.roleId !== "CUSTOM" ? getRoleDefinition(staff.roleId as BuiltInRoleId) : undefined;
    const nodeId = `node-${staff.roleId.toLowerCase()}-${staff.id}`;
    const finalIncluded =
      opts.nodeOverrides && nodeId in opts.nodeOverrides
        ? Boolean(opts.nodeOverrides[nodeId])
        : included;

    nodes.push({
      nodeId,
      seq: seq++,
      roleId: staff.roleId,
      roleTitle: staff.customRoleName ?? def?.defaultTitle ?? staff.roleId,
      staffId: staff.id,
      staffName: staff.name,
      engine: staff.engine,
      stageHook: staff.stageHook,
      included: finalIncluded,
      optional
    });
  };

  if (opts.track === "DIRECT") {
    const target = opts.activeStaff.find((s) => s.id === opts.directStaffId) ?? opts.activeStaff[0];
    if (target) {
      pushStaffNode(target, true, false);
    }
    return {
      track: opts.track,
      executionMode: "SEQUENTIAL",
      requirePlanApproval: false,
      targetPackages: opts.targetPackages,
      nodes
    };
  }

const PRODUCE_ROLE_PRIORITY: Record<string, number> = {
  DESIGNER: 1,
  SOUND_AUDIO: 2,
  BACKEND_DEV: 3, // 풀스택에서 API·공유타입을 프론트보다 먼저 작성
  DEVELOPER: 4,
  FRONTEND_DEV: 5
};

  for (const stage of STAGE_ORDER) {
    const stageStaff = opts.activeStaff
      .filter((s) => s.stageHook === stage)
      .sort((a, b) => (PRODUCE_ROLE_PRIORITY[a.roleId] ?? 99) - (PRODUCE_ROLE_PRIORITY[b.roleId] ?? 99));
    for (const s of stageStaff) {
      const defaultIncluded = s.enabledTracks.includes(opts.track);
      const isOptional = opts.track === "DEV" && s.roleId === "PLANNER" ? true : true;
      pushStaffNode(s, defaultIncluded, isOptional);
    }

    // 기획 결재 게이트 삽입: PLAN 단계에 포함된 노드가 있고 requirePlanApproval이 true인 경우
    if (stage === "PLAN") {
      const hasIncludedPlan = nodes.some((n) => n.stageHook === "PLAN" && n.included);
      if (hasIncludedPlan && opts.requirePlanApproval) {
        nodes.push({
          nodeId: "gate-plan-review",
          seq: seq++,
          roleId: "PLANNER",
          roleTitle: "PM 기획 결재",
          stageHook: "PM_GATE",
          included: true,
          optional: false
        });
      }
    }
  }

  // 최종 결재 및 병합 노드
  nodes.push({
    nodeId: "gate-final-review",
    seq: seq++,
    roleId: "DEVELOPER",
    roleTitle: "PM 최종 결재",
    stageHook: "PM_GATE",
    included: true,
    optional: false
  });

  nodes.push({
    nodeId: "node-merge",
    seq: seq++,
    roleId: "DEVELOPER",
    roleTitle: "커밋 병합",
    stageHook: "MERGE",
    included: true,
    optional: false
  });

  return {
    track: opts.track,
    executionMode: "SEQUENTIAL",
    requirePlanApproval: opts.requirePlanApproval,
    targetPackages: opts.targetPackages,
    nodes
  };
}
