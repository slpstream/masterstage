import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const DEFAULT_FRAMEFIELDS_DIR = path.resolve(REPO_ROOT, "..", "framefields", "packages", "framefields");

function hasFramefieldsEntry(dir: string): boolean {
  return fs.existsSync(path.join(dir, "dist", "index.mjs"));
}

/**
 * Allows pointing `FRAMEFIELDS_DIR` at either the Framefields repository root
 * or directly at `packages/framefields`.
 */
function normalizeFramefieldsCandidate(dir: string): string {
  const resolved = path.resolve(dir);
  if (hasFramefieldsEntry(resolved)) return resolved;
  const monorepoPkg = path.join(resolved, "packages", "framefields");
  if (hasFramefieldsEntry(monorepoPkg)) return monorepoPkg;
  return resolved;
}

/**
 * Resolves the local Framefields package directory without relying on `NODE_PATH`.
 */
export function resolveFramefieldsDir(explicitDir?: string): string {
  if (explicitDir) {
    return normalizeFramefieldsCandidate(explicitDir);
  }
  if (process.env.FRAMEFIELDS_DIR) {
    return normalizeFramefieldsCandidate(process.env.FRAMEFIELDS_DIR);
  }

  const candidates = [
    path.resolve(REPO_ROOT, "..", "framefields", "packages", "framefields"),
    path.resolve(REPO_ROOT, "..", "frames", "packages", "framefields"),
    path.resolve(REPO_ROOT, "node_modules", "framefields"),
    path.resolve(REPO_ROOT, "..", "node_modules", "framefields"),
  ];
  for (const candidate of candidates) {
    if (hasFramefieldsEntry(candidate)) {
      return candidate;
    }
  }
  return DEFAULT_FRAMEFIELDS_DIR;
}

/**
 * Dynamically imports Framefields's built ESM public entry point via `pathToFileURL`.
 */
export async function loadFramefields(explicitDir?: string): Promise<any> {
  const dir = resolveFramefieldsDir(explicitDir);
  const entryPath = path.join(dir, "dist", "index.mjs");
  if (!fs.existsSync(entryPath)) {
    throw new Error(
      `Framefields entry not found at "${entryPath}". ` +
        `Install/build Framefields (https://github.com/gatewai-dev/framefields) and set FRAMEFIELDS_DIR ` +
        `or pass --framefields-dir pointing to the repo root or packages/framefields. See INSTALL.md for details.`,
    );
  }
  return import(pathToFileURL(entryPath).href);
}

/**
 * Optionally resolves `sharp` from Framefields's `node_modules` directory.
 */
export async function loadSharp(explicitDir?: string): Promise<any> {
  const dir = resolveFramefieldsDir(explicitDir);
  const pkgPath = path.join(dir, "package.json");
  if (!fs.existsSync(pkgPath)) {
    throw new Error(`Framefields package.json not found at "${pkgPath}".`);
  }
  const req = createRequire(pkgPath);
  const resolved = req.resolve("sharp");
  const mod = await import(pathToFileURL(resolved).href);
  return mod.default ?? mod;
}
