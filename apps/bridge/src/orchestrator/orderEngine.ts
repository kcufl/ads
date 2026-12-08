import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  RUNNING_ORDER_STATUSES,
  TERMINAL_ORDER_STATUSES,
  type ArtifactKind,
  type ArtifactRecord,
  type DeskLiveStatus,
  type ExecutionPlan,
  type ExecutionPlanNode,
  type NodeStatus,
  type OfficeLiveOverlayState,
  type OrderEventRecord,
  type OrderFlowNode,
  type OrderRecord,
  type OrderResultSummary,
  type OrderStatus,
  type OrderTrackType,
  type RevisionRequestPayload
} from "@ads/shared-types";
import type { AdapterRegistry } from "../adapters/adapterRegistry.js";
import type { BridgeConfig } from "../config.js";
import type { BridgeDatabase } from "../db/database.js";
import { GitGuard } from "../git/gitGuard.js";
import { verifyRecordingOutput } from "../runners/recordingVerifier.js";
import { runSpriteGenPipeline } from "../runners/spriteGenRunner.js";
import { checkDiskLimits } from "../system/diskGuard.js";
import type { OfficeStore } from "../workspace/officeStore.js";
import { buildRepoMap, saveRepoMap } from "../workspace/repoMapIndexer.js";
import { buildExecutionPlan } from "./planBuilder.js";
import { Semaphore } from "./semaphore.js";

export interface LiveUpdateListener {
  (workspaceId: string, state: OfficeLiveOverlayState): void;
}

export interface LogLineEvent {
  workspaceId: string;
  orderId: string;
  nodeId: string;
  roleTitle: string;
  line: string;
  at: string;
}

export interface LogLineListener {
  (ev: LogLineEvent): void;
}

export class StaleRevisionError extends Error {
  public readonly statusCode = 409;
  public readonly code = "STALE_REVISION";
  constructor(msg = "STALE_REVISION") {
    super(msg);
  }
}

function mapOrder(row: Record<string, unknown>): OrderRecord {
  return {
    id: String(row.id),
    workspaceId: String(row.workspace_id),
    title: String(row.title),
    instruction: String(row.instruction),
    track: String(row.track) as OrderTrackType,
    status: String(row.status) as OrderStatus,
    statusRevision: Number(row.status_revision),
    queueSeq: row.queue_seq !== null && row.queue_seq !== undefined ? Number(row.queue_seq) : undefined,
    attempt: Number(row.attempt),
    executionPlan: JSON.parse(String(row.execution_plan_json)) as ExecutionPlan,
    baseSha: row.base_sha ? String(row.base_sha) : undefined,
    workSha: row.work_sha ? String(row.work_sha) : undefined,
    candidateSha: row.candidate_sha ? String(row.candidate_sha) : undefined,
    mergedSha: row.merged_sha ? String(row.merged_sha) : undefined,
    targetShaAtVerify: row.target_sha_at_verify ? String(row.target_sha_at_verify) : undefined,
    errorCode: row.error_code ? String(row.error_code) : undefined,
    progressPercent: Number(row.progress_percent ?? 0),
    heldFromStatus: row.held_from_status ? (String(row.held_from_status) as OrderStatus) : undefined,
    awaitingSince: row.awaiting_since ? String(row.awaiting_since) : undefined,
    createdAt: String(row.created_at),
    startedAt: row.started_at ? String(row.started_at) : undefined,
    finishedAt: row.finished_at ? String(row.finished_at) : undefined,
    summary: row.summary_json ? (JSON.parse(String(row.summary_json)) as OrderResultSummary) : undefined
  };
}

function mapNode(row: Record<string, unknown>): OrderFlowNode {
  return {
    nodeId: String(row.id),
    orderId: String(row.order_id),
    seq: Number(row.seq),
    roleId: String(row.role_id) as OrderFlowNode["roleId"],
    staffId: row.staff_id ? String(row.staff_id) : undefined,
    stageHook: String(row.stage_hook) as OrderFlowNode["stageHook"],
    status: String(row.status) as NodeStatus,
    attempt: Number(row.attempt),
    startedAt: row.started_at ? String(row.started_at) : undefined,
    finishedAt: row.finished_at ? String(row.finished_at) : undefined,
    durationMs: row.duration_ms !== null && row.duration_ms !== undefined ? Number(row.duration_ms) : undefined,
    errorCode: row.error_code ? String(row.error_code) : undefined,
    included: Number(row.included) === 1
  };
}

export class OrderEngine {
  private readonly heavySemaphore: Semaphore;
  private readonly gitGuard = new GitGuard();
  private readonly abortControllers = new Map<string, AbortController>();
  private readonly deskBubbles = new Map<string, Record<string, DeskLiveStatus>>();
  private readonly orderElapsedActiveMs = new Map<string, number>();
  private readonly lastReminderAt = new Map<string, number>();
  private readonly liveListeners = new Set<LiveUpdateListener>();
  private readonly logListeners = new Set<LogLineListener>();
  private readonly debounceTimers = new Map<string, NodeJS.Timeout>();
  private holdTimer: NodeJS.Timeout | null = null;
  public skipFfprobeForTesting = false;

  constructor(
    private readonly bridgeDb: BridgeDatabase,
    private readonly officeStore: OfficeStore,
    private readonly adapters: AdapterRegistry,
    private readonly config: BridgeConfig
  ) {
    this.heavySemaphore = new Semaphore(config.globalHeavyJobLimit);
  }

  public onLiveUpdate(listener: LiveUpdateListener): () => void {
    this.liveListeners.add(listener);
    return () => this.liveListeners.delete(listener);
  }

  public onLogLine(listener: LogLineListener): () => void {
    this.logListeners.add(listener);
    return () => this.logListeners.delete(listener);
  }

  private emitLogLine(ev: LogLineEvent): void {
    for (const listener of this.logListeners) {
      listener(ev);
    }
  }

