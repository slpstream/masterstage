/**
 * @fileoverview Shared MasterStage 2D Blocking Pad UI (vanilla ES module, zero deps).
 * Runs identically in:
 *   - Phase 2A DreamHost Studio Portal (`mode: "portal"`, client-side static)
 *   - Phase 2B Local Framefields Live-Render UI (`mode: "local"`, wired to api.php)
 *
 * Zero Three.js duplication: renders a crisp HTML5 <canvas> Top-Down Plan (X/Z)
 * and Side-Elevation (Z/Y) using the exact semantic ID colors baked into mask.png.
 */

/**
 * UTF-8 safe base64url encoder for client-side `#import=` Workbench hash handoff.
 * @param {string} text
 * @returns {string}
 */
export function encodeBase64UrlUtf8(text) {
  const bytes = new TextEncoder().encode(String(text));
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

/**
 * Copies text to clipboard with a textarea fallback for non-HTTPS local origins.
 * @param {string} text
 */
async function copyText(text) {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    await navigator.clipboard.writeText(text);
    return;
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  document.execCommand("copy");
  ta.remove();
}

/**
 * @param {string} tag
 * @param {Record<string, any>} [attrs]
 * @param {Array<Node | string | null | undefined>} [children]
 */
function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") node.className = String(v);
    else if (k === "text") node.textContent = String(v);
    else if (k.startsWith("on") && typeof v === "function") {
      node.addEventListener(k.slice(2).toLowerCase(), v);
    } else if (v === true) {
      node.setAttribute(k, "");
    } else {
      node.setAttribute(k, String(v));
    }
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    node.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
  }
  return node;
}

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;
const PASS_DEFS = [
  { key: "start.png", label: "Start", kind: "image" },
  { key: "end.png", label: "End", kind: "image" },
  { key: "mask.png", label: "Mask", kind: "image" },
  { key: "depth.png", label: "Depth", kind: "image" },
  { key: "end-mask.png", label: "End Mask", kind: "image" },
  { key: "end-depth.png", label: "End Depth", kind: "image" },
  { key: "grid.png", label: "Grid", kind: "image" },
  { key: "preview.mp4", label: "MP4", kind: "video" },
  { key: "scene.glb", label: "GLB", kind: "download" },
];

/**
 * Mounts the shared MasterStage 2D blocking pad workstation inside `rootEl`.
 *
 * @param {HTMLElement} rootEl
 * @param {{
 *   mode: "portal" | "local",
 *   schema: any,
 *   compiler: any,
 *   apiBase?: string,
 *   workbenchUrl?: string,
 *   portalUrl?: string,
 *   userName?: string,
 *   initialPreset?: string,
 * }} config
 */
