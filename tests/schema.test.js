import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  CAMERA_PATHS,
  CONVENTIONS,
  PRESET_NAMES,
  SCHEMA_VERSION,
  SceneValidationError,
  computeLensFov,
  computeOrbitSweepDeg,
  getPresetScene,
  kelvinToHex,
  normalizeScene,
  sampleCameraAt,
  validateScene,
} from "../src/schema.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

test("CONVENTIONS and SCHEMA_VERSION are exported", () => {
  assert.equal(SCHEMA_VERSION, "1.0");
  assert.equal(CONVENTIONS.worldSpace.upAxis, "+Y");
  assert.equal(CONVENTIONS.azimuthAndFacing.zeroDeg, "+Z");
  assert.equal(CONVENTIONS.screenDirections.centerBandNdcX, 0.15);
  assert.equal(CONVENTIONS.lensFit.sensorLongEdgeMm, 36);
});

test("all built-in presets validate and normalize cleanly", () => {
  for (const name of PRESET_NAMES) {
    const preset = getPresetScene(name);
    const res = validateScene(preset);
    assert.equal(res.valid, true, `preset ${name} errors: ${JSON.stringify(res.errors)}`);
    const norm = normalizeScene(preset);
    assert.equal(norm.schemaVersion, "1.0");
    assert.ok(norm.resolution.width >= 64 && norm.resolution.width % 2 === 0);
    assert.ok(norm.resolution.height >= 64 && norm.resolution.height % 2 === 0);
  }
});

test("35mm longer-dimension lens FOV fit matches confirmed rules", () => {
  // 36mm lens -> 2 * atan(36 / 72) = 2 * atan(0.5) = 53.1301 deg
  const expectedLong = (2 * Math.atan(36 / (2 * 36)) * 180) / Math.PI;

  const land = computeLensFov(36, "16:9");
  assert.ok(Math.abs(land.hFovDeg - expectedLong) < 1e-6);
  assert.ok(land.vFovDeg < land.hFovDeg);

  const scope = computeLensFov(36, "2.39:1");
  assert.ok(Math.abs(scope.hFovDeg - expectedLong) < 1e-6);
  assert.ok(scope.vFovDeg < land.vFovDeg);

  const sq = computeLensFov(36, "1:1");
  assert.ok(Math.abs(sq.hFovDeg - expectedLong) < 1e-6);
  assert.ok(Math.abs(sq.vFovDeg - expectedLong) < 1e-6);

  const port = computeLensFov(36, "9:16");
  assert.ok(Math.abs(port.vFovDeg - expectedLong) < 1e-6);
  assert.ok(port.hFovDeg < port.vFovDeg);
});

