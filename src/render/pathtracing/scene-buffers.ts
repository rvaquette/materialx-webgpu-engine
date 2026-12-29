// Path-tracing scene buffers (plan section 9, P9, T052). Packs the device-neutral
// SceneResources (T050) into the flat storage buffers the compute path tracer
// consumes: a world-space BVH over every instance triangle, the triangles (world
// positions + interpolated normals + a material index), and the OpenPBR surface
// constants per material. Camera, dominant directional light and the constant
// environment are derived through the SAME buildSceneFrame used by the raster
// backend (src/render/raster/scene-frame.ts), so both backends render identical
// assets without reimport -- only the integrator changes. The packing is pure and
// Node-testable; createSceneSampler exposes the exact packed data as the reference
// integrator's SceneSampler (src/render/pathtracing/integrator.ts), so the CPU
// oracle traverses byte-for-byte what the WGSL compute shader reads. The GPUBuffer
// writes live in the browser bootstrap and the backend (compute.ts).

import { buildBvh, type Aabb, type Bvh } from '../../geometry/bvh.ts';
import { BVH_TRI_STRIDE } from './bvh-wgsl.ts';
import { packBvhNodes } from './bvh-pack.ts';
import { openPathTraceBvhCache, pathTraceBvhCacheKey, type PathTraceBvhCache } from '../../geometry/cache.ts';
import { preparedGeometryMemory, sceneBufferCacheKey } from './scene-buffer-cache.ts';
import { inverse4, transformDirection, transformPoint, type Mat4, type Vec3 } from '../../scene/transforms.ts';
import type { SceneResources } from '../scene-resources.ts';
import type { VolumeMedium } from '../../compiler/volume-ir.ts';
import {
  bakeVolumeGrid, bakeVolumeGridGpu, sampleVolumeGrid, sampleVolumeEmitter, volumeTransmittance,
  VOLUME_FIELD_GRID_SIZE, VOLUME_GPU_GRID_SIZE, VOLUME_VOXEL_FLOATS, type BakedVolumeGrid, type VolumeField,
} from '../volume-field.ts';
import {
  buildSceneFrame,
  NEUTRAL_SURFACE,
  type BuildSceneFrameOptions,
  type FrameEnvironment,
  type FrameLight,
  type RasterSurface,
} from '../raster/scene-frame.ts';
import { burleyInterfaceTransmission, evalWorld, layeredSurfaceBsdf, sampleWorld, spatialBaseAttenuation } from './bsdf.ts';
import { absorbingMedium, type HomogeneousMedium } from './media.ts';
import { subsurfaceMedium, exponentialSubsurfaceMedium, sampleBurleySurface } from './subsurface.ts';
import {
  OBJECT_TO_WORLD_INPUT, WORLD_TO_OBJECT_INPUT, OBJECT_GEOMETRY_INPUTS, OBJECT_POSITION_INPUT,
  OBJECT_NORMAL_INPUT, OBJECT_TANGENT_INPUT, OBJECT_BITANGENT_INPUT,
  canonicalSurfaceToLayered, type LayeredClosure,
} from '../../compiler/ir.ts';
import { composeSurfaceLayered, prepareSurface, type PreparedSurface } from '../../compiler/surface-eval.ts';
import type { IrEvalVaryings } from '../../compiler/ir-eval.ts';
import { packLayeredMaterial, unpackLayeredMaterial, unpackMaterialMedium, isVolumeBoundary, PT_MATERIAL_RECORD_FLOATS } from './material-record.ts';
import type { PtVariantSource } from './material-variant.ts';
import { packAnalyticLights } from './analytic-lights.ts';
import type { PathTraceSettings } from './scene-settings.ts';
import type {
  BsdfSample,
  LightSample,
  Ray,
  Rng,
  SceneSampler,
  SurfaceHit,
} from './integrator.ts';
import { createPcg32 } from './integrator.ts';
import {
  IMPLICIT_PROXY_SENTINEL, IMPLICIT_RECORD_VEC4, MAX_IMPLICIT_INSTANCES, implicitFollowOffset, implicitProgram, implicitProgramKey,
  type ImplicitProgram, type ImplicitSurfaceSettings,
} from '../../scene/implicit.ts';
import { simulationLayout } from '../../scene/simulation.ts';

/** Floats per packed BVH node: min(3), left, max(3), right, start, count, pad, pad. */
export const PT_NODE_FLOATS = 12;
/** Scalar array packing: v0,v1,v2, n0,n1,n2 (18) + materialIndex; no struct padding. */
export const PT_TRIANGLE_FLOATS = BVH_TRI_STRIDE;
export const PT_OBJECT_VERTEX_FLOATS = 11;
/** Floats per packed material: the flat LayeredClosure record (T057b, megakernel-ready). */
export const PT_MATERIAL_FLOATS = PT_MATERIAL_RECORD_FLOATS;

export interface PathTraceCamera {
  viewProj: Mat4;
  /** Inverse view-projection for unprojecting pixel rays in the compute shader. */
  invViewProj: Mat4;
  /** Optional display-only panorama projection; transport keeps the geometry camera. */
  backgroundInvViewProj?: Mat4;
  eye: Vec3;
  exposure: number;
}

export interface PathTraceTransformRange {
  firstTriangle: number;
  triangleCount: number;
  materialIndex: number;
  instanceId: string;
  prototypeId?: string;
  model: Mat4;
}

export interface PathTraceObjectGeometry {
  indices: Uint32Array;
  positions: Float32Array;
  normals?: Float32Array;
  tangents?: Float32Array;
  tangentComponents?: number;
}

export interface PathTraceScene {
  volumeData?: Float32Array;
  /** Packed BVH nodes (PT_NODE_FLOATS each), world-space over all triangles. */
  nodes: Float32Array;
  nodeCount: number;
  /** Packed triangles in original soup order (PT_TRIANGLE_FLOATS each). */
  triangles: Float32Array;
  /** BVH leaf-order permutation of triangle ordinals (node start/count index this). */
  triangleOrder: Uint32Array;
  triangleCount: number;
  /** Instance matrices and their contiguous ranges in the original triangle soup. */
  transformRanges?: PathTraceTransformRange[];
  /** Shared original vertex streams for geometry read by coordinate transforms. */
  objectGeometry?: Map<string, PathTraceObjectGeometry>;
  /** Packed LayeredClosure records (PT_MATERIAL_FLOATS each, T057b). */
  materials: Float32Array;
  materialCount: number;
  /** Per-triangle UVs (6 floats: u0,v0,u1,v1,u2,v2) in triangle-soup order; 0 when unauthored. */
  triangleUv: Float32Array;
  /** Per-triangle world tangents (12 floats: t0,t1,t2 as vec4, w = handedness) in triangle-soup order;
   *  empty when no geometry authored a tangent stream (normalmap falls back, T057l). */
  triangleTangent: Float32Array;
  /** Dedup material keys in material-index order (lets callers map textures per material). */
  materialKeys: string[];
  /** Materials backed by a resolved surface graph, in material-index order (T057i1):
   *  the megakernel variant sources for buildMaterialDispatch. Constant-only
   *  materials are absent (they keep the packed record fallback). */
  variantSources: PtVariantSource[];
  camera: PathTraceCamera;
  light: FrameLight;
  environment: FrameEnvironment;
  bounds: Aabb;
  settings?: PathTraceSettings;
  analyticLights?: Float32Array;
  analyticLightCount?: number;
  /** GPU height-map displacement plan (T0xx): a single scalar map sampled along
   *  the shading normal, with a per-material scale (0 when the material has no
   *  displacement). BVH node bounds are already inflated by the max offset so a
   *  compute pre-pass can rewrite the vertex buffer without rebuilding the BVH. */
  displacement?: { mapFile: string; midpoint: number; scale: Float32Array };
  /** GPU implicit surfaces: their proxy triangles are tagged in `triangles` (IMPLICIT_PROXY_SENTINEL). */
  implicit?: PathTraceImplicits;
}

export interface PathTraceImplicits {
  /** Unique field sources; the compute shader is specialized on them. */
  programs: ImplicitProgram[];
  /** Proxy instances in proxy-index order (≤ MAX_IMPLICIT_INSTANCES); `range.model` follows dynamic moves. */
  instances: { program: number; settings: ImplicitSurfaceSettings; range: PathTraceTransformRange }[];
  /** Scene time in seconds read by every field. */
  time: number;
}

export type PreparedPathTraceGeometry = Pick<PathTraceScene,
  'nodes' | 'nodeCount' | 'triangles' | 'triangleOrder' | 'triangleCount' |
  'triangleUv' | 'triangleTangent' | 'bounds'>;

// --- small vec helpers -------------------------------------------------------

