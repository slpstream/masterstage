import {
  computeLensFov,
  kelvinToHex,
  normalizeScene,
  sampleCameraAt,
  type SceneSpec,
  type Vec3,
} from "./schema.js";
import { computeDepthRange, lightDirectionVector } from "./prompt-compiler.js";

/** Scale factor bridging scene.json meters to Framefields world pixels (matches glTF export default). */
export const PIXELS_PER_METER = 100;

export type RenderPass = "shaded" | "mask" | "depth";
export type CameraMode = "start" | "end" | "animate";

export interface BuildCompositionOptions {
  pass: RenderPass;
  cameraMode?: CameraMode;
  depthRange?: { near: number; far: number };
  fps?: number;
  durationFrames?: number;
}

/** Converts right-handed Y-up meters -> Framefields Y-down pixels. */
export function sceneToFramefieldsPos(pos: Vec3): Vec3 {
  return [
    pos[0] * PIXELS_PER_METER,
    -pos[1] * PIXELS_PER_METER,
    -pos[2] * PIXELS_PER_METER,
  ];
}

/** Converts scene azimuth (0° = +Z, CCW from +Y) -> Framefields rotateY degrees. */
export function sceneAzimuthToFramefieldsRotateY(azimuthDeg: number): number {
  return -azimuthDeg;
}

/** Unit vector pointing toward a light in scene Y-up space. */
export function lightDirScene(azimuthDeg: number, elevationDeg: number): Vec3 {
  return lightDirectionVector(azimuthDeg, elevationDeg);
}

/** Unit vector pointing toward a light in Framefields Y-down space. */
export function lightDirFramefields(azimuthDeg: number, elevationDeg: number): Vec3 {
  const [x, y, z] = lightDirectionVector(azimuthDeg, elevationDeg);
  return [x, -y, -z];
}

/**
 * Shallow-strips materials and per-vertex colors from a loaded Model3DData so
 * dark or textured `.glb` props render identically in unlit mask and depth passes.
 */
export function stripModelForFlatPass(model: any): any {
  return {
    ...model,
    materials: {},
    meshes: (model.meshes ?? []).map((mesh: any) => ({
      ...mesh,
      colors: undefined,
      materialName: undefined,
    })),
  };
}

function surfaceOpts(pass: RenderPass, shadedColor: string, maskColor: string) {
  if (pass === "depth") {
    return {
      color: "#ffffff",
      material: "unlit" as const,
      castShadow: false,
      outline: false,
    };
  }
  if (pass === "mask") {
    return {
      color: maskColor,
      material: "unlit" as const,
      castShadow: false,
      outline: false,
    };
  }
  return {
    color: shadedColor,
    material: "lit" as const,
    roughness: 0.62,
    metallic: 0.04,
    castShadow: true,
  };
}

function applyStraightVerticalRollGuard(eye: Vec3, target: Vec3, rollDeg: number): Vec3 {
  if (Math.abs(rollDeg) <= 1e-4) return target;
  const dx = target[0] - eye[0];
  const dy = target[1] - eye[1];
  const dz = target[2] - eye[2];
  const d = Math.hypot(dx, dy, dz) || 1;
  // In Framefields Y-down space, up is [0, -1, 0]; straight-up/down degenerates applyOrientation.
  if (Math.abs(dy / d) > 0.999) {
    return [target[0], target[1], target[2] + 1e-3];
  }
  return target;
}

function makeCapsule(
  Layer3D: any,
  id: string,
  radiusPx: number,
  totalLengthPx: number,
  x: number,
  y: number,
  z: number,
  surface: ReturnType<typeof surfaceOpts>,
  extra: Record<string, any> = {},
) {
  const length = Math.max(1, totalLengthPx - 2 * radiusPx);
  return Layer3D.capsule({
    id,
    radius: radiusPx,
    length,
    radialSegments: 20,
    capSegments: 8,
    x,
    y,
    z,
    ...surface,
    ...extra,
  });
}

