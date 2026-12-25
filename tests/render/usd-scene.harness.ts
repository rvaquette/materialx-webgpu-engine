// Mobile USD render harness (plan section 9, T053). Unlike scene-device.harness
// (which shades a shader-ball fixture with canned control-scene materials), this
// harness renders the REAL geometry of a text USDA stage on the device GPU: it
// fetches the .usda + referenced .mtlx layers over HTTP, imports the composed
// stage (src/usd/importer.ts), builds device-neutral SceneResources, then drives
// the WebGPU compute path tracer (src/render/pathtracing/compute.ts) fed by the
// packed scene buffers (scene-buffers.ts) with progressive accumulation. The path
// tracer -- not the raster forward pass -- is used here on purpose: a pure metal
// (the gold cube/sphere) only looks metallic when it reflects the ground and the
// environment through traced rays, whereas the raster forward model reflects a
// single constant environment radiance and therefore renders metal flat. The
// preview camera and neutral fill mirror scripts/validate-disney-gold.ts so the
// subject is legible. The accumulated mean is read back, tonemapped through the
// shared output pipeline, and exposed as a PNG data URL on globalThis.__MX_IMAGE__.

import {
  NEUTRAL_SURFACE,
  buildSceneFrame,
  buildSceneFrameUniform,
  buildSceneMaterialUniform,
  type FrameCamera,
  type RasterSurface,
} from '../../src/render/raster/scene-frame.ts';
import {
  RasterBackend,
  RESOLVE_UNIFORM_SIZE,
  SCENE_FRAME_UNIFORM_SIZE,
  SCENE_MATERIAL_UNIFORM_SIZE,
  type ScenePassKind,
  type SceneDrawCall,
} from '../../src/render/raster/backend.ts';
import {
  buildSceneResources,
  requireCompiledMaterials,
  createSceneBindGroups,
  uploadGeometry,
  type MaterialResource,
} from '../../src/render/scene-resources.ts';
import { buildPathTraceScene, type PathTraceScene } from '../../src/render/pathtracing/scene-buffers.ts';
import { buildFileCachedPathTraceScene, type SceneBufferCacheMode, type SceneBufferCacheReport } from '../../src/render/pathtracing/scene-buffer-cache.ts';
import {
  emitHybridShadowPass,
  emitGBufferPass,
  emitShadowCompositePass,
  packShadowUniform,
  HYBRID_SHADOW_BINDINGS,
  HYBRID_SHADOW_UNIFORM_SIZE,
  HYBRID_WORKGROUP_SIZE,
  GBUFFER_POSITION_FORMAT,
  GBUFFER_NORMAL_FORMAT,
} from '../../src/render/hybrid/trace-pass.ts';
import { buildPathTraceUniform, pathTraceComputeWgsl, pathTraceClosureDispatch, pathTraceOpaqueScene, pathTraceVolumeDomains, PathTraceBackend, pathTraceTileCount, PT_UNIFORM_SIZE, PT_WORKGROUP_SIZE } from '../../src/render/pathtracing/compute.ts';
import { pathTraceSettings } from '../../src/render/pathtracing/scene-settings.ts';
import { pathTraceDisplacementWgsl } from '../../src/render/pathtracing/displacement-wgsl.ts';
import { cameraFovY } from '../../src/usd/cameras.ts';
import { maxRecordLobes } from '../../src/render/pathtracing/material-record.ts';
import { packHdrTexture } from '../../src/assets/hdr-texture.ts';
import { buildMaterialDispatch } from '../../src/render/pathtracing/material-variant.ts';
import { buildPtDeviceBindings, type PtImageProvider } from '../../src/render/pathtracing/device-bindings.ts';
import { packPtTextureArrays } from '../../src/render/pathtracing/texture-arrays.ts';
import { createGraphMaterialCompiler } from '../../src/render/graph-material-compiler.ts';
import { loadMaterialXDocuments } from '../../src/materialx/document-source.ts';
import { loadMaterialXCore } from '../../src/materialx/wasm.ts';
import { MaterialXLibraries, defaultLibrarySources } from '../../src/materialx/libraries.ts';
import type { DecodedPixelImage } from '../../src/assets/images.ts';
import { decodeBrowserImage } from '../../src/assets/browser-image.ts';
import { imageSamplerDescriptor } from '../../src/assets/samplers.ts';
import { withUdimImages } from '../../src/assets/udim.ts';
import { sceneUdimIndex } from '../../src/assets/scene-udim.ts';
import { uploadMaterialImage, uploadMaterialImageArray } from '../../src/gpu/material-texture.ts';
import { materialColorTextureFormat } from '../../src/assets/color-management.ts';
import {
  parseSurfaceInputsFromMtlx,
  parsedSurfaceToCanonical,
} from '../../src/materialx/surface-from-inputs.ts';
import { resolvePixel } from '../../src/render/output.ts';
import { importCameras, type SceneCamera } from '../../src/usd/cameras.ts';
import { importLights } from '../../src/usd/lights.ts';
import { loadEnvironment, meshSourceFromScene, resolveMaterialImageUrls, type LoadedEnvironment } from '../../src/render/usd-scene-assets.ts';
import { loadExternalMeshSource } from '../../src/geometry/external-mesh.ts';
import { composeStage } from '../../src/usd/compose.ts';
import { loadBrowserOpenUsd } from '../../src/usd/browser-loader.ts';
import { AssetResolver } from '../../src/assets/resolver.ts';
import type { Diagnostic } from '../../src/core/diagnostics.ts';
import { lowerPreviewSurfaceMaterials } from '../../src/usd/preview-surface.ts';
import { inverse4, lookAt4, multiply4, orthographic4, perspective4, type Mat4, type Vec3 } from '../../src/scene/transforms.ts';
import type { MaterialXReference, SceneAsset } from '../../src/scene/types.ts';

import { trackGpuMemory, type GpuMemory } from './gpu-memory.ts';
import { cacheGpuPipelines } from './gpu-session-cache.ts';
import { sceneDeviceDescriptor, assertSceneStorageSize } from '../../src/gpu/device.ts';
import { clearFallbackEnvironment } from '../../src/render/scene-resources.ts';
import { compiledRasterShaderKey, loadCompiledScene } from '../../src/scene/compiled-scene.ts';
import type { CompiledSceneRuntime } from '../../src/scene/compiled-scene.ts';
import { rasterVolumeWgsl, RASTER_VOLUME_UNIFORM_BYTES } from '../../src/render/raster/volume-pass.ts';
import { materialUniformData, packParameterUniforms, uniformSceneMaterials } from '../../src/render/material-parameters.ts';

let renderSession: {
  adapter: GPUAdapter;
  device: GPUDevice;
  memory: ReturnType<typeof trackGpuMemory>;
  cache: ReturnType<typeof cacheGpuPipelines>;
} | undefined;
let sessionLine: (message: string) => void = () => {};
let completedCases = 0;
const checkedPathTraceModules = new WeakSet<GPUShaderModule>();

export interface PathTraceBenchmarkOptions {
  cacheMode?: SceneBufferCacheMode;
}

export interface PathTraceBenchmarkResult {
  gpuMs: number | null;
  timestampStatus: 'available' | 'unsupported' | 'budget-exceeded';
  hdrBase64: string;
  workgroupSize: readonly [number, number];
  sceneBufferCache: SceneBufferCacheReport;
  sceneMetadata: { triangleCount: number; nodeCount: number; materialCount: number; maxDepth: number; opaque: boolean;
    nodeBytes: number };
  counters: { pixels: number; samplesPerPixel: number; totalSamples: number };
}

export interface UsdSceneImage {
  entry: string;
  width: number;
  height: number;
  samples: number;
  dataUrl: string;
  /** Which backend produced the image. */
  backend: 'raster' | 'pathtracing';
  /** GPU render wall-clock in milliseconds (submit -> onSubmittedWorkDone). */
  renderMs: number;
  benchmark?: PathTraceBenchmarkResult;
  adapter: { vendor: string; architecture: string; device: string; description: string };
  userAgent: string;
  timings: Record<string, number>;
  memory: { gpu: GpuMemory };
  sessionCache: { hits: number; misses: number };
  /** OpenPBRMaterial override bound for this render, if any. */
  materialOverride?: string;
  /** Mean 8-bit luminance and fraction of pixels brighter than 2/255. */
  stats: { meanLuma: number; litFraction: number };
}

/** Directory portion of a URL-ish path, keeping the trailing slash. */
function dirOf(path: string): string {
  const i = path.lastIndexOf('/');
  return i >= 0 ? path.slice(0, i + 1) : '';
}

/** Resolves a relative layer uri against a base directory (no .. handling needed). */
function joinUrl(baseDir: string, rel: string): string {
  if (rel.startsWith('/') || /^https?:/.test(rel)) return rel;
  return baseDir + rel.replace(/^\.\//, '');
}

/** Resolve a .mtlx surface to the canonical raster surface via the shared bridge.
 *  T055e5: the regex parseOpenPbr is gone -- the raw text is parsed into a
 *  ParsedSurfaceInputs (parseSurfaceInputsFromMtlx) then reduced to the shared
 *  seven-parameter anchor (parsedSurfaceToCanonical), the same path the fixture
 *  builder uses, until the path tracer is wired on the LayeredClosure (T057). */
function surfaceFromMtlx(text: string): RasterSurface {
  const spec = parseSurfaceInputsFromMtlx(text);
  if (!spec) return { ...NEUTRAL_SURFACE, baseColor: [...NEUTRAL_SURFACE.baseColor] };
  const c = parsedSurfaceToCanonical(spec);
  return {
    baseColor: [c.baseColor[0], c.baseColor[1], c.baseColor[2]],
    metalness: c.metalness,
    roughness: c.roughness,
    transmission: c.transmission,
    subsurface: c.subsurface,
    ior: c.ior,
    specular: c.specular,
  };
}

/** Preview camera + fill that frame the cube/sphere cluster legibly (validate-disney-gold). */
function previewCamera(exposure: number, aspect: number): FrameCamera {
  const target: Vec3 = [0, 0.3, 0];
  const dir: Vec3 = [0.657, 0.438, 0.613];
  const dist = 7;
  const eye: Vec3 = [target[0] + dir[0] * dist, target[1] + dir[1] * dist, target[2] + dir[2] * dist];
  return { viewProj: multiply4(perspective4(0.62, aspect, 0.1, 100), lookAt4(eye, target, [0, 1, 0])), eye, exposure };
}

/** Builds a render FrameCamera from a UsdGeomCamera, reprojected for the
 *  render target: the authored view transform and vertical FOV are honoured while
 *  the aspect ratio is taken from the output so the subject is not stretched.
 *  `dolly` > 1 pulls the camera straight back along its view axis (keeps the same
 *  orientation and FOV) so the whole subject fits; the pull distance scales with the
 *  eye's distance to the world origin (≈ scene centre). */
function frameCameraFromUsd(camera: SceneCamera, aspect: number, dolly = 1): FrameCamera {
  const [near, far] = camera.clippingRange;
  const t = camera.transform;
  const eye0: Vec3 = [t[12] ?? 0, t[13] ?? 0, t[14] ?? 0];
  if (camera.projection === 'perspective' && dolly !== 1) {
    // Camera-to-world basis columns: col1 = up, col2 = backward (USD looks down -Z).
    const up: Vec3 = [t[4] ?? 0, t[5] ?? 0, t[6] ?? 0];
    const bw: Vec3 = [t[8] ?? 0, t[9] ?? 0, t[10] ?? 0];
    const bl = Math.hypot(bw[0], bw[1], bw[2]) || 1;
    const bn: Vec3 = [bw[0] / bl, bw[1] / bl, bw[2] / bl];
    const focus = Math.hypot(eye0[0], eye0[1], eye0[2]) || 1;
    const back = focus * (dolly - 1);
    const eye: Vec3 = [eye0[0] + bn[0] * back, eye0[1] + bn[1] * back, eye0[2] + bn[2] * back];
    const target: Vec3 = [eye[0] - bn[0], eye[1] - bn[1], eye[2] - bn[2]];
    const view = lookAt4(eye, target, up);
    const projection = perspective4(cameraFovY(camera, aspect), aspect, near, far);
    return { viewProj: multiply4(projection, view), eye, exposure: camera.exposure ?? 0 };
  }
  const halfHeight = camera.verticalAperture / 20;
  const projection = camera.projection === 'orthographic'
    ? orthographic4(-halfHeight * aspect, halfHeight * aspect, -halfHeight, halfHeight, near, far)
    : perspective4(cameraFovY(camera, aspect), aspect, near, far);
  return { viewProj: multiply4(projection, camera.view), eye: eye0, exposure: camera.exposure ?? 0 };
}

/** The scene's camera reprojected for the target, or the legacy preview.
 *  `exposureOverride` (EV) replaces the authored exposure when supplied (CLI);
 *  `dolly` (> 1) pulls the camera back along its view axis to frame the whole subject. */
export function resolveFrameCamera(
  cameras: readonly SceneCamera[],
  line: (m: string) => void,
  exposureOverride?: number,
  dolly?: number,
  aspect = 1,
): FrameCamera {
  const camera = cameras[0];
  const back = dolly !== undefined && Number.isFinite(dolly) ? dolly : 1;
  if (back !== 1) line(`diag cam back=${back}`);
  const base = camera ? (line(`diag camera=${camera.path} fovY=${cameraFovY(camera, aspect).toFixed(3)} (USD)`), frameCameraFromUsd(camera, aspect, back)) : previewCamera(0, aspect);
  if (exposureOverride !== undefined && Number.isFinite(exposureOverride)) {
    line(`diag exposure override=${exposureOverride}`);
    return { ...base, exposure: exposureOverride };
  }
  return base;
}

/** USD material prim rebinding takes at runtime when a .mtlx override is given. */
const OPENPBR_MATERIAL_PATH = '/World/Looks/OpenPBRMaterial';

/** First <surfacematerial name="..."> declared in a .mtlx document. */
function firstSurfaceMaterialName(mtlx: string): string | undefined {
  return /<surfacematerial\b[^>]*\bname\s*=\s*"([^"]+)"/.exec(mtlx)?.[1];
}

