import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import express from "express";
import { WebSocketServer, type WebSocket } from "ws";
import {
  EXECUTION_MODE_OPTIONS,
  PROJECT_TYPE_PROFILES,
  ROLE_CATALOG,
  type ChatMessageRecord,
  type OfficeLayoutV1,
  type OrderTrackType,
  type ProjectType
} from "@ads/shared-types";
import { AdapterRegistry } from "./adapters/adapterRegistry.js";
import { SessionManager } from "./auth/sessionManager.js";
import type { BridgeConfig } from "./config.js";
import { BridgeDatabase } from "./db/database.js";
import { cleanupExpiredArtifacts } from "./git/artifactCleaner.js";
import { OrderEngine, StaleRevisionError } from "./orchestrator/orderEngine.js";
import { runPreflight } from "./system/preflight.js";
import { OfficeStore } from "./workspace/officeStore.js";
import { buildRepoMap, detectMonorepo, loadRepoMap, saveRepoMap } from "./workspace/repoMapIndexer.js";

export interface BridgeRuntime {
  app: express.Express;
  server: http.Server;
  wss: WebSocketServer;
  db: BridgeDatabase;
  officeStore: OfficeStore;
  orderEngine: OrderEngine;
  sessionManager: SessionManager;
  adapters: AdapterRegistry;
  close(): Promise<void>;
}

