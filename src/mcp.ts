#!/usr/bin/env node
/**
 * MasterStage Phase 3 — Zero-dependency stdio MCP Server (`stage_*` tools).
 *
 * Wraps the shared schema/compiler, read-only `.mastergrade/project.json` loader,
 * and isolated `src/cli.ts render` subprocess (so Dawn/WebGPU handles never
 * destabilize the long-lived stdio transport).
 *
 * Supports both newline-delimited JSON-RPC and Content-Length framed messages.
 * Writes strictly valid JSON-RPC frames to stdout; diagnostics go to stderr.
 */
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  ACTOR_POSES,
  CAMERA_PATHS,
  LIGHT_ROLES,
  PRESET_NAMES,
  SET_BLOCK_KINDS,
  getPresetScene,
  normalizeScene,
  validateScene,
  SceneValidationError,
} from "./schema.js";
import { compilePrompt } from "./prompt-compiler.js";
import { loadMasterGradeProject } from "./project-bridge.ts";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.join(__dirname, "cli.ts");
const PROTOCOL_VERSION = "2024-11-05";

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, any>;
}

const TOOLS = [
  {
    name: "stage_create_shot",
    description: "Create a new MasterStage scene.json file from a built-in shot preset.",
    inputSchema: {
      type: "object",
      properties: {
        scenePath: { type: "string", description: "Output path for scene.json." },
        preset: { type: "string", enum: [...PRESET_NAMES], default: "two-shot-dialogue" },
        id: { type: "string", description: "Optional shot ID override (e.g. sh010)." },
        title: { type: "string", description: "Optional human-readable shot title." },
        projectRoot: { type: "string", description: "Optional MasterGrade film project root." },
      },
      required: ["scenePath"],
    },
  },
  {
    name: "stage_place_actor",
    description: "Add or update an articulated actor mannequin in scene.json.",
    inputSchema: {
      type: "object",
      properties: {
        scenePath: { type: "string" },
        id: { type: "string" },
        position: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3 },
        label: { type: "string" },
        pose: { type: "string", enum: [...ACTOR_POSES] },
        height: { type: "number", minimum: 0.5, maximum: 2.5 },
        facing: { type: "number", description: "Azimuth degrees (0=+Z, positive CCW from +Y)." },
        headYaw: { type: "number", description: "Head yaw offset degrees relative to facing." },
        characterRef: { type: "string", description: "Optional .mastergrade/project.json character id/name." },
        color: { type: "string", description: "Semantic ID hex color #rrggbb." },
        primary: { type: "boolean", description: "Set this actor as primaryActor." },
      },
      required: ["scenePath", "id", "position"],
    },
  },
  {
    name: "stage_set_camera",
    description: "Set start camera or optional endCamera keyframe in scene.json (supports circular orbit arcs via path=\"orbit\" and orbitDeg).",
    inputSchema: {
      type: "object",
      properties: {
        scenePath: { type: "string" },
        position: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3 },
        target: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3 },
        lensMm: { type: "number", minimum: 12, maximum: 300 },
        roll: { type: "number", minimum: -180, maximum: 180 },
        end: { type: "boolean", description: "If true, writes endCamera instead of start camera." },
        path: { type: "string", enum: [...CAMERA_PATHS], description: "Camera interpolation path for endCamera (linear or orbit)." },
        orbitDeg: { type: "number", minimum: -720, maximum: 720, description: "Signed horizontal orbit sweep in degrees for endCamera (positive = CCW from above / orbit-right)." },
      },
      required: ["scenePath"],
    },
  },
  {
    name: "stage_set_lighting",
    description: "Add or update a studio light rig entry in scene.json.",
    inputSchema: {
      type: "object",
      properties: {
        scenePath: { type: "string" },
        id: { type: "string" },
        role: { type: "string", enum: [...LIGHT_ROLES] },
        azimuth: { type: "number" },
        elevation: { type: "number", minimum: -90, maximum: 90 },
        kelvin: { type: "number", minimum: 1500, maximum: 20000 },
        intensity: { type: "number", minimum: 0, maximum: 10 },
        castShadow: { type: "boolean" },
      },
      required: ["scenePath", "id", "role", "azimuth", "elevation"],
    },
  },
  {
    name: "stage_add_block",
    description: "Add or update a parametric set block (wall, doorway, table, chair, vehicle, stairs, box, cylinder, backdrop).",
    inputSchema: {
      type: "object",
      properties: {
        scenePath: { type: "string" },
        id: { type: "string" },
        kind: { type: "string", enum: [...SET_BLOCK_KINDS] },
        position: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3 },
        size: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3 },
        rotationY: { type: "number" },
        label: { type: "string" },
        color: { type: "string" },
        maskColor: { type: "string" },
      },
      required: ["scenePath", "id", "kind", "position"],
    },
  },
  {
    name: "stage_add_prop",
    description: "Add or update an optional .glb/.gltf prop reference in scene.json.",
    inputSchema: {
      type: "object",
      properties: {
        scenePath: { type: "string" },
        id: { type: "string" },
        src: { type: "string", description: "Path to .glb or .gltf file." },
        position: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3 },
        scale: { type: "number", minimum: 0.01 },
        rotationY: { type: "number" },
        label: { type: "string" },
        maskColor: { type: "string" },
      },
      required: ["scenePath", "id", "src", "position"],
    },
  },
  {
    name: "stage_describe_shot",
    description: "Compile deterministic geometry metadata and MasterGrade 6/7-block prompt from scene.json. Optionally enriches characterRef read-only from .mastergrade/project.json.",
    inputSchema: {
      type: "object",
      properties: {
        scenePath: { type: "string" },
        format: { type: "string", enum: ["json", "mastergrade", "both"], default: "both" },
        mode: { type: "string", enum: ["photo", "video"], default: "photo" },
        projectRoot: { type: "string", description: "Optional explicit MasterGrade project root (read-only)." },
      },
      required: ["scenePath"],
    },
  },
  {
    name: "stage_render_shot",
    description: "Render start/end/mask/depth/grid/MP4/GLB/prompt.json headlessly via Framefields WebGPU in an isolated CLI process.",
    inputSchema: {
      type: "object",
      properties: {
        scenePath: { type: "string" },
        outputDir: { type: "string", description: "Defaults to the directory containing scene.json." },
        endPasses: { type: "boolean", default: false },
        skipVideo: { type: "boolean", default: false },
        skipGlb: { type: "boolean", default: false },
        mode: { type: "string", enum: ["photo", "video"], default: "photo" },
        projectRoot: { type: "string" },
        framefieldsDir: { type: "string" },
      },
      required: ["scenePath"],
    },
  },
];

