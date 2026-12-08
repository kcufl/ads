import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  CLI_LAUNCH_SPECS,
  buildWhitelistedEnv,
  checkCliHealth,
  killProcessTree,
  maskSecrets,
  resolveWindowsExecutable
} from "./launchSpecs.js";
import type { AgentAdapter, AgentHealth, AgentResult, AgentTask } from "./types.js";

export class CodexAdapter implements AgentAdapter {
  public readonly engine = "codex-cli" as const;

  public async healthCheck(): Promise<AgentHealth> {
    return checkCliHealth(CLI_LAUNCH_SPECS["codex-cli"]);
  }

  public async run(
    task: AgentTask,
    onProgress: (line: string) => void,
    signal: AbortSignal
  ): Promise<AgentResult> {
    fs.mkdirSync(task.outDir, { recursive: true });
    const lastMessagePath = path.join(task.outDir, "last_message.md");
    const logPath = path.join(task.outDir, `${task.nodeId}_codex.log`);
    const logStream = fs.createWriteStream(logPath, { flags: "a" });

    const sandboxMode = task.readOnly
      ? "read-only"
      : task.roleId === "RECORDER"
        ? "danger-full-access"
        : "workspace-write";

    const args = [
      "exec",
      "--cd",
      task.workDir,
      "--skip-git-repo-check",
      "--sandbox",
      sandboxMode,
      "--json",
      "--output-last-message",
      lastMessagePath,
      "-"
    ];

    const resolved = resolveWindowsExecutable("codex");
    const cmdDisplay = `${resolved.command} ${[...resolved.prefixArgs, ...args].join(" ")}`;
    logStream.write(
      `=== [${new Date().toISOString()}] START ${task.roleId} (${task.orderId}) ===\n` +
        `[CWD] ${task.workDir}\n` +
        `[PROMPT] ${task.promptFile}\n` +
        `[CMD] ${cmdDisplay}\n` +
        `----------------------------------------\n`
    );
    onProgress(`[CMD] codex exec --sandbox ${sandboxMode} --cd ${task.workDir}`);

    const child = spawn(resolved.command, [...resolved.prefixArgs, ...args], {
      cwd: task.workDir,
      env: buildWhitelistedEnv(task.env),
      shell: false,
      windowsHide: true
    });

    const promptContent = fs.readFileSync(task.promptFile, "utf-8");
    child.stdin.write(promptContent);
    child.stdin.end();

    let timedOut = false;
    let cancelled = false;
    let lastSummary = `${task.roleId} 작업 진행 중`;

    const timeout = setTimeout(() => {
      timedOut = true;
      killProcessTree(child.pid);
    }, task.timeoutSec * 1000);

    const onAbort = () => {
      cancelled = true;
      killProcessTree(child.pid);
    };
    signal.addEventListener("abort", onAbort, { once: true });

    let stdoutBuf = "";
    child.stdout.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf-8");
      logStream.write(maskSecrets(text));
      stdoutBuf += text;
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() ?? "";
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        try {
          const ev = JSON.parse(line) as { type?: string; message?: string; item?: { text?: string } };
          const msg = ev.item?.text || ev.message || ev.type;
          if (msg) {
            lastSummary = maskSecrets(String(msg)).slice(0, 120);
            onProgress(lastSummary);
          }
        } catch {
          const masked = maskSecrets(line).slice(0, 120);
          onProgress(masked);
        }
      }
    });

    let lastStderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      const text = maskSecrets(chunk.toString("utf-8"));
      logStream.write(text);
      const line = text.trim().split(/\r?\n/).filter(Boolean).at(-1);
      if (line) lastStderr = line.slice(0, 180);
    });

    const exitCode = await new Promise<number | null>((resolve) => {
      child.on("close", (code) => resolve(code));
      child.on("error", () => resolve(-1));
    });

    clearTimeout(timeout);
    signal.removeEventListener("abort", onAbort);
    logStream.write(`\n=== [${new Date().toISOString()}] EXIT code=${exitCode} timedOut=${timedOut} cancelled=${cancelled} ===\n`);
    logStream.end();

    if (timedOut) {
      return {
        status: "TIMEOUT",
        errorCode: "STEP_TIMEOUT",
        retryable: true,
        outputFiles: [],
        summaryLine: `단계 타임아웃(${task.timeoutSec}s)`,
        logPath
      };
    }

    if (cancelled) {
      return {
        status: "CANCELLED",
        errorCode: "CANCELLED",
        retryable: false,
        outputFiles: [],
        summaryLine: "작업이 취소되었습니다.",
        logPath
      };
    }

    const outputFiles = fs.existsSync(lastMessagePath) ? [lastMessagePath] : [];
    if (exitCode !== 0) {
      return {
        status: "FAILED",
        errorCode: "AGENT_EXIT_NONZERO",
        retryable: true,
        outputFiles,
        summaryLine: lastStderr || `Codex 종료 코드 ${exitCode}`,
        logPath
      };
    }

    return {
      status: "OK",
      retryable: false,
      outputFiles,
      summaryLine: lastSummary,
      logPath
    };
  }
}
