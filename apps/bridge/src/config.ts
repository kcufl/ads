import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface BridgeConfig {
  port: number;
  host: string;
  dataRoot: string;
  unityHubEditorRoot: string;
  globalHeavyJobLimit: number;
  diskLimits: {
    totalGb: number;
    perOrderGb: number;
    maxActiveWorktreesPerWorkspace: number;
    mediaRetentionDays: number;
  };
  sessionTtlSec: number;
  defaultStepTimeoutSec: number;
  defaultOrderTimeoutSec: number;
  customCli: { command: string; args: string[] } | null;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_CONFIG_PATH = path.resolve(__dirname, "../bridge.config.json");

export function loadBridgeConfig(configPath = DEFAULT_CONFIG_PATH): BridgeConfig {
  const raw = JSON.parse(fs.readFileSync(configPath, "utf-8")) as BridgeConfig;
  const resolvedDataRoot = path.isAbsolute(raw.dataRoot)
    ? raw.dataRoot
    : path.resolve(path.dirname(configPath), raw.dataRoot);

  return {
    ...raw,
    port: Number(process.env.ADS_PORT ?? raw.port),
    host: process.env.ADS_HOST ?? raw.host,
    dataRoot: process.env.ADS_DATA_ROOT ?? resolvedDataRoot
  };
}