function buildActorMannequin(
  ff: any,
  actor: any,
  pass: RenderPass,
) {
  const { Layer, Layer3D } = ff;
  const h = actor.height * PIXELS_PER_METER;
  const s = h / 175; // Scale proportionally from a 1.75m reference mannequin

  const mainColor = pass === "shaded" ? actor.color : actor.color;
  const accentColor = pass === "shaded" ? "#252932" : actor.color;
  const surface = surfaceOpts(pass, mainColor, actor.color);
  const headAccent = surfaceOpts(pass, accentColor, actor.color);
  const markerSurface = surfaceOpts(pass, "#f8fafc", actor.color);

  const [ax, ay, az] = sceneToFramefieldsPos(actor.position);
  const isSitting = actor.pose === "sitting";
  const isWalking = actor.pose === "walking";
  const isPointing = actor.pose === "pointing";
  const isOts = actor.pose === "over-the-shoulder";

  // Framefields Y-down: ground is y=0, body extends into -y.
  const hipY = isSitting ? -44 * s : isWalking ? -85 * s : -88 * s;
  const torsoH = 52 * s;
  const torsoCenterY = hipY - torsoH * 0.52;
  const shoulderY = hipY - torsoH * 0.9;
  const neckY = shoulderY - 8 * s;
  const headY = neckY - 14 * s;
  const headR = 11.5 * s;

  const shoulderX = 20 * s;
  const hipX = 10.5 * s;

  const upperArmLen = 28 * s;
  const lowerArmLen = 26 * s;
  const upperLegLen = 44 * s;
  const lowerLegLen = 44 * s;

  const parts: any[] = [];

  // Pelvis & torso
  parts.push(
    Layer3D.roundedBox({
      id: `${actor.id}-pelvis`,
      width: 28 * s,
      height: 15 * s,
      depth: 17 * s,
      radius: 5 * s,
      x: 0,
      y: hipY,
      z: 0,
      ...surface,
    }),
    Layer3D.roundedBox({
      id: `${actor.id}-torso`,
      width: 34 * s,
      height: torsoH,
      depth: 20 * s,
      radius: 7 * s,
      taper: 1.0,
      x: 0,
      y: torsoCenterY,
      z: 0,
      ...surface,
    }),
    makeCapsule(Layer3D, `${actor.id}-neck`, 5.5 * s, 14 * s, 0, neckY, 0, headAccent),
  );

  // Head group with yaw and facing marker (front = -z in Framefields, +z in scene.json)
  const headGroup = Layer.box({
    id: `${actor.id}-head-group`,
    position: "absolute",
    is3D: true,
    transformStyle: "preserve-3d",
    width: 1,
    height: 1,
    x: 0,
    y: headY,
    z: 0,
    rotateY: sceneAzimuthToFramefieldsRotateY(actor.headYaw ?? 0),
    background: "transparent",
    children: [
      makeCapsule(Layer3D, `${actor.id}-head`, headR * 0.92, headR * 2.15, 0, 0, 0, surface),
      // Visor / nose directional indicator on the front face (-Z in Framefields)
      Layer3D.roundedBox({
        id: `${actor.id}-nose`,
        width: 5 * s,
        height: 4 * s,
        depth: 6 * s,
        radius: 1.5 * s,
        x: 0,
        y: 0.5 * s,
        z: -headR * 0.95,
        ...markerSurface,
      }),
    ],
  });
  parts.push(headGroup);

  // Helper to attach an arm pivoted at the shoulder.
  const addArm = (
    side: "l" | "r",
    pitchDeg: number,
    outDeg: number,
    elbowPitchDeg: number,
  ) => {
    const sign = side === "l" ? -1 : 1;
    const armRoot = Layer.box({
      id: `${actor.id}-arm-${side}`,
      position: "absolute",
      is3D: true,
      transformStyle: "preserve-3d",
      width: 1,
      height: 1,
      x: sign * shoulderX,
      y: shoulderY,
      z: 0,
      rotateX: pitchDeg,
      rotateZ: sign * outDeg,
      background: "transparent",
      children: [
        Layer3D.sphere({
          id: `${actor.id}-shoulder-${side}`,
          radius: 6 * s,
          x: 0,
          y: 0,
          z: 0,
          ...headAccent,
        }),
        makeCapsule(
          Layer3D,
          `${actor.id}-upper-arm-${side}`,
          5.2 * s,
          upperArmLen,
          0,
          upperArmLen * 0.5,
          0,
          surface,
        ),
        Layer.box({
          id: `${actor.id}-forearm-${side}`,
          position: "absolute",
          is3D: true,
          transformStyle: "preserve-3d",
          width: 1,
          height: 1,
          x: 0,
          y: upperArmLen,
          z: 0,
          rotateX: elbowPitchDeg,
          background: "transparent",
          children: [
            Layer3D.sphere({
              id: `${actor.id}-elbow-${side}`,
              radius: 4.5 * s,
              x: 0,
              y: 0,
              z: 0,
              ...headAccent,
            }),
            makeCapsule(
              Layer3D,
              `${actor.id}-lower-arm-${side}`,
              4.4 * s,
              lowerArmLen,
              0,
              lowerArmLen * 0.5,
              0,
              headAccent,
            ),
          ],
        }),
      ],
    });
    parts.push(armRoot);
  };

  // Helper to attach a leg pivoted at the hip.
  const addLeg = (
    side: "l" | "r",
    hipPitchDeg: number,
    kneePitchDeg: number,
  ) => {
    const sign = side === "l" ? -1 : 1;
    const legRoot = Layer.box({
      id: `${actor.id}-leg-${side}`,
      position: "absolute",
      is3D: true,
      transformStyle: "preserve-3d",
      width: 1,
      height: 1,
      x: sign * hipX,
      y: hipY,
      z: 0,
      rotateX: hipPitchDeg,
      background: "transparent",
      children: [
        makeCapsule(
          Layer3D,
          `${actor.id}-thigh-${side}`,
          7 * s,
          upperLegLen,
          0,
          upperLegLen * 0.5,
          0,
          surface,
        ),
        Layer.box({
          id: `${actor.id}-calf-pivot-${side}`,
          position: "absolute",
          is3D: true,
          transformStyle: "preserve-3d",
          width: 1,
          height: 1,
          x: 0,
          y: upperLegLen,
          z: 0,
          rotateX: kneePitchDeg,
          background: "transparent",
          children: [
            Layer3D.sphere({
              id: `${actor.id}-knee-${side}`,
              radius: 6 * s,
              x: 0,
              y: 0,
              z: 0,
              ...headAccent,
            }),
            makeCapsule(
              Layer3D,
              `${actor.id}-shin-${side}`,
              5.6 * s,
              lowerLegLen,
              0,
              lowerLegLen * 0.5,
              0,
              headAccent,
            ),
            Layer3D.roundedBox({
              id: `${actor.id}-foot-${side}`,
              width: 10 * s,
              height: 6 * s,
              depth: 20 * s,
              radius: 2 * s,
              x: 0,
              y: lowerLegLen - 3 * s,
              z: -4.5 * s,
              ...headAccent,
            }),
          ],
        }),
      ],
    });
    parts.push(legRoot);
  };

  // In Framefields Y-down, negative rotateX swings a downward limb (+Y) toward front (-Z),
  // and positive rotateX swings backward (+Z). Elbows flex negative; knees flex positive.
  if (isSitting) {
    addArm("l", -18, -8, -52);
    addArm("r", -18, -8, -52);
    addLeg("l", -90, 90);
    addLeg("r", -90, 90);
  } else if (isWalking) {
    addArm("l", -24, -6, -18);
    addArm("r", 22, -6, -12);
    addLeg("l", 22, 18);
    addLeg("r", -24, 10);
  } else if (isPointing) {
    addArm("l", -4, -8, -12);
    addArm("r", -88, -10, -4);
    addLeg("l", -3, 3);
    addLeg("r", 4, 4);
  } else if (isOts) {
    addArm("l", -8, -10, -18);
    addArm("r", -6, -10, -14);
    addLeg("l", 0, 0);
    addLeg("r", 0, 0);
  } else {
    // standing
    addArm("l", 0, -7, -10);
    addArm("r", 0, -7, -10);
    addLeg("l", 0, 0);
    addLeg("r", 0, 0);
  }

  return Layer.box({
    id: actor.id,
    position: "absolute",
    is3D: true,
    transformStyle: "preserve-3d",
    width: 1,
    height: 1,
    x: ax,
    y: ay,
    z: az,
    rotateY: sceneAzimuthToFramefieldsRotateY(actor.facing ?? 0),
    background: "transparent",
    children: parts,
  });
}

