import assert from "node:assert/strict";
import test from "node:test";
import { getPresetScene } from "../src/schema.js";
import {
  classifyShotSize,
  compilePrompt,
  computeCameraBasis,
  computeDepthRange,
} from "../src/prompt-compiler.js";

const NEGATION_RE = /\b(?:do not|don't|dont|never|without|not|no)\b/i;

test("compilePrompt is byte-identical across repeated runs", () => {
  const scene = getPresetScene("two-shot-dialogue");
  const a = JSON.stringify(compilePrompt(scene), null, 2);
  const b = JSON.stringify(compilePrompt(scene), null, 2);
  assert.equal(a, b);
});

test("viewer-relative screen-left, screen-center, and screen-right placement", () => {
  const scene = {
    aspect: "16:9",
    camera: { position: [0, 1.5, 6], target: [0, 1.5, 0], lensMm: 35 },
    actors: [
      { id: "left", position: [-1.5, 0, 0], height: 1.75 },
      { id: "center", position: [0.1, 0, 0], height: 1.75 },
      { id: "right", position: [1.5, 0, 0], height: 1.75 },
    ],
  };
  const compiled = compilePrompt(scene);
  assert.equal(compiled.actors[0].screenPosition, "screen-left");
  assert.equal(compiled.actors[1].screenPosition, "screen-center");
  assert.equal(compiled.actors[2].screenPosition, "screen-right");

  // Rotated camera looking from -Z toward +Z flips viewer left/right!
  const flipped = compilePrompt({
    ...scene,
    camera: { position: [0, 1.5, -6], target: [0, 1.5, 0], lensMm: 35 },
  });
  assert.equal(flipped.actors[0].screenPosition, "screen-right");
  assert.equal(flipped.actors[1].screenPosition, "screen-center");
  assert.equal(flipped.actors[2].screenPosition, "screen-left");
});

test("straight-down camera fallback avoids degenerate basis and tight shot is not EWS", () => {
  const cam = { position: [0, 3.0, 0], target: [0, 0, 0], lensMm: 35, roll: 0 };
  const basis = computeCameraBasis(cam, "16:9");
  assert.equal(basis.straightVertical, true);
  for (const v of [...basis.right, ...basis.up, ...basis.forward]) {
    assert.ok(Number.isFinite(v), "basis vectors must remain finite");
  }
  const rightLen = Math.hypot(...basis.right);
  assert.ok(Math.abs(rightLen - 1) < 1e-6);

  const compiled = compilePrompt({
    aspect: "16:9",
    camera: cam,
    actors: [{ id: "a", position: [0, 0, 0], height: 1.75, pose: "standing" }],
  });
  assert.equal(compiled.camera.angle, "overhead top-down");
  assert.equal(compiled.camera.straightVerticalFallback, true);
  assert.notEqual(compiled.shotSize.code, "EWS");
  assert.ok(compiled.shotSize.heightPercent > 100);
});

test("shot-size cutoffs match exact specification and use unclipped standing height even when seated", () => {
  const vFovRad = (40 * Math.PI) / 180;
  const standingH = 1.75;
  const depthForPct = (pct) => standingH / (2 * (pct / 100) * Math.tan(vFovRad / 2));

  assert.equal(classifyShotSize(standingH, depthForPct(20), vFovRad).code, "EWS");
  assert.equal(classifyShotSize(standingH, depthForPct(60), vFovRad).code, "WS");
  assert.equal(classifyShotSize(standingH, depthForPct(180), vFovRad).code, "MS");
  assert.equal(classifyShotSize(standingH, depthForPct(340), vFovRad).code, "MCU");
  assert.equal(classifyShotSize(standingH, depthForPct(550), vFovRad).code, "CU");
  assert.equal(classifyShotSize(standingH, depthForPct(900), vFovRad).code, "ECU");

  const standing = compilePrompt({
    aspect: "16:9",
    camera: { position: [0, 1.4, 3.0], target: [0, 1.0, 0], lensMm: 50 },
    actors: [{ id: "a", position: [0, 0, 0], height: 1.8, pose: "standing" }],
  });
  const seated = compilePrompt({
    aspect: "16:9",
    camera: { position: [0, 1.4, 3.0], target: [0, 1.0, 0], lensMm: 50 },
    actors: [{ id: "a", position: [0, 0, 0], height: 1.8, pose: "sitting" }],
  });
  assert.equal(seated.shotSize.code, standing.shotSize.code);
  assert.equal(seated.shotSize.heightPercent, standing.shotSize.heightPercent);
});

test("no-actor scene omits shot size and uses camera-to-target distance for FG/MG/BG", () => {
  const compiled = compilePrompt({
    aspect: "16:9",
    camera: { position: [0, 1.5, 6], target: [0, 1.0, 0], lensMm: 35 },
    actors: [],
    setBlocks: [
      { id: "fg", kind: "box", position: [0, 0, 3.5], size: [0.5, 0.5, 0.5] },
      { id: "mg", kind: "box", position: [0, 0, 0], size: [0.5, 0.5, 0.5] },
      { id: "bg", kind: "box", position: [0, 0, -4], size: [0.5, 0.5, 0.5] },
    ],
  });
  assert.equal(compiled.shotSize, null);
  assert.equal(compiled.primaryActorId, null);
  assert.equal(compiled.setBlocks[0].depthBucket, "foreground");
  assert.equal(compiled.setBlocks[1].depthBucket, "midground");
  assert.equal(compiled.setBlocks[2].depthBucket, "background");
});

test("depth buckets are relative to primaryActor distance D_primary", () => {
  const compiled = compilePrompt({
    aspect: "16:9",
    camera: { position: [0, 1.5, 8], target: [0, 1.5, 0], lensMm: 35 },
    primaryActor: "hero",
    actors: [
      { id: "fg-actor", position: [-1, 0, 4.5], height: 1.75 }, // ~3.5m < 0.7 * 8m (5.6m)
      { id: "hero", position: [0, 0, 0], height: 1.75 },       // ~8.0m
      { id: "bg-actor", position: [1, 0, -4], height: 1.75 },  // ~12.0m > 1.35 * 8m (10.8m)
    ],
  });
  assert.equal(compiled.primaryActorId, "hero");
  assert.equal(compiled.actors[0].depthBucket, "foreground");
  assert.equal(compiled.actors[1].depthBucket, "midground");
  assert.equal(compiled.actors[2].depthBucket, "background");
});

test("camera move detection identifies dolly-in, orbit, crane, zoom, and static", () => {
  const dolly = compilePrompt({
    aspect: "16:9",
    camera: { position: [0, 1.5, 6], target: [0, 1.2, 0], lensMm: 35 },
    endCamera: { position: [0, 1.5, 3], target: [0, 1.2, 0], lensMm: 35 },
    actors: [{ id: "a", position: [0, 0, 0], height: 1.75 }],
  });
  assert.equal(dolly.cameraMove.isMoving, true);
  assert.ok(dolly.cameraMove.types.includes("dolly-in"));

  const orbit = compilePrompt({
    aspect: "16:9",
    camera: { position: [0, 1.5, 5], target: [0, 1.2, 0], lensMm: 35 },
    endCamera: { position: [3.536, 1.5, 3.536], target: [0, 1.2, 0], lensMm: 35 },
    actors: [{ id: "a", position: [0, 0, 0], height: 1.75 }],
  });
  assert.equal(orbit.cameraMove.type, "orbit-right");

  const zoom = compilePrompt({
    aspect: "16:9",
    camera: { position: [0, 1.5, 5], target: [0, 1.2, 0], lensMm: 35 },
    endCamera: { position: [0, 1.5, 5], target: [0, 1.2, 0], lensMm: 85 },
  });
  assert.ok(zoom.cameraMove.types.includes("zoom-in"));

  const staticShot = compilePrompt({
    aspect: "16:9",
    camera: { position: [0, 1.5, 5], target: [0, 1.2, 0], lensMm: 35 },
    endCamera: { position: [0, 1.5, 5], target: [0, 1.2, 0], lensMm: 35 },
  });
  assert.equal(staticShot.cameraMove.isMoving, false);
  assert.equal(staticShot.cameraMove.type, "static");
});

test("computeDepthRange uses shared start/end range and excludes backdrop & outer floor", () => {
  const withoutBackdrop = computeDepthRange({
    aspect: "16:9",
    camera: { position: [0, 1.5, 6], target: [0, 1.5, 0], lensMm: 35 },
    endCamera: { position: [0, 1.5, 4], target: [0, 1.5, 0], lensMm: 35 },
    actors: [{ id: "a", position: [0, 0, 0], height: 1.75 }],
    environment: { floor: true, floorSize: 200 },
  });
  const withFarBackdrop = computeDepthRange({
    aspect: "16:9",
    camera: { position: [0, 1.5, 6], target: [0, 1.5, 0], lensMm: 35 },
    endCamera: { position: [0, 1.5, 4], target: [0, 1.5, 0], lensMm: 35 },
    actors: [{ id: "a", position: [0, 0, 0], height: 1.75 }],
    setBlocks: [{ id: "bd", kind: "backdrop", position: [0, 0, -50] }],
    environment: { floor: true, floorSize: 200 },
  });
  assert.deepEqual(withoutBackdrop, withFarBackdrop);
  assert.ok(withoutBackdrop.near < 4.0 && withoutBackdrop.far > 6.0);

  const explicit = computeDepthRange({
    camera: { position: [0, 1.5, 6], target: [0, 1.5, 0], lensMm: 35 },
    depthRange: { near: 2.0, far: 12.0 },
  });
  assert.deepEqual(explicit, {
    near: 2,
    far: 12,
    mode: "explicit",
    curve: "radial-smoothstep-srgb",
  });
});

test("MasterGrade 6-block formatting, positive-only hygiene, separate not[], and explicit characters map", () => {
  const scene = getPresetScene("two-shot-dialogue");
  scene.actors[0].characterRef = "detective";
  scene.not = ["lens dirt", "extra fingers"];

  const compiled = compilePrompt(scene, {
    characters: {
      detective: {
        name: "Detective Vance",
        description: "weathered coat, sharp gaze",
        wardrobe: "dark trench coat",
      },
    },
  });

  const md = compiled.mastergradeMarkdown;
  for (const header of [
    "## Subject:",
    "## Composition:",
    "## Lighting / Atmosphere:",
    "## Style:",
    "## Camera:",
    "## Physics / Dynamics:",
  ]) {
    assert.ok(md.includes(header), `missing canonical header ${header}`);
  }
  assert.ok(md.includes("Detective Vance"));
  assert.ok(md.includes("dark trench coat"));
  assert.deepEqual(compiled.not, ["lens dirt", "extra fingers"]);
  assert.doesNotMatch(md, NEGATION_RE, `positive markdown contained a negation word:\n${md}`);

  const videoCompiled = compilePrompt(scene, { mode: "video" });
  assert.ok(videoCompiled.mastergradeMarkdown.includes("## Audio:"));
  assert.doesNotMatch(videoCompiled.mastergradeMarkdown, NEGATION_RE);
});

test("explicit circular orbit detection, positive-only copy, and intermediate depthRange sampling", () => {
  const orbit360 = compilePrompt({
    aspect: "16:9",
    camera: { position: [0, 1.5, 5], target: [0, 1.2, 0], lensMm: 35 },
    endCamera: { path: "orbit", orbitDeg: 360 },
    actors: [{ id: "astrid", label: "Astrid", position: [0, 0, 0], height: 1.7 }],
  });
  assert.equal(orbit360.cameraMove.isMoving, true);
  assert.equal(orbit360.cameraMove.path, "orbit");
  assert.equal(orbit360.cameraMove.orbitDeg, 360);
  assert.equal(orbit360.cameraMove.type, "orbit-right");
  assert.match(orbit360.cameraMove.description, /360 degree orbit right/);
  assert.doesNotMatch(orbit360.mastergradeMarkdown, NEGATION_RE);

  const orbitNeg180 = compilePrompt({
    aspect: "16:9",
    camera: { position: [0, 1.5, 5], target: [0, 1.2, 0], lensMm: 35 },
    endCamera: { path: "orbit", orbitDeg: -180 },
    actors: [{ id: "astrid", label: "Astrid", position: [0, 0, 0], height: 1.7 }],
  });
  assert.equal(orbitNeg180.cameraMove.path, "orbit");
  assert.equal(orbitNeg180.cameraMove.orbitDeg, -180);
  assert.equal(orbitNeg180.cameraMove.type, "orbit-left");
  assert.match(orbitNeg180.cameraMove.description, /180 degree orbit left/);
  assert.doesNotMatch(orbitNeg180.mastergradeMarkdown, NEGATION_RE);

  // Side prop sits closest to the orbit path at [5, 0, 0] (+90°), not at start/end [0, ±5]
  const rangeOrbit = computeDepthRange({
    aspect: "16:9",
    camera: { position: [0, 1.5, 5], target: [0, 1.2, 0], lensMm: 35 },
    endCamera: { path: "orbit", orbitDeg: 180 },
    actors: [{ id: "a", position: [0, 0, 0], height: 1.7 }],
    setBlocks: [{ id: "side-box", kind: "box", position: [3.2, 0, 0], size: [0.5, 0.5, 0.5] }],
  });
  const rangeLinear = computeDepthRange({
    aspect: "16:9",
    camera: { position: [0, 1.5, 5], target: [0, 1.2, 0], lensMm: 35 },
    endCamera: { position: [0, 1.5, -5], target: [0, 1.2, 0], path: "linear" },
    actors: [{ id: "a", position: [0, 0, 0], height: 1.7 }],
    setBlocks: [{ id: "side-box", kind: "box", position: [3.2, 0, 0], size: [0.5, 0.5, 0.5] }],
  });
  assert.ok(
    rangeOrbit.near < rangeLinear.near,
    `expected orbit depthRange.near (${rangeOrbit.near}) < linear near (${rangeLinear.near}) because orbit passes closer to side-box`,
  );
});

test("frustum culling hides behind-camera and off-screen actors/blocks/props from markdown while retaining JSON", () => {
  const compiled = compilePrompt({
    aspect: "16:9",
    camera: { position: [0, 1.5, 5], target: [0, 1.2, 0], lensMm: 50 },
    actors: [
      { id: "hero", label: "Astrid", position: [0, 0, 0], height: 1.7 },
      { id: "crew", label: "Stagehand", position: [0, 0, 8], height: 1.75 },
    ],
    setBlocks: [
      { id: "plinth", label: "Center Plinth", kind: "box", position: [-0.8, 0, -0.5], size: [0.6, 0.6, 0.6] },
      { id: "wing-crate", label: "Offscreen Crate", kind: "box", position: [-8, 0, 0], size: [0.5, 0.5, 0.5] },
    ],
    props: [
      { id: "tv-cam", label: "Broadcast Camera", src: "tv-camera.glb", position: [0, 0, 7.5], scale: 1.0 },
    ],
  });

  // Structured JSON preserves every object with accurate inFrame flags
  assert.equal(compiled.actors.length, 2);
  assert.equal(compiled.actors.find((a) => a.id === "hero").inFrame, true);
  assert.equal(compiled.actors.find((a) => a.id === "crew").inFrame, false);
  assert.equal(compiled.setBlocks.find((b) => b.id === "plinth").inFrame, true);
  assert.equal(compiled.setBlocks.find((b) => b.id === "wing-crate").inFrame, false);
  assert.equal(compiled.props.find((p) => p.id === "tv-cam").inFrame, false);

  // Markdown & summary include only visible objects
  assert.ok(compiled.sections.subject.includes("Astrid"));
  assert.ok(!compiled.sections.subject.includes("Stagehand"));
  assert.ok(compiled.sections.composition.includes("Astrid"));
  assert.ok(compiled.sections.composition.includes("Center Plinth"));
  assert.ok(!compiled.sections.composition.includes("Stagehand"));
  assert.ok(!compiled.sections.composition.includes("Offscreen Crate"));
  assert.ok(!compiled.sections.composition.includes("Broadcast Camera"));
  assert.ok(!compiled.summary.includes("Stagehand"));
  assert.doesNotMatch(compiled.mastergradeMarkdown, NEGATION_RE);
});

test("close-up actor remains inFrame via bounding-box frustum check even when torso midpoint is below frame", () => {
  const compiled = compilePrompt({
    aspect: "16:9",
    camera: { position: [0, 1.58, 0.9], target: [0, 1.56, 0], lensMm: 85 },
    actors: [{ id: "hero", label: "Astrid", position: [0, 0, 0], height: 1.75 }],
  });
  const hero = compiled.actors[0];
  assert.ok(hero.ndcY < -1, `expected midpoint ndcY < -1 for tight CU, got ${hero.ndcY}`);
  assert.equal(hero.inFrame, true);
  assert.ok(compiled.sections.subject.includes("Astrid"));
  assert.ok(compiled.sections.composition.includes("Astrid"));
});