type V3 = [number, number, number];
const sub3 = (a: Vec3, b: Vec3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add3 = (a: Vec3, b: Vec3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const cross3 = (a: Vec3, b: Vec3): V3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const dot3 = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const scale3 = (a: Vec3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
function normalize3(v: Vec3): V3 {
  const len = Math.sqrt(dot3(v, v));
  return len > 0 ? [v[0] / len, v[1] / len, v[2] / len] : [v[0], v[1], v[2]];
}

type VolumeGridSource = {
  volume: NonNullable<ReturnType<NonNullable<SceneResources['volumes']>['get']>>;
  inverse: Mat4;
};

interface VolumeBakeDomain {
  bounds: Aabb;
  sources: VolumeGridSource[];
}

function collectVolumeBakeDomains(
  resources: SceneResources, options: BuildPathTraceSceneOptions,
  frame = buildSceneFrame(resources, options),
): Map<string, VolumeBakeDomain> {
  const domains = new Map<string, VolumeBakeDomain>();
  for (const draw of frame.draws) {
    if (!draw.materialKey || !resources.materials.get(draw.materialKey)?.volumeIr) continue;
    const geom = resources.geometries.get(draw.prototypeId);
    if (!geom) continue;
    const domain = domains.get(draw.materialKey) ?? {
      bounds: { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] },
      sources: [],
    };
    const volume = resources.volumes?.get(draw.prototypeId);
    if (volume) domain.sources.push({ volume, inverse: inverse4(draw.model) });
    for (let corner = 0; corner < 8; corner++) {
      const p = transformPoint(draw.model, [0, 1, 2].map(i =>
        (corner & (1 << i)) ? geom.bounds.max[i]! : geom.bounds.min[i]!) as V3);
      domain.bounds.min = [Math.min(domain.bounds.min[0], p[0]), Math.min(domain.bounds.min[1], p[1]), Math.min(domain.bounds.min[2], p[2])];
      domain.bounds.max = [Math.max(domain.bounds.max[0], p[0]), Math.max(domain.bounds.max[1], p[1]), Math.max(domain.bounds.max[2], p[2])];
    }
    domains.set(draw.materialKey, domain);
  }
  return domains;
}

/** Bake supported procedural volumes on the active device; unsupported fields stay on the CPU reference path. */
export async function bakePathTraceVolumeGridsGpu(
  device: GPUDevice, resources: SceneResources, options: BuildPathTraceSceneOptions = {},
): Promise<Map<string, BakedVolumeGrid>> {
  const grids = new Map<string, BakedVolumeGrid>();
  const domains = [...collectVolumeBakeDomains(resources, options)].filter(([materialKey, domain]) => {
    const material = resources.materials.get(materialKey);
    return material?.volumeIr && !material.volumeMedium && !domain.sources.length;
  });
  const size = volumeGridSizeFor(domains.length);
  const started = performance.now();
  for (const [materialKey, domain] of domains) {
    const material = resources.materials.get(materialKey)!;
    const grid = await bakeVolumeGridGpu(device, material.volumeIr!, domain.bounds, material.parameters ?? [], size);
    if (grid) grids.set(materialKey, grid);
  }
  performance.measure('pathtracing:volume-bake', { start: started, end: performance.now(), detail: { volumes: domains.length, size } });
  return grids;
}

/**
 * Largest GPU grid resolution whose voxels (and emission CDF) for `count` volumes fit the 2^24-float
 * volume atlas, so many procedural volumes share a coarser grid instead of falling back to the CPU bake.
 */
export function volumeGridSizeFor(count: number): number {
  const fits = (size: number): boolean => count * size ** 3 * (VOLUME_VOXEL_FLOATS + 1) <= 2 ** 24;
  return [VOLUME_GPU_GRID_SIZE, 56, 48, 40, 32, 24].find(fits) ?? 16;
}

// --- packing -----------------------------------------------------------------

function materialKeyOf(materialKey: string | undefined): string {
  return materialKey ?? '__neutral__';
}

/**
 * Build the path-tracing storage buffers from a scene's GPU resources. Reuses
 * buildSceneFrame so the camera, light, environment and per-material surfaces are
 * exactly those the raster backend uses on the same assets.
 */
export function buildPathTraceScene(
  resources: SceneResources,
  options: BuildPathTraceSceneOptions = {},
  cachedBvh?: Bvh,
  cachedPositions?: Float32Array,
  preparedGeometry?: PreparedPathTraceGeometry,
  volumeGridOverrides?: ReadonlyMap<string, BakedVolumeGrid>,
): PathTraceScene {
  const frame = buildSceneFrame(resources, options);

  // Dedup material surfaces in first-seen draw order.
  const materialIndex = new Map<string, number>();
  const surfaces: RasterSurface[] = [];
  const media: (VolumeMedium | undefined)[] = [];
  const volumeBoundaries: boolean[] = [];
  const volumeDomains = collectVolumeBakeDomains(resources, options, frame);
  const materialKeys: string[] = [];
  const variantSources: PtVariantSource[] = [];
  const displaceScales: number[] = [];
  let displaceMapFile: string | undefined;
  const indexFor = (key: string, surface: RasterSurface, materialKey: string | undefined): number => {
    const existing = materialIndex.get(key);
    if (existing !== undefined) return existing;
    const idx = surfaces.length;
    materialIndex.set(key, idx);
    surfaces.push(surface);
    materialKeys.push(key);
    // Classify: a material whose compiled resource exposes a resolved surface
    // graph becomes a megakernel variant source (T057i1); constant-only or
    // neutral materials keep the packed constant record.
    const material = materialKey !== undefined ? resources.materials.get(materialKey) : undefined;
    media.push(material?.volumeMedium);
    volumeBoundaries.push(material?.volumeBoundary ?? false);
    if (material?.surfaceGraph && material.resolvedSurface) {
      variantSources.push({ materialIndex: idx, graph: material.surfaceGraph, surface: material.resolvedSurface });
    }
    const disp = material?.displacement;
    displaceScales.push(disp ? disp.scale : 0);
    if (disp && displaceMapFile === undefined) displaceMapFile = disp.file;
    return idx;
  };

  // World-space triangle soup: positions (9 floats/tri) and the packed triangle
  // records (positions + normals + material index) in matching original order.
  const soup: number[] = [];
  const triFloats: number[] = [];
  const uvFloats: number[] = [];
  const tanFloats: number[] = [];
  const transformRanges: PathTraceTransformRange[] = [];
  let triCount = 0;
  let rangeTriangleCount = 0;
  let hasTangents = false;

  for (const draw of frame.draws) {
    if (isLightProxy(resources, draw.instanceId, options)) continue;
    const geom = resources.geometries.get(draw.prototypeId);
    if (!geom) continue;
    const position = geom.streams.find((s) => s.name === 'position');
    if (!position) continue;
    const normal = geom.streams.find((s) => s.name === 'normal');
    const uv = geom.streams.find((s) => s.name === 'uv');
    const tangent = geom.streams.find((s) => s.name === 'tangent');
    if (tangent && !hasTangents) {
      if (!preparedGeometry) {
        for (let offset = 0; offset < triCount * PT_TAN_STRIDE; offset++) tanFloats[offset] = 0;
      }
      hasTangents = true;
    }
    const matIdx = indexFor(materialKeyOf(draw.materialKey), draw.surface, draw.materialKey);
    const count = Math.floor(geom.indices.length / 3);
    if (count > 0) {
      transformRanges.push({ firstTriangle: rangeTriangleCount, triangleCount: count,
        materialIndex: matIdx, instanceId: draw.instanceId, prototypeId: draw.prototypeId, model: draw.model });
      rangeTriangleCount += count;
    }
    // A file-cache hit still rebuilds live materials/frame, but never visits vertices.
    if (preparedGeometry) continue;
    const model = draw.model;
    const idx = geom.indices;
    for (let t = 0; t + 2 < idx.length; t += 3) {
      const ia = idx[t]!;
      const ib = idx[t + 1]!;
      const ic = idx[t + 2]!;
      const pa = cachedPositions
        ? readVec3(cachedPositions, triCount * 3)
        : transformPoint(model, readVec3(position.data, ia));
      const pb = cachedPositions
        ? readVec3(cachedPositions, triCount * 3 + 1)
        : transformPoint(model, readVec3(position.data, ib));
      const pc = cachedPositions
        ? readVec3(cachedPositions, triCount * 3 + 2)
        : transformPoint(model, readVec3(position.data, ic));
      let na: V3;
      let nb: V3;
      let nc: V3;
      if (normal) {
        na = normalize3(transformDirection(model, readVec3(normal.data, ia)));
        nb = normalize3(transformDirection(model, readVec3(normal.data, ib)));
        nc = normalize3(transformDirection(model, readVec3(normal.data, ic)));
      } else {
        const faceN = normalize3(cross3(sub3(pb, pa), sub3(pc, pa)));
        na = faceN;
        nb = faceN;
        nc = faceN;
      }
      if (!cachedPositions) soup.push(pa[0], pa[1], pa[2], pb[0], pb[1], pb[2], pc[0], pc[1], pc[2]);
      const base = triCount * PT_TRIANGLE_FLOATS;
      triFloats[base + 0] = pa[0]; triFloats[base + 1] = pa[1]; triFloats[base + 2] = pa[2];
      triFloats[base + 3] = pb[0]; triFloats[base + 4] = pb[1]; triFloats[base + 5] = pb[2];
      triFloats[base + 6] = pc[0]; triFloats[base + 7] = pc[1]; triFloats[base + 8] = pc[2];
      triFloats[base + 9] = na[0]; triFloats[base + 10] = na[1]; triFloats[base + 11] = na[2];
      triFloats[base + 12] = nb[0]; triFloats[base + 13] = nb[1]; triFloats[base + 14] = nb[2];
      triFloats[base + 15] = nc[0]; triFloats[base + 16] = nc[1]; triFloats[base + 17] = nc[2];
      triFloats[base + 18] = matIdx;
      const ub = triCount * 6;
      if (uv) {
        const ua = readVec2(uv.data, ia);
        const uvb = readVec2(uv.data, ib);
        const uc = readVec2(uv.data, ic);
        uvFloats[ub] = ua[0]; uvFloats[ub + 1] = ua[1];
        uvFloats[ub + 2] = uvb[0]; uvFloats[ub + 3] = uvb[1];
        uvFloats[ub + 4] = uc[0]; uvFloats[ub + 5] = uc[1];
      } else {
        for (let p = 0; p < 6; p++) uvFloats[ub + p] = 0;
      }
      const tb = triCount * PT_TAN_STRIDE;
      if (tangent) {
        const modelSign = dot3(cross3(
          [model[0]!, model[1]!, model[2]!], [model[4]!, model[5]!, model[6]!],
        ), [model[8]!, model[9]!, model[10]!]) < 0 ? -1 : 1;
        const ta = normalize3(transformDirection(model, readVec3Strided(tangent.data, ia, tangent.components)));
        const tbb = normalize3(transformDirection(model, readVec3Strided(tangent.data, ib, tangent.components)));
        const tc = normalize3(transformDirection(model, readVec3Strided(tangent.data, ic, tangent.components)));
        tanFloats[tb] = ta[0]; tanFloats[tb + 1] = ta[1]; tanFloats[tb + 2] = ta[2];
        tanFloats[tb + 4] = tbb[0]; tanFloats[tb + 5] = tbb[1]; tanFloats[tb + 6] = tbb[2];
        tanFloats[tb + 8] = tc[0]; tanFloats[tb + 9] = tc[1]; tanFloats[tb + 10] = tc[2];
        for (const [slot, vertex] of [ia, ib, ic].entries()) {
          tanFloats[tb + slot * 4 + 3] = modelSign * (tangent.components >= 4 ? tangent.data[vertex * tangent.components + 3]! : 1);
        }
      } else if (hasTangents) {
        for (let p = 0; p < PT_TAN_STRIDE; p++) tanFloats[tb + p] = 0;
      }
      triCount++;
    }
  }

  const positions = cachedPositions ?? new Float32Array(soup);
  const indices = new Uint32Array(preparedGeometry ? 0 : triCount * 3);
  for (let i = 0; i < indices.length; i++) indices[i] = i;
  let bvh = cachedBvh;
  if (!bvh && !preparedGeometry) {
    const bvhStarted = performance.now();
    bvh = buildBvh(positions, indices, { splitStrategy: 'sah' });
    performance.measure('pathtracing:bvh-build', {
      start: bvhStarted,
      end: performance.now(),
      detail: { triangles: triCount, nodes: bvh.nodes.length },
    });
  }

  // Height-map displacement: fold the CLI multiplier into each per-material scale,
  // then inflate every BVH node AABB by the largest possible offset so the packed
  // (original-position) triangles can be rewritten by a GPU pre-pass while the
  // conservative bounds still enclose the displaced geometry (no BVH rebuild).
  const midpoint = 0.5;
  const dispMul = options.displacementScale ?? 1;
  const displaceScaleArr = new Float32Array(displaceScales.map((s) => s * dispMul));
  let maxDisp = 0;
  for (const s of displaceScaleArr) maxDisp = Math.max(maxDisp, Math.max(midpoint, 1 - midpoint) * Math.abs(s));
  const hasDisplacement = displaceMapFile !== undefined && maxDisp > 0;
  const geometryMaterials = new Set<number>();
  for (const variant of variantSources) {
    const categories = new Set([...variant.graph.nodes.values()].map(node => node.category));
    if (!categories.has('flake3d') && !categories.has('triplanarprojection') && !categories.has('worleynoise3d')
        && (![...categories].some(category => ['transformpoint', 'transformvector', 'transformnormal'].includes(category))
        || ![...categories].some(category => ['position', 'normal', 'tangent', 'bitangent'].includes(category)))) continue;
    const module = resources.materials.get(materialKeys[variant.materialIndex]!)?.surfaceModule;
    const names = [
      ...(module?.extraInputs.keys() ?? []),
      ...[...prepareSurface(variant.graph, variant.surface).ir.exprs.values()]
        .filter(expr => expr.kind === 'input').map(expr => expr.name),
    ];
    if ([...names].some(name => OBJECT_GEOMETRY_INPUTS.has(name))) geometryMaterials.add(variant.materialIndex);
  }
  const objectGeometry = new Map<string, PathTraceObjectGeometry>();
  for (const range of transformRanges) {
    if (!geometryMaterials.has(range.materialIndex)) continue;
    if (hasDisplacement && displaceScaleArr[range.materialIndex] !== 0) {
      throw new Error(`Object-space geometry for '${range.instanceId}' requires displacement to be baked before path tracing.`);
    }
    const id = range.prototypeId!;
    if (objectGeometry.has(id)) continue;
    const geometry = resources.geometries.get(id)!;
    const position = geometry.streams.find(stream => stream.name === 'position');
    const normal = geometry.streams.find(stream => stream.name === 'normal');
    const tangent = geometry.streams.find(stream => stream.name === 'tangent');
    if (!position || position.components !== 3 || (normal && normal.components !== 3)
        || (tangent && tangent.components !== 3 && tangent.components !== 4)) {
      throw new Error(`Invalid object-space vertex streams for '${id}'.`);
    }
    objectGeometry.set(id, {
      indices: geometry.indices,
      positions: position.data,
      ...(normal ? { normals: normal.data } : {}),
      ...(tangent ? { tangents: tangent.data, tangentComponents: tangent.components } : {}),
    });
  }

  const nodes = preparedGeometry?.nodes ?? packBvhNodes(bvh!, hasDisplacement ? maxDisp : 0);
  const materials = packMaterials(surfaces, media, volumeBoundaries);
  const grids: Float32Array[] = [];
  let gridLength = 0;
  for (let i = 0; i < materialKeys.length; i++) {
    const material = resources.materials.get(materialKeys[i]!);
    if (!material?.volumeIr) continue;
    const domain = volumeDomains.get(materialKeys[i]!);
    const bounds = domain?.bounds;
    if (!bounds) throw new Error(`Missing volume domain for ${materialKeys[i]}`);
    const base = i * PT_MATERIAL_FLOATS;
    materials.set(bounds.min, base + 43);
    materials.set(bounds.max.map((v, a) => 1 / (v - bounds.min[a]!)), base + 46);
    const domainVolume = bounds.max.reduce((volume, value, axis) => volume * (value - bounds.min[axis]!), 1);
    if (material.volumeMedium) {
      materials[base + 50] = Math.max(...material.volumeMedium.emission ?? [0, 0, 0]) * domainVolume;
      if (!Number.isFinite(materials[base + 50])) throw new Error('Volume emission sampling weight exceeds float32 range.');
      continue;
    }
    const sources = domain.sources;
    let grid = volumeGridOverrides?.get(materialKeys[i]!);
    if (grid && gridLength + grid.data.length + (grid.emissionCdf?.length ?? 0) > 2 ** 24) grid = undefined;
    grid ??= bakeVolumeGrid(material.volumeIr, bounds, sources.length ? VOLUME_FIELD_GRID_SIZE : undefined, sources.length ? (position => {
      const values: Record<string, number> = {};
      for (const { volume, inverse } of sources) {
        const local = transformPoint(inverse, position as V3);
        for (const [name, sample] of volume.fields) values[name] = (values[name] ?? 0) + sample(local);
      }
      return values;
    }) : undefined);
    materials[base + 29] = 1;
    materials[base + 37] = material.volumeBoundary ? 1 : 0;
    materials[base + 1] = material.volumeBoundary ? 0 : materials[base + 1]!;
    materials[base + 41] = grid.size;
    materials[base + 42] = gridLength;
    materials[base + 49] = grid.majorant;
    materials[base + 50] = grid.emissionWeight;
    if (!Number.isFinite(materials[base + 50])) throw new Error('Volume emission sampling weight exceeds float32 range.');
    grids.push(grid.data);
    gridLength += grid.data.length;
    if (grid.emissionCdf) { grids.push(grid.emissionCdf); gridLength += grid.emissionCdf.length; }
    if (gridLength > 2 ** 24) throw new Error('Volume atlas offsets exceed the material record float32 precision.');
  }
  let emissionWeight = 0;
  for (let base = 0; base < materials.length; base += PT_MATERIAL_FLOATS) emissionWeight += materials[base + 50]!;
  if (!Number.isFinite(Math.fround(emissionWeight))) throw new Error('Total volume emission sampling weight exceeds float32 range.');
  const volumeData = new Float32Array(gridLength);
  let gridOffset = 0;
  for (const grid of grids) { volumeData.set(grid, gridOffset); gridOffset += grid.length; }
  const triangles = markImplicitProxies(preparedGeometry?.triangles ?? new Float32Array(triFloats), resources, transformRanges);
  const implicit = pathTraceImplicits(resources, transformRanges);
  const triangleOrder = preparedGeometry?.triangleOrder ?? bvh!.triangleOrder;
  const triangleUv = preparedGeometry?.triangleUv ?? new Float32Array(uvFloats);
  const triangleTangent = preparedGeometry?.triangleTangent ?? (hasTangents ? new Float32Array(tanFloats) : new Float32Array(0));
  if (rangeTriangleCount !== (preparedGeometry?.triangleCount ?? triCount)) {
    throw new Error('Instance transforms do not match the prepared path tracing geometry.');
  }

  return {
    ...(volumeData.length ? { volumeData } : {}),
    nodes,
    nodeCount: preparedGeometry?.nodeCount ?? bvh!.nodes.length,
    triangles,
    triangleOrder,
    triangleCount: preparedGeometry?.triangleCount ?? triCount,
    transformRanges,
    ...(objectGeometry.size ? { objectGeometry } : {}),
    materials,
    materialCount: surfaces.length,
    triangleUv,
    triangleTangent,
    materialKeys,
    variantSources,
    camera: {
      viewProj: frame.camera.viewProj,
      invViewProj: inverse4(frame.camera.viewProj),
      eye: frame.camera.eye,
      exposure: frame.camera.exposure,
    },
    light: frame.light,
    environment: frame.environment,
    bounds: preparedGeometry?.bounds ?? bvh!.bounds,
    ...(options.settings ? { settings: options.settings } : {}),
    ...(options.settings?.converted || frame.analyticLights ? {
      analyticLights: frame.analyticLights ?? packAnalyticLights(options.lights ?? []),
      analyticLightCount: options.lights?.filter(light => light.type !== 'dome').length ?? 0,
    } : {}),
    ...(hasDisplacement ? { displacement: { mapFile: displaceMapFile!, midpoint, scale: displaceScaleArr } } : {}),
    ...(implicit ? { implicit } : {}),
  };
}

/** Implicit proxy ranges, in instance order: their index addresses the uniform record. */
function implicitRanges(resources: SceneResources, ranges: readonly PathTraceTransformRange[]): PathTraceTransformRange[] {
  const implicits = resources.implicits;
  if (!implicits?.size) return [];
  const result = ranges.filter(range => range.prototypeId !== undefined && implicits.has(range.prototypeId));
  if (result.length > MAX_IMPLICIT_INSTANCES) {
    throw new Error(`The path tracer supports at most ${MAX_IMPLICIT_INSTANCES} implicit surface instances (${result.length} in the scene).`);
  }
  // The uniform record stores the first proxy triangle as an exact f32.
  if (result.some(range => range.firstTriangle >= 2 ** 24)) throw new Error('Implicit surface proxies must start below 2^24 triangles.');
  return result;
}

/** Tags proxy triangles (sentinel + instance index in the first normal slot) on a private copy. */
function markImplicitProxies(
  triangles: Float32Array, resources: SceneResources, ranges: readonly PathTraceTransformRange[],
): Float32Array {
  const proxies = implicitRanges(resources, ranges);
  if (!proxies.length) return triangles;
  const marked = triangles.slice();
  proxies.forEach((range, index) => {
    for (let tri = range.firstTriangle; tri < range.firstTriangle + range.triangleCount; tri++) {
      marked[tri * PT_TRIANGLE_FLOATS + 9] = IMPLICIT_PROXY_SENTINEL;
      marked[tri * PT_TRIANGLE_FLOATS + 10] = index;
    }
  });
  return marked;
}

function pathTraceImplicits(resources: SceneResources, ranges: readonly PathTraceTransformRange[]): PathTraceImplicits | undefined {
  const proxies = implicitRanges(resources, ranges);
  if (!proxies.length) return undefined;
  const programs: ImplicitProgram[] = [];
  const programIndex = new Map<string, number>();
  const layout = simulationLayout(resources.implicits!.values());
  const instances = proxies.map(range => {
    const settings = resources.implicits!.get(range.prototypeId!)!;
    const candidate = implicitProgram(settings, layout);
    const key = implicitProgramKey(candidate);
    let program = programIndex.get(key);
    if (program === undefined) {
      program = programs.length;
      programIndex.set(key, program);
      programs.push({ code: candidate.code, hasAttributes: candidate.hasAttributes,
        ...(candidate.grid ? { grid: candidate.grid } : {}), ...(candidate.audio ? { audio: candidate.audio } : {}),
        ...(candidate.surface !== undefined ? { surface: candidate.surface } : {}) });
    }
    return { program, settings, range };
  });
  return { programs, instances, time: 0 };
}

/** Packs the implicit records at PT_IMPLICIT_UNIFORM_OFFSET (see compute.ts Uniforms.implicit): per instance,
 *  worldToObject rows (3 vec4), (world box min, follow flag), (world box max, 0), 1 reserved vec4,
 *  (bounds min, maxSteps), (bounds max, precision), (stepScale, normalEpsilon, program, first proxy triangle).
 *  The world box (slightly padded) lets traversal add instances whose box holds a ray origin. */
export function packPathTraceImplicits(implicit: PathTraceImplicits, out: Float32Array, offset: number, eye?: ArrayLike<number>): void {
  out[offset] = implicit.time;
  out[offset + 1] = implicit.instances.length;
  implicit.instances.forEach((instance, index) => {
    const base = offset + 4 + index * IMPLICIT_RECORD_VEC4 * 4;
    const toObject = inverse4(instance.range.model);
    for (let row = 0; row < 3; row++) {
      for (let column = 0; column < 4; column++) out[base + row * 4 + column] = toObject[column * 4 + row]!;
    }
    const { bounds, maxSteps, precision, stepScale, normalEpsilon } = instance.settings;
    const model = instance.range.model;
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let corner = 0; corner < 8; corner++) {
      const p = [0, 1, 2].map(axis => (corner >> axis) & 1 ? bounds.max[axis]! : bounds.min[axis]!);
      for (let row = 0; row < 3; row++) {
        const value = model[row]! * p[0]! + model[4 + row]! * p[1]! + model[8 + row]! * p[2]! + model[12 + row]!;
        lo[row] = Math.min(lo[row]!, value);
        hi[row] = Math.max(hi[row]!, value);
      }
    }
    const pad = 1e-4 * Math.max(hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!, 1);
    out.set([lo[0]! - pad, lo[1]! - pad, lo[2]! - pad, instance.settings.follow ? 1 : 0,
      hi[0]! + pad, hi[1]! + pad, hi[2]! + pad, 0], base + 12);
    // Following boxes slide over the field: only the marching domain moves, not the object space.
    const [sx, sy, sz] = eye ? implicitFollowOffset(instance.settings, toObject, eye) : [0, 0, 0];
    out.set([bounds.min[0] + sx, bounds.min[1] + sy, bounds.min[2] + sz, maxSteps,
      bounds.max[0] + sx, bounds.max[1] + sy, bounds.max[2] + sz, precision, stepScale, normalEpsilon, instance.program,
      instance.range.firstTriangle], base + 24);
  });
}

export interface BuildPathTraceSceneOptions extends BuildSceneFrameOptions {
  displacementScale?: number;
  settings?: PathTraceSettings;
}

export function isLightProxy(resources: SceneResources, instanceId: string, options: BuildPathTraceSceneOptions): boolean {
  if (!options.settings?.converted) return false;
  const path = resources.instances.find(instance => instance.id === instanceId)?.primPath;
  return options.lights?.some(light => path === `${light.path}_Geometry`) ?? false;
}

/**
 * Build a path-tracing scene while reusing its world-space BVH from IndexedDB.
 * The cache key is based on the exact transformed triangle positions, so moving
 * instances naturally invalidates it while material/camera changes do not.
 */
export async function buildCachedPathTraceScene(
  resources: SceneResources,
  options: BuildPathTraceSceneOptions = {},
  suppliedCache?: PathTraceBvhCache,
  volumeGridOverrides?: ReadonlyMap<string, BakedVolumeGrid>,
): Promise<PathTraceScene> {
  if (suppliedCache || !globalThis.crypto?.subtle) {
    return buildPersistentPathTraceScene(resources, options, suppliedCache, volumeGridOverrides);
  }
  const started = performance.now();
  const key = await sceneBufferCacheKey(resources, options);
  const prepared = preparedGeometryMemory.get(key);
  if (prepared) {
    const scene = buildPathTraceScene(resources, options, undefined, undefined, prepared, volumeGridOverrides);
    performance.measure('pathtracing:geometry-memory', {
      start: started, end: performance.now(), detail: { hit: true, triangles: prepared.triangleCount },
    });
    return scene;
  }
  const scene = await buildPersistentPathTraceScene(resources, options, undefined, volumeGridOverrides);
  preparedGeometryMemory.set(key, scene);
  return scene;
}

async function buildPersistentPathTraceScene(
  resources: SceneResources,
  options: BuildPathTraceSceneOptions,
  suppliedCache?: PathTraceBvhCache,
  volumeGridOverrides?: ReadonlyMap<string, BakedVolumeGrid>,
): Promise<PathTraceScene> {
  const cacheStarted = performance.now();
  let cache = suppliedCache;
  if (!cache && globalThis.indexedDB) {
    try {
      cache = await openPathTraceBvhCache();
    } catch (error) {
      console.warn('Path-tracing BVH cache unavailable; building the BVH without persistent caching.', error);
    }
  }
  if (!cache) return buildPathTraceScene(resources, options, undefined, undefined, undefined, volumeGridOverrides);

  const frame = buildSceneFrame(resources, options);
  const soup: number[] = [];
  for (const draw of frame.draws) {
    if (isLightProxy(resources, draw.instanceId, options)) continue;
    const geometry = resources.geometries.get(draw.prototypeId);
    const position = geometry?.streams.find((stream) => stream.name === 'position');
    if (!geometry || !position) continue;
    for (const index of geometry.indices) {
      const point = transformPoint(draw.model, readVec3(position.data, index));
      soup.push(point[0], point[1], point[2]);
    }
  }
  const positions = new Float32Array(soup);
  const key = await pathTraceBvhCacheKey(positions);
  if (!key) {
    console.warn('Web Crypto unavailable; path-tracing BVH will not be cached.');
    return buildPathTraceScene(resources, options, undefined, undefined, undefined, volumeGridOverrides);
  }

  let bvh: Bvh | undefined;
  try {
    bvh = await cache.get(key);
  } catch (error) {
    console.warn('Failed to read the path-tracing BVH cache; rebuilding the BVH.', error);
  }
  const cacheHit = bvh !== undefined;
  if (!bvh) {
    const indices = new Uint32Array(positions.length / 3);
    for (let i = 0; i < indices.length; i++) indices[i] = i;
    const bvhStarted = performance.now();
    bvh = buildBvh(positions, indices, { splitStrategy: 'sah' });
    performance.measure('pathtracing:bvh-build', {
      start: bvhStarted,
      end: performance.now(),
      detail: { triangles: indices.length / 3, nodes: bvh.nodes.length },
    });
    try {
      await cache.set(key, bvh);
    } catch (error) {
      console.warn('Failed to persist the path-tracing BVH.', error);
    }
  }
  performance.measure('pathtracing:bvh-cache', {
    start: cacheStarted,
    end: performance.now(),
    detail: { hit: cacheHit, triangles: positions.length / 9 },
  });
  return buildPathTraceScene(resources, options, bvh, positions, undefined, volumeGridOverrides);
}

function readVec3(data: Float32Array, vertex: number): V3 {
  const o = vertex * 3;
  return [data[o]!, data[o + 1]!, data[o + 2]!];
}

/** Read the first three components of a packed vertex stream with any stride (tangents are vec4). */
function readVec3Strided(data: Float32Array, vertex: number, components: number): V3 {
  const o = vertex * components;
  return [data[o]!, data[o + 1]!, data[o + 2]!];
}

function readVec2(data: Float32Array, vertex: number): [number, number] {
  const o = vertex * 2;
  return [data[o]!, data[o + 1]!];
}


function packMaterials(
  surfaces: readonly RasterSurface[],
  media: readonly (VolumeMedium | undefined)[],
  volumeBoundaries: readonly boolean[],
): Float32Array {
  const out = new Float32Array(Math.max(surfaces.length, 1) * PT_MATERIAL_FLOATS);
  for (let i = 0; i < surfaces.length; i++) {
    // Lower the constant surface to a LayeredClosure and pack the flat record.
    // canonicalSurfaceToLayered is the T054 non-regression anchor, so the packed
    // record evaluates byte-for-byte like the former seven-parameter surface.
    const closure = volumeBoundaries[i] ? { lobes: [], opacity: 1 } : canonicalSurfaceToLayered(surfaces[i]!);
    out.set(packLayeredMaterial(closure, media[i], volumeBoundaries[i]), i * PT_MATERIAL_FLOATS);
  }
  return out;
}

/** Read a packed material back into its LayeredClosure (round-trips the buffer, T057b). */
export function readLayeredClosure(scene: PathTraceScene, materialIndex: number): LayeredClosure {
  if (materialIndex < 0 || materialIndex >= scene.materialCount) {
    return canonicalSurfaceToLayered(NEUTRAL_SURFACE);
  }
  return unpackLayeredMaterial(scene.materials, materialIndex);
}

// --- reference sampler over the packed buffers --------------------------------

interface PtHit extends SurfaceHit {
  materialIndex: number;
  /** Soup triangle ordinal + barycentric coords, for per-hit UV interpolation (T057i3). */
  triangle: number;
  u: number;
  v: number;
}

/** Floats per triangle in triangleUv: u0,v0,u1,v1,u2,v2. */
const PT_UV_STRIDE = 6;
/** Floats per triangle in triangleTangent: t0,t1,t2 as vec4 (w = handedness). */
const PT_TAN_STRIDE = 12;

interface TriHit {
  t: number;
  triangle: number;
  u: number;
  v: number;
}

const RAY_EPS = 1e-4;

function triIntersect(scene: PathTraceScene, tri: number, ray: Ray): { t: number; u: number; v: number } | null {
  const b = tri * PT_TRIANGLE_FLOATS;
  const d = scene.triangles;
  const v0: V3 = [d[b]!, d[b + 1]!, d[b + 2]!];
  const v1: V3 = [d[b + 3]!, d[b + 4]!, d[b + 5]!];
  const v2: V3 = [d[b + 6]!, d[b + 7]!, d[b + 8]!];
  const e1 = sub3(v1, v0);
  const e2 = sub3(v2, v0);
  const p = cross3(ray.direction, e2);
  const det = dot3(e1, p);
  if (Math.abs(det) < 1e-9) return null;
  const inv = 1 / det;
  const tvec = sub3(ray.origin, v0);
  const u = dot3(tvec, p) * inv;
  if (u < 0 || u > 1) return null;
  const q = cross3(tvec, e1);
  const v = dot3(ray.direction, q) * inv;
  if (v < 0 || u + v > 1) return null;
  const t = dot3(e2, q) * inv;
  if (t <= (ray.minDistance ?? RAY_EPS)) return null;
  return { t, u, v };
}

function aabbHit(scene: PathTraceScene, node: number, ray: Ray, invDir: V3, tMax: number): boolean {
  const b = node * PT_NODE_FLOATS;
  const n = scene.nodes;
  let tmin = ray.minDistance ?? RAY_EPS;
  let tmax = tMax;
  for (let a = 0; a < 3; a++) {
    const lo = (n[b + a]! - ray.origin[a]!) * invDir[a]!;
    const hi = (n[b + 4 + a]! - ray.origin[a]!) * invDir[a]!;
    const near = Math.min(lo, hi);
    const far = Math.max(lo, hi);
    tmin = Math.max(tmin, near);
    tmax = Math.min(tmax, far);
    if (tmax < tmin) return false;
  }
  return true;
}

function traverse(
  scene: PathTraceScene, ray: Ray, tMax: number, anyHit: boolean,
  filter?: { materialIndex: number; range?: { firstTriangle: number; triangleCount: number } },
): TriHit | null {
  if (scene.nodeCount === 0) return null;
  const invDir: V3 = [
    1 / (ray.direction[0] || 1e-20),
    1 / (ray.direction[1] || 1e-20),
    1 / (ray.direction[2] || 1e-20),
  ];
  const order = scene.triangleOrder;
  const stack: number[] = [0];
  let best: TriHit | null = null;
  let closest = tMax;
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (!aabbHit(scene, node, ray, invDir, closest)) continue;
    const b = node * PT_NODE_FLOATS;
    const left = scene.nodes[b + 3]!;
    const count = scene.nodes[b + 9]!;
    if (count > 0) {
      const start = scene.nodes[b + 8]!;
      for (let i = 0; i < count; i++) {
        const tri = order[start + i]!;
        if (filter && (scene.triangles[tri * PT_TRIANGLE_FLOATS + 18] !== filter.materialIndex
          || (filter.range && (tri < filter.range.firstTriangle || tri >= filter.range.firstTriangle + filter.range.triangleCount)))) continue;
        const hit = triIntersect(scene, tri, ray);
        if (hit && hit.t < closest) {
          if (anyHit) return { t: hit.t, triangle: tri, u: hit.u, v: hit.v };
          closest = hit.t;
          best = { t: hit.t, triangle: tri, u: hit.u, v: hit.v };
        }
      }
    } else {
      stack.push(left);
      stack.push(scene.nodes[b + 7]!);
    }
  }
  return best;
}