function buildSetBlock(ff: any, block: any, pass: RenderPass) {
  const { Layer, Layer3D } = ff;
  const [wM, hM, dM] = block.size as Vec3;
  const w = wM * PIXELS_PER_METER;
  const h = hM * PIXELS_PER_METER;
  const d = dM * PIXELS_PER_METER;
  const [bx, by, bz] = sceneToFramefieldsPos(block.position);
  const surface = surfaceOpts(pass, block.color, block.maskColor);
  const parts: any[] = [];

  if (block.kind === "backdrop") {
    const backdropSurf =
      pass === "mask"
        ? surfaceOpts("mask", "#000000", "#000000")
        : surfaceOpts(pass, block.color, "#000000");
    parts.push(
      Layer3D.roundedBox({
        id: `${block.id}-panel`,
        width: w,
        height: h,
        depth: Math.max(4, d),
        radius: 0,
        x: 0,
        y: -h * 0.5,
        z: 0,
        ...backdropSurf,
      }),
    );
  } else if (block.kind === "doorway") {
    const doorW = Math.min(w * 0.38, 100);
    const doorH = Math.min(h * 0.78, 210);
    const sideW = Math.max(10, (w - doorW) * 0.5);
    const lintelH = Math.max(10, h - doorH);
    parts.push(
      Layer3D.roundedBox({
        id: `${block.id}-left`,
        width: sideW,
        height: h,
        depth: d,
        radius: 0,
        x: -(doorW * 0.5 + sideW * 0.5),
        y: -h * 0.5,
        z: 0,
        ...surface,
      }),
      Layer3D.roundedBox({
        id: `${block.id}-right`,
        width: sideW,
        height: h,
        depth: d,
        radius: 0,
        x: doorW * 0.5 + sideW * 0.5,
        y: -h * 0.5,
        z: 0,
        ...surface,
      }),
      Layer3D.roundedBox({
        id: `${block.id}-lintel`,
        width: doorW,
        height: lintelH,
        depth: d,
        radius: 0,
        x: 0,
        y: -(doorH + lintelH * 0.5),
        z: 0,
        ...surface,
      }),
    );
  } else if (block.kind === "table") {
    const topThick = Math.min(8, h * 0.12);
    const legH = Math.max(10, h - topThick);
    const legR = Math.max(3, Math.min(w, d) * 0.045);
    parts.push(
      Layer3D.roundedBox({
        id: `${block.id}-top`,
        width: w,
        height: topThick,
        depth: d,
        radius: 2,
        x: 0,
        y: -(h - topThick * 0.5),
        z: 0,
        ...surface,
      }),
    );
    const ox = w * 0.42;
    const oz = d * 0.4;
    let idx = 0;
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        parts.push(
          Layer3D.roundedBox({
            id: `${block.id}-leg-${idx++}`,
            width: legR * 2,
            height: legH,
            depth: legR * 2,
            radius: 1,
            x: sx * ox,
            y: -legH * 0.5,
            z: sz * oz,
            ...surface,
          }),
        );
      }
    }
  } else if (block.kind === "chair") {
    const seatY = h * 0.44;
    const seatThick = 5;
    const legW = Math.max(3, w * 0.08);
    parts.push(
      Layer3D.roundedBox({
        id: `${block.id}-seat`,
        width: w,
        height: seatThick,
        depth: d,
        radius: 1.5,
        x: 0,
        y: -seatY,
        z: 0,
        ...surface,
      }),
      Layer3D.roundedBox({
        id: `${block.id}-back`,
        width: w,
        height: h - seatY,
        depth: seatThick,
        radius: 1.5,
        x: 0,
        y: -(seatY + (h - seatY) * 0.5),
        z: d * 0.5 - seatThick * 0.5,
        ...surface,
      }),
    );
    let idx = 0;
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        parts.push(
          Layer3D.roundedBox({
            id: `${block.id}-leg-${idx++}`,
            width: legW,
            height: seatY,
            depth: legW,
            radius: 1,
            x: sx * (w * 0.42),
            y: -seatY * 0.5,
            z: sz * (d * 0.42),
            ...surface,
          }),
        );
      }
    }
  } else if (block.kind === "vehicle") {
    const wheelR = Math.min(36, h * 0.24);
    const bodyH = h * 0.42;
    const cabinH = h * 0.38;
    parts.push(
      Layer3D.roundedBox({
        id: `${block.id}-chassis`,
        width: w,
        height: bodyH,
        depth: d,
        radius: 10,
        x: 0,
        y: -(wheelR * 0.8 + bodyH * 0.5),
        z: 0,
        ...surface,
      }),
      Layer3D.roundedBox({
        id: `${block.id}-cabin`,
        width: w * 0.86,
        height: cabinH,
        depth: d * 0.52,
        radius: 12,
        x: 0,
        y: -(wheelR * 0.8 + bodyH + cabinH * 0.48),
        z: d * 0.06,
        ...surface,
      }),
    );
    const wheelSurf = surfaceOpts(pass, "#1c1f24", block.maskColor);
    let idx = 0;
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        parts.push(
          Layer3D.cylinder({
            id: `${block.id}-wheel-${idx++}`,
            radius: wheelR,
            height: 22,
            segments: 20,
            x: sx * (w * 0.47),
            y: -wheelR,
            z: sz * (d * 0.32),
            rotateZ: 90,
            ...wheelSurf,
          }),
        );
      }
    }
  } else if (block.kind === "stairs") {
    const steps = 6;
    const stepH = h / steps;
    const stepD = d / steps;
    for (let i = 0; i < steps; i++) {
      const colH = stepH * (i + 1);
      parts.push(
        Layer3D.roundedBox({
          id: `${block.id}-step-${i}`,
          width: w,
          height: colH,
          depth: stepD,
          radius: 0,
          x: 0,
          y: -colH * 0.5,
          z: d * 0.5 - stepD * (i + 0.5),
          ...surface,
        }),
      );
    }
  } else if (block.kind === "cylinder") {
    parts.push(
      Layer3D.cylinder({
        id: `${block.id}-cyl`,
        radius: Math.max(w, d) * 0.5,
        height: h,
        segments: 24,
        x: 0,
        y: -h * 0.5,
        z: 0,
        ...surface,
      }),
    );
  } else {
    // wall or box
    parts.push(
      Layer3D.roundedBox({
        id: `${block.id}-mesh`,
        width: w,
        height: h,
        depth: d,
        radius: 0,
        x: 0,
        y: -h * 0.5,
        z: 0,
        ...surface,
      }),
    );
  }

  return Layer.box({
    id: block.id,
    position: "absolute",
    is3D: true,
    transformStyle: "preserve-3d",
    width: 1,
    height: 1,
    x: bx,
    y: by,
    z: bz,
    rotateY: sceneAzimuthToFramefieldsRotateY(block.rotationY ?? 0),
    background: "transparent",
    children: parts,
  });
}

