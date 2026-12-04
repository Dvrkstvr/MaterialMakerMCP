import fs from "node:fs";
import path from "node:path";
import { nodesDir } from "./config.js";

export interface PortDef {
  name: string;
  type: string; // rgba | greyscale | sdf2d | sdf3d | tex3d | ...
  desc?: string;
}

export interface ParamDef {
  name: string;
  type: string; // float | enum | boolean | size | gradient | curve | color | string | polygon | ...
  label?: string;
  default?: unknown;
  min?: number;
  max?: number;
  step?: number;
  /** For enums: the option names; the stored value is the 0-based index (or the option's "value"). */
  values?: string[];
  desc?: string;
}

export interface NodeDef {
  type: string;
  displayName: string;
  shortdesc?: string;
  longdesc?: string;
  kind: "shader" | "graph" | "special";
  inputs: PortDef[];
  outputs: PortDef[];
  params: ParamDef[];
  /** Default parameter values as stored in a .ptex node. */
  defaults: Record<string, unknown>;
  /** Export profile names (material-like nodes only). */
  exportProfiles?: string[];
}

function shaderParamToDef(p: Record<string, any>): ParamDef {
  const def: ParamDef = {
    name: p.name,
    type: p.type ?? "float",
    label: p.label,
    default: p.default,
    min: p.min,
    max: p.max,
    step: p.step,
    desc: p.shortdesc ?? p.longdesc,
  };
  if (Array.isArray(p.values)) {
    def.values = p.values.map((v: any) => v.name ?? String(v.value));
  }
  return def;
}

function parseShaderMmg(type: string, data: Record<string, any>): NodeDef {
  const sm = data.shader_model ?? {};
  return {
    type,
    displayName: sm.name ?? type,
    shortdesc: sm.shortdesc,
    longdesc: sm.longdesc,
    kind: "shader",
    inputs: (sm.inputs ?? []).map((i: any) => ({
      name: i.name,
      type: i.type,
      desc: i.shortdesc ?? i.longdesc,
    })),
    outputs: (sm.outputs ?? []).map((o: any, idx: number) => ({
      name: o.name ?? `output_${idx}`,
      type: o.type,
      desc: o.shortdesc ?? o.longdesc,
    })),
    params: (sm.parameters ?? []).map(shaderParamToDef),
    defaults: data.parameters ?? {},
    exportProfiles: exportProfileNames(data),
  };
}

function exportProfileNames(data: Record<string, any>): string[] | undefined {
  const exp = data.shader_model?.exports ?? data.export;
  if (!exp || typeof exp !== "object") return undefined;
  const keys = Object.keys(exp);
  return keys.length ? keys : undefined;
}

function parseGraphMmg(type: string, data: Record<string, any>): NodeDef {
  const nodes: any[] = data.nodes ?? [];
  const genInputs = nodes.find((n) => n.name === "gen_inputs");
  const genOutputs = nodes.find((n) => n.name === "gen_outputs");
  const genParams = nodes.find((n) => n.name === "gen_parameters");

  const params: ParamDef[] = [];
  if (genParams?.widgets) {
    for (const w of genParams.widgets) {
      const def: ParamDef = {
        name: w.name,
        label: w.label,
        type: w.type === "config_control" ? "enum" : "float",
        default: (data.parameters ?? {})[w.name],
      };
      if (w.type === "config_control" && w.configurations) {
        def.values = Object.keys(w.configurations);
      }
      params.push(def);
    }
  }

  return {
    type,
    displayName: data.label ?? type,
    shortdesc: data.shortdesc,
    longdesc: data.longdesc,
    kind: "graph",
    inputs: (genInputs?.ports ?? []).map((p: any) => ({ name: p.name, type: p.type })),
    outputs: (genOutputs?.ports ?? []).map((p: any) => ({ name: p.name, type: p.type })),
    params,
    defaults: data.parameters ?? {},
    exportProfiles: exportProfileNames(data),
  };
}

