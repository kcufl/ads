import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { simpleGit } from "simple-git";
import { afterEach, describe, expect, it } from "vitest";
import { FakeAdapter } from "../adapters/fakeAdapter.js";
import type { BridgeConfig } from "../config.js";
import { BridgeDatabase } from "../db/database.js";
import { cleanupExpiredArtifacts } from "../git/artifactCleaner.js";
import { findPathViolations, matchGlob } from "../git/gitGuard.js";
import { buildExecutionPlan } from "../orchestrator/planBuilder.js";
import { verifyRecordingOutput } from "../runners/recordingVerifier.js";
import { normalizeSpriteManifest } from "../runners/spriteGenRunner.js";
import { createBridgeServer, type BridgeRuntime } from "../server.js";
import { createDefaultOfficeLayout, OfficeStore, validateOfficeLayout } from "../workspace/officeStore.js";
import { detectMonorepo } from "../workspace/repoMapIndexer.js";

const tempDirs: string[] = [];
const runtimes: BridgeRuntime[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeTestConfig(dataRoot: string): BridgeConfig {
  return {
    port: 0,
    host: "127.0.0.1",
    dataRoot,
    unityHubEditorRoot: "C:\\Program Files\\Unity\\Hub\\Editor",
    globalHeavyJobLimit: 1,
    diskLimits: {
      totalGb: 50,
      perOrderGb: 2,
      maxActiveWorktreesPerWorkspace: 3,
      mediaRetentionDays: 7
    },
    sessionTtlSec: 43200,
    defaultStepTimeoutSec: 30,
    defaultOrderTimeoutSec: 120,
    customCli: null
  };
}

async function waitForStatus(
  rt: BridgeRuntime,
  orderId: string,
  target: string,
  timeoutMs = 5000
): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const o = rt.orderEngine.getOrder(orderId);
    if (o?.status === target) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  const actual = rt.orderEngine.getOrder(orderId)?.status;
  throw new Error(`Timed out waiting for ${orderId} to reach ${target} (actual: ${actual})`);
}

afterEach(async () => {
  while (runtimes.length > 0) {
    await runtimes.pop()!.close();
  }
  while (tempDirs.length > 0) {
    try {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      // ignore Windows transient git handle in temp cleanup
    }
  }
});

describe("SQLite, OfficeStore & Swap Transactions", () => {
  it("runs migrations and enforces single ACTIVE per non-CUSTOM role via Swap transaction", () => {
    const db = new BridgeDatabase(":memory:");
    const store = new OfficeStore(db);
    const ws = store.createWorkspace({ name: "TestGame", repoPath: "C:\\fake\\repo" });

    const dev1 = store.createStaff(ws.id, { name: "Dev-1", roleId: "DEVELOPER", state: "ACTIVE" });
    const dev2 = store.createStaff(ws.id, { name: "Dev-2", roleId: "DEVELOPER", state: "ACTIVE" });

    const list = store.listStaff(ws.id);
    expect(list.find((s) => s.id === dev1.id)?.state).toBe("BENCH");
    expect(list.find((s) => s.id === dev2.id)?.state).toBe("ACTIVE");

    // CUSTOM roles can have multiple ACTIVE simultaneously
    const c1 = store.createStaff(ws.id, { name: "Writer", roleId: "CUSTOM", customRoleName: "시나리오", state: "ACTIVE" });
    const c2 = store.createStaff(ws.id, { name: "Shader", roleId: "CUSTOM", customRoleName: "셰이더", state: "ACTIVE" });
    expect(store.getStaff(c1.id)?.state).toBe("ACTIVE");
    expect(store.getStaff(c2.id)?.state).toBe("ACTIVE");

    // Layout validation
    const layout = createDefaultOfficeLayout("wood-classic", 6);
    expect(validateOfficeLayout(layout, 6).ok).toBe(true);
    layout.slots[0].x = 9999;
    expect(validateOfficeLayout(layout, 6).ok).toBe(false);

    // MONOREPO_FULLSTACK workspace uses FE+BE allowedPaths & monorepo layout
    const webWs = store.createWorkspace({
      name: "FullStackApp",
      repoPath: "C:\\fake\\web",
      projectType: "MONOREPO_FULLSTACK",
      repoLayout: "MONOREPO"
    });
    expect(webWs.projectType).toBe("MONOREPO_FULLSTACK");
    expect(webWs.repoLayout).toBe("MONOREPO");
    const webDev = store.createStaff(webWs.id, { name: "WebDev", roleId: "DEVELOPER" });
    expect(webDev.allowedPaths).toContain("apps/**");
    expect(webDev.allowedPaths).not.toContain("Assets/Scripts/**");
    const feDev = store.createStaff(webWs.id, { name: "FE", roleId: "FRONTEND_DEV" });
    const beDev = store.createStaff(webWs.id, { name: "BE", roleId: "BACKEND_DEV" });
    expect(feDev.allowedPaths).toContain("apps/web/**");
    expect(beDev.allowedPaths).toContain("apps/api/**");

    // Monorepo detection on current ADS workspace root
    const detected = detectMonorepo(path.resolve(process.cwd(), "../.."));
    expect(detected.isMonorepo).toBe(true);
    expect(detected.packages.some((p) => p.role === "frontend")).toBe(true);
    expect(detected.packages.some((p) => p.role === "backend")).toBe(true);

    db.close();
  });
});

