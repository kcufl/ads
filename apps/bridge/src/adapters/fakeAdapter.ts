import fs from "node:fs";
import path from "node:path";
import type { AgentEngineType } from "@ads/shared-types";
import type { AgentAdapter, AgentHealth, AgentResult, AgentTask } from "./types.js";

export interface FakeAdapterBehavior {
  delayMs?: number;
  failErrorCode?: string;
  retryable?: boolean;
  violatePath?: string;
  writeFiles?: Record<string, string>;
  summaryLine?: string;
}

export class FakeAdapter implements AgentAdapter {
  public readonly engine: AgentEngineType;
  public behavior: FakeAdapterBehavior;

  constructor(engine: AgentEngineType = "codex-cli", behavior: FakeAdapterBehavior = {}) {
    this.engine = engine;
    this.behavior = behavior;
  }

  public async healthCheck(): Promise<AgentHealth> {
    return { ok: true, version: `fake-${this.engine}-1.0.0` };
  }

  public async run(
    task: AgentTask,
    onProgress: (line: string) => void,
    signal: AbortSignal
  ): Promise<AgentResult> {
    fs.mkdirSync(task.outDir, { recursive: true });
    const logPath = path.join(task.outDir, `${task.nodeId}.log`);
    const delay = this.behavior.delayMs ?? 25;

    onProgress(`[${task.roleId}] 작업 시작 (${this.engine})`);

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, delay);
      signal.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          reject(new Error("ABORTED"));
        },
        { once: true }
      );
    }).catch(() => undefined);

    if (signal.aborted) {
      fs.writeFileSync(logPath, "CANCELLED or TIMEOUT\n", "utf-8");
      return {
        status: "CANCELLED",
        errorCode: "CANCELLED",
        retryable: false,
        outputFiles: [],
        summaryLine: "작업이 취소되었습니다.",
        logPath
      };
    }

    if (this.behavior.failErrorCode) {
      fs.writeFileSync(logPath, `FAILED: ${this.behavior.failErrorCode}\n`, "utf-8");
      return {
        status: "FAILED",
        errorCode: this.behavior.failErrorCode,
        retryable: this.behavior.retryable ?? false,
        outputFiles: [],
        summaryLine: `오류 발생: ${this.behavior.failErrorCode}`,
        logPath
      };
    }

    const outputFiles: string[] = [];

    if (this.behavior.violatePath) {
      const full = path.join(task.workDir, this.behavior.violatePath);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, "// unauthorized change\n", "utf-8");
      outputFiles.push(this.behavior.violatePath);
    }

    if (this.behavior.writeFiles) {
      for (const [rel, content] of Object.entries(this.behavior.writeFiles)) {
        const full = path.join(task.workDir, rel);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, content, "utf-8");
        outputFiles.push(rel);
      }
    } else if (!task.readOnly) {
      if (task.roleId === "PLANNER") {
        const planPath = path.join(task.outDir, "01_plan_codex.md");
        fs.writeFileSync(
          planPath,
          `# 기획서 (${task.orderId})\n\n- 태스크 1: 요구사항 반영\n- 태스크 2: 검증 시나리오 확인\n`,
          "utf-8"
        );
        outputFiles.push(planPath);
      } else if (task.roleId === "DEVELOPER") {
        const rel = "Assets/Scripts/OrderChange.cs";
        const full = path.join(task.workDir, rel);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(
          full,
          `// Generated for ${task.orderId} attempt ${task.attemptId}\npublic class OrderChange {}\n`,
          "utf-8"
        );
        outputFiles.push(rel);
      } else if (task.roleId === "RECORDER") {
        const recDir = path.join(task.outDir, "03_record");
        fs.mkdirSync(recDir, { recursive: true });
        fs.writeFileSync(path.join(recDir, "unity_build.log"), "Build succeeded\n", "utf-8");
        fs.writeFileSync(path.join(recDir, "unity_player.log"), "Scenario completed\n", "utf-8");
        fs.writeFileSync(path.join(recDir, "play_capture.mp4"), "FAKE_MP4_BYTES", "utf-8");
        outputFiles.push(path.join(recDir, "play_capture.mp4"));
      } else {
        const reportPath = path.join(task.outDir, `${task.roleId}_${task.staffId}.md`);
        fs.writeFileSync(reportPath, `# ${task.roleId} 리포트\n\n검수 완료.\n`, "utf-8");
        outputFiles.push(reportPath);
      }
    }

    const summaryLine = this.behavior.summaryLine ?? `${task.roleId} 단계 완료`;
    fs.writeFileSync(logPath, `OK: ${summaryLine}\n`, "utf-8");
    onProgress(`[${task.roleId}] ${summaryLine}`);

    return {
      status: "OK",
      retryable: false,
      outputFiles,
      summaryLine,
      logPath
    };
  }
}
