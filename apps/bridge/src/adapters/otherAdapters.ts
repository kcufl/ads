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

function runGenericCli(
  binary: string,
  args: string[],
  task: AgentTask,
  onProgress: (line: string) => void,
  signal: AbortSignal,
  pipePromptStdin: boolean
): Promise<AgentResult> {
  return new Promise((resolve) => {
    fs.mkdirSync(task.outDir, { recursive: true });
    const logPath = path.join(task.outDir, `${task.nodeId}_${binary}.log`);
    const logStream = fs.createWriteStream(logPath, { flags: "a" });
    const resolved = resolveWindowsExecutable(binary);
    const cmdDisplay = `${resolved.command} ${[...resolved.prefixArgs, ...args].join(" ")}`;
    logStream.write(
      `=== [${new Date().toISOString()}] START ${task.roleId} (${task.orderId}) ===\n` +
        `[CWD] ${task.workDir}\n` +
        `[PROMPT] ${task.promptFile}\n` +
        `[CMD] ${cmdDisplay}\n` +
        `----------------------------------------\n`
    );
    onProgress(`[CMD] ${binary} ${args.slice(0, 4).join(" ")} ...`);

    const child = spawn(resolved.command, [...resolved.prefixArgs, ...args], {
      cwd: task.workDir,
      env: buildWhitelistedEnv(task.env),
      shell: false,
      windowsHide: true
    });

    if (pipePromptStdin) {
      child.stdin.write(fs.readFileSync(task.promptFile, "utf-8"));
      child.stdin.end();
    } else {
      child.stdin.end();
    }

    let timedOut = false;
    let cancelled = false;
    let lastLine = `${task.roleId} 실행 중`;

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child.pid);
    }, task.timeoutSec * 1000);

    const onAbort = () => {
      cancelled = true;
      killProcessTree(child.pid);
    };
    signal.addEventListener("abort", onAbort, { once: true });

    let deniedActions: string[] = [];
    let finalResponse = "";
    let stdoutBuf = "";

    child.stdout.on("data", (buf: Buffer) => {
      const txt = maskSecrets(buf.toString("utf-8"));
      logStream.write(txt);
      stdoutBuf += txt;
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() ?? "";
      for (const rawLine of lines) {
        const trimmed = rawLine.trim();
        if (!trimmed) continue;
        try {
          const ev = JSON.parse(trimmed) as {
            event?: string;
            step_update?: { step_type?: string; tool_name?: string; state?: string };
            result?: {
              status?: string;
              response?: string;
              denied_actions?: { action?: string; display_name?: string }[];
            };
          };
          if (ev.event === "step_update" && ev.step_update?.tool_name) {
            lastLine = `[${ev.step_update.state ?? "RUN"}] ${ev.step_update.tool_name}`;
            onProgress(lastLine);
          } else if (ev.event === "result" && ev.result) {
            if (ev.result.response) finalResponse = ev.result.response;
            if (Array.isArray(ev.result.denied_actions) && ev.result.denied_actions.length > 0) {
              deniedActions = ev.result.denied_actions.map(
                (d) => d.display_name || d.action || "unknown"
              );
            }
          }
        } catch {
          lastLine = trimmed.slice(0, 120);
          onProgress(lastLine);
        }
      }
    });
    child.stderr.on("data", (buf: Buffer) => {
      const txt = maskSecrets(buf.toString("utf-8"));
      logStream.write(txt);
      const first = txt.trim().split(/\r?\n/)[0];
      if (first) onProgress(first.slice(0, 120));
    });

    let settled = false;
    const finish = (res: AgentResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      if (finalResponse) {
        const msgFile = path.join(task.outDir, "last_message.md");
        try {
          fs.writeFileSync(msgFile, finalResponse, "utf-8");
        } catch {
          // ignore
        }
      }
      logStream.write(
        `\n=== [${new Date().toISOString()}] EXIT status=${res.status} errorCode=${res.errorCode ?? "none"} denied=${deniedActions.join(",") || "none"} ===\n`
      );
      logStream.end();
      resolve(res);
    };

    child.on("error", (err) => {
      logStream.write(`SPAWN ERROR: ${err.message}\n`);
      finish({
        status: "FAILED",
        errorCode: "CLI_NOT_FOUND",
        retryable: false,
        outputFiles: [],
        summaryLine: `${binary} CLI를 실행할 수 없습니다 (${err.message})`,
        logPath
      });
    });

    child.on("close", (code) => {
      if (timedOut) {
        finish({
          status: "TIMEOUT",
          errorCode: "STEP_TIMEOUT",
          retryable: true,
          outputFiles: [],
          summaryLine: `타임아웃(${task.timeoutSec}s)`,
          logPath
        });
      } else if (cancelled) {
        finish({
          status: "CANCELLED",
          errorCode: "CANCELLED",
          retryable: false,
          outputFiles: [],
          summaryLine: "취소됨",
          logPath
        });
      } else if (deniedActions.length > 0) {
        finish({
          status: "FAILED",
          errorCode: "PERMISSION_DENIED",
          retryable: true,
          outputFiles: [],
          summaryLine: `권한 거부로 중단됨 (${deniedActions.join(", ")})`,
          logPath
        });
      } else if (code !== 0) {
        finish({
          status: "FAILED",
          errorCode: "AGENT_EXIT_NONZERO",
          retryable: true,
          outputFiles: [],
          summaryLine: `${binary} 종료 코드 ${code}`,
          logPath
        });
      } else {
        const msgFile = path.join(task.outDir, "last_message.md");
        finish({
          status: "OK",
          retryable: false,
          outputFiles: finalResponse ? [msgFile] : [],
          summaryLine: finalResponse ? finalResponse.split(/\r?\n/)[0].slice(0, 120) : lastLine,
          logPath
        });
      }
    });
  });
}

