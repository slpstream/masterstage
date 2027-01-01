# Using MasterStage via MCP

MasterStage ships a **zero-dependency stdio MCP server** (`src/mcp.ts`) that exposes 8 `stage_*` tools for creating shots, blocking actors/cameras/lights/props, compiling MasterGrade prompts, and rendering headless WebGPU conditioning passes.

It supports both **newline-delimited JSON-RPC** and **`Content-Length` framed JSON-RPC** over stdio, and runs `render` inside an isolated CLI subprocess so Dawn/WebGPU handles never destabilize the long-lived MCP connection.

---

## 1. Standalone MCP Configuration

Add `masterstage` to your MCP client config (e.g., `.mcp.json`, Claude Desktop config, Cursor MCP settings, or Antigravity MCP config):

```json
{
  "mcpServers": {
    "masterstage": {
      "command": "node",
      "args": ["/path/to/masterstage/src/mcp.ts"],
      "env": {
        "FRAMEFIELDS_DIR": "/path/to/framefields/packages/framefields"
      }
    }
  }
}
```

### Tips
- **Using `nvm` or multiple Node versions?** GUI MCP hosts often do not load your shell `PATH`. Set `"command"` to the full path of your Node ≥ 22.19.0 binary (run `which node` in your terminal to find it).
- **`FRAMEFIELDS_DIR`** can point to either the cloned Framefields repo root or `packages/framefields`. It may be omitted if `framefields` sits in a sibling directory (`../framefields`).
- **`MASTERGRADE_PROJECT`** *(optional env var)* can point to a film project directory containing `.mastergrade/project.json` for read-only character metadata enrichment.

---

## 2. Dual-MCP Configuration (`mastergrade` + `masterstage`)

MasterStage is designed to sit right beside `mastergrade-mcp` in the same MCP client config (see [mcp.json.example](mcp.json.example)):

```json
{
  "mcpServers": {
    "mastergrade": {
      "command": "uv",
      "args": ["run", "--directory", "/path/to/MasterGrade/mcp", "mastergrade-mcp"],
      "env": {
        "MASTERGRADE_DATA": "/path/to/MasterGrade/shared-data"
      }
    },
    "masterstage": {
      "command": "node",
      "args": ["/path/to/masterstage/src/mcp.ts"],
      "env": {
        "FRAMEFIELDS_DIR": "/path/to/framefields/packages/framefields"
      }
    }
  }
}
```

---

## 3. Tool Reference (`stage_*`)

| Tool | Required Args | Purpose |
| :--- | :--- | :--- |
| `stage_create_shot` | `scenePath` | Create a validated `scene.json` from a preset (`two-shot-dialogue`, `ots-confrontation`, `wide-establishing`, `hero-closeup`, `empty-stage`). Optional: `preset`, `id`, `title`, `projectRoot`. |
| `stage_place_actor` | `scenePath`, `id`, `position` | Add or update an articulated actor mannequin. Optional: `label`, `pose` (`standing`, `walking`, `sitting`, `pointing`, `over-the-shoulder`), `height` (0.5–2.5 m), `facing` (azimuth°), `headYaw`, `characterRef`, `color`, `primary`. |
| `stage_set_camera` | `scenePath` | Set `camera` (or `endCamera` when `end: true`). Optional: `position`, `target` (required unless `end: true` with `orbitDeg`), `lensMm` (12–300), `roll` (-180–180), `end`, `path` (`linear`, `orbit`), `orbitDeg` (-720–720, signed sweep around target; positive = CCW from above / orbit-right). |
| `stage_set_lighting` | `scenePath`, `id`, `role`, `azimuth`, `elevation` | Add or update a studio light (`role`: `key`, `fill`, `rim`, `sun`, `practical`). Optional: `kelvin` (1500–20000), `intensity` (0–10), `castShadow`. |
| `stage_add_block` | `scenePath`, `id`, `kind`, `position` | Add or update a parametric set block (`kind`: `wall`, `doorway`, `table`, `chair`, `vehicle`, `stairs`, `box`, `cylinder`, `backdrop`). Optional: `size`, `rotationY`, `label`, `color`, `maskColor`. |
| `stage_add_prop` | `scenePath`, `id`, `src`, `position` | Add or update an optional `.glb`/`.gltf` prop reference. Optional: `scale`, `rotationY`, `label`, `maskColor`. |
| `stage_describe_shot` | `scenePath` | Compile deterministic geometry metadata and MasterGrade 6/7-block `mastergradeMarkdown` + separate `not[]`. Optional: `format` (`json`, `mastergrade`, `both`), `mode` (`photo`, `video`), `projectRoot`. |
| `stage_render_shot` | `scenePath` | Render Framefields WebGPU passes in an isolated subprocess (`start.png`, `end.png`, `mask.png`, `depth.png`, `grid.png`, `preview.mp4`, `scene.glb`, `prompt.json`). Optional: `outputDir`, `endPasses`, `skipVideo`, `skipGlb`, `mode`, `projectRoot`, `framefieldsDir`. |

---

## 4. Read-Only MasterGrade Project Enrichment

MasterStage **never writes to or mutates** `.mastergrade/project.json`. When `projectRoot` is passed (or stored in `scene.json` under `mastergrade.projectRoot`, or provided via `MASTERGRADE_PROJECT`), `stage_describe_shot` and `stage_render_shot` read character descriptions strictly read-only and pass an explicit `characters` map into `compilePrompt()`.

---

## 5. Recommended Agent Loop

1. **Read project context** via `mastergrade` (`project_read`) to get character IDs, house style, and forbidden nouns.
2. **Create and block the shot** via `masterstage`:
   - `stage_create_shot` (pick the closest preset)
   - `stage_place_actor` (link `characterRef` to MasterGrade character IDs)
   - `stage_add_block` / `stage_add_prop` (foreground/midground/background depth)
   - `stage_set_camera` (start keyframe, plus `end: true` for video moves)
   - `stage_set_lighting` (key/fill/rim temperatures and azimuths)
3. **Compile & inspect geometry** via `stage_describe_shot` (instant, no GPU needed).
4. **Render conditioning passes** via `stage_render_shot` (`start.png`, `depth.png`, `mask.png`, `grid.png`, `preview.mp4`, `scene.glb`, `prompt.json`).
5. **Layer cinematographic craft & lint** via `mastergrade` (`Director Visions`, `Optical Packages`, `Cinematic DNA`, `Human Operator`, and `lint_prompt`).
6. **Generate** with your BYOK image/video model using the final positive prompt plus `start.png` / `depth.png` / `mask.png`.
