import fs from "node:fs";
import path from "node:path";
import type { BridgeConfig } from "../config.js";

export function getDirectorySizeBytes(dir: string): number {
  if (!fs.existsSync(dir)) return 0;
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      total += getDirectorySizeBytes(full);
    } else {
      try {
        total += fs.statSync(full).size;
      } catch {
        // ignore transient file
      }
    }
  }
  return total;
}

export function checkDiskLimits(config: BridgeConfig, orderDir?: string): {
  ok: boolean;
  code?: "DISK_LIMIT";
  message?: string;
} {
  const totalBytes = getDirectorySizeBytes(config.dataRoot);
  const maxTotal = config.diskLimits.totalGb * 1024 ** 3;
  if (totalBytes > maxTotal) {
    return {
      ok: false,
      code: "DISK_LIMIT",
      message: `브릿지 데이터 용량이 상한(${config.diskLimits.totalGb}GB)을 초과했습니다.`
    };
  }
  if (orderDir && fs.existsSync(orderDir)) {
    const orderBytes = getDirectorySizeBytes(orderDir);
    const maxOrder = config.diskLimits.perOrderGb * 1024 ** 3;
    if (orderBytes > maxOrder) {
      return {
        ok: false,
        code: "DISK_LIMIT",
        message: `오더 산출물 용량이 상한(${config.diskLimits.perOrderGb}GB)을 초과했습니다.`
      };
    }
  }
  return { ok: true };
}
