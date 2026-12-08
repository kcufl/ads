#if UNITY_EDITOR
using System;
using System.Collections.Generic;
using System.IO;
using UnityEditor;
using UnityEditor.U2D.Sprites;
using UnityEngine;

namespace AIStudio.Editor
{
    /// <summary>
    /// AI Dev Story v3.6 — sprite-gen 아틀라스 & manifest.json 자동 임포터 (Unity 6 ISpriteEditorDataProvider)
    /// 규칙: Sprite / Multiple / Point / Uncompressed / Mipmap Off, 좌상단 -> Unity 좌하단 Y 반전
    /// </summary>
    public static class AIStudioSpriteImporter
    {
        [Serializable]
        public class ManifestFrame
        {
            public string name;
            public string state;
            public int index;
            public int x;
            public int y;
            public int width;
            public int height;
        }

        [Serializable]
        public class NormalizedManifest
        {
            public string characterId;
            public int atlasWidth;
            public int atlasHeight;
            public int ppu = 32;
            public float pivotX = 0.5f;
            public float pivotY = 0.0f;
            public string origin = "top-left";
            public List<ManifestFrame> frames = new List<ManifestFrame>();
        }

        public static void ImportFromManifest(string atlasAssetPath, string manifestFullPath)
        {
            if (!File.Exists(manifestFullPath))
                throw new FileNotFoundException("Manifest not found", manifestFullPath);

            var manifest = JsonUtility.FromJson<NormalizedManifest>(File.ReadAllText(manifestFullPath));
            if (manifest == null || manifest.frames == null || manifest.frames.Count == 0)
                throw new InvalidOperationException("Manifest has no frames.");

            var importer = AssetImporter.GetAtPath(atlasAssetPath) as TextureImporter;
            if (importer == null)
                throw new InvalidOperationException($"TextureImporter not found for {atlasAssetPath}");

            importer.textureType = TextureImporterType.Sprite;
            importer.spriteImportMode = SpriteImportMode.Multiple;
            importer.filterMode = FilterMode.Point;
            importer.textureCompression = TextureImporterCompression.Uncompressed;
            importer.mipmapEnabled = false;
            importer.spritePixelsPerUnit = manifest.ppu > 0 ? manifest.ppu : 32;

            var factory = new SpriteDataProviderFactories();
            factory.Init();
            var dataProvider = factory.GetSpriteEditorDataProviderFromObject(importer);
            dataProvider.InitSpriteEditorDataProvider();

            var existingByName = new Dictionary<string, GUID>();
            foreach (var r in dataProvider.GetSpriteRects())
            {
                existingByName[r.name] = r.spriteID;
            }

            var newRects = new List<SpriteRect>(manifest.frames.Count);
            var seenNames = new HashSet<string>();

            foreach (var f in manifest.frames)
            {
                if (string.IsNullOrEmpty(f.name) || !seenNames.Add(f.name))
                    throw new InvalidOperationException($"Duplicate or empty frame name: {f.name}");

                int unityY = string.Equals(manifest.origin, "top-left", StringComparison.OrdinalIgnoreCase)
                    ? manifest.atlasHeight - f.y - f.height
                    : f.y;

                if (f.x < 0 || unityY < 0 || f.width <= 0 || f.height <= 0 ||
                    f.x + f.width > manifest.atlasWidth || unityY + f.height > manifest.atlasHeight)
                {
                    throw new InvalidOperationException($"Frame out of atlas bounds: {f.name}");
                }

                var rect = new SpriteRect
                {
                    name = f.name,
                    spriteID = existingByName.TryGetValue(f.name, out var id) ? id : GUID.Generate(),
                    rect = new Rect(f.x, unityY, f.width, f.height),
                    alignment = SpriteAlignment.Custom,
                    pivot = new Vector2(manifest.pivotX, manifest.pivotY)
                };
                newRects.Add(rect);
            }

            dataProvider.SetSpriteRects(newRects.ToArray());
            dataProvider.Apply();
            importer.SaveAndReimport();
            Debug.Log($"[AIStudioSpriteImporter] Imported {newRects.Count} sprites into {atlasAssetPath}");
        }
    }
}
#endif