/** Node types implemented by Material Maker's engine rather than .mmg files. */
function specialNodeDefs(): NodeDef[] {
  return [
    {
      type: "export",
      displayName: "Export",
      shortdesc:
        "Saves its input as an extra texture on export. The MCP preview tool uses this internally.",
      kind: "special",
      inputs: [{ name: "in", type: "rgba" }],
      outputs: [],
      params: [
        { name: "size", type: "size", label: "Size", default: 10, min: 4, max: 13, desc: "Power-of-two exponent (10 = 1024)" },
        { name: "format", type: "enum", label: "Format", default: 0, values: ["PNG", "JPG", "WEBP", "EXR"] },
        { name: "suffix", type: "string", label: "Filename", default: "$project", desc: "$node, $project, $idx, $resolution supported" },
      ],
      defaults: { size: 10, format: 0, suffix: "$project" },
    },
    {
      type: "comment",
      displayName: "Comment",
      shortdesc: "A comment box in the graph",
      kind: "special",
      inputs: [],
      outputs: [],
      params: [{ name: "text", type: "string", default: "comment" }],
      defaults: { text: "comment", title: "", size: { x: 200, y: 100 } },
    },
    {
      type: "reroute",
      displayName: "Reroute",
      shortdesc: "Pass-through node for tidier graphs",
      kind: "special",
      inputs: [{ name: "in", type: "any" }],
      outputs: [{ name: "out", type: "any" }],
      params: [],
      defaults: {},
    },
    {
      type: "switch",
      displayName: "Switch",
      shortdesc:
        "Selects between <choices> sets of <outputs> inputs. Input port index = choice*outputs+output.",
      kind: "special",
      inputs: [
        { name: "in_0_0", type: "any" },
        { name: "in_1_0", type: "any" },
      ],
      outputs: [{ name: "out_0", type: "any" }],
      params: [
        { name: "choices", type: "float", default: 2, min: 2, max: 10 },
        { name: "outputs", type: "float", default: 1, min: 1, max: 10 },
        { name: "source", type: "float", default: 0, desc: "Selected choice index" },
      ],
      defaults: { choices: 2, outputs: 1, source: 0 },
    },
    {
      type: "image",
      displayName: "Image",
      shortdesc: "Loads an image file (absolute path in the 'image' parameter)",
      kind: "special",
      inputs: [],
      outputs: [{ name: "out", type: "rgba" }],
      params: [{ name: "image", type: "string", default: "" }],
      defaults: { image: "" },
    },
    {
      type: "text",
      displayName: "Text",
      shortdesc: "Renders text",
      kind: "special",
      inputs: [],
      outputs: [{ name: "out", type: "rgba" }],
      params: [
        { name: "text", type: "string", default: "Text" },
        { name: "font", type: "string", default: "" },
        { name: "font_size", type: "float", default: 32 },
        { name: "center_x", type: "float", default: 0.5 },
        { name: "center_y", type: "float", default: 0.5 },
      ],
      defaults: { text: "Text", font: "", font_size: 32, center_x: 0.5, center_y: 0.5 },
    },
  ];
}

let cache: Map<string, NodeDef> | null = null;

export function loadRegistry(): Map<string, NodeDef> {
  if (cache) return cache;
  const reg = new Map<string, NodeDef>();
  if (!fs.existsSync(nodesDir)) {
    throw new Error(
      `Material Maker nodes directory not found: ${nodesDir}. Run scripts/setup.ps1 or set MM_NODES_DIR.`
    );
  }
  for (const file of fs.readdirSync(nodesDir)) {
    if (!file.endsWith(".mmg")) continue;
    const type = file.slice(0, -4);
    try {
      const data = JSON.parse(fs.readFileSync(path.join(nodesDir, file), "utf-8"));
      if (data.shader_model) {
        reg.set(type, parseShaderMmg(type, data));
      } else if (data.nodes) {
        reg.set(type, parseGraphMmg(type, data));
      }
    } catch {
      // Skip unparsable node definitions; they can still be used unvalidated.
    }
  }
  for (const def of specialNodeDefs()) {
    if (!reg.has(def.type)) reg.set(def.type, def);
  }
  cache = reg;
  return reg;
}

export function getNodeDef(type: string): NodeDef | undefined {
  return loadRegistry().get(type);
}

/** Raw .mmg content for a node type (used to build default .ptex nodes). */
export function getRawMmg(type: string): Record<string, any> | undefined {
  const p = path.join(nodesDir, `${type}.mmg`);
  if (!fs.existsSync(p)) return undefined;
  return JSON.parse(fs.readFileSync(p, "utf-8"));
}
