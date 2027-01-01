import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const mcpPath = path.join(rootDir, "src", "mcp.ts");
const nodeBin = process.execPath;

class McpClient {
  private proc;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private buf = "";

  constructor() {
    this.proc = spawn(nodeBin, [mcpPath], { stdio: ["pipe", "pipe", "pipe"] });
    this.proc.stdout.setEncoding("utf8");
    this.proc.stdout.on("data", (chunk: string) => {
      this.buf += chunk;
      while (true) {
        const nl = this.buf.indexOf("\n");
        if (nl === -1) break;
        const line = this.buf.slice(0, nl).trim();
        this.buf = this.buf.slice(nl + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        if (msg.id !== undefined && this.pending.has(msg.id)) {
          const h = this.pending.get(msg.id)!;
          this.pending.delete(msg.id);
          if (msg.error) h.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          else h.resolve(msg.result);
        }
      }
    });
  }

  request(method: string, params: Record<string, any> = {}): Promise<any> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }

  notify(method: string, params: Record<string, any> = {}): void {
    this.proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
  }

  close(): void {
    this.proc.stdin.end();
    this.proc.kill();
  }
}

test("stdio MCP server handles initialize, all 8 stage_* tools, read-only project.json enrichment, render, and errors", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "masterstage-mcp-"));
  const client = new McpClient();

  try {
    const init = await client.request("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "test-client", version: "1.0.0" },
    });
    assert.equal(init.serverInfo.name, "masterstage-mcp");
    client.notify("notifications/initialized");

    const list = await client.request("tools/list");
    const toolNames = list.tools.map((t: any) => t.name).sort();
    assert.deepEqual(toolNames, [
      "stage_add_block",
      "stage_add_prop",
      "stage_create_shot",
      "stage_describe_shot",
      "stage_place_actor",
      "stage_render_shot",
      "stage_set_camera",
      "stage_set_lighting",
    ]);

    // Seed a mock .mastergrade/project.json (verify read-only non-mutation)
    const mgDir = path.join(tmpDir, ".mastergrade");
    await fs.mkdir(mgDir, { recursive: true });
    const projectJsonPath = path.join(mgDir, "project.json");
    const projectPayload = JSON.stringify(
      {
        name: "Test Film",
        characters: [
          {
            id: "detective",
            name: "Detective Vance",
            identity: "weathered trench coat, steady eyes",
            refs: [],
          },
        ],
        house_style: {},
        forbidden_nouns: ["microphone", "boom pole"],
        custom_presets: [],
      },
      null,
      2,
    );
    await fs.writeFile(projectJsonPath, projectPayload, "utf8");

    const scenePath = path.join(tmpDir, "shots", "sh010", "scene.json");

    // 1. Create shot
    const createRes = await client.request("tools/call", {
      name: "stage_create_shot",
      arguments: { scenePath, preset: "two-shot-dialogue", id: "sh010" },
    });
    assert.equal(createRes.isError, false);

    // 2. Place actor with characterRef
    const actorRes = await client.request("tools/call", {
      name: "stage_place_actor",
      arguments: {
        scenePath,
        id: "actor-a",
        position: [-0.9, 0, 0.2],
        pose: "standing",
        facing: 70,
        characterRef: "detective",
        primary: true,
      },
    });
    assert.equal(actorRes.isError, false);

    // 3. Set camera & lighting & block
    const camRes = await client.request("tools/call", {
      name: "stage_set_camera",
      arguments: { scenePath, position: [0, 1.45, 5.0], target: [0, 1.15, 0], lensMm: 35 },
    });
    assert.equal(camRes.isError, false);

    const lightRes = await client.request("tools/call", {
      name: "stage_set_lighting",
      arguments: { scenePath, id: "key", role: "key", azimuth: -45, elevation: 30, kelvin: 3400, intensity: 1.9, castShadow: true },
    });
    assert.equal(lightRes.isError, false);

    const blockRes = await client.request("tools/call", {
      name: "stage_add_block",
      arguments: { scenePath, id: "crate-1", kind: "box", position: [-1.5, 0, -1.2], size: [0.6, 0.6, 0.6] },
    });
    assert.equal(blockRes.isError, false);

    // 4. Describe shot with explicit projectRoot (enriches Detective Vance + forbidden nouns)
    const descRes = await client.request("tools/call", {
      name: "stage_describe_shot",
      arguments: { scenePath, format: "both", mode: "photo", projectRoot: tmpDir },
    });
    assert.equal(descRes.isError, false);
    const descData = JSON.parse(descRes.content[0].text);
    assert.equal(descData.projectLoaded, true);
    assert.ok(descData.mastergradeMarkdown.includes("Detective Vance"));
    assert.ok(descData.mastergradeMarkdown.includes("## Subject:"));
    assert.ok(descData.mastergradeMarkdown.includes("## Physics / Dynamics:"));
    assert.doesNotMatch(descData.mastergradeMarkdown, /\b(?:do not|don't|dont|never|without|not|no)\b/i);
    assert.ok(descData.prompt.not.includes("microphone"));
    assert.ok(descData.prompt.not.includes("boom pole"));

    // Verify project.json was NOT modified
    const afterProjectPayload = await fs.readFile(projectJsonPath, "utf8");
    assert.equal(afterProjectPayload, projectPayload);

    // 5. Render shot (skip video/glb for speed)
    const renderDir = path.join(tmpDir, "shots", "sh010");
    const renderRes = await client.request("tools/call", {
      name: "stage_render_shot",
      arguments: { scenePath, outputDir: renderDir, skipVideo: true, skipGlb: true, projectRoot: tmpDir },
    });
    assert.equal(renderRes.isError, false);
    const renderData = JSON.parse(renderRes.content[0].text);
    for (const expected of ["start.png", "mask.png", "depth.png", "prompt.json"]) {
      assert.ok(renderData.files.includes(expected), `missing ${expected} in ${JSON.stringify(renderData.files)}`);
    }

    // 6. Circular orbit endCamera without position/target + behind-camera prop culling
    const orbitRes = await client.request("tools/call", {
      name: "stage_set_camera",
      arguments: { scenePath, end: true, path: "orbit", orbitDeg: 180 },
    });
    assert.equal(orbitRes.isError, false);
    const orbitData = JSON.parse(orbitRes.content[0].text);
    assert.equal(orbitData.cameraType, "endCamera");
    assert.equal(orbitData.camera.path, "orbit");
    assert.equal(orbitData.camera.orbitDeg, 180);

    const propRes = await client.request("tools/call", {
      name: "stage_add_prop",
      arguments: { scenePath, id: "rear-tv-cam", label: "Rear TV Camera", src: "tv.glb", position: [0, 0, 8] },
    });
    assert.equal(propRes.isError, false);

    const orbitDescRes = await client.request("tools/call", {
      name: "stage_describe_shot",
      arguments: { scenePath, format: "both", mode: "video", projectRoot: tmpDir },
    });
    assert.equal(orbitDescRes.isError, false);
    const orbitDesc = JSON.parse(orbitDescRes.content[0].text);
    assert.equal(orbitDesc.prompt.cameraMove.path, "orbit");
    assert.equal(orbitDesc.prompt.cameraMove.type, "orbit-right");
    assert.equal(orbitDesc.prompt.props.find((p: any) => p.id === "rear-tv-cam").inFrame, false);
    assert.ok(!orbitDesc.mastergradeMarkdown.includes("Rear TV Camera"));

    // 7. Invalid input returns isError: true cleanly
    const badRes = await client.request("tools/call", {
      name: "stage_set_camera",
      arguments: { scenePath, position: [0, 0, 0], target: [0, 0, 0], lensMm: 999 },
    });
    assert.equal(badRes.isError, true);
    assert.match(badRes.content[0].text, /lensMm|separated/i);
  } finally {
    client.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