export function mountMasterStageUI(rootEl, config) {
  const { schema, compiler } = config;
  const isLocal = config.mode === "local";
  const apiBase = config.apiBase || "api.php";
  const workbenchUrl = config.workbenchUrl || "https://mastergrade.pro/dashboard/workbench.php";
  const portalUrl = config.portalUrl || "https://mastergrade.pro/dashboard/main.php";

  const state = {
    scene: schema.normalizeScene(schema.getPresetScene(config.initialPreset || "two-shot-dialogue")),
    compiled: null,
    promptMode: "photo",
    selected: { type: "camera", id: "camera" },
    shots: [],
    currentShotId: null,
    artifacts: {},
    activePass: "start.png",
    artifactBust: Date.now(),
    busy: false,
    renderOpts: { endPasses: true, skipVideo: false, skipGlb: false },
    topView: { cx: 0, cz: 1.0, ppm: 54 },
    elevView: { cz: 0.6, cy: 1.25, ppm: 60 },
    drag: null,
  };

  // DOM skeleton
  const app = el("div", { class: "ms-app" });

  // Top bar
  const presetSelect = el(
    "select",
    {
      class: "ms-select ms-select-inline",
      "aria-label": "Load shot preset",
      onChange: () => {
        const name = presetSelect.value;
        if (!name) return;
        state.scene = schema.normalizeScene(schema.getPresetScene(name));
        state.selected = { type: "camera", id: "camera" };
        recompute(`Loaded preset "${name}".`);
        presetSelect.value = "";
      },
    },
    [
      el("option", { value: "", text: "Load Preset…" }),
      ...schema.PRESET_NAMES.map((name) => el("option", { value: name, text: name })),
    ],
  );

  const importInput = el("input", {
    type: "file",
    accept: ".json,application/json",
    style: "display:none",
    onChange: async () => {
      const file = importInput.files && importInput.files[0];
      importInput.value = "";
      if (!file) return;
      try {
        const raw = JSON.parse(await file.text());
        const validation = schema.validateScene(raw);
        if (!validation.valid) {
          const msg = validation.errors.map((e) => `${e.path}: ${e.message}`).join(" | ");
          setStatus(`Invalid scene.json — ${msg}`, "error");
          return;
        }
        state.scene = schema.normalizeScene(raw);
        state.selected = { type: "camera", id: "camera" };
        recompute(`Imported ${file.name}.`);
      } catch (err) {
        setStatus(`Import failed: ${err.message}`, "error");
      }
    },
  });

  const saveBtn = isLocal
    ? el("button", { class: "ms-btn", type: "button", onClick: () => saveCurrentShot(), text: "Save" })
    : null;
  const renderTopBtn = isLocal
    ? el("button", {
        class: "ms-btn is-primary",
        type: "button",
        onClick: () => renderCurrentShot(),
        text: "Render Shot",
      })
    : null;

  const topbar = el("header", { class: "ms-topbar" }, [
    el("div", { class: "ms-brand" }, [
      el("div", { class: "ms-brand-title" }, ["MasterGrade // ", el("span", { text: "MasterStage" })]),
      el("span", {
        class: `ms-badge ${isLocal ? "is-accent" : ""}`,
        text: isLocal ? "Local WebGPU" : "Portal 2D Static",
      }),
      el("span", { class: "ms-badge", text: `v${schema.SCHEMA_VERSION}` }),
    ]),
    el("div", { class: "ms-topbar-controls" }, [
      presetSelect,
      el("button", {
        class: "ms-btn",
        type: "button",
        onClick: () => importInput.click(),
        text: "Import JSON",
      }),
      el("button", {
        class: "ms-btn",
        type: "button",
        onClick: () => exportSceneJson(),
        text: "Export JSON",
      }),
      saveBtn,
      renderTopBtn,
      !isLocal ? null : el("a", { class: "ms-btn", href: portalUrl, target: "_blank", rel: "noopener", text: "Portal" }),
      el("a", {
        class: "ms-btn",
        href: workbenchUrl,
        target: isLocal ? "_blank" : "_self",
        rel: "noopener",
        text: "Workbench",
      }),
      importInput,
    ]),
  ]);

  // Left Rail: Shots (local) + Outliner
  const shotsListEl = el("div", { class: "ms-list" });
  const shotsPanel = isLocal
    ? el("section", { class: "ms-panel" }, [
        el("h2", { class: "ms-panel-title" }, [
          "Shots",
          el("button", {
            class: "ms-btn ms-btn-sm",
            type: "button",
            onClick: () => createNewShot(),
            text: "+ New",
          }),
        ]),
        shotsListEl,
      ])
    : null;

  const outlinerEl = el("div", { class: "ms-list" });
  const propUploadInput = isLocal
    ? el("input", {
        type: "file",
        accept: ".glb,.gltf",
        style: "display:none",
        onChange: async () => {
          const file = propUploadInput.files && propUploadInput.files[0];
          propUploadInput.value = "";
          if (!file) return;
          await uploadGlbProp(file);
        },
      })
    : null;

  const outlinerPanel = el("section", { class: "ms-panel" }, [
    el("h2", { class: "ms-panel-title", text: "Scene Outliner" }),
    outlinerEl,
    el("div", { class: "ms-add-grid" }, [
      el("button", { class: "ms-btn ms-btn-sm", type: "button", onClick: () => addActor(), text: "+ Actor" }),
      el("button", { class: "ms-btn ms-btn-sm", type: "button", onClick: () => addBlock(), text: "+ Block" }),
      el("button", { class: "ms-btn ms-btn-sm", type: "button", onClick: () => addLight(), text: "+ Light" }),
      isLocal
        ? el("button", {
            class: "ms-btn ms-btn-sm",
            type: "button",
            onClick: () => propUploadInput.click(),
            text: "+ GLB Prop",
          })
        : null,
    ]),
    propUploadInput,
  ]);

  const leftRail = el("aside", { class: "ms-rail ms-rail-left" }, [shotsPanel, outlinerPanel]);

  // Center Canvases
  const topCanvas = el("canvas", { "aria-label": "Top-down X/Z blocking plan" });
  const elevCanvas = el("canvas", { "aria-label": "Side elevation Z/Y blocking view" });

  const topCard = el("div", { class: "ms-canvas-card" }, [
    el("div", { class: "ms-card-head" }, [
      el("span", { text: "Top-Down Plan (X / Z · Meters)" }),
      el("button", {
        class: "ms-btn ms-btn-sm",
        type: "button",
        onClick: () => {
          state.topView = { cx: 0, cz: 1.0, ppm: 54 };
          drawCanvases();
        },
        text: "Reset View",
      }),
    ]),
    el("div", { class: "ms-canvas-wrap" }, [topCanvas]),
  ]);

  const elevCard = el("div", { class: "ms-canvas-card" }, [
    el("div", { class: "ms-card-head" }, [
      el("span", { text: "Side Elevation (Z / Y · Meters)" }),
      el("button", {
        class: "ms-btn ms-btn-sm",
        type: "button",
        onClick: () => {
          state.elevView = { cz: 0.6, cy: 1.25, ppm: 60 };
          drawCanvases();
        },
        text: "Reset View",
      }),
    ]),
    el("div", { class: "ms-canvas-wrap" }, [elevCanvas]),
  ]);

  const padsEl = el("div", { class: "ms-pads" }, [topCard, elevCard]);

  // Local Framefields Pass Viewer
  const passTabsEl = el("div", { class: "ms-pass-tabs" });
  const viewerBodyEl = el("div", { class: "ms-viewer-body" });
  const viewerEl = isLocal
    ? el("section", { class: "ms-viewer" }, [
        el("div", { class: "ms-card-head" }, [
          passTabsEl,
          el("div", { class: "ms-render-opts" }, [
            el("label", {}, [
              el("input", {
                type: "checkbox",
                checked: state.renderOpts.endPasses,
                onChange: (e) => {
                  state.renderOpts.endPasses = e.target.checked;
                },
              }),
              "End Passes",
            ]),
            el("label", {}, [
              el("input", {
                type: "checkbox",
                checked: state.renderOpts.skipVideo,
                onChange: (e) => {
                  state.renderOpts.skipVideo = e.target.checked;
                },
              }),
              "Skip MP4",
            ]),
            el("label", {}, [
              el("input", {
                type: "checkbox",
                checked: state.renderOpts.skipGlb,
                onChange: (e) => {
                  state.renderOpts.skipGlb = e.target.checked;
                },
              }),
              "Skip GLB",
            ]),
          ]),
        ]),
        viewerBodyEl,
      ])
    : null;

  const centerEl = el("main", { class: `ms-center ${isLocal ? "has-viewer" : ""}` }, [padsEl, viewerEl]);

  // Right Rail: Inspector + Prompt Compiler
  const inspectorBodyEl = el("div");
  const inspectorPanel = el("section", { class: "ms-panel" }, [
    el("h2", { class: "ms-panel-title", text: "Inspector" }),
    inspectorBodyEl,
  ]);

  const promptMetaEl = el("div", { class: "ms-prompt-meta" });
  const promptPreEl = el("pre", { class: "ms-prompt-pre" });
  const modeToggleBtn = el("button", {
    class: "ms-btn ms-btn-sm",
    type: "button",
    onClick: () => {
      state.promptMode = state.promptMode === "photo" ? "video" : "photo";
      modeToggleBtn.textContent = state.promptMode === "photo" ? "Mode: Photo" : "Mode: Video";
      recompute();
    },
    text: "Mode: Photo",
  });

  const copyPromptBtn = el("button", {
    class: "ms-btn is-primary",
    type: "button",
    onClick: async () => {
      if (!state.compiled) return;
      try {
        await copyText(state.compiled.mastergradeMarkdown);
        setStatus("Copied MasterGrade 6-block prompt to clipboard.", "ok");
      } catch (err) {
        setStatus(`Copy failed: ${err.message}`, "error");
      }
    },
    text: "Copy MasterGrade Prompt",
  });

  const openWorkbenchBtn = el("button", {
    class: "ms-btn",
    type: "button",
    onClick: () => {
      if (!state.compiled) return;
      const hash = `#import=${encodeBase64UrlUtf8(state.compiled.mastergradeMarkdown)}`;
      const target = `${workbenchUrl}${hash}`;
      if (isLocal) window.open(target, "_blank", "noopener");
      else window.location.href = target;
    },
    text: "Open in Workbench",
  });

  const promptPanel = el("section", { class: "ms-panel" }, [
    el("h2", { class: "ms-panel-title" }, ["MasterGrade Prompt", modeToggleBtn]),
    promptMetaEl,
    promptPreEl,
    el("div", { class: "ms-prompt-actions" }, [copyPromptBtn, openWorkbenchBtn]),
  ]);

  const rightRail = el("aside", { class: "ms-rail ms-rail-right" }, [inspectorPanel, promptPanel]);

  const statusTextEl = el("span", { text: "Ready." });
  const statusBar = el("footer", { class: "ms-status-bar", role: "status", "aria-live": "polite" }, [
    statusTextEl,
    el("span", {
      text: isLocal ? "Localhost Framefields Bridge" : "Zero-Drift Client-Side Compiler · $0 Server",
    }),
  ]);

  app.append(topbar, el("div", { class: "ms-workspace" }, [leftRail, centerEl, rightRail]), statusBar);
  rootEl.innerHTML = "";
  rootEl.appendChild(app);

  function setStatus(msg, tone = "neutral") {
    statusTextEl.textContent = msg;
    statusBar.className = "ms-status-bar" + (tone === "error" ? " is-error" : tone === "ok" ? " is-ok" : "");
  }

  function exportSceneJson() {
    const json = JSON.stringify(state.scene, null, 2) + "\n";
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${state.scene.id || "shot"}-scene.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatus(`Exported ${a.download}.`, "ok");
  }

  function addActor() {
    const n = state.scene.actors.length + 1;
    let id = `actor-${n}`;
    while (state.scene.actors.some((a) => a.id === id)) id += "x";
    const actor = {
      id,
      label: `Actor ${String.fromCharCode(64 + Math.min(26, n))}`,
      position: [((n % 2 === 0 ? 1 : -1) * 0.9), 0, 0],
      height: 1.75,
      facing: 0,
      headYaw: 0,
      pose: "standing",
      color: schema.ACTOR_SEMANTIC_PALETTE[(n - 1) % schema.ACTOR_SEMANTIC_PALETTE.length],
    };
    state.scene.actors.push(actor);
    if (!state.scene.primaryActor) state.scene.primaryActor = actor.id;
    state.selected = { type: "actor", id: actor.id };
    recompute(`Added ${actor.label}.`);
  }

  function addBlock() {
    const n = state.scene.setBlocks.length + 1;
    let id = `block-${n}`;
    while (state.scene.setBlocks.some((b) => b.id === id)) id += "x";
    const block = {
      id,
      label: `Box ${n}`,
      kind: "box",
      position: [0, 0, -1.5],
      size: [1.0, 1.0, 1.0],
      rotationY: 0,
      color: "#5e636d",
      maskColor: schema.BLOCK_SEMANTIC_PALETTE[(n - 1) % schema.BLOCK_SEMANTIC_PALETTE.length],
    };
    state.scene.setBlocks.push(block);
    state.selected = { type: "block", id: block.id };
    recompute(`Added ${block.label}.`);
  }

  function addLight() {
    const n = state.scene.lights.length + 1;
    let id = `light-${n}`;
    while (state.scene.lights.some((l) => l.id === id)) id += "x";
    const light = {
      id,
      role: "practical",
      azimuth: 35 * n,
      elevation: 24,
      kelvin: 4200,
      intensity: 1.2,
      castShadow: false,
    };
    state.scene.lights.push(light);
    state.selected = { type: "light", id: light.id };
    recompute(`Added light "${light.id}".`);
  }

  function deleteSelected() {
    const sel = state.selected;
    if (sel.type === "actor") {
      state.scene.actors = state.scene.actors.filter((a) => a.id !== sel.id);
      if (state.scene.primaryActor === sel.id) {
        state.scene.primaryActor = state.scene.actors[0]?.id ?? null;
      }
    } else if (sel.type === "block") {
      state.scene.setBlocks = state.scene.setBlocks.filter((b) => b.id !== sel.id);
    } else if (sel.type === "prop") {
      state.scene.props = state.scene.props.filter((p) => p.id !== sel.id);
    } else if (sel.type === "light") {
      state.scene.lights = state.scene.lights.filter((l) => l.id !== sel.id);
    } else if (sel.type === "endCamera") {
      state.scene.endCamera = null;
    } else {
      return;
    }
    state.selected = { type: "camera", id: "camera" };
    recompute("Removed selected item.");
  }

  function recompute(statusMsg) {
    try {
      state.scene = schema.normalizeScene(state.scene);
      state.compiled = compiler.compilePrompt(state.scene, { mode: state.promptMode });
      renderOutliner();
      renderInspector();
      renderPrompt();
      drawCanvases();
      if (statusMsg) setStatus(statusMsg, "ok");
    } catch (err) {
      setStatus(err.message, "error");
    }
  }

  function renderOutliner() {
    outlinerEl.innerHTML = "";
    const addRow = (type, id, label, meta, swatchColor, round = false) => {
      const active = state.selected.type === type && state.selected.id === id;
      outlinerEl.appendChild(
        el(
          "button",
          {
            type: "button",
            class: `ms-list-item ${active ? "is-selected" : ""}`,
            onClick: () => {
              state.selected = { type, id };
              renderOutliner();
              renderInspector();
              drawCanvases();
            },
          },
          [
            el("span", { class: "ms-item-left" }, [
              el("span", {
                class: `ms-swatch ${round ? "is-round" : ""}`,
                style: `background:${swatchColor}`,
              }),
              el("span", { class: "ms-item-label", text: label }),
            ]),
            el("span", { class: "ms-item-meta", text: meta }),
          ],
        ),
      );
    };

    addRow("camera", "camera", "Start Camera", `${state.scene.camera.lensMm}mm`, "#caf300");
    if (state.scene.endCamera) {
      addRow("endCamera", "endCamera", "End Camera", `${state.scene.endCamera.lensMm}mm`, "#b0d500");
    }
    for (const a of state.scene.actors) {
      const prim = state.scene.primaryActor === a.id ? "★ " : "";
      addRow("actor", a.id, `${prim}${a.label}`, a.pose, a.color, true);
    }
    for (const b of state.scene.setBlocks) {
      addRow("block", b.id, b.label, b.kind, b.maskColor);
    }
    for (const p of state.scene.props) {
      addRow("prop", p.id, p.label, "glb", p.maskColor);
    }
    for (const l of state.scene.lights) {
      addRow("light", l.id, l.id, `${l.role} ${l.kelvin}K`, schema.kelvinToHex(l.kelvin), true);
    }
  }

  function numInput(label, val, step, onCommit, min, max) {
    const inp = el("input", {
      class: "ms-input",
      type: "number",
      step: String(step),
      value: String(Math.round(val * 1000) / 1000),
      min: min !== undefined ? String(min) : undefined,
      max: max !== undefined ? String(max) : undefined,
      onChange: () => {
        const n = Number(inp.value);
        if (!Number.isFinite(n)) return;
        onCommit(n);
        recompute();
      },
    });
    return el("div", { class: "ms-field" }, [el("label", { text: label }), inp]);
  }

  function textInput(label, val, onCommit) {
    const inp = el("input", {
      class: "ms-input",
      type: "text",
      value: val || "",
      onChange: () => {
        onCommit(inp.value);
        recompute();
      },
    });
    return el("div", { class: "ms-field" }, [el("label", { text: label }), inp]);
  }

  function selectInput(label, val, options, onCommit) {
    const sel = el(
      "select",
      {
        class: "ms-select",
        onChange: () => {
          onCommit(sel.value);
          recompute();
        },
      },
      options.map((opt) =>
        el("option", { value: opt, text: opt, selected: opt === val }),
      ),
    );
    return el("div", { class: "ms-field" }, [el("label", { text: label }), sel]);
  }

  function renderInspector() {
    inspectorBodyEl.innerHTML = "";
    const sel = state.selected;

    if (sel.type === "camera" || sel.type === "endCamera") {
      const isEnd = sel.type === "endCamera";
      const cam = isEnd ? state.scene.endCamera : state.scene.camera;
      if (!cam) return;
      inspectorBodyEl.append(
        el("div", { class: "ms-field-grid" }, [
          selectInput("Aspect", state.scene.aspect, Object.keys(schema.ASPECT_RATIOS), (v) => {
            state.scene.aspect = v;
            const res = schema.DEFAULT_RESOLUTIONS[v];
            if (res) state.scene.resolution = { width: res.width, height: res.height };
          }),
          numInput("Lens (mm)", cam.lensMm, 1, (v) => (cam.lensMm = Math.max(12, Math.min(300, v))), 12, 300),
        ]),
        el("div", { class: "ms-field-grid-3" }, [
          numInput("Pos X", cam.position[0], 0.1, (v) => (cam.position[0] = v)),
          numInput("Pos Y", cam.position[1], 0.1, (v) => (cam.position[1] = v)),
          numInput("Pos Z", cam.position[2], 0.1, (v) => (cam.position[2] = v)),
        ]),
        el("div", { class: "ms-field-grid-3" }, [
          numInput("Tgt X", cam.target[0], 0.1, (v) => (cam.target[0] = v)),
          numInput("Tgt Y", cam.target[1], 0.1, (v) => (cam.target[1] = v)),
          numInput("Tgt Z", cam.target[2], 0.1, (v) => (cam.target[2] = v)),
        ]),
        el("div", { class: "ms-field-grid" }, [
          numInput("Roll (°)", cam.roll, 1, (v) => (cam.roll = Math.max(-180, Math.min(180, v))), -180, 180),
          numInput("Duration (s)", state.scene.durationSec, 0.5, (v) => (state.scene.durationSec = Math.max(0.5, Math.min(60, v))), 0.5, 60),
        ]),
      );
      if (!isEnd && !state.scene.endCamera) {
        inspectorBodyEl.appendChild(
          el("button", {
            class: "ms-btn ms-btn-sm",
            type: "button",
            onClick: () => {
              state.scene.endCamera = {
                position: [cam.position[0], cam.position[1], cam.position[2] - 1.2],
                target: [...cam.target],
                lensMm: cam.lensMm,
                roll: cam.roll,
              };
              state.selected = { type: "endCamera", id: "endCamera" };
              recompute("Added End Camera keyframe.");
            },
            text: "+ Add End Camera Move",
          }),
        );
      } else if (isEnd) {
        const currentPath = cam.path || "linear";
        const currentSweep =
          typeof schema.computeOrbitSweepDeg === "function"
            ? schema.computeOrbitSweepDeg(state.scene.camera, cam)
            : (cam.orbitDeg ?? 0);
        const pathRow = [
          selectInput("Path", currentPath, schema.CAMERA_PATHS || ["linear", "orbit"], (v) => {
            cam.path = v;
            if (v === "linear") {
              delete cam.orbitDeg;
            } else if (cam.orbitDeg === undefined && typeof schema.computeOrbitSweepDeg === "function") {
              cam.orbitDeg = Math.round(schema.computeOrbitSweepDeg(state.scene.camera, cam) * 10) / 10;
            }
            renderInspector();
          }),
        ];
        if (currentPath === "orbit") {
          pathRow.push(
            numInput("Orbit (°)", currentSweep, 5, (v) => {
              const clamped = Math.max(-720, Math.min(720, v));
              cam.orbitDeg = clamped;
              const derived = schema.normalizeScene({
                ...state.scene,
                endCamera: {
                  target: cam.target,
                  lensMm: cam.lensMm,
                  roll: cam.roll,
                  path: "orbit",
                  orbitDeg: clamped,
                },
              });
              if (derived.endCamera) {
                cam.position = [...derived.endCamera.position];
              }
            }, -720, 720),
          );
        }
        inspectorBodyEl.append(
          el("div", { class: currentPath === "orbit" ? "ms-field-grid" : "ms-field" }, pathRow),
          el("button", { class: "ms-btn ms-btn-sm is-danger", type: "button", onClick: deleteSelected, text: "Remove End Camera" }),
        );
      }
      return;
    }

    if (sel.type === "actor") {
      const a = state.scene.actors.find((x) => x.id === sel.id);
      if (!a) return;
      const isPrimary = state.scene.primaryActor === a.id;
      inspectorBodyEl.append(
        el("div", { class: "ms-field-grid" }, [
          textInput("Label", a.label, (v) => (a.label = v)),
          selectInput("Pose", a.pose, schema.ACTOR_POSES, (v) => (a.pose = v)),
        ]),
        el("div", { class: "ms-field-grid-3" }, [
          numInput("X (m)", a.position[0], 0.1, (v) => (a.position[0] = v)),
          numInput("Y (m)", a.position[1], 0.1, (v) => (a.position[1] = v)),
          numInput("Z (m)", a.position[2], 0.1, (v) => (a.position[2] = v)),
        ]),
        el("div", { class: "ms-field-grid-3" }, [
          numInput("Height", a.height, 0.05, (v) => (a.height = Math.max(0.5, Math.min(2.5, v))), 0.5, 2.5),
          numInput("Facing°", a.facing, 5, (v) => (a.facing = v)),
          numInput("Head°", a.headYaw, 5, (v) => (a.headYaw = v)),
        ]),
        el("div", { class: "ms-field-grid" }, [
          textInput("characterRef", a.characterRef || "", (v) => {
            if (v.trim()) a.characterRef = v.trim();
            else delete a.characterRef;
          }),
          el("div", { class: "ms-field" }, [
            el("label", { text: "ID Color" }),
            el("input", {
              class: "ms-input",
              type: "color",
              value: a.color,
              onChange: (e) => {
                a.color = e.target.value;
                recompute();
              },
            }),
          ]),
        ]),
        el("label", { class: "ms-check" }, [
          el("input", {
            type: "checkbox",
            checked: isPrimary,
            onChange: (e) => {
              state.scene.primaryActor = e.target.checked ? a.id : state.scene.actors[0]?.id ?? null;
              recompute();
            },
          }),
          "Primary Actor (Shot Size & FG/MG/BG)",
        ]),
        el("button", { class: "ms-btn ms-btn-sm is-danger", type: "button", onClick: deleteSelected, text: "Delete Actor" }),
      );
      return;
    }

    if (sel.type === "block") {
      const b = state.scene.setBlocks.find((x) => x.id === sel.id);
      if (!b) return;
      inspectorBodyEl.append(
        el("div", { class: "ms-field-grid" }, [
          textInput("Label", b.label, (v) => (b.label = v)),
          selectInput("Kind", b.kind, schema.SET_BLOCK_KINDS, (v) => (b.kind = v)),
        ]),
        el("div", { class: "ms-field-grid-3" }, [
          numInput("X (m)", b.position[0], 0.1, (v) => (b.position[0] = v)),
          numInput("Y (m)", b.position[1], 0.1, (v) => (b.position[1] = v)),
          numInput("Z (m)", b.position[2], 0.1, (v) => (b.position[2] = v)),
        ]),
        el("div", { class: "ms-field-grid-3" }, [
          numInput("W (m)", b.size[0], 0.1, (v) => (b.size[0] = Math.max(0.1, v)), 0.1),
          numInput("H (m)", b.size[1], 0.1, (v) => (b.size[1] = Math.max(0.1, v)), 0.1),
          numInput("D (m)", b.size[2], 0.1, (v) => (b.size[2] = Math.max(0.1, v)), 0.1),
        ]),
        el("div", { class: "ms-field-grid" }, [
          numInput("Rot Y°", b.rotationY, 5, (v) => (b.rotationY = v)),
          el("div", { class: "ms-field" }, [
            el("label", { text: "Mask Color" }),
            el("input", {
              class: "ms-input",
              type: "color",
              value: b.maskColor,
              onChange: (e) => {
                b.maskColor = e.target.value;
                recompute();
              },
            }),
          ]),
        ]),
        el("button", { class: "ms-btn ms-btn-sm is-danger", type: "button", onClick: deleteSelected, text: "Delete Block" }),
      );
      return;
    }

    if (sel.type === "prop") {
      const p = state.scene.props.find((x) => x.id === sel.id);
      if (!p) return;
      inspectorBodyEl.append(
        textInput("Label", p.label, (v) => (p.label = v)),
        el("div", { class: "ms-field-grid-3" }, [
          numInput("X (m)", p.position[0], 0.1, (v) => (p.position[0] = v)),
          numInput("Y (m)", p.position[1], 0.1, (v) => (p.position[1] = v)),
          numInput("Z (m)", p.position[2], 0.1, (v) => (p.position[2] = v)),
        ]),
        el("div", { class: "ms-field-grid" }, [
          numInput("Scale", p.scale[0], 0.1, (v) => {
            const s = Math.max(0.05, v);
            p.scale = [s, s, s];
          }),
          numInput("Rot Y°", p.rotationY, 5, (v) => (p.rotationY = v)),
        ]),
        el("button", { class: "ms-btn ms-btn-sm is-danger", type: "button", onClick: deleteSelected, text: "Delete Prop" }),
      );
      return;
    }

    if (sel.type === "light") {
      const l = state.scene.lights.find((x) => x.id === sel.id);
      if (!l) return;
      inspectorBodyEl.append(
        el("div", { class: "ms-field-grid" }, [
          selectInput("Role", l.role, schema.LIGHT_ROLES, (v) => (l.role = v)),
          numInput("Kelvin", l.kelvin, 100, (v) => (l.kelvin = Math.max(1500, Math.min(20000, v))), 1500, 20000),
        ]),
        el("div", { class: "ms-field-grid-3" }, [
          numInput("Azimuth°", l.azimuth, 5, (v) => (l.azimuth = v)),
          numInput("Elev°", l.elevation, 5, (v) => (l.elevation = Math.max(-90, Math.min(90, v))), -90, 90),
          numInput("Intensity", l.intensity, 0.1, (v) => (l.intensity = Math.max(0, Math.min(10, v))), 0, 10),
        ]),
        el("label", { class: "ms-check" }, [
          el("input", {
            type: "checkbox",
            checked: Boolean(l.castShadow),
            onChange: (e) => {
              l.castShadow = e.target.checked;
              recompute();
            },
          }),
          "Cast Shadows",
        ]),
        el("button", { class: "ms-btn ms-btn-sm is-danger", type: "button", onClick: deleteSelected, text: "Delete Light" }),
      );
    }
  }

  function renderPrompt() {
    if (!state.compiled) return;
    const c = state.compiled;
    promptMetaEl.innerHTML = "";
    if (c.shotSize) {
      promptMetaEl.appendChild(
        el("span", { class: "ms-badge is-accent", text: `${c.shotSize.code} · ${Math.round(c.shotSize.heightPercent)}%` }),
      );
    }
    promptMetaEl.append(
      el("span", { class: "ms-badge", text: c.camera.angle }),
      el("span", { class: "ms-badge", text: `${c.camera.lensMm}mm ${c.aspect}` }),
      el("span", {
        class: `ms-badge ${c.cameraMove.isMoving ? "is-accent" : ""}`,
        text: c.cameraMove.isMoving ? c.cameraMove.type : "static",
      }),
      el("span", { class: "ms-badge", text: `Depth ${c.depthRange.near}–${c.depthRange.far}m` }),
    );
    promptPreEl.textContent = c.mastergradeMarkdown;
  }

  // ── Canvas Drawing & Dragging ─────────────────────────────────────────────

  function resizeCanvas(canvas) {
    const rect = canvas.parentElement.getBoundingClientRect();
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const w = Math.max(100, Math.floor(rect.width));
    const h = Math.max(100, Math.floor(rect.height));
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h };
  }

  function topToPx(x, z, w, h) {
    const { cx, cz, ppm } = state.topView;
    return [w * 0.5 + (x - cx) * ppm, h * 0.5 + (z - cz) * ppm];
  }

  function pxToTop(px, py, w, h) {
    const { cx, cz, ppm } = state.topView;
    return [cx + (px - w * 0.5) / ppm, cz + (py - h * 0.5) / ppm];
  }

  function elevToPx(z, y, w, h) {
    const { cz, cy, ppm } = state.elevView;
    // Flip horizontal so +Z (camera side) sits on the right
    return [w * 0.5 + (z - cz) * ppm, h * 0.5 - (y - cy) * ppm];
  }

  function pxToElev(px, py, w, h) {
    const { cz, cy, ppm } = state.elevView;
    return [cz + (px - w * 0.5) / ppm, cy - (py - h * 0.5) / ppm];
  }

  function drawFrustumTop(ctx, cam, w, h, dashed) {
    const [ex, ey] = topToPx(cam.position[0], cam.position[2], w, h);
    const [tx, ty] = topToPx(cam.target[0], cam.target[2], w, h);
    const fov = schema.computeLensFov(cam.lensMm, state.scene.aspect);
    const dx = cam.target[0] - cam.position[0];
    const dz = cam.target[2] - cam.position[2];
    const angle = Math.atan2(dz, dx);
    const distM = Math.max(2.0, Math.min(8.0, Math.hypot(dx, dz) || 3));
    const halfH = fov.hFovRad * 0.5;
    const [lpx, lpy] = topToPx(
      cam.position[0] + Math.cos(angle - halfH) * distM,
      cam.position[2] + Math.sin(angle - halfH) * distM,
      w,
      h,
    );
    const [rpx, rpy] = topToPx(
      cam.position[0] + Math.cos(angle + halfH) * distM,
      cam.position[2] + Math.sin(angle + halfH) * distM,
      w,
      h,
    );

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(ex, ey);
    ctx.lineTo(lpx, lpy);
    ctx.lineTo(rpx, rpy);
    ctx.closePath();
    ctx.fillStyle = dashed ? "rgba(176, 213, 0, 0.06)" : "rgba(202, 243, 0, 0.09)";
    ctx.fill();
    ctx.strokeStyle = dashed ? "#b0d500" : "#caf300";
    ctx.lineWidth = dashed ? 1.2 : 1.6;
    if (dashed) ctx.setLineDash([5, 4]);
    ctx.stroke();
    ctx.setLineDash([]);

    // Sightline to target
    ctx.beginPath();
    ctx.moveTo(ex, ey);
    ctx.lineTo(tx, ty);
    ctx.strokeStyle = dashed ? "rgba(176,213,0,0.45)" : "rgba(202,243,0,0.55)";
    ctx.lineWidth = 1;
    ctx.stroke();

    // Target crosshair
    ctx.strokeStyle = dashed ? "#b0d500" : "#caf300";
    ctx.beginPath();
    ctx.moveTo(tx - 6, ty);
    ctx.lineTo(tx + 6, ty);
    ctx.moveTo(tx, ty - 6);
    ctx.lineTo(tx, ty + 6);
    ctx.stroke();

    // Camera eye badge
    ctx.fillStyle = dashed ? "#b0d500" : "#caf300";
    ctx.beginPath();
    ctx.arc(ex, ey, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#171e00";
    ctx.font = "bold 9px Rajdhani, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(dashed ? "E" : "C", ex, ey + 0.5);
    ctx.restore();
  }

  function drawTopCanvas() {
    const { ctx, w, h } = resizeCanvas(topCanvas);
    ctx.fillStyle = "#0e0f09";
    ctx.fillRect(0, 0, w, h);

    // 1-meter floor grid
    const minWorld = pxToTop(0, 0, w, h);
    const maxWorld = pxToTop(w, h, w, h);
    ctx.strokeStyle = "rgba(68, 73, 50, 0.45)";
    ctx.lineWidth = 1;
    for (let gx = Math.floor(minWorld[0]); gx <= Math.ceil(maxWorld[0]); gx++) {
      const [px] = topToPx(gx, 0, w, h);
      ctx.beginPath();
      ctx.moveTo(px, 0);
      ctx.lineTo(px, h);
      ctx.stroke();
    }
    for (let gz = Math.floor(minWorld[1]); gz <= Math.ceil(maxWorld[1]); gz++) {
      const [, py] = topToPx(0, gz, w, h);
      ctx.beginPath();
      ctx.moveTo(0, py);
      ctx.lineTo(w, py);
      ctx.stroke();
    }

    // Origin axes
    const [ox, oz] = topToPx(0, 0, w, h);
    ctx.strokeStyle = "rgba(202, 243, 0, 0.2)";
    ctx.beginPath();
    ctx.moveTo(ox, 0);
    ctx.lineTo(ox, h);
    ctx.moveTo(0, oz);
    ctx.lineTo(w, oz);
    ctx.stroke();

    // Set blocks
    for (const b of state.scene.setBlocks) {
      const [bx, bz] = topToPx(b.position[0], b.position[2], w, h);
      const bw = b.size[0] * state.topView.ppm;
      const bd = b.size[2] * state.topView.ppm;
      ctx.save();
      ctx.translate(bx, bz);
      ctx.rotate(-b.rotationY * DEG);
      ctx.fillStyle = b.kind === "backdrop" ? "rgba(90,95,105,0.45)" : `${b.maskColor}55`;
      ctx.strokeStyle = state.selected.type === "block" && state.selected.id === b.id ? "#caf300" : b.maskColor;
      ctx.lineWidth = state.selected.type === "block" && state.selected.id === b.id ? 2 : 1.2;
      ctx.fillRect(-bw * 0.5, -bd * 0.5, bw, bd);
      ctx.strokeRect(-bw * 0.5, -bd * 0.5, bw, bd);
      ctx.fillStyle = "#e4e3d9";
      ctx.font = "600 10px Rajdhani, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(b.label.toUpperCase(), 0, 3);
      ctx.restore();
    }

    // GLB props
    for (const p of state.scene.props) {
      const [px, pz] = topToPx(p.position[0], p.position[2], w, h);
      ctx.save();
      ctx.translate(px, pz);
      ctx.fillStyle = p.maskColor;
      ctx.strokeStyle = state.selected.type === "prop" && state.selected.id === p.id ? "#caf300" : "#0e0f09";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(0, -8);
      ctx.lineTo(8, 0);
      ctx.lineTo(0, 8);
      ctx.lineTo(-8, 0);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#e4e3d9";
      ctx.font = "600 9px Rajdhani, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(p.label.toUpperCase(), 0, -12);
      ctx.restore();
    }

    // Lights on orbit ring
    const lightRingR = 3.8;
    const focusX = state.scene.camera.target[0];
    const focusZ = state.scene.camera.target[2];
    for (const l of state.scene.lights) {
      const rad = l.azimuth * DEG;
      const lxM = focusX + Math.sin(rad) * lightRingR;
      const lzM = focusZ + Math.cos(rad) * lightRingR;
      const [lx, ly] = topToPx(lxM, lzM, w, h);
      const [fx, fy] = topToPx(focusX, focusZ, w, h);
      const color = schema.kelvinToHex(l.kelvin);
      ctx.save();
      ctx.strokeStyle = `${color}55`;
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.moveTo(lx, ly);
      ctx.lineTo(fx, fy);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = color;
      ctx.strokeStyle = state.selected.type === "light" && state.selected.id === l.id ? "#caf300" : "#0e0f09";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(lx, ly, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#e4e3d9";
      ctx.font = "700 9px Rajdhani, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(l.role.toUpperCase(), lx, ly - 11);
      ctx.restore();
    }

    // Camera frustums + motion path (arc for orbit, line for linear)
    if (state.scene.endCamera) {
      drawFrustumTop(ctx, state.scene.endCamera, w, h, true);
      ctx.save();
      ctx.strokeStyle = "#caf300";
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      if (state.scene.endCamera.path === "orbit" && typeof schema.sampleCameraAt === "function") {
        const steps = 36;
        let midPx = null;
        let prevMidPx = null;
        for (let i = 0; i <= steps; i++) {
          const sample = schema.sampleCameraAt(state.scene, i / steps);
          const [px, py] = topToPx(sample.position[0], sample.position[2], w, h);
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
          if (i === Math.floor(steps / 2) - 1) prevMidPx = [px, py];
          if (i === Math.floor(steps / 2)) midPx = [px, py];
        }
        ctx.stroke();
        if (prevMidPx && midPx) {
          const ang = Math.atan2(midPx[1] - prevMidPx[1], midPx[0] - prevMidPx[0]);
          ctx.setLineDash([]);
          ctx.fillStyle = "#caf300";
          ctx.beginPath();
          ctx.moveTo(midPx[0] + Math.cos(ang) * 5, midPx[1] + Math.sin(ang) * 5);
          ctx.lineTo(midPx[0] + Math.cos(ang + 2.5) * 6, midPx[1] + Math.sin(ang + 2.5) * 6);
          ctx.lineTo(midPx[0] + Math.cos(ang - 2.5) * 6, midPx[1] + Math.sin(ang - 2.5) * 6);
          ctx.closePath();
          ctx.fill();
        }
      } else {
        const [spx, spy] = topToPx(state.scene.camera.position[0], state.scene.camera.position[2], w, h);
        const [epx, epy] = topToPx(state.scene.endCamera.position[0], state.scene.endCamera.position[2], w, h);
        ctx.moveTo(spx, spy);
        ctx.lineTo(epx, epy);
        ctx.stroke();
      }
      ctx.restore();
    }
    drawFrustumTop(ctx, state.scene.camera, w, h, false);

    // Actors (matching mask.png semantic ID colors)
    for (const a of state.scene.actors) {
      const [ax, az] = topToPx(a.position[0], a.position[2], w, h);
      const isPrimary = state.scene.primaryActor === a.id;
      const isSel = state.selected.type === "actor" && state.selected.id === a.id;
      ctx.save();
      if (isPrimary || isSel) {
        ctx.strokeStyle = isSel ? "#caf300" : "rgba(202, 243, 0, 0.55)";
        ctx.lineWidth = isSel ? 2.5 : 1.5;
        ctx.beginPath();
        ctx.arc(ax, az, 15, 0, Math.PI * 2);
        ctx.stroke();
      }
      // Body facing arrow (azimuth 0 = +Z)
      const fRad = a.facing * DEG;
      ctx.strokeStyle = a.color;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(ax, az);
      ctx.lineTo(ax + Math.sin(fRad) * 20, az + Math.cos(fRad) * 20);
      ctx.stroke();
      // Head gaze tick
      const gRad = (a.facing + a.headYaw) * DEG;
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(ax, az);
      ctx.lineTo(ax + Math.sin(gRad) * 14, az + Math.cos(gRad) * 14);
      ctx.stroke();
      // Circle body
      ctx.fillStyle = a.color;
      ctx.strokeStyle = "#0e0f09";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(ax, az, 10, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#e4e3d9";
      ctx.font = "700 10px Rajdhani, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(a.label.toUpperCase(), ax, az - 19);
      ctx.restore();
    }

    ctx.fillStyle = "rgba(197, 201, 172, 0.65)";
    ctx.font = "600 9px Rajdhani, sans-serif";
    ctx.textAlign = "left";
    ctx.fillText("+X RIGHT · +Z TOWARD VIEWER · DRAG TO STAGE · WHEEL TO ZOOM", 8, h - 8);
  }

  function drawElevCanvas() {
    const { ctx, w, h } = resizeCanvas(elevCanvas);
    ctx.fillStyle = "#0e0f09";
    ctx.fillRect(0, 0, w, h);

    // Elevation grid
    const minW = pxToElev(0, h, w, h);
    const maxW = pxToElev(w, 0, w, h);
    ctx.strokeStyle = "rgba(68, 73, 50, 0.4)";
    ctx.lineWidth = 1;
    for (let gz = Math.floor(minW[0]); gz <= Math.ceil(maxW[0]); gz++) {
      const [px] = elevToPx(gz, 0, w, h);
      ctx.beginPath();
      ctx.moveTo(px, 0);
      ctx.lineTo(px, h);
      ctx.stroke();
    }
    for (let gy = Math.floor(minW[1]); gy <= Math.ceil(maxW[1]); gy++) {
      const [, py] = elevToPx(0, gy, w, h);
      ctx.beginPath();
      ctx.moveTo(0, py);
      ctx.lineTo(w, py);
      ctx.stroke();
    }

    // Ground plane y = 0
    const [, groundY] = elevToPx(0, 0, w, h);
    ctx.strokeStyle = "rgba(202, 243, 0, 0.55)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(0, groundY);
    ctx.lineTo(w, groundY);
    ctx.stroke();

    // Set block silhouettes
    for (const b of state.scene.setBlocks) {
      const [x1, yTop] = elevToPx(b.position[2] - b.size[2] * 0.5, b.position[1] + b.size[1], w, h);
      const [x2, yBot] = elevToPx(b.position[2] + b.size[2] * 0.5, b.position[1], w, h);
      ctx.fillStyle = b.kind === "backdrop" ? "rgba(90,95,105,0.35)" : `${b.maskColor}44`;
      ctx.strokeStyle = b.maskColor;
      ctx.fillRect(x1, yTop, Math.max(4, x2 - x1), Math.max(4, yBot - yTop));
      ctx.strokeRect(x1, yTop, Math.max(4, x2 - x1), Math.max(4, yBot - yTop));
    }

    // Actor height silhouettes
    for (const a of state.scene.actors) {
      const visualH = a.pose === "sitting" ? a.height * 0.75 : a.height;
      const [ax, ayBot] = elevToPx(a.position[2], a.position[1], w, h);
      const [, ayTop] = elevToPx(a.position[2], a.position[1] + visualH, w, h);
      ctx.strokeStyle = a.color;
      ctx.fillStyle = `${a.color}66`;
      ctx.lineWidth = 1.5;
      ctx.fillRect(ax - 7, ayTop, 14, Math.max(10, ayBot - ayTop));
      ctx.strokeRect(ax - 7, ayTop, 14, Math.max(10, ayBot - ayTop));
      ctx.fillStyle = "#e4e3d9";
      ctx.font = "700 9px Rajdhani, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(a.label.toUpperCase(), ax, ayTop - 6);
    }

    // Camera vertical FOV cones
    const drawElevCam = (cam, dashed) => {
      const [ex, ey] = elevToPx(cam.position[2], cam.position[1], w, h);
      const [tx, ty] = elevToPx(cam.target[2], cam.target[1], w, h);
      const fov = schema.computeLensFov(cam.lensMm, state.scene.aspect);
      const dz = cam.target[2] - cam.position[2];
      const dy = cam.target[1] - cam.position[1];
      const ang = Math.atan2(dy, dz);
      const distM = Math.max(2, Math.min(8, Math.hypot(dz, dy) || 3));
      const hv = fov.vFovRad * 0.5;
      const [ux, uy] = elevToPx(cam.position[2] + Math.cos(ang + hv) * distM, cam.position[1] + Math.sin(ang + hv) * distM, w, h);
      const [lx, ly] = elevToPx(cam.position[2] + Math.cos(ang - hv) * distM, cam.position[1] + Math.sin(ang - hv) * distM, w, h);
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(ex, ey);
      ctx.lineTo(ux, uy);
      ctx.lineTo(lx, ly);
      ctx.closePath();
      ctx.fillStyle = dashed ? "rgba(176, 213, 0, 0.06)" : "rgba(202, 243, 0, 0.09)";
      ctx.fill();
      ctx.strokeStyle = dashed ? "#b0d500" : "#caf300";
      if (dashed) ctx.setLineDash([4, 4]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = dashed ? "#b0d500" : "#caf300";
      ctx.beginPath();
      ctx.arc(ex, ey, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = dashed ? "#b0d500" : "#caf300";
      ctx.beginPath();
      ctx.moveTo(tx - 5, ty);
      ctx.lineTo(tx + 5, ty);
      ctx.moveTo(tx, ty - 5);
      ctx.lineTo(tx, ty + 5);
      ctx.stroke();
      ctx.restore();
    };
    if (state.scene.endCamera) drawElevCam(state.scene.endCamera, true);
    drawElevCam(state.scene.camera, false);

    ctx.fillStyle = "rgba(197, 201, 172, 0.65)";
    ctx.font = "600 9px Rajdhani, sans-serif";
    ctx.textAlign = "left";
    ctx.fillText("GROUND Y=0 · DRAG CAMERA EYE/TARGET HEIGHT", 8, h - 8);
  }

  function drawCanvases() {
    drawTopCanvas();
    drawElevCanvas();
  }

  function hitTestTop(px, py, w, h) {
    const near = (x, y, r = 14) => Math.hypot(px - x, py - y) <= r;
    const [cx, cy] = topToPx(state.scene.camera.position[0], state.scene.camera.position[2], w, h);
    if (near(cx, cy, 12)) return { kind: "camEye", target: state.scene.camera, sel: { type: "camera", id: "camera" } };
    const [tx, ty] = topToPx(state.scene.camera.target[0], state.scene.camera.target[2], w, h);
    if (near(tx, ty, 11)) return { kind: "camTarget", target: state.scene.camera, sel: { type: "camera", id: "camera" } };
    if (state.scene.endCamera) {
      const [ecx, ecy] = topToPx(state.scene.endCamera.position[0], state.scene.endCamera.position[2], w, h);
      if (near(ecx, ecy, 12)) return { kind: "camEye", target: state.scene.endCamera, sel: { type: "endCamera", id: "endCamera" } };
      const [etx, ety] = topToPx(state.scene.endCamera.target[0], state.scene.endCamera.target[2], w, h);
      if (near(etx, ety, 11)) return { kind: "camTarget", target: state.scene.endCamera, sel: { type: "endCamera", id: "endCamera" } };
    }
    for (const a of state.scene.actors) {
      const [ax, az] = topToPx(a.position[0], a.position[2], w, h);
      if (near(ax, az, 14)) return { kind: "actor", item: a, sel: { type: "actor", id: a.id } };
    }
    for (const p of state.scene.props) {
      const [ppx, ppz] = topToPx(p.position[0], p.position[2], w, h);
      if (near(ppx, ppz, 12)) return { kind: "prop", item: p, sel: { type: "prop", id: p.id } };
    }
    const focusX = state.scene.camera.target[0];
    const focusZ = state.scene.camera.target[2];
    for (const l of state.scene.lights) {
      const rad = l.azimuth * DEG;
      const [lx, ly] = topToPx(focusX + Math.sin(rad) * 3.8, focusZ + Math.cos(rad) * 3.8, w, h);
      if (near(lx, ly, 12)) return { kind: "light", item: l, sel: { type: "light", id: l.id } };
    }
    for (const b of state.scene.setBlocks) {
      const [bx, bz] = topToPx(b.position[0], b.position[2], w, h);
      const r = Math.max(16, Math.min(b.size[0], b.size[2]) * state.topView.ppm * 0.55);
      if (near(bx, bz, r)) return { kind: "block", item: b, sel: { type: "block", id: b.id } };
    }
    return null;
  }

  // Drag state stores *identities* (selection type + id), never object
  // references: recompute() runs schema.normalizeScene(), which rebuilds every
  // camera/actor/prop/light/block object, so a reference captured on
  // pointerdown goes stale after the first pointermove.
  function resolveSel(sel) {
    const s = state.scene;
    switch (sel.type) {
      case "camera":
        return s.camera;
      case "endCamera":
        return s.endCamera;
      case "actor":
        return s.actors.find((a) => a.id === sel.id) || null;
      case "prop":
        return s.props.find((p) => p.id === sel.id) || null;
      case "light":
        return s.lights.find((l) => l.id === sel.id) || null;
      case "block":
        return s.setBlocks.find((b) => b.id === sel.id) || null;
      default:
        return null;
    }
  }

  function localPoint(canvas, e) {
    const rect = canvas.getBoundingClientRect();
    return { px: e.clientX - rect.left, py: e.clientY - rect.top, w: rect.width, h: rect.height };
  }

  // Coalesce pointermove bursts into one normalize/compile/redraw per frame.
  let dragFrame = 0;
  function scheduleDragApply() {
    if (dragFrame) return;
    dragFrame = requestAnimationFrame(() => {
      dragFrame = 0;
      applyDrag();
    });
  }

  function applyDrag() {
    const d = state.drag;
    if (!d || !d.pending) return;
    const obj = resolveSel(d.sel);
    if (!obj) {
      state.drag = null;
      return;
    }
    const { px, py, w, h } = d.pending;
    d.pending = null;
    const snap = (v) => Math.round(v * 20) / 20;

    if (d.view === "top") {
      const [wx, wz] = pxToTop(px, py, w, h);
      if (d.kind === "light") {
        const dx = wx - state.scene.camera.target[0];
        const dz = wz - state.scene.camera.target[2];
        obj.azimuth = Math.round(Math.atan2(dx, dz) * RAD);
      } else {
        const vec = d.kind === "camTarget" ? obj.target : obj.position;
        vec[0] = snap(wx + d.offset[0]);
        vec[2] = snap(wz + d.offset[1]);
      }
    } else {
      const [wz, wy] = pxToElev(px, py, w, h);
      const vec = d.kind === "target" ? obj.target : obj.position;
      vec[2] = snap(wz + d.offset[0]);
      vec[1] = snap(Math.max(0.05, wy + d.offset[1]));
    }
    recompute();
  }

  function beginDrag(canvas, e, view, hit, anchor, toWorld) {
    const p = localPoint(canvas, e);
    const [ga, gb] = toWorld(p.px, p.py, p.w, p.h);
    state.selected = hit.sel;
    state.drag = {
      view,
      kind: hit.kind,
      sel: hit.sel,
      pointerId: e.pointerId,
      // Keep the grab point under the cursor instead of snapping the object's
      // centre to it on the first move.
      offset: anchor ? [anchor[0] - ga, anchor[1] - gb] : [0, 0],
      pending: null,
    };
    canvas.setPointerCapture(e.pointerId);
    e.preventDefault();
    renderOutliner();
    renderInspector();
    drawCanvases();
  }

  function moveDrag(canvas, e, view) {
    const d = state.drag;
    if (!d || d.view !== view || d.pointerId !== e.pointerId) return;
    d.pending = localPoint(canvas, e);
    scheduleDragApply();
  }

  function endDrag(e) {
    const d = state.drag;
    if (!d || d.pointerId !== e.pointerId) return;
    if (d.pending) applyDrag();
    state.drag = null;
  }

  topCanvas.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    const p = localPoint(topCanvas, e);
    const hit = hitTestTop(p.px, p.py, p.w, p.h);
    if (!hit) return;
    const obj = hit.target || hit.item;
    let anchor = null;
    if (hit.kind === "camTarget") anchor = [obj.target[0], obj.target[2]];
    else if (hit.kind !== "light") anchor = [obj.position[0], obj.position[2]];
    beginDrag(topCanvas, e, "top", hit, anchor, pxToTop);
  });

  topCanvas.addEventListener("pointermove", (e) => moveDrag(topCanvas, e, "top"));
  topCanvas.addEventListener("pointerup", endDrag);
  topCanvas.addEventListener("pointercancel", endDrag);
  topCanvas.addEventListener("lostpointercapture", endDrag);

  topCanvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.12 : 0.89;
      state.topView.ppm = Math.max(16, Math.min(180, state.topView.ppm * factor));
      drawTopCanvas();
    },
    { passive: false },
  );

  elevCanvas.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    const { px, py, w, h } = localPoint(elevCanvas, e);
    const check = (cam, sel, kind) => {
      const [x, y] = elevToPx(kind === "eye" ? cam.position[2] : cam.target[2], kind === "eye" ? cam.position[1] : cam.target[1], w, h);
      return Math.hypot(px - x, py - y) <= 13 ? { cam, sel, kind } : null;
    };
    const hit =
      check(state.scene.camera, { type: "camera", id: "camera" }, "eye") ||
      check(state.scene.camera, { type: "camera", id: "camera" }, "target") ||
      (state.scene.endCamera && check(state.scene.endCamera, { type: "endCamera", id: "endCamera" }, "eye")) ||
      (state.scene.endCamera && check(state.scene.endCamera, { type: "endCamera", id: "endCamera" }, "target"));
    if (!hit) return;
    const vec = hit.kind === "eye" ? hit.cam.position : hit.cam.target;
    beginDrag(elevCanvas, e, "elev", hit, [vec[2], vec[1]], pxToElev);
  });

  elevCanvas.addEventListener("pointermove", (e) => moveDrag(elevCanvas, e, "elev"));
  elevCanvas.addEventListener("pointerup", endDrag);
  elevCanvas.addEventListener("pointercancel", endDrag);
  elevCanvas.addEventListener("lostpointercapture", endDrag);

  // Resize observer keeps both canvases razor sharp
  const ro = new ResizeObserver(() => drawCanvases());
  ro.observe(topCanvas.parentElement);
  ro.observe(elevCanvas.parentElement);

  // ── Local Framefields Mode API Calls ─────────────────────────────────────

  function renderShotsList() {
    if (!isLocal) return;
    shotsListEl.innerHTML = "";
    for (const s of state.shots) {
      const active = s.id === state.currentShotId;
      shotsListEl.appendChild(
        el(
          "button",
          {
            type: "button",
            class: `ms-list-item ${active ? "is-selected" : ""}`,
            onClick: () => loadShot(s.id),
          },
          [
            el("span", { class: "ms-item-label", text: s.id }),
            el("span", { class: "ms-item-meta", text: s.hasStart ? "READY" : "DRAFT" }),
          ],
        ),
      );
    }
  }

  function renderPassViewer() {
    if (!isLocal) return;
    passTabsEl.innerHTML = "";
    for (const def of PASS_DEFS) {
      const exists = Boolean(state.artifacts[def.key]);
      const active = state.activePass === def.key;
      passTabsEl.appendChild(
        el("button", {
          type: "button",
          class: `ms-btn ms-btn-sm ${active ? "is-active" : ""}`,
          disabled: !exists && def.key !== "start.png",
          onClick: () => {
            state.activePass = def.key;
            renderPassViewer();
          },
          text: def.label,
        }),
      );
    }

    viewerBodyEl.innerHTML = "";
    const def = PASS_DEFS.find((d) => d.key === state.activePass) || PASS_DEFS[0];
    const url = state.artifacts[def.key];
    if (!url) {
      viewerBodyEl.appendChild(
        el("div", {
          class: "ms-viewer-empty",
          text: state.busy
            ? "Rendering via Framefields WebGPU…"
            : "Click Render Shot to generate Framefields passes",
        }),
      );
      return;
    }
    const busted = `${url}?t=${state.artifactBust}`;
    if (def.kind === "video") {
      viewerBodyEl.appendChild(el("video", { src: busted, controls: true, loop: true, autoplay: true, muted: true }));
    } else if (def.kind === "download") {
      viewerBodyEl.appendChild(
        el("div", { class: "ms-viewer-empty" }, [
          el("a", { class: "ms-btn is-primary", href: busted, download: def.key, text: `Download ${def.key}` }),
        ]),
      );
    } else {
      viewerBodyEl.appendChild(el("img", { src: busted, alt: def.label }));
    }
  }

  function setBusy(flag) {
    state.busy = flag;
    if (saveBtn) saveBtn.disabled = flag;
    if (renderTopBtn) {
      renderTopBtn.disabled = flag;
      renderTopBtn.textContent = flag ? "Rendering…" : "Render Shot";
    }
  }

  async function refreshShotsList(selectId) {
    const res = await fetch(`${apiBase}?action=list_shots`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Failed to list shots.");
    state.shots = data.shots || [];
    renderShotsList();
    const target = selectId || state.currentShotId || state.shots[0]?.id;
    if (target) await loadShot(target);
  }

  async function loadShot(id) {
    const res = await fetch(`${apiBase}?action=get_shot&id=${encodeURIComponent(id)}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `Failed to load shot "${id}".`);
    state.currentShotId = id;
    state.scene = schema.normalizeScene(data.scene);
    state.artifacts = data.artifacts || {};
    state.artifactBust = Date.now();
    state.selected = { type: "camera", id: "camera" };
    renderShotsList();
    recompute(`Loaded shot "${id}".`);
    renderPassViewer();
  }

  async function createNewShot() {
    const id = window.prompt("New shot ID (letters, digits, -, _):", `sh${String((state.shots.length + 1) * 10).padStart(3, "0")}`);
    if (!id) return;
    try {
      const res = await fetch(`${apiBase}?action=new_shot`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: id.trim(), preset: "two-shot-dialogue" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to create shot.");
      await refreshShotsList(data.id);
    } catch (err) {
      setStatus(err.message, "error");
    }
  }

  async function saveCurrentShot() {
    if (!state.currentShotId) return;
    setBusy(true);
    try {
      const res = await fetch(`${apiBase}?action=save_shot&id=${encodeURIComponent(state.currentShotId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scene: state.scene }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Save failed.");
      setStatus(`Saved ${state.currentShotId}/scene.json.`, "ok");
    } catch (err) {
      setStatus(err.message, "error");
    } finally {
      setBusy(false);
    }
  }

  async function renderCurrentShot() {
    if (!state.currentShotId) return;
    setBusy(true);
    setStatus(`Rendering ${state.currentShotId} via Framefields WebGPU…`);
    renderPassViewer();
    try {
      const res = await fetch(`${apiBase}?action=render&id=${encodeURIComponent(state.currentShotId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          scene: state.scene,
          endPasses: state.renderOpts.endPasses,
          skipVideo: state.renderOpts.skipVideo,
          skipGlb: state.renderOpts.skipGlb,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Render failed.");
      state.artifacts = data.artifacts || {};
      state.artifactBust = Date.now();
      if (state.artifacts["start.png"] && !state.artifacts[state.activePass]) {
        state.activePass = "start.png";
      }
      renderPassViewer();
      await refreshShotsList(state.currentShotId);
      setStatus(`Rendered ${Object.keys(state.artifacts).length} artifact(s) for ${state.currentShotId}.`, "ok");
    } catch (err) {
      setStatus(err.message, "error");
    } finally {
      setBusy(false);
      renderPassViewer();
    }
  }

  async function uploadGlbProp(file) {
    if (!state.currentShotId) return;
    setBusy(true);
    try {
      const form = new FormData();
      form.append("file", file);
      const res = await fetch(`${apiBase}?action=upload_prop&id=${encodeURIComponent(state.currentShotId)}`, {
        method: "POST",
        body: form,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Upload failed.");
      const idx = state.scene.props.length + 1;
      const prop = {
        id: `prop-${idx}`,
        label: data.filename.replace(/\.(glb|gltf)$/i, ""),
        src: data.path,
        position: [0, 0, 0],
        scale: [1, 1, 1],
        rotationY: 0,
        rotation: [0, 0, 0],
        maskColor: schema.BLOCK_SEMANTIC_PALETTE[(state.scene.setBlocks.length + idx) % schema.BLOCK_SEMANTIC_PALETTE.length],
      };
      state.scene.props.push(prop);
      state.selected = { type: "prop", id: prop.id };
      recompute(`Uploaded prop ${data.filename}.`);
    } catch (err) {
      setStatus(err.message, "error");
    } finally {
      setBusy(false);
    }
  }

  // Initial mount
  recompute();
  if (isLocal) {
    refreshShotsList().catch((err) => setStatus(err.message, "error"));
  }
}
