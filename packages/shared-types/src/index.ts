export * from "./roleCatalog.js";

import type {
  AgentEngineType,
  MonorepoPackageInfo,
  OrderTrackType,
  PipelineStageHook,
  ProjectType,
  RepoLayout,
  RoleId
} from "./roleCatalog.js";

export type ExecutionMode = "SEQUENTIAL" | "PARALLEL";

export interface ExecutionModeOptionMeta {
  mode: ExecutionMode;
  label: string;
  available: boolean;
  statusBadge?: string;
}

export const EXECUTION_MODE_OPTIONS: ExecutionModeOptionMeta[] = [
  { mode: "SEQUENTIAL", label: "순차 실행 (기본)", available: true },
  {
    mode: "PARALLEL",
    label: "병렬 실행",
    available: false,
    statusBadge: "개발 전 · 차후 업데이트 예정"
  }
];

export type OrderStatus =
  | "QUEUED"
  | "PLANNING"
  | "PLAN_REVIEW"
  | "PRODUCING"
  | "INTEGRATING"
  | "VERIFYING"
  | "REVIEW_READY"
  | "REVISING"
  | "MERGING"
  | "ON_HOLD"
  | "DONE"
  | "REJECTED"
  | "FAILED"
  | "CANCELLING"
  | "CANCELLED";

export const TERMINAL_ORDER_STATUSES: ReadonlySet<OrderStatus> = new Set([
  "DONE",
  "REJECTED",
  "FAILED",
  "CANCELLED"
]);

export const RUNNING_ORDER_STATUSES: ReadonlySet<OrderStatus> = new Set([
  "PLANNING",
  "PLAN_REVIEW",
  "PRODUCING",
  "INTEGRATING",
  "VERIFYING",
  "REVIEW_READY",
  "REVISING",
  "MERGING",
  "CANCELLING"
]);

export type NodeStatus =
  | "PENDING"
  | "RUNNING"
  | "WAITING_PM"
  | "DONE"
  | "REVISING"
  | "FAILED"
  | "SKIPPED";

export type StaffState = "ACTIVE" | "BENCH";

export type ArtifactKind =
  | "SPRITE_ATLAS"
  | "SPRITE_GIF"
  | "UNITY_VIDEO_MP4"
  | "UNITY_LOG"
  | "ROLE_REPORT_MD"
  | "OFFICE_ASSET";

export interface WorkspaceRecord {
  id: string;
  name: string;
  repoPath: string;
  targetBranch: string;
  projectType: ProjectType;
  repoLayout: RepoLayout;
  monorepoPackages?: MonorepoPackageInfo[];
  themeId: string;
  roomCapacity: 4 | 6 | 8;
  requirePlanApproval: boolean;
  executionMode: ExecutionMode;
  holdAfterSec: number;
  holdAction: "HOLD" | "REJECT";
  createdAt: string;
}

export interface OfficeLayoutV1 {
  version: 1;
  theme: { themeId: string; backgroundAssetId?: string };
  canvas: { width: 1920; height: 1080 };
  slots: {
    slotId: string;
    kind: "PM" | "STAFF";
    x: number;
    y: number;
    rotation: 0 | 90 | 180 | 270;
    staffId?: string;
  }[];
  props: {
    propId: string;
    kind: string;
    assetId?: string;
    x: number;
    y: number;
    rotation: 0 | 90 | 180 | 270;
    z: number;
  }[];
  wallBoard: { x: number; y: number; width: number; height: number };
}

export interface StaffRecord {
  id: string;
  workspaceId: string;
  name: string;
  roleId: RoleId;
  customRoleName?: string;
  stageHook: PipelineStageHook;
  engine: AgentEngineType;
  responsibility?: string;
  allowedPaths?: string[];
  enabledTracks: OrderTrackType[];
  timeoutSec: number;
  deskSlot?: string;
  state: StaffState;
}

export interface ExecutionPlanNode {
  nodeId: string;
  seq: number;
  roleId: RoleId;
  roleTitle: string;
  staffId?: string;
  staffName?: string;
  engine?: AgentEngineType;
  stageHook: PipelineStageHook | "PM_GATE" | "RECORD" | "MERGE";
  included: boolean;
  optional: boolean;
}

export interface ExecutionPlan {
  track: OrderTrackType;
  executionMode: ExecutionMode;
  requirePlanApproval: boolean;
  targetPackages?: string[];
  nodes: ExecutionPlanNode[];
}

export interface OrderRecord {
  id: string;
  workspaceId: string;
  title: string;
  instruction: string;
  track: OrderTrackType;
  status: OrderStatus;
  statusRevision: number;
  queueSeq?: number;
  attempt: number;
  executionPlan: ExecutionPlan;
  baseSha?: string;
  workSha?: string;
  candidateSha?: string;
  mergedSha?: string;
  targetShaAtVerify?: string;
  errorCode?: string;
  progressPercent: number;
  heldFromStatus?: OrderStatus;
  awaitingSince?: string;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  summary?: OrderResultSummary;
}

