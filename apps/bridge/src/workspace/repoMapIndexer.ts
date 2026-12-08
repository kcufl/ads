import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { MonorepoPackageInfo, ProjectType, RepoMapV1 } from "@ads/shared-types";

function classifyPackageRole(pkgPath: string, pkgName: string, deps: Record<string, unknown>): MonorepoPackageInfo["role"] {
  const lower = `${pkgPath} ${pkgName}`.toLowerCase();
  if (lower.includes("shared") || lower.includes("types") || lower.includes("common") || pkgPath.startsWith("packages/")) {
    return "shared";
  }
  if (
    lower.includes("web") ||
    lower.includes("front") ||
    lower.includes("client") ||
    lower.includes("ui") ||
    "react" in deps ||
    "next" in deps ||
    "vue" in deps ||
    "vite" in deps
  ) {
    return "frontend";
  }
  if (
    lower.includes("api") ||
    lower.includes("back") ||
    lower.includes("server") ||
    lower.includes("bridge") ||
    "express" in deps ||
    "fastify" in deps ||
    "@nestjs/core" in deps
  ) {
    return "backend";
  }
  return "other";
}

export function detectMonorepo(repoPath: string): {
  isMonorepo: boolean;
  tool?: "pnpm" | "npm" | "turbo" | "directory";
  packages: MonorepoPackageInfo[];
} {
  if (!fs.existsSync(repoPath)) return { isMonorepo: false, packages: [] };

  let tool: "pnpm" | "npm" | "turbo" | "directory" | undefined;
  if (fs.existsSync(path.join(repoPath, "pnpm-workspace.yaml"))) tool = "pnpm";
  else if (fs.existsSync(path.join(repoPath, "turbo.json"))) tool = "turbo";
  else if (fs.existsSync(path.join(repoPath, "package.json"))) {
    try {
      const rootPkg = JSON.parse(fs.readFileSync(path.join(repoPath, "package.json"), "utf-8")) as {
        workspaces?: unknown;
      };
      if (rootPkg.workspaces) tool = "npm";
    } catch {
      // ignore
    }
  }

  const packages: MonorepoPackageInfo[] = [];
  const candidateRoots = ["apps", "packages", "services", "frontend", "backend", "client", "server"];

  for (const rootName of candidateRoots) {
    const dir = path.join(repoPath, rootName);
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) continue;

    // Direct package (e.g., frontend/package.json or backend/package.json)
    const directPkg = path.join(dir, "package.json");
    if (fs.existsSync(directPkg)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(directPkg, "utf-8")) as {
          name?: string;
          scripts?: Record<string, string>;
          dependencies?: Record<string, unknown>;
          devDependencies?: Record<string, unknown>;
        };
        const deps = { ...(parsed.dependencies ?? {}), ...(parsed.devDependencies ?? {}) };
        packages.push({
          name: parsed.name ?? rootName,
          path: rootName,
          role: classifyPackageRole(rootName, parsed.name ?? rootName, deps),
          scripts: Object.keys(parsed.scripts ?? {})
        });
      } catch {
        // ignore
      }
      continue;
    }

    // Nested packages (e.g., apps/web, apps/api, packages/shared-types)
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const subRel = `${rootName}/${entry.name}`;
      const subPkg = path.join(dir, entry.name, "package.json");
      if (fs.existsSync(subPkg)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(subPkg, "utf-8")) as {
            name?: string;
            scripts?: Record<string, string>;
            dependencies?: Record<string, unknown>;
            devDependencies?: Record<string, unknown>;
          };
          const deps = { ...(parsed.dependencies ?? {}), ...(parsed.devDependencies ?? {}) };
          packages.push({
            name: parsed.name ?? entry.name,
            path: subRel,
            role: classifyPackageRole(subRel, parsed.name ?? entry.name, deps),
            scripts: Object.keys(parsed.scripts ?? {})
          });
        } catch {
          // ignore
        }
      }
    }
  }

  if (!tool && packages.length >= 2) {
    tool = "directory";
  }

  return {
    isMonorepo: Boolean(tool) || packages.length >= 2,
    tool,
    packages
  };
}

