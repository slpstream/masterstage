<p align="center">
  <img src="assets/img/masterstage.jpg" alt="MasterStage" width="760" />
</p>

<h3 align="center">Agent-first 3D shot-staging companion for Framefields and MasterGrade</h3>

<p align="center">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-caf300.svg?style=flat-square" /></a>
  <img alt="Node.js 22.19+" src="https://img.shields.io/badge/node-22.19%2B-68a063.svg?style=flat-square" />
  <img alt="Framefields 3.0.2" src="https://img.shields.io/badge/framefields-3.0.2%20(Apache--2.0)-4a5568.svg?style=flat-square" />
  <img alt="Zero Electron / Zero Playwright" src="https://img.shields.io/badge/browser%20deps-zero-1b1c16.svg?style=flat-square" />
</p>

---

**MasterStage** turns a single, plain `scene.json` per shot into deterministic **3D conditioning passes** and **camera-derived MasterGrade prompts** — with zero Electron, zero Playwright, zero headless browser, and zero duplicated 3D libraries.

It runs locally alongside [**Framefields**](https://github.com/gatewai-dev/framefields) (Apache-2.0, native Dawn/WebGPU headless rendering) and pairs with [**MasterGrade**](https://mastergrade.pro):

- **In the browser (`mastergrade.pro` Studio Portal):** Use the zero-install 2D blocking pad to compose shots and compile deterministic prompts right inside MasterGrade.
- **Locally (this repo + Framefields):** Render full 3D stills, segmentation masks, ControlNet depth maps, contact sheets, camera-move MP4 animatics, `.glb` blockouts, and run the stdio MCP server for AI agents.

> Read the technical launch announcement and workflow deep dive: **[Launching MasterStage on Production Notes](https://notes.mastergrade.pro/masterstage/)**.

---

## Outputs

Every shot rendered from `scene.json` produces deterministic, high-signal artifacts for image/video models and coding or director agents:

| File | Description |
| :--- | :--- |
| `start.png` | Shaded 3D reference frame from `camera` |
| `end.png` | Shaded end keyframe from `endCamera` (when defined) |
| `grid.png` | Multi-angle / start-to-end contact sheet |
| `mask.png` | Flat unlit semantic ID segmentation mask per actor, block, and prop |
| `depth.png` | Normalized camera-distance depth map (near = white, far = black; ControlNet Depth convention) |
| `end-mask.png` / `end-depth.png` | Optional end-camera mask and depth passes (`--end-passes`) |
| `preview.mp4` | Start → End camera-move animatic video |
| `scene.glb` | Exported 3D blockout for Blender or other DCC tools |
| `prompt.json` | Deterministic geometry metadata + MasterGrade 6/7-block `mastergradeMarkdown` + separate `not[]` |

---

## Quick Start

> Full platform instructions (Linux, macOS, Windows/WSL2, Mesa `lavapipe`, and troubleshooting) are in **[INSTALL.md](INSTALL.md)**.

### 1. Prerequisites

- **Node.js ≥ 22.19.0** (executes `.ts` files natively — no build step or `npm install` needed inside MasterStage)
- **[Framefields](https://github.com/gatewai-dev/framefields)** (`framefields@3.0.2`, tested commit `92fd5b84`) cloned/built alongside MasterStage (`../framefields`) or pointed to via `FRAMEFIELDS_DIR`
- **PHP ≥ 8.1** *(optional — only needed for the local 2D+3D Live-Render Web UI)*

### 2. Local Live-Render UI (`127.0.0.1:8085`)

```bash
./run_local.sh
```

Open `http://127.0.0.1:8085/` in your browser to drag actors, cameras, lights, and set blocks on the 2D `<canvas>` plan/elevation views, upload optional `.glb`/`.gltf` props, preview the live MasterGrade prompt, and trigger local Framefields WebGPU renders.

> **Security:** The local PHP UI is strictly loopback-bound (`127.0.0.1` / `::1`) by default. Do not expose `web/api.php` to a LAN or public host without authentication and TLS (see [deploy/nginx-masterstage.conf](deploy/nginx-masterstage.conf)).

### 3. CLI

```bash
# Create a shot from a built-in preset
node src/cli.ts new shots/sh010/scene.json --preset two-shot-dialogue --id sh010

# Inspect the deterministic MasterGrade prompt (no GPU render required)
node src/cli.ts describe shots/sh010/scene.json --format mastergrade --mode photo

# Render all stills, mask, depth, grid, MP4, GLB, and prompt.json
node src/cli.ts render shots/sh010/scene.json --out shots/sh010

# Include end-camera mask/depth passes (when endCamera is set)
node src/cli.ts render shots/sh010/scene.json --out shots/sh010 --end-passes
```

Available presets: `two-shot-dialogue`, `ots-confrontation`, `wide-establishing`, `hero-closeup`, `empty-stage`.

Pass `--project-root /path/to/film` to `describe` or `render` for read-only `characterRef` enrichment from `.mastergrade/project.json`.

### 4. MCP Server (AI Agents)

MasterStage includes a zero-dependency stdio MCP server (`src/mcp.ts`) exposing 8 `stage_*` tools designed to sit alongside `mastergrade-mcp`. See **[MCP.md](MCP.md)** and [mcp.json.example](mcp.json.example).

---

## Documentation

| Document | Purpose |
| :--- | :--- |
| **[INSTALL.md](INSTALL.md)** | Step-by-step local installation alongside Framefields, env vars, GPU/`lavapipe` notes |
| **[MCP.md](MCP.md)** | Stdio MCP server setup, dual-MCP config with MasterGrade, and full `stage_*` tool reference |
| **[AGENTS.md](AGENTS.md)** | Architecture map, invariants, and staging workflow guide for AI coding & director agents |
| **[Launch Announcement](https://notes.mastergrade.pro/masterstage/)** | Technical overview of MasterStage, Framefields conditioning passes, and the dual-MCP workflow |

---

## Conventions & Zero-Drift Architecture

- **World coordinates:** Right-handed **Y-up**, meters (`+X` right, `+Y` up, `+Z` toward viewer). Azimuth `0°` = `+Z`, positive rotates counter-clockwise viewed from above (`+Y`).
- **35mm full-frame FOV fit:** Fits the longer frame dimension to `36mm` (`16:9`, `2.39:1`, `1:1` horizontal; `9:16` vertical).
- **Shot sizes:** Derived from the primary actor's unclipped standing height % of frame height (`EWS`, `WS`, `MS`, `MCU`, `CU`, `ECU`).
- **Depth map polarity:** Near = white (`255`), far = black (`0`), shared automatic range across `camera` and `endCamera` when `depthRange` is omitted (excluding backdrop and outer floor).
- **Zero-drift browser core:** `src/schema.js` and `src/prompt-compiler.js` are plain ESM `.js` modules with JSDoc types and zero Node or Framefields imports, so MasterGrade's Studio Portal and your local CLI/UI/MCP run the exact same math.

---

## Project Layout

```text
masterstage/
├── assets/img/            # Branding artwork & favicon
├── deploy/                # Opt-in reverse-proxy reference config
├── src/
│   ├── schema.js          # Browser-safe scene.json schema, validator & presets
│   ├── prompt-compiler.js # Browser-safe deterministic geometry -> prompt compiler
│   ├── framefields-loader.ts # Portable ESM loader for Framefields & sharp
│   ├── scene-builder.ts   # Y-up meters -> Framefields Layer3D bridge (shaded/mask/depth)
│   ├── render.ts          # Headless WebGPU artifact renderer
│   ├── project-bridge.ts  # Read-only .mastergrade/project.json loader
│   ├── cli.ts             # Agent-first CLI
│   └── mcp.ts             # Zero-dependency stdio MCP server
├── web/                   # Shared 2D <canvas> UI + loopback-only PHP live-render app
├── tests/                 # Unit, render, MCP, web-API, and browser-smoke tests
├── mcp.json.example       # Dual-MCP config template (mastergrade + masterstage)
└── run_local.sh           # Starts the local UI on http://127.0.0.1:8085/
```

---

## Tests

```bash
node --test --test-reporter=spec tests/schema.test.js tests/prompt-compiler.test.js
node --test --test-reporter=spec tests/mcp.test.ts tests/web-api.test.ts
node --test --test-reporter=spec tests/render.test.ts   # Requires Framefields
```

For browser module checks, serve the repo root locally and open `/tests/browser-smoke.html`.

---

## License & Attribution

- **MasterStage** is released under the **[MIT License](LICENSE)** — Copyright (c) 2027 SLPstream.
- **Framefields** (`framefields@3.0.2`, commit `92fd5b84`) is developed separately under the Apache-2.0 License at [github.com/gatewai-dev/framefields](https://github.com/gatewai-dev/framefields) and is **not** bundled in this repository.
