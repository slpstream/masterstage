# AGENTS.md

Guide for AI coding agents and AI director agents working with **MasterStage**.

## Purpose

MasterStage is a clean-room, MIT-licensed, **agent-first 3D shot-staging helper** built strictly on **[Framefields](https://github.com/gatewai-dev/framefields)**'s public API and designed as a companion to **MasterGrade** (`https://mastergrade.pro`).

A single plain `scene.json` per shot drives:
- Browser-safe validation and deterministic geometry → MasterGrade prompt compilation
- Headless native Dawn/WebGPU rendering via Framefields (`start.png`, `end.png`, `grid.png`, `mask.png`, `depth.png`, `preview.mp4`, `scene.glb`, `prompt.json`)
- A shared zero-dependency 2D `<canvas>` blocking UI (used locally on `127.0.0.1:8085` and inside MasterGrade's Studio Portal)
- A zero-dependency stdio MCP server (`src/mcp.ts`) exposing 8 `stage_*` tools

## Repository Map

| Path | Role | Runtime |
| :--- | :--- | :--- |
| `src/schema.js` | `scene.json` schema (`schemaVersion: "1.0"`), conventions, FOV/Kelvin helpers, validator, normalizer, presets | Browser + Node (plain ESM + JSDoc) |
| `src/prompt-compiler.js` | Deterministic 3D geometry → structured JSON + MasterGrade 6/7-block `mastergradeMarkdown` + separate `not[]` | Browser + Node (plain ESM + JSDoc) |
| `src/framefields-loader.ts` | Portable ESM loader for `framefields` (`dist/index.mjs`) and optional `sharp` (no `NODE_PATH`) | Node ≥ 22.19.0 |
| `src/scene-builder.ts` | Converts `scene.json` Y-up meters → Framefields Y-down px (`100 px/m`); builds shaded, flat ID mask, and depth `Layer3D` scenes | Node ≥ 22.19.0 |
| `src/render.ts` | Headless WebGPU renderer producing stills, mask, depth, contact sheet, MP4, GLB, and `prompt.json` | Node ≥ 22.19.0 |
| `src/project-bridge.ts` | Strictly read-only `.mastergrade/project.json` loader returning an explicit `characters` map | Node ≥ 22.19.0 |
| `src/cli.ts` | Agent-first CLI (`new`, `validate`, `describe`, `place-actor`, `set-camera`, `set-lighting`, `add-block`, `add-prop`, `render`, `list`) | Node ≥ 22.19.0 |
| `src/mcp.ts` | Zero-dependency stdio MCP server (`stage_*` tools; isolates renders via `execFile`) | Node ≥ 22.19.0 |
| `web/stage-ui.js`, `web/style.css` | Shared zero-dependency 2D `<canvas>` blocking UI | Browser |
| `web/index.php`, `web/api.php`, `web/router.php`, `web/app.js` | Loopback-only (`127.0.0.1:8085`) local live-render server | PHP ≥ 8.1 + Browser |
| `tests/` | Unit, MCP, web-API, headless render, and browser smoke tests | Node `--test` / Browser |
| `assets/img/` | Branding images and favicon | Static |
| `deploy/nginx-masterstage.conf` | Opt-in reference reverse-proxy config (never expose without auth) | Reference |

## Hard Invariants (Do Not Break)

1. **Zero npm dependencies, zero Electron, zero Playwright.** MasterStage runs directly on Node ≥ 22.19.0 (native TS type-stripping; use explicit `.ts` extensions in TS-to-TS imports).
2. **Never modify Framefields internals.** Rely strictly on Framefields's public API (`dist/index.mjs`). Tested against `framefields@3.0.2` (commit `92fd5b84`).
3. **Browser-safe core modules:** `src/schema.js` and `src/prompt-compiler.js` MUST stay plain ESM `.js` with JSDoc types — zero TypeScript syntax, zero `node:*` imports, zero `process` or `Buffer` globals, zero Framefields imports, and zero implicit filesystem reads. They are synced byte-identically into MasterGrade's Studio Portal (`app/stage/`).
4. **Coordinate & camera conventions:**
   - World space (`scene.json`): Right-handed **Y-up**, meters (`+X` right, `+Y` up, `+Z` toward viewer).
   - Framefields bridge (`src/scene-builder.ts`): **Y-down** pixel units at `100 px/m` (`.glb` props use `rotateX: 180`, `scale: 100`).
   - Azimuth `0°` = `+Z`; positive rotates counter-clockwise viewed from above (`+Y`). Light azimuth points *toward* the light.
   - Mannequin limb `rotateX`: negative swings forward (`-Z`, facing nose/toes); positive swings backward (`+Z`).
   - 35mm full-frame FOV fit: longer frame dimension fitted to `36mm` (passed explicitly via `fov` / `cameraFov`).
5. **Depth map convention:** Near = white (`255`), far = black (`0`) (ControlNet Depth). Auto-range is computed once across `camera` and `endCamera`, excluding backdrop and outer floor, and recorded in `prompt.json`.
6. **MasterGrade prompt hygiene:** Positive `##` blocks in `mastergradeMarkdown` must stay affirmative (no negation words like `no`, `not`, `never`, `without`, `don't`); exclusions live in separate `not[]`.
7. **Deterministic output:** Re-running `describe` or `render` on the same `scene.json` must produce byte-identical `prompt.json`.
8. **Read-only project bridge:** Never write to `.mastergrade/project.json`. Pass explicit `{ characters }` into `compilePrompt()`.
9. **Local-only web security:** Keep `web/index.php` and `web/api.php` restricted to loopback (`127.0.0.1` / `::1`) unless `MASTERSTAGE_ALLOW_REMOTE=1` is explicitly set behind auth and TLS.
10. **No hardcoded user paths:** Resolve Framefields via `FRAMEFIELDS_DIR` / `--framefields-dir` / sibling auto-discovery, and Node via `MASTERSTAGE_NODE_BIN` / `PATH`.

## Director Agent Workflow

Prefer the MCP tools documented in [MCP.md](MCP.md) when connected over stdio, or invoke `node src/cli.ts` directly:

1. Start from a preset (`two-shot-dialogue`, `ots-confrontation`, `wide-establishing`, `hero-closeup`, `empty-stage`).
2. Place actors with explicit `position`, `pose`, `facing`, `height`, and optional `characterRef`.
3. Add set blocks (`wall`, `doorway`, `table`, `chair`, `vehicle`, `stairs`, `box`, `cylinder`, `backdrop`) for FG/MG/BG depth cues and optional `.glb`/`.gltf` props.
4. Set `camera` (and `endCamera` for I2V camera moves) with realistic cinema focal lengths (`24`/`35`/`50`/`85`/`135` mm).
5. Run `describe --format mastergrade` first for fast, GPU-free framing verification (`screen-left`/`center`/`right`, shot size, depth range, camera move).
6. Run `render` (add `--end-passes` if you also need `end-mask.png` / `end-depth.png`).
7. Inspect `start.png`, `mask.png`, `depth.png`, `grid.png`, and `prompt.json`; adjust `scene.json` and re-render as needed.

## Verification Commands

Run after making changes:

```bash
# Pure JS schema, compiler, and browser-safety static checks
node --test --test-reporter=spec tests/schema.test.js tests/prompt-compiler.test.js

# MCP stdio protocol and all 8 stage_* tools
node --test --test-reporter=spec tests/mcp.test.ts

# Local PHP API (CRUD, validation, prop upload, traversal blocking)
php -l web/api.php web/index.php web/router.php
node --test --test-reporter=spec tests/web-api.test.ts

# Full headless Framefields WebGPU render suite
node --test --test-reporter=spec tests/render.test.ts
```

Note: Framefields/Dawn may hold Node's event loop open after rendering; `src/cli.ts` exits explicitly and `tests/render.test.ts` calls `process.exit(0)` on completion.

For browser-module verification, serve the repo root over HTTP and open `/tests/browser-smoke.html`.