export interface OrderFlowNode {
  nodeId: string;
  orderId: string;
  seq: number;
  roleId: RoleId;
  staffId?: string;
  engine?: AgentEngineType;
  stageHook: PipelineStageHook | "PM_GATE" | "RECORD" | "MERGE";
  status: NodeStatus;
  attempt: number;
  startedAt?: string;
  finishedAt?: string;
  durationMs?: number;
  errorCode?: string;
  included: boolean;
}

export interface RevisionRequestPayload {
  commandId: string;
  expectedRevision: number;
  targetNodeId: string;
  feedback: string;
}

export interface OrderResultSummary {
  orderId: string;
  track: OrderTrackType;
  finalStatus: OrderStatus;
  checklist: { text: string; done: boolean }[];
  filesChanged: number;
  linesAdded: number;
  linesRemoved: number;
  candidateSha?: string;
  mergedSha?: string;
  artifacts: {
    artifactId: string;
    kind: string;
    label?: string;
    url?: string;
    availability: "AVAILABLE" | "EXPIRED";
  }[];
  revisions: { attempt: number; feedback: string; at: string }[];
}

export interface DeskLiveStatus {
  staffId: string;
  roleTitle: string;
  workState: "IDLE" | "WORKING" | "DONE_STEP" | "WAITING_PM" | "ERROR";
  currentTaskBubble: string;
  stepStartedAt?: string;
}

export interface OfficeLiveOverlayState {
  workspaceId: string;
  activeOrder?: {
    orderId: string;
    title: string;
    track: OrderTrackType;
    status: OrderStatus;
    progressPercent: number;
    startedAt: string;
    finishedAt?: string;
    mergedSha?: string;
    completedBannerVisible: boolean;
  };
  queuedOrderCount: number;
  deskLiveStatus: Record<string, DeskLiveStatus>;
  pmApprovalGate?: {
    gateType: "PLAN_REVIEW" | "REVIEW_READY";
    orderId: string;
    attemptId: string;
    expectedRevision: number;
    commandIdSeed: string;
    title: string;
    summaryText: string;
    candidateSha?: string;
    hasVideo?: boolean;
    revisionTargetNodes: { nodeId: string; label: string }[];
    reminder?: boolean;
    onHold?: boolean;
  };
  failure?: {
    orderId: string;
    nodeId: string;
    errorCode: string;
    oneLine: string;
    retryable: boolean;
  };
}

export interface RecordingResultJson {
  status: "OK" | "FAILED";
  errorCode: string | null;
  candidateSha: string;
  unityVersion: string;
  scene: string;
  video: {
    path: string;
    durationSec: number;
    fps: number;
    width: number;
    height: number;
  };
  logs: {
    build: string;
    player: string;
  };
  startedAt: string;
  finishedAt: string;
}

export interface RepoMapV1 {
  version: 1;
  generatedAt: string;
  baseSha?: string;
  monorepo?: {
    isMonorepo: boolean;
    tool?: "pnpm" | "npm" | "turbo" | "directory";
    packages: MonorepoPackageInfo[];
  };
  scripts: { path: string; types: string[]; hash: string }[];
  prefabs: { path: string; hash: string }[];
  scenes: { path: string; hash: string }[];
  generatedSprites: { charId: string; atlas: string; manifest: string }[];
}

export interface PreflightCheckItem {
  id: string;
  label: string;
  status: "OK" | "WARN" | "MISSING";
  version?: string;
  message?: string;
}

export interface PreflightReport {
  checkedAt: string;
  ok: boolean;
  items: PreflightCheckItem[];
  unityVersions: string[];
  engines: Record<
    AgentEngineType,
    { ok: boolean; version?: string; message?: string }
  >;
}

export interface OrderEventRecord {
  id: number;
  orderId: string;
  at: string;
  type: string;
  fromStatus?: string;
  toStatus?: string;
  message?: string;
}

export interface ChatMessageRecord {
  id: number;
  workspaceId: string;
  staffId?: string;
  role: "PM" | "AGENT";
  body: string;
  attachmentArtifactId?: string;
  convertedOrderId?: string;
  createdAt: string;
}

export interface ArtifactRecord {
  artifactId: string;
  workspaceId: string;
  orderId: string;
  attemptId: string;
  staffId?: string;
  roleId?: string;
  kind: ArtifactKind;
  label?: string;
  url: string;
  sha256?: string;
  availability: "AVAILABLE" | "EXPIRED";
  expiresAt?: string;
}