function hitSurface(scene: PathTraceScene, hit: TriHit, ray: Ray): PtHit {
  const b = hit.triangle * PT_TRIANGLE_FLOATS;
  const d = scene.triangles;
  const w = 1 - hit.u - hit.v;
  const na: V3 = [d[b + 9]!, d[b + 10]!, d[b + 11]!];
  const nb: V3 = [d[b + 12]!, d[b + 13]!, d[b + 14]!];
  const nc: V3 = [d[b + 15]!, d[b + 16]!, d[b + 17]!];
  const normal = normalize3([
    na[0] * w + nb[0] * hit.u + nc[0] * hit.v,
    na[1] * w + nb[1] * hit.u + nc[1] * hit.v,
    na[2] * w + nb[2] * hit.u + nc[2] * hit.v,
  ]);
  const position: V3 = [
    ray.origin[0] + ray.direction[0] * hit.t,
    ray.origin[1] + ray.direction[1] * hit.t,
    ray.origin[2] + ray.direction[2] * hit.t,
  ];
  const vertices = d.subarray(b, b + 9);
  const geometricNormal = normalize3(cross3(sub3(readVec3(vertices, 1), readVec3(vertices, 0)),
    sub3(readVec3(vertices, 2), readVec3(vertices, 0))));
  return { position, normal, geometricNormal, materialIndex: d[b + 18]!, triangle: hit.triangle, u: hit.u, v: hit.v };
}

