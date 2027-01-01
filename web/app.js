import * as schema from "/src/schema.js";
import * as compiler from "/src/prompt-compiler.js";
import { mountMasterStageUI } from "./stage-ui.js";

const root = document.getElementById("ms-root");
if (root) {
  mountMasterStageUI(root, {
    mode: "local",
    schema,
    compiler,
    apiBase: "api.php",
    workbenchUrl: "https://mastergrade.pro/dashboard/workbench.php",
    portalUrl: "https://mastergrade.pro/dashboard/main.php",
    initialPreset: "two-shot-dialogue",
  });
}