  public getOrderLogSnapshot(workspaceId: string, orderId: string): {
    events: OrderEventRecord[];
    files: { name: string; content: string }[];
  } {
    const events = this.getOrderEvents(orderId, 100).reverse();
    const orderDir = this.getOrderDir(workspaceId, orderId);
    const files: { name: string; content: string }[] = [];
    if (fs.existsSync(orderDir)) {
      const scan = (dir: string) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            scan(full);
          } else if (entry.name.endsWith(".log") || entry.name === "last_message.md") {
            try {
              const raw = fs.readFileSync(full, "utf-8");
              const tail = raw.split(/\r?\n/).slice(-120).join("\n");
              files.push({
                name: path.relative(orderDir, full).replace(/\\/g, "/"),
                content: tail
              });
            } catch {
              // ignore transient read error
            }
          }
        }
      };
      scan(orderDir);
    }
    return { events, files };
  }

  public startSchedulers(): void {
    if (this.holdTimer) return;
    this.holdTimer = setInterval(() => {
      this.checkExpiredApprovals();
    }, 60_000);
  }

  public stopSchedulers(): void {
    if (this.holdTimer) {
      clearInterval(this.holdTimer);
      this.holdTimer = null;
    }
    for (const ac of this.abortControllers.values()) ac.abort();
    this.abortControllers.clear();
  }

  public recoverOnStartup(): number {
    const activeRows = this.bridgeDb.db
      .prepare(
        `SELECT * FROM orders WHERE status IN ('PLANNING','PRODUCING','INTEGRATING','VERIFYING','REVISING','MERGING','CANCELLING')`
      )
      .all() as Record<string, unknown>[];

    let recovered = 0;
    const now = new Date().toISOString();
    for (const row of activeRows) {
      const order = mapOrder(row);
      const nextStatus: OrderStatus = order.status === "CANCELLING" ? "CANCELLED" : "FAILED";
      const errCode = order.status === "CANCELLING" ? null : "BRIDGE_RESTARTED";
      this.bridgeDb.transaction(() => {
        this.bridgeDb.db
          .prepare(
            `UPDATE orders SET status = ?, status_revision = status_revision + 1, error_code = ?, finished_at = ?
             WHERE id = ?`
          )
          .run(nextStatus, errCode, now, order.id);
        this.insertEvent(
          order.id,
          "RECOVERED",
          order.status,
          nextStatus,
          "브릿지 재시작으로 중단된 작업을 복구했습니다."
        );
      });
      recovered++;
    }
    return recovered;
  }

  public previewPlan(
    workspaceId: string,
    track: OrderTrackType,
    directStaffId?: string,
    nodeOverrides?: Record<string, boolean>,
    requirePlanApprovalOverride?: boolean,
    targetPackages?: string[]
  ): ExecutionPlan {
    const ws = this.officeStore.getWorkspace(workspaceId);
    if (!ws) throw new Error("WORKSPACE_NOT_FOUND");
    const activeStaff = this.officeStore.listStaff(workspaceId).filter((s) => s.state === "ACTIVE");
    return buildExecutionPlan({
      track,
      activeStaff,
      requirePlanApproval: requirePlanApprovalOverride ?? ws.requirePlanApproval,
      directStaffId,
      nodeOverrides,
      targetPackages
    });
  }

  public listOrders(workspaceId: string, filter?: { status?: string; q?: string }): OrderRecord[] {
    let sql = "SELECT * FROM orders WHERE workspace_id = ?";
    const params: unknown[] = [workspaceId];
    if (filter?.status && filter.status !== "ALL") {
      sql += " AND status = ?";
      params.push(filter.status);
    }
    if (filter?.q) {
      sql += " AND (title LIKE ? OR instruction LIKE ? OR id LIKE ?)";
      const like = `%${filter.q}%`;
      params.push(like, like, like);
    }
    sql += " ORDER BY created_at DESC";
    const rows = this.bridgeDb.db.prepare(sql).all(...(params as string[])) as Record<
      string,
      unknown
    >[];
    return rows.map(mapOrder);
  }

  public getOrder(orderId: string): OrderRecord | null {
    const row = this.bridgeDb.db.prepare("SELECT * FROM orders WHERE id = ?").get(orderId) as
      | Record<string, unknown>
      | undefined;
    return row ? mapOrder(row) : null;
  }

  public getOrderFlow(orderId: string): OrderFlowNode[] {
    const rows = this.bridgeDb.db
      .prepare("SELECT * FROM order_nodes WHERE order_id = ? ORDER BY attempt ASC, seq ASC")
      .all(orderId) as Record<string, unknown>[];
    return rows.map(mapNode);
  }

  public getOrderEvents(orderId: string, limit = 50): OrderEventRecord[] {
    const rows = this.bridgeDb.db
      .prepare("SELECT * FROM order_events WHERE order_id = ? ORDER BY id DESC LIMIT ?")
      .all(orderId, limit) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: Number(r.id),
      orderId: String(r.order_id),
      at: String(r.at),
      type: String(r.type),
      fromStatus: r.from_status ? String(r.from_status) : undefined,
      toStatus: r.to_status ? String(r.to_status) : undefined,
      message: r.message ? String(r.message) : undefined
    }));
  }

  public listRecentWorkspaceEvents(workspaceId: string, limit = 20): OrderEventRecord[] {
    const rows = this.bridgeDb.db
      .prepare(
        `SELECT e.* FROM order_events e
         JOIN orders o ON o.id = e.order_id
         WHERE o.workspace_id = ?
         ORDER BY e.id DESC LIMIT ?`
      )
      .all(workspaceId, limit) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: Number(r.id),
      orderId: String(r.order_id),
      at: String(r.at),
      type: String(r.type),
      fromStatus: r.from_status ? String(r.from_status) : undefined,
      toStatus: r.to_status ? String(r.to_status) : undefined,
      message: r.message ? String(r.message) : undefined
    }));
  }

  public listArtifacts(orderId: string): ArtifactRecord[] {
    const rows = this.bridgeDb.db
      .prepare("SELECT * FROM artifacts WHERE order_id = ? ORDER BY id ASC")
      .all(orderId) as Record<string, unknown>[];
    return rows.map((r) => ({
      artifactId: String(r.id),
      workspaceId: String(r.workspace_id),
      orderId: String(r.order_id),
      attemptId: String(r.attempt_id),
      staffId: r.staff_id ? String(r.staff_id) : undefined,
      roleId: r.role_id ? String(r.role_id) : undefined,
      kind: String(r.kind) as ArtifactKind,
      label: r.label ? String(r.label) : undefined,
      url: `/artifacts/${String(r.id)}`,
      sha256: r.sha256 ? String(r.sha256) : undefined,
      availability: String(r.availability) as "AVAILABLE" | "EXPIRED",
      expiresAt: r.expires_at ? String(r.expires_at) : undefined
    }));
  }

  public getArtifactFile(artifactId: string): {
    workspaceId: string;
    path: string;
    kind: string;
    availability: string;
  } | null {
    const row = this.bridgeDb.db
      .prepare("SELECT workspace_id, path, kind, availability FROM artifacts WHERE id = ?")
      .get(artifactId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      workspaceId: String(row.workspace_id),
      path: String(row.path),
      kind: String(row.kind),
      availability: String(row.availability)
    };
  }

  public createOrder(input: {
    workspaceId: string;
    commandId: string;
    title: string;
    instruction: string;
    track: OrderTrackType;
    directStaffId?: string;
    nodeOverrides?: Record<string, boolean>;
    requirePlanApproval?: boolean;
    targetPackages?: string[];
  }): OrderRecord {
    // 멱등성 확인
    const existingCmd = this.getCommandResult<OrderRecord>(input.commandId);
    if (existingCmd) return existingCmd;

    const disk = checkDiskLimits(this.config);
    if (!disk.ok) throw new Error(disk.code ?? "DISK_LIMIT");

    const plan = this.previewPlan(
      input.workspaceId,
      input.track,
      input.directStaffId,
      input.nodeOverrides,
      input.requirePlanApproval,
      input.targetPackages
    );

    const now = new Date().toISOString();
    const dateStamp = now.slice(0, 10).replace(/-/g, "");
    const orderId = `ORD-${dateStamp}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`;

    const order = this.bridgeDb.transaction(() => {
      const seqRow = this.bridgeDb.db
        .prepare("SELECT COALESCE(MAX(queue_seq), 0) + 1 AS next_seq FROM orders WHERE workspace_id = ?")
        .get(input.workspaceId) as { next_seq: number };
      const queueSeq = Number(seqRow.next_seq);

      this.bridgeDb.db
        .prepare(
          `INSERT INTO orders
            (id, workspace_id, title, instruction, track, status, status_revision, queue_seq, attempt, execution_plan_json, progress_percent, created_at)
           VALUES (?, ?, ?, ?, ?, 'QUEUED', 0, ?, 1, ?, 0, ?)`
        )
        .run(
          orderId,
          input.workspaceId,
          input.title,
          input.instruction,
          input.track,
          queueSeq,
          JSON.stringify(plan),
          now
        );

      for (const node of plan.nodes) {
        this.bridgeDb.db
          .prepare(
            `INSERT INTO order_nodes
              (id, order_id, seq, role_id, staff_id, stage_hook, status, attempt, included)
             VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`
          )
          .run(
            `${orderId}:${node.nodeId}:1`,
            orderId,
            node.seq,
            node.roleId,
            node.staffId ?? null,
            node.stageHook,
            node.included ? "PENDING" : "SKIPPED",
            node.included ? 1 : 0
          );
      }

      this.insertEvent(orderId, "ORDER_CREATED", null, "QUEUED", `오더 생성: ${input.title}`);
      const created = this.getOrder(orderId)!;
      this.saveCommandResult(input.commandId, orderId, "CREATE_ORDER", created);
      return created;
    });

    // 감사 사본 00_order.json 기록
    const orderDir = this.getOrderDir(input.workspaceId, orderId);
    fs.mkdirSync(orderDir, { recursive: true });
    fs.writeFileSync(
      path.join(orderDir, "00_order.json"),
      JSON.stringify({ orderId, title: input.title, instruction: input.instruction, plan }, null, 2),
      "utf-8"
    );

    this.emitLiveUpdate(input.workspaceId, true);
    void this.pumpQueue(input.workspaceId);
    return order;
  }

  public async pumpQueue(workspaceId: string): Promise<void> {
    const runningRow = this.bridgeDb.db
      .prepare(
        `SELECT id FROM orders WHERE workspace_id = ?
         AND status IN ('PLANNING','PLAN_REVIEW','PRODUCING','INTEGRATING','VERIFYING','REVIEW_READY','REVISING','MERGING','CANCELLING')
         LIMIT 1`
      )
      .get(workspaceId);
    if (runningRow) return;

    const nextRow = this.bridgeDb.db
      .prepare(
        `SELECT id FROM orders WHERE workspace_id = ? AND status = 'QUEUED'
         ORDER BY queue_seq ASC LIMIT 1`
      )
      .get(workspaceId) as { id: string } | undefined;
    if (!nextRow) return;

    await this.runOrderFromStart(nextRow.id);
  }

  private async runOrderFromStart(orderId: string): Promise<void> {
    const order = this.getOrder(orderId);
    if (!order || order.status !== "QUEUED") return;
    const ws = this.officeStore.getWorkspace(order.workspaceId);
    if (!ws) return;

    // worktree 생성 (git repo인 경우)
    const worktreeDir = this.getWorktreeDir(order.workspaceId, order.id);
    const isGitRepo = fs.existsSync(path.join(ws.repoPath, ".git"));
    let baseSha: string | undefined;
    if (isGitRepo) {
      try {
        const wt = await this.gitGuard.createOrderWorktree({
          repoPath: ws.repoPath,
          targetBranch: ws.targetBranch,
          orderId: order.id,
          worktreeDir
        });
        baseSha = wt.baseSha;
        // repo-map.json 갱신
        const repoMap = buildRepoMap(ws.repoPath, baseSha, ws.projectType);
        saveRepoMap(this.config.dataRoot, ws.id, repoMap);
      } catch (err) {
        this.markOrderFailed(order.id, "GIT_WORKTREE_FAILED", String(err));
        return;
      }
    }

    const now = new Date().toISOString();
    this.bridgeDb.transaction(() => {
      this.bridgeDb.db
        .prepare(
          `UPDATE orders SET status = 'PLANNING', status_revision = status_revision + 1,
             base_sha = ?, started_at = ? WHERE id = ? AND status = 'QUEUED'`
        )
        .run(baseSha ?? null, now, order.id);
      this.insertEvent(order.id, "ORDER_STARTED", "QUEUED", "PLANNING", "오더 실행 시작");
    });
    this.emitLiveUpdate(order.workspaceId, true);

    await this.executeNodes(order.id, 0);
  }

  private async executeNodes(orderId: string, startIndex: number, feedback?: string): Promise<void> {
    const order = this.getOrder(orderId);
    if (!order) return;
    const ws = this.officeStore.getWorkspace(order.workspaceId);
    if (!ws) return;

    const ac = new AbortController();
    this.abortControllers.set(orderId, ac);

    const nodes = order.executionPlan.nodes;
    const worktreeDir = fs.existsSync(this.getWorktreeDir(ws.id, order.id))
      ? this.getWorktreeDir(ws.id, order.id)
      : ws.repoPath;
    const orderDir = this.getOrderDir(ws.id, order.id);

    try {
      for (let i = startIndex; i < nodes.length; i++) {
        if (ac.signal.aborted) return;
        const node = nodes[i];
        if (!node.included) continue;

        const progress = Math.min(95, Math.round(((i + 1) / nodes.length) * 100));

        // PM 게이트 처리
        if (node.stageHook === "PM_GATE") {
          const gateStatus: OrderStatus =
            node.nodeId === "gate-plan-review" ? "PLAN_REVIEW" : "REVIEW_READY";
          const now = new Date().toISOString();
          this.bridgeDb.transaction(() => {
            this.updateNodeStatus(order.id, node.nodeId, order.attempt, "WAITING_PM");
            this.bridgeDb.db
              .prepare(
                `UPDATE orders SET status = ?, status_revision = status_revision + 1,
                   awaiting_since = ?, progress_percent = ? WHERE id = ?`
              )
              .run(gateStatus, now, progress, order.id);
            this.insertEvent(order.id, "AWAITING_PM", order.status, gateStatus, `${node.roleTitle} 대기`);
          });
          if (gateStatus === "REVIEW_READY") {
            this.writeSummary(order.id);
          }
          this.emitLiveUpdate(ws.id, true);
          return; // PM 응답 대기
        }

        if (node.stageHook === "MERGE") {
          return; // APPROVE_MERGE에서 수행
        }

        // 단계에 맞는 오더 상태 결정
        const stageStatus: OrderStatus =
          node.stageHook === "PRE_PLAN" || node.stageHook === "PLAN"
            ? "PLANNING"
            : node.stageHook === "VERIFY"
              ? "VERIFYING"
              : "PRODUCING";

        this.bridgeDb.transaction(() => {
          this.bridgeDb.db
            .prepare(
              `UPDATE orders SET status = ?, status_revision = status_revision + 1, progress_percent = ? WHERE id = ?`
            )
            .run(stageStatus, progress, order.id);
          this.updateNodeStatus(order.id, node.nodeId, order.attempt, "RUNNING");
        });

        const staff = node.staffId ? this.officeStore.getStaff(node.staffId) : null;
        const stepStartedAt = new Date().toISOString();
        if (staff) {
          this.setDeskBubble(ws.id, staff.id, {
            staffId: staff.id,
            roleTitle: node.roleTitle,
            workState: "WORKING",
            currentTaskBubble: `${node.roleTitle} 작업 중...`,
            stepStartedAt
          });
        }
        this.emitLiveUpdate(ws.id, false);

        // 무거운 작업(VERIFY / DESIGNER sprite-gen)은 전역 세마포어 획득
        const isHeavy = node.stageHook === "VERIFY" || node.roleId === "DESIGNER";
        let releaseHeavy: (() => void) | null = null;
        if (isHeavy) {
          if (staff && this.heavySemaphore.activeCount >= this.config.globalHeavyJobLimit) {
            this.setDeskBubble(ws.id, staff.id, {
              staffId: staff.id,
              roleTitle: node.roleTitle,
              workState: "WORKING",
              currentTaskBubble: "다른 프로젝트가 빌드 중입니다. 순서를 기다리는 중...",
              stepStartedAt
            });
            this.emitLiveUpdate(ws.id, false);
          }
          releaseHeavy = await this.heavySemaphore.acquire();
        }

        try {
          const outDir = path.join(orderDir, `${String(node.seq).padStart(2, "0")}_${node.roleId.toLowerCase()}`);
          fs.mkdirSync(outDir, { recursive: true });
          const promptFile = path.join(outDir, "prompt.md");
          const currentOrder = this.getOrder(order.id)!;
          fs.writeFileSync(
            promptFile,
            this.assemblePrompt(currentOrder, node, ws.projectType, staff?.responsibility, staff?.allowedPaths, feedback),
            "utf-8"
          );

          const adapter = this.adapters.get(node.engine ?? staff?.engine ?? "codex-cli");
          const startMs = Date.now();
          const result = await adapter.run(
            {
              taskId: `${order.id}-${node.nodeId}-${order.attempt}`,
              orderId: order.id,
              nodeId: node.nodeId,
              attemptId: String(order.attempt),
              roleId: node.roleId,
              staffId: node.staffId ?? "unassigned",
              promptFile,
              workDir: worktreeDir,
              outDir,
              allowedPaths: staff?.allowedPaths ?? [],
              timeoutSec: staff?.timeoutSec ?? this.config.defaultStepTimeoutSec,
              env: {}
            },
            (line) => {
              this.emitLogLine({
                workspaceId: ws.id,
                orderId: order.id,
                nodeId: node.nodeId,
                roleTitle: node.roleTitle,
                line,
                at: new Date().toISOString()
              });
              if (staff) {
                this.setDeskBubble(ws.id, staff.id, {
                  staffId: staff.id,
                  roleTitle: node.roleTitle,
                  workState: "WORKING",
                  currentTaskBubble: line,
                  stepStartedAt
                });
                this.emitLiveUpdate(ws.id, false);
              }
            },
            ac.signal
          );

          const durationMs = Date.now() - startMs;
          const totalActiveMs = (this.orderElapsedActiveMs.get(order.id) ?? 0) + durationMs;
          this.orderElapsedActiveMs.set(order.id, totalActiveMs);
          if (totalActiveMs > this.config.defaultOrderTimeoutSec * 1000) {
            this.failNodeAndOrder(
              order.id,
              node.nodeId,
              order.attempt,
              "STEP_TIMEOUT",
              `오더 전체 실행 시간 상한(${this.config.defaultOrderTimeoutSec}s)을 초과했습니다.`,
              durationMs,
              staff?.id
            );
            return;
          }

          if (result.status !== "OK") {
            const errCode = result.errorCode ?? "AGENT_FAILED";
            this.failNodeAndOrder(order.id, node.nodeId, order.attempt, errCode, result.summaryLine, durationMs, staff?.id);
            return;
          }

          // DESIGNER 노드: UNITY_GAME이고 base.png가 준비되어 있으면 sprite-gen 파이프라인 실행
          if (ws.projectType === "UNITY_GAME" && node.roleId === "DESIGNER") {
            const baseImage = path.join(orderDir, "02_design_grok", "base.png");
            if (fs.existsSync(baseImage) && !this.skipFfprobeForTesting) {
              const sgRes = await runSpriteGenPipeline({
                orderDir,
                characterId: order.id.toLowerCase(),
                baseImagePath: baseImage,
                onProgress: (line) => {
                  if (staff) {
                    this.setDeskBubble(ws.id, staff.id, {
                      staffId: staff.id,
                      roleTitle: node.roleTitle,
                      workState: "WORKING",
                      currentTaskBubble: line,
                      stepStartedAt
                    });
                    this.emitLiveUpdate(ws.id, false);
                  }
                },
                signal: ac.signal
              });
              if (!sgRes.ok) {
                this.failNodeAndOrder(
                  order.id,
                  node.nodeId,
                  order.attempt,
                  "SPRITE_GEN_FAILED",
                  sgRes.error ?? "sprite-gen 실패",
                  durationMs,
                  staff?.id
                );
                return;
              }
              if (sgRes.atlasPath) {
                this.registerArtifact({
                  workspaceId: ws.id,
                  orderId: order.id,
                  attemptId: String(order.attempt),
                  staffId: staff?.id,
                  roleId: node.roleId,
                  kind: "SPRITE_ATLAS",
                  label: "sprite-sheet-alpha.png",
                  filePath: sgRes.atlasPath
                });
              }
            }
          }

          // Git 변경점 커밋 & 허용 경로 검사 & 자동 Rebase
          if (fs.existsSync(path.join(ws.repoPath, ".git")) && node.roleId !== "PLANNER" && node.roleId !== "RECORDER") {
            const gitRes = await this.gitGuard.commitAndRebaseCandidate({
              repoPath: ws.repoPath,
              worktreeDir,
              targetBranch: ws.targetBranch,
              commitMessage: `[${order.id}] ${node.roleTitle}: ${order.title}`,
              allowedPaths: staff?.allowedPaths
            });
            if (!gitRes.ok) {
              this.failNodeAndOrder(order.id, node.nodeId, order.attempt, gitRes.errorCode, gitRes.details, durationMs, staff?.id);
              return;
            }
            this.bridgeDb.db
              .prepare(
                `UPDATE orders SET work_sha = ?, candidate_sha = ?, target_sha_at_verify = ? WHERE id = ?`
              )
              .run(gitRes.workSha, gitRes.candidateSha, gitRes.targetShaAtVerify, order.id);
          }

          // RECORDER 단계면 녹화/검증 산출물 검증 (UNITY_GAME만 ffprobe MP4 검증)
          if (node.roleId === "RECORDER" || node.stageHook === "VERIFY") {
            const recDir = path.join(outDir, "03_record");
            const latestOrder = this.getOrder(order.id)!;
            const expectedSha = latestOrder.candidateSha ?? latestOrder.baseSha ?? "HEAD";
            if (ws.projectType === "UNITY_GAME" && fs.existsSync(path.join(recDir, "result.json"))) {
              const ver = verifyRecordingOutput({
                recordDir: recDir,
                expectedCandidateSha: expectedSha,
                skipFfprobe: this.skipFfprobeForTesting
              });
              if (!ver.ok) {
                this.failNodeAndOrder(
                  order.id,
                  node.nodeId,
                  order.attempt,
                  ver.errorCode ?? "CAPTURE_INVALID",
                  ver.message ?? "녹화 검증 실패",
                  durationMs,
                  staff?.id
                );
                return;
              }
              if (ver.videoPath) {
                this.registerArtifact({
                  workspaceId: ws.id,
                  orderId: order.id,
                  attemptId: String(order.attempt),
                  staffId: staff?.id,
                  roleId: node.roleId,
                  kind: "UNITY_VIDEO_MP4",
                  label: "play_capture.mp4",
                  filePath: ver.videoPath
                });
              }
              if (ver.playerLogPath) {
                this.registerArtifact({
                  workspaceId: ws.id,
                  orderId: order.id,
                  attemptId: String(order.attempt),
                  staffId: staff?.id,
                  roleId: node.roleId,
                  kind: "UNITY_LOG",
                  label: "unity_player.log",
                  filePath: ver.playerLogPath
                });
              }
            }
          } else {
            // 일반 리포트/산출물 등록
            for (const outFile of result.outputFiles) {
              if (fs.existsSync(outFile) && outFile.endsWith(".md")) {
                this.registerArtifact({
                  workspaceId: ws.id,
                  orderId: order.id,
                  attemptId: String(order.attempt),
                  staffId: staff?.id,
                  roleId: node.roleId,
                  kind: "ROLE_REPORT_MD",
                  label: path.basename(outFile),
                  filePath: outFile
                });
              }
            }
          }

          // 디스크 용량 확인
          const diskCheck = checkDiskLimits(this.config, orderDir);
          if (!diskCheck.ok) {
            this.failNodeAndOrder(
              order.id,
              node.nodeId,
              order.attempt,
              "DISK_LIMIT",
              diskCheck.message ?? "디스크 상한 초과",
              durationMs,
              staff?.id
            );
            return;
          }

          this.updateNodeStatus(order.id, node.nodeId, order.attempt, "DONE", durationMs);
          if (staff) {
            this.setDeskBubble(ws.id, staff.id, {
              staffId: staff.id,
              roleTitle: node.roleTitle,
              workState: "DONE_STEP",
              currentTaskBubble: "완료 ✔"
            });
          }
          this.emitLiveUpdate(ws.id, false);
        } finally {
          if (releaseHeavy) releaseHeavy();
        }
      }

      // Direct Track 등 게이트 없이 종료된 경우
      const endNow = new Date().toISOString();
      this.bridgeDb.transaction(() => {
        this.bridgeDb.db
          .prepare(
            `UPDATE orders SET status = 'DONE', status_revision = status_revision + 1, progress_percent = 100, finished_at = ? WHERE id = ?`
          )
          .run(endNow, order.id);
        this.insertEvent(order.id, "ORDER_DONE", order.status, "DONE", "오더 완료");
      });
      this.writeSummary(order.id);
      this.emitLiveUpdate(ws.id, true);
      void this.pumpQueue(ws.id);
    } finally {
      this.abortControllers.delete(orderId);
    }
  }

  public async approvePlan(input: {
    orderId: string;
    commandId: string;
    expectedRevision: number;
  }): Promise<OrderRecord> {
    const cached = this.getCommandResult<OrderRecord>(input.commandId);
    if (cached) return cached;

    const order = this.bridgeDb.transaction(() => {
      const current = this.getOrder(input.orderId);
      if (!current) throw new Error("ORDER_NOT_FOUND");
      const res = this.bridgeDb.db
        .prepare(
          `UPDATE orders SET status = 'PRODUCING', status_revision = status_revision + 1, awaiting_since = NULL
           WHERE id = ? AND status_revision = ? AND status = 'PLAN_REVIEW'`
        )
        .run(input.orderId, input.expectedRevision);
      if (Number(res.changes) === 0) throw new StaleRevisionError();

      this.updateNodeStatus(input.orderId, "gate-plan-review", current.attempt, "DONE");
      this.recordApproval(input.orderId, "PLAN_REVIEW", String(current.attempt), current.candidateSha, "APPROVE");
      this.insertEvent(input.orderId, "PLAN_APPROVED", "PLAN_REVIEW", "PRODUCING", "PM 기획 결재 승인");
      const updated = this.getOrder(input.orderId)!;
      this.saveCommandResult(input.commandId, input.orderId, "APPROVE_PLAN", updated);
      return updated;
    });

    this.emitLiveUpdate(order.workspaceId, true);
    const gateIdx = order.executionPlan.nodes.findIndex((n) => n.nodeId === "gate-plan-review");
    void this.executeNodes(order.id, gateIdx >= 0 ? gateIdx + 1 : 0);
    return order;
  }

  public async approveMerge(input: {
    orderId: string;
    commandId: string;
    expectedRevision: number;
  }): Promise<OrderRecord> {
    const cached = this.getCommandResult<OrderRecord>(input.commandId);
    if (cached) return cached;

    const current = this.getOrder(input.orderId);
    if (!current) throw new Error("ORDER_NOT_FOUND");
    const ws = this.officeStore.getWorkspace(current.workspaceId);
    if (!ws) throw new Error("WORKSPACE_NOT_FOUND");

    // 1단계: MERGING 상태 전이 (낙관적 락)
    this.bridgeDb.transaction(() => {
      const res = this.bridgeDb.db
        .prepare(
          `UPDATE orders SET status = 'MERGING', status_revision = status_revision + 1, awaiting_since = NULL
           WHERE id = ? AND status_revision = ? AND status = 'REVIEW_READY'`
        )
        .run(input.orderId, input.expectedRevision);
      if (Number(res.changes) === 0) throw new StaleRevisionError();
      this.updateNodeStatus(input.orderId, "gate-final-review", current.attempt, "DONE");
      this.recordApproval(input.orderId, "REVIEW_READY", String(current.attempt), current.candidateSha, "APPROVE");
      this.insertEvent(input.orderId, "MERGE_STARTED", "REVIEW_READY", "MERGING", "PM 최종 승인 · 병합 시작");
    });

    let mergedSha = current.candidateSha;
    if (fs.existsSync(path.join(ws.repoPath, ".git")) && current.candidateSha && current.targetShaAtVerify) {
      const mergeRes = await this.gitGuard.mergeFastForward({
        repoPath: ws.repoPath,
        targetBranch: ws.targetBranch,
        candidateSha: current.candidateSha,
        expectedTargetSha: current.targetShaAtVerify
      });
      if (!mergeRes.ok) {
        if (mergeRes.errorCode === "TARGET_MOVED") {
          // TDD §5.1: 검수 도중 대상 브랜치가 이동했다면 자동 Rebase 후 VERIFYING 단계 재실행
          const worktreeDir = this.getWorktreeDir(ws.id, current.id);
          const reRebase = await this.gitGuard.commitAndRebaseCandidate({
            repoPath: ws.repoPath,
            worktreeDir,
            targetBranch: ws.targetBranch,
            commitMessage: `[${current.id}] Auto-rebase after target branch moved`
          });
          if (!reRebase.ok) {
            this.markOrderFailed(input.orderId, reRebase.errorCode, reRebase.details);
            return this.getOrder(input.orderId)!;
          }
          const nextAttempt = current.attempt + 1;
          const verifyIdx = current.executionPlan.nodes.findIndex(
            (n) => n.stageHook === "VERIFY" || n.nodeId === "gate-final-review"
          );
          const restartIdx = verifyIdx >= 0 ? verifyIdx : 0;

          const reverifyOrder = this.bridgeDb.transaction(() => {
            this.bridgeDb.db
              .prepare(
                `UPDATE orders SET status = 'VERIFYING', status_revision = status_revision + 1,
                   attempt = ?, candidate_sha = ?, target_sha_at_verify = ?, awaiting_since = NULL
                 WHERE id = ?`
              )
              .run(nextAttempt, reRebase.candidateSha, reRebase.targetShaAtVerify, input.orderId);

            for (let i = restartIdx; i < current.executionPlan.nodes.length; i++) {
              const node = current.executionPlan.nodes[i];
              this.bridgeDb.db
                .prepare(
                  `INSERT INTO order_nodes
                    (id, order_id, seq, role_id, staff_id, stage_hook, status, attempt, included)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
                )
                .run(
                  `${input.orderId}:${node.nodeId}:${nextAttempt}`,
                  input.orderId,
                  node.seq,
                  node.roleId,
                  node.staffId ?? null,
                  node.stageHook,
                  node.included ? "PENDING" : "SKIPPED",
                  nextAttempt,
                  node.included ? 1 : 0
                );
            }
            this.insertEvent(
              input.orderId,
              "AUTO_REBASE_REVERIFY",
              "MERGING",
              "VERIFYING",
              `대상 브랜치 이동 감지 → 자동 Rebase(${reRebase.candidateSha.slice(0, 7)}) 후 재검증(Attempt #${nextAttempt})`
            );
            return this.getOrder(input.orderId)!;
          });

          this.emitLiveUpdate(ws.id, true);
          void this.executeNodes(input.orderId, restartIdx);
          return reverifyOrder;
        }
        this.markOrderFailed(input.orderId, "MERGE_FAILED", "fast-forward 병합 실패");
        return this.getOrder(input.orderId)!;
      }
      mergedSha = mergeRes.mergedSha;
      await this.gitGuard.cleanupWorktree(
        ws.repoPath,
        this.getWorktreeDir(ws.id, current.id),
        `ai/order-${current.id.toLowerCase()}`
      );
      const repoMap = buildRepoMap(ws.repoPath, mergedSha);
      saveRepoMap(this.config.dataRoot, ws.id, repoMap);
    }

    const doneNow = new Date().toISOString();
    const doneOrder = this.bridgeDb.transaction(() => {
      this.updateNodeStatus(input.orderId, "node-merge", current.attempt, "DONE");
      this.bridgeDb.db
        .prepare(
          `UPDATE orders SET status = 'DONE', status_revision = status_revision + 1,
             merged_sha = ?, progress_percent = 100, finished_at = ? WHERE id = ?`
        )
        .run(mergedSha ?? null, doneNow, input.orderId);
      this.insertEvent(
        input.orderId,
        "ORDER_DONE",
        "MERGING",
        "DONE",
        mergedSha
          ? `커밋 ${mergedSha.slice(0, 7)} 병합 완료`
          : "오더 완료 (Git 커밋 없음 — 비-Git 저장소 또는 변경 파일 없음)"
      );
      const updated = this.getOrder(input.orderId)!;
      this.saveCommandResult(input.commandId, input.orderId, "APPROVE_MERGE", updated);
      return updated;
    });

    this.writeSummary(doneOrder.id);
    this.emitLiveUpdate(ws.id, true);
    void this.pumpQueue(ws.id);
    return doneOrder;
  }

  public async requestRevision(orderId: string, payload: RevisionRequestPayload): Promise<OrderRecord> {
    const cached = this.getCommandResult<OrderRecord>(payload.commandId);
    if (cached) return cached;

    const current = this.getOrder(orderId);
    if (!current) throw new Error("ORDER_NOT_FOUND");
    const targetIdx = current.executionPlan.nodes.findIndex((n) => n.nodeId === payload.targetNodeId);
    if (targetIdx < 0) throw new Error("TARGET_NODE_NOT_FOUND");

    const nextAttempt = current.attempt + 1;
    const updated = this.bridgeDb.transaction(() => {
      const res = this.bridgeDb.db
        .prepare(
          `UPDATE orders SET status = 'REVISING', status_revision = status_revision + 1,
             attempt = ?, awaiting_since = NULL
           WHERE id = ? AND status_revision = ? AND status = 'REVIEW_READY'`
        )
        .run(nextAttempt, orderId, payload.expectedRevision);
      if (Number(res.changes) === 0) throw new StaleRevisionError();

      // 선택 노드부터 후속 노드까지 새 attempt 행 생성 (앞선 노드는 재사용)
      for (let i = targetIdx; i < current.executionPlan.nodes.length; i++) {
        const node = current.executionPlan.nodes[i];
        this.bridgeDb.db
          .prepare(
            `INSERT INTO order_nodes
              (id, order_id, seq, role_id, staff_id, stage_hook, status, attempt, included)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            `${orderId}:${node.nodeId}:${nextAttempt}`,
            orderId,
            node.seq,
            node.roleId,
            node.staffId ?? null,
            node.stageHook,
            node.included ? "PENDING" : "SKIPPED",
            nextAttempt,
            node.included ? 1 : 0
          );
      }

      this.recordApproval(
        orderId,
        "REVIEW_READY",
        String(current.attempt),
        current.candidateSha,
        "REVISE",
        payload.targetNodeId,
        payload.feedback
      );
      this.insertEvent(
        orderId,
        "REVISION_REQUESTED",
        "REVIEW_READY",
        "REVISING",
        `부분 수정 요청(Attempt #${nextAttempt}): ${payload.feedback}`
      );
      const next = this.getOrder(orderId)!;
      this.saveCommandResult(payload.commandId, orderId, "REQUEST_REVISION", next);
      return next;
    });

    this.emitLiveUpdate(updated.workspaceId, true);
    void this.executeNodes(orderId, targetIdx, payload.feedback);
    return updated;
  }

  public async rejectOrder(input: {
    orderId: string;
    commandId: string;
    expectedRevision: number;
    feedback?: string;
  }): Promise<OrderRecord> {
    const cached = this.getCommandResult<OrderRecord>(input.commandId);
    if (cached) return cached;

    const now = new Date().toISOString();
    const order = this.bridgeDb.transaction(() => {
      const current = this.getOrder(input.orderId);
      if (!current) throw new Error("ORDER_NOT_FOUND");
      const res = this.bridgeDb.db
        .prepare(
          `UPDATE orders SET status = 'REJECTED', status_revision = status_revision + 1,
             awaiting_since = NULL, finished_at = ?
           WHERE id = ? AND status_revision = ? AND status IN ('PLAN_REVIEW','REVIEW_READY','ON_HOLD')`
        )
        .run(now, input.orderId, input.expectedRevision);
      if (Number(res.changes) === 0) throw new StaleRevisionError();
      this.recordApproval(
        input.orderId,
        current.status === "PLAN_REVIEW" ? "PLAN_REVIEW" : "REVIEW_READY",
        String(current.attempt),
        current.candidateSha,
        "REJECT",
        undefined,
        input.feedback
      );
      this.insertEvent(input.orderId, "ORDER_REJECTED", current.status, "REJECTED", input.feedback ?? "PM 반려");
      const next = this.getOrder(input.orderId)!;
      this.saveCommandResult(input.commandId, input.orderId, "REJECT_ORDER", next);
      return next;
    });

    const ws = this.officeStore.getWorkspace(order.workspaceId);
    if (ws && fs.existsSync(path.join(ws.repoPath, ".git"))) {
      await this.gitGuard.cleanupWorktree(
        ws.repoPath,
        this.getWorktreeDir(ws.id, order.id),
        `ai/order-${order.id.toLowerCase()}`
      );
    }

    this.writeSummary(order.id);
    this.emitLiveUpdate(order.workspaceId, true);
    void this.pumpQueue(order.workspaceId);
    return order;
  }

  public resumeHeldOrder(input: {
    orderId: string;
    commandId: string;
    expectedRevision: number;
  }): OrderRecord {
    const cached = this.getCommandResult<OrderRecord>(input.commandId);
    if (cached) return cached;

    const now = new Date().toISOString();
    const order = this.bridgeDb.transaction(() => {
      const current = this.getOrder(input.orderId);
      if (!current || current.status !== "ON_HOLD") throw new StaleRevisionError("NOT_ON_HOLD");
      const restoreStatus = current.heldFromStatus ?? "REVIEW_READY";
      const res = this.bridgeDb.db
        .prepare(
          `UPDATE orders SET status = ?, status_revision = status_revision + 1,
             held_from_status = NULL, awaiting_since = ?
           WHERE id = ? AND status_revision = ? AND status = 'ON_HOLD'`
        )
        .run(restoreStatus, now, input.orderId, input.expectedRevision);
      if (Number(res.changes) === 0) throw new StaleRevisionError();
      this.insertEvent(input.orderId, "ORDER_RESUMED", "ON_HOLD", restoreStatus, "보류 오더 재개");
      const next = this.getOrder(input.orderId)!;
      this.saveCommandResult(input.commandId, input.orderId, "RESUME_ORDER", next);
      return next;
    });

    this.emitLiveUpdate(order.workspaceId, true);
    return order;
  }

  public retryFailedOrder(input: {
    orderId: string;
    commandId: string;
    expectedRevision: number;
  }): OrderRecord {
    const cached = this.getCommandResult<OrderRecord>(input.commandId);
    if (cached) return cached;

    const current = this.getOrder(input.orderId);
    if (!current) throw new Error("ORDER_NOT_FOUND");
    const flow = this.getOrderFlow(input.orderId);
    const failedNode = flow.reverse().find((n) => n.status === "FAILED");
    const nodeKey = failedNode ? failedNode.nodeId.split(":")[1] : current.executionPlan.nodes[0]?.nodeId;
    const retryIdx = Math.max(
      0,
      current.executionPlan.nodes.findIndex((n) => n.nodeId === nodeKey)
    );
    const nextAttempt = current.attempt + 1;

    const updated = this.bridgeDb.transaction(() => {
      const res = this.bridgeDb.db
        .prepare(
          `UPDATE orders SET status = 'PRODUCING', status_revision = status_revision + 1,
             attempt = ?, error_code = NULL, finished_at = NULL
           WHERE id = ? AND status_revision = ? AND status = 'FAILED'`
        )
        .run(nextAttempt, input.orderId, input.expectedRevision);
      if (Number(res.changes) === 0) throw new StaleRevisionError();

      for (let i = retryIdx; i < current.executionPlan.nodes.length; i++) {
        const node = current.executionPlan.nodes[i];
        this.bridgeDb.db
          .prepare(
            `INSERT INTO order_nodes
              (id, order_id, seq, role_id, staff_id, stage_hook, status, attempt, included)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            `${input.orderId}:${node.nodeId}:${nextAttempt}`,
            input.orderId,
            node.seq,
            node.roleId,
            node.staffId ?? null,
            node.stageHook,
            node.included ? "PENDING" : "SKIPPED",
            nextAttempt,
            node.included ? 1 : 0
          );
      }
      this.insertEvent(input.orderId, "ORDER_RETRIED", "FAILED", "PRODUCING", `실패 단계부터 재시도(Attempt #${nextAttempt})`);
      const next = this.getOrder(input.orderId)!;
      this.saveCommandResult(input.commandId, input.orderId, "RETRY_ORDER", next);
      return next;
    });

    this.emitLiveUpdate(updated.workspaceId, true);
    void this.executeNodes(updated.id, retryIdx);
    return updated;
  }

  public cloneOrder(input: { orderId: string; commandId: string }): OrderRecord {
    const source = this.getOrder(input.orderId);
    if (!source) throw new Error("ORDER_NOT_FOUND");
    const nodeOverrides: Record<string, boolean> = {};
    for (const n of source.executionPlan.nodes) {
      if (n.optional) nodeOverrides[n.nodeId] = n.included;
    }
    const directStaffId =
      source.track === "DIRECT"
        ? source.executionPlan.nodes.find((n) => n.included && n.staffId)?.staffId
        : undefined;
    return this.createOrder({
      workspaceId: source.workspaceId,
      commandId: input.commandId,
      title: `${source.title} (복제)`,
      instruction: source.instruction,
      track: source.track,
      directStaffId,
      nodeOverrides,
      requirePlanApproval: source.executionPlan.requirePlanApproval,
      targetPackages: source.executionPlan.targetPackages
    });
  }

  public cancelOrder(input: { orderId: string; commandId: string; expectedRevision: number }): OrderRecord {
    const cached = this.getCommandResult<OrderRecord>(input.commandId);
    if (cached) return cached;

    const ac = this.abortControllers.get(input.orderId);
    if (ac) ac.abort();

    const now = new Date().toISOString();
    const order = this.bridgeDb.transaction(() => {
      const current = this.getOrder(input.orderId);
      if (!current) throw new Error("ORDER_NOT_FOUND");
      if (current.status === "DONE" || current.status === "REJECTED" || current.status === "CANCELLED") {
        return current;
      }
      const res = this.bridgeDb.db
        .prepare(
          `UPDATE orders SET status = 'CANCELLED', status_revision = status_revision + 1, finished_at = ?
           WHERE id = ? AND status_revision = ?`
        )
        .run(now, input.orderId, input.expectedRevision);
      if (Number(res.changes) === 0) throw new StaleRevisionError();
      this.insertEvent(input.orderId, "ORDER_CANCELLED", current.status, "CANCELLED", "PM 취소");
      const next = this.getOrder(input.orderId)!;
      this.saveCommandResult(input.commandId, input.orderId, "CANCEL_ORDER", next);
      return next;
    });

    this.emitLiveUpdate(order.workspaceId, true);
    void this.pumpQueue(order.workspaceId);
    return order;
  }

  public checkExpiredApprovals(nowMs = Date.now()): number {
    const rows = this.bridgeDb.db
      .prepare(
        `SELECT o.id, o.workspace_id, o.status, o.awaiting_since, w.hold_after_sec, w.hold_action
         FROM orders o JOIN workspaces w ON w.id = o.workspace_id
         WHERE o.status IN ('PLAN_REVIEW','REVIEW_READY') AND o.awaiting_since IS NOT NULL`
      )
      .all() as Record<string, unknown>[];

    let changed = 0;
    for (const r of rows) {
      const awaitingMs = Date.parse(String(r.awaiting_since));
      const holdAfterMs = Number(r.hold_after_sec) * 1000;
      const elapsed = nowMs - awaitingMs;
      const orderId = String(r.id);
      const wsId = String(r.workspace_id);

      // 30분마다 결재 리마인더 브로드캐스트
      const reminderIntervalMs = 30 * 60 * 1000;
      if (elapsed >= reminderIntervalMs && elapsed < holdAfterMs) {
        const lastRem = this.lastReminderAt.get(orderId) ?? awaitingMs;
        if (nowMs - lastRem >= reminderIntervalMs) {
          this.lastReminderAt.set(orderId, nowMs);
          this.emitLiveUpdate(wsId, true);
        }
        continue;
      }
      if (elapsed < holdAfterMs) continue;

      const fromStatus = String(r.status) as OrderStatus;
      const action = String(r.hold_action);
      const toStatus: OrderStatus = action === "REJECT" ? "REJECTED" : "ON_HOLD";

      this.bridgeDb.transaction(() => {
        this.bridgeDb.db
          .prepare(
            `UPDATE orders SET status = ?, status_revision = status_revision + 1,
               held_from_status = ?, finished_at = ?
             WHERE id = ? AND status = ?`
          )
          .run(
            toStatus,
            toStatus === "ON_HOLD" ? fromStatus : null,
            toStatus === "REJECTED" ? new Date(nowMs).toISOString() : null,
            orderId,
            fromStatus
          );
        this.insertEvent(
          orderId,
          toStatus === "ON_HOLD" ? "AUTO_HOLD" : "AUTO_REJECT",
          fromStatus,
          toStatus,
          "결재 대기 시간 초과로 자동 전환"
        );
      });
      this.emitLiveUpdate(wsId, true);
      void this.pumpQueue(wsId);
      changed++;
    }
    return changed;
  }

  public getOfficeLiveState(workspaceId: string): OfficeLiveOverlayState {
    const orders = this.listOrders(workspaceId);
    const active =
      orders.find((o) => RUNNING_ORDER_STATUSES.has(o.status)) ??
      orders.find((o) => o.status === "ON_HOLD") ??
      orders[0];
    const queuedOrderCount = orders.filter((o) => o.status === "QUEUED").length;

    const staffList = this.officeStore.listStaff(workspaceId).filter((s) => s.state === "ACTIVE");
    const cachedBubbles = this.deskBubbles.get(workspaceId) ?? {};
    const deskLiveStatus: Record<string, DeskLiveStatus> = {};
    for (const s of staffList) {
      deskLiveStatus[s.id] = cachedBubbles[s.id] ?? {
        staffId: s.id,
        roleTitle: s.customRoleName ?? s.roleId,
        workState: "IDLE",
        currentTaskBubble: "대기 중"
      };
    }

    const state: OfficeLiveOverlayState = {
      workspaceId,
      queuedOrderCount,
      deskLiveStatus
    };

    if (active) {
      state.activeOrder = {
        orderId: active.id,
        title: active.title,
        track: active.track,
        status: active.status,
        progressPercent: active.progressPercent,
        startedAt: active.startedAt ?? active.createdAt,
        finishedAt: active.finishedAt,
        mergedSha: active.mergedSha,
        completedBannerVisible: active.status === "DONE"
      };

      if (active.status === "PLAN_REVIEW" || active.status === "REVIEW_READY" || active.status === "ON_HOLD") {
        const artifacts = this.listArtifacts(active.id);
        const hasVideo = artifacts.some((a) => a.kind === "UNITY_VIDEO_MP4" && a.availability === "AVAILABLE");
        const gateType =
          active.status === "PLAN_REVIEW" || active.heldFromStatus === "PLAN_REVIEW"
            ? "PLAN_REVIEW"
            : "REVIEW_READY";
        const reminderDue =
          active.awaitingSince !== undefined &&
          Date.now() - Date.parse(active.awaitingSince) >= 30 * 60 * 1000;
        state.pmApprovalGate = {
          gateType,
          orderId: active.id,
          attemptId: String(active.attempt),
          expectedRevision: active.statusRevision,
          commandIdSeed: `${active.id}-r${active.statusRevision}`,
          title: active.title,
          summaryText: active.instruction.slice(0, 120),
          candidateSha: active.candidateSha,
          hasVideo,
          reminder: reminderDue,
          onHold: active.status === "ON_HOLD",
          revisionTargetNodes: active.executionPlan.nodes
            .filter((n) => n.included && n.stageHook !== "PM_GATE" && n.stageHook !== "MERGE")
            .map((n) => ({ nodeId: n.nodeId, label: `${n.roleTitle} (${n.engine ?? ""})` }))
        };
      }

      if (active.status === "FAILED") {
        const flow = this.getOrderFlow(active.id);
        const failedNode = flow.reverse().find((n) => n.status === "FAILED");
        const lastFailEv = this.getOrderEvents(active.id, 10).find(
          (e) => e.toStatus === "FAILED" || e.type === "NODE_FAILED" || e.type === "ORDER_FAILED"
        );
        state.failure = {
          orderId: active.id,
          nodeId: failedNode?.nodeId ?? "unknown",
          errorCode: active.errorCode ?? "FAILED",
          oneLine: lastFailEv?.message ?? `${active.errorCode ?? "오류"}로 인해 중단되었습니다.`,
          retryable: true
        };
      }
    }

    return state;
  }

  private writeSummary(orderId: string): OrderResultSummary | null {
    const order = this.getOrder(orderId);
    if (!order) return null;
    const artifacts = this.listArtifacts(orderId);
    const revRows = this.bridgeDb.db
      .prepare("SELECT attempt_id, feedback, decided_at FROM approvals WHERE order_id = ? AND decision = 'REVISE' ORDER BY decided_at ASC")
      .all(orderId) as Record<string, unknown>[];

    const summary: OrderResultSummary = {
      orderId: order.id,
      track: order.track,
      finalStatus: order.status,
      checklist: order.executionPlan.nodes
        .filter((n) => n.included)
        .map((n) => ({ text: n.roleTitle, done: order.status === "DONE" || order.status === "REVIEW_READY" })),
      filesChanged: order.candidateSha ? 1 : 0,
      linesAdded: 0,
      linesRemoved: 0,
      candidateSha: order.candidateSha,
      mergedSha: order.mergedSha,
      artifacts: artifacts.map((a) => ({
        artifactId: a.artifactId,
        kind: a.kind,
        label: a.label,
        url: a.url,
        availability: a.availability
      })),
      revisions: revRows.map((r) => ({
        attempt: Number(r.attempt_id),
        feedback: String(r.feedback ?? ""),
        at: String(r.decided_at)
      }))
    };

    this.bridgeDb.db
      .prepare("UPDATE orders SET summary_json = ? WHERE id = ?")
      .run(JSON.stringify(summary), orderId);

    const orderDir = this.getOrderDir(order.workspaceId, order.id);
    fs.mkdirSync(orderDir, { recursive: true });
    fs.writeFileSync(path.join(orderDir, "summary.json"), JSON.stringify(summary, null, 2), "utf-8");
    return summary;
  }

  private registerArtifact(input: {
    workspaceId: string;
    orderId: string;
    attemptId: string;
    staffId?: string;
    roleId?: string;
    kind: ArtifactKind;
    label: string;
    filePath: string;
  }): string {
    const id = `art-${crypto.randomBytes(6).toString("hex")}`;
    const sha256 = fs.existsSync(input.filePath)
      ? crypto.createHash("sha256").update(fs.readFileSync(input.filePath)).digest("hex")
      : null;
    const expiresAt = new Date(
      Date.now() + this.config.diskLimits.mediaRetentionDays * 86400 * 1000
    ).toISOString();

    this.bridgeDb.db
      .prepare(
        `INSERT INTO artifacts
          (id, workspace_id, order_id, attempt_id, staff_id, role_id, kind, label, path, sha256, availability, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'AVAILABLE', ?)`
      )
      .run(
        id,
        input.workspaceId,
        input.orderId,
        input.attemptId,
        input.staffId ?? null,
        input.roleId ?? null,
        input.kind,
        input.label,
        input.filePath,
        sha256,
        expiresAt
      );
    return id;
  }

  private assemblePrompt(
    order: OrderRecord,
    node: ExecutionPlanNode,
    projectType: string,
    responsibility?: string,
    allowedPaths?: string[],
    feedback?: string
  ): string {
    const projectGuidance =
      projectType === "MONOREPO_FULLSTACK"
        ? "풀스택(프론트+백엔드) 프로젝트입니다. 백엔드 API 및 공유 타입 계약을 먼저 맞추고 프론트엔드에서 연동하세요."
        : projectType === "WEB_APP"
          ? "프론트엔드(Web UI) 전용 프로젝트입니다. 백엔드 코드는 수정하지 말고 UI/컴포넌트와 클라이언트 상태에 집중하세요."
          : projectType === "GENERAL_APP"
            ? "백엔드/CLI/일반 SW 프로젝트입니다. 빌드와 자동 테스트 통과를 우선으로 구현하세요."
            : "Unity 게임 프로젝트입니다. Assets 경로와 .meta 무결성을 유지하세요.";

    const lines = [
      `# Order ${order.id}: ${order.title}`,
      `- Project Type: ${projectType}`,
      `- Project Rule: ${projectGuidance}`,
      `- Role: ${node.roleTitle} (${node.roleId})`,
      `- Attempt: #${order.attempt}`,
      responsibility ? `- Responsibility: ${responsibility}` : "",
      allowedPaths && allowedPaths.length > 0
        ? `- Allowed Paths (DO NOT modify outside): ${allowedPaths.join(", ")}`
        : "",
      order.executionPlan.targetPackages && order.executionPlan.targetPackages.length > 0
        ? `- Target Monorepo Packages: ${order.executionPlan.targetPackages.join(", ")}`
        : "",
      "",
      "## Instruction",
      order.instruction
    ];
    if (feedback) {
      lines.push("", "## Revision Feedback", feedback);
    }
    return lines.filter((l) => l !== "").join("\n");
  }

  private failNodeAndOrder(
    orderId: string,
    nodeId: string,
    attempt: number,
    errorCode: string,
    message: string,
    durationMs: number,
    staffId?: string
  ): void {
    const order = this.getOrder(orderId);
    if (!order) return;
    const now = new Date().toISOString();
    this.bridgeDb.transaction(() => {
      this.updateNodeStatus(orderId, nodeId, attempt, "FAILED", durationMs, errorCode);
      this.bridgeDb.db
        .prepare(
          `UPDATE orders SET status = 'FAILED', status_revision = status_revision + 1,
             error_code = ?, finished_at = ? WHERE id = ?`
        )
        .run(errorCode, now, orderId);
      this.insertEvent(orderId, "NODE_FAILED", order.status, "FAILED", `${errorCode}: ${message}`);
    });
    if (staffId) {
      this.setDeskBubble(order.workspaceId, staffId, {
        staffId,
        roleTitle: nodeId,
        workState: "ERROR",
        currentTaskBubble: `실패: ${errorCode}`
      });
    }
    this.emitLiveUpdate(order.workspaceId, true);
    void this.pumpQueue(order.workspaceId);
  }

  private markOrderFailed(orderId: string, errorCode: string, message: string): void {
    const order = this.getOrder(orderId);
    if (!order) return;
    const now = new Date().toISOString();
    this.bridgeDb.transaction(() => {
      this.bridgeDb.db
        .prepare(
          `UPDATE orders SET status = 'FAILED', status_revision = status_revision + 1,
             error_code = ?, finished_at = ? WHERE id = ?`
        )
        .run(errorCode, now, orderId);
      this.insertEvent(orderId, "ORDER_FAILED", order.status, "FAILED", `${errorCode}: ${message}`);
    });
    this.emitLiveUpdate(order.workspaceId, true);
    void this.pumpQueue(order.workspaceId);
  }

  private updateNodeStatus(
    orderId: string,
    nodeId: string,
    attempt: number,
    status: NodeStatus,
    durationMs?: number,
    errorCode?: string
  ): void {
    const pk = `${orderId}:${nodeId}:${attempt}`;
    const now = new Date().toISOString();
    if (status === "RUNNING") {
      this.bridgeDb.db
        .prepare("UPDATE order_nodes SET status = ?, started_at = ? WHERE id = ?")
        .run(status, now, pk);
    } else if (status === "DONE" || status === "FAILED") {
      this.bridgeDb.db
        .prepare(
          "UPDATE order_nodes SET status = ?, finished_at = ?, duration_ms = ?, error_code = ? WHERE id = ?"
        )
        .run(status, now, durationMs ?? null, errorCode ?? null, pk);
    } else {
      this.bridgeDb.db.prepare("UPDATE order_nodes SET status = ? WHERE id = ?").run(status, pk);
    }
  }

  private recordApproval(
    orderId: string,
    gateType: string,
    attemptId: string,
    candidateSha: string | undefined,
    decision: "APPROVE" | "REVISE" | "REJECT",
    targetNodeId?: string,
    feedback?: string
  ): void {
    this.bridgeDb.db
      .prepare(
        `INSERT INTO approvals (id, order_id, gate_type, attempt_id, candidate_sha, decision, target_node_id, feedback, decided_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        `apr-${crypto.randomBytes(4).toString("hex")}`,
        orderId,
        gateType,
        attemptId,
        candidateSha ?? null,
        decision,
        targetNodeId ?? null,
        feedback ?? null,
        new Date().toISOString()
      );
  }

  private insertEvent(
    orderId: string,
    type: string,
    fromStatus: string | null,
    toStatus: string | null,
    message: string
  ): void {
    this.bridgeDb.db
      .prepare(
        `INSERT INTO order_events (order_id, at, type, from_status, to_status, message)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(orderId, new Date().toISOString(), type, fromStatus, toStatus, message);
  }

  private getCommandResult<T>(commandId: string): T | null {
    const row = this.bridgeDb.db
      .prepare("SELECT result_json FROM commands WHERE command_id = ?")
      .get(commandId) as { result_json: string | null } | undefined;
    if (!row || !row.result_json) return null;
    return JSON.parse(row.result_json) as T;
  }

  private saveCommandResult(commandId: string, orderId: string, type: string, result: unknown): void {
    this.bridgeDb.db
      .prepare(
        `INSERT OR IGNORE INTO commands (command_id, order_id, type, result_json, created_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(commandId, orderId, type, JSON.stringify(result), new Date().toISOString());
  }

  private setDeskBubble(workspaceId: string, staffId: string, status: DeskLiveStatus): void {
    let map = this.deskBubbles.get(workspaceId);
    if (!map) {
      map = {};
      this.deskBubbles.set(workspaceId, map);
    }
    map[staffId] = status;
  }

  private emitLiveUpdate(workspaceId: string, immediate: boolean): void {
    const fire = () => {
      this.debounceTimers.delete(workspaceId);
      const state = this.getOfficeLiveState(workspaceId);
      for (const listener of this.liveListeners) {
        listener(workspaceId, state);
      }
    };
    if (immediate) {
      const existing = this.debounceTimers.get(workspaceId);
      if (existing) clearTimeout(existing);
      fire();
      return;
    }
    if (!this.debounceTimers.has(workspaceId)) {
      this.debounceTimers.set(workspaceId, setTimeout(fire, 250)); // 초당 최대 4회 디바운스
    }
  }

  private getOrderDir(workspaceId: string, orderId: string): string {
    return path.join(this.config.dataRoot, workspaceId, "orders", orderId);
  }

  private getWorktreeDir(workspaceId: string, orderId: string): string {
    return path.join(this.config.dataRoot, workspaceId, "worktrees", orderId);
  }
}
