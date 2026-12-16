// Installed only in the disposable project's Editor directory.
using System;
using System.Globalization;
using System.IO;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.Rendering;

namespace MinionHub
{
    public static class EditorCheck
    {
        static string Output(string name) => Path.Combine(Environment.GetEnvironmentVariable("MINIONHUB_OUTPUT"), name);

        public static void Import()
        {
            Debug.Log("[MinionHub] Unity " + Application.unityVersion + " · " + SystemInfo.graphicsDeviceType);
            File.WriteAllText(Output("success.txt"), Application.unityVersion);
        }

        public static void Graphics()
        {
            if (SystemInfo.graphicsDeviceType != GraphicsDeviceType.Metal)
                throw new InvalidOperationException("Metal unavailable: " + SystemInfo.graphicsDeviceType);
            var scene = Environment.GetEnvironmentVariable("MINIONHUB_SCENE");
            Camera camera;
            if (string.IsNullOrEmpty(scene))
            {
                EditorSceneManager.NewScene(NewSceneSetup.EmptyScene, NewSceneMode.Single);
                camera = new GameObject("Probe").AddComponent<Camera>();
                camera.clearFlags = CameraClearFlags.SolidColor;
                camera.backgroundColor = new Color(0.1f, 0.3f, 0.7f);
            }
            else
            {
                EditorSceneManager.OpenScene(scene);
                camera = Camera.main;
                if (camera == null) throw new InvalidOperationException("No active MainCamera in " + scene);
            }
            const int width = 960, height = 540;
            var target = RenderTexture.GetTemporary(width, height, 24);
            var image = new Texture2D(width, height, TextureFormat.RGB24, false);
            var previous = RenderTexture.active;
            var original = camera.targetTexture;
            try
            {
                camera.targetTexture = target;
                camera.Render();
                var timer = System.Diagnostics.Stopwatch.StartNew();
                camera.Render();
                RenderTexture.active = target;
                image.ReadPixels(new Rect(0, 0, width, height), 0, 0);
                timer.Stop();
                if (string.IsNullOrEmpty(scene) && image.GetPixel(0, 0).b < 0.1f)
                    throw new InvalidOperationException("Metal readback failed");
                File.WriteAllBytes(Output("preview.png"), image.EncodeToPNG());
                File.WriteAllText(Output("metrics.csv"), "api,device,width,height,renderAndReadbackMs\nMetal," +
                    SystemInfo.graphicsDeviceName.Replace(',', ' ') + ",960,540," +
                    timer.Elapsed.TotalMilliseconds.ToString("F3", CultureInfo.InvariantCulture));
                Import();
            }
            finally
            {
                camera.targetTexture = original;
                RenderTexture.active = previous;
                RenderTexture.ReleaseTemporary(target);
                UnityEngine.Object.DestroyImmediate(image);
            }
        }
    }
}
