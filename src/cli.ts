#!/usr/bin/env node
import fs from "node:fs/promises";
import path from "node:path";
import {
  PRESET_NAMES,
  SceneValidationError,
  getPresetScene,
  normalizeScene,
  validateScene,
  type SceneSpec,
  type Vec3,
} from "./schema.js";
import { compilePrompt } from "./prompt-compiler.js";
import { loadMasterGradeProject } from "./project-bridge.ts";
import { renderShot } from "./render.ts";

interface ParsedArgs {
  positionals: string[];
  flags: Record<string, string | boolean>;
}

function parseArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      if (eq !== -1) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      } else {
        const key = arg.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith("--")) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positionals.push(arg);
    }
  }
  return { positionals, flags };
}

function parseVec3(raw: string | boolean | undefined, name: string): Vec3 {
  if (typeof raw !== "string") {
    throw new Error(`Flag --${name} expects "x,y,z".`);
  }
  const parts = raw.split(",").map((s) => Number(s.trim()));
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) {
    throw new Error(`Flag --${name}="${raw}" must be three finite numbers "x,y,z".`);
  }
  return [parts[0], parts[1], parts[2]];
}

function parseNum(raw: string | boolean | undefined, name: string): number {
  const n = Number(raw);
  if (typeof raw !== "string" || !Number.isFinite(n)) {
    throw new Error(`Flag --${name} must be a finite number.`);
  }
  return n;
}