function buildProp(ff: any, prop: any, pass: RenderPass) {
  const { Layer, loadModel3D } = ff;
  const loaded = loadModel3D(prop.src, "auto");
  const modelData = pass === "shaded" ? loaded : stripModelForFlatPass(loaded);
  const [px, py, pz] = sceneToFramefieldsPos(prop.position);
  const [sx, sy, sz] = prop.scale as Vec3;
  const [rx, ry, rz] = (prop.rotation ?? [0, 0, 0]) as Vec3;

  const modelOpts: Record<string, any> = {
    id: `${prop.id}-model`,
    modelData,
    x: 0,
    y: 0,
    z: 0,
    // glTF is Y-up meters; rotateX 180 + scale 100 maps glTF (x,y,z) -> FF (100x,-100y,-100z).
    rotateX: 180,
    scaleX: PIXELS_PER_METER * sx,
    scaleY: PIXELS_PER_METER * sy,
    scaleZ: PIXELS_PER_METER * sz,
  };

  if (pass === "depth") {
    modelOpts.color = "#ffffff";
    modelOpts.material = "unlit";
    modelOpts.castShadow = false;
    modelOpts.outline = false;
  } else if (pass === "mask") {
    modelOpts.color = prop.maskColor;
    modelOpts.material = "unlit";
    modelOpts.castShadow = false;
    modelOpts.outline = false;
  }

  return Layer.box({
    id: prop.id,
    position: "absolute",
    is3D: true,
    transformStyle: "preserve-3d",
    width: 1,
    height: 1,
    x: px,
    y: py,
    z: pz,
    rotateX: rx,
    rotateY: sceneAzimuthToFramefieldsRotateY((prop.rotationY ?? 0) + ry),
    rotateZ: -rz,
    background: "transparent",
    children: [Layer.model(modelOpts)],
  });
}

