# MaterialMakerMCP

An [MCP](https://modelcontextprotocol.io) server that gives AI agents precise, programmatic control over [Material Maker](https://www.materialmaker.org/) — the open-source procedural PBR material authoring tool — so materials can be designed as node graphs and exported as engine-ready textures (Unity URP/HDRP/3D, Godot, Unreal, Blender).

## Why

Material Maker's `.ptex` project files are plain JSON node graphs, and its node library (`.mmg` files) carries full schemas for ~400 node types. This server edits those graphs directly — with validation against the real node definitions — and uses Material Maker itself (run from source via Godot) to render and export the textures. No GUI interaction required.

## Tools

| Tool | Purpose |
| --- | --- |
| `mm_list_node_types` | Search the ~400 available node types |
| `mm_describe_node_type` | Inputs/outputs/parameters (ranges, defaults, enums) of a type |
| `mm_list_export_targets` | Export profiles (`Unity/URP`, `Godot/Godot 4 Standard`, ...) |
| `mm_create_material` | New `.ptex` with a default PBR Material node |
| `mm_read_material` | Nodes, connections and issues of a project |
| `mm_add_node` / `mm_remove_node` | Graph editing |
| `mm_set_params` | Set node parameters (validated) |
| `mm_connect` / `mm_disconnect` | Wire ports (validated, replaces existing input wires) |
| `mm_validate` | Static checks on the graph |
| `mm_add_slider` | Substance-style slider (remote node) driving several parameters at once |
| `mm_add_preset_control` | Preset dropdown: each option assigns a batch of parameter values |
| `mm_set_control` | Move a slider / pick a preset and propagate values to linked nodes |
| `mm_list_controls` | List all sliders/presets with current values and links |
| `mm_export_material` | Render + export textures via Material Maker CLI |
| `mm_render_node_preview` | Render ANY node's output to a PNG image (returned inline) — inspect intermediate steps while building |
| `mm_export_unity_dynamic` | **"Engine survival"**: bake base+variant sets per slider, export masks, and generate a URP shader + `.mat` where sliders are runtime material properties or vertex-color channels (vertex-paintable damage), with optional height-based blending |

## Setup

Requirements: Node 18+, git, Windows (paths/scripts assume it; the TS code itself is portable).

```powershell
git clone https://github.com/Dvrkstvr/MaterialMakerMCP.git
cd MaterialMakerMCP
npm install
npm run build
powershell -ExecutionPolicy Bypass -File scripts\setup.ps1
```

`setup.ps1` vendors two things into `vendor/` (gitignored):

1. **Material Maker source** (master / 1.8) — cloned from GitHub.
2. **Godot 4.7.2** (console build) — downloaded from the official GitHub releases.

It then applies `patches/parse_args_cli_fix.patch` and runs Godot once with `--import`.

### Why run Material Maker from source?

The official packaged `material_maker.exe` **segfaults on CLI export** (`--export-material`) on some machines — the export starts GPU compute work inside `_ready()`, before the render loop runs. Both the 1.7 and 1.8 builds crash this way regardless of `--rendering-driver`. The bundled patch defers the export by a few frames, which is only possible when running the project from source through Godot. (The GUI is unaffected; this is a CLI-only crash.)

## Claude Code / Claude Desktop registration

`.mcp.json` in a project (or `claude mcp add`):

```json
{
  "mcpServers": {
    "material-maker": {
      "command": "node",
      "args": ["E:/repos/MaterialMakerMCP/dist/index.js"]
    }
  }
}
```

## Configuration (env vars)

| Variable | Default | Meaning |
| --- | --- | --- |
| `MM_SOURCE_DIR` | `vendor/material-maker` | Material Maker source checkout |
| `GODOT_EXE` | `vendor/godot/Godot_v4.7.2-stable_win64_console.exe` | Godot binary |
| `MM_NODES_DIR` | `<MM_SOURCE_DIR>/addons/material_maker/nodes` | `.mmg` node library |
| `GODOT_EXTRA_ARGS` | _(empty)_ | e.g. `--rendering-driver d3d12` |
| `MM_EXPORT_TIMEOUT_MS` | `180000` | Export timeout |

## Typical agent workflow

1. `mm_create_material` → new `.ptex`
2. `mm_list_node_types` / `mm_describe_node_type` → find the right generators/filters
3. `mm_add_node`, `mm_connect`, `mm_set_params` → build the graph
4. `mm_render_node_preview` → check intermediate outputs visually
5. `mm_add_slider` (e.g. a "Puddles" slider over blend amounts) for one-knob variation
6. `mm_export_material` with `target: "Unity/URP"`, `output_dir: <project>/Assets/Materials/...` — re-export per slider value for baked variants

Note: controls exist at authoring time; `mm_export_material` bakes them into static textures. For sliders that keep working **inside Unity** use `mm_export_unity_dynamic`: it bakes the material at slider 0 and 1, exports each slider's mask, and generates a URP shader where the blend happens at runtime — driven by a material property (scripts/animation) or a vertex color channel (paint damage/wear per mesh with Polybrush; the property then acts as a multiplier and defaults to 0, so raise it after painting). `height_blend: true` blends through the exported height maps (`height_mode` "recessed" reveals deepest-first for damage/wear/puddles, "raised" proudest-first for moss/snow); Material Maker's depth convention (white = deep) is handled by the shader. For variants with tall features (rebar, debris) that a depth-first reveal would draw last, pass `growth_node` instead: a soft mask (1 = patch centre, 0 = edge) that makes patches grow outward from their centres as the slider rises, with the base height roughening the front — keep the hard mask on the graph's own blend nodes so the baked textures stay crisp. Verified against Unity 6 / URP 17 (ForwardLit + ShadowCaster + DepthOnly, SRP-Batcher compatible). Known limitations: no DepthNormals or Meta pass (SSAO normals and lightmapping fall back), and height maps drive blending only — no parallax.

## `.ptex` cheat sheet

- Top level: `{ connections, nodes, type: "graph", ... }`
- Node: `{ name, type, node_position, parameters }`
- Material node inputs: `0 albedo, 1 metallic, 2 roughness, 3 emission, 4 normal, 5 ao, 6 depth, 7 opacity, 8 sss`
- Colors: `{ "r":1,"g":1,"b":1,"a":1,"type":"Color" }`
- Gradients: `{ "type":"Gradient","interpolation":1,"points":[{ "pos":0,"r":0,"g":0,"b":0,"a":1 }, ...] }`
- Enum parameters store the 0-based option index
- `sdshow`'s bevel only grows inward from the SDF edge — to make a halo larger than the shape, grow the SDF itself (e.g. `sdf_boolean`/offset) before `sdshow`
- Godot may crash during engine teardown *after* a successful export; the exporter detects written files and reports success with a warning

## License

MIT for this server. Material Maker is MIT © Rodolphe Suescun and contributors.