async function readScene(scenePath: string): Promise<any> {
  const raw = JSON.parse(await fs.readFile(path.resolve(scenePath), "utf8"));
  const res = validateScene(raw);
  if (!res.valid) throw new SceneValidationError(res.errors, `Invalid scene "${scenePath}"`);
  return normalizeScene(raw);
}

async function writeScene(scenePath: string, scene: any): Promise<any> {
  const normalized = normalizeScene(scene);
  const abs = path.resolve(scenePath);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, JSON.stringify(normalized, null, 2) + "\n", "utf8");
  return normalized;
}

async function handleToolCall(name: string, args: Record<string, any>): Promise<any> {
  if (name === "stage_create_shot") {
    const scene = getPresetScene(args.preset || "two-shot-dialogue");
    if (args.id) scene.id = String(args.id);
    if (args.title) scene.title = String(args.title);
    if (args.projectRoot) {
      scene.mastergrade = { ...(scene.mastergrade ?? {}), projectRoot: String(args.projectRoot) };
    }
    const saved = await writeScene(args.scenePath, scene);
    return { ok: true, scenePath: path.resolve(args.scenePath), shotId: saved.id, actors: saved.actors.length };
  }

  if (name === "stage_place_actor") {
    const scene = await readScene(args.scenePath);
    const idx = scene.actors.findIndex((a: any) => a.id === args.id);
    const existing = idx >= 0 ? scene.actors[idx] : undefined;
    const next: any = {
      id: args.id,
      label: args.label ?? existing?.label ?? args.id,
      position: args.position,
      height: args.height ?? existing?.height ?? 1.75,
      facing: args.facing ?? existing?.facing ?? 0,
      headYaw: args.headYaw ?? existing?.headYaw ?? 0,
      pose: args.pose ?? existing?.pose ?? "standing",
      ...(existing?.color ? { color: existing.color } : {}),
      ...(args.color ? { color: args.color } : {}),
      ...(existing?.characterRef ? { characterRef: existing.characterRef } : {}),
      ...(args.characterRef ? { characterRef: args.characterRef } : {}),
    };
    if (idx >= 0) scene.actors[idx] = next;
    else scene.actors.push(next);
    if (args.primary) scene.primaryActor = next.id;
    const saved = await writeScene(args.scenePath, scene);
    return { ok: true, scenePath: path.resolve(args.scenePath), actor: saved.actors.find((a: any) => a.id === args.id) };
  }

  if (name === "stage_set_camera") {
    const scene = await readScene(args.scenePath);
    const isEnd = Boolean(args.end);
    const hasOrbitDeg = args.orbitDeg !== undefined;
    if (!(isEnd && hasOrbitDeg) && (args.position === undefined || args.target === undefined)) {
      throw new Error('stage_set_camera requires "position" and "target" unless end=true and orbitDeg is provided.');
    }
    const prev = isEnd ? scene.endCamera ?? scene.camera : scene.camera;
    if (isEnd) {
      const next: any = {
        target: args.target ?? prev.target,
        lensMm: args.lensMm ?? prev.lensMm,
        roll: args.roll ?? prev.roll ?? 0,
      };
      if (args.position !== undefined) {
        next.position = args.position;
      } else if (!hasOrbitDeg) {
        next.position = prev.position;
      }
      if (args.path !== undefined) {
        next.path = args.path;
      } else if (!hasOrbitDeg && scene.endCamera?.path) {
        next.path = scene.endCamera.path;
      }
      if (hasOrbitDeg) {
        next.orbitDeg = args.orbitDeg;
      }
      scene.endCamera = next;
    } else {
      scene.camera = {
        position: args.position,
        target: args.target,
        lensMm: args.lensMm ?? prev.lensMm,
        roll: args.roll ?? prev.roll ?? 0,
      };
    }
    const saved = await writeScene(args.scenePath, scene);
    return {
      ok: true,
      scenePath: path.resolve(args.scenePath),
      cameraType: isEnd ? "endCamera" : "camera",
      camera: isEnd ? saved.endCamera : saved.camera,
    };
  }

  if (name === "stage_set_lighting") {
    const scene = await readScene(args.scenePath);
    const idx = scene.lights.findIndex((l: any) => l.id === args.id);
    const existing = idx >= 0 ? scene.lights[idx] : undefined;
    const next = {
      id: args.id,
      role: args.role,
      azimuth: args.azimuth,
      elevation: args.elevation,
      kelvin: args.kelvin ?? existing?.kelvin ?? 4000,
      intensity: args.intensity ?? existing?.intensity ?? 1.5,
      castShadow: args.castShadow ?? existing?.castShadow ?? args.role === "key",
    };
    if (idx >= 0) scene.lights[idx] = next;
    else scene.lights.push(next);
    await writeScene(args.scenePath, scene);
    return { ok: true, scenePath: path.resolve(args.scenePath), light: next };
  }

  if (name === "stage_add_block") {
    const scene = await readScene(args.scenePath);
    const idx = scene.setBlocks.findIndex((b: any) => b.id === args.id);
    const next: any = {
      id: args.id,
      label: args.label ?? args.id,
      kind: args.kind,
      position: args.position,
      ...(args.size ? { size: args.size } : {}),
      ...(args.rotationY !== undefined ? { rotationY: args.rotationY } : {}),
      ...(args.color ? { color: args.color } : {}),
      ...(args.maskColor ? { maskColor: args.maskColor } : {}),
    };
    if (idx >= 0) scene.setBlocks[idx] = next;
    else scene.setBlocks.push(next);
    const saved = await writeScene(args.scenePath, scene);
    return { ok: true, scenePath: path.resolve(args.scenePath), block: saved.setBlocks.find((b: any) => b.id === args.id) };
  }

  if (name === "stage_add_prop") {
    const scene = await readScene(args.scenePath);
    const idx = scene.props.findIndex((p: any) => p.id === args.id);
    const next: any = {
      id: args.id,
      label: args.label ?? args.id,
      src: args.src,
      position: args.position,
      ...(args.scale !== undefined ? { scale: args.scale } : {}),
      ...(args.rotationY !== undefined ? { rotationY: args.rotationY } : {}),
      ...(args.maskColor ? { maskColor: args.maskColor } : {}),
    };
    if (idx >= 0) scene.props[idx] = next;
    else scene.props.push(next);
    const saved = await writeScene(args.scenePath, scene);
    return { ok: true, scenePath: path.resolve(args.scenePath), prop: saved.props.find((p: any) => p.id === args.id) };
  }

  if (name === "stage_describe_shot") {
    const scene = await readScene(args.scenePath);
    const project = await loadMasterGradeProject({
      projectRoot: args.projectRoot ?? scene.mastergrade?.projectRoot,
      scenePath: args.scenePath,
    });
    const compiled = compilePrompt(scene, {
      mode: args.mode === "video" ? "video" : "photo",
      characters: project.characters,
    });
    if (project.forbiddenNouns.length > 0) {
      compiled.not = Array.from(new Set([...compiled.not, ...project.forbiddenNouns]));
    }
    const format = args.format ?? "both";
    if (format === "mastergrade") {
      return compiled.mastergradeMarkdown;
    }
    if (format === "json") {
      return compiled;
    }
    return {
      projectLoaded: project.exists,
      projectPath: project.path,
      mastergradeMarkdown: compiled.mastergradeMarkdown,
      prompt: compiled,
    };
  }

  if (name === "stage_render_shot") {
    const sceneAbs = path.resolve(args.scenePath);
    const outDir = args.outputDir ? path.resolve(args.outputDir) : path.dirname(sceneAbs);
    const cliArgs = ["render", sceneAbs, "--out", outDir];
    if (args.endPasses) cliArgs.push("--end-passes");
    if (args.skipVideo) cliArgs.push("--skip-video");
    if (args.skipGlb) cliArgs.push("--skip-glb");
    if (args.mode === "video" || args.mode === "photo") cliArgs.push("--mode", args.mode);
    if (args.projectRoot) cliArgs.push("--project-root", String(args.projectRoot));
    if (args.framefieldsDir) cliArgs.push("--framefields-dir", String(args.framefieldsDir));

    const { stdout } = await execFileAsync(process.execPath, [CLI_PATH, ...cliArgs], {
      maxBuffer: 10 * 1024 * 1024,
    });
    const promptPath = path.join(outDir, "prompt.json");
    const prompt = JSON.parse(await fs.readFile(promptPath, "utf8"));
    const entries = await fs.readdir(outDir);
    return {
      ok: true,
      outputDir: outDir,
      files: entries.sort(),
      log: stdout.trim(),
      mastergradeMarkdown: prompt.mastergradeMarkdown,
      prompt,
    };
  }

  throw new Error(`Unknown tool "${name}".`);
}

