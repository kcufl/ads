import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { AgentEngineType } from "@ads/shared-types";

export interface CliLaunchSpec {
  engine: AgentEngineType;
  binary: string;
  versionArgs: string[];
  helpArgs: string[];
  requiredFlags: string[];
  notes: string;
}

export const CLI_LAUNCH_SPECS: Record<Exclude<AgentEngineType, "custom-cli">, CliLaunchSpec> = {
  "codex-cli": {
    engine: "codex-cli",
    binary: "codex",
    versionArgs: ["--version"],
    helpArgs: ["exec", "--help"],
    requiredFlags: ["--cd", "--sandbox", "--json", "--output-last-message"],
    notes: "stdin('-')로 프롬프트 전달. RECORDER는 danger-full-access, 기본은 workspace-write."
  },
  "claude-code": {
    engine: "claude-code",
    binary: "claude",
    versionArgs: ["--version"],
    helpArgs: ["--help"],
    requiredFlags: ["--output-format", "--allowedTools", "--permission-mode"],
    notes: "claude -p --output-format stream-json --permission-mode dontAsk"
  },
  antigravity: {
    engine: "antigravity",
    binary: "agy",
    versionArgs: ["--version"],
    helpArgs: ["--help"],
    requiredFlags: ["--output-format", "--mode"],
    notes: "agy -p (비-TTY 환경 주의, PTY 권장)"
  },
  "grok-build": {
    engine: "grok-build",
    binary: "grok",
    versionArgs: ["--version"],
    helpArgs: ["--help"],
    requiredFlags: ["--prompt-file", "--output-format"],
    notes: "grok --cwd --prompt-file --output-format streaming-json --always-approve"
  }
};

export function maskSecrets(line: string): string {
  return line
    .replace(/(sk-[a-zA-Z0-9_-]{12,})/g, "[REDACTED_KEY]")
    .replace(/(Bearer\s+[a-zA-Z0-9._-]{12,})/gi, "Bearer [REDACTED]")
    .replace(/((?:API_KEY|TOKEN|SECRET|PASSWORD)\s*[=:]\s*)([^\s'"]+)/gi, "$1[REDACTED]");
}

export function buildWhitelistedEnv(extra: Record<string, string> = {}): Record<string, string> {
  const allow = [
    "PATH",
    "Path",
    "PATHEXT",
    "SYSTEMROOT",
    "SystemRoot",
    "COMSPEC",
    "ComSpec",
    "TEMP",
    "TMP",
    "HOME",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "CODEX_HOME"
  ];
  const out: Record<string, string> = {};
  for (const key of allow) {
    if (process.env[key]) out[key] = process.env[key]!;
  }
  return { ...out, ...extra };
}

export function resolveWindowsExecutable(binary: string): { command: string; prefixArgs: string[] } {
  if (process.platform !== "win32") {
    return { command: binary, prefixArgs: [] };
  }
  const where = spawnSync("where.exe", [binary], { encoding: "utf-8", windowsHide: true });
  if (where.status === 0 && where.stdout) {
    const candidates = where.stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    const exe = candidates.find((c) => /\.(exe|com)$/i.test(c));
    if (exe) return { command: exe, prefixArgs: [] };
    const cmd = candidates.find((c) => /\.(cmd|bat)$/i.test(c));
    if (cmd) return { command: process.env.ComSpec || "cmd.exe", prefixArgs: ["/d", "/s", "/c", cmd] };
  }
  // Known Windows install fallbacks (e.g. agy installed before terminal PATH reload)
  if (binary === "agy") {
    const fallbacks = [
      process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "agy", "bin", "agy.exe") : "",
      process.env.USERPROFILE ? path.join(process.env.USERPROFILE, ".gemini", "bin", "agy.exe") : ""
    ].filter(Boolean);
    for (const f of fallbacks) {
      if (fs.existsSync(f)) return { command: f, prefixArgs: [] };
    }
  }
  return { command: binary, prefixArgs: [] };
}

export function killProcessTree(pid: number | undefined): void {
  if (!pid) return;
  if (process.platform === "win32") {
    spawn("taskkill", ["/T", "/F", "/PID", String(pid)], { windowsHide: true, stdio: "ignore" });
  } else {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // already exited
      }
    }
  }
}

export function checkCliHealth(spec: CliLaunchSpec): {
  ok: boolean;
  version?: string;
  message?: string;
} {
  const resolved = resolveWindowsExecutable(spec.binary);
  const ver = spawnSync(resolved.command, [...resolved.prefixArgs, ...spec.versionArgs], {
    encoding: "utf-8",
    timeout: 5000,
    windowsHide: true
  });
  if (ver.error || ver.status !== 0) {
    return { ok: false, message: `${spec.binary} CLI를 찾을 수 없습니다.` };
  }
  const version = (ver.stdout || ver.stderr || "").trim().split(/\r?\n/)[0];
  const help = spawnSync(resolved.command, [...resolved.prefixArgs, ...spec.helpArgs], {
    encoding: "utf-8",
    timeout: 5000,
    windowsHide: true
  });
  const helpText = `${help.stdout || ""}\n${help.stderr || ""}`;
  const missingFlags = spec.requiredFlags.filter((f) => !helpText.includes(f));
  if (missingFlags.length > 0) {
    return {
      ok: false,
      version,
      message: `CLI_INCOMPATIBLE: 필수 플래그 누락 (${missingFlags.join(", ")})`
    };
  }
  return { ok: true, version };
}
