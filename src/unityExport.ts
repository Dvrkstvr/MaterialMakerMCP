import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { exportNodePng, runExport } from "./exporter.js";
import { setControl } from "./controls.js";
import { loadPtex, savePtex, PtexGraph } from "./ptex.js";

export interface DynamicSlider {
  /** Control label or widget name on the remote node (see mm_list_controls). */
  control: string;
  remote_node?: string;
  /** Node whose output is the slider's spatial mask (optional: without it the slider blends globally). */
  mask_node?: string;
  mask_port?: number;
  /** Slider value baked into the variant texture set (default 1). */
  variant_value?: number;
  /** Slider value baked into the base texture set (default 0). */
  base_value?: number;
  /**
   * Where the runtime blend weight comes from:
   * "property" (default): a material slider.
   * "vertex_r"/"vertex_g"/"vertex_b"/"vertex_a": a vertex color channel
   * (paint damage per-mesh with Polybrush etc.); the material property then
   * acts as a global multiplier (default 1).
   */
  source?: "property" | "vertex_r" | "vertex_g" | "vertex_b" | "vertex_a";
  /**
   * Blend through the exported height maps, giving crisp "crumbled edge"
   * transitions instead of a uniform crossfade. Requires depth connected on
   * the Material node. Note: Material Maker's depth maps are white-is-deep.
   */
  height_blend?: boolean;
  /**
   * With height_blend: "recessed" (default) reveals the variant's deepest
   * parts first (damage, wear, puddles); "raised" reveals its proudest parts
   * first (moss, snow). Both are exact at slider 0 and 1.
   */
  height_mode?: "recessed" | "raised";
  /**
   * Node whose output is a soft GROWTH mask (1 = patch centre, 0 = patch
   * edge). When set, the slider reveals by growth instead of depth: patches
   * grow outward from their centres as the slider rises. Better than
   * height_blend for variants with tall features (rebar, debris) that a
   * depth-first reveal would draw last, showing the layer as a pattern.
   * Keep the HARD mask on the graph's own blend nodes so the baked variant
   * textures stay crisp; this mask should be soft/graded. Takes precedence
   * over height_blend (the base height still breaks up the growth front).
   */
  growth_node?: string;
  growth_port?: number;
}

export interface UnityDynamicResult {
  files: string[];
  shader: string;
  material: string;
  warnings: string[];
}

const CHANNELS = [
  { suffix: "albedo", prop: "Albedo", decl: "white" },
  { suffix: "metal_smoothness", prop: "MetalSmooth", decl: "black" },
  { suffix: "normal", prop: "Normal", decl: "bump" },
  { suffix: "height", prop: "Height", decl: "gray" },
] as const;

function slug(s: string): string {
  const cleaned = s.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  return cleaned.length ? cleaned : "slider";
}

function pascal(s: string): string {
  return slug(s)
    .split("_")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join("");
}

function guidFor(key: string): string {
  return crypto.createHash("md5").update(`materialmaker-mcp:${key}`).digest("hex");
}

function readGuidFromMeta(metaFile: string): string | undefined {
  if (!fs.existsSync(metaFile)) return undefined;
  const m = fs.readFileSync(metaFile, "utf-8").match(/^guid:\s*([0-9a-f]{32})/m);
  return m?.[1];
}