let useContentLength = false;

function send(msg: Record<string, any>): void {
  const json = JSON.stringify(msg);
  if (useContentLength) {
    const len = Buffer.byteLength(json, "utf8");
    process.stdout.write(`Content-Length: ${len}\r\n\r\n${json}`);
  } else {
    process.stdout.write(json + "\n");
  }
}

async function dispatch(req: JsonRpcRequest): Promise<void> {
  const hasId = req.id !== undefined && req.id !== null;
  try {
    if (req.method === "initialize") {
      send({
        jsonrpc: "2.0",
        id: req.id,
        result: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: {
            name: "masterstage-mcp",
            version: "0.1.0",
          },
        },
      });
      return;
    }

    if (req.method === "notifications/initialized" || req.method === "notifications/cancelled") {
      return;
    }

    if (req.method === "ping") {
      if (hasId) send({ jsonrpc: "2.0", id: req.id, result: {} });
      return;
    }

    if (req.method === "tools/list") {
      send({ jsonrpc: "2.0", id: req.id, result: { tools: TOOLS } });
      return;
    }

    if (req.method === "tools/call") {
      const toolName = String(req.params?.name ?? "");
      const toolArgs = (req.params?.arguments ?? {}) as Record<string, any>;
      try {
        const result = await handleToolCall(toolName, toolArgs);
        const text = typeof result === "string" ? result : JSON.stringify(result, null, 2);
        send({
          jsonrpc: "2.0",
          id: req.id,
          result: {
            content: [{ type: "text", text }],
            isError: false,
          },
        });
      } catch (err) {
        send({
          jsonrpc: "2.0",
          id: req.id,
          result: {
            content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
            isError: true,
          },
        });
      }
      return;
    }

    if (hasId) {
      send({
        jsonrpc: "2.0",
        id: req.id,
        error: { code: -32601, message: `Method not found: ${req.method}` },
      });
    }
  } catch (err) {
    if (hasId) {
      send({
        jsonrpc: "2.0",
        id: req.id,
        error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
      });
    } else {
      console.error("[masterstage-mcp]", err);
    }
  }
}