export class ClaudeAdapter implements AgentAdapter {
  public readonly engine = "claude-code" as const;
  public async healthCheck(): Promise<AgentHealth> {
    return checkCliHealth(CLI_LAUNCH_SPECS["claude-code"]);
  }
  public run(task: AgentTask, onProgress: (line: string) => void, signal: AbortSignal) {
    const tools = task.readOnly ? "Read,Glob,Grep" : "Read,Edit,Write,Glob,Grep,Bash(git *)";
    return runGenericCli(
      "claude",
      ["-p", "--output-format", "stream-json", "--verbose", "--allowedTools", tools, "--permission-mode", "dontAsk"],
      task,
      onProgress,
      signal,
      true
    );
  }
}

export class AntiAdapter implements AgentAdapter {
  public readonly engine = "antigravity" as const;
  public async healthCheck(): Promise<AgentHealth> {
    return checkCliHealth(CLI_LAUNCH_SPECS.antigravity);
  }
  public run(task: AgentTask, onProgress: (line: string) => void, signal: AbortSignal) {
    const shortPrompt = `Read ${task.promptFile} and perform the task.`;
    const args = task.readOnly
      ? ["-p", shortPrompt, "--output-format", "stream-json", "--mode", "plan"]
      : ["-p", shortPrompt, "--output-format", "stream-json", "--dangerously-skip-permissions"];
    return runGenericCli("agy", args, task, onProgress, signal, false);
  }
}

export class GrokAdapter implements AgentAdapter {
  public readonly engine = "grok-build" as const;
  public async healthCheck(): Promise<AgentHealth> {
    return checkCliHealth(CLI_LAUNCH_SPECS["grok-build"]);
  }
  public run(task: AgentTask, onProgress: (line: string) => void, signal: AbortSignal) {
    return runGenericCli(
      "grok",
      [
        "--cwd",
        task.workDir,
        "--prompt-file",
        task.promptFile,
        "--output-format",
        "streaming-json",
        "--max-turns",
        "20",
        "--always-approve"
      ],
      task,
      onProgress,
      signal,
      false
    );
  }
}

export class CustomCliAdapter implements AgentAdapter {
  public readonly engine = "custom-cli" as const;
  constructor(private readonly template: { command: string; args: string[] } | null) {}
  public async healthCheck(): Promise<AgentHealth> {
    if (!this.template) return { ok: false, message: "bridge.config.json에 customCli 미설정" };
    return { ok: true, version: this.template.command };
  }
  public async run(task: AgentTask, onProgress: (line: string) => void, signal: AbortSignal) {
    if (!this.template) {
      return {
        status: "FAILED" as const,
        errorCode: "CLI_INCOMPATIBLE",
        retryable: false,
        outputFiles: [],
        summaryLine: "customCli 미설정",
        logPath: path.join(task.outDir, "custom.log")
      };
    }
    const args = this.template.args.map((a) =>
      a
        .replace("{promptFile}", task.promptFile)
        .replace("{workDir}", task.workDir)
        .replace("{outDir}", task.outDir)
    );
    return runGenericCli(this.template.command, args, task, onProgress, signal, false);
  }
}
