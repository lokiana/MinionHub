// Compiled only in the temporary Unity project's Editor assembly.
using System;
using System.IO;
using System.Linq;
using UnityEditor;
using UnityEditor.Build.Reporting;
using UnityEngine;
using UnityEngine.Rendering;

namespace MinionHub
{
    public static class ProfileBuild
    {
        public static void Run()
        {
            var output = Environment.GetEnvironmentVariable("MINIONHUB_OUTPUT");
            var scene = Environment.GetEnvironmentVariable("MINIONHUB_SCENE");
            var scenes = EditorBuildSettings.scenes.Where(s => s.enabled).Select(s => s.path).ToList();
            if (!string.IsNullOrEmpty(scene)) {
                scenes.Remove(scene);
                scenes.Insert(0, scene);
            }
            if (scenes.Count == 0) throw new InvalidOperationException("[MinionHub] No enabled scenes. Specify scene.");
            const BuildTarget target = BuildTarget.StandaloneOSX;
            if (!BuildPipeline.IsBuildTargetSupported(BuildTargetGroup.Standalone, target))
                throw new InvalidOperationException("[MinionHub] Install Mac Build Support for this Unity version.");
            PlayerSettings.productName = "MinionHubProfile";
            // Keep unrelated games' save files and PlayerPrefs separate.
            var key = Environment.GetEnvironmentVariable("MINIONHUB_PROFILE_ID");
            PlayerSettings.companyName = "MinionHub Profile " + key;
            PlayerSettings.SetApplicationIdentifier(BuildTargetGroup.Standalone, "local.minionhub.profile.p" + key);
            PlayerSettings.enableFrameTimingStats = true;
            PlayerSettings.graphicsJobs = false;
            PlayerSettings.macRetinaSupport = false;
            PlayerSettings.runInBackground = true;
            PlayerSettings.fullScreenMode = FullScreenMode.Windowed;
            PlayerSettings.SetUseDefaultGraphicsAPIs(target, false);
            PlayerSettings.SetGraphicsAPIs(target, new[] {GraphicsDeviceType.Metal});
            var report = BuildPipeline.BuildPlayer(new BuildPlayerOptions {
                scenes = scenes.ToArray(), target = target,
                locationPathName = Path.Combine(output, "MinionHubProfile.app"),
                options = BuildOptions.Development | BuildOptions.StrictMode
            });
            if (report.summary.result != BuildResult.Succeeded)
                throw new InvalidOperationException("[MinionHub] Player build failed: " + report.summary.totalErrors + " errors");
            File.WriteAllText(Path.Combine(output, "build.txt"), Application.unityVersion);
        }
    }
}