test("kelvinToHex produces valid warm-to-cool hex colors", () => {
  const warm = kelvinToHex(2500);
  const neutral = kelvinToHex(5500);
  const cool = kelvinToHex(10000);
  for (const c of [warm, neutral, cool]) {
    assert.match(c, /^#[0-9a-f]{6}$/);
  }
  const rWarm = parseInt(warm.slice(1, 3), 16);
  const bWarm = parseInt(warm.slice(5, 7), 16);
  const rCool = parseInt(cool.slice(1, 3), 16);
  const bCool = parseInt(cool.slice(5, 7), 16);
  assert.ok(rWarm > bWarm, "warm Kelvin should be redder than blue");
  assert.ok(bCool > rCool, "cool Kelvin should be bluer than red");
});

test("validateScene reports actionable errors for invalid inputs", () => {
  assert.equal(validateScene(null).valid, false);
  assert.equal(validateScene({}).valid, false);

  const bad = validateScene({
    schemaVersion: "2.0",
    aspect: "4:3",
    fps: 0,
    durationSec: 120,
    resolution: { width: 101, height: 32 },
    camera: { position: [0, 1, 0], target: [0, 1, 0], lensMm: 500, roll: 200 },
    depthRange: { near: 5, far: 3 },
    primaryActor: "ghost",
    actors: [
      { id: "a", position: [0, 0, 0], height: 5, pose: "flying", color: "red" },
      { id: "a", position: [1, 0, NaN] },
    ],
    setBlocks: [{ id: "a", kind: "spaceship", position: [0, 0, 0], size: [1, -1, 1] }],
    props: [{ id: "p", src: "", position: [0, 0, 0], scale: -2 }],
    lights: [{ id: "l", role: "laser", azimuth: 0, elevation: 120, kelvin: 500, intensity: 99 }],
    not: [""],
  });

  assert.equal(bad.valid, false);
  const paths = bad.errors.map((e) => e.path);
  for (const expected of [
    "schemaVersion",
    "aspect",
    "fps",
    "durationSec",
    "resolution.width",
    "resolution.height",
    "camera",
    "camera.lensMm",
    "camera.roll",
    "depthRange.far",
    "primaryActor",
    "actors[0].height",
    "actors[0].pose",
    "actors[0].color",
    "actors[1].id",
    "actors[1].position",
    "setBlocks[0].id",
    "setBlocks[0].kind",
    "setBlocks[0].size",
    "props[0].src",
    "props[0].scale",
    "lights[0].role",
    "lights[0].elevation",
    "lights[0].kelvin",
    "lights[0].intensity",
    "not[0]",
  ]) {
    assert.ok(paths.includes(expected), `missing expected error path "${expected}" in ${JSON.stringify(paths)}`);
  }

  assert.throws(() => normalizeScene({ camera: { position: [0, 0, 0], target: [0, 0, 0], lensMm: 35 } }), SceneValidationError);
});

test("normalizeScene preserves explicit empty lights array", () => {
  const norm = normalizeScene({
    camera: { position: [0, 1.5, 5], target: [0, 1.5, 0], lensMm: 35 },
    lights: [],
  });
  assert.deepEqual(norm.lights, []);
});

test("circular orbit schema derives endCamera.position and sampleCameraAt stays on exact circle", () => {
  assert.deepEqual(CAMERA_PATHS, ["linear", "orbit"]);

  const orbit180 = normalizeScene({
    camera: { position: [0, 1.5, 5], target: [0, 1.5, 0], lensMm: 35 },
    endCamera: { path: "orbit", orbitDeg: 180 },
  });
  assert.equal(orbit180.endCamera.path, "orbit");
  assert.equal(orbit180.endCamera.orbitDeg, 180);
  assert.ok(Math.abs(orbit180.endCamera.position[0]) < 1e-5);
  assert.ok(Math.abs(orbit180.endCamera.position[1] - 1.5) < 1e-5);
  assert.ok(Math.abs(orbit180.endCamera.position[2] + 5) < 1e-5);

  const mid180 = sampleCameraAt(orbit180, 0.5);
  assert.ok(Math.abs(mid180.position[0] - 5) < 1e-5, `expected midpoint x=5, got ${mid180.position[0]}`);
  assert.ok(Math.abs(mid180.position[1] - 1.5) < 1e-5);
  assert.ok(Math.abs(mid180.position[2]) < 1e-5, `expected midpoint z=0, got ${mid180.position[2]}`);

  const orbit360 = normalizeScene({
    camera: { position: [0, 1.5, 5], target: [0, 1.5, 0], lensMm: 35 },
    endCamera: { orbitDeg: 360 },
  });
  assert.equal(orbit360.endCamera.path, "orbit");
  assert.equal(computeOrbitSweepDeg(orbit360.camera, orbit360.endCamera), 360);
  const q1 = sampleCameraAt(orbit360, 0.25);
  const q2 = sampleCameraAt(orbit360, 0.5);
  const q3 = sampleCameraAt(orbit360, 0.75);
  assert.ok(Math.abs(q1.position[0] - 5) < 1e-5 && Math.abs(q1.position[2]) < 1e-5);
  assert.ok(Math.abs(q2.position[0]) < 1e-5 && Math.abs(q2.position[2] + 5) < 1e-5);
  assert.ok(Math.abs(q3.position[0] + 5) < 1e-5 && Math.abs(q3.position[2]) < 1e-5);

  const orbitNeg90 = normalizeScene({
    camera: { position: [0, 1.5, 5], target: [0, 1.5, 0], lensMm: 35 },
    endCamera: { path: "orbit", orbitDeg: -90 },
  });
  assert.ok(Math.abs(orbitNeg90.endCamera.position[0] + 5) < 1e-5);
  assert.ok(Math.abs(orbitNeg90.endCamera.position[2]) < 1e-5);

  const spiral = normalizeScene({
    camera: { position: [0, 1.0, 6], target: [0, 1.0, 0], lensMm: 35 },
    endCamera: { position: [0, 3.0, -4], target: [0, 1.2, 0], path: "orbit", orbitDeg: 180 },
  });
  const spiralMid = sampleCameraAt(spiral, 0.5);
  const rMid = Math.hypot(spiralMid.position[0] - spiralMid.target[0], spiralMid.position[2] - spiralMid.target[2]);
  assert.ok(Math.abs(rMid - 5) < 1e-4, `expected spiral mid radius 5, got ${rMid}`);
  assert.ok(Math.abs(spiralMid.position[1] - 2.0) < 1e-4, `expected spiral mid y=2, got ${spiralMid.position[1]}`);

  const invalidSpline = validateScene({
    camera: { position: [0, 1.5, 5], target: [0, 1.5, 0], lensMm: 35 },
    endCamera: { position: [5, 1.5, 0], target: [0, 1.5, 0], path: "spline" },
  });
  assert.equal(invalidSpline.valid, false);
  assert.ok(invalidSpline.errors.some((e) => e.path === "endCamera.path"));

  const linearWithOrbitDeg = validateScene({
    camera: { position: [0, 1.5, 5], target: [0, 1.5, 0], lensMm: 35 },
    endCamera: { position: [5, 1.5, 0], target: [0, 1.5, 0], path: "linear", orbitDeg: 90 },
  });
  assert.equal(linearWithOrbitDeg.valid, false);
  assert.ok(linearWithOrbitDeg.errors.some((e) => e.path === "endCamera.orbitDeg"));

  const orbitTooBig = validateScene({
    camera: { position: [0, 1.5, 5], target: [0, 1.5, 0], lensMm: 35 },
    endCamera: { path: "orbit", orbitDeg: 999 },
  });
  assert.equal(orbitTooBig.valid, false);
  assert.ok(orbitTooBig.errors.some((e) => e.path === "endCamera.orbitDeg"));

  const verticalOrbit = validateScene({
    camera: { position: [0, 5, 0], target: [0, 0, 0], lensMm: 35 },
    endCamera: { path: "orbit", orbitDeg: 90 },
  });
  assert.equal(verticalOrbit.valid, false);
  assert.ok(verticalOrbit.errors.some((e) => e.path === "endCamera.orbitDeg"));
});

test("src/schema.js and src/prompt-compiler.js are 100% browser-safe static ESM", () => {
  const forbiddenPatterns = [
    /from\s+["']node:/,
    /import\s*\(\s*["']node:/,
    /\brequire\s*\(/,
    /\bprocess\./,
    /\bBuffer\b/,
    /__dirname\b/,
    /__filename\b/,
    /from\s+["'][^"']*framefields/i,
    /import\s*\(\s*["'][^"']*framefields/i,
  ];
  for (const rel of ["src/schema.js", "src/prompt-compiler.js"]) {
    const code = fs.readFileSync(path.join(rootDir, rel), "utf8");
    for (const pat of forbiddenPatterns) {
      assert.doesNotMatch(code, pat, `${rel} matched forbidden Node/Framefields pattern ${pat}`);
    }
  }
});