export function createBridgeServer(
  config: BridgeConfig,
  opts: { dbPath?: string; useFakeAdapters?: boolean; extraOrigins?: string[]; webDistDir?: string } = {}
): BridgeRuntime {
  fs.mkdirSync(config.dataRoot, { recursive: true });
  const dbPath = opts.dbPath ?? path.join(config.dataRoot, "bridge.db");
  const db = new BridgeDatabase(dbPath);
  const adapters = new AdapterRegistry(config, opts.useFakeAdapters ?? false);
  const officeStore = new OfficeStore(db);
  const orderEngine = new OrderEngine(db, officeStore, adapters, config);
  if (opts.useFakeAdapters) {
    orderEngine.skipFfprobeForTesting = true;
  }

  orderEngine.recoverOnStartup();
  cleanupExpiredArtifacts(db);
  orderEngine.startSchedulers();

  const sessionManager = new SessionManager({
    host: config.host,
    port: config.port,
    sessionTtlSec: config.sessionTtlSec,
    extraOrigins: opts.extraOrigins ?? ["http://127.0.0.1:4173", "http://localhost:4173"]
  });

  const app = express();
  app.use(express.json({ limit: "6mb" }));
  const clients = new Set<WebSocket>();

  // 1. 세션 부트스트랩 (인증 전 허용)
  app.post("/api/session", (req, res) => {
    if (!sessionManager.checkOriginAndHost(req)) {
      res.status(403).json({ error: "FORBIDDEN_ORIGIN" });
      return;
    }
    const token = typeof req.body?.token === "string" ? req.body.token : "";
    const session = sessionManager.exchangeBootstrapToken(token);
    if (!session) {
      res.status(401).json({ error: "INVALID_BOOTSTRAP_TOKEN" });
      return;
    }
    sessionManager.setSessionCookie(res, session);
    res.json({ ok: true, csrfToken: session.csrfToken, expiresAt: new Date(session.expiresAt).toISOString() });
  });

  app.get("/api/session", (req, res) => {
    const session = sessionManager.getSession(req.headers.cookie);
    if (!session) {
      res.status(401).json({ authenticated: false });
      return;
    }
    res.json({
      authenticated: true,
      csrfToken: session.csrfToken,
      expiresAt: new Date(session.expiresAt).toISOString()
    });
  });

  // 2. 이하 모든 /api/** 및 /artifacts/** 보호
  app.use("/api", sessionManager.requireAuth);
  app.use("/artifacts", sessionManager.requireAuth);

  // Preflight & Role Catalog
  app.get("/api/system/preflight", async (req, res) => {
    const raw = req.query.projectType;
    const pt: ProjectType =
      raw === "WEB_APP" || raw === "MONOREPO_FULLSTACK" || raw === "GENERAL_APP"
        ? (raw as ProjectType)
        : "UNITY_GAME";
    const report = await runPreflight(config, adapters, pt);
    res.json(report);
  });

  app.get("/api/roles", (_req, res) => {
    res.json({
      roles: ROLE_CATALOG,
      executionModes: EXECUTION_MODE_OPTIONS,
      projectTypes: PROJECT_TYPE_PROFILES
    });
  });

  // Workspaces
  app.get("/api/workspaces", (_req, res) => {
    res.json({ workspaces: officeStore.listWorkspaces() });
  });

  app.post("/api/workspaces", (req, res) => {
    const {
      name,
      repoPath,
      targetBranch,
      projectType,
      repoLayout,
      themeId,
      roomCapacity,
      requirePlanApproval
    } = req.body ?? {};
    if (!name || !repoPath) {
      res.status(400).json({ error: "NAME_AND_REPO_PATH_REQUIRED" });
      return;
    }
    const validType: ProjectType =
      projectType === "WEB_APP" ||
      projectType === "MONOREPO_FULLSTACK" ||
      projectType === "GENERAL_APP"
        ? projectType
        : "UNITY_GAME";
    const detected =
      validType === "UNITY_GAME" ? { isMonorepo: false, packages: [] } : detectMonorepo(String(repoPath));
    const finalLayout =
      validType === "MONOREPO_FULLSTACK"
        ? "MONOREPO"
        : repoLayout === "MONOREPO" || repoLayout === "SINGLE"
          ? repoLayout
          : detected.isMonorepo
            ? "MONOREPO"
            : "SINGLE";

    const ws = officeStore.createWorkspace({
      name: String(name),
      repoPath: String(repoPath),
      targetBranch: targetBranch ? String(targetBranch) : undefined,
      projectType: validType,
      repoLayout: finalLayout,
      monorepoPackages: detected.packages.length > 0 ? detected.packages : undefined,
      themeId: themeId ? String(themeId) : undefined,
      roomCapacity: roomCapacity === 4 || roomCapacity === 6 || roomCapacity === 8 ? roomCapacity : 6,
      requirePlanApproval: requirePlanApproval !== false
    });
    const repoMap = buildRepoMap(ws.repoPath, undefined, ws.projectType);
    saveRepoMap(config.dataRoot, ws.id, repoMap);
    res.status(201).json({ workspace: ws, repoMap });
  });

  app.patch("/api/workspaces/:id", (req, res) => {
    try {
      const {
        name,
        repoPath,
        targetBranch,
        projectType,
        repoLayout,
        roomCapacity,
        requirePlanApproval
      } = req.body ?? {};
      const existing = officeStore.getWorkspace(req.params.id);
      if (!existing) {
        res.status(404).json({ error: "WORKSPACE_NOT_FOUND" });
        return;
      }
      const nextType: ProjectType =
        projectType === "UNITY_GAME" ||
        projectType === "WEB_APP" ||
        projectType === "MONOREPO_FULLSTACK" ||
        projectType === "GENERAL_APP"
          ? projectType
          : existing.projectType;
      const nextRepoPath = repoPath ? String(repoPath) : existing.repoPath;
      const detected =
        nextType === "UNITY_GAME" ? { isMonorepo: false, packages: [] } : detectMonorepo(nextRepoPath);
      const nextLayout =
        nextType === "MONOREPO_FULLSTACK"
          ? "MONOREPO"
          : repoLayout === "MONOREPO" || repoLayout === "SINGLE"
            ? repoLayout
            : detected.isMonorepo
              ? "MONOREPO"
              : "SINGLE";

      const updated = officeStore.updateWorkspace(req.params.id, {
        name: name ? String(name) : undefined,
        repoPath: nextRepoPath,
        targetBranch: targetBranch ? String(targetBranch) : undefined,
        projectType: nextType,
        repoLayout: nextLayout,
        monorepoPackages: detected.packages.length > 0 ? detected.packages : null,
        roomCapacity: roomCapacity === 4 || roomCapacity === 6 || roomCapacity === 8 ? roomCapacity : undefined,
        requirePlanApproval: typeof requirePlanApproval === "boolean" ? requirePlanApproval : undefined
      });
      const repoMap = buildRepoMap(updated.repoPath, undefined, updated.projectType);
      saveRepoMap(config.dataRoot, updated.id, repoMap);
      res.json({ workspace: updated, repoMap });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "WORKSPACE_UPDATE_FAILED" });
    }
  });

  app.delete("/api/workspaces/:id", (req, res) => {
    try {
      officeStore.deleteWorkspace(req.params.id);
      res.json({ ok: true });
    } catch (err) {
      res.status(409).json({ error: err instanceof Error ? err.message : "WORKSPACE_DELETE_FAILED" });
    }
  });

  // Repo-map
  app.get("/api/workspaces/:id/repo-map", (req, res) => {
    const ws = officeStore.getWorkspace(req.params.id);
    if (!ws) {
      res.status(404).json({ error: "WORKSPACE_NOT_FOUND" });
      return;
    }
    const map = loadRepoMap(config.dataRoot, ws.id) ?? buildRepoMap(ws.repoPath);
    res.json(map);
  });

  app.post("/api/workspaces/:id/repo-map", (req, res) => {
    const ws = officeStore.getWorkspace(req.params.id);
    if (!ws) {
      res.status(404).json({ error: "WORKSPACE_NOT_FOUND" });
      return;
    }
    const map = buildRepoMap(ws.repoPath);
    saveRepoMap(config.dataRoot, ws.id, map);
    res.json(map);
  });

  // Office & Layout
  app.get("/api/workspaces/:id/office", (req, res) => {
    const office = officeStore.getOffice(req.params.id);
    if (!office) {
      res.status(404).json({ error: "WORKSPACE_NOT_FOUND" });
      return;
    }
    res.json(office);
  });

  app.get("/api/workspaces/:id/office/live", (req, res) => {
    const ws = officeStore.getWorkspace(req.params.id);
    if (!ws) {
      res.status(404).json({ error: "WORKSPACE_NOT_FOUND" });
      return;
    }
    res.json(orderEngine.getOfficeLiveState(ws.id));
  });

  app.put("/api/workspaces/:id/office/layout", (req, res) => {
    try {
      const saved = officeStore.saveOfficeLayout(req.params.id, req.body as OfficeLayoutV1);
      res.json({ layout: saved });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "INVALID_LAYOUT" });
    }
  });

  app.post("/api/office-assets", (req, res) => {
    const { dataBase64, mimeType } = req.body ?? {};
    if (typeof dataBase64 !== "string" || !["image/png", "image/webp"].includes(String(mimeType))) {
      res.status(400).json({ error: "ONLY_PNG_OR_WEBP_ALLOWED" });
      return;
    }
    const buf = Buffer.from(dataBase64, "base64");
    if (buf.byteLength > 5 * 1024 * 1024) {
      res.status(400).json({ error: "ASSET_EXCEEDS_5MB" });
      return;
    }
    const ext = mimeType === "image/webp" ? "webp" : "png";
    const assetId = `asset-${crypto.randomBytes(6).toString("hex")}`;
    const dir = path.join(config.dataRoot, "office-assets");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${assetId}.${ext}`), buf);
    res.status(201).json({ assetId, ext });
  });

  // Staff
  app.post("/api/workspaces/:id/staff", (req, res) => {
    try {
      const staff = officeStore.createStaff(req.params.id, req.body);
      res.status(201).json({ staff });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "STAFF_CREATE_FAILED" });
    }
  });

  app.patch("/api/workspaces/:id/staff/:staffId", (req, res) => {
    try {
      const staff = officeStore.updateStaff(req.params.id, req.params.staffId, req.body);
      res.json({ staff });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "STAFF_UPDATE_FAILED" });
    }
  });

  app.delete("/api/workspaces/:id/staff/:staffId", (req, res) => {
    try {
      officeStore.deleteStaff(req.params.id, req.params.staffId);
      res.json({ ok: true });
    } catch (err) {
      res.status(409).json({ error: err instanceof Error ? err.message : "STAFF_DELETE_FAILED" });
    }
  });

  // Orders
  app.post("/api/workspaces/:id/orders/preview-plan", (req, res) => {
    try {
      const { track, directStaffId, nodeOverrides, requirePlanApproval, targetPackages } = req.body ?? {};
      const plan = orderEngine.previewPlan(
        req.params.id,
        (track ?? "DEV") as OrderTrackType,
        directStaffId,
        nodeOverrides,
        requirePlanApproval,
        Array.isArray(targetPackages) ? targetPackages.map(String) : undefined
      );
      res.json({ plan, executionModes: EXECUTION_MODE_OPTIONS });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "PREVIEW_FAILED" });
    }
  });

  app.get("/api/workspaces/:id/orders", (req, res) => {
    const status = typeof req.query.status === "string" ? req.query.status : undefined;
    const q = typeof req.query.q === "string" ? req.query.q : undefined;
    res.json({
      orders: orderEngine.listOrders(req.params.id, { status, q }),
      recentEvents: orderEngine.listRecentWorkspaceEvents(req.params.id, 15)
    });
  });

  app.post("/api/workspaces/:id/orders", (req, res) => {
    try {
      const {
        commandId,
        title,
        instruction,
        track,
        directStaffId,
        nodeOverrides,
        requirePlanApproval,
        targetPackages
      } = req.body ?? {};
      if (!title || !instruction) {
        res.status(400).json({ error: "TITLE_AND_INSTRUCTION_REQUIRED" });
        return;
      }
      const order = orderEngine.createOrder({
        workspaceId: req.params.id,
        commandId: commandId ? String(commandId) : `cmd-${crypto.randomUUID()}`,
        title: String(title),
        instruction: String(instruction),
        track: (track ?? "DEV") as OrderTrackType,
        directStaffId,
        nodeOverrides,
        requirePlanApproval,
        targetPackages: Array.isArray(targetPackages) ? targetPackages.map(String) : undefined
      });
      res.status(201).json({ order });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "ORDER_CREATE_FAILED" });
    }
  });

  app.get("/api/workspaces/:id/orders/:orderId/flow", (req, res) => {
    const order = orderEngine.getOrder(req.params.orderId);
    if (!order || order.workspaceId !== req.params.id) {
      res.status(404).json({ error: "ORDER_NOT_FOUND" });
      return;
    }
    res.json({
      order,
      nodes: orderEngine.getOrderFlow(order.id),
      artifacts: orderEngine.listArtifacts(order.id),
      events: orderEngine.getOrderEvents(order.id)
    });
  });

  app.get("/api/workspaces/:id/orders/:orderId/summary", (req, res) => {
    const order = orderEngine.getOrder(req.params.orderId);
    if (!order || order.workspaceId !== req.params.id) {
      res.status(404).json({ error: "ORDER_NOT_FOUND" });
      return;
    }
    res.json({ summary: order.summary ?? null });
  });

  app.get("/api/workspaces/:id/orders/:orderId/logs", (req, res) => {
    const order = orderEngine.getOrder(req.params.orderId);
    if (!order || order.workspaceId !== req.params.id) {
      res.status(404).json({ error: "ORDER_NOT_FOUND" });
      return;
    }
    res.json(orderEngine.getOrderLogSnapshot(req.params.id, order.id));
  });

  const handleOrderAction = (fn: (req: express.Request) => Promise<unknown> | unknown) => {
    return async (req: express.Request, res: express.Response) => {
      try {
        const result = await fn(req);
        res.json({ order: result });
      } catch (err) {
        if (err instanceof StaleRevisionError) {
          res.status(409).json({ error: "STALE_REVISION" });
          return;
        }
        res.status(400).json({ error: err instanceof Error ? err.message : "ACTION_FAILED" });
      }
    };
  };

  app.post(
    "/api/workspaces/:id/orders/:orderId/approve-plan",
    handleOrderAction((req) =>
      orderEngine.approvePlan({
        orderId: String(req.params.orderId),
        commandId: String(req.body?.commandId ?? crypto.randomUUID()),
        expectedRevision: Number(req.body?.expectedRevision)
      })
    )
  );

  app.post(
    "/api/workspaces/:id/orders/:orderId/approve-merge",
    handleOrderAction((req) =>
      orderEngine.approveMerge({
        orderId: String(req.params.orderId),
        commandId: String(req.body?.commandId ?? crypto.randomUUID()),
        expectedRevision: Number(req.body?.expectedRevision)
      })
    )
  );

  app.post(
    "/api/workspaces/:id/orders/:orderId/revise",
    handleOrderAction((req) =>
      orderEngine.requestRevision(String(req.params.orderId), {
        commandId: String(req.body?.commandId ?? crypto.randomUUID()),
        expectedRevision: Number(req.body?.expectedRevision),
        targetNodeId: String(req.body?.targetNodeId),
        feedback: String(req.body?.feedback ?? "")
      })
    )
  );

  app.post(
    "/api/workspaces/:id/orders/:orderId/reject",
    handleOrderAction((req) =>
      orderEngine.rejectOrder({
        orderId: String(req.params.orderId),
        commandId: String(req.body?.commandId ?? crypto.randomUUID()),
        expectedRevision: Number(req.body?.expectedRevision),
        feedback: req.body?.feedback ? String(req.body.feedback) : undefined
      })
    )
  );

  app.post(
    "/api/workspaces/:id/orders/:orderId/resume",
    handleOrderAction((req) =>
      orderEngine.resumeHeldOrder({
        orderId: String(req.params.orderId),
        commandId: String(req.body?.commandId ?? crypto.randomUUID()),
        expectedRevision: Number(req.body?.expectedRevision)
      })
    )
  );

  app.post(
    "/api/workspaces/:id/orders/:orderId/retry",
    handleOrderAction((req) =>
      orderEngine.retryFailedOrder({
        orderId: String(req.params.orderId),
        commandId: String(req.body?.commandId ?? crypto.randomUUID()),
        expectedRevision: Number(req.body?.expectedRevision)
      })
    )
  );

  app.post(
    "/api/workspaces/:id/orders/:orderId/clone",
    handleOrderAction((req) =>
      orderEngine.cloneOrder({
        orderId: String(req.params.orderId),
        commandId: String(req.body?.commandId ?? crypto.randomUUID())
      })
    )
  );

  app.post(
    "/api/workspaces/:id/orders/:orderId/cancel",
    handleOrderAction((req) =>
      orderEngine.cancelOrder({
        orderId: String(req.params.orderId),
        commandId: String(req.body?.commandId ?? crypto.randomUUID()),
        expectedRevision: Number(req.body?.expectedRevision)
      })
    )
  );

  // PM Chat (읽기 전용 질의 + 오더 전환)
  app.get("/api/workspaces/:id/chat", (req, res) => {
    const staffId = typeof req.query.staffId === "string" ? req.query.staffId : undefined;
    const rows = staffId
      ? (db.db
          .prepare("SELECT * FROM chat_messages WHERE workspace_id = ? AND staff_id = ? ORDER BY id ASC LIMIT 100")
          .all(req.params.id, staffId) as Record<string, unknown>[])
      : (db.db
          .prepare("SELECT * FROM chat_messages WHERE workspace_id = ? ORDER BY id ASC LIMIT 100")
          .all(req.params.id) as Record<string, unknown>[]);

    const messages: ChatMessageRecord[] = rows.map((r) => ({
      id: Number(r.id),
      workspaceId: String(r.workspace_id),
      staffId: r.staff_id ? String(r.staff_id) : undefined,
      role: String(r.role) as "PM" | "AGENT",
      body: String(r.body),
      attachmentArtifactId: r.attachment_artifact_id ? String(r.attachment_artifact_id) : undefined,
      convertedOrderId: r.converted_order_id ? String(r.converted_order_id) : undefined,
      createdAt: String(r.created_at)
    }));
    res.json({ messages });
  });

  const broadcastWs = (payload: unknown) => {
    const raw = JSON.stringify(payload);
    for (const ws of clients) {
      if (ws.readyState === ws.OPEN) ws.send(raw);
    }
  };

  app.post("/api/workspaces/:id/chat", async (req, res) => {
    const { staffId, body, attachmentArtifactId } = req.body ?? {};
    if (!body) {
      res.status(400).json({ error: "BODY_REQUIRED" });
      return;
    }
    const ws = officeStore.getWorkspace(req.params.id);
    if (!ws) {
      res.status(404).json({ error: "WORKSPACE_NOT_FOUND" });
      return;
    }
    const now = new Date().toISOString();
    const staff = staffId ? officeStore.getStaff(String(staffId)) : null;

    const pmInsert = db.db
      .prepare(
        `INSERT INTO chat_messages (workspace_id, staff_id, role, body, attachment_artifact_id, created_at)
         VALUES (?, ?, 'PM', ?, ?, ?)`
      )
      .run(
        req.params.id,
        staff?.id ?? null,
        String(body),
        attachmentArtifactId ? String(attachmentArtifactId) : null,
        now
      );

    // 선택 직원의 어댑터를 readOnly: true로 실행 (실패 시 안전 안내 문구)
    const chatDir = path.join(config.dataRoot, ws.id, "chat");
    fs.mkdirSync(chatDir, { recursive: true });
    const promptFile = path.join(chatDir, `msg_${pmInsert.lastInsertRowid}.md`);
    fs.writeFileSync(
      promptFile,
      [
        `# PM Read-Only Question`,
        `- Workspace: ${ws.name}`,
        staff ? `- Role: ${staff.name} (${staff.roleId})` : "",
        `- Rule: Answer concisely in Korean. DO NOT modify any repository files.`,
        "",
        String(body)
      ]
        .filter(Boolean)
        .join("\n"),
      "utf-8"
    );

    let replyBody: string;
    try {
      const adapter = adapters.get(staff?.engine ?? "codex-cli");
      const ac = new AbortController();
      const result = await adapter.run(
        {
          taskId: `chat-${pmInsert.lastInsertRowid}`,
          orderId: "CHAT",
          nodeId: `chat-${pmInsert.lastInsertRowid}`,
          attemptId: "1",
          roleId: staff?.roleId ?? "PLANNER",
          staffId: staff?.id ?? "chat",
          promptFile,
          workDir: fs.existsSync(ws.repoPath) ? ws.repoPath : chatDir,
          outDir: chatDir,
          allowedPaths: [],
          timeoutSec: 60,
          env: {},
          readOnly: true
        },
        () => undefined,
        ac.signal
      );

      const lastMsgFile = path.join(chatDir, "last_message.md");
      if (result.status === "OK" && fs.existsSync(lastMsgFile)) {
        replyBody = fs.readFileSync(lastMsgFile, "utf-8").trim().slice(0, 4000);
      } else if (result.status === "OK") {
        replyBody = `[${staff?.name ?? "에이전트"} · 읽기 전용] ${result.summaryLine}`;
      } else if (result.errorCode === "CLI_NOT_FOUND") {
        replyBody = `⚠️ [${staff?.name ?? "에이전트"}]의 엔진(${staff?.engine ?? "codex-cli"}) CLI가 이 PC에 설치되어 있지 않습니다. [👥 직원 관리]에서 설치된 엔진(codex-cli)으로 변경하거나 Fake 모드로 실행해 주세요.`;
      } else {
        replyBody = `[${staff?.name ?? "에이전트"}] 응답을 가져오지 못했습니다 (${result.errorCode ?? result.status}: ${result.summaryLine}).`;
      }
    } catch {
      replyBody = `[${staff?.name ?? "에이전트"}] 현재 CLI 연결이 불가합니다. 환경 점검을 확인해 주세요.`;
    }

    const agentAt = new Date().toISOString();
    const agentInsert = db.db
      .prepare(
        `INSERT INTO chat_messages (workspace_id, staff_id, role, body, created_at)
         VALUES (?, ?, 'AGENT', ?, ?)`
      )
      .run(req.params.id, staff?.id ?? null, replyBody, agentAt);

    broadcastWs({
      type: "CHAT_MESSAGE",
      workspaceId: req.params.id,
      message: {
        id: Number(agentInsert.lastInsertRowid),
        workspaceId: req.params.id,
        staffId: staff?.id,
        role: "AGENT",
        body: replyBody,
        createdAt: agentAt
      }
    });

    res.status(201).json({
      pmMessageId: Number(pmInsert.lastInsertRowid),
      agentMessageId: Number(agentInsert.lastInsertRowid),
      reply: replyBody
    });
  });

  app.post("/api/workspaces/:id/chat/:messageId/to-order", (req, res) => {
    const row = db.db
      .prepare("SELECT * FROM chat_messages WHERE id = ? AND workspace_id = ?")
      .get(Number(req.params.messageId), req.params.id) as Record<string, unknown> | undefined;
    if (!row) {
      res.status(404).json({ error: "MESSAGE_NOT_FOUND" });
      return;
    }
    const body = String(row.body);
    const order = orderEngine.createOrder({
      workspaceId: req.params.id,
      commandId: `chat-to-order-${req.params.messageId}`,
      title: body.slice(0, 40),
      instruction: body,
      track: (req.body?.track ?? "DEV") as OrderTrackType
    });
    db.db
      .prepare("UPDATE chat_messages SET converted_order_id = ? WHERE id = ?")
      .run(order.id, Number(req.params.messageId));
    res.status(201).json({ order });
  });

  // Artifacts serving (MP4 Range support)
  app.get("/artifacts/:artifactId", (req, res) => {
    const art = orderEngine.getArtifactFile(req.params.artifactId);
    if (!art || art.availability !== "AVAILABLE" || !fs.existsSync(art.path)) {
      res.status(404).json({ error: "ARTIFACT_NOT_AVAILABLE" });
      return;
    }
    const stat = fs.statSync(art.path);
    const isMp4 = art.path.endsWith(".mp4");
    const contentType = isMp4
      ? "video/mp4"
      : art.path.endsWith(".png")
        ? "image/png"
        : art.path.endsWith(".gif")
          ? "image/gif"
          : "text/plain; charset=utf-8";

    const range = req.headers.range;
    if (isMp4 && range) {
      const m = /bytes=(\d+)-(\d*)/.exec(range);
      if (m) {
        const start = parseInt(m[1], 10);
        const end = m[2] ? parseInt(m[2], 10) : stat.size - 1;
        res.writeHead(206, {
          "Content-Range": `bytes ${start}-${end}/${stat.size}`,
          "Accept-Ranges": "bytes",
          "Content-Length": end - start + 1,
          "Content-Type": contentType
        });
        fs.createReadStream(art.path, { start, end }).pipe(res);
        return;
      }
    }
    res.writeHead(200, { "Content-Length": stat.size, "Content-Type": contentType });
    fs.createReadStream(art.path).pipe(res);
  });

  // Optional built web static serving
  if (opts.webDistDir && fs.existsSync(opts.webDistDir)) {
    app.use(express.static(opts.webDistDir));
  }

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  server.on("upgrade", (req, socket, head) => {
    if (!sessionManager.checkOriginAndHost(req) || !sessionManager.getSession(req.headers.cookie)) {
      socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      clients.add(ws);
      ws.on("close", () => clients.delete(ws));
    });
  });

  orderEngine.onLiveUpdate((workspaceId, state) => {
    const payload = JSON.stringify({ type: "OFFICE_LIVE_UPDATED", workspaceId, state });
    for (const ws of clients) {
      if (ws.readyState === ws.OPEN) {
        ws.send(payload);
      }
    }
  });

  orderEngine.onLogLine((ev) => {
    const payload = JSON.stringify({ type: "LOG_LINE", ...ev });
    for (const ws of clients) {
      if (ws.readyState === ws.OPEN) {
        ws.send(payload);
      }
    }
  });

  return {
    app,
    server,
    wss,
    db,
    officeStore,
    orderEngine,
    sessionManager,
    adapters,
    async close() {
      orderEngine.stopSchedulers();
      for (const ws of clients) ws.close();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db.close();
    }
  };
}
