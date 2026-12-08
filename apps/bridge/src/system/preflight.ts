import { spawnSync } from "node:child_process";
import fs from "node:fs";
import type { PreflightCheckItem, PreflightReport, ProjectType } from "@ads/shared-types";
import type { AdapterRegistry } from "../adapters/adapterRegistry.js";
import type { BridgeConfig } from "../config.js";

function probeCommand(cmd: string, args: string[]): { ok: boolean; version?: string } {
  const res = spawnSync(cmd, args, { encoding: "utf-8", timeout: 4000, windowsHide: true });
  if (res.error || res.status !== 0) return { ok: false };
  const firstLine = (res.stdout || res.stderr || "").trim().split(/\r?\n/)[0];
  return { ok: true, version: firstLine };
}

export async function runPreflight(
  config: BridgeConfig,
  registry: AdapterRegistry,
  projectType: ProjectType = "UNITY_GAME"
): Promise<PreflightReport> {
  const items: PreflightCheckItem[] = [];
  const isUnity = projectType === "UNITY_GAME";

  // 1. Unity Hub Editors (UNITY_GAME 전용)
  let unityVersions: string[] = [];
  if (fs.existsSync(config.unityHubEditorRoot)) {
    unityVersions = fs
      .readdirSync(config.unityHubEditorRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();
  }
  if (isUnity) {
    items.push({
      id: "unity",
      label: "Unity Editor",
      status: unityVersions.length > 0 ? "OK" : "MISSING",
      version: unityVersions.at(-1),
      message:
        unityVersions.length > 0
          ? `설치된 버전: ${unityVersions.join(", ")}`
          : `Unity Hub 경로(${config.unityHubEditorRoot})에서 에디터를 찾을 수 없습니다.`
    });
  } else {
    const node = probeCommand("node", ["-v"]);
    items.push({
      id: "node",
      label: "Node.js 런타임",
      status: node.ok ? "OK" : "WARN",
      version: node.version,
      message: node.ok ? undefined : "Node.js를 찾을 수 없습니다."
    });
  }

  // 2. git (공통 필수)
  const git = probeCommand("git", ["--version"]);
  items.push({
    id: "git",
    label: "Git",
    status: git.ok ? "OK" : "MISSING",
    version: git.version,
    message: git.ok ? undefined : "git을 찾을 수 없습니다."
  });

  // 3. Unity 전용 도구 (ffprobe, Python sprite-gen, 그래픽 세션)
  if (isUnity) {
    const ffprobe = probeCommand("ffprobe", ["-version"]);
    items.push({
      id: "ffprobe",
      label: "FFmpeg / FFprobe",
      status: ffprobe.ok ? "OK" : "WARN",
      version: ffprobe.version,
      message: ffprobe.ok ? undefined : "실제 MP4 녹화 검증에 필요합니다 (winget install Gyan.FFmpeg)."
    });

    const py = probeCommand("python", ["--version"]);
    items.push({
      id: "python",
      label: "Python 3.11+",
      status: py.ok ? "OK" : "WARN",
      version: py.version,
      message: py.ok ? undefined : "sprite-gen 파이프라인 실행에 필요합니다."
    });

    const sessionName = process.env.SESSIONNAME ?? "Console";
    const hasDesktop = process.platform !== "win32" || sessionName.toLowerCase() !== "services";
    items.push({
      id: "graphics-session",
      label: "그래픽 데스크톱 세션",
      status: hasDesktop ? "OK" : "WARN",
      message: hasDesktop ? `세션: ${sessionName}` : "서비스 세션에서는 Unity 플레이 녹화가 불가합니다."
    });
  }

  // 6. Agent engines
  const engines = await registry.healthCheckAll();
  const anyEngineOk = Object.values(engines).some((e) => e.ok);
  items.push({
    id: "agents",
    label: "AI 에이전트 CLI",
    status: anyEngineOk ? "OK" : "WARN",
    message: anyEngineOk
      ? Object.entries(engines)
          .filter(([, v]) => v.ok)
          .map(([k, v]) => `${k}(${v.version ?? "ok"})`)
          .join(", ")
      : "사용 가능한 에이전트 CLI가 없습니다."
  });

  const ok = items.every((i) => i.status !== "MISSING");
  return {
    checkedAt: new Date().toISOString(),
    ok,
    items,
    unityVersions,
    engines
  };
}
