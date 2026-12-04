import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { newMaterialGraph, addNode, connect, savePtex } from "../src/ptex.js";
import { runExport, renderNodePreview } from "../src/exporter.js";

const dir = path.join(os.tmpdir(), "mm-mcp-e2e");
fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(dir, { recursive: true });

// Build: perlin -> colorize -> Material albedo; perlin -> normal_map -> Material normal
const g = newMaterialGraph();
const perlin = addNode(g, "perlin", { params: { scale_x: 6, scale_y: 6, iterations: 5 } }).node;
const colorize = addNode(g, "colorize", {
  params: {
    gradient: {
      type: "Gradient",
      interpolation: 1,
      points: [
        { pos: 0, r: 0.2, g: 0.1, b: 0.05, a: 1 },
        { pos: 1, r: 0.8, g: 0.6, b: 0.4, a: 1 },
      ],
    },
  },
}).node;
const normalMap = addNode(g, "normal_map", {}).node;
connect(g, perlin.name, 0, colorize.name, 0);
connect(g, colorize.name, 0, "Material", 0);
connect(g, perlin.name, 0, normalMap.name, 0);
connect(g, normalMap.name, 0, "Material", 4);

const ptex = path.join(dir, "e2e_test.ptex");
savePtex(ptex, g);
console.log("built", ptex);

const exp = await runExport({ ptexFile: ptex, outputDir: path.join(dir, "out"), target: "Unity/URP", size: 256 });
console.log("EXPORT ok:", exp.ok);
console.log("EXPORT files:", exp.files.map((f) => path.basename(f)).join(", "));
console.log("EXPORT warnings:", exp.warnings);
console.log("EXPORT tail:", exp.stdoutTail.split("\n").slice(-4).join(" | "));

const prev = await renderNodePreview({ ptexFile: ptex, node: colorize.name, size: 128 });
console.log("PREVIEW file:", prev.file, fs.existsSync(prev.file) ? `(${fs.statSync(prev.file).size} bytes)` : "(missing)");
