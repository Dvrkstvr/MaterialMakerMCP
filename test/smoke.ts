import { loadRegistry, getNodeDef } from "../src/registry.js";
import { newMaterialGraph, addNode, connect, savePtex, summarize } from "../src/ptex.js";

const reg = loadRegistry();
console.log("registry size:", reg.size);

const mat = getNodeDef("material")!;
console.log("material inputs:", mat.inputs.map((p, i) => `${i}:${p.name}`).join(", "));
console.log("material export profiles:", mat.exportProfiles);

const perlin = getNodeDef("perlin")!;
console.log("perlin params:", perlin.params.map((p) => `${p.name}(${p.type})`).join(", "));

const bricks = getNodeDef("bricks")!;
console.log("bricks kind:", bricks.kind, "outputs:", bricks.outputs.length, "params:", bricks.params.map((p) => p.name).join(","));

const g = newMaterialGraph();
const a = addNode(g, "perlin", { params: { scale_x: 8, scale_y: 8 } });
const b = addNode(g, "colorize", {});
console.log("added:", a.node.name, b.node.name, "warnings:", a.warnings, b.warnings);
console.log("connect warnings:", connect(g, a.node.name, 0, b.node.name, 0), connect(g, b.node.name, 0, "Material", 0));
const s = summarize(g);
console.log("issues:", s.issues);

const out = process.argv[2] ?? "smoke_out.ptex";
savePtex(out, g);
console.log("saved", out);
