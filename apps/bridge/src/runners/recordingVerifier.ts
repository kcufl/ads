import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { RecordingResultJson } from "@ads/shared-types";

export interface VerificationResult {
  ok: boolean;
  errorCode?:
    | "BUILD_FAILED"
    | "SCENE_LOAD_FAILED"
    | "CAPTURE_TIMEOUT"
    | "ENCODE_FAILED"
    | "CAPTURE_INVALID";
  message?: string;
  resultJson?: RecordingResultJson;
  videoPath?: string;
  buildLogPath?: string;
  playerLogPath?: string;
}

export interface VerifyOptions {
  recordDir: string;
  expectedCandidateSha: string;
  skipFfprobe?: boolean; // unit/fake mode when ffprobe is not installed
}

export function verifyRecordingOutput(opts: VerifyOptions): VerificationResult {
  const resultPath = path.join(opts.recordDir, "result.json");
  if (!fs.existsSync(resultPath)) {
    return {
      ok: false,
      errorCode: "CAPTURE_INVALID",
      message: "result.json 파일이 존재하지 않습니다."
    };
  }

  let parsed: RecordingResultJson;
  try {
    parsed = JSON.parse(fs.readFileSync(resultPath, "utf-8")) as RecordingResultJson;
  } catch {
    return {
      ok: false,
      errorCode: "CAPTURE_INVALID",
      message: "result.json 파싱에 실패했습니다."
    };
  }

  if (parsed.status !== "OK") {
    const code = parsed.errorCode;
    const validErr =
      code === "BUILD_FAILED" ||
      code === "SCENE_LOAD_FAILED" ||
      code === "CAPTURE_TIMEOUT" ||
      code === "ENCODE_FAILED"
        ? code
        : "CAPTURE_INVALID";
    return {
      ok: false,
      errorCode: validErr,
      message: `녹화 실패: ${parsed.errorCode ?? "UNKNOWN"}`,
      resultJson: parsed
    };
  }

  if (parsed.candidateSha !== opts.expectedCandidateSha) {
    return {
      ok: false,
      errorCode: "CAPTURE_INVALID",
      message: `candidateSha 불일치 (기대: ${opts.expectedCandidateSha}, 실제: ${parsed.candidateSha})`,
      resultJson: parsed
    };
  }

  const videoPath = path.resolve(opts.recordDir, parsed.video?.path ?? "play_capture.mp4");
  const buildLogPath = path.resolve(opts.recordDir, parsed.logs?.build ?? "unity_build.log");
  const playerLogPath = path.resolve(opts.recordDir, parsed.logs?.player ?? "unity_player.log");

  if (!fs.existsSync(videoPath) || fs.statSync(videoPath).size === 0) {
    return {
      ok: false,
      errorCode: "CAPTURE_INVALID",
      message: "녹화 MP4 파일이 없거나 비어 있습니다.",
      resultJson: parsed
    };
  }

  if (!fs.existsSync(playerLogPath)) {
    return {
      ok: false,
      errorCode: "CAPTURE_INVALID",
      message: "unity_player.log가 존재하지 않습니다.",
      resultJson: parsed
    };
  }

  if (!opts.skipFfprobe) {
    const probe = spawnSync(
      "ffprobe",
      [
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=codec_name,width,height,pix_fmt:format=duration",
        "-of",
        "json",
        videoPath
      ],
      { encoding: "utf-8", timeout: 10000, windowsHide: true }
    );

    if (probe.error || probe.status !== 0) {
      return {
        ok: false,
        errorCode: "CAPTURE_INVALID",
        message: "ffprobe 검증 실패 (ffprobe 미설치 또는 손상된 MP4)",
        resultJson: parsed
      };
    }

    try {
      const info = JSON.parse(probe.stdout) as {
        streams?: { codec_name?: string; width?: number; height?: number; pix_fmt?: string }[];
        format?: { duration?: string };
      };
      const stream = info.streams?.[0];
      const duration = Number(info.format?.duration ?? 0);
      if (!stream || stream.codec_name !== "h264") {
        return {
          ok: false,
          errorCode: "CAPTURE_INVALID",
          message: `예상 코덱(h264)과 다릅니다: ${stream?.codec_name ?? "none"}`,
          resultJson: parsed
        };
      }
      const expectedDur = parsed.video.durationSec || 10;
      if (Math.abs(duration - expectedDur) > 1.5) {
        return {
          ok: false,
          errorCode: "CAPTURE_INVALID",
          message: `영상 길이 불일치 (기대 ${expectedDur}s ±1.5s, 실제 ${duration.toFixed(1)}s)`,
          resultJson: parsed
        };
      }
    } catch {
      return {
        ok: false,
        errorCode: "CAPTURE_INVALID",
        message: "ffprobe 출력 파싱 실패",
        resultJson: parsed
      };
    }
  }

  return {
    ok: true,
    resultJson: parsed,
    videoPath,
    buildLogPath: fs.existsSync(buildLogPath) ? buildLogPath : undefined,
    playerLogPath
  };
}