/** Rebind a USD material prim to a runtime .mtlx: synthesize a MaterialX reference
 *  so resolveSceneMaterials/buildSceneResources compile the loaded document for the
 *  bound gprim instead of its inline UsdPreviewSurface. The .mtlx and any sibling
 *  textures resolve against the asset URL's directory (loadMtlxSceneContext). */
async function overrideMaterialWithMtlx(
  scene: SceneAsset,
  materialPath: string,
  assetUrl: string,
  line: (m: string) => void,
): Promise<void> {
  if (!scene.prims.has(materialPath)) {
    line(`override ignore: prim ${materialPath} absent de la scene`);
    return;
  }
  let text: string;
  try {
    const res = await fetch(assetUrl);
    if (!res.ok) {
      line(`override mtlx HTTP ${res.status}: ${assetUrl}`);
      return;
    }
    text = await res.text();
  } catch {
    line(`override mtlx introuvable: ${assetUrl}`);
    return;
  }
  const name = firstSurfaceMaterialName(text);
  if (!name) {
    line(`override mtlx sans <surfacematerial>: ${assetUrl}`);
    return;
  }
  // Replace any existing reference for this prim (inline shader or prior arc).
  const list = scene.materials as MaterialXReference[];
  for (let i = list.length - 1; i >= 0; i--) if (list[i]!.primPath === materialPath) list.splice(i, 1);
  list.push({ primPath: materialPath, assetPath: assetUrl, referencedPrimPath: `/${name}`, materialName: name });
  line(`override ${materialPath} <- ${assetUrl} (surfacematerial "${name}")`);
}

const PREVIEW_ENV: Vec3 = [0.65, 0.68, 0.72];

/** Build a flat row-major luminance CDF over the equirect HDR, used by the path
 *  tracer's environment importance sampling. Rec.709 luminance, cumulative sum. */
import { buildEnvCdf } from '../../src/assets/environment-cdf.ts';

/** Upload the dome envmap as a filterable rgba16float texture shared by the raster
 *  background pass and the path tracer's group 3, plus the luminance CDF storage
 *  buffer the tracer importance-samples. */
function uploadEnvTexture(
  device: GPUDevice,
  env: LoadedEnvironment,
  preparedCdf?: ReturnType<typeof buildEnvCdf>,
): { view: GPUTextureView; sampler: GPUSampler; radianceScale: number; cdfBuffer: GPUBuffer; cdfStats: { width: number; height: number; totalSum: number } } {
  const { width: ew, height: eh } = env.image;
  const packed = packHdrTexture(env.image);
  const texture = device.createTexture({
    size: [ew, eh],
    format: 'rgba16float',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  device.queue.writeTexture({ texture }, packed.data, { bytesPerRow: ew * 8, rowsPerImage: eh }, [ew, eh, 1]);
  const { cdf, totalSum, width, height } = preparedCdf ?? buildEnvCdf(env.image);
  const cdfBuffer = device.createBuffer({
    size: Math.max(16, cdf.byteLength),
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  device.queue.writeBuffer(cdfBuffer, 0, cdf);
  return {
    view: texture.createView(),
    radianceScale: packed.radianceScale,
    sampler: device.createSampler({ addressModeU: 'repeat', addressModeV: 'clamp-to-edge', magFilter: 'linear', minFilter: 'linear' }),
    cdfBuffer,
    cdfStats: { width, height, totalSum },
  };
}

/** FrameEnvironment config for a loaded dome (textured IBL) or the flat preview fill.
 *  skyPower/skyColor override the dome intensity/tint (DomeLight-derived defaults). */
function envFrameConfig(
  env: LoadedEnvironment | undefined,
  cdfStats?: { width: number; height: number; totalSum: number },
  skyPower?: number,
  skyColor?: Vec3,
  converted = false,
): {
  radiance: Vec3;
  tint?: Vec3;
  intensity?: number;
  hasTexture?: boolean;
  envResX?: number;
  envResY?: number;
  envTotalSum?: number;
  sh?: Float32Array;
} {
  if (!env) {
    const color = skyColor ?? (converted ? [0, 0, 0] : PREVIEW_ENV);
    const power = skyPower ?? 1;
    return { radiance: color.map(value => value * power) as unknown as Vec3 };
  }
  return {
    radiance: env.averageRadiance,
    tint: skyColor ?? env.tint,
    intensity: skyPower ?? env.intensity,
    hasTexture: true,
    sh: env.sh,
    ...(cdfStats ? { envResX: cdfStats.width, envResY: cdfStats.height, envTotalSum: cdfStats.totalSum } : {}),
  };
}

/** Fullscreen equirect dome background: samples the envmap along each pixel's world
 *  ray (mirrors InteractiveViewer) so the HDR shows behind geometry in the raster pass. */
function createEnvBackground(
  device: GPUDevice,
  hdrFormat: GPUTextureFormat,
  depthFormat: GPUTextureFormat,
  env: LoadedEnvironment,
  envView: GPUTextureView,
  envSampler: GPUSampler,
  invViewProj: Mat4,
  eye: Vec3,
  radianceScale: number,
): { pipeline: GPURenderPipeline; bindGroup: GPUBindGroup } {
  const module = device.createShaderModule({
    code: `
struct EnvBg { invViewProj: mat4x4<f32>, eye: vec4<f32>, tint: vec4<f32> };
@group(0) @binding(0) var<uniform> E : EnvBg;
@group(0) @binding(1) var envTex : texture_2d<f32>;
@group(0) @binding(2) var envSamp : sampler;
const PI : f32 = 3.14159265358979;
struct VO { @builtin(position) pos: vec4<f32>, @location(0) ndc: vec2<f32> };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VO {
  var p = array<vec2<f32>, 3>(vec2<f32>(-1.0, -3.0), vec2<f32>(-1.0, 1.0), vec2<f32>(3.0, 1.0));
  var o: VO;
  o.pos = vec4<f32>(p[i], 1.0, 1.0);
  o.ndc = p[i];
  return o;
}
fn dir_to_uv(d: vec3<f32>) -> vec2<f32> {
  let n = normalize(d);
  let u = atan2(n.z, n.x) * (0.5 / PI) + 0.5;
  let v = acos(clamp(n.y, -1.0, 1.0)) / PI;
  return vec2<f32>(u, v);
}
@fragment fn fs(in: VO) -> @location(0) vec4<f32> {
  let far = E.invViewProj * vec4<f32>(in.ndc, 1.0, 1.0);
  let world = far.xyz / far.w;
  let dir = world - E.eye.xyz;
  let c = textureSample(envTex, envSamp, dir_to_uv(dir)).xyz;
  return vec4<f32>(c * E.tint.xyz, 1.0);
}
`,
  });
  const pipeline = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module, entryPoint: 'vs' },
    fragment: { module, entryPoint: 'fs', targets: [{ format: hdrFormat }] },
    primitive: { topology: 'triangle-list' },
    depthStencil: { format: depthFormat, depthWriteEnabled: false, depthCompare: 'always' },
  });
  const uniform = device.createBuffer({ size: 96, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(uniform, 0, new Float32Array(invViewProj));
  device.queue.writeBuffer(uniform, 64, new Float32Array([eye[0], eye[1], eye[2], 0]));
  const inten = env.intensity * radianceScale;
  const t = env.tint;
  device.queue.writeBuffer(uniform, 80, new Float32Array([t[0] * inten, t[1] * inten, t[2] * inten, 1]));
  const bindGroup = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: uniform } },
      { binding: 1, resource: envView },
      { binding: 2, resource: envSampler },
    ],
  });
  return { pipeline, bindGroup };
}

// Served dev-server paths for the MaterialX Core WASM and standard libraries the
// graph material compiler path consumes (T057m3b). The device matrix run (T057m4)
// provides the static serving; the module and libraries roots are overridable here.
const MATERIALX_CORE_URL = '/materialx/JsMaterialXCore.js';
const MATERIALX_WASM_DIR = '/materialx/';
const MATERIALX_LIBRARIES_ROOT = '/materialx/libraries';

interface MtlxSceneContext {
  documents: Awaited<ReturnType<typeof loadMaterialXDocuments>>;
  imageProvider: PtImageProvider;
  surfaceFor: (material: MaterialResource) => RasterSurface;
}

/** Load the MaterialX Core WASM + standard libraries, read every referenced .mtlx
 *  into a document source, and return the graph-compiler document set plus an image
 *  provider that decodes texture files off a 2D canvas. Shared by both backends so
 *  raster and the path tracer compile the SAME procedural/textured materials. */
