import fs from "node:fs";
import path from "node:path";
import { getNodeDef, loadRegistry } from "./registry.js";

export interface Connection {
  from: string;
  from_port: number;
  to: string;
  to_port: number;
}

export interface PtexNode {
  name: string;
  type: string;
  node_position: { x: number; y: number };
  parameters: Record<string, unknown>;
  [extra: string]: unknown; // widgets, ports, nodes, connections (subgraphs), export_paths...
}

export interface PtexGraph {
  connections: Connection[];
  label: string;
  name: string;
  node_position: { x: number; y: number };
  nodes: PtexNode[];
  parameters: Record<string, unknown>;
  type: "graph";
}

export function loadPtex(file: string): PtexGraph {
  if (!fs.existsSync(file)) throw new Error(`File not found: ${file}`);
  const data = JSON.parse(fs.readFileSync(file, "utf-8"));
  if (data.type !== "graph" || !Array.isArray(data.nodes)) {
    throw new Error(`Not a Material Maker project (expected top-level graph): ${file}`);
  }
  return data as PtexGraph;
}

export function savePtex(file: string, graph: PtexGraph): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(graph, null, "\t") + "\n", "utf-8");
}

/** New project containing only a Material node with library defaults. */
export function newMaterialGraph(): PtexGraph {
  const def = getNodeDef("material");
  const defaults = def ? structuredClone(def.defaults) : {};
  return {
    connections: [],
    label: "Graph",
    name: "root",
    node_position: { x: 0, y: 0 },
    nodes: [
      {
        export_paths: {},
        name: "Material",
        node_position: { x: 600, y: 0 },
        parameters: defaults,
        type: "material",
      },
    ],
    parameters: {},
    type: "graph",
  };
}

export function findNode(graph: PtexGraph, name: string): PtexNode {
  const node = graph.nodes.find((n) => n.name === name);
  if (!node) {
    const names = graph.nodes.map((n) => n.name).join(", ");
    throw new Error(`Node "${name}" not found. Nodes in graph: ${names}`);
  }
  return node;
}

export function uniqueName(graph: PtexGraph, type: string, wanted?: string): string {
  if (wanted) {
    if (graph.nodes.some((n) => n.name === wanted)) {
      throw new Error(`A node named "${wanted}" already exists`);
    }
    return wanted;
  }
  let i = 0;
  let name = `${type}_${i}`;
  while (graph.nodes.some((n) => n.name === name)) {
    i += 1;
    name = `${type}_${i}`;
  }
  return name;
}

export interface AddNodeResult {
  node: PtexNode;
  warnings: string[];
}

export function addNode(
  graph: PtexGraph,
  type: string,
  opts: { name?: string; params?: Record<string, unknown>; position?: { x: number; y: number } } = {}
): AddNodeResult {
  const warnings: string[] = [];
  const def = getNodeDef(type);
  if (!def) {
    warnings.push(
      `Unknown node type "${type}" (not in the registry). Adding it anyway; Material Maker may fail to load it.`
    );
  }
  const name = uniqueName(graph, type, opts.name);
  const defaults = def ? structuredClone(def.defaults) : {};
  const position = opts.position ?? autoPosition(graph);
  const node: PtexNode = {
    name,
    node_position: position,
    parameters: defaults,
    type,
  };
  if (type === "material") (node as any).export_paths = {};
  if (opts.params) {
    warnings.push(...applyParams(node, opts.params));
  }
  graph.nodes.push(node);
  return { node, warnings };
}

function autoPosition(graph: PtexGraph): { x: number; y: number } {
  // Place new nodes in a simple grid left of the Material node.
  const n = graph.nodes.length;
  return { x: -200 + 250 * Math.floor(n / 5), y: -200 + 120 * (n % 5) };
}

/** Set parameters with validation against the registry. Returns warnings. */
export function applyParams(node: PtexNode, params: Record<string, unknown>): string[] {
  const warnings: string[] = [];
  const def = getNodeDef(node.type);
  for (const [key, value] of Object.entries(params)) {
    const paramDef = def?.params.find((p) => p.name === key);
    if (def && !paramDef && !(key in node.parameters)) {
      warnings.push(
        `Parameter "${key}" is not declared for node type "${node.type}" (known: ${def.params
          .map((p) => p.name)
          .join(", ") || "none"}). Setting it anyway.`
      );
    }
    if (paramDef && typeof value === "number") {
      if (paramDef.min !== undefined && value < paramDef.min) {
        warnings.push(`${node.name}.${key} = ${value} is below min ${paramDef.min}`);
      }
      if (paramDef.max !== undefined && value > paramDef.max) {
        warnings.push(`${node.name}.${key} = ${value} is above max ${paramDef.max}`);
      }
      if (paramDef.type === "enum" && paramDef.values) {
        if (!Number.isInteger(value) || value < 0 || value >= paramDef.values.length) {
          warnings.push(
            `${node.name}.${key} = ${value} is not a valid index into enum [${paramDef.values.join(", ")}]`
          );
        }
      }
    }
    node.parameters[key] = value as unknown;
  }
  return warnings;
}