/** Interpolate the hit's shading varyings for the procedural surface oracle (T057i3). */
function hitVaryings(scene: PathTraceScene, hit: PtHit, inputs?: Readonly<Record<string, readonly number[]>>): IrEvalVaryings {
  const uv = scene.triangleUv;
  const b = hit.triangle * PT_UV_STRIDE;
  const w = 1 - hit.u - hit.v;
  const s = (uv[b] ?? 0) * w + (uv[b + 2] ?? 0) * hit.u + (uv[b + 4] ?? 0) * hit.v;
  const t = (uv[b + 1] ?? 0) * w + (uv[b + 3] ?? 0) * hit.u + (uv[b + 5] ?? 0) * hit.v;
  // Per-triangle tangent (T057l): barycentric-interpolate the packed vertex
  // tangents so normalmap/anisotropy read the authored frame; absent when no
  // geometry supplied a tangent stream, letting ir-eval fall back gracefully.
  const tan = scene.triangleTangent;
  const tangent = packedTangent(tan, hit.triangle, hit.u, hit.v, w);
  const tb = hit.triangle * PT_TAN_STRIDE;
  const handedness = tangent === undefined ? 1
    : tan[tb + 3]! * w + tan[tb + 7]! * hit.u + tan[tb + 11]! * hit.v < 0 ? -1 : 1;
  return {
    position: hit.position,
    normal: hit.normal,
    texcoord: [s, t],
    ...(inputs ? { inputs } : {}),
    ...(tangent !== undefined ? { tangent, bitangent: scale3(normalize3(cross3(hit.normal, tangent)), handedness) } : {}),
  };
}

