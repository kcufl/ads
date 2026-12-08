using System;
using System.Collections;
using System.IO;
using UnityEngine;

namespace AIStudio.Review
{
    /// <summary>
    /// AI Dev Story v3.6 — Standalone Player 고정 시나리오 프레임 캡처 컴포넌트
    /// 기본: 10초, 20FPS, 1280x720. 녹화 완료 후 capture_done.json 작성 및 자동 종료.
    /// </summary>
    public class AIStudioCapture : MonoBehaviour
    {
        public int durationSec = 10;
        public int fps = 20;
        public int width = 1280;
        public int height = 720;

        private string _framesDir;
        private string _metaPath;

        private void Start()
        {
            var args = Environment.GetCommandLineArgs();
            string outDir = GetArg(args, "-aiCaptureDir");
            if (string.IsNullOrEmpty(outDir))
            {
                // 일반 실행 시에는 비활성화
                enabled = false;
                return;
            }

            _framesDir = Path.Combine(outDir, "frames");
            _metaPath = Path.Combine(outDir, "capture_done.json");
            Directory.CreateDirectory(_framesDir);

            Screen.SetResolution(width, height, FullScreenMode.Windowed);
            Time.captureFramerate = fps;
            StartCoroutine(CaptureRoutine());
        }

        private IEnumerator CaptureRoutine()
        {
            // 씬 초기화 안정화 2프레임 대기
            yield return new WaitForEndOfFrame();
            yield return new WaitForEndOfFrame();

            int totalFrames = durationSec * fps;
            Debug.Log($"[AIStudioCapture] READY totalFrames={totalFrames} fps={fps} res={width}x{height}");

            for (int i = 0; i < totalFrames; i++)
            {
                yield return new WaitForEndOfFrame();
                string file = Path.Combine(_framesDir, $"frame_{i:D05}.png");
                ScreenCapture.CaptureScreenshot(file);
            }

            // 마지막 프레임 디스크 기록 대기
            yield return new WaitForSecondsRealtime(0.5f);

            string json = $"{{\"status\":\"OK\",\"totalFrames\":{totalFrames},\"fps\":{fps},\"width\":{width},\"height\":{height}}}";
            File.WriteAllText(_metaPath, json);
            Debug.Log("[AIStudioCapture] COMPLETED");
            Application.Quit(0);
        }

        private static string GetArg(string[] args, string name)
        {
            for (int i = 0; i < args.Length - 1; i++)
            {
                if (string.Equals(args[i], name, StringComparison.OrdinalIgnoreCase))
                    return args[i + 1];
            }
            return null;
        }
    }
}
