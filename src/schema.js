/**
 * @fileoverview MasterStage `scene.json` schema, coordinate conventions, validation,
 * normalization, lens math, Kelvin color conversion, and built-in shot presets.
 *
 * This module is intentionally 100% browser-safe plain ESM JavaScript with JSDoc
 * types: zero TypeScript syntax, zero build step, and zero Node/Framefields imports.
 */

export const SCHEMA_VERSION = "1.0";

/**
 * Confirmed coordinate, camera, shot-size, depth-bucket, and depth-map conventions
 * shared by MasterStage CLI, headless Framefields renderer, and browser blocking pad.
 */
export const CONVENTIONS = Object.freeze({
  schemaVersion: SCHEMA_VERSION,
  worldSpace: Object.freeze({
    handedness: "right-handed",
    upAxis: "+Y",
    axes: "+X right, +Y up, +Z toward viewer",
    units: "meters",
    framefieldsBridge:
      "Framefields internal 3D space is Y-down in pixels (100 px = 1 m); scene-builder.ts converts scene (x, y, z) -> Framefields (100*x, -100*y, -100*z).",
  }),
  azimuthAndFacing: Object.freeze({
    zeroDeg: "+Z",
    positiveRotation: "counter-clockwise viewed from above (+Y)",
    cardinals: "0° = +Z, 90° = +X, 180° = -Z, 270° / -90° = -X",
    lightDirection: "Light azimuth points toward the light source from the scene.",
    lightElevation: "0° = horizon, +90° = overhead (+Y), -90° = straight below (-Y).",
  }),
  screenDirections: Object.freeze({
    frame: "camera/viewer-relative, projected onto right = normalize(cross(forward, worldUp))",
    centerBandNdcX: 0.15,
    degenerateFallback:
      "When |dot(forward, [0,1,0])| > 0.999, use upRef = [0,0,-1] for straight-down and [0,0,1] for straight-up so cross(forward, upRef) remains unit length.",
  }),
  lensFit: Object.freeze({
    sensorLongEdgeMm: 36,
    rule: "Fit longer frame dimension to 36mm (hFov for 16:9, 2.39:1, 1:1; vFov for 9:16) and derive the other axis from exact aspect ratio.",
    squareNote: "1:1 uses a 36 x 36 mm virtual gate convention.",
  }),
  shotSizeCutoffs: Object.freeze({
    metric: "standingHeight / (2 * depthAlongForward * tan(vFov / 2)) * 100",
    note: "Measured from full unclipped standing height even for seated actors; omitted when no actors exist.",
    EWS: "< 30%",
    WS: "30% to < 100%",
    MS: "100% to < 270%",
    MCU: "270% to < 420%",
    CU: "420% to < 750%",
    ECU: ">= 750%",
  }),
  depthBuckets: Object.freeze({
    reference: "Primary actor distance D_primary from camera (falls back to camera-to-target distance when no actors exist).",
    foreground: "< 0.70 * D_primary",
    midground: "0.70 * D_primary to 1.35 * D_primary",
    background: "> 1.35 * D_primary",
  }),
  depthMap: Object.freeze({
    polarity: "near = white (255), far = black (0) (ControlNet Depth convention)",
    autoRange:
      "When depthRange is omitted, compute one shared range across startCamera and endCamera excluding backdrop and outer floor.",
    curve: "radial-smoothstep-srgb",
    curveNote:
      "Framefields public fog applies smoothstep(start, end, radialEuclideanDistance) blended to black and sRGB-encoded.",
  }),
});

/** @type {Readonly<Record<string, number>>} */
export const ASPECT_RATIOS = Object.freeze({
  "16:9": 16 / 9,
  "9:16": 9 / 16,
  "2.39:1": 2.39,
  "1:1": 1,
});

/** @type {Readonly<Record<string, { width: number, height: number }>>} */
export const DEFAULT_RESOLUTIONS = Object.freeze({
  "16:9": Object.freeze({ width: 1280, height: 720 }),
  "9:16": Object.freeze({ width: 720, height: 1280 }),
  "2.39:1": Object.freeze({ width: 1280, height: 536 }),
  "1:1": Object.freeze({ width: 1024, height: 1024 }),
});

/** @type {readonly string[]} */
export const ACTOR_POSES = Object.freeze([
  "standing",
  "walking",
  "sitting",
  "pointing",
  "over-the-shoulder",
]);

/** @type {readonly string[]} */
export const SET_BLOCK_KINDS = Object.freeze([
  "wall",
  "doorway",
  "table",
  "chair",
  "vehicle",
  "stairs",
  "box",
  "cylinder",
  "backdrop",
]);

/** @type {readonly string[]} */
export const LIGHT_ROLES = Object.freeze([
  "key",
  "fill",
  "rim",
  "sun",
  "practical",
]);

/** @type {readonly string[]} */
export const CAMERA_PATHS = Object.freeze([
  "linear",
  "orbit",
]);

/** High-contrast semantic ID colors for actors (shared between mask.png and 2D blocking pad). */
export const ACTOR_SEMANTIC_PALETTE = Object.freeze([
  "#ff3b5c",
  "#00d4ff",
  "#caf300",
  "#ff9f1c",
  "#b36bff",
  "#2ee6a6",
  "#ff5ec4",
  "#ffe047",
]);

/** Distinct semantic ID colors for set blocks and props. */
export const BLOCK_SEMANTIC_PALETTE = Object.freeze([
  "#3b82f6",
  "#14b8a6",
  "#f59e0b",
  "#a855f7",
  "#ef4444",
  "#22c55e",
  "#eab308",
  "#6366f1",
]);

/** @type {Readonly<Record<string, [number, number, number]>>} */
export const DEFAULT_BLOCK_SIZES = Object.freeze({
  wall: [4.0, 2.8, 0.2],
  doorway: [3.2, 2.8, 0.25],
  table: [1.4, 0.75, 0.85],
  chair: [0.5, 0.9, 0.5],
  vehicle: [1.9, 1.45, 4.2],
  stairs: [1.6, 1.8, 2.4],
  box: [1.0, 1.0, 1.0],
  cylinder: [0.6, 1.2, 0.6],
  backdrop: [12.0, 6.0, 0.1],
});

