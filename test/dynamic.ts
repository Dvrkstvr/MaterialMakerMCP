import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { newMaterialGraph, addNode, connect, savePtex } from "../src/ptex.js";
import { addSlider } from "../src/controls.js";
import { exportUnityDynamic } from "../src/unityExport.js";

const dir = path.join(os.tmpdir(), "mm-mcp-dynamic");
fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(dir, { recursive: true });

// Concrete with paintable damage: blend concrete albedo toward dark "broken"
// pattern; voronoi doubles as damage mask; perlin as heightmap.
const g = newMaterialGraph();
const concrete = addNode(g, "perlin", { params: { scale_x: 12, scale_y: 12 } }).node;
const concreteCol = addNode(g, "colorize", {
  params: {
    gradient: {
      type: "Gradient", interpolation: 1,
      points: [
        { pos: 0, r: 0.55, g: 0.55, b: 0.53, a: 1 },
        { pos: 1, r: 0.72, g: 0.72, b: 0.7, a: 1 },
      ],
    },
  },
}).node;
const damagePattern = addNode(g, "bricks", {}).node;
const damageCol = addNode(g, "colorize", {
  params: {
    gradient: {
      type: "Gradient", interpolation: 1,
      points: [
        { pos: 0, r: 0.15, g: 0.12, b: 0.1, a: 1 },
        { pos: 1, r: 0.45, g: 0.3, b: 0.2, a: 1 },
      ],
    },
  },
}).node;
const blend = addNode(g, "blend", { params: { amount: 0, blend_type: 0 } }).node;
const mask = addNode(g, "voronoi", { params: { scale_x: 5, scale_y: 5 } }).node;
const nmap = addNode(g, "normal_map", {}).node;

connect(g, concrete.name, 0, concreteCol.name, 0);
connect(g, damagePattern.name, 0, damageCol.name, 0);
connect(g, concreteCol.name, 0, blend.name, 1);
connect(g, damageCol.name, 0, blend.name, 2);
connect(g, mask.name, 2, blend.name, 0);
connect(g, blend.name, 0, "Material", 0); // albedo
connect(g, concrete.name, 0, nmap.name, 0);
connect(g, nmap.name, 0, "Material", 4); // normal
connect(g, concrete.name, 0, "Material", 6); // depth -> height export

addSlider(g, { remoteName: "controls", label: "Damage", links: [{ node: blend.name, param: "amount" }], value: 0 });

const file = path.join(dir, "concrete_damage.ptex");
savePtex(file, g);
console.log("built", file);

const out = path.join(dir, "Assets");
const result = await exportUnityDynamic({
  ptexFile: file,
  outputDir: out,
  name: "concrete_damage",
  size: 128,
  sliders: [
    { control: "Damage", mask_node: mask.name, mask_port: 2, source: "vertex_r", height_blend: true, growth_node: mask.name, growth_port: 1 },
  ],
});

console.log("WARNINGS:", result.warnings);
console.log("FILES:");
for (const f of result.files) console.log("  ", path.basename(f));

const shader = fs.readFileSync(result.shader, "utf-8");
console.log("--- shader Properties block:");
console.log(shader.slice(shader.indexOf("Properties"), shader.indexOf("SubShader")));
const mat = fs.readFileSync(result.material, "utf-8");
const missing = (mat.match(/m_Texture: \{fileID: 0\}/g) ?? []).length;
console.log("mat texture refs without guid:", missing, "(expect 0)");
console.log("vertex color plumbed:", shader.includes("IN.color.r") && shader.includes("COLOR"));
console.log("growth reveal present:", shader.includes("_GrowthDamage") && shader.includes("_DamageSoftness"));
console.log("cbuffer count (expect 3):", (shader.match(/CBUFFER_START\(UnityPerMaterial\)/g) ?? []).length);
