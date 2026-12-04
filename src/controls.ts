import { getNodeDef } from "./registry.js";
import { findNode, PtexGraph, PtexNode } from "./ptex.js";

export interface ParamLink {
  node: string;
  param: string;
}

interface RemoteWidget {
  label: string;
  name: string;
  type: "linked_control" | "config_control";
  linked_widgets: { node: string; widget: string }[];
  configurations?: Record<string, { node: string; widget: string; value: unknown }[]>;
}

function isRemote(n: PtexNode): boolean {
  return n.type === "remote" || Array.isArray((n as any).widgets);
}

/** Find a remote node by name, or create it. */
export function getOrCreateRemote(
  graph: PtexGraph,
  name: string,
  position?: { x: number; y: number }
): PtexNode {
  const existing = graph.nodes.find((n) => n.name === name);
  if (existing) {
    if (!isRemote(existing)) {
      throw new Error(`Node "${name}" exists but is a "${existing.type}", not a remote (controls) node`);
    }
    if (!Array.isArray((existing as any).widgets)) (existing as any).widgets = [];
    return existing;
  }
  const node: PtexNode = {
    name,
    node_position: position ?? { x: 0, y: -400 },
    parameters: {},
    type: "remote",
    widgets: [],
  };
  graph.nodes.push(node);
  return node;
}

function widgets(remote: PtexNode): RemoteWidget[] {
  return (remote as any).widgets as RemoteWidget[];
}

function nextParamName(remote: PtexNode): string {
  let i = 0;
  const used = new Set(widgets(remote).map((w) => w.name));
  while (used.has(`param${i}`)) i += 1;
  return `param${i}`;
}

/** Validate that each link points at an existing node parameter. Returns warnings. */
function validateLinks(graph: PtexGraph, links: ParamLink[]): string[] {
  const warnings: string[] = [];
  if (links.length === 0) throw new Error("At least one {node, param} link is required");
  for (const l of links) {
    const node = findNode(graph, l.node);
    const def = getNodeDef(node.type);
    const known = l.param in node.parameters || def?.params.some((p) => p.name === l.param);
    if (!known) {
      warnings.push(
        `"${l.node}" (${node.type}) has no parameter "${l.param}" (current: ${Object.keys(node.parameters).join(", ") || "none"}). Linking anyway.`
      );
    }
  }
  return warnings;
}

function findWidget(remote: PtexNode, labelOrName: string): RemoteWidget {
  const ws = widgets(remote);
  const w = ws.find((x) => x.name === labelOrName) ?? ws.find((x) => x.label === labelOrName);
  if (!w) {
    throw new Error(
      `No control "${labelOrName}" on "${remote.name}". Controls: ${ws.map((x) => `${x.label} (${x.name})`).join(", ") || "none"}`
    );
  }
  return w;
}

/**
 * Add a slider (linked_control) driving one or more node parameters.
 * The initial value is also written into every linked parameter so the
 * saved file is self-consistent.
 */
export function addSlider(
  graph: PtexGraph,
  opts: {
    remoteName: string;
    label: string;
    links: ParamLink[];
    value?: number;
  }
): { remote: PtexNode; paramName: string; warnings: string[] } {
  const warnings = validateLinks(graph, opts.links);
  const remote = getOrCreateRemote(graph, opts.remoteName);
  if (widgets(remote).some((w) => w.label === opts.label)) {
    throw new Error(`Control labeled "${opts.label}" already exists on "${opts.remoteName}"`);
  }
  const paramName = nextParamName(remote);

  const first = findNode(graph, opts.links[0].node);
  const current = first.parameters[opts.links[0].param];
  const value = opts.value ?? (typeof current === "number" ? current : 0);

  widgets(remote).push({
    label: opts.label,
    linked_widgets: opts.links.map((l) => ({ node: l.node, widget: l.param })),
    name: paramName,
    type: "linked_control",
  });
  remote.parameters[paramName] = value;
  for (const l of opts.links) {
    findNode(graph, l.node).parameters[l.param] = value;
  }
  return { remote, paramName, warnings };
}

/**
 * Add a preset dropdown (config_control): each named configuration assigns
 * values to a set of node parameters. Optionally applies one preset now.
 */
