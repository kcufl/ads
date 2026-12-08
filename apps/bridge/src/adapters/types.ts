import type { AgentEngineType, RoleId } from "@ads/shared-types";

export interface AgentTask {
  taskId: string;
  orderId: string;
  nodeId: string;
  attemptId: string;
  roleId: RoleId;
  staffId: string;
  promptFile: string;
  workDir: string;
  outDir: string;
  allowedPaths: string[];
  timeoutSec: number;
  env: Record<string, string>;
  readOnly?: boolean;
}

export interface AgentResult {
  status: "OK" | "FAILED" | "TIMEOUT" | "CANCELLED";
  errorCode?: string;
  retryable: boolean;
  outputFiles: string[];
  summaryLine: string;
  logPath: string;
}

export interface AgentHealth {
  ok: boolean;
  version?: string;
  message?: string;
}

export interface AgentAdapter {
  engine: AgentEngineType;
  healthCheck(): Promise<AgentHealth>;
  run(
    task: AgentTask,
    onProgress: (line: string) => void,
    signal: AbortSignal
  ): Promise<AgentResult>;
}