/**
 * @typedef {"16:9" | "9:16" | "2.39:1" | "1:1"} AspectRatioKey
 * @typedef {"standing" | "walking" | "sitting" | "pointing" | "over-the-shoulder"} ActorPose
 * @typedef {"wall" | "doorway" | "table" | "chair" | "vehicle" | "stairs" | "box" | "cylinder" | "backdrop"} SetBlockKind
 * @typedef {"key" | "fill" | "rim" | "sun" | "practical"} LightRole
 * @typedef {[number, number, number]} Vec3
 *
 * @typedef {Object} CameraSpec
 * @property {Vec3} position
 * @property {Vec3} target
 * @property {number} lensMm
 * @property {number} [roll]
 *
 * @typedef {"linear" | "orbit"} CameraPathMode
 *
 * @typedef {Object} EndCameraSpec
 * @property {Vec3} [position]
 * @property {Vec3} [target]
 * @property {number} [lensMm]
 * @property {number} [roll]
 * @property {CameraPathMode} [path]
 * @property {number} [orbitDeg]
 *
 * @typedef {Object} ActorSpec
 * @property {string} id
 * @property {string} [label]
 * @property {string} [characterRef]
 * @property {Vec3} position
 * @property {number} [height]
 * @property {number} [facing]
 * @property {number} [headYaw]
 * @property {ActorPose} [pose]
 * @property {string} [color]
 *
 * @typedef {Object} SetBlockSpec
 * @property {string} id
 * @property {string} [label]
 * @property {SetBlockKind} kind
 * @property {Vec3} position
 * @property {Vec3} [size]
 * @property {number} [rotationY]
 * @property {string} [color]
 * @property {string} [maskColor]
 *
 * @typedef {Object} PropSpec
 * @property {string} id
 * @property {string} [label]
 * @property {string} src
 * @property {Vec3} position
 * @property {number | Vec3} [scale]
 * @property {number} [rotationY]
 * @property {Vec3} [rotation]
 * @property {string} [maskColor]
 *
 * @typedef {Object} LightSpec
 * @property {string} id
 * @property {LightRole} role
 * @property {number} azimuth
 * @property {number} elevation
 * @property {number} [kelvin]
 * @property {number} [intensity]
 * @property {boolean} [castShadow]
 *
 * @typedef {Object} EnvironmentSpec
 * @property {boolean} [floor]
 * @property {boolean} [floorGrid]
 * @property {number} [floorSize]
 * @property {boolean} [backdrop]
 * @property {string} [skyTop]
 * @property {string} [skyHorizon]
 * @property {string} [skyBottom]
 * @property {number} [ambientIntensity]
 *
 * @typedef {Object} MasterGradeMeta
 * @property {string} [projectRoot]
 * @property {string} [shotId]
 * @property {"photo" | "video"} [mode]
 *
 * @typedef {Object} SceneSpec
 * @property {string} [schemaVersion]
 * @property {string} [id]
 * @property {string} [title]
 * @property {string} [description]
 * @property {AspectRatioKey} [aspect]
 * @property {{ width: number, height: number }} [resolution]
 * @property {number} [fps]
 * @property {number} [durationSec]
 * @property {CameraSpec} camera
 * @property {EndCameraSpec | null} [endCamera]
 * @property {{ near: number, far: number } | null} [depthRange]
 * @property {string | null} [primaryActor]
 * @property {ActorSpec[]} [actors]
 * @property {SetBlockSpec[]} [setBlocks]
 * @property {PropSpec[]} [props]
 * @property {LightSpec[]} [lights]
 * @property {EnvironmentSpec} [environment]
 * @property {MasterGradeMeta} [mastergrade]
 * @property {string[]} [not]
 *
 * @typedef {{ path: string, message: string }} ValidationIssue
 */

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

/**
 * Error thrown when a scene fails schema validation.
 */
export class SceneValidationError extends Error {
  /**
   * @param {ValidationIssue[]} errors
   * @param {string} [prefix]
   */
  constructor(errors, prefix = "Invalid scene.json") {
    const lines = errors.map((e) => `  - ${e.path}: ${e.message}`);
    super(`${prefix} (${errors.length} issue${errors.length === 1 ? "" : "s"}):\n${lines.join("\n")}`);
    this.name = "SceneValidationError";
    /** @type {ValidationIssue[]} */
    this.errors = errors;
  }
}

/**
 * @param {unknown} v
 * @returns {v is Record<string, any>}
 */
