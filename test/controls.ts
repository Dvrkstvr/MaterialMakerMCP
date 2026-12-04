import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { newMaterialGraph, addNode, connect, savePtex, loadPtex } from "../src/ptex.js";
import { addSlider, addPreset, setControl, listControls } from "../src/controls.js";
import { renderNodePreview } from "../src/exporter.js";

const dir = path.join(os.tmpdir(), "mm-mcp-controls");
fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(dir, { recursive: true });

// Puddle-style setup: noise mask -> blend into roughness, slider drives blend amount.
const g = newMaterialGraph();
const base = addNode(g, "uniform_greyscale", { params: { color: 0.8 } }).node; // rough base
const mask = addNode(g, "voronoi", { params: { scale_x: 4, scale_y: 4 } }).node;
const blend = addNode(g, "blend", { params: { amount: 0.0, blend_type: 0 } }).node;
const albedo = addNode(g, "uniform", {}).node;
connect(g, albedo.name, 0, "Material", 0);
connect(g, base.name, 0, blend.name, 1);
connect(g, mask.name, 2, blend.name, 2);
connect(g, blend.name, 0, "Material", 2); // roughness

const slider = addSlider(g, {
  remoteName: "controls",
  label: "Puddles",
  links: [{ node: blend.name, param: "amount" }],
  value: 0.25,
});
console.log("slider:", slider.paramName, "warnings:", slider.warnings);

const preset = addPreset(g, {
  remoteName: "controls",
  label: "Weather",
  configurations: {
    Dry: [{ node: blend.name, param: "amount", value: 0 }],
    Damp: [{ node: blend.name, param: "amount", value: 0.4 }],
    Soaked: [{ node: blend.name, param: "amount", value: 0.9 }],
  },
  apply: "Damp",
});
console.log("preset:", preset.paramName, "warnings:", preset.warnings);

const file = path.join(dir, "puddles.ptex");
savePtex(file, g);

// Reload, flip controls, verify propagation.
const g2 = loadPtex(file);
console.log("controls:", JSON.stringify(listControls(g2)));
const r1 = setControl(g2, "controls", "Puddles", 0.8);
console.log("set slider ->", JSON.stringify(r1.applied));
const r2 = setControl(g2, "controls", "Weather", "Soaked");
console.log("set preset ->", JSON.stringify(r2.applied));
savePtex(file, g2);

const check = loadPtex(file);
const blendNode = check.nodes.find((n) => n.name === blend.name)!;
console.log("blend.amount now:", blendNode.parameters.amount, "(expect 0.9)");

// Make sure the file still renders in Material Maker.
const prev = await renderNodePreview({ ptexFile: file, node: blend.name, size: 64 });
console.log("render with remote node present:", fs.existsSync(prev.file) ? "OK" : "FAILED");
