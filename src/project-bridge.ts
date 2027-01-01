import fs from "node:fs/promises";
import path from "node:path";

export interface MasterGradeCharacterMeta {
  name: string;
  description: string;
}

export interface MasterGradeProjectInfo {
  exists: boolean;
  path: string | null;
  name: string;
  characters: Record<string, MasterGradeCharacterMeta>;
  forbiddenNouns: string[];
}

async function fileExists(p: string): Promise<boolean> {
  try {
    const st = await fs.stat(p);
    return st.isFile();
  } catch {
    return false;
  }
}

async function findProjectJsonUpward(startDir: string): Promise<string | null> {
  let curr = path.resolve(startDir);
  while (true) {
    const candidate = path.join(curr, ".mastergrade", "project.json");
    if (await fileExists(candidate)) return candidate;
    const parent = path.dirname(curr);
    if (parent === curr) return null;
    curr = parent;
  }
}

/**
 * Strictly read-only loader for `.mastergrade/project.json`.
 * Keeps `src/prompt-compiler.js` pure and zero-drift by returning an explicit
 * `characters` map that callers pass into `compilePrompt(scene, { characters })`.
 */
export async function loadMasterGradeProject(options: {
  projectRoot?: string;
  scenePath?: string;
}): Promise<MasterGradeProjectInfo> {
  let projectFile: string | null = null;

  if (options.projectRoot && options.projectRoot.trim()) {
    const root = path.resolve(options.projectRoot.trim());
    const direct = path.join(root, ".mastergrade", "project.json");
    if (await fileExists(direct)) {
      projectFile = direct;
    }
  } else if (process.env.MASTERGRADE_PROJECT && process.env.MASTERGRADE_PROJECT.trim()) {
    const envRoot = path.resolve(process.env.MASTERGRADE_PROJECT.trim());
    const direct = path.join(envRoot, ".mastergrade", "project.json");
    if (await fileExists(direct)) {
      projectFile = direct;
    }
  } else if (options.scenePath) {
    projectFile = await findProjectJsonUpward(path.dirname(path.resolve(options.scenePath)));
  }

  if (!projectFile) {
    return {
      exists: false,
      path: null,
      name: "",
      characters: {},
      forbiddenNouns: [],
    };
  }

  const rawText = await fs.readFile(projectFile, "utf8");
  const raw = JSON.parse(rawText);
  const characters: Record<string, MasterGradeCharacterMeta> = {};

  if (Array.isArray(raw.characters)) {
    for (const c of raw.characters) {
      if (!c || typeof c !== "object") continue;
      const id = typeof c.id === "string" ? c.id.trim() : "";
      const name = typeof c.name === "string" ? c.name.trim() : id;
      const identity = typeof c.identity === "string" ? c.identity.trim() : "";
      if (!id && !name) continue;
      const entry: MasterGradeCharacterMeta = { name: name || id, description: identity };
      if (id) {
        characters[id] = entry;
        characters[id.toLowerCase()] = entry;
      }
      if (name) {
        characters[name] = entry;
        characters[name.toLowerCase()] = entry;
      }
    }
  }

  const forbiddenNouns = Array.isArray(raw.forbidden_nouns)
    ? Array.from(
        new Set(
          raw.forbidden_nouns
            .map((v: unknown) => (typeof v === "string" ? v.trim() : ""))
            .filter(Boolean),
        ),
      )
    : [];

  return {
    exists: true,
    path: projectFile,
    name: typeof raw.name === "string" ? raw.name : "",
    characters,
    forbiddenNouns,
  };
}
