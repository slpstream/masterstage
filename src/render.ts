import fs from "node:fs/promises";
import path from "node:path";
import { normalizeScene, type SceneSpec } from "./schema.js";
import { compilePrompt } from "./prompt-compiler.js";
import { loadFramefields } from "./framefields-loader.ts";
import { buildComposition } from "./scene-builder.ts";

export interface RenderShotOptions {
  outputDir: string;
  framefieldsDir?: string;
  endPasses?: boolean;
  skipVideo?: boolean;
  skipGlb?: boolean;
  mode?: "photo" | "video";
  characters?: Record<string, { name?: string; description?: string; wardrobe?: string }>;
  onProgress?: (msg: string) => void;
}

export interface RenderShotResult {
  outputDir: string;
  files: string[];
  prompt: ReturnType<typeof compilePrompt>;
}

/**
 * Renders all Phase 1 MasterStage artifacts headlessly via Framefields:
 * `start.png`, `mask.png`, `depth.png`, `scene.glb`, `prompt.json`, plus
 * (when `endCamera` is set) `end.png`, `grid.png`, `preview.mp4`, and optional
 * `--end-passes` (`end-mask.png`, `end-depth.png`).
 */
export async function renderShot(
  sceneInput: SceneSpec,
  options: RenderShotOptions,
): Promise<RenderShotResult> {
  const scene = normalizeScene(sceneInput);
  const outputDir = path.resolve(options.outputDir);
  await fs.mkdir(outputDir, { recursive: true });

  const prompt = compilePrompt(scene, {
    mode: options.mode,
    characters: options.characters,
  });

  const ff = await loadFramefields(options.framefieldsDir);
  const renderer = new ff.HeadlessMediaRenderer();
  const files: string[] = [];
  const log = options.onProgress ?? (() => {});

  const writeFile = async (name: string, data: Buffer | Uint8Array | string) => {
    const filePath = path.join(outputDir, name);
    await fs.writeFile(filePath, data);
    files.push(filePath);
    log(`wrote ${name}`);
    return filePath;
  };

  // Always write deterministic prompt.json
  await writeFile("prompt.json", JSON.stringify(prompt, null, 2) + "\n");

  const depthRange = { near: prompt.depthRange.near, far: prompt.depthRange.far };

  // Start shaded still
  const startShadedComp = buildComposition(ff, scene, {
    pass: "shaded",
    cameraMode: "start",
    depthRange,
  });
  const startPng = await startShadedComp.renderFrame({ frame: 0, format: "png", renderer });
  await writeFile("start.png", startPng);

  // Start mask pass
  const startMaskComp = buildComposition(ff, scene, {
    pass: "mask",
    cameraMode: "start",
    depthRange,
  });
  const maskPng = await startMaskComp.renderFrame({ frame: 0, format: "png", renderer });
  await writeFile("mask.png", maskPng);

  // Start depth pass
  const startDepthComp = buildComposition(ff, scene, {
    pass: "depth",
    cameraMode: "start",
    depthRange,
  });
  const depthPng = await startDepthComp.renderFrame({ frame: 0, format: "png", renderer });
  await writeFile("depth.png", depthPng);

  // End camera artifacts when endCamera is present
  if (scene.endCamera) {
    const endShadedComp = buildComposition(ff, scene, {
      pass: "shaded",
      cameraMode: "end",
      depthRange,
    });
    const endPng = await endShadedComp.renderFrame({ frame: 0, format: "png", renderer });
    await writeFile("end.png", endPng);

    if (options.endPasses) {
      const endMaskComp = buildComposition(ff, scene, {
        pass: "mask",
        cameraMode: "end",
        depthRange,
      });
      const endMaskPng = await endMaskComp.renderFrame({ frame: 0, format: "png", renderer });
      await writeFile("end-mask.png", endMaskPng);

      const endDepthComp = buildComposition(ff, scene, {
        pass: "depth",
        cameraMode: "end",
        depthRange,
      });
      const endDepthPng = await endDepthComp.renderFrame({ frame: 0, format: "png", renderer });
      await writeFile("end-depth.png", endDepthPng);
    }

    const totalFrames = Math.max(2, Math.round(scene.durationSec * scene.fps));
    const animComp = buildComposition(ff, scene, {
      pass: "shaded",
      cameraMode: "animate",
      depthRange,
      fps: scene.fps,
      durationFrames: totalFrames,
    });

    // 6 evenly spaced contact-sheet frames across the move
    const gridCount = Math.min(6, totalFrames);
    const gridFrames: number[] = [];
    for (let i = 0; i < gridCount; i++) {
      gridFrames.push(Math.round((i * (totalFrames - 1)) / Math.max(1, gridCount - 1)));
    }
    const gridPath = path.join(outputDir, "grid.png");
    await ff.renderFrameGrid(animComp, {
      frames: gridFrames,
      columns: Math.min(3, gridFrames.length),
      cellWidth: 320,
      headerText: `MasterStage // ${scene.id} — ${scene.title}`,
      outputPath: gridPath,
      renderer,
    });
    files.push(gridPath);
    log("wrote grid.png");

    if (!options.skipVideo) {
      const videoPath = path.join(outputDir, "preview.mp4");
      const result = await animComp.renderVideo({
        outputPath: videoPath,
        codec: "h264",
        quality: "medium",
        audio: false,
        renderer,
      });
      await result.cleanup?.();
      files.push(videoPath);
      log("wrote preview.mp4");
    }
  }

  // Optional glTF 2.0 scene export
  if (!options.skipGlb) {
    const glbPath = path.join(outputDir, "scene.glb");
    await startShadedComp.exportModel({
      frame: 0,
      outputPath: glbPath,
      renderer,
    });
    files.push(glbPath);
    log("wrote scene.glb");
  }

  return { outputDir, files, prompt };
}