function sha1File(filePath: string): string {
  const buf = fs.readFileSync(filePath);
  return crypto.createHash("sha1").update(buf).digest("hex").slice(0, 12);
}

function extractTypes(content: string): string[] {
  const matches = content.matchAll(
    /\b(?:class|struct|interface|enum|function)\s+([A-Za-z_][A-Za-z0-9_]*)/g
  );
  return Array.from(matches, (m) => m[1]).slice(0, 20);
}

function walkFiles(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (
      entry.name === ".git" ||
      entry.name === "Library" ||
      entry.name === "node_modules" ||
      entry.name === "dist" ||
      entry.name === ".next" ||
      entry.name === "__pycache__"
    ) {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, out);
    } else {
      out.push(full);
    }
  }
  return out;
}

const GENERAL_CODE_EXTS = [".ts", ".tsx", ".js", ".jsx", ".py", ".go", ".rs", ".java", ".cs"];

export function buildRepoMap(
  repoPath: string,
  baseSha?: string,
  projectType: ProjectType = "UNITY_GAME"
): RepoMapV1 {
  const monorepo = projectType === "UNITY_GAME" ? undefined : detectMonorepo(repoPath);
  const map: RepoMapV1 = {
    version: 1,
    generatedAt: new Date().toISOString(),
    baseSha,
    monorepo,
    scripts: [],
    prefabs: [],
    scenes: [],
    generatedSprites: []
  };

  if (!fs.existsSync(repoPath)) return map;

  const scanRoot =
    projectType === "UNITY_GAME" && fs.existsSync(path.join(repoPath, "Assets"))
      ? path.join(repoPath, "Assets")
      : repoPath;

  const files = walkFiles(scanRoot);
  for (const full of files) {
    const rel = path.relative(repoPath, full).replace(/\\/g, "/");
    if (projectType === "UNITY_GAME") {
      if (rel.endsWith(".cs")) {
        const content = fs.readFileSync(full, "utf-8");
        map.scripts.push({
          path: rel,
          types: extractTypes(content),
          hash: crypto.createHash("sha1").update(content).digest("hex").slice(0, 12)
        });
      } else if (rel.endsWith(".prefab")) {
        map.prefabs.push({ path: rel, hash: sha1File(full) });
      } else if (rel.endsWith(".unity")) {
        map.scenes.push({ path: rel, hash: sha1File(full) });
      } else if (rel.endsWith("manifest.json") && rel.includes("Sprites/Generated/")) {
        const dirRel = path.posix.dirname(rel);
        const charId = path.posix.basename(dirRel);
        map.generatedSprites.push({
          charId,
          atlas: `${dirRel}/sprite-sheet-alpha.png`,
          manifest: rel
        });
      }
    } else {
      if (GENERAL_CODE_EXTS.some((ext) => rel.endsWith(ext))) {
        const content = fs.readFileSync(full, "utf-8");
        map.scripts.push({
          path: rel,
          types: extractTypes(content),
          hash: crypto.createHash("sha1").update(content).digest("hex").slice(0, 12)
        });
      }
    }
  }

  return map;
}

export function saveRepoMap(dataRoot: string, workspaceId: string, map: RepoMapV1): string {
  const target = path.join(dataRoot, workspaceId, "repo-map.json");
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, JSON.stringify(map, null, 2), "utf-8");
  return target;
}

export function loadRepoMap(dataRoot: string, workspaceId: string): RepoMapV1 | null {
  const target = path.join(dataRoot, workspaceId, "repo-map.json");
  if (!fs.existsSync(target)) return null;
  return JSON.parse(fs.readFileSync(target, "utf-8")) as RepoMapV1;
}