async function loadMtlxSceneContext(
  scene: SceneAsset,
  entry: string,
  line: (m: string) => void,
  sink: (d: { level: string; message: string; detail?: unknown }) => void,
): Promise<MtlxSceneContext> {
  const baseDir = dirOf(entry);
  const surfaces = new Map<string, RasterSurface>();
  const texts = new Map<string, string>();
  const materialDirs: string[] = [];
  for (const ref of scene.materials) {
    const url = new URL(ref.assetPath, new URL(ref.authoringLayer ?? entry, document.baseURI)).href;
    const dir = dirOf(url);
    if (!materialDirs.includes(dir)) materialDirs.push(dir);
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`HTTP ${response.status}: ${url}`);
      const text = resolveMaterialImageUrls(await response.text(), dir);
      texts.set(ref.assetPath, text);
      surfaces.set(ref.materialName, surfaceFromMtlx(text));
    } catch (error) {
      line(`Echec MaterialX: ${url}: ${error instanceof Error ? error.message : String(error)}`);
      throw error;
    }
  }
  // Lower inline UsdPreviewSurface shaders (incl. UsdUVTexture) into synthetic
  // MaterialX documents so the graph compiler textures/shades them in both passes
  // instead of falling back to the neutral surface. Textures resolve against the
  // usd stage directory, so make sure it is a candidate material directory.
  const lowered = lowerPreviewSurfaceMaterials(scene, sink);
  if (lowered.length > 0 && !materialDirs.includes(baseDir)) materialDirs.push(baseDir);
  for (const mat of lowered) {
    texts.set(mat.reference.assetPath, resolveMaterialImageUrls(mat.xml, baseDir));
    (scene.materials as MaterialXReference[]).push(mat.reference);
    try {
      surfaces.set(mat.reference.materialName, surfaceFromMtlx(mat.xml));
    } catch {
      // raster fallback surface is optional; the graph compiler drives shading
    }
    line(`UsdPreviewSurface lowered: ${mat.reference.primPath} (textures=${mat.textureFiles.length})`);
  }
  const core = await loadMaterialXCore({
    moduleUrl: MATERIALX_CORE_URL,
    locateFile: (path) => MATERIALX_WASM_DIR + path,
    onDiagnostic: sink,
  });
  line('diag step: core loaded');
  const libraries = new MaterialXLibraries(core);
  await libraries.load({
    sources: defaultLibrarySources(MATERIALX_LIBRARIES_ROOT),
    fetchText: async (url) => (await fetch(url)).text(),
    onDiagnostic: sink,
  });
  line('diag step: libraries loaded');
  const documents = await loadMaterialXDocuments({ core, libraries, texts, sink });
  line('diag step: documents loaded');
  const singleImageProvider: PtImageProvider = {
    async decode(fileRef: string): Promise<DecodedPixelImage | undefined> {
      for (const dir of materialDirs) {
        const url = joinUrl(dir, fileRef);
        const resp = await fetch(url);
        if (resp.status === 404) continue;
        if (!resp.ok) throw new Error(`HTTP ${resp.status} for texture ${url}`);
        try {
          return await decodeBrowserImage(await resp.blob(), url);
        } catch (error) {
          sink({ level: 'error', message: `Texture decode failed: ${url}`, detail: { error: String(error) } });
          throw error;
        }
      }
      line(`Texture introuvable: ${fileRef}`);
      return undefined;
    },
  };
  const imageProvider: PtImageProvider = {
    decode: withUdimImages(async file => singleImageProvider.decode(file),
      () => sceneUdimIndex(document.baseURI), new URL(baseDir, document.baseURI).href, sink),
  };
  const surfaceFor = (material: MaterialResource): RasterSurface => surfaces.get(material.materialName) ?? NEUTRAL_SURFACE;
  return { documents, imageProvider, surfaceFor };
}

/** Decode + upload every texture a compiled surface module samples and key the GPU
 *  views/samplers by the module binding name so createSceneBindGroups can wire
 *  them (T058 raster-sur-IR, textured path). Decoded images are cached by file
 *  reference across materials; the sampler matches the CPU oracle (repeat/linear). */
async function uploadMaterialTextures(
  device: GPUDevice,
  material: MaterialResource,
  imageProvider: PtImageProvider,
  cache: Map<string, DecodedPixelImage | undefined>,
): Promise<{ textureViews: Map<string, GPUTextureView>; samplers: Map<string, GPUSampler> }> {
  const textureViews = new Map<string, GPUTextureView>();
  const samplers = new Map<string, GPUSampler>();
  const module = material.surfaceModule;
  if (!module) return { textureViews, samplers };
  for (const t of module.textures) {
    const fileRef = t.fileRef;
    if (fileRef === undefined) continue;
    let image = cache.get(fileRef);
    if (!cache.has(fileRef)) {
      image = (await imageProvider.decode(fileRef)) ?? undefined;
      cache.set(fileRef, image);
    }
    const gpuTex = uploadMaterialImage(device, image,
      materialColorTextureFormat(t.colorSpace), t.textureKind, t.colorSpace);
    textureViews.set(t.name, gpuTex.createView(t.textureKind === 'udim' ? { dimension: '2d-array' } : {}));
  }
  for (const s of module.samplers) {
    samplers.set(s.name, device.createSampler(imageSamplerDescriptor(s.sampler ?? {})));
  }
  return { textureViews, samplers };
}

export async function loadRenderScene(
  entry: string,
  line: (message: string) => void,
  sink: (diagnostic: { level: string; message: string }) => void,
  phase: (name: string) => void,
  materialOverride?: string,
  parameterMode: 'literal' | 'uniform' = 'literal',
) {
  if (/(?:^|\/)scene\.json$/i.test(entry)) {
    if (materialOverride !== undefined) throw new Error('Compiled scenes cannot use source material overrides.');
    if (parameterMode === 'uniform') throw new Error('Compiled scenes cannot switch to uniform parameter mode.');
    const loaded = await loadCompiledScene(new URL(entry,document.baseURI).href,sink);
    phase('compiledSceneLoad');
    line('diag step: compiled scene restored (no USD/MaterialX import or BVH build)');
    return {
      scene:loaded.scene,lights:loaded.lights,cameras:loaded.cameras,envAsset:loaded.environment,
      resources:loaded.resources,...loaded.mtlx,compiled:loaded.compiled,
    };
  }
  let compositionFailed = false;
  const compositionSink = (diagnostic: Diagnostic): void => {
    if (diagnostic.level === 'error' || diagnostic.message.startsWith('Arc layer unavailable (')) compositionFailed = true;
    sink(diagnostic);
  };
  const stageUrl = new URL(entry, document.baseURI).href;
  const scene = await composeStage(stageUrl, {
    resolver: new AssetResolver({ rootUrl: dirOf(stageUrl), onDiagnostic: compositionSink }),
    source: { fetchBytes: async url => {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
      return new Uint8Array(await response.arrayBuffer());
    } },
    loadCrateModule: loadBrowserOpenUsd,
    sink: compositionSink,
  });
  if (compositionFailed) throw new Error('USD composition failed. See scene diagnostics.');
  if (materialOverride) await overrideMaterialWithMtlx(scene,OPENPBR_MATERIAL_PATH,materialOverride,line);
  const lights = importLights(scene,{ sink });
  const cameras = importCameras(scene,{ sink });
  phase('usdImport');
  const envAsset = await loadEnvironment(lights,entry,sink);
  phase('environment');
  const mtlx = await loadMtlxSceneContext(scene,entry,line,sink);
  phase('materialDocuments');
  const meshSource = await loadExternalMeshSource(scene,meshSourceFromScene(scene),sink);
  phase('geometryLoading');
  const built = await buildSceneResources(scene,{
    meshSource,materialCompiler:createGraphMaterialCompiler({ documents:mtlx.documents,sink }),sink,
  });
  requireCompiledMaterials(built);
  const resources = parameterMode === 'uniform' ? uniformSceneMaterials(built) : built;
  phase('sceneResources');
  line('diag step: scene resources built');
  if (parameterMode === 'uniform') {
    const counts = [...resources.materials.values()].map(material => material.surfaceModule?.uniforms.length ?? 0);
    line(`diag params: mode=uniform materials=${counts.length} uniformFields=${counts.join(',')}`);
  }
  return { scene,lights,cameras,envAsset,resources,...mtlx,compiled:undefined };
}

export function compiledPathTraceInput(compiled: CompiledSceneRuntime, options: {
  frameCamera: FrameCamera;
  environment: PathTraceScene['environment'];
}): { scene: PathTraceScene; cache: SceneBufferCacheReport } {
  const prepared = compiled.pathTrace;
  return {
    scene: { ...prepared,camera:{ ...prepared.camera,...options.frameCamera,invViewProj:inverse4(options.frameCamera.viewProj) },
      environment:options.environment },
    cache: { status:'bypass',key:'compiled-scene',bytes:0,diagnostics:[],timings:{} },
  };
}

/** Raster-renders the real USDA geometry offscreen on the device GPU (T058 path)
 *  and returns display RGBA plus the GPU wall-clock in milliseconds. */
