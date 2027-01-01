import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  CONVENTIONS,
  PRESET_NAMES,
  SCHEMA_VERSION,
  SceneValidationError,
  computeLensFov,
  getPresetScene,
  kelvinToHex,
  normalizeScene,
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