function objectGeometryVaryings(scene: PathTraceScene, range: PathTraceTransformRange, hit: PtHit): Record<string, readonly number[]> {
  const geometry = range.prototypeId !== undefined ? scene.objectGeometry?.get(range.prototypeId) : undefined;
  if (!geometry) throw new Error(`Missing object-space geometry for instance '${range.instanceId}'; rebuild or re-export the scene.`);
  const offset = (hit.triangle - range.firstTriangle) * 3;
  const a = geometry.indices[offset];
  const b = geometry.indices[offset + 1];
  const c = geometry.indices[offset + 2];
  if (a === undefined || b === undefined || c === undefined
      || [a, b, c].some(index => index * 3 + 2 >= geometry.positions.length)) {
    throw new Error(`Invalid object-space geometry for instance '${range.instanceId}'.`);
  }
  const w = 1 - hit.u - hit.v;
  const interpolate = (data: Float32Array, stride: number): V3 => {
    const va = readVec3Strided(data, a, stride);
    const vb = readVec3Strided(data, b, stride);
    const vc = readVec3Strided(data, c, stride);
    return [va[0] * w + vb[0] * hit.u + vc[0] * hit.v,
      va[1] * w + vb[1] * hit.u + vc[1] * hit.v,
      va[2] * w + vb[2] * hit.u + vc[2] * hit.v];
  };
  const position = interpolate(geometry.positions, 3);
  const normal = geometry.normals
    ? normalize3(interpolate(geometry.normals, 3))
    : normalize3(cross3(sub3(readVec3(geometry.positions, b), readVec3(geometry.positions, a)),
      sub3(readVec3(geometry.positions, c), readVec3(geometry.positions, a))));
  const sign = normal[2] >= 0 ? 1 : -1;
  const factor = -1 / (sign + normal[2]);
  const cross = normal[0] * normal[1] * factor;
  let tangent: V3 = [1 + sign * normal[0] * normal[0] * factor, sign * cross, -sign * normal[0]];
  let bitangent: V3 = [cross, sign + normal[1] * normal[1] * factor, -normal[1]];
  if (geometry.tangents && geometry.tangentComponents) {
    const raw = interpolate(geometry.tangents, geometry.tangentComponents);
    const projected = sub3(raw, scale3(normal, dot3(normal, raw)));
    if (dot3(projected, projected) > 1e-10) {
      tangent = normalize3(projected);
      const stride = geometry.tangentComponents;
      const handedness = stride === 4
        && geometry.tangents[a * stride + 3]! * w + geometry.tangents[b * stride + 3]! * hit.u
          + geometry.tangents[c * stride + 3]! * hit.v < 0 ? -1 : 1;
      bitangent = scale3(normalize3(cross3(normal, tangent)), handedness);
    }
  }
  return {
    [OBJECT_POSITION_INPUT]: position,
    [OBJECT_NORMAL_INPUT]: normal,
    [OBJECT_TANGENT_INPUT]: tangent,
    [OBJECT_BITANGENT_INPUT]: bitangent,
  };
}