describe("PlanBuilder, Glob Path Guard & RecordingVerifier", () => {
  it("builds Dev Track with optional PLANNER and RECORDER", () => {
    const db = new BridgeDatabase(":memory:");
    const store = new OfficeStore(db);
    const ws = store.createWorkspace({ name: "UnityApp", repoPath: "C:\\fake" });
    const planner = store.createStaff(ws.id, { name: "Codex-Plan", roleId: "PLANNER" });
    store.createStaff(ws.id, { name: "Anti-Dev", roleId: "DEVELOPER" });
    store.createStaff(ws.id, { name: "Codex-Rec", roleId: "RECORDER" });

    const staff = store.listStaff(ws.id);
    const planOn = buildExecutionPlan({ track: "DEV", activeStaff: staff, requirePlanApproval: true });
    expect(planOn.nodes.some((n) => n.nodeId === "gate-plan-review")).toBe(true);
    expect(planOn.nodes.some((n) => n.roleId === "RECORDER")).toBe(true);

    // Full-stack ordering: BACKEND_DEV must execute before FRONTEND_DEV
    const fsWs = store.createWorkspace({ name: "FullStack", repoPath: "C:\\fake", projectType: "MONOREPO_FULLSTACK" });
    store.createStaff(fsWs.id, { name: "FE", roleId: "FRONTEND_DEV" });
    store.createStaff(fsWs.id, { name: "BE", roleId: "BACKEND_DEV" });
    const fsPlan = buildExecutionPlan({ track: "DEV", activeStaff: store.listStaff(fsWs.id), requirePlanApproval: false });
    const beIdx = fsPlan.nodes.findIndex((n) => n.roleId === "BACKEND_DEV");
    const feIdx = fsPlan.nodes.findIndex((n) => n.roleId === "FRONTEND_DEV");
    expect(beIdx).toBeGreaterThanOrEqual(0);
    expect(beIdx).toBeLessThan(feIdx);

    // Turning off PLANNER chip removes gate-plan-review
    const planOff = buildExecutionPlan({
      track: "DEV",
      activeStaff: staff,
      requirePlanApproval: true,
      nodeOverrides: { [`node-planner-${planner.id}`]: false }
    });
    expect(planOff.nodes.some((n) => n.nodeId === "gate-plan-review")).toBe(false);
    db.close();
  });

  it("detects allowedPaths violations", () => {
    expect(matchGlob("Assets/Scripts/Player.cs", "Assets/Scripts/**")).toBe(true);
    expect(findPathViolations(["Assets/Scripts/A.cs", "ProjectSettings/TagManager.asset"], ["Assets/Scripts/**"])).toEqual([
      "ProjectSettings/TagManager.asset"
    ]);
  });

  it("verifies recording result.json and candidateSha", () => {
    const dir = makeTempDir("ads-rec-");
    fs.writeFileSync(path.join(dir, "play_capture.mp4"), "FAKE_VIDEO");
    fs.writeFileSync(path.join(dir, "unity_player.log"), "OK");
    fs.writeFileSync(
      path.join(dir, "result.json"),
      JSON.stringify({
        status: "OK",
        errorCode: null,
        candidateSha: "abc1234",
        unityVersion: "6000.0.34f1",
        scene: "Assets/Scenes/Review.unity",
        video: { path: "play_capture.mp4", durationSec: 10, fps: 20, width: 1280, height: 720 },
        logs: { build: "unity_build.log", player: "unity_player.log" },
        startedAt: new Date().toISOString(),
        finishedAt: new Date().toISOString()
      })
    );

    expect(verifyRecordingOutput({ recordDir: dir, expectedCandidateSha: "abc1234", skipFfprobe: true }).ok).toBe(true);
    const mismatch = verifyRecordingOutput({ recordDir: dir, expectedCandidateSha: "wrongsha", skipFfprobe: true });
    expect(mismatch.ok).toBe(false);
    expect(mismatch.errorCode).toBe("CAPTURE_INVALID");
  });
});

