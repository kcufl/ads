import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = fs.existsSync(path.join(__dirname, "migrations"))
  ? path.join(__dirname, "migrations")
  : path.resolve(__dirname, "../../src/db/migrations");

export class BridgeDatabase {
  public readonly db: DatabaseSync;
  public readonly dbPath: string;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    if (dbPath !== ":memory:") {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.configurePragmas();
    this.runMigrations();
  }

  private configurePragmas(): void {
    if (this.dbPath !== ":memory:") {
      this.db.exec("PRAGMA journal_mode = WAL;");
    }
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
  }

  private runMigrations(): void {
    const row = this.db.prepare("PRAGMA user_version;").get() as { user_version: number };
    const currentVersion = Number(row?.user_version ?? 0);

    const files = fs
      .readdirSync(MIGRATIONS_DIR)
      .filter((f) => /^\d+_.+\.sql$/.test(f))
      .sort();

    for (const file of files) {
      const version = parseInt(file.slice(0, 4), 10);
      if (version <= currentVersion) continue;
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf-8");
      this.transaction(() => {
        this.db.exec(sql);
        this.db.exec(`PRAGMA user_version = ${version};`);
      });
    }
  }

  public transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      const result = fn();
      this.db.exec("COMMIT;");
      return result;
    } catch (err) {
      try {
        this.db.exec("ROLLBACK;");
      } catch {
        // ignore rollback error
      }
      throw err;
    }
  }

  public backup(backupDir: string, keepCount = 7): string | null {
    if (this.dbPath === ":memory:") return null;
    fs.mkdirSync(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const target = path.join(backupDir, `bridge-${stamp}.db`).replace(/'/g, "''");
    this.db.exec(`VACUUM INTO '${target}';`);

    const backups = fs
      .readdirSync(backupDir)
      .filter((f) => f.startsWith("bridge-") && f.endsWith(".db"))
      .sort()
      .reverse();
    for (const old of backups.slice(keepCount)) {
      fs.rmSync(path.join(backupDir, old), { force: true });
    }
    return target;
  }

  public close(): void {
    this.db.close();
  }
}
