/**
 * @fileoverview Deterministic 3D geometry -> director prompt compiler for MasterStage.
 *
 * Emits both structured JSON (`prompt.json`) and MasterGrade canonical 6/7-block
 * `mastergradeMarkdown` with strict positive-only hygiene and a separate `not[]`.
 *
 * This module is intentionally 100% browser-safe plain ESM JavaScript with JSDoc
 * types: zero TypeScript syntax, zero build step, and zero Node/Framefields imports.
 */

import {
  CONVENTIONS,
  SCHEMA_VERSION,
  computeLensFov,
  computeOrbitSweepDeg,
  normalizeScene,
  sampleCameraAt,
} from "./schema.js";

/** @typedef {import("./schema.js").Vec3} Vec3 */
/** @typedef {import("./schema.js").SceneSpec} SceneSpec */
/** @typedef {import("./schema.js").CameraSpec} CameraSpec */

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;
const CENTER_BAND_NDC_X = CONVENTIONS.screenDirections.centerBandNdcX;

/**
 * @param {number} n
 * @param {number} [decimals=3]
 * @returns {number}
 */
function round(n, decimals = 3) {
  const f = 10 ** decimals;
  const r = Math.round(n * f) / f;
  return Object.is(r, -0) ? 0 : r;
}

/** @param {Vec3} a @param {Vec3} b @returns {Vec3} */
function sub(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

/** @param {Vec3} a @param {Vec3} b @returns {number} */
function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/** @param {Vec3} a @param {Vec3} b @returns {Vec3} */
function cross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

/** @param {Vec3} a @returns {number} */
function len(a) {
  return Math.hypot(a[0], a[1], a[2]);
}

/** @param {Vec3} a @returns {Vec3} */
function normalize(a) {
  const l = len(a);
  if (l <= 1e-12) return [0, 0, -1];
  return [a[0] / l, a[1] / l, a[2] / l];
}

/** @param {Vec3} a @param {number} s @returns {Vec3} */
function scale(a, s) {
  return [a[0] * s, a[1] * s, a[2] * s];
}

/** @param {Vec3} a @param {Vec3} b @returns {Vec3} */
function add(a, b) {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

/** @param {Vec3} a @returns {Vec3} */
function roundVec3(a) {
  return [round(a[0]), round(a[1]), round(a[2])];
}

/**
 * Converts a scene azimuth angle (0° = +Z, CCW viewed from +Y) to a horizontal unit vector.
 *
 * @param {number} azimuthDeg
 * @returns {Vec3}
 */
export function azimuthToVector(azimuthDeg) {
  const rad = azimuthDeg * DEG;
  return [Math.sin(rad), 0, Math.cos(rad)];
}

/**
 * Converts light azimuth & elevation (degrees) to a unit vector pointing toward the light.
 *
 * @param {number} azimuthDeg
 * @param {number} elevationDeg
 * @returns {Vec3}
 */
export function lightDirectionVector(azimuthDeg, elevationDeg) {
  const az = azimuthDeg * DEG;
  const el = elevationDeg * DEG;
  const cosEl = Math.cos(el);
  return [cosEl * Math.sin(az), Math.sin(el), cosEl * Math.cos(az)];
}

/**
 * Computes an orthonormal camera basis in scene Y-up meters with a degenerate
 * straight-down / straight-up fallback so `right` is always unit length.
 *
 * @param {CameraSpec} cam
 * @param {string} aspect
 */
export function computeCameraBasis(cam, aspect) {
  const forward = normalize(sub(cam.target, cam.position));
  const worldUp = /** @type {Vec3} */ ([0, 1, 0]);
  const straightVertical = Math.abs(dot(forward, worldUp)) > 0.999;
  /** @type {Vec3} */
  const upRef = straightVertical ? (forward[1] < 0 ? [0, 0, -1] : [0, 0, 1]) : worldUp;

  const baseRight = normalize(cross(forward, upRef));
  const baseUp = normalize(cross(baseRight, forward));

  const rollDeg = cam.roll ?? 0;
  const rollRad = rollDeg * DEG;
  const cosR = Math.cos(rollRad);
  const sinR = Math.sin(rollRad);

  const right = normalize(sub(scale(baseRight, cosR), scale(baseUp, sinR)));
  const up = normalize(cross(right, forward));
  const pitchDeg = Math.asin(Math.max(-1, Math.min(1, forward[1]))) * RAD;
  const fov = computeLensFov(cam.lensMm, aspect);

  return {
    position: /** @type {Vec3} */ ([cam.position[0], cam.position[1], cam.position[2]]),
    target: /** @type {Vec3} */ ([cam.target[0], cam.target[1], cam.target[2]]),
    forward,
    right,
    up,
    straightVertical,
    pitchDeg,
    rollDeg,
    fov,
  };
}

/**
 * Classifies shot size from an actor's unclipped standing height projected at `depthAlongForward`.
 *
 * @param {number} standingHeight
 * @param {number} depthAlongForward
 * @param {number} vFovRad
 * @returns {{ code: "EWS" | "WS" | "MS" | "MCU" | "CU" | "ECU", label: string, heightPercent: number }}
 */
export function classifyShotSize(standingHeight, depthAlongForward, vFovRad) {
  const safeDepth = Math.max(1e-4, depthAlongForward);
  const frameHeightAtDepth = 2 * safeDepth * Math.tan(vFovRad / 2);
  const heightPercent = (standingHeight / frameHeightAtDepth) * 100;

  if (heightPercent < 30) {
    return { code: "EWS", label: "extreme wide shot", heightPercent: round(heightPercent, 2) };
  }
  if (heightPercent < 100) {
    return { code: "WS", label: "wide shot", heightPercent: round(heightPercent, 2) };
  }
  if (heightPercent < 270) {
    return { code: "MS", label: "medium shot", heightPercent: round(heightPercent, 2) };
  }
  if (heightPercent < 420) {
    return { code: "MCU", label: "medium close-up", heightPercent: round(heightPercent, 2) };
  }
  if (heightPercent < 750) {
    return { code: "CU", label: "close-up", heightPercent: round(heightPercent, 2) };
  }
  return { code: "ECU", label: "extreme close-up", heightPercent: round(heightPercent, 2) };
}

/** Edges of an 8-corner axis-ordered box (bit 0 = x, bit 1 = y, bit 2 = z). */
const BOX_EDGES = Object.freeze([
  [0, 1], [2, 3], [4, 5], [6, 7],
  [0, 2], [1, 3], [4, 6], [5, 7],
  [0, 4], [1, 5], [2, 6], [3, 7],
]);

const NEAR_EPS = 1e-4;

/**
 * Generates the 8 corners of an actor's bounding box in consistent bit ordering (x, y, z).
 *
 * @param {{ position: Vec3, height: number }} actor
 * @returns {Vec3[]}
 */
function actorBoundsCorners(actor) {
  const [x, y, z] = actor.position;
  const h = actor.height;
  const r = 0.25;
  /** @type {Vec3[]} */
  const out = [];
  for (const dz of [-r, r]) {
    for (const dy of [0, h]) {
      for (const dx of [-r, r]) {
        out.push([x + dx, y + dy, z + dz]);
      }
    }
  }
  return out;
}

/**
 * Generates the 8 corners of a rotated set block bounding box in consistent bit ordering (x, y, z).
 *
 * @param {{ position: Vec3, size: Vec3, rotationY: number }} block
 * @returns {Vec3[]}
 */
function blockBoundsCorners(block) {
  const [x, y, z] = block.position;
  const [w, h, d] = block.size;
  const hw = w * 0.5;
  const hd = d * 0.5;
  const rot = block.rotationY * DEG;
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  /** @type {Vec3[]} */
  const out = [];
  for (const lz of [-hd, hd]) {
    for (const ly of [0, h]) {
      for (const lx of [-hw, hw]) {
        const wx = x + lx * cos + lz * sin;
        const wz = z - lx * sin + lz * cos;
        out.push([wx, y + ly, wz]);
      }
    }
  }
  return out;
}

/**
 * Generates the 8 corners of a prop's bounding box in consistent bit ordering (x, y, z).
 *
 * @param {{ position: Vec3, scale: Vec3 }} prop
 * @returns {Vec3[]}
 */
function propBoundsCorners(prop) {
  const [x, y, z] = prop.position;
  const r = Math.max(0.25, Math.max(prop.scale[0], prop.scale[1], prop.scale[2]) * 0.5);
  /** @type {Vec3[]} */
  const out = [];
  for (const dz of [-r, r]) {
    for (const dy of [0, r * 2]) {
      for (const dx of [-r, r]) {
        out.push([x + dx, y + dy, z + dz]);
      }
    }
  }
  return out;
}

/**
 * Exact 3D bounding-box visibility check against the camera frustum with near-plane edge clipping.
 *
 * @param {Vec3[]} corners
 * @param {ReturnType<typeof computeCameraBasis>} basis
 * @returns {boolean}
 */
function isBoxInFrustum(corners, basis) {
  const camPts = corners.map((pt) => {
    const rel = sub(pt, basis.position);
    return /** @type {Vec3} */ ([
      dot(rel, basis.right),
      dot(rel, basis.up),
      dot(rel, basis.forward),
    ]);
  });

  if (camPts.every((p) => p[2] <= NEAR_EPS)) return false;

  /** @type {Vec3[]} */
  const clipped = [];
  for (const p of camPts) {
    if (p[2] > NEAR_EPS) clipped.push(p);
  }
  for (const [i, j] of BOX_EDGES) {
    const a = camPts[i];
    const b = camPts[j];
    const aIn = a[2] > NEAR_EPS;
    const bIn = b[2] > NEAR_EPS;
    if (aIn !== bIn) {
      const t = (NEAR_EPS - a[2]) / (b[2] - a[2]);
      clipped.push([
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t,
        NEAR_EPS,
      ]);
    }
  }

  const tanH = Math.tan(basis.fov.hFovRad / 2);
  const tanV = Math.tan(basis.fov.vFovRad / 2);
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of clipped) {
    const nx = p[0] / (p[2] * tanH);
    const ny = p[1] / (p[2] * tanV);
    if (nx < minX) minX = nx;
    if (nx > maxX) maxX = nx;
    if (ny < minY) minY = ny;
    if (ny > maxY) maxY = ny;
  }
  return maxX >= -1 && minX <= 1 && maxY >= -1 && minY <= 1;
}

/**
 * Computes one shared depth map range `{ near, far }` in meters across both
 * `startCamera` and `endCamera` (sampling intermediate points along orbit arcs),
 * excluding `backdrop` blocks and the outer floor.
 *
 * @param {SceneSpec} sceneInput
 * @returns {{ near: number, far: number, mode: "explicit" | "auto", curve: "radial-smoothstep-srgb" }}
 */
export function computeDepthRange(sceneInput) {
  const scene = normalizeScene(sceneInput);
  if (scene.depthRange) {
    return {
      near: round(scene.depthRange.near),
      far: round(scene.depthRange.far),
      mode: "explicit",
      curve: "radial-smoothstep-srgb",
    };
  }

  /** @type {Vec3[]} */
  const points = [];

  for (const actor of scene.actors) {
    const [x, y, z] = actor.position;
    const h = actor.height;
    const r = 0.25;
    for (const dx of [-r, r]) {
      for (const dy of [0, h * 0.5, h]) {
        for (const dz of [-r, r]) {
          points.push([x + dx, y + dy, z + dz]);
        }
      }
    }
  }

  for (const block of scene.setBlocks) {
    if (block.kind === "backdrop") continue;
    points.push(...blockBoundsCorners(block));
  }

  for (const prop of scene.props) {
    points.push(...propBoundsCorners(prop));
  }

  /** @type {CameraSpec[]} */
  let cameras;
  if (scene.endCamera?.path === "orbit") {
    const sweepDeg = computeOrbitSweepDeg(scene.camera, scene.endCamera);
    const steps = Math.max(4, Math.ceil(Math.abs(sweepDeg) / 30));
    cameras = [];
    for (let i = 0; i <= steps; i++) {
      cameras.push(sampleCameraAt(scene, i / steps));
    }
  } else {
    cameras = scene.endCamera ? [scene.camera, scene.endCamera] : [scene.camera];
  }

  if (points.length === 0) {
    let minTarget = Infinity;
    let maxTarget = 0;
    for (const cam of cameras) {
      const d = len(sub(cam.target, cam.position));
      if (d < minTarget) minTarget = d;
      if (d > maxTarget) maxTarget = d;
    }
    const near = Math.max(0.25, minTarget * 0.4);
    const far = Math.max(near + 1.0, maxTarget * 1.8);
    return {
      near: round(near),
      far: round(far),
      mode: "auto",
      curve: "radial-smoothstep-srgb",
    };
  }

  let minD = Infinity;
  let maxD = 0;
  for (const cam of cameras) {
    for (const pt of points) {
      const d = len(sub(pt, cam.position));
      if (d < minD) minD = d;
      if (d > maxD) maxD = d;
    }
  }

  const pad = Math.max(0.5, (maxD - minD) * 0.15);
  const near = Math.max(0.2, minD - pad);
  const far = Math.max(near + 1.0, maxD + pad);

  return {
    near: round(near),
    far: round(far),
    mode: "auto",
    curve: "radial-smoothstep-srgb",
  };
}

/**
 * Classifies a depth value relative to primary distance `dPrimary`.
 *
 * @param {number} distance
 * @param {number} dPrimary
 * @returns {"foreground" | "midground" | "background"}
 */
function classifyDepthBucket(distance, dPrimary) {
  if (distance < 0.7 * dPrimary) return "foreground";
  if (distance > 1.35 * dPrimary) return "background";
  return "midground";
}

/**
 * Projects a world point onto camera screen bands using `|ndcX| <= 0.15` for `screen-center`.
 *
 * @param {Vec3} point
 * @param {ReturnType<typeof computeCameraBasis>} basis
 */
function projectToScreen(point, basis) {
  const rel = sub(point, basis.position);
  const depth = dot(rel, basis.forward);
  const distance = len(rel);

  if (depth <= 1e-4) {
    return {
      distance: round(distance),
      depth: round(depth),
      ndcX: 0,
      ndcY: 0,
      horizontal: /** @type {const} */ ("behind-camera"),
      inFrame: false,
    };
  }

  const halfWidth = depth * Math.tan(basis.fov.hFovRad / 2);
  const halfHeight = depth * Math.tan(basis.fov.vFovRad / 2);
  const ndcX = dot(rel, basis.right) / halfWidth;
  const ndcY = dot(rel, basis.up) / halfHeight;

  /** @type {"behind-camera" | "off-screen-left" | "screen-left" | "screen-center" | "screen-right" | "off-screen-right"} */
  let horizontal;
  if (ndcX < -1) horizontal = "off-screen-left";
  else if (ndcX < -CENTER_BAND_NDC_X) horizontal = "screen-left";
  else if (ndcX <= CENTER_BAND_NDC_X) horizontal = "screen-center";
  else if (ndcX <= 1) horizontal = "screen-right";
  else horizontal = "off-screen-right";

  return {
    distance: round(distance),
    depth: round(depth),
    ndcX: round(ndcX),
    ndcY: round(ndcY),
    horizontal,
    inFrame: Math.abs(ndcX) <= 1 && Math.abs(ndcY) <= 1,
  };
}

/**
 * Describes an actor facing/gaze direction relative to the camera viewer basis.
 *
 * @param {number} azimuthDeg
 * @param {ReturnType<typeof computeCameraBasis>} basis
 */
function describeRelativeDirection(azimuthDeg, basis) {
  const vec = azimuthToVector(azimuthDeg);
  const rightDot = dot(vec, basis.right);
  const fwdDot = dot(vec, basis.forward);
  // Negative fwdDot means pointing back toward the camera eye.
  const towardCam = -fwdDot;

  if (towardCam >= 0.78) return "toward-camera";
  if (towardCam <= -0.78) return "away-from-camera";
  if (Math.abs(rightDot) >= 0.78) return rightDot > 0 ? "camera-right" : "camera-left";
  if (towardCam > 0) return rightDot > 0 ? "three-quarter-camera-right" : "three-quarter-camera-left";
  return rightDot > 0 ? "rear-three-quarter-right" : "rear-three-quarter-left";
}

/**
 * @param {number} kelvin
 * @returns {string}
 */
function kelvinTone(kelvin) {
  if (kelvin <= 3000) return "warm amber";
  if (kelvin <= 4200) return "warm tungsten";
  if (kelvin <= 5200) return "balanced neutral";
  if (kelvin <= 6400) return "daylight cool";
  return "crisp cool blue";
}

/**
 * @param {number} lensMm
 * @returns {string}
 */
function lensCharacter(lensMm) {
  if (lensMm <= 24) return "ultra-wide";
  if (lensMm <= 38) return "wide";
  if (lensMm <= 60) return "standard";
  if (lensMm <= 105) return "telephoto portrait";
  return "long telephoto";
}

/**
 * @param {ReturnType<typeof computeCameraBasis>} basis
 * @returns {string}
 */
function cameraAngleLabel(basis) {
  if (basis.pitchDeg <= -75) return "overhead top-down";
  if (basis.pitchDeg <= -20) return "high-angle";
  if (basis.pitchDeg >= 75) return "straight-up nadir";
  if (basis.pitchDeg >= 15) return "low-angle";
  return "eye-level";
}

/**
 * Detects camera move from `startBasis` to `endBasis` (supporting explicit circular orbit paths).
 *
 * @param {ReturnType<typeof normalizeScene>} scene
 * @param {ReturnType<typeof computeCameraBasis>} startBasis
 * @param {ReturnType<typeof computeCameraBasis> | null} endBasis
 * @param {string | null} startShotCode
 * @param {string | null} endShotCode
 */
function detectCameraMove(scene, startBasis, endBasis, startShotCode, endShotCode) {
  if (!endBasis || !scene.endCamera) {
    return {
      isMoving: false,
      path: "static",
      type: "static",
      types: ["static"],
      description: "locked-off static camera",
      displacementM: 0,
      dollyM: 0,
      truckM: 0,
      craneM: 0,
      panDeg: 0,
      tiltDeg: 0,
      rollDeltaDeg: 0,
      zoomDeltaMm: 0,
    };
  }

  const delta = sub(endBasis.position, startBasis.position);
  const displacementM = len(delta);
  const dollyM = dot(delta, startBasis.forward);
  const truckM = dot(delta, startBasis.right);
  const craneM = delta[1];

  const tiltDeg = endBasis.pitchDeg - startBasis.pitchDeg;
  const rollDeltaDeg = endBasis.rollDeg - startBasis.rollDeg;
  const zoomDeltaMm = endBasis.fov.hFovDeg === startBasis.fov.hFovDeg
    ? 0
    : endBasis.fov.hFovDeg < startBasis.fov.hFovDeg
      ? Math.abs(endBasis.fov.hFovDeg - startBasis.fov.hFovDeg)
      : -Math.abs(endBasis.fov.hFovDeg - startBasis.fov.hFovDeg);

  if (scene.endCamera.path === "orbit") {
    const sweepDeg = computeOrbitSweepDeg(scene.camera, scene.endCamera);
    const r0 = Math.hypot(
      scene.camera.position[0] - scene.camera.target[0],
      scene.camera.position[2] - scene.camera.target[2],
    );
    const r1 = Math.hypot(
      scene.endCamera.position[0] - scene.endCamera.target[0],
      scene.endCamera.position[2] - scene.endCamera.target[2],
    );
    const radiusDelta = r1 - r0;
    const arcLength = Math.abs((sweepDeg * DEG) * ((r0 + r1) * 0.5));

    /** @type {string[]} */
    const types = [];
    /** @type {string[]} */
    const proseParts = [];

    if (Math.abs(sweepDeg) > 0.5) {
      const dir = sweepDeg > 0 ? "right" : "left";
      types.push(sweepDeg > 0 ? "orbit-right" : "orbit-left");
      proseParts.push(`${Math.abs(round(sweepDeg, 1))} degree orbit ${dir}`);
    }
    if (radiusDelta < -0.15) {
      types.push("dolly-in");
      proseParts.push("dolly in");
    } else if (radiusDelta > 0.15) {
      types.push("dolly-out");
      proseParts.push("dolly out");
    }
    if (craneM > 0.15) {
      types.push("crane-up");
      proseParts.push("crane up");
    } else if (craneM < -0.15) {
      types.push("crane-down");
      proseParts.push("crane down");
    }
    if (zoomDeltaMm > 2) {
      types.push("zoom-in");
      proseParts.push("zoom in");
    } else if (zoomDeltaMm < -2) {
      types.push("zoom-out");
      proseParts.push("zoom out");
    }
    if (Math.abs(rollDeltaDeg) > 2) {
      const rollType = rollDeltaDeg > 0 ? "roll-clockwise" : "roll-counterclockwise";
      types.push(rollType);
      proseParts.push(rollType.replaceAll("-", " "));
    }

    if (types.length === 0) {
      return {
        isMoving: false,
        path: "orbit",
        orbitDeg: round(sweepDeg, 2),
        type: "static",
        types: ["static"],
        description: "locked-off static camera",
        displacementM: round(displacementM),
        dollyM: round(dollyM),
        truckM: round(truckM),
        craneM: round(craneM),
        panDeg: 0,
        tiltDeg: round(tiltDeg, 2),
        rollDeltaDeg: round(rollDeltaDeg, 2),
        zoomDeltaMm: round(zoomDeltaMm, 2),
      };
    }

    const transition =
      startShotCode && endShotCode && startShotCode !== endShotCode
        ? ` from ${startShotCode} to ${endShotCode}`
        : "";

    return {
      isMoving: true,
      path: "orbit",
      orbitDeg: round(sweepDeg, 2),
      type: types[0],
      types,
      description: `${proseParts.join(" and ")}${transition}`,
      displacementM: round(Math.max(displacementM, arcLength)),
      dollyM: round(-radiusDelta),
      truckM: round(truckM),
      craneM: round(craneM),
      panDeg: round(-sweepDeg, 2),
      tiltDeg: round(tiltDeg, 2),
      rollDeltaDeg: round(rollDeltaDeg, 2),
      zoomDeltaMm: round(zoomDeltaMm, 2),
    };
  }

  // Signed horizontal yaw angle between start and end forward vectors around world +Y
  const sFwdXZ = normalize([startBasis.forward[0], 0, startBasis.forward[2]]);
  const eFwdXZ = normalize([endBasis.forward[0], 0, endBasis.forward[2]]);
  const panRad =
    startBasis.straightVertical || endBasis.straightVertical
      ? 0
      : Math.atan2(cross(sFwdXZ, eFwdXZ)[1], Math.max(-1, Math.min(1, dot(sFwdXZ, eFwdXZ))));
  // Cross(start, end).y > 0 means CCW from above (panning left); negate for intuitive camera-right positive.
  const panDeg = -panRad * RAD;

  // Orbit check: both cameras look near the same target with similar distance and lateral arc
  const targetDelta = len(sub(endBasis.target, startBasis.target));
  const startDist = len(sub(startBasis.target, startBasis.position));
  const endDist = len(sub(endBasis.target, endBasis.position));
  const radiusDiff = Math.abs(endDist - startDist);
  const isOrbit =
    targetDelta < 0.35 &&
    radiusDiff < Math.max(0.3, startDist * 0.12) &&
    Math.abs(truckM) > 0.35 &&
    Math.abs(panDeg) > 6;

  /** @type {string[]} */
  const types = [];
  if (isOrbit) {
    types.push(truckM > 0 ? "orbit-right" : "orbit-left");
  } else if (Math.abs(dollyM) > 0.2 && Math.abs(zoomDeltaMm) > 2 && Math.sign(dollyM) !== Math.sign(zoomDeltaMm)) {
    types.push("dolly-zoom");
  } else {
    if (dollyM > 0.15) types.push("dolly-in");
    else if (dollyM < -0.15) types.push("dolly-out");

    if (truckM > 0.15) types.push("truck-right");
    else if (truckM < -0.15) types.push("truck-left");

    if (craneM > 0.15) types.push("crane-up");
    else if (craneM < -0.15) types.push("crane-down");

    if (panDeg > 4) types.push("pan-right");
    else if (panDeg < -4) types.push("pan-left");

    if (tiltDeg > 4) types.push("tilt-up");
    else if (tiltDeg < -4) types.push("tilt-down");

    if (zoomDeltaMm > 2) types.push("zoom-in");
    else if (zoomDeltaMm < -2) types.push("zoom-out");
  }

  if (Math.abs(rollDeltaDeg) > 2) {
    types.push(rollDeltaDeg > 0 ? "roll-clockwise" : "roll-counterclockwise");
  }

  if (types.length === 0) {
    return {
      isMoving: false,
      path: "linear",
      type: "static",
      types: ["static"],
      description: "locked-off static camera",
      displacementM: round(displacementM),
      dollyM: round(dollyM),
      truckM: round(truckM),
      craneM: round(craneM),
      panDeg: round(panDeg, 2),
      tiltDeg: round(tiltDeg, 2),
      rollDeltaDeg: round(rollDeltaDeg, 2),
      zoomDeltaMm: round(zoomDeltaMm, 2),
    };
  }

  const label = types.join(" and ").replaceAll("-", " ");
  const transition =
    startShotCode && endShotCode && startShotCode !== endShotCode
      ? ` from ${startShotCode} to ${endShotCode}`
      : "";

  return {
    isMoving: true,
    path: "linear",
    type: types[0],
    types,
    description: `${label}${transition}`,
    displacementM: round(displacementM),
    dollyM: round(dollyM),
    truckM: round(truckM),
    craneM: round(craneM),
    panDeg: round(panDeg, 2),
    tiltDeg: round(tiltDeg, 2),
    rollDeltaDeg: round(rollDeltaDeg, 2),
    zoomDeltaMm: round(zoomDeltaMm, 2),
  };
}

/**
 * Humanizes a screen-band token for visible-in-frame prose.
 *
 * @param {string} screenPosition
 * @returns {string}
 */
function visibleScreenLabel(screenPosition) {
  if (screenPosition === "off-screen-left") return "far screen left";
  if (screenPosition === "off-screen-right") return "far screen right";
  if (screenPosition === "behind-camera") return "screen center";
  return humanDir(screenPosition);
}

/**
 * Humanizes a direction token for prose.
 *
 * @param {string} dir
 * @returns {string}
 */
function humanDir(dir) {
  return dir.replaceAll("-", " ");
}

/**
 * Compiles a validated MasterStage scene into deterministic structured geometry metadata
 * and MasterGrade 6-block (or 7-block video) `mastergradeMarkdown` with separate `not[]`.
 *
 * @param {SceneSpec} sceneInput
 * @param {{
 *   characters?: Record<string, { name?: string, description?: string, wardrobe?: string }>,
 *   mode?: "photo" | "video"
 * }} [options]
 */
export function compilePrompt(sceneInput, options = {}) {
  const scene = normalizeScene(sceneInput);
  const mode = options.mode ?? scene.mastergrade.mode ?? "photo";
  const characters = options.characters ?? {};

  const startBasis = computeCameraBasis(scene.camera, scene.aspect);
  const endBasis = scene.endCamera ? computeCameraBasis(scene.endCamera, scene.aspect) : null;
  const depthRange = computeDepthRange(scene);

  const primaryActorSpec = scene.primaryActor
    ? scene.actors.find((a) => a.id === scene.primaryActor) ?? scene.actors[0] ?? null
    : scene.actors[0] ?? null;

  /**
   * Computes primary midpoint using full standing height even for seated actors.
   * @param {typeof scene.actors[number]} actor
   * @returns {Vec3}
   */
  const actorMidpoint = (actor) => [
    actor.position[0],
    actor.position[1] + actor.height * 0.5,
    actor.position[2],
  ];

  const startPrimaryMid = primaryActorSpec ? actorMidpoint(primaryActorSpec) : null;
  const startDPrimary = startPrimaryMid
    ? len(sub(startPrimaryMid, startBasis.position))
    : len(sub(startBasis.target, startBasis.position));

  const startShotSize = primaryActorSpec && startPrimaryMid
    ? classifyShotSize(
        primaryActorSpec.height,
        Math.max(1e-4, dot(sub(startPrimaryMid, startBasis.position), startBasis.forward)),
        startBasis.fov.vFovRad,
      )
    : null;

  const endPrimaryMid = primaryActorSpec ? actorMidpoint(primaryActorSpec) : null;
  const endShotSize = endBasis && primaryActorSpec && endPrimaryMid
    ? classifyShotSize(
        primaryActorSpec.height,
        Math.max(1e-4, dot(sub(endPrimaryMid, endBasis.position), endBasis.forward)),
        endBasis.fov.vFovRad,
      )
    : null;

  const actors = scene.actors.map((actor) => {
    const mid = actorMidpoint(actor);
    const proj = projectToScreen(mid, startBasis);
    const inFrame = isBoxInFrustum(actorBoundsCorners(actor), startBasis);
    const depthBucket = classifyDepthBucket(proj.distance, startDPrimary);
    const facingDirection = describeRelativeDirection(actor.facing, startBasis);
    const gazeDirection = describeRelativeDirection(actor.facing + actor.headYaw, startBasis);
    const charMeta = actor.characterRef ? characters[actor.characterRef] : undefined;
    const displayName = charMeta?.name ?? actor.label;
    return {
      id: actor.id,
      displayName,
      ...(actor.characterRef !== undefined ? { characterRef: actor.characterRef } : {}),
      ...(charMeta?.description ? { characterDescription: charMeta.description } : {}),
      ...(charMeta?.wardrobe ? { characterWardrobe: charMeta.wardrobe } : {}),
      isPrimary: primaryActorSpec ? actor.id === primaryActorSpec.id : false,
      pose: actor.pose,
      standingHeightM: round(actor.height),
      positionM: roundVec3(actor.position),
      facingDeg: round(actor.facing, 2),
      headYawDeg: round(actor.headYaw, 2),
      facingDirection,
      gazeDirection,
      depthBucket,
      screenPosition: proj.horizontal,
      distanceM: proj.distance,
      depthM: proj.depth,
      ndcX: proj.ndcX,
      ndcY: proj.ndcY,
      inFrame,
      maskColor: actor.color,
    };
  });

  const setBlocks = scene.setBlocks
    .filter((b) => b.kind !== "backdrop")
    .map((block) => {
      const mid = /** @type {Vec3} */ ([block.position[0], block.position[1] + block.size[1] * 0.5, block.position[2]]);
      const proj = projectToScreen(mid, startBasis);
      const inFrame = isBoxInFrustum(blockBoundsCorners(block), startBasis);
      return {
        id: block.id,
        label: block.label,
        kind: block.kind,
        positionM: roundVec3(block.position),
        depthBucket: classifyDepthBucket(proj.distance, startDPrimary),
        screenPosition: proj.horizontal,
        distanceM: proj.distance,
        inFrame,
        maskColor: block.maskColor,
      };
    });

  const props = scene.props.map((prop) => {
    const mid = /** @type {Vec3} */ ([prop.position[0], prop.position[1] + prop.scale[1] * 0.5, prop.position[2]]);
    const proj = projectToScreen(mid, startBasis);
    const inFrame = isBoxInFrustum(propBoundsCorners(prop), startBasis);
    return {
      id: prop.id,
      label: prop.label,
      src: prop.src,
      positionM: roundVec3(prop.position),
      depthBucket: classifyDepthBucket(proj.distance, startDPrimary),
      screenPosition: proj.horizontal,
      distanceM: proj.distance,
      inFrame,
      maskColor: prop.maskColor,
    };
  });

  const lights = scene.lights.map((light) => {
    const dirVec = lightDirectionVector(light.azimuth, light.elevation);
    const rightDot = dot(dirVec, startBasis.right);
    const fwdDot = dot(dirVec, startBasis.forward);
    /** @type {string} */
    let side;
    if (Math.abs(rightDot) < 0.25) {
      side = fwdDot >= 0 ? "frontal-axis" : "backlight-axis";
    } else if (fwdDot > 0.35) {
      side = rightDot > 0 ? "rear camera-right" : "rear camera-left";
    } else if (fwdDot < -0.35) {
      side = rightDot > 0 ? "front camera-right" : "front camera-left";
    } else {
      side = rightDot > 0 ? "camera-right" : "camera-left";
    }
    const elevLabel =
      light.elevation >= 65
        ? "overhead"
        : light.elevation >= 25
          ? "high-angle"
          : light.elevation >= 8
            ? "mid-elevation"
            : light.elevation >= -5
              ? "low-angle"
              : "under-lit";
    return {
      id: light.id,
      role: light.role,
      azimuthDeg: round(light.azimuth, 2),
      elevationDeg: round(light.elevation, 2),
      direction: side,
      elevationLabel: elevLabel,
      kelvin: light.kelvin,
      tone: kelvinTone(light.kelvin),
      intensity: round(light.intensity, 2),
      castShadow: light.castShadow,
    };
  });

  const cameraMove = detectCameraMove(
    scene,
    startBasis,
    endBasis,
    startShotSize?.code ?? null,
    endShotSize?.code ?? null,
  );

  const visibleActors = actors.filter((a) => a.inFrame);
  const visibleBlocks = setBlocks.filter((b) => b.inFrame);
  const visibleProps = props.filter((p) => p.inFrame);

  const angleLabel = cameraAngleLabel(startBasis);
  const lensDesc = `${scene.camera.lensMm}mm ${lensCharacter(scene.camera.lensMm)}`;
  const dutchPhrase =
    Math.abs(startBasis.rollDeg) >= 2
      ? `, ${Math.abs(round(startBasis.rollDeg, 1))} degree dutch tilt ${startBasis.rollDeg > 0 ? "right" : "left"}`
      : "";

  // Build strictly positive-only MasterGrade blocks (zero negation cues).
  const subjectLines =
    visibleActors.length > 0
      ? visibleActors.map((a) => {
          const desc = a.characterDescription ? ` (${a.characterDescription})` : "";
          const wardrobe = a.characterWardrobe ? `, wearing ${a.characterWardrobe}` : "";
          const gazePart =
            a.gazeDirection !== a.facingDirection
              ? `, head turned ${humanDir(a.gazeDirection)}`
              : "";
          return `${a.displayName}${desc}${wardrobe}, ${a.pose} pose, facing ${humanDir(a.facingDirection)}${gazePart}`;
        })
      : ["Unoccupied staged environment blockout"];
  const subjectBlock = `${subjectLines.join("; ")}.`;

  const blockingParts = [
    ...visibleActors.map((a) => `${a.displayName} in ${a.depthBucket} ${visibleScreenLabel(a.screenPosition)}`),
    ...visibleBlocks.map((b) => `${b.label} (${b.kind}) in ${b.depthBucket} ${visibleScreenLabel(b.screenPosition)}`),
    ...visibleProps.map((p) => `${p.label} prop in ${p.depthBucket} ${visibleScreenLabel(p.screenPosition)}`),
  ];
  const framingPrefix = startShotSize
    ? `${startShotSize.code} (${startShotSize.label}), ${angleLabel} framing`
    : `${angleLabel} architectural framing`;
  const compositionBlock =
    blockingParts.length > 0
      ? `${framingPrefix}${dutchPhrase}. ${blockingParts.join("; ")}.`
      : `${framingPrefix}${dutchPhrase}.`;

  const lightingBlock =
    lights.length > 0
      ? `${lights
          .map((l) => {
            const shadowTxt = l.castShadow ? " with defined cast shadows" : " with soft open wrap";
            return `${l.tone} ${l.elevationLabel} ${l.role} light (${l.kelvin}K) from ${l.direction}${shadowTxt}`;
          })
          .join("; ")}.`
      : "Soft neutral ambient studio illumination.";

  const styleBlock = "Clean 3D pre-visualization blockout ready for MasterGrade visual styling.";

  const cameraParts = [`${lensDesc} lens`, `${scene.aspect} frame`, angleLabel];
  if (Math.abs(startBasis.rollDeg) >= 2) {
    cameraParts.push(`${Math.abs(round(startBasis.rollDeg, 1))} degree dutch tilt`);
  }
  if (cameraMove.isMoving) {
    cameraParts.push(cameraMove.description);
  } else {
    cameraParts.push("locked-off static camera");
  }
  const cameraBlock = `${cameraParts.join(", ")}.`;

  const physicsBlock = cameraMove.isMoving
    ? `Smooth controlled ${cameraMove.description} across ${scene.durationSec} seconds with grounded physical weight and natural subject balance.`
    : "Locked-off static framing with grounded physical posture and held blocking positions.";

  const blocks = [
    `## Subject:\n${subjectBlock}`,
    `## Composition:\n${compositionBlock}`,
    `## Lighting / Atmosphere:\n${lightingBlock}`,
    `## Style:\n${styleBlock}`,
    `## Camera:\n${cameraBlock}`,
    `## Physics / Dynamics:\n${physicsBlock}`,
  ];
  if (mode === "video") {
    blocks.push("## Audio:\nAmbient room tone matching the staged space.");
  }
  const mastergradeMarkdown = blocks.join("\n\n");

  const summaryParts = [];
  if (startShotSize) summaryParts.push(`${startShotSize.code} ${angleLabel} ${lensDesc}`);
  else summaryParts.push(`${angleLabel} ${lensDesc}`);
  if (cameraMove.isMoving) summaryParts.push(cameraMove.description);
  if (visibleActors.length > 0) {
    summaryParts.push(
      visibleActors.map((a) => `${a.displayName} ${a.depthBucket} ${visibleScreenLabel(a.screenPosition)}`).join(", "),
    );
  }
  const summary = summaryParts.join(" — ");

  return {
    schemaVersion: SCHEMA_VERSION,
    shotId: scene.id,
    title: scene.title,
    mode,
    conventions: {
      worldSpace: "right-handed Y-up meters (+X right, +Y up, +Z toward viewer)",
      azimuth: "0 deg = +Z, positive CCW viewed from +Y; light azimuth points toward light",
      screenCenterBandNdcX: CENTER_BAND_NDC_X,
      lensFit: "36mm longer frame dimension",
      depthPolarity: "near=255 white, far=0 black",
      depthCurve: depthRange.curve,
    },
    aspect: scene.aspect,
    resolution: scene.resolution,
    fps: scene.fps,
    durationSec: scene.durationSec,
    primaryActorId: primaryActorSpec?.id ?? null,
    primaryDistanceM: round(startDPrimary),
    shotSize: startShotSize,
    endShotSize,
    camera: {
      positionM: roundVec3(startBasis.position),
      targetM: roundVec3(startBasis.target),
      lensMm: scene.camera.lensMm,
      lensCharacter: lensCharacter(scene.camera.lensMm),
      hFovDeg: round(startBasis.fov.hFovDeg, 2),
      vFovDeg: round(startBasis.fov.vFovDeg, 2),
      pitchDeg: round(startBasis.pitchDeg, 2),
      rollDeg: round(startBasis.rollDeg, 2),
      angle: angleLabel,
      straightVerticalFallback: startBasis.straightVertical,
    },
    endCamera: endBasis
      ? {
          positionM: roundVec3(endBasis.position),
          targetM: roundVec3(endBasis.target),
          lensMm: scene.endCamera?.lensMm ?? scene.camera.lensMm,
          hFovDeg: round(endBasis.fov.hFovDeg, 2),
          vFovDeg: round(endBasis.fov.vFovDeg, 2),
          pitchDeg: round(endBasis.pitchDeg, 2),
          rollDeg: round(endBasis.rollDeg, 2),
          angle: cameraAngleLabel(endBasis),
          straightVerticalFallback: endBasis.straightVertical,
          path: scene.endCamera?.path ?? "linear",
          ...(scene.endCamera?.orbitDeg !== undefined ? { orbitDeg: round(scene.endCamera.orbitDeg, 2) } : {}),
        }
      : null,
    cameraMove,
    depthRange,
    actors,
    setBlocks,
    props,
    lights,
    summary,
    sections: {
      subject: subjectBlock,
      composition: compositionBlock,
      lighting: lightingBlock,
      style: styleBlock,
      camera: cameraBlock,
      physics: physicsBlock,
      ...(mode === "video" ? { audio: "Ambient room tone matching the staged space." } : {}),
    },
    mastergradeMarkdown,
    not: [...scene.not],
  };
}