async function readSceneFile(filePath: string): Promise<any> {
  const text = await fs.readFile(path.resolve(filePath), "utf8");
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`Invalid JSON in "${filePath}": ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function writeSceneFile(filePath: string, scene: SceneSpec): Promise<void> {
  const normalized = normalizeScene(scene);
  const abs = path.resolve(filePath);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, JSON.stringify(normalized, null, 2) + "\n", "utf8");
}

function printUsage(): void {
  console.log(`MasterStage CLI v0.1.0

Usage:
  masterstage new <out/scene.json> [--preset <name>] [--id <shotId>] [--title <title>]
  masterstage validate <scene.json>
  masterstage describe <scene.json> [--format json|markdown|mastergrade] [--mode photo|video] [--project-root <dir>]
  masterstage place-actor <scene.json> --id <id> --pos x,y,z [--pose standing] [--height 1.75] [--facing 0] [--head-yaw 0] [--character-ref <ref>] [--label <label>] [--primary]
  masterstage set-camera <scene.json> --pos x,y,z --target x,y,z [--lens 35] [--roll 0] [--end] [--path linear|orbit] [--orbit-deg <deg>]
  masterstage set-lighting <scene.json> --id <id> --role key --azimuth -40 --elevation 30 [--kelvin 3600] [--intensity 1.8] [--shadow true|false]
  masterstage add-block <scene.json> --id <id> --kind wall --pos x,y,z [--size w,h,d] [--rotation-y 0] [--color #rrggbb]
  masterstage add-prop <scene.json> --id <id> --src <file.glb> --pos x,y,z [--scale 1] [--rotation-y 0]
  masterstage render <scene.json> [--out <dir>] [--end-passes] [--skip-video] [--skip-glb] [--framefields-dir <dir>] [--mode photo|video] [--project-root <dir>]
  masterstage list [--presets]
`);
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  if (!command || command === "help" || command === "--help" || command === "-h") {
    printUsage();
    return;
  }

  const { positionals, flags } = parseArgs(rest);

  if (command === "list") {
    if (flags.presets || positionals.length === 0) {
      console.log(PRESET_NAMES.join("\n"));
      return;
    }
    const dir = path.resolve(positionals[0]);
    const entries = await fs.readdir(dir, { withFileTypes: true });
    const shots = entries.filter((e) => e.isDirectory()).map((e) => e.name).sort();
    for (const s of shots) console.log(s);
    return;
  }

  if (command === "new") {
    const outPath = positionals[0];
    if (!outPath) throw new Error("Usage: masterstage new <out/scene.json> [--preset <name>]");
    const presetName = typeof flags.preset === "string" ? flags.preset : "two-shot-dialogue";
    const scene = getPresetScene(presetName);
    if (typeof flags.id === "string") scene.id = flags.id;
    if (typeof flags.title === "string") scene.title = flags.title;
    await writeSceneFile(outPath, scene);
    console.log(`Created ${path.resolve(outPath)} from preset "${presetName}".`);
    return;
  }

  if (command === "validate") {
    const filePath = positionals[0];
    if (!filePath) throw new Error("Usage: masterstage validate <scene.json>");
    const raw = await readSceneFile(filePath);
    const result = validateScene(raw);
    if (!result.valid) {
      throw new SceneValidationError(result.errors, `Invalid scene "${filePath}"`);
    }
    console.log(`Valid scene.json: ${path.resolve(filePath)}`);
    return;
  }

  if (command === "describe") {
    const filePath = positionals[0];
    if (!filePath) throw new Error("Usage: masterstage describe <scene.json> [--format json|markdown|mastergrade]");
    const raw = await readSceneFile(filePath);
    const mode = flags.mode === "video" ? "video" : flags.mode === "photo" ? "photo" : undefined;
    const explicitProjectRoot =
      typeof flags["project-root"] === "string"
        ? flags["project-root"]
        : typeof raw?.mastergrade?.projectRoot === "string"
          ? raw.mastergrade.projectRoot
          : undefined;
    const project =
      explicitProjectRoot !== undefined
        ? await loadMasterGradeProject({ projectRoot: explicitProjectRoot, scenePath: filePath })
        : null;
    const compiled = compilePrompt(raw, {
      mode,
      characters: project?.characters,
    });
    if (project?.forbiddenNouns?.length) {
      compiled.not = Array.from(new Set([...compiled.not, ...project.forbiddenNouns]));
    }
    const format = typeof flags.format === "string" ? flags.format : "json";
    if (format === "mastergrade" || format === "markdown") {
      console.log(compiled.mastergradeMarkdown);
    } else if (format === "summary") {
      console.log(compiled.summary);
    } else if (format === "json") {
      console.log(JSON.stringify(compiled, null, 2));
    } else {
      throw new Error(`Unknown --format "${format}". Use json, markdown, mastergrade, or summary.`);
    }
    return;
  }

  if (command === "place-actor") {
    const filePath = positionals[0];
    if (!filePath || typeof flags.id !== "string") {
      throw new Error("Usage: masterstage place-actor <scene.json> --id <id> --pos x,y,z");
    }
    const scene = normalizeScene(await readSceneFile(filePath));
    const idx = scene.actors.findIndex((a: any) => a.id === flags.id);
    const existing = idx >= 0 ? scene.actors[idx] : undefined;
    const next: any = {
      id: flags.id,
      label: typeof flags.label === "string" ? flags.label : existing?.label ?? flags.id,
      position: flags.pos !== undefined ? parseVec3(flags.pos, "pos") : existing?.position ?? [0, 0, 0],
      height: flags.height !== undefined ? parseNum(flags.height, "height") : existing?.height ?? 1.75,
      facing: flags.facing !== undefined ? parseNum(flags.facing, "facing") : existing?.facing ?? 0,
      headYaw: flags["head-yaw"] !== undefined ? parseNum(flags["head-yaw"], "head-yaw") : existing?.headYaw ?? 0,
      pose: typeof flags.pose === "string" ? flags.pose : existing?.pose ?? "standing",
      ...(existing?.color ? { color: existing.color } : {}),
      ...(typeof flags.color === "string" ? { color: flags.color } : {}),
      ...(existing?.characterRef ? { characterRef: existing.characterRef } : {}),
      ...(typeof flags["character-ref"] === "string" ? { characterRef: flags["character-ref"] } : {}),
    };
    if (idx >= 0) scene.actors[idx] = next;
    else scene.actors.push(next);
    if (flags.primary) scene.primaryActor = next.id;
    await writeSceneFile(filePath, scene);
    console.log(`Updated actor "${next.id}" in ${path.resolve(filePath)}.`);
    return;
  }

  if (command === "set-camera") {
    const filePath = positionals[0];
    if (!filePath) {
      throw new Error(
        "Usage: masterstage set-camera <scene.json> --pos x,y,z --target x,y,z [--lens 35] [--end] [--path linear|orbit] [--orbit-deg <deg>]",
      );
    }
    const scene = normalizeScene(await readSceneFile(filePath));
    const isEnd = Boolean(flags.end);
    const prev = isEnd ? scene.endCamera ?? scene.camera : scene.camera;
    if (isEnd) {
      const orbitDeg = flags["orbit-deg"] !== undefined ? parseNum(flags["orbit-deg"], "orbit-deg") : undefined;
      const pathMode = typeof flags.path === "string" ? flags.path : undefined;
      const next: any = {
        target: flags.target !== undefined ? parseVec3(flags.target, "target") : prev.target,
        lensMm: flags.lens !== undefined ? parseNum(flags.lens, "lens") : prev.lensMm,
        roll: flags.roll !== undefined ? parseNum(flags.roll, "roll") : prev.roll,
      };
      if (flags.pos !== undefined) {
        next.position = parseVec3(flags.pos, "pos");
      } else if (orbitDeg === undefined) {
        next.position = prev.position;
      }
      if (pathMode !== undefined) {
        next.path = pathMode;
      } else if (orbitDeg === undefined && scene.endCamera?.path) {
        next.path = scene.endCamera.path;
      }
      if (orbitDeg !== undefined) {
        next.orbitDeg = orbitDeg;
      }
      scene.endCamera = next;
    } else {
      scene.camera = {
        position: flags.pos !== undefined ? parseVec3(flags.pos, "pos") : prev.position,
        target: flags.target !== undefined ? parseVec3(flags.target, "target") : prev.target,
        lensMm: flags.lens !== undefined ? parseNum(flags.lens, "lens") : prev.lensMm,
        roll: flags.roll !== undefined ? parseNum(flags.roll, "roll") : prev.roll,
      };
    }
    await writeSceneFile(filePath, scene);
    console.log(`Updated ${isEnd ? "endCamera" : "camera"} in ${path.resolve(filePath)}.`);
    return;
  }

  if (command === "set-lighting") {
    const filePath = positionals[0];
    if (!filePath || typeof flags.id !== "string") {
      throw new Error("Usage: masterstage set-lighting <scene.json> --id <id> --role key --azimuth -40 --elevation 30");
    }
    const scene = normalizeScene(await readSceneFile(filePath));
    const idx = scene.lights.findIndex((l: any) => l.id === flags.id);
    const existing = idx >= 0 ? scene.lights[idx] : undefined;
    const next: any = {
      id: flags.id,
      role: typeof flags.role === "string" ? flags.role : existing?.role ?? "key",
      azimuth: flags.azimuth !== undefined ? parseNum(flags.azimuth, "azimuth") : existing?.azimuth ?? -40,
      elevation: flags.elevation !== undefined ? parseNum(flags.elevation, "elevation") : existing?.elevation ?? 30,
      kelvin: flags.kelvin !== undefined ? parseNum(flags.kelvin, "kelvin") : existing?.kelvin ?? 4000,
      intensity: flags.intensity !== undefined ? parseNum(flags.intensity, "intensity") : existing?.intensity ?? 1.5,
      castShadow:
        flags.shadow !== undefined
          ? flags.shadow === true || flags.shadow === "true"
          : existing?.castShadow ?? false,
    };
    if (idx >= 0) scene.lights[idx] = next;
    else scene.lights.push(next);
    await writeSceneFile(filePath, scene);
    console.log(`Updated light "${next.id}" in ${path.resolve(filePath)}.`);
    return;
  }

  if (command === "add-block") {
    const filePath = positionals[0];
    if (!filePath || typeof flags.id !== "string" || typeof flags.kind !== "string") {
      throw new Error("Usage: masterstage add-block <scene.json> --id <id> --kind <kind> --pos x,y,z");
    }
    const scene = normalizeScene(await readSceneFile(filePath));
    const block: any = {
      id: flags.id,
      kind: flags.kind,
      position: flags.pos !== undefined ? parseVec3(flags.pos, "pos") : [0, 0, 0],
      ...(flags.size !== undefined ? { size: parseVec3(flags.size, "size") } : {}),
      ...(flags["rotation-y"] !== undefined ? { rotationY: parseNum(flags["rotation-y"], "rotation-y") } : {}),
      ...(typeof flags.color === "string" ? { color: flags.color } : {}),
      ...(typeof flags.label === "string" ? { label: flags.label } : {}),
    };
    const idx = scene.setBlocks.findIndex((b: any) => b.id === block.id);
    if (idx >= 0) scene.setBlocks[idx] = block;
    else scene.setBlocks.push(block);
    await writeSceneFile(filePath, scene);
    console.log(`Updated set block "${block.id}" in ${path.resolve(filePath)}.`);
    return;
  }

  if (command === "add-prop") {
    const filePath = positionals[0];
    if (!filePath || typeof flags.id !== "string" || typeof flags.src !== "string") {
      throw new Error("Usage: masterstage add-prop <scene.json> --id <id> --src <file.glb> --pos x,y,z");
    }
    const scene = normalizeScene(await readSceneFile(filePath));
    const prop: any = {
      id: flags.id,
      src: flags.src,
      position: flags.pos !== undefined ? parseVec3(flags.pos, "pos") : [0, 0, 0],
      ...(flags.scale !== undefined
        ? { scale: flags.scale.toString().includes(",") ? parseVec3(flags.scale, "scale") : parseNum(flags.scale, "scale") }
        : {}),
      ...(flags["rotation-y"] !== undefined ? { rotationY: parseNum(flags["rotation-y"], "rotation-y") } : {}),
      ...(typeof flags.label === "string" ? { label: flags.label } : {}),
    };
    const idx = scene.props.findIndex((p: any) => p.id === prop.id);
    if (idx >= 0) scene.props[idx] = prop;
    else scene.props.push(prop);
    await writeSceneFile(filePath, scene);
    console.log(`Updated prop "${prop.id}" in ${path.resolve(filePath)}.`);
    return;
  }

  if (command === "render") {
    const filePath = positionals[0];
    if (!filePath) throw new Error("Usage: masterstage render <scene.json> [--out <dir>] [--end-passes]");
    const scene = await readSceneFile(filePath);
    const outDir = typeof flags.out === "string" ? flags.out : path.dirname(path.resolve(filePath));
    const mode = flags.mode === "video" ? "video" : flags.mode === "photo" ? "photo" : undefined;
    const explicitProjectRoot =
      typeof flags["project-root"] === "string"
        ? flags["project-root"]
        : typeof scene?.mastergrade?.projectRoot === "string"
          ? scene.mastergrade.projectRoot
          : undefined;
    const project =
      explicitProjectRoot !== undefined
        ? await loadMasterGradeProject({ projectRoot: explicitProjectRoot, scenePath: filePath })
        : null;
    const sceneForRender = project?.forbiddenNouns?.length
      ? {
          ...scene,
          not: Array.from(new Set([...(Array.isArray(scene.not) ? scene.not : []), ...project.forbiddenNouns])),
        }
      : scene;
    const result = await renderShot(sceneForRender, {
      outputDir: outDir,
      framefieldsDir: typeof flags["framefields-dir"] === "string" ? flags["framefields-dir"] : undefined,
      endPasses: Boolean(flags["end-passes"]),
      skipVideo: Boolean(flags["skip-video"]),
      skipGlb: Boolean(flags["skip-glb"]),
      mode,
      characters: project?.characters,
      onProgress: (msg) => console.log(`[masterstage] ${msg}`),
    });
    console.log(`Rendered ${result.files.length} artifact(s) to ${result.outputDir}`);
    process.exit(0);
  }

  throw new Error(`Unknown command "${command}". Run "masterstage help" for usage.`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