export function removeNode(graph: PtexGraph, name: string): number {
  findNode(graph, name); // throws if missing
  graph.nodes = graph.nodes.filter((n) => n.name !== name);
  const before = graph.connections.length;
  graph.connections = graph.connections.filter((c) => c.from !== name && c.to !== name);
  return before - graph.connections.length;
}

export function connect(
  graph: PtexGraph,
  from: string,
  fromPort: number,
  to: string,
  toPort: number
): string[] {
  const warnings: string[] = [];
  const fromNode = findNode(graph, from);
  const toNode = findNode(graph, to);

  const fromDef = getNodeDef(fromNode.type);
  const toDef = getNodeDef(toNode.type);
  if (fromDef && fromDef.kind !== "special" && fromDef.outputs.length > 0 && fromPort >= fromDef.outputs.length) {
    throw new Error(
      `Output port ${fromPort} out of range for "${from}" (${fromNode.type} has ${fromDef.outputs.length} outputs)`
    );
  }
  if (toDef && toDef.kind !== "special" && toDef.inputs.length > 0 && toPort >= toDef.inputs.length) {
    throw new Error(
      `Input port ${toPort} out of range for "${to}" (${toNode.type} has ${toDef.inputs.length} inputs)`
    );
  }
  const fromType = fromDef?.outputs[fromPort]?.type;
  const toType = toDef?.inputs[toPort]?.type;
  // Material Maker auto-converts between color and greyscale port types
  // ("f" is its greyscale/float port type), so none of these warrant a warning.
  const colorKinds = new Set(["rgba", "greyscale", "rgb", "f", "any"]);
  if (fromType && toType && fromType !== toType) {
    if (!(colorKinds.has(fromType) && colorKinds.has(toType))) {
      warnings.push(
        `Port type mismatch: ${from}:${fromPort} is "${fromType}" but ${to}:${toPort} expects "${toType}". Material Maker cannot auto-convert these.`
      );
    }
  }

  // An input port accepts a single connection: replace any existing one.
  const existing = graph.connections.findIndex((c) => c.to === to && c.to_port === toPort);
  if (existing !== -1) {
    const old = graph.connections[existing];
    warnings.push(`Replaced existing connection ${old.from}:${old.from_port} -> ${to}:${toPort}`);
    graph.connections.splice(existing, 1);
  }
  graph.connections.push({ from, from_port: fromPort, to, to_port: toPort });
  return warnings;
}

export function disconnect(graph: PtexGraph, to: string, toPort: number): boolean {
  const idx = graph.connections.findIndex((c) => c.to === to && c.to_port === toPort);
  if (idx === -1) return false;
  graph.connections.splice(idx, 1);
  return true;
}

export interface GraphSummary {
  nodes: {
    name: string;
    type: string;
    displayName?: string;
    parameters: Record<string, unknown>;
    isSubgraph?: boolean;
    subgraphNodeCount?: number;
  }[];
  connections: Connection[];
  issues: string[];
}

export function summarize(graph: PtexGraph): GraphSummary {
  const issues = validate(graph);
  return {
    nodes: graph.nodes.map((n) => {
      const def = getNodeDef(n.type);
      const sub = Array.isArray((n as any).nodes);
      return {
        name: n.name,
        type: n.type,
        displayName: def?.displayName,
        parameters: n.parameters,
        ...(sub ? { isSubgraph: true, subgraphNodeCount: (n as any).nodes.length } : {}),
      };
    }),
    connections: graph.connections,
    issues,
  };
}

export function validate(graph: PtexGraph): string[] {
  const issues: string[] = [];
  const names = new Set<string>();
  for (const n of graph.nodes) {
    if (names.has(n.name)) issues.push(`Duplicate node name: ${n.name}`);
    names.add(n.name);
    const def = getNodeDef(n.type);
    const structural = ["graph", "ios", "remote", "buffer", "iterate_buffer", "material_export", "debug", "portal", "comment_line", "autoexport", "meshmap", "sdf", "webcam"];
    if (!def && !Array.isArray((n as any).nodes) && !structural.includes(n.type) && !(n as any).widgets && !(n as any).shader_model) {
      issues.push(`Node "${n.name}" has unknown type "${n.type}"`);
    }
  }
  for (const c of graph.connections) {
    if (!names.has(c.from)) issues.push(`Connection references missing node "${c.from}"`);
    if (!names.has(c.to)) issues.push(`Connection references missing node "${c.to}"`);
  }
  const seen = new Set<string>();
  for (const c of graph.connections) {
    const key = `${c.to}:${c.to_port}`;
    if (seen.has(key)) issues.push(`Input ${key} has multiple incoming connections`);
    seen.add(key);
  }
  // Warn when a Material input index exceeds its known input count.
  const matDef = getNodeDef("material");
  if (matDef) {
    for (const c of graph.connections) {
      const toNode = graph.nodes.find((n) => n.name === c.to);
      if (toNode?.type === "material" && c.to_port >= matDef.inputs.length) {
        issues.push(
          `Material input port ${c.to_port} out of range (0..${matDef.inputs.length - 1})`
        );
      }
    }
  }
  loadRegistry(); // ensure registry is loadable so errors surface here
  return issues;
}