function isPlainObject(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * @param {unknown} v
 * @returns {v is number}
 */
function isFiniteNumber(v) {
  return typeof v === "number" && Number.isFinite(v);
}

/**
 * @param {unknown} v
 * @returns {v is Vec3}
 */
function isVec3(v) {
  return Array.isArray(v) && v.length === 3 && isFiniteNumber(v[0]) && isFiniteNumber(v[1]) && isFiniteNumber(v[2]);
}

/**
 * @param {Vec3} a
 * @param {Vec3} b
 * @returns {number}
 */
function dist3(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/**
 * Computes exact horizontal and vertical FOV using the confirmed 35mm longer-dimension
 * 36mm fit rule (`16:9`, `2.39:1`, `1:1` fit horizontally; `9:16` fits vertically).
 *
 * @param {number} lensMm
 * @param {AspectRatioKey | string} aspect
 * @returns {{ hFovDeg: number, vFovDeg: number, hFovRad: number, vFovRad: number, aspectRatio: number }}
 */
export function computeLensFov(lensMm, aspect = "16:9") {
  const aspectRatio = ASPECT_RATIOS[aspect] ?? ASPECT_RATIOS["16:9"];
  const longFovRad = 2 * Math.atan(36 / (2 * lensMm));
  const halfLongTan = Math.tan(longFovRad / 2);

  let hFovRad;
  let vFovRad;
  if (aspectRatio >= 1) {
    hFovRad = longFovRad;
    vFovRad = 2 * Math.atan(halfLongTan / aspectRatio);
  } else {
    vFovRad = longFovRad;
    hFovRad = 2 * Math.atan(halfLongTan * aspectRatio);
  }

  return {
    hFovDeg: (hFovRad * 180) / Math.PI,
    vFovDeg: (vFovRad * 180) / Math.PI,
    hFovRad,
    vFovRad,
    aspectRatio,
  };
}

/**
 * Converts a correlated color temperature in Kelvin (1500–20000 K) to a `#rrggbb` hex string
 * using Tanner Helland's deterministic approximation.
 *
 * @param {number} kelvin
 * @returns {string}
 */
export function kelvinToHex(kelvin) {
  const clamped = Math.max(1500, Math.min(20000, kelvin));
  const temp = clamped / 100;
  let r;
  let g;
  let b;

  if (temp <= 66) {
    r = 255;
    g = 99.4708025861 * Math.log(temp) - 161.1195681661;
    b = temp <= 19 ? 0 : 138.5177312231 * Math.log(temp - 10) - 305.0447927307;
  } else {
    r = 329.698727446 * Math.pow(temp - 60, -0.1332047592);
    g = 288.1221695283 * Math.pow(temp - 60, -0.0755148492);
    b = 255;
  }

  const toHex = (c) => {
    const v = Math.max(0, Math.min(255, Math.round(c)));
    return v.toString(16).padStart(2, "0");
  };
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

/**
 * @param {number} n
 * @returns {number}
 */
function round6(n) {
  const r = Math.round(n * 1e6) / 1e6;
  return Object.is(r, -0) ? 0 : r;
}

/**
 * Computes the signed horizontal orbit sweep in degrees (positive = CCW from above / orbit-right).
 * Uses explicit `endCamera.orbitDeg` when provided, otherwise the shortest signed azimuth delta.
 *
 * @param {CameraSpec} camera
 * @param {Pick<EndCameraSpec, "position" | "target" | "orbitDeg">} endCamera
 * @returns {number}
 */
export function computeOrbitSweepDeg(camera, endCamera) {
  if (typeof endCamera.orbitDeg === "number" && Number.isFinite(endCamera.orbitDeg)) {
    return endCamera.orbitDeg;
  }
  const endTarget = endCamera.target ?? camera.target;
  const endPos = endCamera.position ?? camera.position;
  const startAz = Math.atan2(camera.position[0] - camera.target[0], camera.position[2] - camera.target[2]);
  const endAz = Math.atan2(endPos[0] - endTarget[0], endPos[2] - endTarget[2]);
  let delta = endAz - startAz;
  while (delta > Math.PI) delta -= 2 * Math.PI;
  while (delta <= -Math.PI) delta += 2 * Math.PI;
  return (delta * 180) / Math.PI;
}

/**
 * Samples the interpolated camera state at normalized time `t` in `[0, 1]`.
 * Uses circular/helical arc interpolation around the interpolated target when `endCamera.path === "orbit"`.
 *
 * @param {ReturnType<typeof normalizeScene>} normalizedScene
 * @param {number} t
 * @returns {Required<CameraSpec>}
 */
export function sampleCameraAt(normalizedScene, t) {
  const u = Math.max(0, Math.min(1, t));
  const cam = normalizedScene.camera;
  const end = normalizedScene.endCamera;

  if (!end || u === 0) {
    return {
      position: [cam.position[0], cam.position[1], cam.position[2]],
      target: [cam.target[0], cam.target[1], cam.target[2]],
      lensMm: cam.lensMm,
      roll: cam.roll,
    };
  }
  if (u === 1) {
    return {
      position: [end.position[0], end.position[1], end.position[2]],
      target: [end.target[0], end.target[1], end.target[2]],
      lensMm: end.lensMm,
      roll: end.roll,
    };
  }

  /** @type {Vec3} */
  const target = [
    cam.target[0] + (end.target[0] - cam.target[0]) * u,
    cam.target[1] + (end.target[1] - cam.target[1]) * u,
    cam.target[2] + (end.target[2] - cam.target[2]) * u,
  ];
  const lensMm = cam.lensMm + (end.lensMm - cam.lensMm) * u;
  const roll = cam.roll + (end.roll - cam.roll) * u;

  if (end.path === "orbit") {
    const dx0 = cam.position[0] - cam.target[0];
    const dz0 = cam.position[2] - cam.target[2];
    const r0 = Math.hypot(dx0, dz0);
    const dx1 = end.position[0] - end.target[0];
    const dz1 = end.position[2] - end.target[2];
    const r1 = Math.hypot(dx1, dz1);

    if (r0 > 1e-6 || r1 > 1e-6) {
      const startAz = r0 > 1e-6 ? Math.atan2(dx0, dz0) : Math.atan2(dx1, dz1);
      const sweepRad = (computeOrbitSweepDeg(cam, end) * Math.PI) / 180;
      const az = startAz + sweepRad * u;
      const r = r0 + (r1 - r0) * u;
      const y = cam.position[1] + (end.position[1] - cam.position[1]) * u;
      return {
        position: [target[0] + r * Math.sin(az), y, target[2] + r * Math.cos(az)],
        target,
        lensMm,
        roll,
      };
    }
  }

  return {
    position: [
      cam.position[0] + (end.position[0] - cam.position[0]) * u,
      cam.position[1] + (end.position[1] - cam.position[1]) * u,
      cam.position[2] + (end.position[2] - cam.position[2]) * u,
    ],
    target,
    lensMm,
    roll,
  };
}

/**
 * Validates a camera object (`camera` or `endCamera`).
 *
 * @param {unknown} cam
 * @param {string} path
 * @param {boolean} requireLens
 * @param {ValidationIssue[]} errors
 * @param {{ optionalPosTarget?: boolean }} [opts]
 */
function validateCamera(cam, path, requireLens, errors, opts = {}) {
  if (!isPlainObject(cam)) {
    errors.push({ path, message: "must be an object with position and target." });
    return;
  }
  const optionalPosTarget = Boolean(opts.optionalPosTarget);
  if (!optionalPosTarget || cam.position !== undefined) {
    if (!isVec3(cam.position)) {
      errors.push({ path: `${path}.position`, message: "must be a 3-number array [x, y, z] in meters." });
    }
  }
  if (!optionalPosTarget || cam.target !== undefined) {
    if (!isVec3(cam.target)) {
      errors.push({ path: `${path}.target`, message: "must be a 3-number array [x, y, z] in meters." });
    }
  }
  if (isVec3(cam.position) && isVec3(cam.target) && dist3(cam.position, cam.target) <= 1e-4) {
    errors.push({ path, message: "position and target must be separated by more than 0.0001 m." });
  }
  if (requireLens || cam.lensMm !== undefined) {
    if (!isFiniteNumber(cam.lensMm) || cam.lensMm < 12 || cam.lensMm > 300) {
      errors.push({ path: `${path}.lensMm`, message: "must be a finite number between 12 and 300 mm." });
    }
  }
  if (cam.roll !== undefined) {
    if (!isFiniteNumber(cam.roll) || cam.roll < -180 || cam.roll > 180) {
      errors.push({ path: `${path}.roll`, message: "must be a finite number between -180 and 180 degrees." });
    }
  }
}

/**
 * Validates a candidate `scene.json` object and returns actionable field-level issues.
 *
 * @param {unknown} input
 * @returns {{ valid: boolean, errors: ValidationIssue[] }}
 */
export function validateScene(input) {
  /** @type {ValidationIssue[]} */
  const errors = [];

  if (!isPlainObject(input)) {
    return {
      valid: false,
      errors: [{ path: "$", message: "scene must be a plain JSON object." }],
    };
  }

  if (input.schemaVersion !== undefined && input.schemaVersion !== SCHEMA_VERSION) {
    errors.push({
      path: "schemaVersion",
      message: `expected "${SCHEMA_VERSION}", got ${JSON.stringify(input.schemaVersion)}.`,
    });
  }

  if (input.id !== undefined && (typeof input.id !== "string" || !input.id.trim())) {
    errors.push({ path: "id", message: "must be a non-empty string." });
  }

  if (input.title !== undefined && typeof input.title !== "string") {
    errors.push({ path: "title", message: "must be a string." });
  }

  if (input.description !== undefined && typeof input.description !== "string") {
    errors.push({ path: "description", message: "must be a string." });
  }

  if (input.aspect !== undefined && !(typeof input.aspect === "string" && input.aspect in ASPECT_RATIOS)) {
    errors.push({
      path: "aspect",
      message: `must be one of ${Object.keys(ASPECT_RATIOS).join(", ")}.`,
    });
  }

  if (input.resolution !== undefined) {
    if (!isPlainObject(input.resolution)) {
      errors.push({ path: "resolution", message: "must be an object { width, height }." });
    } else {
      const { width, height } = input.resolution;
      if (!Number.isInteger(width) || width < 64 || width % 2 !== 0) {
        errors.push({ path: "resolution.width", message: "must be an even integer >= 64." });
      }
      if (!Number.isInteger(height) || height < 64 || height % 2 !== 0) {
        errors.push({ path: "resolution.height", message: "must be an even integer >= 64." });
      }
    }
  }

  if (input.fps !== undefined && (!isFiniteNumber(input.fps) || input.fps < 1 || input.fps > 120)) {
    errors.push({ path: "fps", message: "must be a finite number between 1 and 120." });
  }

  if (input.durationSec !== undefined && (!isFiniteNumber(input.durationSec) || input.durationSec <= 0 || input.durationSec > 60)) {
    errors.push({ path: "durationSec", message: "must be a finite number > 0 and <= 60 seconds." });
  }

  validateCamera(input.camera, "camera", true, errors);

  if (input.endCamera !== undefined && input.endCamera !== null) {
    if (!isPlainObject(input.endCamera)) {
      errors.push({ path: "endCamera", message: "must be an object with position and target." });
    } else {
      const endCam = input.endCamera;
      if (endCam.path !== undefined && !CAMERA_PATHS.includes(endCam.path)) {
        errors.push({
          path: "endCamera.path",
          message: `must be one of ${CAMERA_PATHS.join(", ")}.`,
        });
      }
      if (endCam.orbitDeg !== undefined) {
        if (!isFiniteNumber(endCam.orbitDeg) || endCam.orbitDeg < -720 || endCam.orbitDeg > 720) {
          errors.push({
            path: "endCamera.orbitDeg",
            message: "must be a finite number between -720 and 720 degrees.",
          });
        }
        if (endCam.path === "linear") {
          errors.push({
            path: "endCamera.orbitDeg",
            message: 'cannot be set when endCamera.path is "linear".',
          });
        }
      }
      const effectivePath = endCam.path ?? (endCam.orbitDeg !== undefined ? "orbit" : "linear");
      const canOmitPosTarget = effectivePath === "orbit" && endCam.orbitDeg !== undefined;
      validateCamera(endCam, "endCamera", false, errors, { optionalPosTarget: canOmitPosTarget });

      if (
        canOmitPosTarget &&
        isPlainObject(input.camera) &&
        isVec3(input.camera.position) &&
        isVec3(input.camera.target)
      ) {
        const resolvedTarget = isVec3(endCam.target) ? endCam.target : input.camera.target;
        const horizRadius = Math.hypot(
          input.camera.position[0] - resolvedTarget[0],
          input.camera.position[2] - resolvedTarget[2],
        );
        if (horizRadius <= 1e-4) {
          errors.push({
            path: "endCamera.orbitDeg",
            message: "cannot horizontally orbit a straight-vertical camera with zero horizontal radius.",
          });
        }
      }
    }
  }

  if (input.depthRange !== undefined && input.depthRange !== null) {
    if (!isPlainObject(input.depthRange)) {
      errors.push({ path: "depthRange", message: "must be an object { near, far } in meters." });
    } else {
      const { near, far } = input.depthRange;
      if (!isFiniteNumber(near) || near <= 0) {
        errors.push({ path: "depthRange.near", message: "must be a finite number > 0 meters." });
      }
      if (!isFiniteNumber(far) || (isFiniteNumber(near) && far <= near)) {
        errors.push({ path: "depthRange.far", message: "must be a finite number greater than depthRange.near." });
      }
    }
  }

  /** @type {Set<string>} */
  const actorIds = new Set();
  /** @type {Set<string>} */
  const objectIds = new Set();

  if (input.actors !== undefined) {
    if (!Array.isArray(input.actors)) {
      errors.push({ path: "actors", message: "must be an array." });
    } else {
      input.actors.forEach((actor, i) => {
        const p = `actors[${i}]`;
        if (!isPlainObject(actor)) {
          errors.push({ path: p, message: "must be an object." });
          return;
        }
        if (typeof actor.id !== "string" || !actor.id.trim()) {
          errors.push({ path: `${p}.id`, message: "must be a non-empty string." });
        } else if (objectIds.has(actor.id)) {
          errors.push({ path: `${p}.id`, message: `duplicate id "${actor.id}".` });
        } else {
          actorIds.add(actor.id);
          objectIds.add(actor.id);
        }
        if (actor.label !== undefined && typeof actor.label !== "string") {
          errors.push({ path: `${p}.label`, message: "must be a string." });
        }
        if (actor.characterRef !== undefined && typeof actor.characterRef !== "string") {
          errors.push({ path: `${p}.characterRef`, message: "must be a string." });
        }
        if (!isVec3(actor.position)) {
          errors.push({ path: `${p}.position`, message: "must be a 3-number array [x, y, z] in meters." });
        }
        if (actor.height !== undefined && (!isFiniteNumber(actor.height) || actor.height < 0.5 || actor.height > 2.5)) {
          errors.push({ path: `${p}.height`, message: "must be a finite number between 0.5 and 2.5 meters." });
        }
        if (actor.facing !== undefined && !isFiniteNumber(actor.facing)) {
          errors.push({ path: `${p}.facing`, message: "must be a finite number in degrees." });
        }
        if (actor.headYaw !== undefined && !isFiniteNumber(actor.headYaw)) {
          errors.push({ path: `${p}.headYaw`, message: "must be a finite number in degrees." });
        }
        if (actor.pose !== undefined && !ACTOR_POSES.includes(actor.pose)) {
          errors.push({ path: `${p}.pose`, message: `must be one of ${ACTOR_POSES.join(", ")}.` });
        }
        if (actor.color !== undefined && (typeof actor.color !== "string" || !HEX_COLOR_RE.test(actor.color))) {
          errors.push({ path: `${p}.color`, message: 'must be a "#rrggbb" hex color string.' });
        }
      });
    }
  }

  if (input.primaryActor !== undefined && input.primaryActor !== null) {
    if (typeof input.primaryActor !== "string" || !input.primaryActor.trim()) {
      errors.push({ path: "primaryActor", message: "must be a non-empty actor id string." });
    } else if (!actorIds.has(input.primaryActor)) {
      errors.push({
        path: "primaryActor",
        message: `references unknown actor id "${input.primaryActor}".`,
      });
    }
  }

  if (input.setBlocks !== undefined) {
    if (!Array.isArray(input.setBlocks)) {
      errors.push({ path: "setBlocks", message: "must be an array." });
    } else {
      input.setBlocks.forEach((block, i) => {
        const p = `setBlocks[${i}]`;
        if (!isPlainObject(block)) {
          errors.push({ path: p, message: "must be an object." });
          return;
        }
        if (typeof block.id !== "string" || !block.id.trim()) {
          errors.push({ path: `${p}.id`, message: "must be a non-empty string." });
        } else if (objectIds.has(block.id)) {
          errors.push({ path: `${p}.id`, message: `duplicate object id "${block.id}".` });
        } else {
          objectIds.add(block.id);
        }
        if (!SET_BLOCK_KINDS.includes(block.kind)) {
          errors.push({ path: `${p}.kind`, message: `must be one of ${SET_BLOCK_KINDS.join(", ")}.` });
        }
        if (!isVec3(block.position)) {
          errors.push({ path: `${p}.position`, message: "must be a 3-number array [x, y, z] in meters." });
        }
        if (block.size !== undefined) {
          if (!isVec3(block.size) || block.size[0] <= 0 || block.size[1] <= 0 || block.size[2] <= 0) {
            errors.push({ path: `${p}.size`, message: "must be a 3-number array [w, h, d] with positive finite values." });
          }
        }
        if (block.rotationY !== undefined && !isFiniteNumber(block.rotationY)) {
          errors.push({ path: `${p}.rotationY`, message: "must be a finite number in degrees." });
        }
        if (block.color !== undefined && (typeof block.color !== "string" || !HEX_COLOR_RE.test(block.color))) {
          errors.push({ path: `${p}.color`, message: 'must be a "#rrggbb" hex color string.' });
        }
        if (block.maskColor !== undefined && (typeof block.maskColor !== "string" || !HEX_COLOR_RE.test(block.maskColor))) {
          errors.push({ path: `${p}.maskColor`, message: 'must be a "#rrggbb" hex color string.' });
        }
      });
    }
  }

  if (input.props !== undefined) {
    if (!Array.isArray(input.props)) {
      errors.push({ path: "props", message: "must be an array." });
    } else {
      input.props.forEach((prop, i) => {
        const p = `props[${i}]`;
        if (!isPlainObject(prop)) {
          errors.push({ path: p, message: "must be an object." });
          return;
        }
        if (typeof prop.id !== "string" || !prop.id.trim()) {
          errors.push({ path: `${p}.id`, message: "must be a non-empty string." });
        } else if (objectIds.has(prop.id)) {
          errors.push({ path: `${p}.id`, message: `duplicate object id "${prop.id}".` });
        } else {
          objectIds.add(prop.id);
        }
        if (typeof prop.src !== "string" || !prop.src.trim()) {
          errors.push({ path: `${p}.src`, message: "must be a non-empty file path string." });
        }
        if (!isVec3(prop.position)) {
          errors.push({ path: `${p}.position`, message: "must be a 3-number array [x, y, z] in meters." });
        }
        if (prop.scale !== undefined) {
          const validScalar = isFiniteNumber(prop.scale) && prop.scale > 0;
          const validTuple = isVec3(prop.scale) && prop.scale[0] > 0 && prop.scale[1] > 0 && prop.scale[2] > 0;
          if (!validScalar && !validTuple) {
            errors.push({ path: `${p}.scale`, message: "must be a positive number or positive 3-number array [sx, sy, sz]." });
          }
        }
        if (prop.rotationY !== undefined && !isFiniteNumber(prop.rotationY)) {
          errors.push({ path: `${p}.rotationY`, message: "must be a finite number in degrees." });
        }
        if (prop.rotation !== undefined && !isVec3(prop.rotation)) {
          errors.push({ path: `${p}.rotation`, message: "must be a 3-number array [rx, ry, rz] in degrees." });
        }
        if (prop.maskColor !== undefined && (typeof prop.maskColor !== "string" || !HEX_COLOR_RE.test(prop.maskColor))) {
          errors.push({ path: `${p}.maskColor`, message: 'must be a "#rrggbb" hex color string.' });
        }
      });
    }
  }

  /** @type {Set<string>} */
  const lightIds = new Set();
  if (input.lights !== undefined) {
    if (!Array.isArray(input.lights)) {
      errors.push({ path: "lights", message: "must be an array." });
    } else {
      input.lights.forEach((light, i) => {
        const p = `lights[${i}]`;
        if (!isPlainObject(light)) {
          errors.push({ path: p, message: "must be an object." });
          return;
        }
        if (typeof light.id !== "string" || !light.id.trim()) {
          errors.push({ path: `${p}.id`, message: "must be a non-empty string." });
        } else if (lightIds.has(light.id)) {
          errors.push({ path: `${p}.id`, message: `duplicate light id "${light.id}".` });
        } else {
          lightIds.add(light.id);
        }
        if (!LIGHT_ROLES.includes(light.role)) {
          errors.push({ path: `${p}.role`, message: `must be one of ${LIGHT_ROLES.join(", ")}.` });
        }
        if (!isFiniteNumber(light.azimuth)) {
          errors.push({ path: `${p}.azimuth`, message: "must be a finite number in degrees." });
        }
        if (!isFiniteNumber(light.elevation) || light.elevation < -90 || light.elevation > 90) {
          errors.push({ path: `${p}.elevation`, message: "must be a finite number between -90 and 90 degrees." });
        }
        if (light.kelvin !== undefined && (!isFiniteNumber(light.kelvin) || light.kelvin < 1500 || light.kelvin > 20000)) {
          errors.push({ path: `${p}.kelvin`, message: "must be a finite number between 1500 and 20000 K." });
        }
        if (light.intensity !== undefined && (!isFiniteNumber(light.intensity) || light.intensity < 0 || light.intensity > 10)) {
          errors.push({ path: `${p}.intensity`, message: "must be a finite number between 0 and 10." });
        }
        if (light.castShadow !== undefined && typeof light.castShadow !== "boolean") {
          errors.push({ path: `${p}.castShadow`, message: "must be a boolean." });
        }
      });
    }
  }

  if (input.environment !== undefined) {
    if (!isPlainObject(input.environment)) {
      errors.push({ path: "environment", message: "must be an object." });
    } else {
      const env = input.environment;
      for (const boolKey of ["floor", "floorGrid", "backdrop"]) {
        if (env[boolKey] !== undefined && typeof env[boolKey] !== "boolean") {
          errors.push({ path: `environment.${boolKey}`, message: "must be a boolean." });
        }
      }
      if (env.floorSize !== undefined && (!isFiniteNumber(env.floorSize) || env.floorSize <= 0)) {
        errors.push({ path: "environment.floorSize", message: "must be a finite number > 0 meters." });
      }
      for (const colorKey of ["skyTop", "skyHorizon", "skyBottom"]) {
        if (env[colorKey] !== undefined && (typeof env[colorKey] !== "string" || !HEX_COLOR_RE.test(env[colorKey]))) {
          errors.push({ path: `environment.${colorKey}`, message: 'must be a "#rrggbb" hex color string.' });
        }
      }
      if (env.ambientIntensity !== undefined && (!isFiniteNumber(env.ambientIntensity) || env.ambientIntensity < 0 || env.ambientIntensity > 5)) {
        errors.push({ path: "environment.ambientIntensity", message: "must be a finite number between 0 and 5." });
      }
    }
  }

  if (input.mastergrade !== undefined && input.mastergrade !== null) {
    if (!isPlainObject(input.mastergrade)) {
      errors.push({ path: "mastergrade", message: "must be an object." });
    } else {
      if (input.mastergrade.projectRoot !== undefined && typeof input.mastergrade.projectRoot !== "string") {
        errors.push({ path: "mastergrade.projectRoot", message: "must be a string." });
      }
      if (input.mastergrade.shotId !== undefined && typeof input.mastergrade.shotId !== "string") {
        errors.push({ path: "mastergrade.shotId", message: "must be a string." });
      }
      if (input.mastergrade.mode !== undefined && input.mastergrade.mode !== "photo" && input.mastergrade.mode !== "video") {
        errors.push({ path: 'mastergrade.mode', message: 'must be "photo" or "video".' });
      }
    }
  }

  if (input.not !== undefined) {
    if (!Array.isArray(input.not)) {
      errors.push({ path: "not", message: "must be an array of non-empty strings." });
    } else {
      input.not.forEach((item, i) => {
        if (typeof item !== "string" || !item.trim()) {
          errors.push({ path: `not[${i}]`, message: "must be a non-empty string." });
        }
      });
    }
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Normalizes a validated scene object into a complete canonical clone with all defaults.
 * Throws `SceneValidationError` if validation fails.
 *
 * @param {unknown} input
 * @returns {Required<Omit<SceneSpec, "endCamera" | "depthRange" | "primaryActor" | "mastergrade">> & { endCamera: { position: Vec3, target: Vec3, lensMm: number, roll: number, path: CameraPathMode, orbitDeg?: number } | null, depthRange: { near: number, far: number } | null, primaryActor: string | null, mastergrade: MasterGradeMeta }}
 */
export function normalizeScene(input) {
  const { valid, errors } = validateScene(input);
  if (!valid) {
    throw new SceneValidationError(errors);
  }
  const src = /** @type {SceneSpec} */ (input);
  const aspect = /** @type {AspectRatioKey} */ (src.aspect ?? "16:9");
  const defaultRes = DEFAULT_RESOLUTIONS[aspect];

  /** @type {Required<CameraSpec>} */
  const camera = {
    position: [src.camera.position[0], src.camera.position[1], src.camera.position[2]],
    target: [src.camera.target[0], src.camera.target[1], src.camera.target[2]],
    lensMm: src.camera.lensMm,
    roll: src.camera.roll ?? 0,
  };

  /** @type {{ position: Vec3, target: Vec3, lensMm: number, roll: number, path: CameraPathMode, orbitDeg?: number } | null} */
  let endCamera = null;
  if (src.endCamera) {
    const endPath = /** @type {CameraPathMode} */ (
      src.endCamera.path ?? (src.endCamera.orbitDeg !== undefined ? "orbit" : "linear")
    );
    /** @type {Vec3} */
    const endTarget = src.endCamera.target
      ? [src.endCamera.target[0], src.endCamera.target[1], src.endCamera.target[2]]
      : [camera.target[0], camera.target[1], camera.target[2]];
    /** @type {Vec3} */
    let endPosition;
    if (src.endCamera.position) {
      endPosition = [src.endCamera.position[0], src.endCamera.position[1], src.endCamera.position[2]];
    } else {
      const dx = camera.position[0] - endTarget[0];
      const dz = camera.position[2] - endTarget[2];
      const r = Math.hypot(dx, dz);
      const startAz = Math.atan2(dx, dz);
      const az = startAz + ((src.endCamera.orbitDeg ?? 0) * Math.PI) / 180;
      endPosition = [
        round6(endTarget[0] + r * Math.sin(az)),
        camera.position[1],
        round6(endTarget[2] + r * Math.cos(az)),
      ];
    }
    endCamera = {
      position: endPosition,
      target: endTarget,
      lensMm: src.endCamera.lensMm ?? camera.lensMm,
      roll: src.endCamera.roll ?? camera.roll,
      path: endPath,
      ...(src.endCamera.orbitDeg !== undefined ? { orbitDeg: src.endCamera.orbitDeg } : {}),
    };
  }

  const actors = (src.actors ?? []).map((actor, i) => ({
    id: actor.id,
    label: actor.label ?? actor.id,
    ...(actor.characterRef !== undefined ? { characterRef: actor.characterRef } : {}),
    position: /** @type {Vec3} */ ([actor.position[0], actor.position[1], actor.position[2]]),
    height: actor.height ?? 1.75,
    facing: actor.facing ?? 0,
    headYaw: actor.headYaw ?? 0,
    pose: /** @type {ActorPose} */ (actor.pose ?? "standing"),
    color: actor.color ?? ACTOR_SEMANTIC_PALETTE[i % ACTOR_SEMANTIC_PALETTE.length],
  }));

  const setBlocks = (src.setBlocks ?? []).map((block, i) => {
    const defSize = DEFAULT_BLOCK_SIZES[block.kind] ?? [1, 1, 1];
    const maskColor = block.maskColor ?? BLOCK_SEMANTIC_PALETTE[i % BLOCK_SEMANTIC_PALETTE.length];
    return {
      id: block.id,
      label: block.label ?? block.id,
      kind: block.kind,
      position: /** @type {Vec3} */ ([block.position[0], block.position[1], block.position[2]]),
      size: /** @type {Vec3} */ (block.size ? [block.size[0], block.size[1], block.size[2]] : [defSize[0], defSize[1], defSize[2]]),
      rotationY: block.rotationY ?? 0,
      color: block.color ?? (block.kind === "backdrop" ? "#262930" : "#5e636d"),
      maskColor: block.kind === "backdrop" ? "#000000" : maskColor,
    };
  });

  const props = (src.props ?? []).map((prop, i) => {
    const scaleTuple = Array.isArray(prop.scale)
      ? /** @type {Vec3} */ ([prop.scale[0], prop.scale[1], prop.scale[2]])
      : /** @type {Vec3} */ ([prop.scale ?? 1, prop.scale ?? 1, prop.scale ?? 1]);
    return {
      id: prop.id,
      label: prop.label ?? prop.id,
      src: prop.src,
      position: /** @type {Vec3} */ ([prop.position[0], prop.position[1], prop.position[2]]),
      scale: scaleTuple,
      rotationY: prop.rotationY ?? 0,
      rotation: /** @type {Vec3} */ (prop.rotation ? [prop.rotation[0], prop.rotation[1], prop.rotation[2]] : [0, 0, 0]),
      maskColor: prop.maskColor ?? BLOCK_SEMANTIC_PALETTE[(setBlocks.length + i) % BLOCK_SEMANTIC_PALETTE.length],
    };
  });

  const defaultLights = [
    { id: "key", role: /** @type {LightRole} */ ("key"), azimuth: -40, elevation: 32, kelvin: 3800, intensity: 1.8, castShadow: true },
    { id: "fill", role: /** @type {LightRole} */ ("fill"), azimuth: 50, elevation: 18, kelvin: 5800, intensity: 0.55, castShadow: false },
    { id: "rim", role: /** @type {LightRole} */ ("rim"), azimuth: 150, elevation: 40, kelvin: 6800, intensity: 0.9, castShadow: false },
  ];

  const lights =
    src.lights === undefined
      ? defaultLights
      : src.lights.map((light) => ({
          id: light.id,
          role: light.role,
          azimuth: light.azimuth,
          elevation: light.elevation,
          kelvin: light.kelvin ?? (light.role === "key" || light.role === "practical" ? 3600 : 5600),
          intensity: light.intensity ?? (light.role === "fill" ? 0.5 : 1.5),
          castShadow: light.castShadow ?? light.role === "key",
        }));

  const env = src.environment ?? {};
  const environment = {
    floor: env.floor ?? true,
    floorGrid: env.floorGrid ?? true,
    floorSize: env.floorSize ?? 24,
    backdrop: env.backdrop ?? false,
    skyTop: env.skyTop ?? "#242936",
    skyHorizon: env.skyHorizon ?? "#14161c",
    skyBottom: env.skyBottom ?? "#0b0c10",
    ambientIntensity: env.ambientIntensity ?? 0.35,
  };

  const primaryActor = src.primaryActor ?? (actors.length > 0 ? actors[0].id : null);

  return {
    schemaVersion: SCHEMA_VERSION,
    id: src.id ?? "shot-001",
    title: src.title ?? "Untitled Shot",
    description: src.description ?? "",
    aspect,
    resolution: src.resolution
      ? { width: src.resolution.width, height: src.resolution.height }
      : { width: defaultRes.width, height: defaultRes.height },
    fps: src.fps ?? 24,
    durationSec: src.durationSec ?? 3,
    camera,
    endCamera,
    depthRange: src.depthRange ? { near: src.depthRange.near, far: src.depthRange.far } : null,
    primaryActor,
    actors,
    setBlocks,
    props,
    lights,
    environment,
    mastergrade: src.mastergrade ? { ...src.mastergrade } : {},
    not: [...(src.not ?? [])],
  };
}

/** @type {readonly string[]} */
export const PRESET_NAMES = Object.freeze([
  "two-shot-dialogue",
  "ots-confrontation",
  "wide-establishing",
  "hero-closeup",
  "empty-stage",
]);

/**
 * Returns a fresh clone of a built-in shot preset.
 *
 * @param {string} [name="two-shot-dialogue"]
 * @returns {SceneSpec}
 */
export function getPresetScene(name = "two-shot-dialogue") {
  /** @type {Record<string, SceneSpec>} */
  const presets = {
    "two-shot-dialogue": {
      schemaVersion: SCHEMA_VERSION,
      id: "sh010",
      title: "Two-Shot Dialogue Dolly-In",
      description: "Interior interrogation table two-shot with slow dolly-in.",
      aspect: "16:9",
      resolution: { width: 960, height: 540 },
      fps: 24,
      durationSec: 2,
      camera: {
        position: [0, 1.45, 5.2],
        target: [0, 1.15, 0],
        lensMm: 35,
        roll: 0,
      },
      endCamera: {
        position: [0.15, 1.4, 3.6],
        target: [0, 1.18, 0],
        lensMm: 35,
        roll: 0,
      },
      primaryActor: "actor-a",
      actors: [
        {
          id: "actor-a",
          label: "Actor A",
          position: [-1.05, 0, 0.2],
          height: 1.78,
          facing: 72,
          headYaw: 10,
          pose: "standing",
          color: ACTOR_SEMANTIC_PALETTE[0],
        },
        {
          id: "actor-b",
          label: "Actor B",
          position: [1.05, 0, -0.35],
          height: 1.7,
          facing: -82,
          headYaw: -8,
          pose: "sitting",
          color: ACTOR_SEMANTIC_PALETTE[1],
        },
      ],
      setBlocks: [
        {
          id: "table-1",
          label: "Table",
          kind: "table",
          position: [0, 0, -0.1],
          size: [1.5, 0.75, 0.85],
          rotationY: 0,
          color: "#6b5c4f",
          maskColor: "#3b82f6",
        },
        {
          id: "chair-1",
          label: "Chair",
          kind: "chair",
          position: [0.97, 0, -0.34],
          size: [0.48, 0.78, 0.46],
          rotationY: -82,
          color: "#554a42",
          maskColor: "#f59e0b",
        },
        {
          id: "back-wall",
          label: "Doorway Wall",
          kind: "doorway",
          position: [0, 0, -3.2],
          size: [5.4, 2.8, 0.25],
          rotationY: 0,
          color: "#4a4e57",
          maskColor: "#14b8a6",
        },
      ],
      props: [],
      lights: [
        { id: "key", role: "key", azimuth: -48, elevation: 28, kelvin: 3200, intensity: 1.9, castShadow: true },
        { id: "fill", role: "fill", azimuth: 55, elevation: 20, kelvin: 5600, intensity: 0.45, castShadow: false },
        { id: "rim", role: "rim", azimuth: 145, elevation: 42, kelvin: 7000, intensity: 1.1, castShadow: false },
      ],
      environment: {
        floor: true,
        floorGrid: true,
        floorSize: 24,
        backdrop: false,
        skyTop: "#1f2430",
        skyHorizon: "#11131a",
        skyBottom: "#090a0d",
        ambientIntensity: 0.35,
      },
      mastergrade: {
        shotId: "sh010",
        mode: "photo",
      },
      not: ["cartoon proportions", "floating limbs"],
    },
    "ots-confrontation": {
      schemaVersion: SCHEMA_VERSION,
      id: "sh020",
      title: "Over-the-Shoulder Confrontation",
      aspect: "2.39:1",
      resolution: { width: 960, height: 402 },
      fps: 24,
      durationSec: 2,
      camera: {
        position: [-0.95, 1.55, 2.35],
        target: [0.65, 1.45, -1.2],
        lensMm: 50,
        roll: 0,
      },
      primaryActor: "actor-b",
      actors: [
        {
          id: "actor-a",
          label: "Actor A",
          position: [-0.65, 0, 1.2],
          height: 1.78,
          facing: 150,
          headYaw: 0,
          pose: "over-the-shoulder",
          color: ACTOR_SEMANTIC_PALETTE[0],
        },
        {
          id: "actor-b",
          label: "Actor B",
          position: [0.65, 0, -1.2],
          height: 1.72,
          facing: -25,
          headYaw: 5,
          pose: "pointing",
          color: ACTOR_SEMANTIC_PALETTE[1],
        },
      ],
      setBlocks: [
        {
          id: "wall-1",
          label: "Rear Wall",
          kind: "wall",
          position: [0, 0, -3.5],
          size: [7.0, 3.0, 0.2],
          rotationY: 0,
        },
      ],
      props: [],
      lights: [
        { id: "key", role: "key", azimuth: -55, elevation: 30, kelvin: 3400, intensity: 1.8, castShadow: true },
        { id: "rim", role: "rim", azimuth: 160, elevation: 38, kelvin: 6500, intensity: 1.0, castShadow: false },
      ],
      environment: { floor: true, floorGrid: true, floorSize: 24, ambientIntensity: 0.3 },
      not: [],
    },
    "wide-establishing": {
      schemaVersion: SCHEMA_VERSION,
      id: "sh030",
      title: "Wide Establishing Exterior",
      aspect: "16:9",
      resolution: { width: 960, height: 540 },
      fps: 24,
      durationSec: 2,
      camera: {
        position: [0, 2.8, 13.0],
        target: [0, 1.2, 0],
        lensMm: 24,
        roll: 0,
      },
      primaryActor: "actor-a",
      actors: [
        {
          id: "actor-a",
          label: "Actor A",
          position: [-2.2, 0, 0.5],
          height: 1.75,
          facing: 65,
          pose: "walking",
          color: ACTOR_SEMANTIC_PALETTE[0],
        },
      ],
      setBlocks: [
        { id: "car-1", label: "Vehicle", kind: "vehicle", position: [2.8, 0, -1.5], rotationY: -35 },
        { id: "stairs-1", label: "Stairs", kind: "stairs", position: [-1.5, 0, -4.5], rotationY: 0 },
      ],
      props: [],
      lights: [
        { id: "sun", role: "sun", azimuth: -35, elevation: 38, kelvin: 5200, intensity: 2.0, castShadow: true },
        { id: "fill", role: "fill", azimuth: 60, elevation: 25, kelvin: 7200, intensity: 0.5, castShadow: false },
      ],
      environment: { floor: true, floorGrid: true, floorSize: 32, ambientIntensity: 0.45 },
      not: [],
    },
    "hero-closeup": {
      schemaVersion: SCHEMA_VERSION,
      id: "sh040",
      title: "Hero Close-Up Portrait",
      aspect: "16:9",
      resolution: { width: 960, height: 540 },
      fps: 24,
      durationSec: 2,
      camera: {
        position: [0, 1.58, 1.25],
        target: [0, 1.56, 0],
        lensMm: 85,
        roll: 0,
      },
      primaryActor: "hero",
      actors: [
        {
          id: "hero",
          label: "Hero",
          position: [0, 0, 0],
          height: 1.75,
          facing: 12,
          headYaw: -8,
          pose: "standing",
          color: ACTOR_SEMANTIC_PALETTE[2],
        },
      ],
      setBlocks: [
        { id: "backdrop", label: "Backdrop", kind: "backdrop", position: [0, 0, -3.5], rotationY: 0 },
      ],
      props: [],
      lights: [
        { id: "key", role: "key", azimuth: -32, elevation: 25, kelvin: 3600, intensity: 1.9, castShadow: true },
        { id: "fill", role: "fill", azimuth: 45, elevation: 15, kelvin: 5800, intensity: 0.4, castShadow: false },
        { id: "rim", role: "rim", azimuth: 155, elevation: 35, kelvin: 6800, intensity: 1.0, castShadow: false },
      ],
      environment: { floor: true, floorGrid: true, floorSize: 16, backdrop: true, ambientIntensity: 0.3 },
      not: [],
    },
    "empty-stage": {
      schemaVersion: SCHEMA_VERSION,
      id: "sh050",
      title: "Empty Stage Architecture",
      aspect: "16:9",
      resolution: { width: 960, height: 540 },
      fps: 24,
      durationSec: 2,
      camera: {
        position: [4.5, 2.1, 6.5],
        target: [0, 1.1, 0],
        lensMm: 35,
        roll: 0,
      },
      actors: [],
      setBlocks: [
        { id: "door-1", label: "Doorway", kind: "doorway", position: [0, 0, -2.5], rotationY: 0 },
        { id: "table-1", label: "Table", kind: "table", position: [0, 0, 0.2], rotationY: 12 },
      ],
      props: [],
      lights: [
        { id: "key", role: "key", azimuth: -40, elevation: 32, kelvin: 4000, intensity: 1.7, castShadow: true },
      ],
      environment: { floor: true, floorGrid: true, floorSize: 24, ambientIntensity: 0.4 },
      not: [],
    },
  };

  const preset = presets[name];
  if (!preset) {
    throw new Error(`Unknown preset "${name}". Available presets: ${PRESET_NAMES.join(", ")}`);
  }
  return structuredClone(preset);
}