/** Minimal but valid texture .meta; Unity fills in the rest on import. */
function textureMeta(guid: string, kind: "color" | "linear" | "normal"): string {
  const type = kind === "normal" ? 1 : 0;
  const srgb = kind === "color" ? 1 : 0;
  return `fileFormatVersion: 2
guid: ${guid}
TextureImporter:
  internalIDToNameTable: []
  externalObjects: {}
  serializedVersion: 13
  mipmaps:
    mipMapMode: 0
    enableMipMap: 1
    sRGBTexture: ${srgb}
    linearTexture: 0
    fadeOut: 0
    borderMipMap: 0
    mipMapsPreserveCoverage: 0
    alphaTestReferenceValue: 0.5
    mipMapFadeDistanceStart: 1
    mipMapFadeDistanceEnd: 3
  bumpmap:
    convertToNormalMap: 0
    externalNormalMap: 0
    heightScale: 0.25
    normalMapFilter: 0
    flipGreenChannel: 0
  isReadable: 0
  streamingMipmaps: 0
  streamingMipmapsPriority: 0
  vTOnly: 0
  ignoreMipmapLimit: 0
  grayScaleToAlpha: 0
  generateCubemap: 6
  cubemapConvolution: 0
  seamlessCubemap: 0
  textureFormat: 1
  maxTextureSize: 2048
  textureSettings:
    serializedVersion: 2
    filterMode: 1
    aniso: 1
    mipBias: 0
    wrapU: 0
    wrapV: 0
    wrapW: 0
  nPOTScale: 1
  lightmap: 0
  compressionQuality: 50
  spriteMode: 0
  spriteExtrude: 1
  spriteMeshType: 1
  alignment: 0
  spritePivot: {x: 0.5, y: 0.5}
  spritePixelsToUnits: 100
  spriteBorder: {x: 0, y: 0, z: 0, w: 0}
  spriteGenerateFallbackPhysicsShape: 1
  alphaUsage: 1
  alphaIsTransparency: 0
  spriteTessellationDetail: -1
  textureType: ${type}
  textureShape: 1
  singleChannelComponent: 0
  flipbookRows: 1
  flipbookColumns: 1
  maxTextureSizeSet: 0
  compressionQualitySet: 0
  textureFormatSet: 0
  ignorePngGamma: 0
  applyGammaDecoding: 0
  swizzle: 50462976
  cookieLightType: 0
  platformSettings: []
  spriteSheet:
    serializedVersion: 2
    sprites: []
    outline: []
    customData:
    physicsShape: []
    bones: []
    spriteID:
    internalID: 0
    vertices: []
    indices:
    edges: []
    weights: []
    secondaryTextures: []
    nameFileIdTable: {}
  mipmapLimitGroupName:
  pSDRemoveMatte: 0
  userData:
  assetBundleName:
  assetBundleVariant:
`;
}

function shaderMeta(guid: string): string {
  return `fileFormatVersion: 2
guid: ${guid}
ShaderImporter:
  externalObjects: {}
  defaultTextures: []
  nonModifiableTextures: []
  preprocessorOverride: 0
  userData:
  assetBundleName:
  assetBundleVariant:
`;
}

function materialMeta(guid: string): string {
  return `fileFormatVersion: 2
guid: ${guid}
NativeFormatImporter:
  externalObjects: {}
  mainObjectFileID: 2100000
  userData:
  assetBundleName:
  assetBundleVariant:
`;
}

interface SetInfo {
  key: string; // "Base" or pascal-cased slider name
  label?: string; // slider label (sets other than base)
  textures: Partial<Record<(typeof CHANNELS)[number]["suffix"], string>>; // file paths
  maskFile?: string;
  growthFile?: string;
  slider?: DynamicSlider;
}

const VERTEX_CHANNEL: Record<string, string> = {
  vertex_r: "r",
  vertex_g: "g",
  vertex_b: "b",
  vertex_a: "a",
};

