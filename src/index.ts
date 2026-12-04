#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import fs from "node:fs";
import { getNodeDef, loadRegistry } from "./registry.js";
import {
  addNode,
  applyParams,
  connect,
  disconnect,
  findNode,
  loadPtex,
  newMaterialGraph,
  removeNode,
  savePtex,
  summarize,
  validate,
} from "./ptex.js";
import { renderNodePreview, runExport } from "./exporter.js";
import { addPreset, addSlider, listControls, setControl } from "./controls.js";
import { exportUnityDynamic } from "./unityExport.js";

const server = new McpServer({
  name: "materialmaker-mcp",
  version: "0.1.0",
});

function text(value: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: typeof value === "string" ? value : JSON.stringify(value, null, 2),
      },
    ],
  };
}

const paramsSchema = z
  .record(z.unknown())
  .describe(
    'Parameter values. Scalars as numbers/booleans/strings; colors as {"r":1,"g":1,"b":1,"a":1,"type":"Color"}; gradients as {"type":"Gradient","interpolation":1,"points":[{"pos":0,"r":0,"g":0,"b":0,"a":1},...]}. Enum parameters take the 0-based option index.'
  );

server.tool(
  "mm_list_node_types",
  "List available Material Maker node types (optionally filtered by substring of the type, display name or description).",
  { filter: z.string().optional(), limit: z.number().int().min(1).max(500).default(100) },
  async ({ filter, limit }) => {
    const reg = loadRegistry();
    const f = filter?.toLowerCase();
    const rows: string[] = [];
    for (const def of reg.values()) {
      const hay = `${def.type} ${def.displayName} ${def.shortdesc ?? ""}`.toLowerCase();
      if (f && !hay.includes(f)) continue;
      rows.push(
        `${def.type} — ${def.displayName}${def.shortdesc ? `: ${def.shortdesc}` : ""} (in ${def.inputs.length}, out ${def.outputs.length})`
      );
      if (rows.length >= limit) break;
    }
    return text(rows.length ? rows.join("\n") : "No node types matched.");
  }
);

server.tool(
  "mm_describe_node_type",
  "Full definition of a node type: inputs, outputs, parameters with ranges/defaults/enum options.",
  { type: z.string() },
  async ({ type }) => {
    const def = getNodeDef(type);
    if (!def) return text(`Unknown node type "${type}". Use mm_list_node_types to search.`);
    return text(def);
  }
);

server.tool(
  "mm_list_export_targets",
  "List export target profiles supported by the standard PBR material node (pass one of these to mm_export_material).",
  {},
  async () => {
    const def = getNodeDef("material");
    return text(def?.exportProfiles ?? []);
  }
);

server.tool(
  "mm_create_material",
  "Create a new .ptex project file containing a default PBR Material node named 'Material'.",
  { path: z.string().describe("Absolute path of the .ptex file to create") },
  async ({ path: file }) => {
    if (fs.existsSync(file)) throw new Error(`File already exists: ${file}`);
    const graph = newMaterialGraph();
    savePtex(file, graph);
    const matDef = getNodeDef("material");
    const ports = matDef?.inputs.map((p, i) => `${i}: ${p.name}`).join(", ");
    return text(`Created ${file} with a Material node. Material input ports: ${ports}`);
  }
);

server.tool(
  "mm_read_material",
  "Read a .ptex project: nodes (with parameters), connections, and validation issues.",
  { path: z.string() },
  async ({ path: file }) => text(summarize(loadPtex(file)))
);

server.tool(
  "mm_add_node",
  "Add a node to a .ptex project. Parameters not given use the type's defaults.",
  {
    path: z.string(),
    type: z.string().describe("Node type, e.g. 'perlin', 'bricks', 'colorize', 'blend'"),
    name: z.string().optional().describe("Node name (auto-generated when omitted)"),
    params: paramsSchema.optional(),
    position: z.object({ x: z.number(), y: z.number() }).optional(),
  },
  async ({ path: file, type, name, params, position }) => {
    const graph = loadPtex(file);
    const { node, warnings } = addNode(graph, type, { name, params, position });
    savePtex(file, graph);
    return text({ added: node.name, type: node.type, parameters: node.parameters, warnings });
  }
);

server.tool(
  "mm_remove_node",
  "Remove a node and all its connections from a .ptex project.",
  { path: z.string(), name: z.string() },
  async ({ path: file, name }) => {
    const graph = loadPtex(file);
    const removedConnections = removeNode(graph, name);
    savePtex(file, graph);
    return text({ removed: name, removedConnections });
  }
);

