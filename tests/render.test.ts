import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { loadFramefields, loadSharp } from "../src/framefields-loader.ts";
import { buildComposition } from "../src/scene-builder.ts";
import { compilePrompt } from "../src/prompt-compiler.js";
import { getPresetScene } from "../src/schema.js";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const cliPath = path.join(rootDir, "src", "cli.ts");
const nodeBin = process.execPath;

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

async function decodePngRgba(sharp: any, filePath: string) {
  const { data, info } = await sharp(filePath)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

function mseRgba(a: Buffer, b: Buffer): number {
  assert.equal(a.length, b.length, "image buffer lengths must match");
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const d = a[i] - b[i];
    sum += d * d;
  }
  return sum / a.length;
}

function hexToRgb(hex: string): [number, number, number] {
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ];
}

test("CLI render produces all 10 artifacts, byte-identical prompt.json, low MSE rerun, and valid signatures", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "masterstage-render-"));
  const ff = await loadFramefields();
  const sharp = await loadSharp();

  try {
    // Export an asymmetric pyramid GLB prop (dark material) to test uprightness + depth/mask stripping
    const propComp = ff.Composition.create({
      width: 128,
      height: 128,
      fps: 24,
      durationFrames: 1,
      backgroundColor: "#000000",
    });
    propComp.add(
      ff.Layer.camera({ x: 0, y: -100, z: -300, targetX: 0, targetY: -50, targetZ: 0, fov: 45 }),
      ff.Layer3D.pyramid({
        id: "dark-cone",
        radius: 35,
        height: 100,
        x: 0,
        y: -50,
        z: 0,
        color: "#111111",
        material: "lit",
      }),
    );
    const glbPath = path.join(tmpDir, "cone.glb");
    const renderer = new ff.HeadlessMediaRenderer();
    await propComp.exportModel({ frame: 0, outputPath: glbPath, renderer });

    const scene = getPresetScene("two-shot-dialogue");
    scene.resolution = { width: 480, height: 270 };
    scene.durationSec = 1;
    scene.fps = 12;
    scene.props = [
      {
        id: "cone-prop",
        label: "Cone",
        src: glbPath,
        position: [0.0, 0.75, -0.1],
        scale: 0.7,
        rotationY: 0,
        maskColor: "#ffaa00",
      },
    ];
    const scenePath = path.join(tmpDir, "scene.json");
    await fs.writeFile(scenePath, JSON.stringify(scene, null, 2));

    const out1 = path.join(tmpDir, "out1");
    await execFileAsync(nodeBin, [cliPath, "render", scenePath, "--out", out1, "--end-passes"]);

    const expectedFiles = [
      "start.png",
      "end.png",
      "grid.png",
      "mask.png",
      "depth.png",
      "end-mask.png",
      "end-depth.png",
      "preview.mp4",
      "scene.glb",
      "prompt.json",
    ];
    for (const f of expectedFiles) {
      const full = path.join(out1, f);
      const stat = await fs.stat(full);
      assert.ok(stat.size > 0, `${f} must be non-empty`);
    }

    // Verify file signatures
    for (const png of ["start.png", "end.png", "grid.png", "mask.png", "depth.png", "end-mask.png", "end-depth.png"]) {
      const buf = await fs.readFile(path.join(out1, png));
      assert.deepEqual(buf.subarray(0, 8), PNG_MAGIC, `${png} has valid PNG signature`);
    }
    const glbBuf = await fs.readFile(path.join(out1, "scene.glb"));
    assert.equal(glbBuf.subarray(0, 4).toString("ascii"), "glTF", "scene.glb has valid glTF magic");
    const mp4Buf = await fs.readFile(path.join(out1, "preview.mp4"));
    assert.equal(mp4Buf.subarray(4, 8).toString("ascii"), "ftyp", "preview.mp4 has valid MP4 ftyp box");

    // Second render: prompt.json byte-identical, start.png MSE low
    const out2 = path.join(tmpDir, "out2");
    await execFileAsync(nodeBin, [cliPath, "render", scenePath, "--out", out2, "--skip-video", "--skip-glb"]);

    const p1 = await fs.readFile(path.join(out1, "prompt.json"));
    const p2 = await fs.readFile(path.join(out2, "prompt.json"));
    assert.ok(p1.equals(p2), "prompt.json must be byte-identical across runs");

    const img1 = await decodePngRgba(sharp, path.join(out1, "start.png"));
    const img2 = await decodePngRgba(sharp, path.join(out2, "start.png"));
    const mse = mseRgba(img1.data, img2.data);
    assert.ok(mse < 4.0, `start.png MSE between identical runs should be < 4.0, got ${mse}`);

    // Verify mask contains actor A, actor B, and GLB prop semantic colors + black background
    const maskImg = await decodePngRgba(sharp, path.join(out1, "mask.png"));
    const countColor = (hex: string, tol = 8) => {
      const [tr, tg, tb] = hexToRgb(hex);
      let hits = 0;
      for (let i = 0; i < maskImg.data.length; i += 4) {
        if (
          Math.abs(maskImg.data[i] - tr) <= tol &&
          Math.abs(maskImg.data[i + 1] - tg) <= tol &&
          Math.abs(maskImg.data[i + 2] - tb) <= tol
        ) {
          hits++;
        }
      }
      return hits;
    };
    assert.ok(countColor(scene.actors[0].color) > 200, "mask must show Actor A color");
    assert.ok(countColor(scene.actors[1].color) > 200, "mask must show Actor B color");
    assert.ok(countColor("#ffaa00") > 100, "mask must show dark GLB prop semantic maskColor");
    assert.ok(countColor("#000000", 2) > 500, "mask must have black background");

    // Verify CLI describe --format mastergrade succeeds and is positive-only
    const { stdout: mgOut } = await execFileAsync(nodeBin, [cliPath, "describe", scenePath, "--format", "mastergrade"]);
    assert.ok(mgOut.includes("## Subject:"));
    assert.ok(mgOut.includes("## Composition:"));
    assert.ok(mgOut.includes("## Camera:"));
    assert.doesNotMatch(mgOut, /\b(?:do not|don't|dont|never|without|not|no)\b/i);

    // Invalid scene fails with actionable exit code 1
    const badPath = path.join(tmpDir, "bad.json");
    await fs.writeFile(badPath, JSON.stringify({ camera: { position: [0, 0, 0], target: [0, 0, 0], lensMm: 999 } }));
    await assert.rejects(
      execFileAsync(nodeBin, [cliPath, "validate", badPath]),
      (err: any) => err.code === 1 && /lensMm/.test(String(err.stderr)),
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("depth pass is strictly darker with distance and matches GLB uprightness", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "masterstage-depth-"));
  const ff = await loadFramefields();
  const renderer = new ff.HeadlessMediaRenderer();

  try {
    const propComp = ff.Composition.create({
      width: 128,
      height: 128,
      fps: 24,
      durationFrames: 1,
      backgroundColor: "#000000",
    });
    propComp.add(
      ff.Layer.camera({ x: 0, y: -100, z: -300, targetX: 0, targetY: -50, targetZ: 0, fov: 45 }),
      ff.Layer3D.pyramid({
        id: "dark-cone",
        radius: 40,
        height: 100,
        x: 0,
        y: -50,
        z: 0,
        color: "#0e0e0e",
        material: "lit",
      }),
    );
    const glbPath = path.join(tmpDir, "pyramid.glb");
    await propComp.exportModel({ frame: 0, outputPath: glbPath, renderer });

    const scene = {
      aspect: "16:9",
      resolution: { width: 640, height: 360 },
      camera: { position: [0, 1.0, 6.0], target: [0, 1.0, 0.0], lensMm: 35 },
      depthRange: { near: 1.8, far: 10.0 },
      actors: [],
      setBlocks: [
        { id: "near-box", kind: "box", position: [-0.85, 0.5, 3.6], size: [0.35, 1.0, 0.15] },
        { id: "mid-box", kind: "box", position: [-0.65, 0.5, 1.8], size: [0.45, 1.0, 0.15] },
        { id: "far-box", kind: "box", position: [1.9, 0.5, -2.5], size: [1.1, 1.0, 0.15] },
      ],
      props: [
        { id: "cone-glb", src: glbPath, position: [0.0, 0.5, 0.8], scale: 1.0, rotationY: 0 },
      ],
      environment: { floor: false, floorGrid: false },
    };

    const comp = buildComposition(ff, scene as any, { pass: "depth", cameraMode: "start" });
    const rgba = await comp.renderFrame({ frame: 0, format: "rgba", renderer });
    const W = 640;
    const H = 360;
    const px = (x: number, y: number) => {
      const ix = Math.max(0, Math.min(W - 1, Math.round(x)));
      const iy = Math.max(0, Math.min(H - 1, Math.round(y)));
      return rgba[(iy * W + ix) * 4];
    };

    // Exact projected X centers for 35mm lens (16:9, hFov tan/2 = 18/35 = 0.5143)
    const projX = (xM: number, depthM: number) => {
      const ndcX = xM / (depthM * (18 / 35));
      return (ndcX * 0.5 + 0.5) * W;
    };
    const vNear = px(projX(-0.85, 2.325), H * 0.5);
    const vMid = px(projX(-0.65, 4.125), H * 0.5);
    const vGlb = px(projX(0.0, 5.2), H * 0.5);
    const vFar = px(projX(1.9, 8.425), H * 0.5);
    const vBg = px(5, 5);

    assert.equal(vBg, 0, "background must be 0");
    assert.ok(vNear > vMid && vMid > vGlb && vGlb > vFar && vFar > 0,
      `expected strictly decreasing depth: near=${vNear}, mid=${vMid}, glb=${vGlb}, far=${vFar}`);
    assert.ok(vNear >= 240, `near box should be close to 255, got ${vNear}`);

    // GLB pyramid uprightness: narrower top than bottom
    const rowWidth = (y: number) => {
      let count = 0;
      for (let x = W * 0.5 - 80; x <= W * 0.5 + 80; x++) {
        if (px(x, y) > 20) count++;
      }
      return count;
    };
    const topW = rowWidth(H * 0.5 - 24);
    const botW = rowWidth(H * 0.5 + 24);
    assert.ok(topW > 0 && botW > topW, `GLB pyramid should be upright (topW=${topW}, botW=${botW})`);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("test renders verify all 6 shot sizes and seated-actor standing-height measurement", async () => {
  const ff = await loadFramefields();
  const renderer = new ff.HeadlessMediaRenderer();
  const W = 320;
  const H = 180;
  const actorHeight = 1.75;
  const lensMm = 50;
  const vFovRad = 2 * Math.atan(36 / (2 * lensMm) / (16 / 9));

  const cases: Array<{ code: string; pct: number; pose: "standing" | "sitting" }> = [
    { code: "EWS", pct: 20, pose: "standing" },
    { code: "WS", pct: 65, pose: "standing" },
    { code: "MS", pct: 180, pose: "standing" },
    { code: "MCU", pct: 340, pose: "standing" },
    { code: "CU", pct: 550, pose: "standing" },
    { code: "ECU", pct: 900, pose: "standing" },
    { code: "WS", pct: 65, pose: "sitting" },
  ];

  for (const c of cases) {
    const dist = actorHeight / (2 * (c.pct / 100) * Math.tan(vFovRad / 2));
    const camY = c.code === "CU" || c.code === "ECU" ? actorHeight * 0.92 : actorHeight * 0.55;
    const tgtY = camY;
    const scene = {
      aspect: "16:9",
      resolution: { width: W, height: H },
      camera: { position: [0, camY, dist], target: [0, tgtY, 0], lensMm },
      actors: [{ id: "a", position: [0, 0, 0], height: actorHeight, pose: c.pose, color: "#ff3b5c" }],
      environment: { floor: false, floorGrid: false },
    };

    const compiled = compilePrompt(scene as any);
    assert.equal(compiled.shotSize?.code, c.code, `expected ${c.code} for pct=${c.pct}`);

    const maskComp = buildComposition(ff, scene as any, { pass: "mask", cameraMode: "start" });
    const rgba = await maskComp.renderFrame({ frame: 0, format: "rgba", renderer });
    let minY = H;
    let maxY = -1;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const off = (y * W + x) * 4;
        if (rgba[off] > 180 && rgba[off + 1] < 100) {
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    assert.ok(maxY >= minY, `${c.code} (${c.pose}) mask render must contain visible actor pixels`);
    const renderedSpanPct = ((maxY - minY + 1) / H) * 100;
    if (c.code === "EWS") {
      assert.ok(renderedSpanPct < 35, `EWS rendered span should be small, got ${renderedSpanPct.toFixed(1)}%`);
    } else if (c.code === "WS") {
      assert.ok(renderedSpanPct > 30 && renderedSpanPct <= 100, `WS rendered span should be 30-100%, got ${renderedSpanPct.toFixed(1)}%`);
    } else {
      assert.ok(renderedSpanPct > 70, `${c.code} rendered span should fill most of frame height, got ${renderedSpanPct.toFixed(1)}%`);
    }
  }
});

test("sitting and pointing poses bend limbs forward matching actor facing direction", async () => {
  const ff = await loadFramefields();
  const renderer = new ff.HeadlessMediaRenderer();
  const W = 320;
  const H = 240;

  // Sitting actor at origin facing +X (camera-right from +Z)
  const sitScene = {
    aspect: "16:9",
    resolution: { width: W, height: H },
    camera: { position: [0, 0.7, 3.6], target: [0, 0.7, 0], lensMm: 50 },
    actors: [{ id: "sit", position: [0, 0, 0], height: 1.75, facing: 90, pose: "sitting", color: "#00d4ff" }],
    environment: { floor: false, floorGrid: false },
  };
  const sitMask = await buildComposition(ff, sitScene as any, { pass: "mask", cameraMode: "start" }).renderFrame({
    frame: 0,
    format: "rgba",
    renderer,
  });

  const bandCentroidX = (rgba: Buffer, yMinFrac: number, yMaxFrac: number, isActor: (r: number, g: number, b: number) => boolean) => {
    let sumX = 0;
    let count = 0;
    let minX = W;
    let maxX = -1;
    const y0 = Math.floor(H * yMinFrac);
    const y1 = Math.floor(H * yMaxFrac);
    for (let y = y0; y <= y1; y++) {
      for (let x = 0; x < W; x++) {
        const off = (y * W + x) * 4;
        if (isActor(rgba[off], rgba[off + 1], rgba[off + 2])) {
          sumX += x;
          count++;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
        }
      }
    }
    return { centroidX: count > 0 ? sumX / count : NaN, count, minX, maxX };
  };

  const isCyan = (r: number, g: number, b: number) => r < 100 && g > 150 && b > 180;
  // In sitScene (target y=0.7m, height ~1.31m seated): torso is around middle-top, legs/shins are below midpoint
  const torso = bandCentroidX(sitMask, 0.25, 0.48, isCyan);
  const legs = bandCentroidX(sitMask, 0.55, 0.9, isCyan);
  assert.ok(torso.count > 50 && legs.count > 50, `expected visible torso (${torso.count}) and legs (${legs.count})`);
  assert.ok(
    legs.centroidX > torso.centroidX + 5,
    `sitting actor facing +X must extend legs forward to camera-right: torsoX=${torso.centroidX.toFixed(1)}, legsX=${legs.centroidX.toFixed(1)}`,
  );

  // Pointing actor at origin facing +X (camera-right from +Z)
  const pointScene = {
    aspect: "16:9",
    resolution: { width: W, height: H },
    camera: { position: [0, 1.0, 4.0], target: [0, 1.0, 0], lensMm: 50 },
    actors: [{ id: "pt", position: [0, 0, 0], height: 1.75, facing: 90, pose: "pointing", color: "#ff3b5c" }],
    environment: { floor: false, floorGrid: false },
  };
  const pointMask = await buildComposition(ff, pointScene as any, { pass: "mask", cameraMode: "start" }).renderFrame({
    frame: 0,
    format: "rgba",
    renderer,
  });
  const isRed = (r: number, g: number, b: number) => r > 180 && g < 100 && b < 130;
  const shoulderBand = bandCentroidX(pointMask, 0.22, 0.42, isRed);
  const centerX = W * 0.5;
  assert.ok(shoulderBand.count > 50, "expected visible pointing actor shoulder band");
  assert.ok(
    shoulderBand.maxX - centerX > centerX - shoulderBand.minX + 10,
    `pointing actor facing +X must reach right (minX=${shoulderBand.minX}, maxX=${shoulderBand.maxX}, center=${centerX})`,
  );
});

test("circular 180-degree orbit keeps camera on full radius at midpoint frame", async () => {
  const ff = await loadFramefields();
  const renderer = new ff.HeadlessMediaRenderer();
  const W = 320;
  const H = 180;

  const scene = {
    aspect: "16:9",
    resolution: { width: W, height: H },
    fps: 10,
    durationSec: 1.1, // 11 frames -> index 5 is exact midpoint t = 0.5
    camera: { position: [0, 1.2, 5], target: [0, 0.8, 0], lensMm: 35 },
    endCamera: { path: "orbit", orbitDeg: 180 },
    actors: [],
    setBlocks: [
      { id: "red-box", kind: "box", position: [-1.2, 0, 0], size: [1.0, 1.6, 1.0], maskColor: "#ff0000" },
      { id: "blue-box", kind: "box", position: [1.2, 0, 0], size: [1.0, 1.6, 1.0], maskColor: "#0000ff" },
    ],
    environment: { floor: false, floorGrid: false },
  };

  const maskAnimComp = buildComposition(ff, scene as any, {
    pass: "mask",
    cameraMode: "animate",
    fps: 10,
    durationFrames: 11,
  });

  // Midpoint frame (t = 0.5): camera must be at [+5, 1.2, 0] looking along -X at origin.
  // Blue box (+1.2) is directly in front of the camera and occludes the red box (-1.2).
  const midRgba = await maskAnimComp.renderFrame({ frame: 5, format: "rgba", renderer });
  let blueCount = 0;
  let redCount = 0;
  for (let i = 0; i < midRgba.length; i += 4) {
    const r = midRgba[i];
    const g = midRgba[i + 1];
    const b = midRgba[i + 2];
    if (b > 180 && r < 80 && g < 80) blueCount++;
    if (r > 180 && b < 80 && g < 80) redCount++;
  }
  assert.ok(blueCount > 500, `expected blue box clearly visible from +X orbit midpoint, got ${blueCount} px`);
  assert.ok(
    blueCount > redCount * 2,
    `expected blue box to dominate/occlude red box at orbit midpoint (blue=${blueCount}, red=${redCount})`,
  );

  // Confirm frame 0 sees both boxes side by side (red left, blue right)
  const startRgba = await maskAnimComp.renderFrame({ frame: 0, format: "rgba", renderer });
  let redSumX = 0;
  let redStart = 0;
  let blueSumX = 0;
  let blueStart = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const off = (y * W + x) * 4;
      const r = startRgba[off];
      const g = startRgba[off + 1];
      const b = startRgba[off + 2];
      if (r > 180 && b < 80 && g < 80) { redSumX += x; redStart++; }
      if (b > 180 && r < 80 && g < 80) { blueSumX += x; blueStart++; }
    }
  }
  assert.ok(redStart > 300 && blueStart > 300, `expected both boxes visible at frame 0 (red=${redStart}, blue=${blueStart})`);
  assert.ok(redSumX / redStart < blueSumX / blueStart, "red box should be screen-left of blue box at frame 0");
});

test("flush Dawn handles on exit", () => {
  setImmediate(() => process.exit(0));
});
