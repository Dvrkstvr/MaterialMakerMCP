import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { exportTimeoutMs, godotExe, godotExtraArgs, mmSourceDir } from "./config.js";
import { loadPtex, savePtex, addNode, connect, removeNode } from "./ptex.js";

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

  const stdout = await new Promise<string>((resolve, reject) => {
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
      if (signal || (code !== 0 && code !== null)) {
        reject(
          new Error(
            `Godot exited with ${signal ?? `code ${code}`} (a crash here usually means the GPU export path failed). Output tail:\n${buf.slice(-2000)}`
          )
        );
      } else {
        resolve(buf);
      }
    });
  });

  const after = listFilesRecursive(outAbs);
  const files: string[] = [];
  for (const [file, mtime] of after) {
    const prev = before.get(file);
    if (prev === undefined || mtime > prev) files.push(file);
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
 * project where the Material node is removed and an export node is attached
 * to the requested output.
 */
export async function renderNodePreview(opts: {
  ptexFile: string;
  node: string;
  port?: number;
  size?: number;
}): Promise<{ file: string; result: ExportResult }> {
  const graph = loadPtex(opts.ptexFile);
  const port = opts.port ?? 0;
  if (!graph.nodes.some((n) => n.name === opts.node)) {
    throw new Error(`Node "${opts.node}" not found in ${opts.ptexFile}`);
  }

  // Remove exporting nodes so only the preview is rendered.
  for (const n of [...graph.nodes]) {
    if (n.type === "material" || n.type === "export" || n.type === "material_export") {
      if (n.name !== opts.node) removeNode(graph, n.name);
    }
  }

  const previewName = "mcp_preview_export";
  const { node } = addNode(graph, "export", {
    name: previewName,
    params: { suffix: "mcp_preview", format: 0, size: 10 },
  });
  void node;
  connect(graph, opts.node, port, previewName, 0);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-mcp-preview-"));
  const tmpPtex = path.join(tmpDir, "preview.ptex");
  savePtex(tmpPtex, graph);

  const result = await runExport({
    ptexFile: tmpPtex,
    outputDir: tmpDir,
    size: opts.size ?? 256,
    outputFilePattern: "preview",
  });

  const file = path.join(tmpDir, "mcp_preview.png");
  if (!fs.existsSync(file)) {
    const found = result.files.find((f) => f.endsWith(".png"));
    if (found) return { file: found, result };
    throw new Error(
      `Preview render produced no PNG. Export output:\n${result.stdoutTail}\nWarnings: ${result.warnings.join("; ")}`
    );
  }
  return { file, result };
}
