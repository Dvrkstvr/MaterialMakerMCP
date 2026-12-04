import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

// Both src/ (tsx) and dist/ (tsc) sit one level below the repo root.
const here = path.dirname(fileURLToPath(import.meta.url));
export const repoRoot = path.resolve(here, "..");

function firstExisting(...candidates: (string | undefined)[]): string | undefined {
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return undefined;
}

/** Material Maker source checkout (vendored by scripts/setup.ps1). */
export const mmSourceDir =
  process.env.MM_SOURCE_DIR ?? path.join(repoRoot, "vendor", "material-maker");

/** Godot binary used to run the Material Maker project for exports. */
export const godotExe =
  process.env.GODOT_EXE ??
  firstExisting(
    path.join(repoRoot, "vendor", "godot", "Godot_v4.7.2-stable_win64_console.exe"),
    path.join(repoRoot, "vendor", "godot", "Godot_v4.7.2-stable_win64.exe")
  ) ??
  "godot";

/** Directory holding the .mmg node definitions. */
export const nodesDir =
  process.env.MM_NODES_DIR ??
  path.join(mmSourceDir, "addons", "material_maker", "nodes");

/** Extra args for Godot (e.g. "--rendering-driver d3d12"). */
export const godotExtraArgs = (process.env.GODOT_EXTRA_ARGS ?? "")
  .split(" ")
  .filter((s) => s.length > 0);

/** Default export timeout in ms. */
export const exportTimeoutMs = Number(process.env.MM_EXPORT_TIMEOUT_MS ?? 180_000);