describe("OrderEngine End-to-End Flow (Git Worktree, Idempotency, Revision, ON_HOLD)", () => {
  it("runs Dev Track from QUEUED -> PLAN_REVIEW -> REVIEW_READY -> Request Revision -> MERGE -> DONE", async () => {
    const dataRoot = makeTempDir("ads-data-");
    const repoDir = makeTempDir("ads-repo-");

    // Initialize real temporary Git repo
    const git = simpleGit(repoDir);
    await git.init(["-b", "main"]);
    await git.addConfig("user.email", "test@ads.local");
    await git.addConfig("user.name", "ADS Test");
    fs.mkdirSync(path.join(repoDir, "Assets", "Scripts"), { recursive: true });
    fs.writeFileSync(path.join(repoDir, "Assets", "Scripts", "Init.cs"), "// init\n");
    await git.add(["-A"]);
    await git.commit("initial commit");

    const rt = createBridgeServer(makeTestConfig(dataRoot), {
      dbPath: ":memory:",
      useFakeAdapters: true
    });
    runtimes.push(rt);

    const ws = rt.officeStore.createWorkspace({
      name: "DemoUnity",
      repoPath: repoDir,
      targetBranch: "main"
    });
    rt.officeStore.createStaff(ws.id, { name: "Codex-Plan", roleId: "PLANNER", engine: "codex-cli" });
    const dev = rt.officeStore.createStaff(ws.id, { name: "Anti-Dev", roleId: "DEVELOPER", engine: "antigravity" });
    rt.officeStore.createStaff(ws.id, { name: "Codex-Rec", roleId: "RECORDER", engine: "codex-cli" });

    // Create order (idempotent commandId)
    const o1 = rt.orderEngine.createOrder({
      workspaceId: ws.id,
      commandId: "cmd-create-1",
      title: "플레이어 이동 속도 개선",
      instruction: "OrderChange.cs를 생성하라",
      track: "DEV"
    });
    const o1Dup = rt.orderEngine.createOrder({
      workspaceId: ws.id,
      commandId: "cmd-create-1",
      title: "중복 요청",
      instruction: "무시되어야 함",
      track: "DEV"
    });
    expect(o1Dup.id).toBe(o1.id);

    // Wait for PLAN_REVIEW
    await waitForStatus(rt, o1.id, "PLAN_REVIEW");
    const atPlan = rt.orderEngine.getOrder(o1.id)!;

    // Optimistic lock test: wrong revision throws StaleRevisionError
    await expect(
      rt.orderEngine.approvePlan({ orderId: o1.id, commandId: "cmd-bad", expectedRevision: 999 })
    ).rejects.toThrow("STALE_REVISION");

    // Approve plan
    await rt.orderEngine.approvePlan({
      orderId: o1.id,
      commandId: "cmd-approve-plan",
      expectedRevision: atPlan.statusRevision
    });

    // Wait for REVIEW_READY
    await waitForStatus(rt, o1.id, "REVIEW_READY");
    const atReview = rt.orderEngine.getOrder(o1.id)!;
    expect(atReview.candidateSha).toBeTruthy();

    // Request Revision from DEVELOPER node
    const devNodeId = `node-developer-${dev.id}`;
    await rt.orderEngine.requestRevision(o1.id, {
      commandId: "cmd-rev-1",
      expectedRevision: atReview.statusRevision,
      targetNodeId: devNodeId,
      feedback: "주석 내용을 조금 더 보강해 주세요"
    });
    await waitForStatus(rt, o1.id, "REVIEW_READY");
    const afterRev = rt.orderEngine.getOrder(o1.id)!;
    expect(afterRev.attempt).toBe(2);

    // Test ON_HOLD expiration and resume
    const futureMs = Date.now() + 25 * 3600 * 1000;
    expect(rt.orderEngine.checkExpiredApprovals(futureMs)).toBe(1);
    const held = rt.orderEngine.getOrder(o1.id)!;
    expect(held.status).toBe("ON_HOLD");

    const resumed = rt.orderEngine.resumeHeldOrder({
      orderId: o1.id,
      commandId: "cmd-resume-1",
      expectedRevision: held.statusRevision
    });
    expect(resumed.status).toBe("REVIEW_READY");

    // Final Approve & Merge
    const merged = await rt.orderEngine.approveMerge({
      orderId: o1.id,
      commandId: "cmd-merge-1",
      expectedRevision: resumed.statusRevision
    });
    expect(merged.status).toBe("DONE");
    expect(merged.mergedSha).toBeTruthy();
    expect(fs.existsSync(path.join(repoDir, "Assets", "Scripts", "OrderChange.cs"))).toBe(true);
  });

  it("blocks unauthorized path modification with PATH_VIOLATION", async () => {
    const dataRoot = makeTempDir("ads-data-pv-");
    const repoDir = makeTempDir("ads-repo-pv-");
    const git = simpleGit(repoDir);
    await git.init(["-b", "main"]);
    await git.addConfig("user.email", "test@ads.local");
    await git.addConfig("user.name", "ADS Test");
    fs.writeFileSync(path.join(repoDir, "README.md"), "init\n");
    await git.add(["-A"]);
    await git.commit("init");

    const rt = createBridgeServer(makeTestConfig(dataRoot), {
      dbPath: ":memory:",
      useFakeAdapters: true
    });
    runtimes.push(rt);

    rt.adapters.register(new FakeAdapter("antigravity", { violatePath: "ProjectSettings/Bad.asset" }));

    const ws = rt.officeStore.createWorkspace({
      name: "PvRepo",
      repoPath: repoDir,
      targetBranch: "main",
      requirePlanApproval: false
    });
    rt.officeStore.createStaff(ws.id, { name: "Dev", roleId: "DEVELOPER", engine: "antigravity" });

    const order = rt.orderEngine.createOrder({
      workspaceId: ws.id,
      commandId: "cmd-pv-1",
      title: "위반 테스트",
      instruction: "경로 위반 발생",
      track: "DEV"
    });

    await waitForStatus(rt, order.id, "FAILED");
    expect(rt.orderEngine.getOrder(order.id)?.errorCode).toBe("PATH_VIOLATION");

    // Clone failed order & verify cloned order exists
    const cloned = rt.orderEngine.cloneOrder({ orderId: order.id, commandId: "cmd-clone-1" });
    expect(cloned.id).not.toBe(order.id);
    expect(cloned.title).toContain("(복제)");
    await waitForStatus(rt, cloned.id, "FAILED");
  });
});