server.tool(
  "mm_set_params",
  "Set parameter values on an existing node (merged into current parameters, validated against the node definition).",
  { path: z.string(), node: z.string(), params: paramsSchema },
  async ({ path: file, node: nodeName, params }) => {
    const graph = loadPtex(file);
    const node = findNode(graph, nodeName);
    const warnings = applyParams(node, params);
    savePtex(file, graph);
    return text({ node: nodeName, parameters: node.parameters, warnings });
  }
);

server.tool(
  "mm_connect",
  "Connect an output port to an input port (replaces any existing connection into that input). Use mm_describe_node_type for port indexes; for the Material node, port order follows its input list (0=albedo, then metallic, roughness, emission, normal, depth, ...).",
  {
    path: z.string(),
    from: z.string(),
    from_port: z.number().int().min(0).default(0),
    to: z.string(),
    to_port: z.number().int().min(0).default(0),
  },
  async ({ path: file, from, from_port, to, to_port }) => {
    const graph = loadPtex(file);
    const warnings = connect(graph, from, from_port, to, to_port);
    savePtex(file, graph);
    return text({ connected: `${from}:${from_port} -> ${to}:${to_port}`, warnings });
  }
);

server.tool(
  "mm_disconnect",
  "Remove the connection feeding an input port.",
  { path: z.string(), to: z.string(), to_port: z.number().int().min(0) },
  async ({ path: file, to, to_port }) => {
    const graph = loadPtex(file);
    const removed = disconnect(graph, to, to_port);
    savePtex(file, graph);
    return text(removed ? "Disconnected." : "No connection existed on that input.");
  }
);

server.tool(
  "mm_validate",
  "Validate a .ptex project: unknown types, dangling connections, duplicate names, out-of-range ports.",
  { path: z.string() },
  async ({ path: file }) => {
    const issues = validate(loadPtex(file));
    return text(issues.length ? issues : "No issues found.");
  }
);

const linkSchema = z.object({
  node: z.string(),
  param: z.string(),
});

server.tool(
  "mm_add_slider",
  "Add a named slider (Material Maker 'remote' linked_control) that drives one or more node parameters at once — e.g. a 'Puddles' slider linked to several blend amounts. Shows up in MM's Parameters panel. The initial value is written into every linked parameter.",
  {
    path: z.string(),
    label: z.string().describe("Slider label shown in the GUI, e.g. 'Puddles'"),
    links: z.array(linkSchema).min(1).describe("Node parameters this slider drives"),
    value: z.number().optional().describe("Initial value (default: current value of the first link)"),
    remote_node: z.string().default("controls").describe("Name of the remote node holding the controls (created if missing)"),
  },
  async ({ path: file, label, links, value, remote_node }) => {
    const graph = loadPtex(file);
    const { paramName, warnings } = addSlider(graph, { remoteName: remote_node, label, links, value });
    savePtex(file, graph);
    return text({ remote: remote_node, control: paramName, label, warnings });
  }
);

server.tool(
  "mm_add_preset_control",
  "Add a preset dropdown (Material Maker 'remote' config_control): each named preset assigns values to a set of node parameters (like the brick-pattern presets in MM's examples). The first preset (or 'apply') is applied immediately.",
  {
    path: z.string(),
    label: z.string(),
    configurations: z
      .record(z.array(z.object({ node: z.string(), param: z.string(), value: z.unknown() })))
      .describe('e.g. {"Dry": [{"node":"blend_0","param":"amount","value":0}], "Wet": [...]}'),
    apply: z.string().optional().describe("Preset to apply now (default: the first one)"),
    remote_node: z.string().default("controls"),
  },
  async ({ path: file, label, configurations, apply, remote_node }) => {
    const graph = loadPtex(file);
    const { paramName, warnings } = addPreset(graph, {
      remoteName: remote_node,
      label,
      configurations: configurations as Record<string, { node: string; param: string; value: unknown }[]>,
      apply,
    });
    savePtex(file, graph);
    return text({ remote: remote_node, control: paramName, label, warnings });
  }
);

server.tool(
  "mm_set_control",
  "Set a slider value or select a preset (by label, widget name, preset name or index) and propagate it to all linked node parameters. Use this instead of mm_set_params for controls, then re-export for new textures.",
  {
    path: z.string(),
    control: z.string().describe("Control label (e.g. 'Puddles') or widget name (e.g. 'param0')"),
    value: z.union([z.number(), z.string()]).describe("Slider: number. Preset: name or index."),
    remote_node: z.string().default("controls"),
  },
  async ({ path: file, control, value, remote_node }) => {
    const graph = loadPtex(file);
    const result = setControl(graph, remote_node, control, value);
    savePtex(file, graph);
    return text(result);
  }
);

