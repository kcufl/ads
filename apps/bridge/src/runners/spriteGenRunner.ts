import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export interface RawSpriteFrame {
  name: string;
  state: string;
  index: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RawSpriteState {
  name: string;
  fps: number;
  loop: boolean;
}

export interface RawSpriteManifest {
  characterId: string;
  atlasWidth: number;
  atlasHeight: number;
  origin?: "top-left" | "bottom-left";
  states: RawSpriteState[];
  frames: RawSpriteFrame[];
}

export interface NormalizedUnityManifest {
  characterId: string;
  atlasWidth: number;
  atlasHeight: number;
  ppu: number;
  pivotX: number;
  pivotY: number;
  origin: "bottom-left";
  contentHash: string;
  states: RawSpriteState[];
  frames: (RawSpriteFrame & { unityY: number })[];
}

/**
 * TDD §5.2: sprite-gen manifest 정규화 및 Unity 좌하단 좌표계 변환
 * - 입력 원점이 top-left이면 unityY = atlasHeight - sourceY - height 적용
 * - 범위 밖 사각형, 중복 이름, 누락 상태, 잘못된 FPS는 실패 처리
 */
export function normalizeSpriteManifest(
  raw: RawSpriteManifest,
  profile: { ppu?: number; pivotX?: number; pivotY?: number } = {}
): { ok: true; manifest: NormalizedUnityManifest } | { ok: false; reason: string } {
  if (!raw || !raw.characterId) return { ok: false, reason: "characterId 누락" };
  if (!raw.atlasWidth || raw.atlasWidth <= 0 || !raw.atlasHeight || raw.atlasHeight <= 0) {
    return { ok: false, reason: "잘못된 아틀라스 크기" };
  }
  if (!Array.isArray(raw.states) || raw.states.length === 0) {
    return { ok: false, reason: "states 목록이 비어 있습니다" };
  }
  if (!Array.isArray(raw.frames) || raw.frames.length === 0) {
    return { ok: false, reason: "frames 목록이 비어 있습니다" };
  }

  const validStates = new Set<string>();
  for (const st of raw.states) {
    if (!st.name || typeof st.fps !== "number" || st.fps <= 0 || st.fps > 120) {
      return { ok: false, reason: `잘못된 상태 또는 FPS: ${st.name} (${st.fps})` };
    }
    validStates.add(st.name);
  }

  const origin = raw.origin ?? "top-left";
  const seenNames = new Set<string>();
  const statesWithFrames = new Set<string>();
  const normalizedFrames: (RawSpriteFrame & { unityY: number })[] = [];

  for (const f of raw.frames) {
    if (!f.name || seenNames.has(f.name)) {
      return { ok: false, reason: `중복되거나 빈 프레임 이름: ${f.name}` };
    }
    seenNames.add(f.name);

    if (!validStates.has(f.state)) {
      return { ok: false, reason: `정의되지 않은 상태 참조: ${f.state}` };
    }
    statesWithFrames.add(f.state);

    const unityY = origin === "top-left" ? raw.atlasHeight - f.y - f.height : f.y;
    if (
      f.x < 0 ||
      unityY < 0 ||
      f.width <= 0 ||
      f.height <= 0 ||
      f.x + f.width > raw.atlasWidth ||
      unityY + f.height > raw.atlasHeight
    ) {
      return {
        ok: false,
        reason: `아틀라스 범위 밖 프레임: ${f.name} (x=${f.x}, unityY=${unityY}, w=${f.width}, h=${f.height})`
      };
    }

    normalizedFrames.push({ ...f, y: unityY, unityY });
  }

  for (const st of validStates) {
    if (!statesWithFrames.has(st)) {
      return { ok: false, reason: `프레임이 누락된 상태: ${st}` };
    }
  }

  const contentHash = crypto
    .createHash("sha256")
    .update(JSON.stringify({ states: raw.states, frames: normalizedFrames }))
    .digest("hex")
    .slice(0, 16);

  return {
    ok: true,
    manifest: {
      characterId: raw.characterId,
      atlasWidth: raw.atlasWidth,
      atlasHeight: raw.atlasHeight,
      ppu: profile.ppu ?? 32,
      pivotX: profile.pivotX ?? 0.5,
      pivotY: profile.pivotY ?? 0,
      origin: "bottom-left",
      contentHash,
      states: raw.states,
      frames: normalizedFrames
    }
  };
}

export interface SpriteGenRunOptions {
  spriteGenBin?: string;
  orderDir: string;
  characterId: string;
  baseImagePath: string;
  provider?: string;
  onProgress?: (line: string) => void;
  signal?: AbortSignal;
}

function execStep(
  bin: string,
  args: string[],
  onProgress?: (line: string) => void,
  signal?: AbortSignal
): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { shell: false, windowsHide: true });
    const onAbort = () => child.kill();
    signal?.addEventListener("abort", onAbort, { once: true });

    child.stdout.on("data", (d: Buffer) => {
      const line = d.toString("utf-8").trim();
      if (line && onProgress) onProgress(line.slice(0, 120));
    });
    child.stderr.on("data", (d: Buffer) => {
      const line = d.toString("utf-8").trim();
      if (line && onProgress) onProgress(line.slice(0, 120));
    });
    child.on("error", reject);
    child.on("close", (code) => {
      signal?.removeEventListener("abort", onAbort);
      resolve(code ?? -1);
    });
  });
}