export function addPreset(
  graph: PtexGraph,
  opts: {
    remoteName: string;
    label: string;
    configurations: Record<string, { node: string; param: string; value: unknown }[]>;
    apply?: string;
  }
): { remote: PtexNode; paramName: string; warnings: string[] } {
  const names = Object.keys(opts.configurations);
  if (names.length === 0) throw new Error("At least one configuration is required");

  // Every link that appears anywhere becomes a linked widget; validate them.
  const linkSet = new Map<string, ParamLink>();
  for (const entries of Object.values(opts.configurations)) {
    for (const e of entries) linkSet.set(`${e.node}\u0000${e.param}`, { node: e.node, param: e.param });
  }
  const links = [...linkSet.values()];
  const warnings = validateLinks(graph, links);
  for (const [name, entries] of Object.entries(opts.configurations)) {
    for (const l of links) {
      if (!entries.some((e) => e.node === l.node && e.param === l.param)) {
        warnings.push(`Preset "${name}" does not set ${l.node}.${l.param}; that value will be left as-is when selected in the GUI.`);
      }
    }
  }

  const remote = getOrCreateRemote(graph, opts.remoteName);
  if (widgets(remote).some((w) => w.label === opts.label)) {
    throw new Error(`Control labeled "${opts.label}" already exists on "${opts.remoteName}"`);
  }
  const paramName = nextParamName(remote);

  const configurations: Record<string, { node: string; widget: string; value: unknown }[]> = {};
  for (const [name, entries] of Object.entries(opts.configurations)) {
    configurations[name] = entries.map((e) => ({ node: e.node, widget: e.param, value: e.value }));
  }

  widgets(remote).push({
    configurations,
    label: opts.label,
    linked_widgets: links.map((l) => ({ node: l.node, widget: l.param })),
    name: paramName,
    type: "config_control",
  });

  const applyName = opts.apply ?? names[0];
  const applyIdx = names.indexOf(applyName);
  if (applyIdx === -1) throw new Error(`Preset "${applyName}" is not one of: ${names.join(", ")}`);
  remote.parameters[paramName] = applyIdx;
  for (const e of opts.configurations[applyName]) {
    findNode(graph, e.node).parameters[e.param] = e.value;
  }
  return { remote, paramName, warnings };
}

/**
 * Set a control's value and propagate it: sliders write the value into every
 * linked parameter; presets (addressed by preset name or index) apply their
 * configuration's values.
 */
export function setControl(
  graph: PtexGraph,
  remoteName: string,
  control: string,
  value: number | string
): { applied: Record<string, unknown>; warnings: string[] } {
  const remote = findNode(graph, remoteName);
  if (!isRemote(remote)) throw new Error(`"${remoteName}" is not a remote (controls) node`);
  const w = findWidget(remote, control);
  const applied: Record<string, unknown> = {};
  const warnings: string[] = [];

  if (w.type === "linked_control") {
    if (typeof value !== "number") throw new Error(`Slider "${w.label}" takes a number`);
    remote.parameters[w.name] = value;
    for (const l of w.linked_widgets) {
      try {
        findNode(graph, l.node).parameters[l.widget] = value;
        applied[`${l.node}.${l.widget}`] = value;
      } catch {
        warnings.push(`Linked node "${l.node}" no longer exists`);
      }
    }
  } else {
    const names = Object.keys(w.configurations ?? {});
    const idx = typeof value === "number" ? value : names.indexOf(value);
    if (idx < 0 || idx >= names.length) {
      throw new Error(`Preset "${value}" not found. Options: ${names.join(", ")}`);
    }
    remote.parameters[w.name] = idx;
    for (const e of w.configurations![names[idx]]) {
      try {
        findNode(graph, e.node).parameters[e.widget] = e.value;
        applied[`${e.node}.${e.widget}`] = e.value;
      } catch {
        warnings.push(`Linked node "${e.node}" no longer exists`);
      }
    }
  }
  return { applied, warnings };
}

/** List all controls on all remote nodes of the graph. */
export function listControls(graph: PtexGraph): unknown[] {
  const out: unknown[] = [];
  for (const n of graph.nodes) {
    if (!isRemote(n) || !Array.isArray((n as any).widgets)) continue;
    for (const w of widgets(n)) {
      out.push({
        remote: n.name,
        name: w.name,
        label: w.label,
        kind: w.type === "linked_control" ? "slider" : "preset",
        value: n.parameters[w.name],
        ...(w.type === "linked_control"
          ? { links: w.linked_widgets.map((l) => `${l.node}.${l.widget}`) }
          : { presets: Object.keys(w.configurations ?? {}) }),
      });
    }
  }
  return out;
}
