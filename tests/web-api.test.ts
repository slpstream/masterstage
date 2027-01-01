import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close();
        reject(new Error("Could not allocate port"));
        return;
      }
      const { port } = addr;
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

async function waitForServer(url: string, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.status > 0) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

test("local PHP web UI serves zero-drift core modules, CRUD, validation, prop upload, render, and blocks traversal", async () => {
  const tmpShots = await fs.mkdtemp(path.join(os.tmpdir(), "masterstage-web-"));
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const phpProc = spawn("php", ["-S", `127.0.0.1:${port}`, "-t", "web", "web/router.php"], {
    cwd: rootDir,
    env: {
      ...process.env,
      MASTERSTAGE_SHOTS_DIR: tmpShots,
      MASTERSTAGE_NODE_BIN: process.execPath,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  try {
    await waitForServer(`${baseUrl}/`);

    // 1. HTML shell + byte-identical zero-drift src/ modules
    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes("app.js"));

    for (const rel of ["schema.js", "prompt-compiler.js"]) {
      const res = await fetch(`${baseUrl}/src/${rel}`);
      assert.equal(res.status, 200);
      const served = await res.text();
      const disk = await fs.readFile(path.join(rootDir, "src", rel), "utf8");
      assert.equal(served, disk, `/src/${rel} must match disk byte-for-byte`);
    }

    // 2. list_shots auto-seeds sh010
    const listRes = await fetch(`${baseUrl}/api.php?action=list_shots`);
    assert.equal(listRes.status, 200);
    const listJson: any = await listRes.json();
    assert.ok(listJson.shots.some((s: any) => s.id === "sh010"));

    // 3. new_shot
    const newRes = await fetch(`${baseUrl}/api.php?action=new_shot`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: "sh020", preset: "hero-closeup" }),
    });
    assert.equal(newRes.status, 200);

    // 4. get_shot & valid save_shot + invalid 422
    const getRes = await fetch(`${baseUrl}/api.php?action=get_shot&id=sh020`);
    assert.equal(getRes.status, 200);
    const getJson: any = await getRes.json();
    getJson.scene.resolution = { width: 320, height: 180 };
    const saveOk = await fetch(`${baseUrl}/api.php?action=save_shot&id=sh020`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scene: getJson.scene }),
    });
    assert.equal(saveOk.status, 200);

    const saveBad = await fetch(`${baseUrl}/api.php?action=save_shot&id=sh020`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scene: { camera: { position: [0, 0, 0], target: [0, 0, 0], lensMm: 999 } } }),
    });
    assert.equal(saveBad.status, 422);

    // 5. upload_prop accepts .glb and rejects .php
    const validForm = new FormData();
    validForm.append("file", new Blob([Buffer.from("glTFtest")], { type: "model/gltf-binary" }), "chair.glb");
    const upOk = await fetch(`${baseUrl}/api.php?action=upload_prop&id=sh020`, { method: "POST", body: validForm });
    assert.equal(upOk.status, 200);
    const upJson: any = await upOk.json();
    assert.equal(upJson.filename, "chair.glb");

    const badForm = new FormData();
    badForm.append("file", new Blob(["<?php echo 1; ?>"], { type: "text/plain" }), "evil.php");
    const upBad = await fetch(`${baseUrl}/api.php?action=upload_prop&id=sh020`, { method: "POST", body: badForm });
    assert.equal(upBad.status, 400);

    // 6. Render shot & fetch /shots/sh020/start.png
    const renderRes = await fetch(`${baseUrl}/api.php?action=render&id=sh020`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ skipVideo: true, skipGlb: true }),
    });
    assert.equal(renderRes.status, 200);
    const renderJson: any = await renderRes.json();
    assert.equal(renderJson.ok, true);
    assert.ok(renderJson.artifacts["start.png"]);

    const pngRes = await fetch(`${baseUrl}${renderJson.artifacts["start.png"]}`);
    assert.equal(pngRes.status, 200);
    const pngBuf = Buffer.from(await pngRes.arrayBuffer());
    assert.deepEqual(pngBuf.subarray(0, 8), PNG_MAGIC);

    // 7. Path traversal blocked
    const travRes = await fetch(`${baseUrl}/shots/../src/cli.ts`);
    assert.ok(travRes.status === 403 || travRes.status === 404, `expected 403/404, got ${travRes.status}`);
  } finally {
    phpProc.kill();
    await fs.rm(tmpShots, { recursive: true, force: true });
  }
});
