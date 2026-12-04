import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { exportTimeoutMs, godotExe, godotExtraArgs, mmSourceDir } from "./config.js";
import { loadPtex, savePtex, addNode, connect, removeNode, PtexGraph } from "./ptex.js";

export interface ExportResult {
  ok: boolean;
  files: string[];
  stdoutTail: string;
  warnings: string[];
}

function ensureRunnable(): void {
  if (!fs.existsSync(mmSourceDir)) {
    throw new Error(
      `Material Maker source not found at ${mmSourceDir}. Run scripts/setup.ps1 (or set MM_SOURCE_DIR).`
    );
  }
  if (godotExe !== "godot" && !fs.existsSync(godotExe)) {
    throw new Error(`Godot binary not found at ${godotExe}. Run scripts/setup.ps1 (or set GODOT_EXE).`);
  }
  if (!fs.existsSync(path.join(mmSourceDir, ".godot"))) {
    throw new Error(
      `The Material Maker project has not been imported yet. Run scripts/setup.ps1 (it runs Godot once with --import).`
    );
  }
}

function listFilesRecursive(dir: string): Map<string, number> {
  const out = new Map<string, number>();
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      for (const [k, v] of listFilesRecursive(p)) out.set(k, v);
    } else {
      out.set(p, fs.statSync(p).mtimeMs);
    }
  }
  return out;
}

export async function runExport(opts: {
  ptexFile: string;
  outputDir: string;
  target?: string;
  size?: number;
  outputFilePattern?: string;
}): Promise<ExportResult> {
  ensureRunnable();
  const warnings: string[] = [];
  const ptexAbs = path.resolve(opts.ptexFile).replace(/\\/g, "/");
  const outAbs = path.resolve(opts.outputDir).replace(/\\/g, "/");
  fs.mkdirSync(outAbs, { recursive: true });

  const before = listFilesRecursive(outAbs);

  const args = [
    "--path",
    mmSourceDir,
    ...godotExtraArgs,
    "--export-material",
    // Use the long flag: Godot itself consumes "-t" (--always-on-top), so the
    // short form never reaches Material Maker's argument parser.
    "--target",
    opts.target ?? "Unity/URP",
    "-o",
    outAbs,
    "--output-file",
    opts.outputFilePattern ?? "%f",
    "--size",
    String(opts.size ?? 1024),
    ptexAbs,
  ];

  const { stdout, crash } = await new Promise<{ stdout: string; crash: string | null }>(
    (resolve, reject) => {
      const child = spawn(godotExe, args, { stdio: ["ignore", "pipe", "pipe"] });
      let buf = "";
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error(`Export timed out after ${exportTimeoutMs} ms. Output so far:\n${buf.slice(-2000)}`));
      }, exportTimeoutMs);
      child.stdout.on("data", (d) => (buf += d.toString()));
      child.stderr.on("data", (d) => (buf += d.toString()));
      child.on("error", (e) => {
        clearTimeout(timer);
        reject(new Error(`Failed to start Godot (${godotExe}): ${e.message}`));
      });
      child.on("close", (code, signal) => {
        clearTimeout(timer);
        const bad = signal ?? (code !== 0 && code !== null ? `code ${code}` : null);
        resolve({ stdout: buf, crash: bad ? String(bad) : null });
      });
    }
  );

  const after = listFilesRecursive(outAbs);
  const files: string[] = [];
  for (const [file, mtime] of after) {
    const prev = before.get(file);
    if (prev === undefined || mtime > prev) files.push(file);
  }

  // Godot sometimes takes an access violation during engine teardown, AFTER
  // the export finished and the files were written ("Done" printed). Treat
  // that as success with a warning; only fail when nothing was produced.
  if (crash) {
    if (files.length > 0) {
      warnings.push(`Godot crashed on exit (${crash}) after writing the export; the output files are usable.`);
    } else {
      throw new Error(
        `Godot exited with ${crash} and produced no files (a crash here usually means the GPU export path failed). Output tail:\n${stdout.slice(-2000)}`
      );
    }
  }

  if (!stdout.includes("Exporting Material") && !stdout.includes("Saving additional export")) {
    warnings.push(
      "Material Maker did not report exporting anything. The .ptex may have failed to load (check the path and JSON validity)."
    );
  }
  if (stdout.includes("Could not export files")) {
    warnings.push("Material Maker reported a full export failure for at least one node.");
  }
  if (files.length === 0) {
    warnings.push("No new files appeared in the output directory.");
  }

  return {
    ok: files.length > 0,
    files: files.sort(),
    stdoutTail: stdout.split(/\r?\n/).filter((l) => l.trim()).slice(-12).join("\n"),
    warnings,
  };
}

/**
 * Render one node's output to a PNG by exporting a temporary copy of the
 * graph where the Material node is removed and an export node is attached
 * to the requested output. Writes <fileBase>.png into outputDir.
 */
export async function exportNodePng(
  graph: PtexGraph,
  opts: {
    node: string;
    port?: number;
    size?: number;
    outputDir: string;
    fileBase: string;
  }
): Promise<{ file: string; result: ExportResult }> {
  const copy = structuredClone(graph);
  const port = opts.port ?? 0;
  if (!copy.nodes.some((n) => n.name === opts.node)) {
    throw new Error(`Node "${opts.node}" not found in the graph`);
  }

  // Remove exporting nodes so only the requested output is rendered.
  for (const n of [...copy.nodes]) {
    if (n.type === "material" || n.type === "export" || n.type === "material_export") {
      if (n.name !== opts.node) removeNode(copy, n.name);
    }
  }

  const exportName = "mcp_node_export";
  addNode(copy, "export", {
    name: exportName,
    params: { suffix: opts.fileBase, format: 0, size: 10 },
  });
  connect(copy, opts.node, port, exportName, 0);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-mcp-node-"));
  const tmpPtex = path.join(tmpDir, "node.ptex");
  savePtex(tmpPtex, copy);

  const result = await runExport({
    ptexFile: tmpPtex,
    outputDir: opts.outputDir,
    size: opts.size ?? 256,
    outputFilePattern: opts.fileBase,
  });

  const file = path.join(opts.outputDir, `${opts.fileBase}.png`);
  if (!fs.existsSync(file)) {
    const found = result.files.find((f) => f.endsWith(".png"));
    if (found) return { file: found, result };
    throw new Error(
      `Node render produced no PNG. Export output:\n${result.stdoutTail}\nWarnings: ${result.warnings.join("; ")}`
    );
  }
  return { file, result };
}

/** Render one node's output to a small PNG in a temp dir (preview use case). */
export async function renderNodePreview(opts: {
  ptexFile: string;
  node: string;
  port?: number;
  size?: number;
}): Promise<{ file: string; result: ExportResult }> {
  const graph = loadPtex(opts.ptexFile);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-mcp-preview-"));
  return exportNodePng(graph, {
    node: opts.node,
    port: opts.port,
    size: opts.size ?? 256,
    outputDir: tmpDir,
    fileBase: "mcp_preview",
  });
}