describe("SpriteManifest Normalizer, Recovery, Artifact Cleanup & HTTP Session Auth", () => {
  it("normalizes top-left manifest coordinates to Unity bottom-left and rejects invalid frames", () => {
    const valid = normalizeSpriteManifest({
      characterId: "hero",
      atlasWidth: 256,
      atlasHeight: 128,
      origin: "top-left",
      states: [{ name: "idle", fps: 12, loop: true }],
      frames: [{ name: "idle_0", state: "idle", index: 0, x: 0, y: 0, width: 32, height: 32 }]
    });
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      // unityY = 128 - 0 - 32 = 96
      expect(valid.manifest.frames[0].unityY).toBe(96);
      expect(valid.manifest.origin).toBe("bottom-left");
    }

    const outOfBounds = normalizeSpriteManifest({
      characterId: "hero",
      atlasWidth: 64,
      atlasHeight: 64,
      states: [{ name: "idle", fps: 12, loop: true }],
      frames: [{ name: "idle_0", state: "idle", index: 0, x: 40, y: 0, width: 32, height: 32 }]
    });
    expect(outOfBounds.ok).toBe(false);

    const badFps = normalizeSpriteManifest({
      characterId: "hero",
      atlasWidth: 64,
      atlasHeight: 64,
      states: [{ name: "idle", fps: 0, loop: true }],
      frames: [{ name: "idle_0", state: "idle", index: 0, x: 0, y: 0, width: 32, height: 32 }]
    });
    expect(badFps.ok).toBe(false);
  });

  it("recovers interrupted orders on startup and expires old artifacts", () => {
    const dataRoot = makeTempDir("ads-recov-");
    const dbFile = path.join(dataRoot, "bridge.db");
    const rt1 = createBridgeServer(makeTestConfig(dataRoot), { dbPath: dbFile, useFakeAdapters: true });
    const ws = rt1.officeStore.createWorkspace({ name: "RecovWS", repoPath: dataRoot });

    // Insert simulated in-flight order + expired artifact on a DONE order
    const now = new Date().toISOString();
    rt1.db.db
      .prepare(
        `INSERT INTO orders (id, workspace_id, title, instruction, track, status, status_revision, attempt, execution_plan_json, created_at)
         VALUES ('ORD-CRASH', ?, 'crash', 'test', 'DEV', 'PRODUCING', 1, 1, '{"track":"DEV","executionMode":"SEQUENTIAL","requirePlanApproval":false,"nodes":[]}', ?)`
      )
      .run(ws.id, now);
    rt1.db.db
      .prepare(
        `INSERT INTO orders (id, workspace_id, title, instruction, track, status, status_revision, attempt, execution_plan_json, created_at)
         VALUES ('ORD-OLD', ?, 'old', 'test', 'DEV', 'DONE', 1, 1, '{"track":"DEV","executionMode":"SEQUENTIAL","requirePlanApproval":false,"nodes":[]}', ?)`
      )
      .run(ws.id, now);

    const oldFile = path.join(dataRoot, "old_capture.mp4");
    fs.writeFileSync(oldFile, "OLD");
    rt1.db.db
      .prepare(
        `INSERT INTO artifacts (id, workspace_id, order_id, attempt_id, kind, path, availability, expires_at)
         VALUES ('art-old', ?, 'ORD-OLD', '1', 'UNITY_VIDEO_MP4', ?, 'AVAILABLE', '2020-01-01T00:00:00.000Z')`
      )
      .run(ws.id, oldFile);

    // Close and reopen to trigger startup recovery & cleanup
    rt1.db.close();
    const rt2 = createBridgeServer(makeTestConfig(dataRoot), { dbPath: dbFile, useFakeAdapters: true });
    runtimes.push(rt2);

    expect(rt2.orderEngine.getOrder("ORD-CRASH")?.status).toBe("FAILED");
    expect(rt2.orderEngine.getOrder("ORD-CRASH")?.errorCode).toBe("BRIDGE_RESTARTED");
    expect(cleanupExpiredArtifacts(rt2.db)).toBe(0); // already expired on startup
    expect(rt2.orderEngine.getArtifactFile("art-old")?.availability).toBe("EXPIRED");
    expect(fs.existsSync(oldFile)).toBe(false);
  });

  it("enforces bootstrap token exchange, session cookie, and CSRF token on HTTP endpoints", async () => {
    const dataRoot = makeTempDir("ads-auth-");
    const cfg = makeTestConfig(dataRoot);
    const fixedPort = 41700 + Math.floor(Math.random() * 500);
    const rt2 = createBridgeServer({ ...cfg, port: fixedPort }, { dbPath: ":memory:", useFakeAdapters: true });
    runtimes.push(rt2);
    await new Promise<void>((resolve) => rt2.server.listen(fixedPort, "127.0.0.1", () => resolve()));
    const u2 = `http://127.0.0.1:${fixedPort}`;
    const tok2 = rt2.sessionManager.getBootstrapToken()!;

    // 1. Unauthenticated GET /api/roles -> 401
    const r1 = await fetch(`${u2}/api/roles`);
    expect(r1.status).toBe(401);

    const ex = await fetch(`${u2}/api/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: tok2 })
    });
    expect(ex.status).toBe(200);
    const cookie = ex.headers.get("set-cookie")!.split(";")[0];
    const { csrfToken } = (await ex.json()) as { csrfToken: string };

    // Reuse bootstrap token fails (1-time use)
    const reuse = await fetch(`${u2}/api/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: tok2 })
    });
    expect(reuse.status).toBe(401);

    // Mutating request without CSRF -> 403
    const noCsrf = await fetch(`${u2}/api/workspaces`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ name: "X", repoPath: dataRoot })
    });
    expect(noCsrf.status).toBe(403);

    // Mutating request with CSRF -> 201
    const okPost = await fetch(`${u2}/api/workspaces`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie, "X-CSRF-Token": csrfToken },
      body: JSON.stringify({ name: "AuthedWS", repoPath: dataRoot })
    });
    expect(okPost.status).toBe(201);
    const { workspace } = (await okPost.json()) as { workspace: { id: string } };

    // Read-only PM Chat invokes FakeAdapter and returns reply
    const chatRes = await fetch(`${u2}/api/workspaces/${workspace.id}/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie, "X-CSRF-Token": csrfToken },
      body: JSON.stringify({ body: "현재 구조 알려줘" })
    });
    expect(chatRes.status).toBe(201);
    const chatJson = (await chatRes.json()) as { reply: string };
    expect(chatJson.reply).toContain("읽기 전용");
  });

  it("auto-rebases and re-runs VERIFYING when target branch moves during REVIEW_READY", async () => {
    const dataRoot = makeTempDir("ads-data-mv-");
    const repoDir = makeTempDir("ads-repo-mv-");
    const git = simpleGit(repoDir);
    await git.init(["-b", "main"]);
    await git.addConfig("user.email", "test@ads.local");
    await git.addConfig("user.name", "ADS Test");
    fs.mkdirSync(path.join(repoDir, "Assets", "Scripts"), { recursive: true });
    fs.writeFileSync(path.join(repoDir, "Assets", "Scripts", "Base.cs"), "// base\n");
    await git.add(["-A"]);
    await git.commit("base");

    const rt = createBridgeServer(makeTestConfig(dataRoot), { dbPath: ":memory:", useFakeAdapters: true });
    runtimes.push(rt);
    const ws = rt.officeStore.createWorkspace({
      name: "MoveRepo",
      repoPath: repoDir,
      targetBranch: "main",
      requirePlanApproval: false
    });
    rt.officeStore.createStaff(ws.id, { name: "Dev", roleId: "DEVELOPER", engine: "antigravity" });
    rt.officeStore.createStaff(ws.id, { name: "Rec", roleId: "RECORDER", engine: "codex-cli" });

    const order = rt.orderEngine.createOrder({
      workspaceId: ws.id,
      commandId: "cmd-mv-1",
      title: "이동 테스트",
      instruction: "OrderChange.cs 추가",
      track: "DEV"
    });
    await waitForStatus(rt, order.id, "REVIEW_READY");
    const before = rt.orderEngine.getOrder(order.id)!;

    // Simulate another commit landing on main while order is in REVIEW_READY
    fs.writeFileSync(path.join(repoDir, "README.md"), "concurrent commit on main\n");
    await git.add(["README.md"]);
    await git.commit("concurrent main commit");

    // Approve merge detects TARGET_MOVED -> auto-rebase & re-verify -> REVIEW_READY with attempt=2
    await rt.orderEngine.approveMerge({
      orderId: order.id,
      commandId: "cmd-mv-merge-1",
      expectedRevision: before.statusRevision
    });
    await waitForStatus(rt, order.id, "REVIEW_READY");
    const reVerified = rt.orderEngine.getOrder(order.id)!;
    expect(reVerified.attempt).toBe(2);
    expect(reVerified.candidateSha).not.toBe(before.candidateSha);

    // Second approval succeeds cleanly
    const finalMerged = await rt.orderEngine.approveMerge({
      orderId: order.id,
      commandId: "cmd-mv-merge-2",
      expectedRevision: reVerified.statusRevision
    });
    expect(finalMerged.status).toBe("DONE");
  });
});