/** Barycentric-interpolate a packed per-triangle tangent, or undefined when unauthored. */
function packedTangent(
  tan: Float32Array,
  triangle: number,
  u: number,
  v: number,
  w: number,
): V3 | undefined {
  const b = triangle * PT_TAN_STRIDE;
  if (b + 11 >= tan.length) return undefined;
  const raw: V3 = [
    tan[b]! * w + tan[b + 4]! * u + tan[b + 8]! * v,
    tan[b + 1]! * w + tan[b + 5]! * u + tan[b + 9]! * v,
    tan[b + 2]! * w + tan[b + 6]! * u + tan[b + 10]! * v,
  ];
  return dot3(raw, raw) > 1e-12 ? normalize3(raw) : undefined;
}

/**
 * Expose the packed scene as the reference integrator's SceneSampler. BVH
 * traversal, ray/triangle math, surface closures (layeredSurfaceBsdf over the
 * unpacked LayeredClosure record) and the directional light all read the exact
 * buffers the WGSL compute shader consumes, so the CPU integrator is a faithful,
 * non-circular oracle for the GPU port.
 */
export function createSceneSampler(scene: PathTraceScene): SceneSampler {
  const lightDir = normalize3(scene.light.direction);
  // Scene-convention travel direction -> incident direction toward the light.
  const toLight = scale3(lightDir, -1);
  const radiance: V3 = [
    scene.light.color[0] * scene.light.intensity,
    scene.light.color[1] * scene.light.intensity,
    scene.light.color[2] * scene.light.intensity,
  ];
  const env: Vec3 = scene.environment.enabled === false ? [0, 0, 0] : scene.environment.radiance;
  const hasEnv = env[0] > 0 || env[1] > 0 || env[2] > 0;

  // Prepare the procedural surface oracle once per variant material (T057i3): its
  // connected inputs are evaluated at the hit varyings instead of the packed
  // constant record. Constant-only materials keep the packed record fallback.
  const prepared = new Map<number, PreparedSurface>();
  for (const v of scene.variantSources) prepared.set(v.materialIndex, prepareSurface(v.graph, v.surface));
  const transformNeeds = new Map<number, { model: boolean; inverse: boolean; geometry: boolean }>();
  for (const [index, variant] of prepared) {
    const stack = [variant];
    const names = new Set<string>();
    while (stack.length) {
      const current = stack.pop()!;
      for (const expr of current.ir.exprs.values()) if (expr.kind === 'input') names.add(expr.name);
      if (current.mix) stack.push(current.mix.foreground, current.mix.background);
    }
    const geometry = [...names].some(name => OBJECT_GEOMETRY_INPUTS.has(name));
    if (names.has(OBJECT_TO_WORLD_INPUT) || names.has(WORLD_TO_OBJECT_INPUT) || geometry) {
      transformNeeds.set(index, { model: names.has(OBJECT_TO_WORLD_INPUT), inverse: names.has(WORLD_TO_OBJECT_INPUT), geometry });
    }
  }
  const inverseModels = new Map<PathTraceTransformRange, Mat4>();
  const spatialLayers = new WeakMap<SurfaceHit, { closure: LayeredClosure; outgoingCosine: number; ior: number }>();

  function spatialValue(hit: SurfaceHit, incoming: Vec3, value: Vec3): Vec3 {
    const layers = spatialLayers.get(hit);
    if (!layers) return value;
    const attenuation = spatialBaseAttenuation(layers.closure, layers.outgoingCosine, dot3(hit.normal, incoming));
    const interfaceTransmission = burleyInterfaceTransmission(layers.ior, layers.outgoingCosine,
      Math.min(1, Math.abs(dot3(hit.normal, incoming))));
    return [value[0] * attenuation[0] * interfaceTransmission,
      value[1] * attenuation[1] * interfaceTransmission, value[2] * attenuation[2] * interfaceTransmission];
  }

  function closureFor(hit: PtHit): LayeredClosure {
    const override = (hit as PtHit & { closureOverride?: LayeredClosure }).closureOverride;
    if (override) return override;
    const variant = prepared.get(hit.materialIndex);
    if (!variant) return readLayeredClosure(scene, hit.materialIndex);
    const needs = transformNeeds.get(hit.materialIndex);
    if (!needs) return composeSurfaceLayered(variant, hitVaryings(scene, hit));
    const ranges = scene.transformRanges;
    if (!ranges) throw new Error('Path tracing scene lacks instance transforms; rebuild or re-export it.');
    let low = 0, high = ranges.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (ranges[mid]!.firstTriangle <= hit.triangle) low = mid + 1;
      else high = mid;
    }
    const range = ranges[low - 1];
    if (!range || hit.triangle >= range.firstTriangle + range.triangleCount || range.materialIndex !== hit.materialIndex) {
      throw new Error(`Missing instance transform for triangle ${hit.triangle}.`);
    }
    const inputs: Record<string, readonly number[]> = {};
    if (needs.geometry) Object.assign(inputs, objectGeometryVaryings(scene, range, hit));
    if (needs.model) inputs[OBJECT_TO_WORLD_INPUT] = range.model;
    if (needs.inverse) {
      let inverse = inverseModels.get(range);
      if (!inverse) {
        inverse = inverse4(range.model, true);
        inverseModels.set(range, inverse);
      }
      inputs[WORLD_TO_OBJECT_INPUT] = inverse;
    }
    return composeSurfaceLayered(variant, hitVaryings(scene, hit, inputs));
  }

  function lobeFor(hit: SurfaceHit) {
    return layeredSurfaceBsdf(closureFor(hit as PtHit));
  }

  function needsMixedInterior(item: LayeredClosure): boolean {
    return item.mix
      ? needsMixedInterior(item.mix.foreground) || needsMixedInterior(item.mix.background)
      : item.lobes.some(lobe => lobe.kind === 'subsurface'
        || lobe.kind === 'dielectric_transmission' && !lobe.thinWalled);
  }

  function unlitTint(item: LayeredClosure): Vec3 {
    if (!item.mix) return item.unlitTransmission ?? [0, 0, 0];
    const fg = unlitTint(item.mix.foreground);
    const bg = unlitTint(item.mix.background);
    const weight = item.mix.weight;
    return [bg[0] + (fg[0] - bg[0]) * weight, bg[1] + (fg[1] - bg[1]) * weight,
      bg[2] + (fg[2] - bg[2]) * weight];
  }

  // Interior entered on transmission: volumetric subsurface takes priority, then
  // glass absorption; a closure with neither returns no medium (vacuum interior).
  function interiorMediumFor(hit: PtHit): HomogeneousMedium | null {
    const explicit = unpackMaterialMedium(scene.materials, hit.materialIndex);
    if (explicit) return explicit;
    const closure = closureFor(hit);
    if (closure.mix && needsMixedInterior(closure)) {
      throw new Error('CPU path tracing does not yet support mixed subsurface or solid transmission interiors.');
    }
    const sss = closure.lobes.find((l) => l.kind === 'subsurface' && l.subsurfaceRadius !== undefined);
    if (sss?.subsurfaceRadius && (sss.subsurfaceTransport ?? 1) < 2) {
      return sss.subsurfaceTransport !== undefined
        ? exponentialSubsurfaceMedium(sss.color, sss.subsurfaceRadius, sss.anisotropy ?? 0, sss.subsurfaceInversion ?? 1, sss.ior ?? 1)
        : subsurfaceMedium(sss.color, sss.subsurfaceRadius, sss.anisotropy ?? 0);
    }
    const glass = closure.lobes.find(
      (l) => l.kind === 'dielectric_transmission' && l.attenuationColor !== undefined && l.attenuationDistance !== undefined,
    );
    if (glass?.attenuationColor && glass.attenuationDistance !== undefined) {
      const medium = absorbingMedium(glass.attenuationColor, glass.attenuationDistance);
      if (glass.interiorScattering) {
        return { ...medium, scattering: glass.interiorScattering, anisotropy: glass.interiorAnisotropy ?? 0 };
      }
      return medium;
    }

    return null;
  }

  function fieldFor(hit: Pick<PtHit, 'materialIndex'>): VolumeField | undefined {
      const base = hit.materialIndex * PT_MATERIAL_FLOATS;
      if (!scene.materials[base + 29]) return undefined;
      if (scene.materials[base + 41] && scene.volumeData) {
        return { majorant: scene.materials[base + 49]!,
          sample: position => sampleVolumeGrid(scene.materials, scene.volumeData!, hit.materialIndex, position) };
      }
      const m = unpackMaterialMedium(scene.materials, hit.materialIndex)!;
      return { majorant: Math.max(...m.absorption.map((v, i) => v + m.scattering[i]!)) * (1 + 1e-6), sample: () => m };
  }

  const sampler: SceneSampler = {
    sampleSubsurface(surface: SurfaceHit, rng: Rng, outgoing: Vec3 = surface.normal) {
      const entry = surface as PtHit;
      const closure = closureFor(entry);
      const diffusion = closure.lobes.filter(lobe => lobe.kind === 'subsurface' && (lobe.subsurfaceTransport ?? 1) >= 2
        && lobe.weight > 0 && lobe.subsurfaceRadius?.some(value => value > 0));
      if (diffusion.length === 0) return undefined;
      const remaining = closure.lobes.filter(lobe => !diffusion.includes(lobe));
      const hasLayers = closure.coat || closure.sheen || closure.fuzz;
      const probability = remaining.some(lobe => lobe.weight > 0) || hasLayers ? 0.5 : 1;
      if (rng() >= probability) {
        return { hit: { ...entry, closureOverride: { ...closure, lobes: remaining } },
          weight: [1 / (1 - probability), 1 / (1 - probability), 1 / (1 - probability)] as Vec3 };
      }
      const lobe = diffusion[Math.min(diffusion.length - 1, Math.floor(rng() * diffusion.length))]!;
      const extent = Math.hypot(scene.nodes[4]! - scene.nodes[0]!, scene.nodes[5]! - scene.nodes[1]!, scene.nodes[6]! - scene.nodes[2]!) + 1;
      const event = sampleBurleySurface(entry, lobe.color, lobe.subsurfaceRadius!, lobe.subsurfaceTransport as 2 | 3,
        lobe.anisotropy ?? 0, (probe, axis) => {
          const exits: SurfaceHit[] = [];
          let origin = sub3(probe, scale3(axis, extent));
          let distance = 2 * extent;
          for (let crossing = 0; crossing <= scene.triangleCount; crossing++) {
            const ray = { origin, direction: axis, minDistance: 1e-7 };
            const intersection = traverse(scene, ray, distance, false);
            if (!intersection) break;
            const exit = hitSurface(scene, intersection, ray);
            const base = intersection.triangle * PT_TRIANGLE_FLOATS;
            const subset = lobe.subsurfaceSubset ?? 0;
            const matches = subset > 0 ? closureFor(exit).lobes.some(candidate => candidate.subsurfaceSubset === subset)
              : exit.materialIndex === entry.materialIndex;
            if (matches) {
              const vertices = scene.triangles.subarray(base, base + 9);
              const geometryNormal = normalize3(cross3(
                sub3(readVec3(vertices, 1), readVec3(vertices, 0)),
                sub3(readVec3(vertices, 2), readVec3(vertices, 0))));
              exits.push({ ...exit, geometricNormal: geometryNormal });
            }
            const step = intersection.t + 1e-6;
            origin = [origin[0] + axis[0] * step, origin[1] + axis[1] * step, origin[2] + axis[2] * step];
            distance -= step;
          }
          return exits;
        }, rng, lobe.subsurfaceInversion ?? 1, lobe.subsurfaceFollowTopology ?? 0, lobe.ior ?? 1);
      if (!event) return null;
      const exit: SurfaceHit & { closureOverride: LayeredClosure } = { ...event.hit,
        closureOverride: { lobes: [{ kind: 'burley_diffuse', weight: 1, color: [1, 1, 1] }], opacity: 1 } };
      spatialLayers.set(exit, { closure, outgoingCosine: Math.min(1, Math.abs(dot3(entry.normal, outgoing))), ior: lobe.ior ?? 1 });
      return { hit: exit,
        weight: scale3(event.weight, lobe.weight * diffusion.length / probability), outgoing: event.hit.normal,
        directLighting: (lobe.subsurfaceMode ?? 2) === 2 };
    },
    intersect(ray: Ray): SurfaceHit | null {
      const hit = traverse(scene, ray, Infinity, false);
      if (!hit) return null;
      const surface = hitSurface(scene, hit, ray);
      const medium = interiorMediumFor(surface as PtHit);
      const closure = closureFor(surface);
      const subsurface = closure.lobes.find(lobe => lobe.kind === 'subsurface');
      const field = fieldFor(surface);
      const boundary = isVolumeBoundary(scene.materials, surface.materialIndex);
      const domainId = boundary && scene.transformRanges
        ? scene.transformRanges.findIndex(range => hit.triangle >= range.firstTriangle && hit.triangle < range.firstTriangle + range.triangleCount)
        : surface.materialIndex;
      if (boundary && domainId < 0) throw new Error('Volume boundary has no instance range.');
      return {
        ...surface,
        opacity: closure.opacity,
        ...(closure.emission ? { emission: closure.emission } : {}),
        ...(closure.unlitTransmission ? { unlitTransmission: closure.unlitTransmission } : {}),
        ...(medium ? { interiorMedium: medium } : {}),
        ...(subsurface?.subsurfaceTransport !== undefined && subsurface.subsurfaceTransport < 2 ? { interiorIor: subsurface.ior ?? 1 } : {}),
        ...(subsurface?.subsurfaceTransport === 0 ? { subsurfaceDavisBleed: subsurface.subsurfaceBleed ?? 0 } : {}),
        ...(subsurface?.subsurfaceMode !== undefined ? { subsurfaceMode: subsurface.subsurfaceMode } : {}),
        subsurfaceDomain: subsurface?.subsurfaceSubset || -surface.materialIndex - 1,
        ...(subsurface ? { subsurfaceSelective: (subsurface.subsurfaceSubset ?? 0) > 0 || subsurface.subsurfaceContinuation === true,
          subsurfaceFollowTopology: subsurface.subsurfaceFollowTopology ?? 0 } : {}),
        ...(medium && subsurface?.subsurfaceRadius?.some(value => value > 0)
          && (subsurface.subsurfaceTransport ?? 1) < 2 ? { subsurfaceInterior: true } : {}),
        ...(field ? { interiorField: field } : {}),
        ...(boundary ? { volumeBoundary: true, volumeBoundaryId: domainId } : {}),
      };
    },
    sampleBsdf(hit: SurfaceHit, wo: Vec3, rng: Rng): BsdfSample | null {
      const s = sampleWorld(lobeFor(hit), hit.normal, wo, rng);
      if (!s) return null;
      // Direction crossed the interface (sign flip of the normal projection) -> transmission.
      const transmission = dot3(hit.normal, wo) > 0 !== dot3(hit.normal, s.direction) > 0;
      return { direction: s.direction, value: spatialValue(hit, s.direction, s.value), pdf: s.pdf, specular: s.specular, transmission,
        ...(s.nullEvent ? { nullEvent: true } : {}) };
    },
    evalBsdf(hit: SurfaceHit, wo: Vec3, wi: Vec3) {
      const evaluated = evalWorld(lobeFor(hit), hit.normal, wo, wi);
      return { ...evaluated, value: spatialValue(hit, wi, evaluated.value) };
    },
    sampleLight(_hit: SurfaceHit): LightSample | null {
      // Single distant (delta) light: a fixed incident direction, unit pdf.
      return { direction: toLight, radiance, pdf: 1, distance: Infinity };
    },
    occluded(from: Vec3, direction: Vec3, distance: number): boolean {
      let origin: V3 = [
        from[0] + direction[0] * RAY_EPS,
        from[1] + direction[1] * RAY_EPS,
        from[2] + direction[2] * RAY_EPS,
      ];
      let tMax = Number.isFinite(distance) ? distance - RAY_EPS : Infinity;
      for (let crossings = 0; crossings <= scene.triangleCount; crossings++) {
        const hit = traverse(scene, { origin, direction }, tMax, false);
        if (!hit) return false;
        const surface = hitSurface(scene, hit, { origin, direction });
        if (!isVolumeBoundary(scene.materials, surface.materialIndex)) return true;
        const step = hit.t + RAY_EPS;
        origin = [origin[0] + direction[0] * step, origin[1] + direction[1] * step, origin[2] + direction[2] * step];
        tMax -= step;
        if (tMax <= 0) return false;
      }
      throw new Error('Volume visibility traversal exceeded the scene boundary count.');
    },
    // A directional delta light cannot be hit by BSDF sampling, so its MIS pdf is 0.
    lightPdf(): number {
      return 0;
    },
  };

  const volumeDomains = scene.transformRanges
    ? scene.transformRanges.map((range, id) => ({ id, materialIndex: range.materialIndex, range }))
      .filter(domain => scene.materials[domain.materialIndex * PT_MATERIAL_FLOATS + 29])
    : Array.from({ length: scene.materialCount }, (_, materialIndex) => ({ id: materialIndex, materialIndex }))
      .filter(domain => scene.materials[domain.materialIndex * PT_MATERIAL_FLOATS + 29]);
  const volumeContainment = (domain: { materialIndex: number; range?: { firstTriangle: number; triangleCount: number } }, point: Vec3): number => {
    const direction: Vec3 = normalize3([0.739, 0.521, 0.427]);
    let origin = point;
    let count = 0;
    for (let crossing = 0; crossing <= scene.triangleCount; crossing++) {
      // The point is already off any surface: a ray epsilon here would miss a face just ahead of it.
      const hit = traverse(scene, { origin, direction, minDistance: 0 }, Infinity, false, domain);
      if (!hit) return count;
      const base = hit.triangle * PT_TRIANGLE_FLOATS;
      const vertices = scene.triangles.subarray(base, base + 9);
      const normal = cross3(sub3(readVec3(vertices, 1), readVec3(vertices, 0)), sub3(readVec3(vertices, 2), readVec3(vertices, 0)));
      count += dot3(direction, normal) > 0 ? 1 : -1;
      origin = add3(origin, scale3(direction, hit.t + RAY_EPS));
    }
    throw new Error('Volume containment traversal exceeded the scene boundary count.');
  };
  const shadowRng = createPcg32(0);
  sampler.initialVolumeFields = origin => volumeDomains.flatMap(domain =>
    isVolumeBoundary(scene.materials, domain.materialIndex) && volumeContainment(domain, origin) > 0
      ? [{ id: domain.id, field: fieldFor({ materialIndex: domain.materialIndex })! }] : []);
  sampler.transmittance = (from, direction, distance, rng = shadowRng) => {
    let origin = add3(from, scale3(direction, RAY_EPS));
    let remaining = Number.isFinite(distance) ? distance - 2 * RAY_EPS : Infinity;
    let tr: V3 = [1, 1, 1];
    for (let crossing = 0; crossing <= scene.triangleCount; crossing++) {
      if (remaining <= 0) break;
      const hit = traverse(scene, { origin, direction }, remaining, false);
      if (!hit) break;
      const surface = hitSurface(scene, hit, { origin, direction });
      if (!isVolumeBoundary(scene.materials, surface.materialIndex)) {
        const closure = closureFor(surface);
        const opacity = Math.max(0, Math.min(1, closure.opacity));
        const tint = unlitTint(closure);
        tr = [tr[0] * (1 - opacity + opacity * tint[0]),
          tr[1] * (1 - opacity + opacity * tint[1]),
          tr[2] * (1 - opacity + opacity * tint[2])];
        if (tr.every(value => value === 0)) return [0, 0, 0];
      }
      const step = hit.t + RAY_EPS;
      origin = add3(origin, scale3(direction, step));
      remaining -= step;
      if (crossing === scene.triangleCount) throw new Error('Volume transmittance traversal exceeded the scene boundary count.');
    }
    for (const domain of volumeDomains) {
      origin = add3(from, scale3(direction, RAY_EPS));
      remaining = Number.isFinite(distance) ? distance - 2 * RAY_EPS : Infinity;
      let count = volumeContainment(domain, origin);
      const field = fieldFor({ materialIndex: domain.materialIndex })!;
      if (!isVolumeBoundary(scene.materials, domain.materialIndex)) {
        if (count > 0) {
          const hit = traverse(scene, { origin, direction, minDistance: 0 }, remaining, false, domain);
          for (let instance = 0; instance < count; instance++) {
            const attenuation = volumeTransmittance(field, origin, direction, hit?.t ?? remaining, rng);
            tr = [tr[0] * attenuation[0], tr[1] * attenuation[1], tr[2] * attenuation[2]];
          }
        }
        continue;
      }
      for (let crossing = 0; crossing <= scene.triangleCount && remaining > 0; crossing++) {
        const hit = traverse(scene, { origin, direction, minDistance: 0 }, remaining, false, domain);
        const length = hit?.t ?? remaining;
        for (let instance = 0; instance < count; instance++) {
          const attenuation = volumeTransmittance(field, origin, direction, length, rng);
          tr = [tr[0] * attenuation[0], tr[1] * attenuation[1], tr[2] * attenuation[2]];
        }
        if (!hit) break;
        const base = hit.triangle * PT_TRIANGLE_FLOATS;
        const vertices = scene.triangles.subarray(base, base + 9);
        const normal = cross3(sub3(readVec3(vertices, 1), readVec3(vertices, 0)), sub3(readVec3(vertices, 2), readVec3(vertices, 0)));
        count += dot3(direction, normal) < 0 ? 1 : -1;
        const step = hit.t + RAY_EPS;
        origin = add3(origin, scale3(direction, step));
        remaining -= step;
        if (crossing === scene.triangleCount) throw new Error('Volume transmittance traversal exceeded the scene boundary count.');
      }
    }
    return tr;
  };
  if (scene.materials.some((weight, index) => index % PT_MATERIAL_FLOATS === 50 && weight > 0)) {
    sampler.sampleVolumeLight = (hit, rng) => {
      const light = sampleVolumeEmitter(scene.materials, scene.volumeData, hit.position, rng);
      if (!light) return null;
      const count = volumeDomains.filter(domain => domain.materialIndex === light.index)
        .reduce((sum, domain) => sum + Math.max(0, volumeContainment(domain, light.position)), 0);
      if (count === 0) return null;
      return { direction: light.direction, distance: light.distance, pdf: light.pdf, radiance: scale3(light.emission, count) };
    };
  }
  if (hasEnv) {
    sampler.environment = (): Vec3 => env;
  }
  return sampler;
}

/** Direct (next-event) lighting at a surface for the single distant light. */
export function directLighting(scene: PathTraceScene, hit: SurfaceHit, wo: Vec3): V3 {
  const sampler = createSceneSampler(scene);
  const ls = sampler.sampleLight(hit, () => 0.5);
  if (!ls || ls.pdf <= 0) return [0, 0, 0];
  if (sampler.occluded(hit.position, ls.direction, ls.distance)) return [0, 0, 0];
  const { value } = sampler.evalBsdf(hit, wo, ls.direction);
  const cos = Math.abs(dot3(hit.normal, ls.direction));
  return [
    (value[0] * ls.radiance[0] * cos) / ls.pdf,
    (value[1] * ls.radiance[1] * cos) / ls.pdf,
    (value[2] * ls.radiance[2] * cos) / ls.pdf,
  ];
}
