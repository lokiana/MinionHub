// Runtime side of the temporary Development Player. No Editor API dependencies.
using System;
using System.Collections;
using System.Globalization;
using System.IO;
using System.Text;
using Unity.Profiling;
using UnityEngine;
using System.Runtime.InteropServices;
using UnityEngine.Rendering;
using UnityEngine.SceneManagement;

namespace MinionHub
{
    public sealed class ProfileSampler : MonoBehaviour
    {
        [DllImport("MinionHubCapture")] static extern int MinionHubBeginCapture(string device);
        [DllImport("MinionHubCapture")] static extern void MinionHubEndCapture();
        struct Sample
        {
            public int frame;
            public FrameTiming timing;
            public long batches, passes, draws, triangles, vertices, used, textures, instanced, instancedDraws;
        }
        int errors;
        void OnEnable() { Application.logMessageReceived += CountError; }
        void OnDisable() { Application.logMessageReceived -= CountError; }
        void CountError(string message, string stack, LogType type)
        {
            if (type == LogType.Error || type == LogType.Exception || type == LogType.Assert) errors++;
        }
        static string Output(string name) => Path.Combine(Environment.GetEnvironmentVariable("MINIONHUB_OUTPUT"), name);
        [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.BeforeSceneLoad)]
        static void Boot()
        {
            var host = new GameObject("MinionHub profiler");
            DontDestroyOnLoad(host);
            host.AddComponent<ProfileSampler>();
        }

        static string Field(double n) => n > 0 && !double.IsInfinity(n) ? n.ToString("0.######", CultureInfo.InvariantCulture) : "";
        static long Read(ProfilerRecorder counter) => counter.Valid && counter.Count > 0 ? counter.LastValue : -1;
        IEnumerator Start()
        {
            Application.runInBackground = true;
            if (SystemInfo.graphicsDeviceType != GraphicsDeviceType.Metal || !FrameTimingManager.IsFeatureEnabled()) {
                Debug.LogError("[MinionHub] Metal or Frame Timing Stats unavailable");
                Application.Quit(2);
                yield break;
            }
            int warmup = int.Parse(Environment.GetEnvironmentVariable("MINIONHUB_WARMUP"));
            int samples = int.Parse(Environment.GetEnvironmentVariable("MINIONHUB_SAMPLES"));
            var wait = new WaitForEndOfFrame();
            var timing = new FrameTiming[1];
            var data = new Sample[samples];
            using (var batches = ProfilerRecorder.StartNew(ProfilerCategory.Render,"Batches Count"))
            using (var passes = ProfilerRecorder.StartNew(ProfilerCategory.Render,"SetPass Calls Count"))
            using (var draws = ProfilerRecorder.StartNew(ProfilerCategory.Render,"Draw Calls Count"))
            using (var tris = ProfilerRecorder.StartNew(ProfilerCategory.Render,"Triangles Count"))
            using (var verts = ProfilerRecorder.StartNew(ProfilerCategory.Render,"Vertices Count"))
            using (var used = ProfilerRecorder.StartNew(ProfilerCategory.Memory,"Total Used Memory"))
            using (var textures = ProfilerRecorder.StartNew(ProfilerCategory.Memory,"Texture Memory"))
            using (var instanced = ProfilerRecorder.StartNew(ProfilerCategory.Render,"Instanced Batches Count"))
            using (var instancedDraws = ProfilerRecorder.StartNew(ProfilerCategory.Render,"Instanced Batched Draw Calls Count"))
            {
                int transitions = 0;
                ulong previous = 0;
                int measuredScene = 0;
                int width = 0, height = 0;
                for (int i=0; i<warmup+samples; i++) {
                    yield return wait;
                    FrameTimingManager.CaptureFrameTimings();
                    bool fresh = FrameTimingManager.GetLatestTimings(1,timing) > 0 && timing[0].frameStartTimestamp > previous;
                    var t = fresh ? timing[0] : default(FrameTiming);
                    if (fresh) previous = t.frameStartTimestamp;
                    if (i < warmup) continue;
                    if (i == warmup) {
                        measuredScene = SceneManager.GetActiveScene().handle;
                        width = Screen.width;
                        height = Screen.height;
                    }
                    if (SceneManager.GetActiveScene().handle != measuredScene || Screen.width != width || Screen.height != height)
                        transitions++;
                    data[i-warmup] = new Sample {
                        frame = Time.frameCount, timing = t, batches = Read(batches), passes = Read(passes),
                        draws = Read(draws), triangles = Read(tris), vertices = Read(verts), used = Read(used),
                        textures = Read(textures), instanced = Read(instanced), instancedDraws = Read(instancedDraws)
                    };
                }
                File.WriteAllText(Output("issues.txt"), errors + "," + transitions);
            }
            // Keep CSV formatting, allocations and disk I/O out of the measured interval.
            var rows = new StringBuilder("frame,stamp,gpuMs,mainMs,renderMs,cpuMs,batches,setPass,drawCalls,triangles,vertices,usedBytes,textureBytes,instancedBatches,instancedDraws\n");
            foreach (var row in data) {
                var t = row.timing;
                rows.Append(row.frame).Append(',').Append(t.frameStartTimestamp).Append(',')
                    .Append(Field(t.gpuFrameTime)).Append(',').Append(Field(t.cpuMainThreadFrameTime)).Append(',')
                    .Append(Field(t.cpuRenderThreadFrameTime)).Append(',').Append(Field(t.cpuFrameTime)).Append(',')
                    .Append(row.batches).Append(',').Append(row.passes).Append(',').Append(row.draws).Append(',')
                    .Append(row.triangles).Append(',').Append(row.vertices).Append(',').Append(row.used).Append(',')
                    .Append(row.textures).Append(',').Append(row.instanced).Append(',').Append(row.instancedDraws).Append('\n');
            }
            File.WriteAllText(Output("frames.csv"),rows.ToString());
            File.WriteAllLines(Output("device.txt"),new []{Application.unityVersion,SystemInfo.graphicsDeviceType.ToString(),
                SystemInfo.graphicsDeviceName,Screen.width.ToString(),Screen.height.ToString(),SceneManager.GetActiveScene().path,
                QualitySettings.names[QualitySettings.GetQualityLevel()],SystemInfo.renderingThreadingMode.ToString()});
            if (Environment.GetEnvironmentVariable("MINIONHUB_CAPTURE") == "1") {
                int result;
                try { result = MinionHubBeginCapture(SystemInfo.graphicsDeviceName); }
                catch (Exception) { result = 5; }
                if (result == 0) {
                    yield return wait;
                    MinionHubEndCapture();
                }
                File.WriteAllText(Output("capture.txt"),result.ToString());
            }
            File.WriteAllText(Output("success.txt"),Application.unityVersion);
            Application.Quit(0);
        }
    }
}
