#if UNITY_EDITOR
using System;
using System.IO;
using System.Linq;
using UnityEditor;
using UnityEditor.Build.Reporting;
using UnityEngine;

namespace AIStudio.Editor
{
    /// <summary>
    /// AI Dev Story v3.6 — 검수용 Standalone Player 배치 모드 빌드 진입점
    /// 호출 예:
    /// Unity.exe -batchmode -quit -projectPath <worktree>
    ///   -executeMethod AIStudio.Editor.AIStudioBuildRunner.BuildReviewPlayer
    ///   -aiOutputDir <orderDir>/03_record/player -aiReviewScene Assets/Scenes/Review.unity
    /// </summary>
    public static class AIStudioBuildRunner
    {
        public static void BuildReviewPlayer()
        {
            var args = Environment.GetCommandLineArgs();
            string outputDir = GetArg(args, "-aiOutputDir") ?? Path.Combine(Directory.GetCurrentDirectory(), "Builds", "AIReviewPlayer");
            string reviewScene = GetArg(args, "-aiReviewScene") ?? "Assets/Scenes/Review.unity";

            try
            {
                Directory.CreateDirectory(outputDir);
                var scenes = EditorBuildSettings.scenes
                    .Where(s => s.enabled)
                    .Select(s => s.path)
                    .ToList();

                if (!string.IsNullOrEmpty(reviewScene) && File.Exists(reviewScene) && !scenes.Contains(reviewScene))
                {
                    scenes.Insert(0, reviewScene);
                }

                if (scenes.Count == 0)
                {
                    Debug.LogError("[AIStudioBuildRunner] BUILD_FAILED: No enabled scenes found.");
                    EditorApplication.Exit(2);
                    return;
                }

                string exeName = Application.platform == RuntimePlatform.OSXEditor ? "ReviewPlayer.app" : "ReviewPlayer.exe";
                string locationPath = Path.Combine(outputDir, exeName);

                var options = new BuildPlayerOptions
                {
                    scenes = scenes.ToArray(),
                    locationPathName = locationPath,
                    target = EditorUserBuildSettings.activeBuildTarget,
                    options = BuildOptions.Development
                };

                BuildReport report = BuildPipeline.BuildPlayer(options);
                if (report.summary.result != BuildResult.Succeeded)
                {
                    Debug.LogError($"[AIStudioBuildRunner] BUILD_FAILED: {report.summary.result} (errors: {report.summary.totalErrors})");
                    EditorApplication.Exit(1);
                    return;
                }

                Debug.Log($"[AIStudioBuildRunner] BUILD_SUCCEEDED: {locationPath} ({report.summary.totalTime.TotalSeconds:F1}s)");
                EditorApplication.Exit(0);
            }
            catch (Exception ex)
            {
                Debug.LogError($"[AIStudioBuildRunner] BUILD_FAILED exception: {ex}");
                EditorApplication.Exit(1);
            }
        }

        private static string GetArg(string[] args, string name)
        {
            for (int i = 0; i < args.Length - 1; i++)
            {
                if (string.Equals(args[i], name, StringComparison.OrdinalIgnoreCase))
                {
                    return args[i + 1];
                }
            }
            return null;
        }
    }
}
#endif