function generateShader(
  name: string,
  sets: SetInfo[],
  channels: Set<string>,
  surface: { metallic: number; smoothness: number }
): string {
  const sliders = sets.slice(1);
  const hasNormal = channels.has("normal");
  const hasMs = channels.has("metal_smoothness");
  const hasHeight = channels.has("height");
  const needVertexColor = sliders.some((s) => s.slider?.source && s.slider.source !== "property");

  const props: string[] = [];
  const decls: string[] = [];
  const cbuffer: string[] = ["float4 _AlbedoBase_ST;"];

  for (const s of sets) {
    props.push(`        _Albedo${s.key}("${s.key} Albedo", 2D) = "white" {}`);
    decls.push(`            TEXTURE2D(_Albedo${s.key});`);
    if (hasMs) {
      props.push(`        _MetalSmooth${s.key}("${s.key} Metallic(R)/Smoothness(A)", 2D) = "black" {}`);
      decls.push(`            TEXTURE2D(_MetalSmooth${s.key});`);
    }
    if (hasNormal) {
      props.push(`        _Normal${s.key}("${s.key} Normal", 2D) = "bump" {}`);
      decls.push(`            TEXTURE2D(_Normal${s.key});`);
    }
    if (hasHeight) {
      props.push(`        _Height${s.key}("${s.key} Height", 2D) = "gray" {}`);
      decls.push(`            TEXTURE2D(_Height${s.key});`);
    }
  }
  for (const s of sliders) {
    const src = s.slider?.source ?? "property";
    props.push(`        _Mask${s.key}("${s.key} Mask", 2D) = "white" {}`);
    decls.push(`            TEXTURE2D(_Mask${s.key});`);
    const label = src === "property" ? s.label ?? s.key : `${s.label ?? s.key} (x vertex ${VERTEX_CHANNEL[src].toUpperCase()})`;
    // Vertex-driven sliders also default to 0: meshes without painted colors
    // report COLOR = (1,1,1,1), which would otherwise apply the variant everywhere.
    props.push(`        _${s.key}("${label}", Range(0, 1)) = 0`);
    cbuffer.push(`float _${s.key};`);
    if (s.slider?.growth_node) {
      props.push(`        _Growth${s.key}("${s.key} Growth Mask", 2D) = "white" {}`);
      decls.push(`            TEXTURE2D(_Growth${s.key});`);
      props.push(`        _${s.key}Softness("${s.label ?? s.key} Growth Softness", Range(0.01, 1)) = 0.2`);
      cbuffer.push(`float _${s.key}Softness;`);
    } else if (s.slider?.height_blend && hasHeight) {
      props.push(`        _${s.key}HeightDepth("${s.label ?? s.key} Height Blend Depth", Range(0.01, 1)) = 0.2`);
      cbuffer.push(`float _${s.key}HeightDepth;`);
    }
  }

  // Unity requires a sampler named after a texture (sampler_<TextureName>)
  // or an inline filter+wrap name; a free name like "smp" fails to compile.
  const SMP = "sampler_AlbedoBase";

  const sampleSet = (s: SetInfo) => {
    const lines = [`                half4 albedo_${s.key} = SAMPLE_TEXTURE2D(_Albedo${s.key}, ${SMP}, uv);`];
    if (hasMs) lines.push(`                half4 ms_${s.key} = SAMPLE_TEXTURE2D(_MetalSmooth${s.key}, ${SMP}, uv);`);
    if (hasNormal) lines.push(`                half3 nrm_${s.key} = UnpackNormal(SAMPLE_TEXTURE2D(_Normal${s.key}, ${SMP}, uv));`);
    // Material Maker depth convention: white = deep.
    if (hasHeight) lines.push(`                half d_${s.key} = SAMPLE_TEXTURE2D(_Height${s.key}, ${SMP}, uv).r;`);
    return lines.join("\n");
  };

  const blendLines: string[] = [];
  for (const s of sliders) {
    const src = s.slider?.source ?? "property";
    const weightExpr =
      src === "property" ? `_${s.key}` : `IN.color.${VERTEX_CHANNEL[src]} * _${s.key}`;
    blendLines.push(`                half w${s.key} = saturate(SAMPLE_TEXTURE2D(_Mask${s.key}, ${SMP}, uv).r * ${weightExpr});`);
    if (s.slider?.growth_node) {
      // Growth reveal: patches grow outward from the growth mask's centres
      // (1 = centre) as the drive rises; the base height roughens the front.
      blendLines.push(`                {`);
      blendLines.push(`                    half g${s.key} = SAMPLE_TEXTURE2D(_Growth${s.key}, ${SMP}, uv).r;`);
      blendLines.push(
        hasHeight
          ? `                    half front${s.key} = g${s.key} + 0.25 * (0.5 - d_Base);`
          : `                    half front${s.key} = g${s.key};`
      );
      blendLines.push(`                    w${s.key} = saturate((front${s.key} - (1.0 - w${s.key})) / _${s.key}Softness);`);
      blendLines.push(`                }`);
    } else if (s.slider?.height_blend && hasHeight) {
      const mode = s.slider.height_mode ?? "recessed";
      // Height-aware reveal, exact at w=0 and w=1 (for _HeightDepth <= 1):
      // "recessed" reveals the variant's deepest parts first (damage, wear),
      // "raised" its proudest parts first (moss, snow). relief is 0..1 with
      // 1 = reveals first.
      blendLines.push(`                {`);
      blendLines.push(
        mode === "recessed"
          ? `                    half relief${s.key} = d_${s.key};`
          : `                    half relief${s.key} = 1.0 - d_${s.key};`
      );
      blendLines.push(`                    half t${s.key} = w${s.key} * 2.0 - (1.0 - relief${s.key});`);
      blendLines.push(`                    w${s.key} = saturate((t${s.key} - 0.5) / _${s.key}HeightDepth + 0.5);`);
      blendLines.push(`                }`);
    }
    blendLines.push(`                albedo = lerp(albedo, albedo_${s.key}, w${s.key});`);
    if (hasMs) blendLines.push(`                ms = lerp(ms, ms_${s.key}, w${s.key});`);
    if (hasNormal) blendLines.push(`                nrm = normalize(lerp(nrm, nrm_${s.key}, w${s.key}));`);
    if (hasHeight) blendLines.push(`                d_Base = lerp(d_Base, d_${s.key}, w${s.key});`);
  }

  return `// Generated by MaterialMakerMCP — runtime-dynamic material "${name}"
// Sliders: ${sliders.map((s) => `_${s.key}`).join(", ") || "none"}
Shader "MaterialMaker/${name}"
{
    Properties
    {
${props.join("\n")}
    }
    SubShader
    {
        Tags { "RenderType" = "Opaque" "RenderPipeline" = "UniversalPipeline" "Queue" = "Geometry" }
        LOD 300

        Pass
        {
            Name "ForwardLit"
            Tags { "LightMode" = "UniversalForward" }
            HLSLPROGRAM
            #pragma vertex vert
            #pragma fragment frag
            #pragma multi_compile _ _MAIN_LIGHT_SHADOWS _MAIN_LIGHT_SHADOWS_CASCADE _MAIN_LIGHT_SHADOWS_SCREEN
            #pragma multi_compile _ _ADDITIONAL_LIGHTS_VERTEX _ADDITIONAL_LIGHTS
            #pragma multi_compile_fragment _ _ADDITIONAL_LIGHT_SHADOWS
            #pragma multi_compile_fragment _ _SHADOWS_SOFT
            #pragma multi_compile_fragment _ _SCREEN_SPACE_OCCLUSION
            #pragma multi_compile _ LIGHTMAP_ON
            #pragma multi_compile_fog

            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Lighting.hlsl"

            struct Attributes
            {
                float4 positionOS : POSITION;
                float3 normalOS   : NORMAL;
                float4 tangentOS  : TANGENT;
                float2 uv         : TEXCOORD0;
                float2 staticLightmapUV : TEXCOORD1;
${needVertexColor ? "                float4 color      : COLOR;" : ""}
            };

            struct Varyings
            {
                float4 positionHCS : SV_POSITION;
                float2 uv          : TEXCOORD0;
                float3 positionWS  : TEXCOORD1;
                float3 normalWS    : TEXCOORD2;
                float4 tangentWS   : TEXCOORD3;
                half   fogFactor   : TEXCOORD4;
                DECLARE_LIGHTMAP_OR_SH(staticLightmapUV, vertexSH, 5);
${needVertexColor ? "                half4  color       : TEXCOORD6;" : ""}
            };

${decls.join("\n")}
            SAMPLER(sampler_AlbedoBase);

            CBUFFER_START(UnityPerMaterial)
            ${cbuffer.join("\n            ")}
            CBUFFER_END

            Varyings vert(Attributes IN)
            {
                Varyings OUT;
                VertexPositionInputs pos = GetVertexPositionInputs(IN.positionOS.xyz);
                VertexNormalInputs nrm = GetVertexNormalInputs(IN.normalOS, IN.tangentOS);
                OUT.positionHCS = pos.positionCS;
                OUT.positionWS = pos.positionWS;
                OUT.normalWS = nrm.normalWS;
                OUT.tangentWS = float4(nrm.tangentWS, IN.tangentOS.w);
                OUT.uv = TRANSFORM_TEX(IN.uv, _AlbedoBase);
                OUT.fogFactor = ComputeFogFactor(pos.positionCS.z);
                OUTPUT_LIGHTMAP_UV(IN.staticLightmapUV, unity_LightmapST, OUT.staticLightmapUV);
                OUTPUT_SH(OUT.normalWS, OUT.vertexSH);
${needVertexColor ? "                OUT.color = IN.color;" : ""}
                return OUT;
            }

            half4 frag(Varyings IN) : SV_Target
            {
                float2 uv = IN.uv;

${sets.map(sampleSet).join("\n")}

                half4 albedo = albedo_Base;
${hasMs ? "                half4 ms = ms_Base;" : `                half4 ms = half4(${surface.metallic.toFixed(3)}, 0, 0, ${surface.smoothness.toFixed(3)}); // from the Material node's metallic/roughness`}
${hasNormal ? "                half3 nrm = nrm_Base;" : "                half3 nrm = half3(0, 0, 1);"}

${blendLines.join("\n")}

                half3 bitangent = IN.tangentWS.w * cross(IN.normalWS, IN.tangentWS.xyz);
                half3x3 tbn = half3x3(IN.tangentWS.xyz, bitangent, IN.normalWS);
                half3 normalWS = normalize(TransformTangentToWorld(nrm, tbn));

                SurfaceData surface = (SurfaceData)0;
                surface.albedo = albedo.rgb;
                surface.metallic = ms.r;
                surface.smoothness = ms.a;
                surface.normalTS = nrm;
                surface.occlusion = 1.0;
                surface.alpha = 1.0;

                InputData input = (InputData)0;
                input.positionWS = IN.positionWS;
                input.normalWS = normalWS;
                input.viewDirectionWS = GetWorldSpaceNormalizeViewDir(IN.positionWS);
                input.shadowCoord = TransformWorldToShadowCoord(IN.positionWS);
                input.fogCoord = IN.fogFactor;
                input.bakedGI = SAMPLE_GI(IN.staticLightmapUV, IN.vertexSH, normalWS);
                input.normalizedScreenSpaceUV = GetNormalizedScreenSpaceUV(IN.positionHCS);
                input.shadowMask = SAMPLE_SHADOWMASK(IN.staticLightmapUV);

                half4 color = UniversalFragmentPBR(input, surface);
                color.rgb = MixFog(color.rgb, input.fogCoord);
                return color;
            }
            ENDHLSL
        }

        Pass
        {
            Name "ShadowCaster"
            Tags { "LightMode" = "ShadowCaster" }
            ZWrite On
            ZTest LEqual
            ColorMask 0

            HLSLPROGRAM
            #pragma vertex vert
            #pragma fragment frag
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Shadows.hlsl"

            // Identical UnityPerMaterial in every pass keeps the shader
            // SRP-Batcher compatible.
            CBUFFER_START(UnityPerMaterial)
            ${cbuffer.join("\n            ")}
            CBUFFER_END

            float3 _LightDirection;

            struct Attributes { float4 positionOS : POSITION; float3 normalOS : NORMAL; };
            struct Varyings { float4 positionHCS : SV_POSITION; };

            Varyings vert(Attributes IN)
            {
                Varyings OUT;
                float3 positionWS = TransformObjectToWorld(IN.positionOS.xyz);
                float3 normalWS = TransformObjectToWorldNormal(IN.normalOS);
                float4 positionCS = TransformWorldToHClip(ApplyShadowBias(positionWS, normalWS, _LightDirection));
#if UNITY_REVERSED_Z
                positionCS.z = min(positionCS.z, UNITY_NEAR_CLIP_VALUE);
#else
                positionCS.z = max(positionCS.z, UNITY_NEAR_CLIP_VALUE);
#endif
                OUT.positionHCS = positionCS;
                return OUT;
            }

            half4 frag(Varyings IN) : SV_Target { return 0; }
            ENDHLSL
        }

        Pass
        {
            Name "DepthOnly"
            Tags { "LightMode" = "DepthOnly" }
            ZWrite On
            ColorMask R

            HLSLPROGRAM
            #pragma vertex vert
            #pragma fragment frag
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"

            CBUFFER_START(UnityPerMaterial)
            ${cbuffer.join("\n            ")}
            CBUFFER_END

            struct Attributes { float4 positionOS : POSITION; };
            struct Varyings { float4 positionHCS : SV_POSITION; };

            Varyings vert(Attributes IN)
            {
                Varyings OUT;
                OUT.positionHCS = TransformObjectToHClip(IN.positionOS.xyz);
                return OUT;
            }

            half4 frag(Varyings IN) : SV_Target { return 0; }
            ENDHLSL
        }
    }
    FallBack "Universal Render Pipeline/Lit"
}
`;
}

function generateMaterial(
  name: string,
  shaderGuid: string,
  texEnvs: { prop: string; guid?: string }[],
  floats: { prop: string; value: number }[]
): string {
  const envs = texEnvs
    .map((t) => {
      const tex = t.guid ? `{fileID: 2800000, guid: ${t.guid}, type: 3}` : "{fileID: 0}";
      return `    - ${t.prop}:\n        m_Texture: ${tex}\n        m_Scale: {x: 1, y: 1}\n        m_Offset: {x: 0, y: 0}`;
    })
    .join("\n");
  const fl = floats.map((f) => `    - ${f.prop}: ${f.value}`).join("\n");
  return `%YAML 1.1
