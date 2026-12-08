import fs from "node:fs";
import type { BridgeDatabase } from "../db/database.js";

export function cleanupExpiredArtifacts(bridgeDb: BridgeDatabase, nowIso = new Date().toISOString()): number {
  const rows = bridgeDb.db
    .prepare(
      `SELECT a.id, a.path FROM artifacts a
       JOIN orders o ON o.id = a.order_id
       WHERE a.availability = 'AVAILABLE'
         AND a.expires_at IS NOT NULL
         AND a.expires_at < ?
         AND o.status IN ('DONE', 'REJECTED', 'FAILED', 'CANCELLED')`
    )
    .all(nowIso) as { id: string; path: string }[];

  let expired = 0;
  for (const r of rows) {
    if (fs.existsSync(r.path)) {
      fs.rmSync(r.path, { force: true });
    }
    bridgeDb.db
      .prepare("UPDATE artifacts SET availability = 'EXPIRED' WHERE id = ?")
      .run(r.id);
    expired++;
  }
  return expired;
}