export async function runSpriteGenPipeline(opts: SpriteGenRunOptions): Promise<{
  ok: boolean;
  atlasPath?: string;
  manifestPath?: string;
  error?: string;
}> {
  const bin = opts.spriteGenBin ?? "sprite-gen";
  const designDir = path.join(opts.orderDir, "02_design_grok");
  const runDir = path.join(designDir, "run");
  fs.mkdirSync(runDir, { recursive: true });

  const steps: [string, string[]][] = [
    [
      "prepare",
      ["prepare", "--out-dir", runDir, "--character-id", opts.characterId, "--base-image", opts.baseImagePath]
    ],
    ["gen-set", ["gen-set", "--run-dir", runDir, "--provider", opts.provider ?? "codex"]],
    ["extract", ["extract", "--run-dir", runDir]],
    ["compose-atlas", ["compose-atlas", "--run-dir", runDir]]
  ];

  for (const [label, args] of steps) {
    opts.onProgress?.(`sprite-gen ${label} 실행 중...`);
    const code = await execStep(bin, args, opts.onProgress, opts.signal);
    if (code !== 0) {
      return { ok: false, error: `sprite-gen ${label} 실패 (code=${code})` };
    }
  }

  const atlasPath = path.join(designDir, "sprite-sheet-alpha.png");
  const manifestPath = path.join(designDir, "manifest.json");
  const runAtlas = path.join(runDir, "sprite-sheet-alpha.png");
  const runManifest = path.join(runDir, "manifest.json");
  if (fs.existsSync(runAtlas)) fs.copyFileSync(runAtlas, atlasPath);
  if (fs.existsSync(runManifest)) fs.copyFileSync(runManifest, manifestPath);

  if (!fs.existsSync(atlasPath) || !fs.existsSync(manifestPath)) {
    return { ok: false, error: "sprite-gen 산출물(atlas/manifest)이 생성되지 않았습니다." };
  }

  const raw = JSON.parse(fs.readFileSync(manifestPath, "utf-8")) as RawSpriteManifest;
  const normalized = normalizeSpriteManifest(raw);
  if (!normalized.ok) {
    return { ok: false, error: `manifest 검증 실패: ${normalized.reason}` };
  }
  fs.writeFileSync(
    path.join(designDir, "manifest.unity.json"),
    JSON.stringify(normalized.manifest, null, 2),
    "utf-8"
  );

  return { ok: true, atlasPath, manifestPath };
}