let buffer = Buffer.alloc(0);

process.stdin.on("data", (chunk: Buffer) => {
  buffer = Buffer.concat([buffer, chunk]);
  while (buffer.length > 0) {
    const headerStart = buffer.indexOf("Content-Length:");
    if (headerStart === 0) {
      useContentLength = true;
      const sep = buffer.indexOf("\r\n\r\n");
      if (sep === -1) return;
      const header = buffer.subarray(0, sep).toString("utf8");
      const m = /Content-Length:\s*(\d+)/i.exec(header);
      if (!m) {
        buffer = buffer.subarray(sep + 4);
        continue;
      }
      const length = parseInt(m[1], 10);
      const total = sep + 4 + length;
      if (buffer.length < total) return;
      const body = buffer.subarray(sep + 4, total).toString("utf8");
      buffer = buffer.subarray(total);
      try {
        void dispatch(JSON.parse(body));
      } catch (err) {
        console.error("[masterstage-mcp] invalid JSON:", err);
      }
    } else {
      const nl = buffer.indexOf("\n");
      if (nl === -1) return;
      const line = buffer.subarray(0, nl).toString("utf8").trim();
      buffer = buffer.subarray(nl + 1);
      if (!line) continue;
      try {
        void dispatch(JSON.parse(line));
      } catch (err) {
        console.error("[masterstage-mcp] invalid JSON line:", err);
      }
    }
  }
});

process.stdin.on("end", () => {
  process.exit(0);
});