server.tool(
  "mm_list_controls",
  "List all sliders and preset dropdowns defined in a .ptex project, with current values and what they drive.",
  { path: z.string() },
  async ({ path: file }) => {
    const controls = listControls(loadPtex(file));
    return text(controls.length ? controls : "No controls defined. Add one with mm_add_slider or mm_add_preset_control.");
  }
);

server.tool(
  "mm_export_material",
  "Export a .ptex material to engine-ready texture files (PNG + engine meta/material files) using Material Maker.",
  {
    path: z.string().describe("Absolute path of the .ptex file"),
    output_dir: z.string().describe("Directory to write textures into (e.g. a Unity project's Assets folder)"),
    target: z.string().default("Unity/URP").describe("Export profile, see mm_list_export_targets"),
    size: z.number().int().min(16).max(8192).default(1024).describe("Texture size in pixels"),
    output_file: z.string().default("%f").describe("File name prefix pattern; %f = ptex basename"),
  },
  async ({ path: file, output_dir, target, size, output_file }) => {
    const result = await runExport({
      ptexFile: file,
      outputDir: output_dir,
      target,
      size,
      outputFilePattern: output_file,
    });
    return text(result);
  }
);

server.tool(
  "mm_export_unity_dynamic",
  "Export a material as a RUNTIME-DYNAMIC Unity asset ('engine survival'): bakes base + variant texture sets per slider, exports each slider's mask, and generates a URP shader + .mat where every slider is a real material property (or a vertex-color channel for vertex painting, e.g. painted damage). Supports height-based blending for crisp reveal edges. Textures, shader, material and .meta files land in output_dir (put it inside a Unity project's Assets).",
  {
    path: z.string(),
    output_dir: z.string(),
    sliders: z
      .array(
        z.object({
          control: z.string().describe("Slider label/name on the remote node (mm_list_controls)"),
          remote_node: z.string().default("controls"),
          mask_node: z.string().optional().describe("Node whose output is the spatial mask for this slider"),
          mask_port: z.number().int().min(0).default(0),
          base_value: z.number().default(0),
          variant_value: z.number().default(1),
          source: z
            .enum(["property", "vertex_r", "vertex_g", "vertex_b", "vertex_a"])
            .default("property")
            .describe("Blend driver: material property slider, or a vertex color channel (vertex painting)"),
          height_blend: z
            .boolean()
            .default(false)
            .describe("Blend through height maps for crisp edges (needs depth connected on the Material node)"),
          height_mode: z
            .enum(["recessed", "raised"])
            .default("recessed")
            .describe("recessed: deepest parts reveal first (damage, wear, puddles); raised: proudest parts first (moss, snow)"),
          growth_node: z
            .string()
            .optional()
            .describe(
              "Node outputting a SOFT growth mask (1 = patch centre, 0 = edge): patches grow outward as the slider rises. Use for variants with tall features (rebar, debris) that depth-first reveal would draw last. Keep the hard mask in the graph's blend nodes. Takes precedence over height_blend."
            ),
          growth_port: z.number().int().min(0).default(0),
        })
      )
      .min(1)
      .max(4),
    name: z.string().optional().describe("Asset base name (default: ptex file name)"),
    size: z.number().int().min(16).max(8192).default(1024),
  },
  async ({ path: file, output_dir, sliders, name, size }) => {
    const result = await exportUnityDynamic({ ptexFile: file, outputDir: output_dir, sliders, name, size });
    return text(result);
  }
);

server.tool(
  "mm_render_node_preview",
  "Render one node's output to a PNG (small by default) and return it as an image, to inspect intermediate results while building a graph. Known limitation: a node with its Buffer parameter enabled (e.g. normal_map param4) may render flat in previews; disable the buffer or preview its input instead (baked exports are unaffected).",
  {
    path: z.string(),
    node: z.string(),
    port: z.number().int().min(0).default(0),
    size: z.number().int().min(16).max(2048).default(256),
  },
  async ({ path: file, node, port, size }) => {
    const { file: png, result } = await renderNodePreview({ ptexFile: file, node, port, size });
    const data = fs.readFileSync(png).toString("base64");
    return {
      content: [
        { type: "image" as const, data, mimeType: "image/png" },
        {
          type: "text" as const,
          text: JSON.stringify({ file: png, warnings: result.warnings }, null, 2),
        },
      ],
    };
  }
);

const transport = new StdioServerTransport();
await server.connect(transport);