/**
 * Translates a MasterStage `scene.json` into a standard Framefields `Composition`
 * for `shaded`, semantic ID `mask`, or public-API fog `depth` passes.
 */
export function buildComposition(
  ff: any,
  sceneInput: SceneSpec,
  options: BuildCompositionOptions,
) {
  const scene = normalizeScene(sceneInput);
  const { Composition, Layer, Layer3D, LayerAnimation } = ff;
  const pass = options.pass;
  const cameraMode: CameraMode = options.cameraMode ?? "start";
  const fps = options.fps ?? scene.fps;
  const durationFrames =
    options.durationFrames ??
    Math.max(2, Math.round(scene.durationSec * fps));

  const depthRange = options.depthRange ?? computeDepthRange(scene);
  const { width, height } = scene.resolution;

  const comp = Composition.create({
    width,
    height,
    fps,
    durationFrames,
    backgroundColor: pass === "shaded" ? scene.environment.skyHorizon : "#000000",
    antialias3d: pass === "shaded",
  });

  // Camera setup
  const startEye = sceneToFramefieldsPos(scene.camera.position);
  const startTargetRaw = sceneToFramefieldsPos(scene.camera.target);
  const startTarget = applyStraightVerticalRollGuard(startEye, startTargetRaw, scene.camera.roll);
  const startFov = computeLensFov(scene.camera.lensMm, scene.aspect);

  const activeEnd = scene.endCamera;
  const useEndStatic = cameraMode === "end" && activeEnd !== null;
  const eye = useEndStatic ? sceneToFramefieldsPos(activeEnd.position) : startEye;
  const target = useEndStatic
    ? applyStraightVerticalRollGuard(eye, sceneToFramefieldsPos(activeEnd.target), activeEnd.roll)
    : startTarget;
  const fov = useEndStatic ? computeLensFov(activeEnd.lensMm, scene.aspect) : startFov;
  const roll = useEndStatic ? activeEnd.roll : scene.camera.roll;

  const camLayer = Layer.camera({
    id: "masterstage-camera",
    x: eye[0],
    y: eye[1],
    z: eye[2],
    targetX: target[0],
    targetY: target[1],
    targetZ: target[2],
    fov: fov.vFovDeg,
    roll,
    near: 5,
    far: 50000,
  });

  if (cameraMode === "animate" && activeEnd !== null && durationFrames > 1) {
    const lastFrame = durationFrames - 1;
    if (activeEnd.path === "orbit") {
      const xs: Array<[number, number, string]> = [];
      const ys: Array<[number, number, string]> = [];
      const zs: Array<[number, number, string]> = [];
      const txs: Array<[number, number, string]> = [];
      const tys: Array<[number, number, string]> = [];
      const tzs: Array<[number, number, string]> = [];
      const fovs: Array<[number, number, string]> = [];
      const rolls: Array<[number, number, string]> = [];

      for (let frame = 0; frame <= lastFrame; frame++) {
        const sample = sampleCameraAt(scene, frame / lastFrame);
        const sEye = sceneToFramefieldsPos(sample.position);
        const sTgt = applyStraightVerticalRollGuard(
          sEye,
          sceneToFramefieldsPos(sample.target),
          sample.roll,
        );
        const sFov = computeLensFov(sample.lensMm, scene.aspect).vFovDeg;
        xs.push([frame, sEye[0], "none"]);
        ys.push([frame, sEye[1], "none"]);
        zs.push([frame, sEye[2], "none"]);
        txs.push([frame, sTgt[0], "none"]);
        tys.push([frame, sTgt[1], "none"]);
        tzs.push([frame, sTgt[2], "none"]);
        fovs.push([frame, sFov, "none"]);
        rolls.push([frame, sample.roll, "none"]);
      }

      const anim = LayerAnimation.create()
        .keys("cameraX", xs)
        .keys("cameraY", ys)
        .keys("cameraZ", zs)
        .keys("targetX", txs)
        .keys("targetY", tys)
        .keys("targetZ", tzs)
        .keys("cameraFov", fovs)
        .keys("cameraRoll", rolls);
      camLayer.animate(anim);
    } else {
      const endEye = sceneToFramefieldsPos(activeEnd.position);
      const endTarget = applyStraightVerticalRollGuard(
        endEye,
        sceneToFramefieldsPos(activeEnd.target),
        activeEnd.roll,
      );
      const endFov = computeLensFov(activeEnd.lensMm, scene.aspect);
      const anim = LayerAnimation.create()
        .fromTo("cameraX", startEye[0], endEye[0], { start: 0, end: lastFrame, ease: "none" })
        .fromTo("cameraY", startEye[1], endEye[1], { start: 0, end: lastFrame, ease: "none" })
        .fromTo("cameraZ", startEye[2], endEye[2], { start: 0, end: lastFrame, ease: "none" })
        .fromTo("targetX", startTarget[0], endTarget[0], { start: 0, end: lastFrame, ease: "none" })
        .fromTo("targetY", startTarget[1], endTarget[1], { start: 0, end: lastFrame, ease: "none" })
        .fromTo("targetZ", startTarget[2], endTarget[2], { start: 0, end: lastFrame, ease: "none" })
        .fromTo("cameraFov", startFov.vFovDeg, endFov.vFovDeg, { start: 0, end: lastFrame, ease: "none" })
        .fromTo("cameraRoll", scene.camera.roll, activeEnd.roll, { start: 0, end: lastFrame, ease: "none" });
      camLayer.animate(anim);
    }
  }
  comp.add(camLayer);

  // Environment & lighting per pass
  if (pass === "shaded") {
    comp.add(
      Layer.environment({
        preset: "studio",
        top: scene.environment.skyTop,
        horizon: scene.environment.skyHorizon,
        bottom: scene.environment.skyBottom,
        intensity: scene.environment.ambientIntensity,
        toneMapping: "neutral",
      }),
    );
    const focus = sceneToFramefieldsPos(scene.camera.target);
    for (const light of scene.lights) {
      const [lx, ly, lz] = lightDirFramefields(light.azimuth, light.elevation);
      const dist = 2000;
      comp.add(
        Layer.directionalLight({
          id: `light-${light.id}`,
          color: kelvinToHex(light.kelvin),
          intensity: light.intensity,
          x: focus[0] + lx * dist,
          y: focus[1] + ly * dist,
          z: focus[2] + lz * dist,
          targetX: focus[0],
          targetY: focus[1],
          targetZ: focus[2],
          castShadow: Boolean(light.castShadow),
        }),
      );
    }
  } else if (pass === "depth") {
    comp.add(
      Layer.environment({
        preset: "neutral",
        intensity: 0,
        toneMapping: "none",
        fog: {
          color: "#000000",
          start: depthRange.near * PIXELS_PER_METER,
          end: depthRange.far * PIXELS_PER_METER,
          opacity: 1,
        },
      }),
    );
  }
  // Mask pass intentionally omits environment & lights for exact unlit semantic ID colors.

  // Floor plane + optional grid
  if (scene.environment.floor) {
    const floorSizePx = scene.environment.floorSize * PIXELS_PER_METER;
    const floorSurf =
      pass === "shaded"
        ? { color: "#22252a", material: "lit" as const, roughness: 0.9, metallic: 0.0, castShadow: false }
        : pass === "mask"
          ? { color: "#000000", material: "unlit" as const, castShadow: false, outline: false }
          : { color: "#ffffff", material: "unlit" as const, castShadow: false, outline: false };
    comp.add(
      Layer3D.roundedBox({
        id: "stage-floor",
        width: floorSizePx,
        height: 4,
        depth: floorSizePx,
        radius: 0,
        x: 0,
        y: 2,
        z: 0,
        ...floorSurf,
      }),
    );
    if (pass === "shaded" && scene.environment.floorGrid) {
      comp.add(
        Layer3D.grid({
          id: "stage-floor-grid",
          width: floorSizePx,
          height: floorSizePx,
          divisions: Math.max(8, Math.round(scene.environment.floorSize)),
          color: "rgba(180, 195, 220, 0.24)",
          lineWidth: 2,
          x: 0,
          y: -0.5,
          z: 0,
        }),
      );
    }
  }

  for (const block of scene.setBlocks) {
    comp.add(buildSetBlock(ff, block, pass));
  }
  for (const prop of scene.props) {
    comp.add(buildProp(ff, prop, pass));
  }
  for (const actor of scene.actors) {
    comp.add(buildActorMannequin(ff, actor, pass));
  }

  return comp;
}
