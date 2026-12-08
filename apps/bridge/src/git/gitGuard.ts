import fs from "node:fs";
import path from "node:path";
import { simpleGit } from "simple-git";

export function matchGlob(filePath: string, pattern: string): boolean {
  const normFile = filePath.replace(/\\/g, "/");
  const normPat = pattern.replace(/\\/g, "/");
  const escaped = normPat
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "___GLOBSTAR___")
    .replace(/\*/g, "[^/]*")
    .replace(/___GLOBSTAR___/g, ".*");
  return new RegExp(`^${escaped}$`).test(normFile);
}

export function findPathViolations(changedFiles: string[], allowedPaths?: string[]): string[] {
  if (!allowedPaths || allowedPaths.length === 0) return [];
  return changedFiles.filter((file) => !allowedPaths.some((pat) => matchGlob(file, pat)));
}

export class GitGuard {
  public async getHeadSha(repoPath: string, branch?: string): Promise<string> {
    const git = simpleGit(repoPath);
    const ref = branch || "HEAD";
    return (await git.revparse([ref])).trim();
  }

  public async createOrderWorktree(opts: {
    repoPath: string;
    targetBranch: string;
    orderId: string;
    worktreeDir: string;
  }): Promise<{ baseSha: string; branchName: string; worktreeDir: string }> {
    const git = simpleGit(opts.repoPath);
    const baseSha = (await git.revparse([opts.targetBranch])).trim();
    const branchName = `ai/order-${opts.orderId.toLowerCase()}`;
    fs.mkdirSync(path.dirname(opts.worktreeDir), { recursive: true });

    if (fs.existsSync(opts.worktreeDir)) {
      await git.raw(["worktree", "remove", "--force", opts.worktreeDir]).catch(() => undefined);
    }

    // 기존 동일 브랜치가 있으면 재생성
    await git.raw(["branch", "-D", branchName]).catch(() => undefined);
    await git.raw(["worktree", "add", "-b", branchName, opts.worktreeDir, baseSha]);
    return { baseSha, branchName, worktreeDir: opts.worktreeDir };
  }

  public async getChangedFiles(worktreeDir: string): Promise<string[]> {
    const git = simpleGit(worktreeDir);
    const status = await git.status();
    const files = new Set<string>([
      ...status.modified,
      ...status.created,
      ...status.deleted,
      ...status.not_added,
      ...status.renamed.map((r) => r.to)
    ]);
    return Array.from(files).map((f) => f.replace(/\\/g, "/"));
  }

  public async commitAndRebaseCandidate(opts: {
    repoPath: string;
    worktreeDir: string;
    targetBranch: string;
    commitMessage: string;
    allowedPaths?: string[];
  }): Promise<
    | {
        ok: true;
        changed: boolean;
        workSha: string;
        candidateSha: string;
        targetShaAtVerify: string;
        filesChanged: number;
      }
    | { ok: false; errorCode: "PATH_VIOLATION" | "REBASE_CONFLICT"; details: string }
  > {
    const wtGit = simpleGit(opts.worktreeDir);
    const changedFiles = await this.getChangedFiles(opts.worktreeDir);

    const violations = findPathViolations(changedFiles, opts.allowedPaths);
    if (violations.length > 0) {
      // 위반 파일은 커밋하지 않고 되돌림
      await wtGit.raw(["checkout", "--", "."]).catch(() => undefined);
      await wtGit.raw(["clean", "-fd"]).catch(() => undefined);
      return {
        ok: false,
        errorCode: "PATH_VIOLATION",
        details: `허용 경로 밖 변경 감지: ${violations.join(", ")}`
      };
    }

    if (changedFiles.length > 0) {
      await wtGit.add(["-A"]);
      await wtGit.commit(opts.commitMessage);
    }

    const workSha = (await wtGit.revparse(["HEAD"])).trim();
    const targetShaAtVerify = (await simpleGit(opts.repoPath).revparse([opts.targetBranch])).trim();

    // 대상 브랜치 최신 위로 자동 Rebase
    try {
      await wtGit.rebase([opts.targetBranch]);
    } catch (err) {
      await wtGit.rebase(["--abort"]).catch(() => undefined);
      return {
        ok: false,
        errorCode: "REBASE_CONFLICT",
        details: err instanceof Error ? err.message : "Rebase conflict"
      };
    }

    const candidateSha = (await wtGit.revparse(["HEAD"])).trim();
    return {
      ok: true,
      changed: changedFiles.length > 0,
      workSha,
      candidateSha,
      targetShaAtVerify,
      filesChanged: changedFiles.length
    };
  }

  public async mergeFastForward(opts: {
    repoPath: string;
    targetBranch: string;
    candidateSha: string;
    expectedTargetSha: string;
  }): Promise<
    | { ok: true; mergedSha: string }
    | { ok: false; errorCode: "TARGET_MOVED" | "MERGE_FAILED"; currentTargetSha: string }
  > {
    const git = simpleGit(opts.repoPath);
    const currentTargetSha = (await git.revparse([opts.targetBranch])).trim();
    if (currentTargetSha !== opts.expectedTargetSha) {
      return { ok: false, errorCode: "TARGET_MOVED", currentTargetSha };
    }

    try {
      // 대상 브랜치가 현재 체크아웃된 브랜치인지 확인 후 안전하게 fast-forward
      const currentBranch = (await git.revparse(["--abbrev-ref", "HEAD"])).trim();
      if (currentBranch === opts.targetBranch) {
        await git.merge(["--ff-only", opts.candidateSha]);
      } else {
        await git.raw(["branch", "-f", opts.targetBranch, opts.candidateSha]);
      }
      const mergedSha = (await git.revparse([opts.targetBranch])).trim();
      return { ok: true, mergedSha };
    } catch {
      return { ok: false, errorCode: "MERGE_FAILED", currentTargetSha };
    }
  }

  public async cleanupWorktree(repoPath: string, worktreeDir: string, branchName?: string): Promise<void> {
    const git = simpleGit(repoPath);
    if (fs.existsSync(worktreeDir)) {
      await git.raw(["worktree", "remove", "--force", worktreeDir]).catch(() => undefined);
    }
    if (branchName) {
      await git.raw(["branch", "-D", branchName]).catch(() => undefined);
    }
  }
}
