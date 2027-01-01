# Installing MasterStage Locally

MasterStage has **zero npm dependencies of its own** and requires **no build step**. You only need **Node.js ≥ 22.19.0** and a local copy of **[Framefields](https://github.com/gatewai-dev/framefields)** to render 3D scenes headlessly on your GPU (or CPU via Mesa `lavapipe`).

If you also want the interactive 2D + 3D Live-Render Web UI (`http://127.0.0.1:8085/`), install **PHP ≥ 8.1**.

---

## 1. Prerequisites

| Requirement | Notes |
| :--- | :--- |
| **Node.js ≥ 22.19.0** | Native TypeScript type-stripping runs `src/*.ts` directly without compilation. Verify with `node -v`. |
| **Framefields `3.0.2`** | Tested at commit `92fd5b84` (Apache-2.0). Upstream is beta — pin to the tested release/commit if a newer commit changes public APIs. |
| **GPU / Vulkan / Metal / D3D12** | Used natively by Framefields's Dawn/WebGPU renderer. On headless Linux without a GPU, install Mesa `lavapipe` (`mesa-vulkan-drivers`). |
| **PHP ≥ 8.1** *(optional)* | Only required for `./run_local.sh` (local 2D canvas + live 3D render UI). |

---

## 2. Directory Layout (Recommended)

Cloning `framefields` and `masterstage` side-by-side lets MasterStage auto-discover Framefields with zero extra configuration:

```text
workspace/
├── framefields/      # https://github.com/gatewai-dev/framefields (built)
└── masterstage/      # This repository
```

MasterStage automatically checks these locations (in order) when `FRAMEFIELDS_DIR` is not set:
1. `../framefields/packages/framefields`
2. `../frames/packages/framefields`
3. `./node_modules/framefields`
4. `../node_modules/framefields`

If you keep Framefields somewhere else, set `FRAMEFIELDS_DIR` to either the **repo root** or **`packages/framefields`**.

---

## 3. Set Up Framefields

### Option A: Clone & build from source (recommended)

```bash
git clone https://github.com/gatewai-dev/framefields.git
cd framefields
# Optional: check out the commit tested with MasterStage 0.1.0
git checkout 92fd5b84

pnpm install
pnpm run build
```

Verify that `packages/framefields/dist/index.mjs` exists.

### Option B: Install from npm in a sibling folder

If you prefer installing the published `framefields` package instead of cloning the monorepo:

```bash
mkdir -p ../framefields-pkg && cd ../framefields-pkg
npm init -y
npm install framefields@3.0.2
export FRAMEFIELDS_DIR="$(pwd)/node_modules/framefields"
```

---

## 4. Download or Clone MasterStage

```bash
git clone https://github.com/slpstream/masterstage.git
cd masterstage
```

*(Or extract the downloaded MasterStage release archive into your workspace.)*

MasterStage does **not** need `npm install` or a build step.

---

## 5. Verify the CLI & Headless Renderer

```bash
# 1. Confirm schema & prompt compiler work (no GPU required)
node --test --test-reporter=spec tests/schema.test.js tests/prompt-compiler.test.js

# 2. Generate a sample shot and inspect the deterministic MasterGrade prompt
node src/cli.ts new shots/sh010/scene.json --preset two-shot-dialogue --id sh010
node src/cli.ts describe shots/sh010/scene.json --format mastergrade --mode photo

# 3. Render 3D passes via Framefields (set FRAMEFIELDS_DIR if not side-by-side)
node src/cli.ts render shots/sh010/scene.json --out shots/sh010
```

Expected artifacts in `shots/sh010/`:
`start.png`, `end.png`, `grid.png`, `mask.png`, `depth.png`, `preview.mp4`, `scene.glb`, `prompt.json`.

---

## 6. Run the Local Live-Render UI (Optional)

Requires **PHP ≥ 8.1**:

```bash
./run_local.sh
```

Then open `http://127.0.0.1:8085/`.

If Framefields is not in a sibling directory, pass `FRAMEFIELDS_DIR`:

```bash
FRAMEFIELDS_DIR=/path/to/framefields/packages/framefields ./run_local.sh
```

### Environment Variables

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `FRAMEFIELDS_DIR` | auto-discovered | Path to Framefields repo root or `packages/framefields` |
| `MASTERSTAGE_NODE_BIN` | `node` (or newest nvm Node 22+) | Explicit Node.js ≥ 22.19.0 binary used by `web/api.php` |
| `MASTERSTAGE_SHOTS_DIR` | `./shots` | Directory where the local UI stores shot folders and renders |
| `MASTERSTAGE_PROJECT` | unset | Optional default MasterGrade project root (read-only `.mastergrade/project.json`) |
| `PORT` | `8085` | Local port for `./run_local.sh` |

> **Security notice:** `web/index.php` and `web/api.php` only allow loopback requests (`127.0.0.1` / `::1`). Never set `MASTERSTAGE_ALLOW_REMOTE=1` or bind to `0.0.0.0` without placing the server behind TLS and authentication (see [deploy/nginx-masterstage.conf](deploy/nginx-masterstage.conf)).

---

## 7. Connect via MCP (Optional)

To drive MasterStage from Claude Code, Antigravity, Cursor, or another MCP client (optionally paired with `mastergrade-mcp`), see **[MCP.md](MCP.md)**.

---

## 8. Troubleshooting

- **`Framefields entry not found at ".../dist/index.mjs"`**
  - Ensure Framefields has been built (`pnpm run build`) and `FRAMEFIELDS_DIR` points to either the `framefields` repo root or `packages/framefields` containing `dist/index.mjs`.
- **TypeScript syntax error on startup (`ERR_UNKNOWN_FILE_EXTENSION` or stripping error)**
  - Upgrade to **Node.js ≥ 22.19.0** (`node -v`). If you use `nvm`, make sure `MASTERSTAGE_NODE_BIN` points to your Node 22+ binary when running the PHP UI or MCP server.
- **Linux headless / no GPU**
  - Install Mesa Vulkan CPU rendering (`sudo apt install mesa-vulkan-drivers`) so Dawn/WebGPU can fall back to `lavapipe`.
- **Using MasterStage with MasterGrade Portal**
  - On `mastergrade.pro`, open **Studio Portal → Stage** to block shots in the browser with zero install, click **Open in Workbench** to pass the deterministic prompt directly into the MasterGrade Workbench, or download your `scene.json` (`Export JSON`) and render it locally with `node src/cli.ts render scene.json --out out/`.