async function renderUsdRasterOnDevice(
  device: GPUDevice,
  entry: string,
  res: number,
  line: (m: string) => void,
  materialOverride?: string,
  exposureOverride?: number,
  camBackOverride?: number,
  dispScaleOverride?: number,
  tracedShadows?: boolean,
  lightDirOverride?: Vec3,
  phase: (name: string) => void = () => {},
  preparedScene?: Awaited<ReturnType<typeof loadRenderScene>>,
): Promise<{ rgba: Uint8ClampedArray; renderMs: number }> {
  const sink = (d: { level: string; message: string }): void => {
    if (d.level === 'warning' || d.level === 'error') line(`diag: ${d.message}`);
  };

  const loaded = preparedScene ?? await loadRenderScene(entry,line,sink,phase,materialOverride);
  const { scene,lights,cameras,envAsset,imageProvider,surfaceFor,compiled } = loaded;
  const resources = compiled ? {
    ...loaded.resources,materials:new Map([...loaded.resources.materials].map(([key,material]) => {
      const shader = compiled.rasterShaders.get(compiledRasterShaderKey(key,'interactive'));
      if (material.surfaceModule && !shader) throw new Error(`Missing compiled raster shader: ${key}`);
      return [key,shader ? { ...material,sceneShader:shader } : material];
    })),
  } : loaded.resources;
  if (envAsset) line(`diag env ${envAsset.image.width}x${envAsset.image.height} intensity=${envAsset.intensity.toFixed(3)} (dome)`);
  if (compiled && dispScaleOverride !== undefined) throw new Error('Compiled geometry cannot override displacement scale; load the source USD.');

  const frameCamera = resolveFrameCamera(cameras, line, exposureOverride, camBackOverride);
  const exposure = frameCamera.exposure;
  const frame = buildSceneFrame(resources, {
    lights,
    frameCamera,
    environment: compiled ? compiled.pathTrace.environment : envFrameConfig(envAsset),
    surfaceFor,
  });
  // Override the dominant light direction (travel direction) so cast shadows are
  // demonstrable on dome-only scenes whose default light points up from below.
  if (lightDirOverride) frame.light.direction = lightDirOverride;
  line(`${frame.draws.length} draw(s), passes [${frame.passes.join(', ')}], ${frame.skipped.length} ignore(s)`);

  const outputFormat: GPUTextureFormat = 'rgba8unorm';
  const backend = new RasterBackend({ device, outputFormat, tonemap: 'acesFilmic' });
  const rasterLights = frame.analyticLights
    ? device.createBuffer({ size:frame.analyticLights.byteLength,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST })
    : undefined;
  if (rasterLights && frame.analyticLights) device.queue.writeBuffer(rasterLights,0,frame.analyticLights);
  for (const draw of frame.draws) {
    const material = draw.materialKey ? resources.materials.get(draw.materialKey) : undefined;
    if (material?.sceneShader && !material.volumeBoundary) {
      backend.createSceneVariantPipeline(draw.pass, material.variant.pipelineKey, material.sceneShader.code, undefined, !!material.resolvedSurface?.backNodeId);
    }
  }
  const resolvePipeline = backend.createResolvePipeline();

  // Dome envmap: upload once, shown as the raster background and reused as IBL fill.
  const envGpu = envAsset ? uploadEnvTexture(device, envAsset,compiled?.environmentCdf) : undefined;
  frame.environment.textureRadianceScale = envGpu?.radianceScale ?? 1;
  if (envGpu) {
    frame.environment.envResX = envGpu.cdfStats.width;
    frame.environment.envResY = envGpu.cdfStats.height;
    frame.environment.envTotalSum = envGpu.cdfStats.totalSum;
  }
  const envBg =
    envAsset && envGpu
      ? createEnvBackground(device, backend.hdrFormat, backend.depthFormat, envAsset, envGpu.view, envGpu.sampler, inverse4(frameCamera.viewProj), frameCamera.eye, envGpu.radianceScale)
      : undefined;

  // Decode + upload each material's sampled textures once, keyed by material unit.
  const imageCache = new Map<string, DecodedPixelImage | undefined>();
  const materialTextures = new Map<string, { textureViews: Map<string, GPUTextureView>; samplers: Map<string, GPUSampler> }>();
  for (const [key, material] of resources.materials) {
    if (material.surfaceModule && material.surfaceModule.textures.length > 0) {
      materialTextures.set(key, await uploadMaterialTextures(device, material, imageProvider, imageCache));
    }
  }

  // Vertex-displacement (VTF) GPU resources per material: decode the height map and
  // build the MxDisp uniform (scale*multiplier, midpoint) the scene vertex shader
  // samples. Only materials whose compiled sceneShader declares a displacement
  // group get them; the shader offsets each vertex along its normal in-stage.
  const dispMidpoint = 0.5;
  const dispMul = dispScaleOverride ?? 1;
  const materialDisplacement = new Map<string, { group: number; params: GPUBuffer; textureView: GPUTextureView; sampler: GPUSampler }>();
  for (const [key, material] of resources.materials) {
    const group = material.sceneShader?.displacementGroup;
    if (group === undefined || !material.displacement) continue;
    const file = material.displacement.file;
    if (!file) throw new Error(`Raster displacement material '${key}' requires a height-map file.`);
    const map = await imageProvider.decode(file);
    if (!map) {
      line(`diag displacement map introuvable: ${file}`);
      continue;
    }
    const dispTex = device.createTexture({
      size: [map.width, map.height],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    device.queue.writeTexture({ texture: dispTex }, map.data, { bytesPerRow: map.width * 4, rowsPerImage: map.height }, [map.width, map.height, 1]);
    const params = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(params, 0, new Float32Array([material.displacement.scale * dispMul, dispMidpoint, 0, 0]));
    materialDisplacement.set(key, {
      group,
      params,
      textureView: dispTex.createView(),
      sampler: device.createSampler({ addressModeU: 'repeat', addressModeV: 'repeat', magFilter: 'linear', minFilter: 'linear' }),
    });
    line(`diag displacement raster ${map.width}x${map.height} map=${file} scale=${(material.displacement.scale * dispMul).toFixed(4)}`);
  }

  const hdrTexture = device.createTexture({
    size: [res, res],
    format: backend.hdrFormat,
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
  });
  const depthTexture = device.createTexture({
    size: [res, res],
    format: backend.depthFormat,
    usage: GPUTextureUsage.RENDER_ATTACHMENT,
  });
  const outputTexture = device.createTexture({
    size: [res, res],
    format: outputFormat,
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });
  const hdrView = hdrTexture.createView();
  const depthView = depthTexture.createView();
  const outputView = outputTexture.createView();

  // Hybrid traced shadows: build the shared world BVH (scene-buffers.ts), upload
  // its packed buffers, and create the G-buffer + shadow compute + composite
  // pipelines. A separate compute pass traces one occlusion ray per surface pixel
  // toward the distant light; the scene is also rendered once with the direct
  // light disabled (IBL only) so the composite shadows ONLY the direct term and
  // leaves ambient/IBL untouched. This stays within the raster maxBindGroups budget.
  const SHADOW_STRENGTH = 1.0;
  let shadow:
    | {
        nodes: GPUBuffer; tris: GPUBuffer; triOrder: GPUBuffer;
        gPosView: GPUTextureView; gNormView: GPUTextureView; gDepthView: GPUTextureView;
        visView: GPUTextureView; hdr2View: GPUTextureView; hdrIblView: GPUTextureView;
        gbufferPipeline: GPURenderPipeline; shadowPipeline: GPUComputePipeline; compositePipeline: GPURenderPipeline;
        shadowUniform: GPUBuffer; compositeUniform: GPUBuffer;
        draws: Array<{ position: GPUBuffer; normal: GPUBuffer; indexBuffer: GPUBuffer; indexCount: number; frameUniform: GPUBuffer }>;
      }
    | undefined;
  if (tracedShadows) {
    const ptScene = compiled?.pathTrace ?? buildPathTraceScene(resources, {
      lights,
      surfaceFor,
      frameCamera,
      environment: envFrameConfig(envAsset),
      ...(dispScaleOverride !== undefined ? { displacementScale: dispScaleOverride } : {}),
    });
    const storageBuf = (data: Float32Array | Uint32Array): GPUBuffer => {
      const buf = device.createBuffer({ size: Math.max(data.byteLength, 4), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(buf, 0, data);
      return buf;
    };
    const gPos = device.createTexture({ size: [res, res], format: GBUFFER_POSITION_FORMAT, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
    const gNorm = device.createTexture({ size: [res, res], format: GBUFFER_NORMAL_FORMAT, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
    const gDepth = device.createTexture({ size: [res, res], format: backend.depthFormat, usage: GPUTextureUsage.RENDER_ATTACHMENT });
    const visTex = device.createTexture({ size: [res, res], format: 'r32float', usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING });
    const hdr2 = device.createTexture({ size: [res, res], format: backend.hdrFormat, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
    const hdrIbl = device.createTexture({ size: [res, res], format: backend.hdrFormat, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });

    const gbufferPass = emitGBufferPass();
    const gbufferModule = device.createShaderModule({ code: gbufferPass.code });
    const gbufferPipeline = device.createRenderPipeline({
      layout: 'auto',
      vertex: {
        module: gbufferModule,
        entryPoint: gbufferPass.vertexEntry,
        buffers: [
          { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] },
          { arrayStride: 12, attributes: [{ shaderLocation: 1, offset: 0, format: 'float32x3' }] },
        ],
      },
      fragment: { module: gbufferModule, entryPoint: gbufferPass.fragmentEntry, targets: [{ format: GBUFFER_POSITION_FORMAT }, { format: GBUFFER_NORMAL_FORMAT }] },
      primitive: { topology: 'triangle-list', cullMode: 'back' },
      depthStencil: { format: backend.depthFormat, depthWriteEnabled: true, depthCompare: 'less' },
    });

    const shadowPass = emitHybridShadowPass();
    const shadowPipeline = device.createComputePipeline({
      layout: 'auto',
      compute: { module: device.createShaderModule({ code: shadowPass.code }), entryPoint: shadowPass.entryPoint },
    });

    const compositePass = emitShadowCompositePass();
    const compositeModule = device.createShaderModule({ code: compositePass.code });
    const compositePipeline = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module: compositeModule, entryPoint: compositePass.vertexEntry },
      fragment: { module: compositeModule, entryPoint: compositePass.fragmentEntry, targets: [{ format: backend.hdrFormat }] },
      primitive: { topology: 'triangle-list' },
    });

    const shadowUniform = device.createBuffer({ size: HYBRID_SHADOW_UNIFORM_SIZE, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(shadowUniform, 0, packShadowUniform({ lightDir: frame.light.direction, width: res, height: res }));
    const compositeUniform = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(compositeUniform, 0, new Float32Array([SHADOW_STRENGTH, 0, 0, 0]));

    shadow = {
      nodes: storageBuf(ptScene.nodes), tris: storageBuf(ptScene.triangles), triOrder: storageBuf(ptScene.triangleOrder),
      gPosView: gPos.createView(), gNormView: gNorm.createView(), gDepthView: gDepth.createView(),
      visView: visTex.createView(), hdr2View: hdr2.createView(), hdrIblView: hdrIbl.createView(),
      gbufferPipeline, shadowPipeline, compositePipeline, shadowUniform, compositeUniform,
      draws: [],
    };
    line(`diag shadows raster tris=${ptScene.triangleCount} nodes=${ptScene.nodeCount} strength=${SHADOW_STRENGTH}`);
  }

  const uploaded = new Map<string, ReturnType<typeof uploadGeometry>>();
  for (const [id, geometry] of resources.geometries) uploaded.set(id, uploadGeometry(device, geometry, id));

  const drawsByPass = new Map<ScenePassKind, SceneDrawCall[]>();
  const drawsByPassIbl = new Map<ScenePassKind, SceneDrawCall[]>();
  // IBL-only frame plan: same scene with the distant light killed, so its render
  // isolates the ambient/IBL term the shadow composite must preserve.
  const frameIbl = { ...frame, light: { ...frame.light, color: [0, 0, 0] as Vec3, intensity: 0 } };
  const zeroTexcoords = new Map<string, GPUBuffer>();
  const zeroTangents = new Map<string, GPUBuffer>();
  for (const draw of frame.draws) {
    const buffers = uploaded.get(draw.prototypeId);
    const geometry = resources.geometries.get(draw.prototypeId);
    const position = buffers?.vertexBuffers.get('position');
    const normal = buffers?.vertexBuffers.get('normal');
    if (!buffers || !geometry || !position || !normal) continue;
    const material = draw.materialKey ? resources.materials.get(draw.materialKey) : undefined;
    if (!material?.sceneShader || material.volumeBoundary) continue;
    const pipeline = backend.sceneVariantPipeline(draw.pass, material.variant.pipelineKey);
    if (!pipeline) continue;
    let texcoord = buffers.vertexBuffers.get('uv');
    if (!texcoord) {
      texcoord = zeroTexcoords.get(draw.prototypeId);
      if (!texcoord) {
        texcoord = device.createBuffer({ size: geometry.vertexCount * 8, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
        device.queue.writeBuffer(texcoord, 0, new Float32Array(geometry.vertexCount * 2));
        zeroTexcoords.set(draw.prototypeId, texcoord);
      }
    }
    const frameUniform = device.createBuffer({ size: SCENE_FRAME_UNIFORM_SIZE, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    let tangent = buffers.vertexBuffers.get('tangent') ?? zeroTangents.get(draw.prototypeId);
    if (!tangent) {
      tangent = device.createBuffer({ size: geometry.vertexCount * 16, usage: GPUBufferUsage.VERTEX });
      zeroTangents.set(draw.prototypeId, tangent);
    }
    device.queue.writeBuffer(frameUniform, 0, buildSceneFrameUniform(frame, draw));
    const materialData = material.parameters ? materialUniformData(material) : buildSceneMaterialUniform(draw);
    const materialUniform = device.createBuffer({ size: Math.max(SCENE_MATERIAL_UNIFORM_SIZE,materialData.byteLength), usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(materialUniform, 0, materialData);
    const textures = draw.materialKey ? materialTextures.get(draw.materialKey) : undefined;
    const displacement = draw.materialKey ? materialDisplacement.get(draw.materialKey) : undefined;
    const bindGroups = createSceneBindGroups(
      device,
      material,
      {
        frame: frameUniform,
        material: materialUniform,
        ...(rasterLights ? { analyticLights:rasterLights } : {}),
        ...(textures ? { textureViews: textures.textureViews, samplers: textures.samplers } : {}),
        ...(displacement ? { displacement } : {}),
        ...(envGpu ? { environment: { textureView: envGpu.view, sampler: envGpu.sampler, cdf: envGpu.cdfBuffer } } : {}),
      },
      (group) => pipeline.getBindGroupLayout(group),
    );
    const list = drawsByPass.get(draw.pass) ?? [];
    // Collect the texture/sampler groups (everything beyond material 0 and frame)
    // so recordScenePass can bind them alongside the material and frame groups.
    const textureBindGroups = new Map<number, GPUBindGroup>();
    for (const [group, bindGroup] of bindGroups.byGroup) {
      if (bindGroup !== bindGroups.materialBindGroup && bindGroup !== bindGroups.frameBindGroup) {
        textureBindGroups.set(group, bindGroup);
      }
    }
    list.push({
      materialBindGroup: bindGroups.materialBindGroup,
      frameBindGroup: bindGroups.frameBindGroup,
      positionBuffer: position,
      normalBuffer: normal,
      texcoordBuffer: texcoord,
      tangentBuffer: tangent,
      indexBuffer: buffers.indexBuffer,
      indexCount: buffers.indexCount,
      pipelineKey: material.variant.pipelineKey,
      ...(textureBindGroups.size > 0 ? { textureBindGroups } : {}),
    });
    drawsByPass.set(draw.pass, list);
    if (shadow) {
      shadow.draws.push({ position, normal, indexBuffer: buffers.indexBuffer, indexCount: buffers.indexCount, frameUniform });
      // Parallel draw with the light killed, rendered into the IBL-only HDR target.
      const frameUniformIbl = device.createBuffer({ size: SCENE_FRAME_UNIFORM_SIZE, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(frameUniformIbl, 0, buildSceneFrameUniform(frameIbl, draw));
      const bindGroupsIbl = createSceneBindGroups(
        device,
        material,
        {
          frame: frameUniformIbl,
          material: materialUniform,
          ...(rasterLights ? { analyticLights:rasterLights } : {}),
          ...(textures ? { textureViews: textures.textureViews, samplers: textures.samplers } : {}),
          ...(displacement ? { displacement } : {}),
          ...(envGpu ? { environment: { textureView: envGpu.view, sampler: envGpu.sampler, cdf: envGpu.cdfBuffer } } : {}),
        },
        (group) => pipeline.getBindGroupLayout(group),
      );
      const listIbl = drawsByPassIbl.get(draw.pass) ?? [];
      listIbl.push({
        materialBindGroup: bindGroupsIbl.materialBindGroup,
        frameBindGroup: bindGroupsIbl.frameBindGroup,
        positionBuffer: position,
        normalBuffer: normal,
        texcoordBuffer: texcoord,
        tangentBuffer: tangent,
        indexBuffer: buffers.indexBuffer,
        indexCount: buffers.indexCount,
        pipelineKey: material.variant.pipelineKey,
        ...(textureBindGroups.size > 0 ? { textureBindGroups } : {}),
      });
      drawsByPassIbl.set(draw.pass, listIbl);
    }
  }

  let volume: { pipeline:GPURenderPipeline; bindGroup:GPUBindGroup; view:GPUTextureView } | undefined;
  if ([...resources.materials.values()].some(material => material.volumeIr)) {
    const volumeScene = compiled?.pathTrace ?? buildPathTraceScene(resources,{
      lights,surfaceFor,frameCamera,environment:frame.environment,settings:pathTraceSettings(scene),
    });
    const volumeDomains = pathTraceVolumeDomains(volumeScene);
    const module = device.createShaderModule({ code:rasterVolumeWgsl(volumeScene.volumeData !== undefined,rasterLights !== undefined,
      volumeDomains.length > 0 ? volumeDomains : undefined) });
    const info = await module.getCompilationInfo();
    const errors = info.messages.filter(message => message.type === 'error');
    if (errors.length) throw new Error(`Raster volume WGSL: ${errors.map(message => message.message).join('; ')}`);
    const pipeline = device.createRenderPipeline({
      layout:'auto',vertex:{ module,entryPoint:'vs' },
      fragment:{ module,entryPoint:'fs',targets:[{ format:backend.hdrFormat }] },
      primitive:{ topology:'triangle-list' },
    });
    const texture = device.createTexture({ size:[res,res],format:backend.hdrFormat,
      usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING });
    const view = texture.createView();
    const camera = device.createBuffer({ size:RASTER_VOLUME_UNIFORM_BYTES,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST });
    const direction = frame.light.direction;
    device.queue.writeBuffer(camera,0,new Float32Array([
      ...inverse4(frameCamera.viewProj),...frameCamera.eye,0,
      -direction[0],-direction[1],-direction[2],0,
      ...frame.light.color.map(c => c*frame.light.intensity),0,
      ...frame.environment.radiance,0,res,res,64,(frame.analyticLights?.length ?? 0)/28,
    ]));
    const entries:GPUBindGroupEntry[] = [
      { binding:0,resource:shadow?.hdr2View ?? hdrView },{ binding:5,resource:{ buffer:camera } },
    ];
    const arrays:Array<[number,Float32Array|Uint32Array]> = [
      [1,volumeScene.nodes],[2,volumeScene.triangles],[3,volumeScene.triangleOrder],[4,volumeScene.materials],
    ];
    if (volumeScene.volumeData) arrays.push([10,volumeScene.volumeData]);
    for (const [binding,data] of arrays) {
      assertSceneStorageSize(device,Math.max(4,data.byteLength));
      const buffer = device.createBuffer({ size:Math.max(4,data.byteLength),usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(buffer,0,data);
      entries.push({ binding,resource:{ buffer } });
    }
    if (rasterLights) entries.push({ binding:9,resource:{ buffer:rasterLights } });
    volume = { pipeline,view,bindGroup:device.createBindGroup({ layout:pipeline.getBindGroupLayout(0),entries }) };
  }
  const resolveUniform = device.createBuffer({ size: RESOLVE_UNIFORM_SIZE, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(resolveUniform, 0, new Float32Array([frame.camera.exposure]));
  const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
  const resolveBindGroup = device.createBindGroup({
    layout: resolvePipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: volume?.view ?? (shadow ? shadow.hdr2View : hdrView) },
      { binding: 1, resource: sampler },
      { binding: 2, resource: { buffer: resolveUniform } },
    ],
  });

  // Record the opaque/transmission scene passes into HDR, then tonemap-resolve
  // into the rgba8unorm output texture and copy it back for PNG encoding.
  phase('rasterPreparation');
  const renderStart = performance.now();
  const encoder = device.createCommandEncoder();
  let firstPass = true;
  if (envBg) {
    const bgPass = encoder.beginRenderPass({
      colorAttachments: [{ view: hdrView, clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' }],
      depthStencilAttachment: { view: depthView, depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' },
    });
    bgPass.setPipeline(envBg.pipeline);
    bgPass.setBindGroup(0, envBg.bindGroup);
    bgPass.draw(3);
    bgPass.end();
    firstPass = false;
  }
  for (const pass of frame.passes) {
    const draws = drawsByPass.get(pass) ?? [];
    if (draws.length === 0) continue;
    backend.recordScenePass(encoder, { pass, hdrView, depthView, draws, clear: firstPass, clearColor: frame.environment.radiance });
    firstPass = false;
  }
  if (firstPass) {
    const bg = frame.environment.radiance;
    const clear = encoder.beginRenderPass({ colorAttachments:[{ view:hdrView,
      clearValue:{ r:bg[0],g:bg[1],b:bg[2],a:1 },loadOp:'clear',storeOp:'store' }] });
    clear.end();
  }
  if (shadow) {
    // G-buffer: redraw the geometry writing world position (.w = surface mask) and
    // world normal, so the compute pass has per-pixel shading points to trace from.
    const gPass = encoder.beginRenderPass({
      colorAttachments: [
        { view: shadow.gPosView, clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' },
        { view: shadow.gNormView, clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' },
      ],
      depthStencilAttachment: { view: shadow.gDepthView, depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' },
    });
    gPass.setPipeline(shadow.gbufferPipeline);
    for (const d of shadow.draws) {
      gPass.setBindGroup(0, device.createBindGroup({ layout: shadow.gbufferPipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: d.frameUniform } }] }));
      gPass.setVertexBuffer(0, d.position);
      gPass.setVertexBuffer(1, d.normal);
      gPass.setIndexBuffer(d.indexBuffer, 'uint32');
      gPass.drawIndexed(d.indexCount);
    }
    gPass.end();

    // Traced occlusion: one shadow ray per surface pixel through the shared BVH.
    const b = HYBRID_SHADOW_BINDINGS;
    const shadowBind = device.createBindGroup({
      layout: shadow.shadowPipeline.getBindGroupLayout(0),
      entries: [
        { binding: b.uniform, resource: { buffer: shadow.shadowUniform } },
        { binding: b.nodes, resource: { buffer: shadow.nodes } },
        { binding: b.triangles, resource: { buffer: shadow.tris } },
        { binding: b.triangleOrder, resource: { buffer: shadow.triOrder } },
        { binding: b.gPosition, resource: shadow.gPosView },
        { binding: b.gNormal, resource: shadow.gNormView },
        { binding: b.visibility, resource: shadow.visView },
      ],
    });
    const cPass = encoder.beginComputePass();
    cPass.setPipeline(shadow.shadowPipeline);
    cPass.setBindGroup(0, shadowBind);
    const groups = Math.ceil(res / HYBRID_WORKGROUP_SIZE);
    cPass.dispatchWorkgroups(groups, groups);
    cPass.end();

    // IBL-only render: same geometry with the light killed, into a second HDR so
    // the composite can isolate and shadow only the direct contribution.
    let firstIbl = true;
    for (const pass of frame.passes) {
      const draws = drawsByPassIbl.get(pass) ?? [];
      if (draws.length === 0) continue;
      backend.recordScenePass(encoder, { pass, hdrView: shadow.hdrIblView, depthView, draws, clear: firstIbl, clearColor: [0, 0, 0] });
      firstIbl = false;
    }

    // Composite: out = ibl + (full - ibl) * (1 - strength*(1 - vis)), into hdr2.
    const compBind = device.createBindGroup({
      layout: shadow.compositePipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: hdrView },
        { binding: 1, resource: shadow.hdrIblView },
        { binding: 2, resource: shadow.visView },
        { binding: 3, resource: { buffer: shadow.compositeUniform } },
      ],
    });
    const compPass = encoder.beginRenderPass({
      colorAttachments: [{ view: shadow.hdr2View, clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' }],
    });
    compPass.setPipeline(shadow.compositePipeline);
    compPass.setBindGroup(0, compBind);
    compPass.draw(3);
    compPass.end();
  }
  if (volume) {
    const pass = encoder.beginRenderPass({ colorAttachments:[{ view:volume.view,loadOp:'clear',storeOp:'store' }] });
    pass.setPipeline(volume.pipeline);
    pass.setBindGroup(0,volume.bindGroup);
    pass.draw(3);
    pass.end();
  }
  backend.recordResolvePass(encoder, { outputView, bindGroup: resolveBindGroup });
  device.queue.submit([encoder.finish()]);
  await device.queue.onSubmittedWorkDone();
  const renderMs = performance.now() - renderStart;
  phase('render');

  const bytesPerRow = res * 4;
  const readback = device.createBuffer({ size: bytesPerRow * res, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  const copy = device.createCommandEncoder();
  copy.copyTextureToBuffer({ texture: outputTexture }, { buffer: readback, bytesPerRow, rowsPerImage: res }, [res, res, 1]);
  device.queue.submit([copy.finish()]);
  await readback.mapAsync(GPUMapMode.READ);
  const rgba = new Uint8ClampedArray(new Uint8Array(readback.getMappedRange()).slice(0));
  readback.unmap();
  let lit = 0;
  for (let p = 0; p < res * res; p++) if (Math.max(rgba[p * 4]!, rgba[p * 4 + 1]!, rgba[p * 4 + 2]!) > 0) lit++;
  line(`diag raster lit=${lit}/${res * res} exposure=${exposure} renderMs=${renderMs.toFixed(1)}`);
  phase('readback');
  return { rgba, renderMs };
}

/** Path-traces the real USDA geometry on the device GPU and returns display RGBA. */
async function renderUsdOnDevice(
  device: GPUDevice,
  entry: string,
  res: number,
  height: number,
  samples: number,
  line: (m: string) => void,
  materialOverride?: string,
  exposureOverride?: number,
  fireflyOverride?: number,
  skyPowerOverride?: number,
  skyColorOverride?: Vec3,
  camBackOverride?: number,
  dispScaleOverride?: number,
  phase: (name: string) => void = () => {},
  maxSamplesPerDispatch = 1,
  benchmarkOptions?: PathTraceBenchmarkOptions,
  preparedScene?: Awaited<ReturnType<typeof loadRenderScene>>,
  maxDepthOverride?: number,
): Promise<{ rgba: Uint8ClampedArray; renderMs: number; benchmark?: PathTraceBenchmarkResult }> {
  if (!Number.isInteger(maxSamplesPerDispatch) || maxSamplesPerDispatch < 1) {
    throw new Error(`maxSamplesPerDispatch must be a positive integer; got ${maxSamplesPerDispatch}`);
  }
  const sink = (d: { level: string; message: string; detail?: unknown }): void => {
    if (d.level === 'warning' || d.level === 'error') {
      line(`diag: ${d.message}`);
      const stack = (d.detail as { stack?: string } | undefined)?.stack;
      if (stack) for (const l of stack.split('\n').slice(0, 6)) if (l.trim()) line(`  at ${l.trim()}`);
    }
  };

  const { scene,lights,cameras,envAsset,resources,imageProvider,surfaceFor,compiled } =
    preparedScene ?? await loadRenderScene(entry,line,sink,phase,materialOverride);
  if (envAsset) line(`diag env ${envAsset.image.width}x${envAsset.image.height} intensity=${envAsset.intensity.toFixed(3)} (dome)`);
  if (compiled && dispScaleOverride !== undefined) throw new Error('Compiled geometry cannot override displacement scale; load the source USD.');
  if (compiled && benchmarkOptions?.cacheMode && benchmarkOptions.cacheMode !== 'use') {
    throw new Error('Compiled scenes use their embedded BVH; source geometry cache options are unavailable.');
  }

  const frameCamera = resolveFrameCamera(cameras, line, exposureOverride, camBackOverride, res / height);
  const exposure = frameCamera.exposure;
  // Upload the dome texture + luminance CDF up front so the frame environment config
  // can carry the CDF dimensions/sum used by the tracer's importance sampling.
  const envGpu = envAsset ? uploadEnvTexture(device, envAsset,compiled?.environmentCdf) : undefined;
  const environment = compiled ? {
    ...compiled.pathTrace.environment,
    ...(envGpu ? { envResX:envGpu.cdfStats.width,envResY:envGpu.cdfStats.height,envTotalSum:envGpu.cdfStats.totalSum } : {}),
    ...(skyPowerOverride !== undefined ? { intensity:skyPowerOverride } : {}),
    ...(skyColorOverride ? { tint:skyColorOverride } : {}),
  } : envFrameConfig(envAsset,envGpu?.cdfStats,skyPowerOverride,skyColorOverride,pathTraceSettings(scene).converted);
  const { scene: ptScene, cache: sceneBufferCache } = compiled
    ? compiledPathTraceInput(compiled,{ frameCamera,environment })
    : await buildFileCachedPathTraceScene(resources, {
    lights,
    surfaceFor,
    frameCamera,
    environment,
    settings: pathTraceSettings(scene),
    ...(dispScaleOverride !== undefined ? { displacementScale: dispScaleOverride } : {}),
  }, benchmarkOptions?.cacheMode ?? 'use');
  if (maxDepthOverride !== undefined) {
    if (!Number.isInteger(maxDepthOverride) || maxDepthOverride < 1 || maxDepthOverride > 64) {
      throw new Error('maxDepth must be an integer from 1 to 64');
    }
    ptScene.settings = { ...pathTraceSettings(scene), ...ptScene.settings, maxDepth: maxDepthOverride };
  }
  for (const diagnostic of sceneBufferCache.diagnostics) line(`diag file-cache: ${diagnostic}`);
  line(`diag file-cache ${sceneBufferCache.status} key=${sceneBufferCache.key} bytes=${sceneBufferCache.bytes}`);
  ptScene.environment.textureRadianceScale = envGpu?.radianceScale ?? 1;
  phase(compiled ? 'environmentUpload' : 'bvhAndEnvironmentUpload');
  line(`${resources.instances.length} instance(s), ${samples} spp`);
  line(
    `diag tris=${ptScene.triangleCount} mats=${ptScene.materialCount} ` +
      `bounds min=[${ptScene.bounds.min.map((x) => x.toFixed(2)).join(',')}] max=[${ptScene.bounds.max.map((x) => x.toFixed(2)).join(',')}] ` +
      `eye=[${ptScene.camera.eye.map((x) => x.toFixed(2)).join(',')}]`,
  );
  line(
    `diag light dir=[${ptScene.light.direction.map((x) => x.toFixed(2)).join(',')}] ` +
      `col=[${ptScene.light.color.map((x) => x.toFixed(2)).join(',')}] int=${ptScene.light.intensity} ` +
      `env=[${ptScene.environment.radiance.map((x) => x.toFixed(2)).join(',')}]`,
  );

  // Build the megakernel dispatch from the resolved variant sources and the device
  // bindings plan (T057m2); textures are decoded by the shared image provider.
  const sourceDispatch = compiled?.dispatch ?? buildMaterialDispatch(ptScene.variantSources);
  const sourceBindings = await buildPtDeviceBindings(sourceDispatch, ptScene, imageProvider, { sink });
  const { dispatch, bindings } = packPtTextureArrays(sourceDispatch, sourceBindings, device.limits.maxTextureArrayLayers);
  const opaque = pathTraceOpaqueScene(dispatch, ptScene.materials);
  line(`diag transport depth=${ptScene.settings?.maxDepth ?? 64} rr=${ptScene.settings?.rouletteDepth ?? 3} analyticLights=${ptScene.analyticLightCount ?? 0} opaqueShadows=${opaque}`);
  phase(compiled ? 'materialBindingsAndTextures' : 'materialDispatchAndTextures');
  const fireflyClamp = Number.isFinite(fireflyOverride) ? (fireflyOverride as number) : 0;
  const sky = ptScene.environment;
  const skyDiag =
    sky.hasTexture && skyColorOverride ? ` sky-color=[${(sky.tint ?? [1, 1, 1]).map((x) => x.toFixed(2)).join(',')}]` : '';
  const skyPowerDiag = sky.hasTexture && skyPowerOverride !== undefined ? ` sky-power=${sky.intensity}` : '';
  line(
    `diag variants=${dispatch.variants.length} textures=${sourceBindings.textures.length}->${bindings.textures.length}` +
      ` materialBytes=${new TextEncoder().encode(dispatch.dispatcherWgsl + dispatch.opacityDispatcherWgsl).byteLength} exposure=${exposure}` +
      (fireflyClamp > 0 ? ` firefly=${fireflyClamp}` : '') +
      skyPowerDiag +
      skyDiag,
  );

  // Compute path tracer on the packed scene buffers, progressive accumulation.
  const backend = new PathTraceBackend(device, { dispatch,volumeGrid:ptScene.volumeData !== undefined, ...(envAsset ? { environment: true } : {}) });
  const maxLobes = Math.max(
    ...dispatch.variants.map(variant => variant.lobeCount),
    maxRecordLobes(ptScene.materials, new Set(dispatch.variants.map(variant => variant.index))),
  );
  const shaderCode = pathTraceComputeWgsl({
    dispatch, environment: envAsset !== undefined, maxLobes,volumeGrid:ptScene.volumeData !== undefined,
    closureDispatch: pathTraceClosureDispatch(dispatch, ptScene.materials),
    opaque,
    analyticLights: ptScene.analyticLights !== undefined,
    pruneUnusedFunctions: true,
  });
  line(`diag shader bytes=${new TextEncoder().encode(shaderCode).byteLength} functions=${[...shaderCode.matchAll(/\bfn\s+/g)].length}`);
  const moduleStarted = performance.now();
  const module = device.createShaderModule({ code: shaderCode });
  if (!checkedPathTraceModules.has(module) && typeof module.getCompilationInfo === 'function') {
    const info = await module.getCompilationInfo();
    for (const m of info.messages) {
      if (m.type === 'error' || m.type === 'warning') {
        line(`diag wgsl ${m.type} L${m.lineNum}:${m.linePos} ${m.message}`);
      }
    }
    line(`diag wgsl messages=${info.messages.length}`);
    const errors = info.messages.filter(message => message.type === 'error');
    if (errors.length) throw new Error(`Path-tracing WGSL: ${errors.map(message => message.message).join('; ')}`);
    checkedPathTraceModules.add(module);
  }
  line(`diag shader validation ${(performance.now() - moduleStarted).toFixed(1)} ms`);
  const pipelineStarted = performance.now();
  const { pipeline } = await backend.createPipelineAsync(module);
  line(`diag pipeline creation ${(performance.now() - pipelineStarted).toFixed(1)} ms`);
  phase('pipelineCompilation');
  const storage = (data: Float32Array | Uint32Array | Int32Array): GPUBuffer => {
    assertSceneStorageSize(device, data.byteLength);
    const buf = device.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(buf, 0, data);
    return buf;
  };
  // Zero-length scene streams (no UVs / tangents) would create an invalid empty
  // buffer, so substitute a single-element array of the matching type.
  const storageData = (data: Float32Array | Uint32Array): GPUBuffer =>
    storage(data.byteLength > 0 ? data : data instanceof Uint32Array ? new Uint32Array(1) : new Float32Array(1));

  const accumBytes = res * height * 16;
  const accumBuffer = device.createBuffer({
    size: accumBytes,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
  });
  device.queue.writeBuffer(accumBuffer, 0, new Float32Array(res * height * 4));
  const tileUniforms = Array.from({ length: pathTraceTileCount(res, height) }, () =>
    device.createBuffer({ size: PT_UNIFORM_SIZE, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }),
  );

  // group-0: the per-frame uniform and accumulation buffers are data-less in the
  // plan (harness-sized), every other slot carries packed scene storage data.
  // Submit each tile separately to stay within the GPU watchdog budget; the CPU
  // only fences batches of samples, not individual tiles.
  let triangleBuffer: GPUBuffer | undefined;
  let triangleUvBuffer: GPUBuffer | undefined;
  let uniformBinding: number | undefined;
  const group0Entries: GPUBindGroupEntry[] = bindings.group0.map((slot) => {
    if (slot.role === 'uniform') {
      uniformBinding = slot.binding;
      return { binding: slot.binding, resource: { buffer: tileUniforms[0]! } };
    }
    if (slot.role === 'accum') return { binding: slot.binding, resource: { buffer: accumBuffer } };
    if (slot.role === 'mxUniforms') {
      const data = packParameterUniforms(dispatch.uniforms,field => {
        const index = /^m(\d+)_/.exec(field.field)?.[1];
        const key = index === undefined ? undefined : ptScene.materialKeys[Number(index)];
        const parameter = key ? resources.materials.get(key)?.parameters?.find(parameter => parameter.uniform === field.name) : undefined;
        if (!parameter) throw new Error(`Missing path-tracing parameter: ${field.field}`);
        return parameter.value;
      });
      const mx = device.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(mx,0,data);
      return { binding: slot.binding, resource: { buffer: mx } };
    }
    const uploadStarted = performance.now();
    if (slot.role === 'nodes' && slot.data && slot.data.byteLength >
        Math.min(device.limits.maxStorageBufferBindingSize, device.limits.maxBufferSize)) {
      throw new Error('Path-tracing BVH exceeds the GPU storage buffer limit.');
    }
    const buf = storageData(slot.data ?? new Float32Array(1));
    // CPU allocation/enqueue only; GPU execution remains separately timestamped.
    if (['nodes', 'triangles', 'triangleOrder', 'triangleUv', 'triangleTangent'].includes(slot.role)) {
      sceneBufferCache.timings.upload = (sceneBufferCache.timings.upload ?? 0) + performance.now() - uploadStarted;
    }
    if (slot.role === 'triangles') triangleBuffer = buf;
    if (slot.role === 'triangleUv') triangleUvBuffer = buf;
    return { binding: slot.binding, resource: { buffer: buf } };
  });
  if (uniformBinding === undefined) throw new Error('Path-tracing bind group has no frame uniform binding');
  const group0s = tileUniforms.map((tileUniform) =>
    device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: group0Entries.map((entry) =>
        entry.binding === uniformBinding ? { ...entry, resource: { buffer: tileUniform } } : entry,
      ),
    }),
  );

  // group-1 textures + group-2 samplers (only bound when a material samples any).
  const textureViews = new Map<number, GPUTextureView>();
  for (const tex of bindings.textures) {
    const image = bindings.images[tex.imageIndex];
    const gpuTex = tex.arrayImages
      ? uploadMaterialImageArray(device, tex.arrayImages.map(index => bindings.images[index]), tex.format, tex.textureKind === 'index-array', tex.colorSpace, tex.udimLayerOffsets)
      : uploadMaterialImage(device, image, tex.format, tex.textureKind, tex.colorSpace, tex.udimLayerOffsets?.[0]);
    textureViews.set(tex.binding, gpuTex.createView(tex.arrayImages || tex.textureKind === 'udim' ? { dimension: '2d-array' } : {}));
  }
  const group1 =
    bindings.textures.length > 0
      ? device.createBindGroup({
          layout: pipeline.getBindGroupLayout(1),
          entries: bindings.textures.map((tex) => ({ binding: tex.binding, resource: textureViews.get(tex.binding)! })),
        })
      : undefined;
  const group2 =
    bindings.samplers.length > 0
      ? device.createBindGroup({
          layout: pipeline.getBindGroupLayout(2),
          entries: bindings.samplers.map((s) => ({
            binding: s.binding,
            resource: device.createSampler({
              addressModeU: s.descriptor.addressModeU,
              addressModeV: s.descriptor.addressModeV,
              magFilter: s.descriptor.magFilter,
              minFilter: s.descriptor.minFilter,
            }),
          })),
        })
      : undefined;
  const ptEnvGroup =
    envAsset && envGpu
      ? device.createBindGroup({
          layout: pipeline.getBindGroupLayout(3),
          entries: [
            { binding: 0, resource: envGpu.view },
            { binding: 1, resource: envGpu.sampler },
            { binding: 2, resource: { buffer: envGpu.cdfBuffer } },
          ],
        })
      : undefined;
  // GPU height-map displacement pre-pass (runs once, before accumulation): a
  // compute shader rewrites the packed vertex buffer in place -- each triangle
  // vertex is pushed along its shading normal by (height - midpoint) * scale,
  // sampled from the displacement map at the vertex UV, then the flat geometric
  // normal is recomputed from the displaced positions. The BVH node bounds were
  // already inflated by the max offset in scene-buffers so traversal stays valid
  // without a GPU BVH rebuild. Shared vertices duplicated across soup triangles
  // carry identical UV+normal, so they displace identically -> no cracks.
  if (!compiled && ptScene.displacement && triangleBuffer && triangleUvBuffer) {
    const map = await imageProvider.decode(ptScene.displacement.mapFile);
    if (!map) {
      line(`diag displacement map introuvable: ${ptScene.displacement.mapFile}`);
    } else {
      const dispTex = device.createTexture({
        size: [map.width, map.height],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      device.queue.writeTexture(
        { texture: dispTex },
        map.data,
        { bytesPerRow: map.width * 4, rowsPerImage: map.height },
        [map.width, map.height, 1],
      );
      const dispSampler = device.createSampler({
        addressModeU: 'repeat',
        addressModeV: 'repeat',
        magFilter: 'linear',
        minFilter: 'linear',
      });
      const scaleBuffer = storage(ptScene.displacement.scale);
      const dispInfo = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(dispInfo, 0, new Uint32Array([ptScene.triangleCount, 0, 0, 0]));
      device.queue.writeBuffer(dispInfo, 4, new Float32Array([ptScene.displacement.midpoint]));
      const dispModule = device.createShaderModule({ code: pathTraceDisplacementWgsl() });
      const dispPipeline = device.createComputePipeline({
        layout: 'auto',
        compute: { module: dispModule, entryPoint: 'main' },
      });
      const dispGroup = device.createBindGroup({
        layout: dispPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: triangleBuffer } },
          { binding: 1, resource: { buffer: triangleUvBuffer } },
          { binding: 2, resource: { buffer: scaleBuffer } },
          { binding: 3, resource: { buffer: dispInfo } },
          { binding: 4, resource: dispTex.createView() },
          { binding: 5, resource: dispSampler },
        ],
      });
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(dispPipeline);
      pass.setBindGroup(0, dispGroup);
      pass.dispatchWorkgroups(Math.ceil(ptScene.triangleCount / 64), 1, 1);
      pass.end();
      device.queue.submit([encoder.finish()]);
      await device.queue.onSubmittedWorkDone();
      line(`diag displacement ${map.width}x${map.height} tris=${ptScene.triangleCount} map=${ptScene.displacement.mapFile}`);
    }
  }

  phase('gpuResources');
  const queryCount = Math.ceil(samples / maxSamplesPerDispatch) * pathTraceTileCount(res, height) * 2;
  const timestampStatus = !device.features.has('timestamp-query') ? 'unsupported'
    : queryCount > 8192 ? 'budget-exceeded' : 'available';
  const timestampSupported = timestampStatus === 'available';
  if (benchmarkOptions && timestampStatus === 'budget-exceeded') {
    line('diag benchmark timestamp budget exceeded; HDR remains enabled, GPU time unavailable');
  }
  const trace = async (): Promise<{ renderMs: number; gpuMs: number | null; mean: Float32Array<ArrayBuffer> }> => {
    backend.resetAccumulation();
    device.queue.writeBuffer(accumBuffer, 0, new Float32Array(res * height * 4));
    // WebGPU limits each query set to 4096 entries; high-spp references need more.
    const queriesPerSet = 4096;
    const querySets = benchmarkOptions && timestampSupported
      ? Array.from({ length: Math.ceil(queryCount / queriesPerSet) }, (_, index) =>
        device.createQuerySet({ type: 'timestamp', count: Math.min(queriesPerSet, queryCount - index * queriesPerSet) })) : [];
    try {
      let queryIndex = 0;
      if (benchmarkOptions && timestampStatus === 'unsupported') line('diag benchmark timestamp-query unsupported; GPU time unavailable');
      const renderStart = performance.now();
      device.pushErrorScope('validation');
      const batch = 8;
      try {
        for (let firstSample = 0, f = 0; firstSample < samples; firstSample += maxSamplesPerDispatch, f++) {
          const frameSamples = Math.min(maxSamplesPerDispatch, samples - firstSample);
          // Keep the viewer's tiles to respect the mobile GPU watchdog.
          let tileIndex = 0;
          while (backend.frameIndex === f) {
            const { tile, frameIndex } = backend.advanceTile(res, height);
            if (tile.width === 0 || tile.height === 0) { continue; }
            const [wgX, wgY] = backend.workgroupCount(tile.width, tile.height);
            const tileUniform = tileUniforms[tileIndex];
            const group0 = group0s[tileIndex];
            if (!tileUniform || !group0) throw new Error(`Missing path-tracing resources for tile ${tileIndex}`);
            device.queue.writeBuffer(tileUniform, 0, buildPathTraceUniform(
              ptScene, frameIndex, frameSamples, res, height, fireflyClamp, tile,
            ));
            const encoder = device.createCommandEncoder();
            const queries = querySets[Math.floor(queryIndex / queriesPerSet)];
            const localQueryIndex = queryIndex % queriesPerSet;
            const compute = encoder.beginComputePass(queries ? {
              timestampWrites: { querySet: queries, beginningOfPassWriteIndex: localQueryIndex, endOfPassWriteIndex: localQueryIndex + 1 },
            } : {});
            if (queries) queryIndex += 2;
            compute.setPipeline(pipeline);
            compute.setBindGroup(0, group0);
            if (group1) compute.setBindGroup(1, group1);
            if (group2) compute.setBindGroup(2, group2);
            if (ptEnvGroup) compute.setBindGroup(3, ptEnvGroup);
            compute.dispatchWorkgroups(wgX, wgY, 1);
            compute.end();
            device.queue.submit([encoder.finish()]);
            tileIndex++;
          }
          const completedSamples = firstSample + frameSamples;
          if ((f + 1) % batch === 0 || completedSamples === samples) {
            await device.queue.onSubmittedWorkDone();
            line(`diag pt samples ${completedSamples}/${samples} @ ${(performance.now() - renderStart).toFixed(0)} ms`);
          }
        }
      } finally {
        const frameError = await device.popErrorScope();
        if (frameError) throw new Error(`Path-tracing dispatch validation error: ${frameError.message}`);
      }
      const renderMs = performance.now() - renderStart;
      phase('render');

      let gpuMs: number | null = null;
      if (querySets.length) {
        const bytes = queryIndex * 8;
        const resolved = device.createBuffer({ size: bytes, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
        const timestamps = device.createBuffer({ size: bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
        try {
          const encoder = device.createCommandEncoder();
          for (let index = 0; index < querySets.length; index++) {
            const offset = index * queriesPerSet;
            const used = Math.min(queriesPerSet, queryIndex - offset);
            if (used > 0) encoder.resolveQuerySet(querySets[index]!, 0, used, resolved, offset * 8);
          }
          encoder.copyBufferToBuffer(resolved, 0, timestamps, 0, bytes);
          device.queue.submit([encoder.finish()]);
          await timestamps.mapAsync(GPUMapMode.READ);
          const values = new BigUint64Array(timestamps.getMappedRange());
          let nanoseconds = 0n;
          for (let i = 0; i < values.length; i += 2) {
            if (values[i + 1]! < values[i]!) throw new Error('GPU timestamps are not monotonic.');
            nanoseconds += values[i + 1]! - values[i]!;
          }
          gpuMs = Number(nanoseconds) / 1e6;
          if (gpuMs <= 0) throw new Error('GPU timestamp measurement is empty.');
        } finally {
          timestamps.destroy();
          resolved.destroy();
        }
      }

      const readback = device.createBuffer({ size: accumBytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      try {
        const copy = device.createCommandEncoder();
        copy.copyBufferToBuffer(accumBuffer, 0, readback, 0, accumBytes);
        device.queue.submit([copy.finish()]);
        await readback.mapAsync(GPUMapMode.READ);
        return { renderMs, gpuMs, mean: new Float32Array(readback.getMappedRange()).slice() };
      } finally {
        readback.destroy();
      }
    } finally {
      querySets.forEach(queries => queries.destroy());
    }
  };
  const { renderMs, gpuMs, mean } = await trace();
  let nonFinite = 0;
  const nonFinitePixels: string[] = [];
  for (let p = 0; p < res * height; p++) {
    let bad = false;
    for (let c = 0; c < 3; c++) if (!Number.isFinite(mean[p * 4 + c])) { nonFinite++; bad = true; }
    if (bad && nonFinitePixels.length < 8) {
      nonFinitePixels.push(`(${p % res},${Math.floor(p / res)})=[${[0, 1, 2].map(c => mean[p * 4 + c]).join(',')}]`);
    }
  }
  line(`diag accum nonfinite=${nonFinite}${nonFinitePixels.length ? ` at ${nonFinitePixels.join(' ')}` : ''}`);
  if (nonFinite > 0) {
    throw new Error(`Pathtracing accumulation contains ${nonFinite} non-finite RGB components`);
  }
  let benchmark: PathTraceBenchmarkResult | undefined;
  if (benchmarkOptions) {
    for (let p = 0; p < res * height; p++) {
      if (mean[p * 4 + 3] !== samples) throw new Error(`Invalid sample count at pixel ${p}: ${mean[p * 4 + 3]} != ${samples}`);
    }
    const bytes = new Uint8Array(mean.buffer, mean.byteOffset, mean.byteLength);
    let binary = '';
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    benchmark = { gpuMs, timestampStatus,
      hdrBase64: btoa(binary), workgroupSize: [PT_WORKGROUP_SIZE, PT_WORKGROUP_SIZE], sceneBufferCache,
      sceneMetadata: { triangleCount: ptScene.triangleCount, nodeCount: ptScene.nodeCount,
        materialCount: ptScene.materialCount, maxDepth: ptScene.settings?.maxDepth ?? 64, opaque,
        nodeBytes: ptScene.nodes.byteLength },
      counters: { pixels: res * height, samplesPerPixel: samples, totalSamples: res * height * samples } };
  }
  const rgba = new Uint8ClampedArray(res * height * 4);
  for (let p = 0; p < res * height; p++) {
    const o = p * 4;
    const color = resolvePixel([[mean[o]!, mean[o + 1]!, mean[o + 2]!]], { exposureEv: exposure }).color;
    rgba[o] = Math.round(color[0] * 255);
    rgba[o + 1] = Math.round(color[1] * 255);
    rgba[o + 2] = Math.round(color[2] * 255);
    rgba[o + 3] = 255;
  }
  {
    let accMax = 0;
    let accSum = 0;
    let nan = 0;
    for (let i = 0; i < res * height * 4; i++) {
      const v = mean[i]!;
      if (Number.isNaN(v)) nan++;
      else {
        if (v > accMax) accMax = v;
        accSum += v;
      }
    }
    let outMax = 0;
    let outNonZero = 0;
    for (let p = 0; p < res * height; p++) {
      const o = p * 4;
      const m = Math.max(rgba[o]!, rgba[o + 1]!, rgba[o + 2]!);
      if (m > outMax) outMax = m;
      if (m > 0) outNonZero++;
    }
    line(`diag accum max=${accMax.toFixed(3)} mean=${(accSum / (res * height * 4)).toFixed(4)} nan=${nan} outMax=${outMax} lit=${outNonZero}/${res * height}`);
  }
  phase('readbackAndTonemap');
  return { rgba, renderMs, ...(benchmark ? { benchmark } : {}) };
}

export async function bootstrapUsdImage(
  entry = '/scenes/test_material_disney_gold/test_material_disney_gold.usda',
  res = 256,
  samples = 192,
  backend: 'raster' | 'pathtracing' = 'pathtracing',
  materialOverride?: string,
  exposure?: number,
  firefly?: number,
  skyPower?: number,
  skyColor?: Vec3,
  camBack?: number,
  dispScale?: number,
  tracedShadows?: boolean,
  lightDir?: Vec3,
  maxSamplesPerDispatch = 1,
  benchmarkOptions?: PathTraceBenchmarkOptions,
  maxDepth?: number,
  parameterMode: 'literal' | 'uniform' = 'literal',
  height = res,
): Promise<UsdSceneImage | null> {
  if (!Number.isSafeInteger(res) || res < 1 || !Number.isSafeInteger(height) || height < 1) {
    throw new Error('Image dimensions must be positive integers');
  }
  if (backend === 'raster' && height !== res) throw new Error('Rectangular captures require path tracing');
  const started = performance.now();
  let phaseStarted = started;
  const timings: Record<string, number> = {};
  const root = typeof document !== 'undefined' ? document.getElementById('log') ?? document.body : undefined;
  const line = (msg: string): void => {
    if (!root) return;
    const p = document.createElement('p');
    p.textContent = msg;
    root.appendChild(p);
  };
  const phase = (name: string): void => {
    const now = performance.now();
    timings[name] = now - phaseStarted;
    phaseStarted = now;
    line(`timing ${name}: ${timings[name]!.toFixed(1)} ms`);
  };
  const fail = (): null => {
    (globalThis as { __MX_IMAGE__?: UsdSceneImage | null }).__MX_IMAGE__ = null;
    return null;
  };

  const state = globalThis as {
    __MX_IMAGE__?: UsdSceneImage | null;
    __MX_SKIPPED__?: { entry: string; backend: string; materialOverride: string | undefined; reason: string };
  };
  delete state.__MX_IMAGE__;
  delete state.__MX_SKIPPED__;
  const loaded = await loadRenderScene(entry, line, diagnostic => {
    if (diagnostic.level === 'warning' || diagnostic.level === 'error') line(`diag: ${diagnostic.message}`);
  }, phase, materialOverride, parameterMode);
  const hasGeometry = loaded.resources.instances.some(instance =>
    instance.hasGeometry && (loaded.resources.geometries.get(instance.prototypeId)?.triangleCount ?? 0) > 0);
  if (!hasGeometry) {
    const reason = 'Scene has no drawable geometry';
    line(`skipped: ${reason} (${entry})`);
    state.__MX_SKIPPED__ = { entry, backend, materialOverride, reason };
    loaded.documents?.delete();
    return null;
  }

  if (typeof navigator === 'undefined' || !navigator.gpu) {
    line('WebGPU indisponible sur cet appareil.');
    loaded.documents?.delete();
    return fail();
  }
  sessionLine = line;
  if (!renderSession) {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) {
      line('Aucun adaptateur WebGPU.');
      loaded.documents?.delete();
      return fail();
    }
    const descriptor = sceneDeviceDescriptor(adapter);
    if (adapter.features.has('timestamp-query')) descriptor.requiredFeatures = ['timestamp-query'];
    const device = await adapter.requestDevice(descriptor);
    renderSession = { adapter, device, memory: trackGpuMemory(device), cache: cacheGpuPipelines(device) };
    const currentSession = renderSession;
    device.lost.then(info => {
      if (renderSession === currentSession) renderSession = undefined;
      sessionLine(`diag device lost: ${info.reason} ${info.message}`);
    });
    device.onuncapturederror = event => sessionLine(`diag uncaptured error: ${event.error.message}`);
  }
  const { adapter, device, memory: gpuMemory, cache } = renderSession;
  await device.queue.onSubmittedWorkDone();
  clearFallbackEnvironment(device);
  gpuMemory.reset();
  const cacheBefore = cache();
  phase('deviceInitialization');

  let rgba: Uint8ClampedArray;
  let renderMs: number;
  let benchmark: PathTraceBenchmarkResult | undefined;
  if (materialOverride) line(`OpenPBRMaterial override: ${materialOverride}`);
  if (backend === 'raster') {
    line(`Rendu raster GPU de ${entry} (${res}x${res})...`);
    ({ rgba, renderMs } = await renderUsdRasterOnDevice(device, entry, res, line, materialOverride, exposure, camBack, dispScale, tracedShadows, lightDir, phase, loaded));
  } else {
    line(`Rendu path-trace GPU de ${entry} (${res}x${height}, ${samples} spp)...`);
    ({ rgba, renderMs, benchmark } = await renderUsdOnDevice(device, entry, res, height, samples, line, materialOverride, exposure, firefly, skyPower, skyColor, camBack, dispScale, phase, maxSamplesPerDispatch, benchmarkOptions, loaded, maxDepth));
  }

  const canvas = document.createElement('canvas');
  canvas.width = res;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    line('Canvas 2D indisponible.');
    return fail();
  }
  ctx.putImageData(new ImageData(rgba as Uint8ClampedArray<ArrayBuffer>, res, height), 0, 0);
  const dataUrl = canvas.toDataURL('image/png');

  const img = document.createElement('img');
  img.src = dataUrl;
  img.width = Math.min(512, res * 2);
  if (root) root.appendChild(img);

  const info = adapter.info;
  const effectiveSamples = backend === 'raster' ? 1 : samples;
  let lumaSum = 0;
  let lit = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const luma = 0.2126 * rgba[i]! + 0.7152 * rgba[i + 1]! + 0.0722 * rgba[i + 2]!;
    lumaSum += luma;
    if (luma > 2) lit++;
  }
  const pixels = Math.max(1, rgba.length / 4);
  const stats = { meanLuma: lumaSum / pixels, litFraction: lit / pixels };
  phase('pngAndStatistics');
  timings.total = performance.now() - started;
  timings.pageLoadAndModules = completedCases === 0 ? started : 0;
  line(`timing total: ${timings.total.toFixed(1)} ms (page/modules: ${timings.pageLoadAndModules.toFixed(1)} ms)`);
  const image: UsdSceneImage = {
    entry, width: res, height, samples: effectiveSamples, dataUrl, backend, renderMs, stats, timings,
    adapter: { vendor: info.vendor, architecture: info.architecture, device: info.device, description: info.description },
    userAgent: navigator.userAgent,
    ...(benchmark ? { benchmark } : {}),
    memory: { gpu: gpuMemory() },
    sessionCache: { hits: cache().hits - cacheBefore.hits, misses: cache().misses - cacheBefore.misses },
    ...(materialOverride !== undefined ? { materialOverride } : {}),
  };
  (globalThis as { __MX_IMAGE__?: UsdSceneImage | null }).__MX_IMAGE__ = image;
  completedCases++;
  line(`${info?.vendor ?? 'gpu'} / ${info?.architecture ?? '?'} - ${backend} prete en ${renderMs.toFixed(0)} ms.`);
  return image;
}