%TAG !u! tag:unity3d.com,2011:
--- !u!21 &2100000
Material:
  serializedVersion: 8
  m_ObjectHideFlags: 0
  m_CorrespondingSourceObject: {fileID: 0}
  m_PrefabInstance: {fileID: 0}
  m_PrefabAsset: {fileID: 0}
  m_Name: ${name}
  m_Shader: {fileID: 4800000, guid: ${shaderGuid}, type: 3}
  m_Parent: {fileID: 0}
  m_ModifiedSerializedProperties: 0
  m_ValidKeywords: []
  m_InvalidKeywords: []
  m_LightmapFlags: 4
  m_EnableInstancingVariants: 0
  m_DoubleSidedGI: 0
  m_CustomRenderQueue: -1
  stringTagMap: {}
  disabledShaderPasses: []
  m_LockedProperties:
  m_SavedProperties:
    serializedVersion: 3
    m_TexEnvs:
${envs}
    m_Ints: []
    m_Floats:
${fl}
    m_Colors: []
  m_BuildTextureStacks: []
`;
}

export async function exportUnityDynamic(opts: {
  ptexFile: string;
  outputDir: string;
  sliders: DynamicSlider[];
  name?: string;
  size?: number;
}): Promise<UnityDynamicResult> {
  const warnings: string[] = [];
  const graph = loadPtex(opts.ptexFile);
  const name = slug(opts.name ?? path.basename(opts.ptexFile, ".ptex"));
  const size = opts.size ?? 1024;
  const outDir = path.resolve(opts.outputDir);
  fs.mkdirSync(outDir, { recursive: true });
  if (opts.sliders.length === 0) throw new Error("At least one slider is required");
  if (opts.sliders.length > 4) throw new Error("At most 4 dynamic sliders are supported");

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mm-mcp-dyn-"));

  // Bake one state per set: base (all sliders at base_value), then each slider at variant_value.
  async function bakeState(key: string, values: (s: DynamicSlider) => number): Promise<SetInfo> {
    const copy: PtexGraph = structuredClone(graph);
    for (const s of opts.sliders) {
      setControl(copy, s.remote_node ?? "controls", s.control, values(s));
    }
    const ptex = path.join(tmp, `${name}_${key}.ptex`);
    savePtex(ptex, copy);
    const prefix = `${name}_${key.toLowerCase()}`;
    const result = await runExport({
      ptexFile: ptex,
      outputDir: outDir,
      target: "Unity/URP",
      size,
      outputFilePattern: prefix,
    });
    warnings.push(...result.warnings.map((w) => `[${key}] ${w}`));

    const textures: SetInfo["textures"] = {};
    for (const ch of CHANNELS) {
      const f = path.join(outDir, `${prefix}_${ch.suffix}.png`);
      if (fs.existsSync(f)) textures[ch.suffix] = f;
    }
    // Remove MM's per-state .mat (we generate our own dynamic material).
    for (const ext of [".mat", ".mat.meta"]) {
      const f = path.join(outDir, `${prefix}${ext}`);
      if (fs.existsSync(f)) fs.rmSync(f);
    }
    if (!textures.albedo) {
      warnings.push(`[${key}] no albedo texture was exported (is anything connected to the Material node?)`);
    }
    return { key, textures };
  }

  const sets: SetInfo[] = [];
  sets.push(await bakeState("Base", (s) => s.base_value ?? 0));
  for (const s of opts.sliders) {
    const key = pascal(s.control);
    const set = await bakeState(key, (x) => (x === s ? x.variant_value ?? 1 : x.base_value ?? 0));
    set.label = s.control;
    set.slider = s;
    if (s.height_blend && !set.textures.height) {
      warnings.push(
        `Slider "${s.control}" requested height_blend but no height texture was exported (connect a depth map on the Material node).`
      );
    }
    if (s.mask_node) {
      const maskBase = `${name}_${key.toLowerCase()}_mask`;
      const baseState: PtexGraph = structuredClone(graph);
      for (const x of opts.sliders) setControl(baseState, x.remote_node ?? "controls", x.control, x.base_value ?? 0);
      const { file } = await exportNodePng(baseState, {
        node: s.mask_node,
        port: s.mask_port ?? 0,
        size,
        outputDir: outDir,
        fileBase: maskBase,
      });
      set.maskFile = file;
    } else if (!s.growth_node) {
      warnings.push(`Slider "${s.control}" has no mask_node: it will blend the whole surface uniformly.`);
    }
    if (s.growth_node) {
      const growthBase = `${name}_${key.toLowerCase()}_growth`;
      const baseState: PtexGraph = structuredClone(graph);
      for (const x of opts.sliders) setControl(baseState, x.remote_node ?? "controls", x.control, x.base_value ?? 0);
      const { file } = await exportNodePng(baseState, {
        node: s.growth_node,
        port: s.growth_port ?? 0,
        size,
        outputDir: outDir,
        fileBase: growthBase,
      });
      set.growthFile = file;
    }
    sets.push(set);
  }

  // Channels present in any set; missing ones in a set fall back to the base texture.
  const channels = new Set<string>();
  for (const set of sets) for (const ch of Object.keys(set.textures)) channels.add(ch);
  for (const set of sets) {
    for (const ch of channels) {
      if (!(set.textures as any)[ch]) {
        (set.textures as any)[ch] = (sets[0].textures as any)[ch];
        if (set !== sets[0]) warnings.push(`[${set.key}] missing ${ch} texture; the material will reuse the base one.`);
      }
    }
  }

  // Resolve texture GUIDs: prefer MM-written .meta (keep its GUID), but
  // normalize the importer settings to the channel's kind — MM writes height
  // maps as sRGB, which breaks linear sampling in the shader.
  function ensureGuid(file: string, kind: "color" | "linear" | "normal"): string {
    const meta = `${file}.meta`;
    const existing = readGuidFromMeta(meta);
    if (existing) {
      let content = fs.readFileSync(meta, "utf-8");
      const srgb = kind === "color" ? 1 : 0;
      const type = kind === "normal" ? 1 : 0;
      const patched = content
        .replace(/^(\s*sRGBTexture:)\s*\d+/m, `$1 ${srgb}`)
        .replace(/^(\s*textureType:)\s*\d+/m, `$1 ${type}`);
      if (patched !== content) fs.writeFileSync(meta, patched, "utf-8");
      return existing;
    }
    const guid = guidFor(path.relative(outDir, file));
    fs.writeFileSync(meta, textureMeta(guid, kind), "utf-8");
    return guid;
  }

  const texEnvs: { prop: string; guid?: string }[] = [];
  for (const set of sets) {
    for (const ch of CHANNELS) {
      if (!channels.has(ch.suffix)) continue;
      const file = (set.textures as any)[ch.suffix] as string | undefined;
      const kind = ch.suffix === "normal" ? "normal" : ch.suffix === "albedo" ? "color" : "linear";
      texEnvs.push({ prop: `_${ch.prop}${set.key}`, guid: file ? ensureGuid(file, kind) : undefined });
    }
  }
  for (const set of sets.slice(1)) {
    texEnvs.push({
      prop: `_Mask${set.key}`,
      guid: set.maskFile ? ensureGuid(set.maskFile, "linear") : undefined,
    });
    if (set.slider?.growth_node) {
      texEnvs.push({
        prop: `_Growth${set.key}`,
        guid: set.growthFile ? ensureGuid(set.growthFile, "linear") : undefined,
      });
    }
  }

  // Surface fallbacks for graphs without metallic/roughness maps: use the
  // Material node's own scalar parameters.
  const matNode = graph.nodes.find((n) => n.type === "material");
  const metallic = typeof matNode?.parameters.metallic === "number" ? matNode.parameters.metallic : 0;
  const roughness = typeof matNode?.parameters.roughness === "number" ? matNode.parameters.roughness : 1;
  const surface = { metallic, smoothness: 1 - roughness };

  for (const s of opts.sliders) {
    if (s.source && s.source !== "property") {
      warnings.push(
        `Slider "${s.control}" is vertex-driven; its material property defaults to 0 — set _${pascal(s.control)} to 1 after painting vertex colors (unpainted meshes report white).`
      );
    }
  }

  // Shader + material.
  const shaderName = `${pascal(name)}Dynamic`;
  const shaderFile = path.join(outDir, `${shaderName}.shader`);
  fs.writeFileSync(shaderFile, generateShader(shaderName, sets, channels, surface), "utf-8");
  const shaderGuid = guidFor(`${name}/shader`);
  fs.writeFileSync(`${shaderFile}.meta`, shaderMeta(shaderGuid), "utf-8");

  const floats = sets.slice(1).flatMap((s) => {
    const list = [{ prop: `_${s.key}`, value: 0 }];
    if (s.slider?.growth_node) list.push({ prop: `_${s.key}Softness`, value: 0.2 });
    else if (s.slider?.height_blend && channels.has("height")) list.push({ prop: `_${s.key}HeightDepth`, value: 0.2 });
    return list;
  });
  const matFile = path.join(outDir, `${shaderName}.mat`);
  fs.writeFileSync(matFile, generateMaterial(shaderName, shaderGuid, texEnvs, floats), "utf-8");
  fs.writeFileSync(`${matFile}.meta`, materialMeta(guidFor(`${name}/material`)), "utf-8");

  const files = fs
    .readdirSync(outDir)
    .filter((f) => f.startsWith(name) || f.startsWith(shaderName))
    .map((f) => path.join(outDir, f))
    .sort();

  return { files, shader: shaderFile, material: matFile, warnings };
}
