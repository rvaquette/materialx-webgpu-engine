import { describe, expect, it, vi } from 'vitest';
import {
  buildPathTraceUniform,
  pathTraceComputeWgsl,
  pathTraceClosureDispatch,
  pathTraceTile,
  pathTraceTileCount,
  PathTraceBackend,
  PT_COMPUTE_ENTRY,
  PT_BASE_UNIFORM_SIZE,
  PT_WORKGROUP_SIZE,
  pathTraceOpaqueScene,
} from '../../../src/render/pathtracing/compute.ts';
import type { PathTraceScene } from '../../../src/render/pathtracing/scene-buffers.ts';
import { IDENTITY4, inverse4, perspective4, orthographic4 } from '../../../src/scene/transforms.ts';
import { vector, type IrType } from '../../../src/compiler/ir.ts';
import { buildMaterialDispatch } from '../../../src/render/pathtracing/material-variant.ts';
import { evaluateSurfaceToLayered } from '../../../src/compiler/surface-eval.ts';
import { resolveSurface } from '../../../src/materialx/surface-graph.ts';
import type { ResolvedGraph, ResolvedNode } from '../../../src/materialx/graph.ts';
import { packLayeredMaterial } from '../../../src/render/pathtracing/material-record.ts';

/** standard_surface whose base_color is driven by a connected constant node. */
function brickGraph(): ResolvedGraph {
  const surfaceNode: ResolvedNode = {
    id: 'SR',
    category: 'standard_surface',
    type: 'surfaceshader',
    inputs: [
      { name: 'base_color', type: 'color3', source: { kind: 'connection', nodeId: 'brick' }, provenance: { namePath: '/mat/base_color' } },
    ],
    provenance: { namePath: '/mat/SR' },
  };
  const brick: ResolvedNode = {
    id: 'brick',
    category: 'constant',
    type: 'color3',
    inputs: [
      { name: 'value', type: 'color3', source: { kind: 'value', value: '0.661876, 0.19088, 0', type: 'color3' }, provenance: { namePath: '/mat/brick/value' } },
    ],
    provenance: { namePath: '/mat/brick' },
  };
  return {
    terminals: [{ name: 'surfaceshader', type: 'surfaceshader', nodeId: 'SR', provenance: { namePath: '/mat/SR' } }],
    nodes: new Map<string, ResolvedNode>([['SR', surfaceNode], ['brick', brick]]),
  };
}


function surfaceGraph(category: string, inputs: ResolvedNode['inputs'], upstream: ResolvedNode[]): ResolvedGraph {
  const surfaceNode: ResolvedNode = { id: 'SR', category, type: 'surfaceshader', inputs, provenance: { namePath: '/mat/SR' } };
  return {
    terminals: [{ name: 'surfaceshader', type: 'surfaceshader', nodeId: 'SR', provenance: { namePath: '/mat/SR' } }],
    nodes: new Map<string, ResolvedNode>([['SR', surfaceNode], ...upstream.map((node): [string, ResolvedNode] => [node.id, node])]),
  };
}

function fakeScene(): PathTraceScene {
  return {
    nodes: new Float32Array(),
    nodeCount: 0,
    triangles: new Float32Array(),
    triangleOrder: new Uint32Array(),
    triangleCount: 0,
    materials: new Float32Array(),
    materialCount: 0,
    triangleUv: new Float32Array(),
    triangleTangent: new Float32Array(),
    materialKeys: [],
    variantSources: [],
    camera: { viewProj: IDENTITY4, invViewProj: IDENTITY4, eye: [1, 2, 3], exposure: 0 },
    light: { direction: [0, 0, -1], color: [1, 0.5, 0.25], intensity: 4 },
    environment: { radiance: [0.1, 0.2, 0.3] },
    bounds: { min: [0, 0, 0], max: [0, 0, 0] },
  };
}

describe('pathTraceComputeWgsl', () => {
  it('specializes the scene roulette threshold but leaves it uniform by default', () => {
    const defaultShader = pathTraceComputeWgsl();
    expect(defaultShader).toContain('rouletteDepth >= i32(U.transport.y)');

    const specialized = pathTraceComputeWgsl({ rouletteDepth: 2 });
    expect(specialized).not.toContain('U.transport.y');
    expect(specialized).toContain('rouletteDepth >= i32(2)');
    expect(specialized).toContain('subsurfaceEvents >= i32(2)');
    expect(specialized).toContain('if (bounce >= i32(2))');
    expect(specialized).toContain('if (bounce >= i32(U.transport.x))');
  });

  it('rejects invalid roulette-depth specialization values', () => {
    expect(() => pathTraceComputeWgsl({ rouletteDepth: -1 })).toThrow(/roulette depth specialization/);
    expect(() => pathTraceComputeWgsl({ rouletteDepth: 1.5 })).toThrow(/roulette depth specialization/);
    expect(() => pathTraceComputeWgsl({ rouletteDepth: 0x80000000 })).toThrow(/roulette depth specialization/);
  });

  it('keeps SSS collisions and internal reflections outside the surface budget', () => {
    const shader = pathTraceComputeWgsl();
    expect(shader).toContain('if (!subsurfaceWalk && bounce >= i32(U.transport.x))');
    expect(shader).toContain('let rouletteDepth = select(bounce, subsurfaceEvents, subsurfaceWalk);');
    expect(shader).toContain('if (subsurfaceWalk) { subsurfaceEvents++; }');
    expect(shader).toContain('beta /= probability; environmentBeta /= probability;');
    expect(shader).not.toContain('for (var bounce = 0; bounce < 64;');
  });
  it('terminates SSS walks at 256 events before traversing another ray', () => {
    const shader = pathTraceComputeWgsl();
    expect(shader).toContain(
      'for (var pathStep = 0u; pathStep < 65536u; pathStep++) {\n'
      + '    if (subsurfaceWalk && subsurfaceEvents >= 256) { break; }',
    );
  });
  it('uses the DMFP fit, not mean radial distance, for Burley mode 2', () => {
    const shader = pathTraceComputeWgsl();
    expect(shader).toContain('return mx_sss_controls_burley_dmfp(lobe.color, radius);');
    expect(shader).toContain('vec3f(3.5) + 100.0 * squared * squared');
    expect(shader).not.toContain('return radius / 2.5;');
  });
  it('omits spatial Burley only when every graph and fallback excludes it', () => {
    const graph = brickGraph();
    const dispatch = buildMaterialDispatch([{ materialIndex: 0, graph, surface: resolveSurface(graph, {})! }]);
    const empty = packLayeredMaterial({ opacity: 1, lobes: [] });
    const noSubsurface = pathTraceClosureDispatch(dispatch, empty);
    const shader = pathTraceComputeWgsl({ dispatch, closureDispatch: noSubsurface, pruneUnusedFunctions: true });
    expect(shader).not.toContain('fn mx_sample_burley(');
    expect(shader).not.toContain('let exit = mx_sample_burley(');
    expect(shader).toContain('let attenuation = mx_spatial_base_attenuation(');

    const sss = packLayeredMaterial({
      opacity: 1, lobes: [{ kind: 'subsurface', weight: 1, color: [1, 0.5, 0.25] }],
    });
    const records = new Float32Array(empty.length + sss.length);
    records.set(sss, empty.length);
    const withFallback = pathTraceClosureDispatch(dispatch, records);
    expect(withFallback.kinds.has(7)).toBe(true);
    expect(pathTraceComputeWgsl({ dispatch, closureDispatch: withFallback, pruneUnusedFunctions: true }))
      .toContain('let exit = mx_sample_burley(');

    const editableGraph = surfaceGraph('standard_surface', [{
      name: 'subsurface', type: 'float', source: { kind: 'value', value: '0', type: 'float' },
      provenance: { namePath: '/mat/subsurface' },
    }], []);
    const surface = resolveSurface(editableGraph, {})!;
    const inputs = new Map(surface.inputs);
    inputs.set('subsurface', { ...inputs.get('subsurface')!, parameter: 'editableSubsurface' });
    const editableDispatch = buildMaterialDispatch([{
      materialIndex: 0, graph: editableGraph, surface: { ...surface, inputs },
    }]);
    const editable = pathTraceClosureDispatch(editableDispatch, empty);
    expect(editable.kinds.has(7)).toBe(true);
    const editableShader = pathTraceComputeWgsl({ dispatch: editableDispatch, closureDispatch: editable, pruneUnusedFunctions: true });
    expect(editableShader).not.toContain('let exit = mx_sample_burley(');
    expect(editableShader).toContain('mx_family_sss_medium(');
    expect(editableShader).toContain('case 7u:');

    delete editableDispatch.variants[0]!.features!.spatialSubsurface;
    const legacy = pathTraceClosureDispatch(editableDispatch, empty);
    expect(pathTraceComputeWgsl({ dispatch: editableDispatch, closureDispatch: legacy, pruneUnusedFunctions: true }))
      .toContain('let exit = mx_sample_burley(');

    delete dispatch.variants[0]!.features;
    const unknown = pathTraceClosureDispatch(dispatch, empty);
    expect(unknown.kinds.has(7)).toBe(true);
    expect(pathTraceComputeWgsl({ dispatch, closureDispatch: unknown, pruneUnusedFunctions: true }))
      .toContain('let exit = mx_sample_burley(');
    expect(pathTraceComputeWgsl({ pruneUnusedFunctions: true })).toContain('let exit = mx_sample_burley(');
  });
  it('retains spatial Burley transport for Lama SSS graph variants', () => {
    const graph = surfaceGraph('surface', [{
      name: 'bsdf', type: 'BSDF', source: { kind: 'connection', nodeId: 'skin' },
      provenance: { namePath: '/mat/bsdf' },
    }], [{
      id: 'skin', category: 'LamaSSS', type: 'BSDF', provenance: { namePath: '/mat/skin' },
      inputs: [
        { name: 'sssMode', type: 'integer', source: { kind: 'value', type: 'integer', value: '2' }, provenance: { namePath: '/mat/skin/sssMode' } },
        { name: 'sssRadius', type: 'color3', source: { kind: 'value', type: 'color3', value: '1,2,3' }, provenance: { namePath: '/mat/skin/sssRadius' } },
      ],
    }]);
    const dispatch = buildMaterialDispatch([{ materialIndex: 0, graph, surface: resolveSurface(graph, {})! }]);
    const closure = pathTraceClosureDispatch(dispatch, packLayeredMaterial({ opacity: 1, lobes: [] }));
    expect(closure.spatialSubsurface).toBe(true);
    expect(pathTraceComputeWgsl({ dispatch, closureDispatch: closure, pruneUnusedFunctions: true }))
      .toContain('let exit = mx_sample_burley(');
  });
  const src = pathTraceComputeWgsl({ unlitTransmission: false });
  it('keeps PCG sampling for the reference and Halton for viewer display AOVs', () => {
    expect(src).not.toContain('fn camera_jitter');
    expect(src).toContain('let jitter = vec2<f32>(rng_next(&state), rng_next(&state));');
    const viewer = pathTraceComputeWgsl({ displayAovs: true });
    expect(viewer).toContain('let sampleIndex = select(frameIndex * spp, u32(previous.w), adaptive);');
    expect(viewer).toContain('let jitter = camera_jitter(sampleIndex + i, pixel);');
    expect(viewer).not.toContain('pcgJitter');
    expect(viewer).toContain('batchM2 += batchDelta * (sampleLuminance - batchMeanLuminance);');
    expect(viewer).toContain('oldM2 + batchM2 + delta * delta * count * sampleCount / totalCount');
  });
  it('only skips converged pixels in the opt-in display path and seeds by their actual sample count', () => {
    const viewer = pathTraceComputeWgsl({ displayAovs: true, pruneUnusedFunctions: true });
    expect(viewer).toContain('fn mx_adaptive_sample(');
    expect(viewer).toContain('if (adaptive && !mx_adaptive_sample(');
    expect(viewer).toContain('select(frameIndex, u32(previous.w), adaptive) + 1u');
    expect(src).not.toContain('mx_adaptive_sample');
    expect(src).toContain('pcg_hash(pixel + 0x9e3779b9u * (frameIndex + 1u))');
  });
  it('covers partial tiles with the fixed production workgroup', () => {
    const backend = new PathTraceBackend({} as GPUDevice);
    expect(backend.workgroupCount(33, 17)).toEqual([5, 3]);
    expect(PathTraceBackend.workgroupCount(33, 17)).toEqual([5, 3]);
  });

  it('removes only functions not reachable from the compute entry point', () => {
    const original = pathTraceComputeWgsl({ analyticLights: true, opaque: true, unlitTransmission: false });
    const pruned = pathTraceComputeWgsl({ analyticLights: true, opaque: true, unlitTransmission: false, pruneUnusedFunctions: true });
    expect(pruned.length).toBeLessThan(original.length);
    expect(pruned).not.toContain('fn mx_hit_closure(');
    expect(pruned).toContain('fn mx_path_trace(');
    expect(pruned).toContain('fn mx_visibility(');
    const functionBodies = /fn\s+(\w+)\s*\([^]*?\n}/g;
    for (const match of pruned.matchAll(functionBodies)) expect(original).toContain(match[0]);
  });

  it('only specializes shadows when every material is proven opaque', () => {
    const opaque = packLayeredMaterial({ opacity: 1, lobes: [] });
    expect(pathTraceOpaqueScene(buildMaterialDispatch([]), opaque)).toBe(true);
    const alpha = packLayeredMaterial({ opacity: 0.5, lobes: [] });
    expect(pathTraceOpaqueScene(buildMaterialDispatch([]), alpha)).toBe(false);
    const graph = brickGraph();
    const dispatch = buildMaterialDispatch([{ materialIndex: 0, graph, surface: resolveSurface(graph, {})! }]);
    expect(pathTraceOpaqueScene(dispatch, opaque)).toBe(true);
    delete dispatch.variants[0]!.features;
    expect(pathTraceOpaqueScene(dispatch, opaque)).toBe(false);
    const shader = pathTraceComputeWgsl({ opaque: true });
    const visibility = shader.slice(shader.indexOf('fn mx_visibility'), shader.indexOf('fn integrate'));
    expect(visibility).toContain('true).hitAny');
    expect(visibility).not.toContain('mx_hit_closure');
    expect(shader).toContain('leftT <= rightT');
  });
  it('disables fuzz only with complete graph metadata and no record fallback fuzz', () => {
    const graph = brickGraph();
    const dispatch = buildMaterialDispatch([{ materialIndex: 0, graph, surface: resolveSurface(graph, {})! }]);
    const record = packLayeredMaterial({ opacity: 1, lobes: [] });
    expect(pathTraceClosureDispatch(dispatch, record).fuzz).toBe(false);
    delete dispatch.variants[0]!.features!.fuzz;
    expect(pathTraceClosureDispatch(dispatch, record).fuzz).toBe(true);
    dispatch.variants[0]!.features!.fuzz = false;
    const fallback = packLayeredMaterial({ opacity: 1, lobes: [], fuzz: { weight: 0.5, color: [1, 1, 1], roughness: 0.5 } });
    const records = new Float32Array(record.length + fallback.length);
    records.set(fallback, record.length);
    expect(pathTraceClosureDispatch(dispatch, records).fuzz).toBe(true);
    expect(pathTraceClosureDispatch(buildMaterialDispatch([]), fallback).fuzz).toBe(true);
  });

  it('specializes coat and exact conductor only when graph and fallback records prove them absent', () => {
    const graph = surfaceGraph('disney_principled', [
      { name: 'metallic', type: 'float', source: { kind: 'value', value: '1', type: 'float' }, provenance: { namePath: '/mat/metallic' } },
    ], []);
    const dispatch = buildMaterialDispatch([{ materialIndex: 0, graph, surface: resolveSurface(graph, {})! }]);
    const empty = packLayeredMaterial({ opacity: 1, lobes: [] });
    const spec = pathTraceClosureDispatch(dispatch, empty);
    expect(spec).toMatchObject({ coat: false, exactConductor: false });
    const compact = pathTraceComputeWgsl({ dispatch, closureDispatch: spec, pruneUnusedFunctions: true });
    expect(compact).not.toContain('fn mx_conductor_exact_eval(');
    expect(compact).toContain('return mx_closure_base_eval(c, wo, wi);');
    expect(compact).not.toContain('let coated = c.hasCoat');

    delete dispatch.variants[0]!.features!.exactConductor;
    expect(pathTraceClosureDispatch(dispatch, empty).exactConductor).toBe(true);
    dispatch.variants[0]!.features!.exactConductor = false;
    const legacy = dispatch.variants[0]!.features!;
    Reflect.deleteProperty(legacy, 'coat');
    expect(pathTraceClosureDispatch(dispatch, empty).coat).toBe(true);
    legacy.coat = false;

    const fallback = packLayeredMaterial({
      opacity: 1,
      coat: { weight: 0.5, color: [1, 1, 1], roughness: 0.2, ior: 1.5 },
      lobes: [{ kind: 'conductor', weight: 1, color: [1, 1, 1], conductorEta: [0.2, 0.3, 0.4] }],
    });
    const records = new Float32Array(empty.length + fallback.length);
    records.set(fallback, empty.length);
    const fullSpec = pathTraceClosureDispatch(dispatch, records);
    expect(fullSpec).toMatchObject({ coat: true, exactConductor: true });
    const full = pathTraceComputeWgsl({ dispatch, closureDispatch: fullSpec, pruneUnusedFunctions: true });
    expect(full).toContain('if (lobe.ior > 0.5) { return mx_conductor_exact_eval');
    expect(full).toContain('let coated = c.hasCoat');
    const iorFallback = packLayeredMaterial({
      opacity: 1, lobes: [{ kind: 'conductor', weight: 1, color: [1, 1, 1], ior: 1.5 }],
    });
    expect(pathTraceClosureDispatch(buildMaterialDispatch([]), iorFallback).exactConductor).toBe(true);
  });

  it('specializes lobe dispatch without dropping constant-record or graph material features', () => {
    const graph = brickGraph();
    const dispatch = buildMaterialDispatch([{ materialIndex: 0, graph, surface: resolveSurface(graph, {})! }]);
    const fallback = packLayeredMaterial({
      opacity: 1,
      lobes: [{ kind: 'dielectric_transmission', weight: 1, color: [1, 1, 1], ior: 1.5 }],
      thinFilm: { weight: 1, thickness: 400, ior: 1.3 },
    });
    const records = new Float32Array(fallback.length * 2);
    records.set(fallback, fallback.length);
    const spec = pathTraceClosureDispatch(dispatch, records);
    expect(spec.thinFilm).toBe(true);
    expect(spec.kinds.has(8)).toBe(true);
    dispatch.variants[0]!.features!.lobeKinds.forEach(kind => expect(spec.kinds.has(kind)).toBe(true));
    const compact = pathTraceClosureDispatch(dispatch, records.subarray(0, fallback.length));
    expect(compact.thinFilm).toBe(false);
    expect(compact.kinds.has(8)).toBe(false);
    const shader = pathTraceComputeWgsl({ dispatch, closureDispatch: compact });
    expect(shader).not.toContain('case 8u: { return mx_dielectric_transmission_eval(ctx, wi); }');
    expect(shader).not.toContain('if (lobe.anisotropy <= 0.0) { return mx_microfacet_eval_tf');
    expect(shader).toContain('case 3u: { return mx_dielectric_reflection_eval(ctx, wi); }');
  });

  it('traces diffuse environment visibility instead of filling alpha-mask cavities with unoccluded SH', () => {
    const shader = pathTraceComputeWgsl({ environment: true, unlitTransmission: false });
    expect(shader).toContain('let shFuzz = c.hasFuzz != 0u && c.fuzz.weight > 0.0;');
    expect(shader).toMatch(/if \(shFuzz\) \{\s+let diffE = mx_sh_irradiance/);
    expect(shader).toContain('let parts = mx_closure_eval_parts(c, wo, neeLocal);');
    expect(shader).toContain('neeDirection = wiW;');
    expect(shader).toContain('visibility = mx_visibility(pos + neeDirection * RAY_EPS, neeDirection, neeDistance);');
    expect(shader).toContain('diffuseBounce = splitFuzzEnvironment && mx_closure_sampled_is_diffuse(c, wo, u.z);');
  });

  it('treats alpha rejection as a null event before emission and preserves MIS state', () => {
    const start = src.indexOf('let opacity = clamp(c.opacity');
    const end = src.indexOf('if (mx_closure_has_dispersion', start);
    const nullEvent = src.slice(start, end);
    expect(nullEvent).toContain('rng_next(state) >= opacity');
    expect(nullEvent).toContain('ro = pos + rd * RAY_EPS;');
    expect(nullEvent).toContain('continue;');
    expect(nullEvent).not.toContain('beta =');
    expect(nullEvent).not.toContain('specularBounce =');
    expect(start).toBeLessThan(src.indexOf('if (c.hasEmission != 0u)'));
    expect(src).toContain('visibility = visibility * (1.0 - mx_hit_opacity(hit, pos, direction));');
    expect(src).toContain('neeDirection = toLight;');
  });

  it('emits one visibility, BSDF evaluation and layering attenuation site for all strategies', () => {
    for (const shader of [src, pathTraceComputeWgsl({ environment: true, analyticLights: true, unlitTransmission: false })]) {
      const integrate = shader.slice(shader.indexOf('fn integrate('));
      expect(integrate.match(/mx_visibility\(/g)).toHaveLength(1);
      expect(integrate.match(/mx_closure_eval_parts\(/g)).toHaveLength(1);
      expect(integrate.match(/mx_spatial_base_attenuation\(/g)).toHaveLength(1);
      expect(integrate.match(/mx_closure_sample_pick\(/g)).toHaveLength(1);
      expect(integrate).not.toContain('mx_closure_sample(');
      expect(integrate).toContain('for (var strategy = 0u; strategy < 3u; strategy++)');
    }
  });

  it('evaluates alpha visibility from opacity only, never rebuilding the hit closure', () => {
    const sliceFn = (shader: string, name: string) => shader.slice(shader.indexOf(`fn ${name}(`), shader.indexOf('\n}\n', shader.indexOf(`fn ${name}(`)));
    const visibility = (shader: string) => shader.slice(shader.indexOf('fn mx_visibility('), shader.indexOf('fn integrate('));
    // Packed-record fallback (with and without baked textures, which never alter opacity).
    for (const shader of [src, pathTraceComputeWgsl({ textures: true })]) {
      expect(visibility(shader)).not.toContain('mx_hit_closure');
      expect(sliceFn(shader, 'mx_hit_opacity')).toContain('return clamp(mx_material_opacity(tri_material(hit.tri)), 0.0, 1.0);');
    }
    const textured = surfaceGraph('gltf_pbr', [
      { name: 'alpha_mode', type: 'integer', source: { kind: 'value', value: '1', type: 'integer' }, provenance: { namePath: '/mat/alpha_mode' } },
      { name: 'alpha', type: 'float', source: { kind: 'connection', nodeId: 'alphaTex' }, provenance: { namePath: '/mat/alpha' } },
    ], [{ id: 'alphaTex', category: 'image', type: 'float', provenance: { namePath: '/mat/alphaTex' }, inputs: [
      { name: 'file', type: 'filename', source: { kind: 'value', value: 'alpha.png', type: 'filename' }, provenance: { namePath: '/mat/file' } },
    ] }]);
    const brick = brickGraph();
    // Mixed scene: textured alpha (varyings), constant graph and record fallback.
    const mixed = buildMaterialDispatch([
      { materialIndex: 0, graph: textured, surface: resolveSurface(textured, {})! },
      { materialIndex: 1, graph: brick, surface: resolveSurface(brick, {})! },
    ]);
    const shader = pathTraceComputeWgsl({ dispatch: mixed });
    const hitOpacity = sliceFn(shader, 'mx_hit_opacity');
    expect(hitOpacity).toContain('if (mx_material_opacity_reads_varyings(matId)) {');
    expect(hitOpacity).toContain('vary = mx_hit_varyings(hit, pos, surface_hit_normal(hit), normalize(-rd));');
    expect(hitOpacity).toContain('return mx_eval_material_opacity(matId, vary);');
    expect(hitOpacity.match(/mx_eval_material_opacity\(/g)).toHaveLength(1);
    expect(visibility(shader)).not.toContain('mx_hit_closure');
    expect(shader).toContain(mixed.opacityDispatcherWgsl);
    expect(shader).toContain('fn mx_surface_opacity_0(vary: MxVaryings) -> f32 {');
    expect(shader).toContain('case 1u: { return mx_surface_opacity_1(vary); }');
    const pruned = pathTraceComputeWgsl({ dispatch: mixed, pruneUnusedFunctions: true });
    expect(pruned).not.toContain('fn mx_hit_closure(');
    expect(pruned).toContain('fn mx_eval_material_opacity(');
    expect(pruned).toContain('fn mx_eval_material(');
    // Constant-only opacity skips varyings interpolation for shadow rays.
    const constant = buildMaterialDispatch([{ materialIndex: 0, graph: brick, surface: resolveSurface(brick, {})! }]);
    expect(constant.opacityReadsVaryings).toBe(false);
    const constantOpacity = sliceFn(pathTraceComputeWgsl({ dispatch: constant }), 'mx_hit_opacity');
    expect(constantOpacity).not.toContain('mx_hit_varyings');
    expect(constantOpacity).toContain('var vary: MxVaryings;');
    // The proven-opaque any-hit specialization is unchanged.
    expect(visibility(pathTraceComputeWgsl({ dispatch: constant, opaque: true }))).toContain('true).hitAny');
  });

  it('shares the alpha evaluator across the first and subsequent shadow hits', () => {
    const visibility = src.slice(src.indexOf('fn mx_visibility('), src.indexOf('fn mx_alpha_visibility('));
    const loop = visibility.indexOf('for (var layer = 0u; layer < 128u; layer++)');
    const first = visibility.slice(0, loop);
    expect(loop).toBeGreaterThan(0);
    expect(first).toContain('var hit = traverse(origin, direction, distance, false);');
    expect(first).toContain('if (!hit.hitAny) { return 1.0; }');
    expect(visibility.match(/mx_hit_opacity\(/g)).toHaveLength(1);
    expect(visibility.slice(loop)).toContain('if (layer == 127u) { break; }');
    expect(visibility.slice(loop)).toContain('distance - dot(ro - origin, direction)');
    expect(visibility.slice(loop)).toContain('visibility = visibility * (1.0 - mx_hit_opacity(hit, pos, direction));');
    expect(visibility.slice(loop)).toContain('if (!hit.hitAny) { return visibility; }');
    expect(visibility.trim()).toMatch(/return 0\.0;\s*}$/);
  });

  it('samples one hero wavelength per path for dispersion and reuses it across interfaces', () => {
    expect(src).toContain('var wavelength = 0.0;');
    expect(src).toContain('if (mx_closure_has_dispersion(c) && wavelength == 0.0)');
    expect(src).toContain('let spectral = mx_sample_dispersion_wavelength(rng_next(state));');
    expect(src).toContain('beta = beta * spectral.xyz;');
    expect(src).toContain('if (wavelength > 0.0) { c = mx_closure_spectral_wavelength(c, wavelength); }');
  });

  it('uses the graph normal for shading while retaining geometric normals for hit varyings', () => {
    const shader = pathTraceComputeWgsl({ environment: true });
    expect(shader).toContain('var geometricNormal = surface_hit_geometric_normal(hit);');
    expect(shader).toContain('let authoredNormal = mx_closure_shading_normal(c, n);');
    expect(shader).toContain('let shadingNormal = mx_closure_oriented_normal(c, authoredNormal, -rd);');
    expect(shader).toContain('let frame = mx_closure_frame(c, shadingNormal, basis(shadingNormal));');
    expect(shader).toContain('mx_sh_irradiance(shadingNormal)');
    expect(shader).toContain('let cosS = abs(dot(shadingNormal, wiWorld));');
  });

  it('excludes SH-lit fuzz from the throughput of environment misses for mixed BSDF samples', () => {
    const shader = pathTraceComputeWgsl({ environment: true });
    expect(shader).toContain('mx_closure_diffuse_albedo(c, wo)');
    expect(shader).toContain('environmentBeta = beta * bsGlossy * cosS / bs.pdf;');
    expect(shader).toContain('bsGlossy = glossy;');
    expect(shader).toContain('let missBeta = select(beta, environmentBeta, splitFuzzEnvironment);');
    expect(shader).toContain('radiance = radiance + missBeta *');
    expect(shader).toContain('environmentBeta = environmentBeta * ms.weight;');
    expect(shader).toContain('environmentBeta = environmentBeta / q;');
    expect(src).not.toContain('environmentBeta = beta * bsGlossy');
    const integrate = shader.slice(shader.indexOf('fn integrate('));
    expect(integrate).not.toContain('mx_closure_specular_eval(');
    expect(integrate).toContain('glossy = parts.glossy.value;');
    expect(integrate.match(/mx_closure_eval_parts\(/g)).toHaveLength(1);
  });

  it('declares the compute entry point and workgroup tile', () => {
    expect(src).toContain(`fn ${PT_COMPUTE_ENTRY}`);
    expect(src).toContain(`@workgroup_size(${PT_WORKGROUP_SIZE}, ${PT_WORKGROUP_SIZE}, 1)`);
    expect(src).toContain('@compute');
  });

  it('weights progressive accumulation by the samples in each dispatch', () => {
    expect(src).toContain('let sampleCount = f32(spp);');
    expect(src).toContain('let totalCount = count + sampleCount;');
    expect(src).toContain('sample * sampleCount');
    const aovShader = pathTraceComputeWgsl({ displayAovs: true });
    expect(aovShader).toContain('(oldCoverage * count + hits * sampleCount) / totalCount');
  });

  it('includes BVH traversal, the shared closure library and the integrator', () => {
    expect(src).toContain('fn traverse(');
    expect(src).toContain('fn intersect_tri(');
    // T057d: the inline seven-parameter surface block is gone; the megakernel
    // rebuilds the LayeredClosure and calls the shared closure library.
    expect(src).not.toContain('fn surface_eval(');
    expect(src).not.toContain('fn surface_sample(');
    expect(src).not.toContain('fn load_surface(');
    expect(src).not.toContain('struct Surface {');
    expect(src).toContain('struct LayeredClosure {');
    expect(src).toContain('fn mx_material_closure(');
    expect(src).toContain('fn mx_closure_eval(');
    expect(src).toContain('fn mx_closure_pdf(');
    expect(src).toContain('fn mx_closure_sample(');
    expect(src).toContain('fn integrate(');
    expect(src).toContain('fn power_heuristic(');
    expect(src).toContain('fn pcg_hash(');
  });

  it('uses orthographic per-pixel camera rays matching the raster projection', () => {
    expect(src).toContain('struct MxCameraRay {');
    expect(src).toContain('let near = U.invViewProj * vec4<f32>(ndc, 0.0, 1.0);');
    expect(src).toContain('ray.direction = normalize(far.xyz / far.w - ray.origin);');
    expect(src).toContain('integrate(ray.origin, ray.direction, ray.backgroundDirection, &state)');
    expect(src).not.toContain('normalize(world - U.eye.xyz)');
  });

  it('unprojects an interior depth to keep wide-clipping camera rays finite in f32', () => {
    expect(src).toContain('let far = U.invViewProj * vec4<f32>(ndc, 0.5, 1.0);');
    const perspective = new Float32Array(inverse4(perspective4(40 * Math.PI / 180, 1, 0.001, 1_000_000)));
    const wAt = (depth: number) => Math.fround(Math.fround(perspective[11]! * depth) + perspective[15]!);
    expect(wAt(1)).toBe(0);
    expect(wAt(0.5)).not.toBe(0);
    for (const projection of [perspective, new Float32Array(inverse4(orthographic4(-1, 1, -1, 1, 0.001, 1_000_000)))]) {
      const point = (z: number) => {
        const w = Math.fround(Math.fround(projection[11]! * z) + projection[15]!);
        return [0, 1, 2].map(row => Math.fround(Math.fround(projection[8 + row]! * z) + projection[12 + row]!) / w);
      };
      const near = point(0), middle = point(0.5);
      expect([...near, ...middle].every(Number.isFinite)).toBe(true);
      expect(middle[2]!).toBeLessThan(near[2]!);
    }
  });

  it('wires NEE + MIS on the generated stack (environment next-event estimation)', () => {
    // T057e: the integrator mirrors integratePath -- it carries the MIS state and
    // weights the environment via the power heuristic instead of "no MIS".
    expect(src).not.toContain('unit pdf, no MIS');
    expect(src).toContain('var specularBounce');
    expect(src).toContain('var bsdfPdf');
    expect(src).toContain('mx_cosine_hemisphere(');
    // Both strategies feed the power heuristic (NEE direction and BSDF continuation).
    expect(src).toContain('neePdf = envPdf;');
    expect(src).toContain('power_heuristic(1.0, neeMisPdf, 1.0, ev.pdf)');
    expect(src).toContain('power_heuristic(1.0, bsdfPdf, 1.0, envPdf)');
  });

  it('restarts the per-pixel sample sequence for every sample index', () => {
    for (const shader of [src, pathTraceComputeWgsl({ displayAovs: true })]) {
      const entry = shader.slice(shader.indexOf('fn mx_path_trace('));
      expect(entry.indexOf('mx_begin_sample(pixel,')).toBeGreaterThan(entry.indexOf('for (var i = 0u; i < spp;'));
      expect(entry.indexOf('mx_begin_sample(pixel,')).toBeLessThan(entry.indexOf('integrate('));
    }
    expect(pathTraceComputeWgsl({ displayAovs: true })).toContain('mx_begin_sample(pixel, sampleIndex + i);');
  });

  it('binds the scene storage buffers and the accumulation buffer', () => {
    expect(src).toContain('var<storage, read> nodes');
    expect(src).toContain('var<storage, read> tris');
    expect(src).toContain('var<storage, read> triOrder');
    expect(src).toContain('var<storage, read> materials');
    expect(src).toContain('var<storage, read_write> accum');
  });

  it('accumulates progressively with a running mean keyed by frame', () => {
    expect(src).toContain('accum[pixel]');
    expect(src).toContain('prev.w');
  });
});

describe('pathTraceComputeWgsl participating media (increment 4)', () => {
  const src = pathTraceComputeWgsl();

  it('emits the homogeneous-medium helpers and the HG phase sampler', () => {
    expect(src).toContain('struct MxMedium {');
    expect(src).toContain('fn mx_absorbing_medium(');
    expect(src).toContain('fn mx_subsurface_medium(');
    expect(src).toContain('fn mx_single_scatter_albedo(');
    expect(src).toContain('fn mx_extinction_from_mfp(');
    expect(src).toContain('fn mx_sample_homogeneous(');
    expect(src).toContain('fn mx_sample_hg(');
  });

  it('derives the interior medium from the packed closure flags', () => {
    expect(src).toContain('const MX_LOBE_HAS_ATTENUATION');
    expect(src).toContain('const MX_LOBE_HAS_SUBSURFACE_RADIUS');
    expect(src).toContain('c.hasInterior = 1u;');
    expect(src).toContain('interiorSigmaA: vec3f,');
  });

  it('runs free-flight sampling and toggles the medium on transmission', () => {
    expect(src).toContain('var inMedium = false;');
    expect(src).toContain('mx_sample_homogeneous(medium, tMax, state)');
    expect(src).toContain('mx_sample_hg(-rd, g');
    expect(src).toContain('(wo.z > 0.0) != (bs.wi.z > 0.0)');
    expect(src).toContain('medium = MxMedium(c.interiorSigmaA, c.interiorSigmaS, c.interiorG);');
  });
});

describe('pathTraceComputeWgsl varyings (T057h)', () => {
  it('omits the varyings machinery by default', () => {
    const src = pathTraceComputeWgsl();
    expect(src).not.toContain('struct MxVaryings');
    expect(src).not.toContain('fn mx_hit_varyings(');
    expect(src).not.toContain('var<storage, read> triUv');
  });

  it('emits the MxVaryings struct, UV binding and the barycentric hit builder', () => {
    const primvarFields = new Map<string, IrType>([['st', vector(2)]]);
    const src = pathTraceComputeWgsl({ varyings: { primvarFields, extraInputs: new Map() } });
    // Struct and the UV source it interpolates from.
    expect(src).toContain('struct MxVaryings');
    expect(src).toContain('v_st: vec2f,');
    expect(src).toContain('@group(0) @binding(6) var<storage, read> triUv : array<f32>;');
    expect(src).toContain('const UV_STRIDE : u32 = 6u;');
    // Barycentric interpolation of the per-triangle UVs.
    expect(src).toContain('fn mx_hit_uv(');
    expect(src).toContain('let w = 1.0 - h.u - h.v;');
    // Builder fills the standard fields and mirrors st onto the interpolated UV.
    expect(src).toContain('fn mx_hit_varyings(h : Hit, pos : vec3<f32>, n : vec3<f32>, viewDir : vec3<f32>) -> MxVaryings');
    expect(src).toContain('vary.texcoord = uv;');
    expect(src).toContain('vary.v_st = uv;');
    expect(src).toContain('vary.tangent = tang;');
    expect(src).toContain('vary.frontFacing = select(-1.0, 1.0, dot(surface_hit_geometric_normal(h), viewDir) >= 0.0);');
  });

  it('keeps constant shading until T057i wires the dispatcher', () => {
    const primvarFields = new Map<string, IrType>([['st', vector(2)]]);
    const src = pathTraceComputeWgsl({ varyings: { primvarFields, extraInputs: new Map() } });
    expect(src).toContain('fn mx_material_closure(');
    expect(src).not.toContain('mx_eval_material');
  });
});

describe('pathTraceComputeWgsl tangent frame (T057l)', () => {
  it('binds the per-triangle tangent buffer and interpolates the hit tangent', () => {
    const primvarFields = new Map<string, IrType>([['st', vector(2)]]);
    const src = pathTraceComputeWgsl({ varyings: { primvarFields, extraInputs: new Map() } });
    expect(src).toContain('@group(0) @binding(7) var<storage, read> triTangent : array<f32>;');
    expect(src).toContain('const TAN_STRIDE : u32 = 12u;');
    expect(src).toContain('fn mx_tri_tangent(tri : u32, slot : u32) -> vec4<f32>');
    expect(src).toContain('fn mx_hit_tangent(h : Hit) -> vec4<f32>');
    // Empty buffer -> keep the branchless basis tangent (graceful fallback).
    expect(src).toContain('if (arrayLength(&triTangent) < TAN_STRIDE)');
    expect(src).toContain('let tang = select(f[0], normalize(projectedTangent), hasT);');
    expect(src).toContain('let hasT = dot(projectedTangent, projectedTangent) > 1.0e-10;');
    expect(src).toContain('vary.bitangent = select(f[1], normalize(cross(n, tang)) * select(1.0, -1.0, tangentWithSign.w < 0.0), hasT);');
  });
});

describe('pathTraceComputeWgsl material dispatcher (T057i4)', () => {
  function brickDispatch() {
    const graph = brickGraph();
    const surface = resolveSurface(graph, {})!;
    expect(surface).not.toBeNull();
    return { graph, surface, dispatch: buildMaterialDispatch([{ materialIndex: 0, graph, surface }]) };
  }

  it('emits the variant fill function and the mx_eval_material switch', () => {
    const { dispatch } = brickDispatch();
    const src = pathTraceComputeWgsl({ dispatch });
    expect(src).toContain('fn mx_surface_layered_0(vary: MxVaryings)');
    expect(src).toContain('fn mx_eval_material(matId: u32, vary: MxVaryings) -> LayeredClosure');
    expect(src).toContain('case 0u: { return mx_surface_layered_0(vary); }');
    // Non-graph materials fall back to the packed constant record.
    expect(src).toContain('default: { return mx_material_closure(matId); }');
  });

  it('switches the integrator onto mx_eval_material at the interpolated varyings', () => {
    const { dispatch } = brickDispatch();
    const src = pathTraceComputeWgsl({ dispatch });
    expect(src).toContain('let vary = mx_hit_varyings(hit, pos, n, normalize(-rd));');
    expect(src).toContain('var c = mx_eval_material(tri_material(hit.tri), vary);');
    // The dispatch path always emits the varyings machinery it consumes.
    expect(src).toContain('struct MxVaryings');
    expect(src).toContain('@group(0) @binding(6) var<storage, read> triUv : array<f32>;');
  });

  it('bakes the evaluated brick base_color so device matches the CPU oracle', () => {
    const { graph, surface, dispatch } = brickDispatch();
    const src = pathTraceComputeWgsl({ dispatch });
    // The procedural brick_color folds to a constant in the variant WGSL...
    expect(src).toContain('0.661876');
    expect(src).toContain('0.19088');
    // ...matching the CPU oracle's evaluated diffuse base_color.
    const closure = evaluateSurfaceToLayered(graph, surface);
    const diffuse = closure.lobes.find((l) => l.kind === 'burley_diffuse')!;
    expect(diffuse.color[0]).toBeCloseTo(0.661876, 5);
    expect(diffuse.color[1]).toBeCloseTo(0.19088, 5);
  });

  it('declares no MxUniforms block while surface lowering bakes constants (T057i3 note)', () => {
    const { dispatch } = brickDispatch();
    expect(dispatch.uniforms).toEqual([]);
    const src = pathTraceComputeWgsl({ dispatch });
    expect(src).not.toContain('struct MxUniforms');
  });
});


describe('pathTraceComputeWgsl texture registry (T057j)', () => {
  /** standard_surface whose base_color samples an image node reading `file`. */
  function imageGraph(file: string): ResolvedGraph {
    const tex: ResolvedNode = {
      id: 'tex',
      category: 'image',
      type: 'color3',
      inputs: [
        { name: 'file', type: 'filename', source: { kind: 'value', value: file, type: 'filename' }, provenance: { namePath: '/mat/tex/file' } },
      ],
      provenance: { namePath: '/mat/tex' },
    };
    const surfaceNode: ResolvedNode = {
      id: 'SR',
      category: 'standard_surface',
      type: 'surfaceshader',
      inputs: [
        { name: 'base_color', type: 'color3', source: { kind: 'connection', nodeId: 'tex' }, provenance: { namePath: '/mat/base_color' } },
      ],
      provenance: { namePath: '/mat/SR' },
    };
    return {
      terminals: [{ name: 'surfaceshader', type: 'surfaceshader', nodeId: 'SR', provenance: { namePath: '/mat/SR' } }],
      nodes: new Map<string, ResolvedNode>([['SR', surfaceNode], ['tex', tex]]),
    };
  }

  function imageDispatch(files: readonly string[]) {
    const sources = files.map((file, i) => {
      const graph = imageGraph(file);
      const surface = resolveSurface(graph, {})!;
      expect(surface).not.toBeNull();
      return { materialIndex: i, graph, surface };
    });
    return buildMaterialDispatch(sources);
  }

  it('emits the registry texture and sampler binding declarations', () => {
    const dispatch = imageDispatch(['brick.png']);
    const src = pathTraceComputeWgsl({ dispatch });
    expect(src).toContain('@group(1) @binding(0) var m0_tex_tex: texture_2d<f32>;');
    expect(src).toContain('@group(2) @binding(0) var m0_samp_tex: sampler;');
  });

  it('dimensions the bindings to every material at once', () => {
    const dispatch = imageDispatch(['brick.png', 'wood.png']);
    const src = pathTraceComputeWgsl({ dispatch });
    expect(src).toContain('@group(1) @binding(0) var m0_tex_tex: texture_2d<f32>;');
    expect(src).toContain('@group(1) @binding(1) var m1_tex_tex: texture_2d<f32>;');
    expect(src).toContain('@group(2) @binding(0) var m0_samp_tex: sampler;');
    expect(src).not.toContain('m1_samp_tex');
  });

  it('shares image bindings and remaps every material sampling reference', () => {
    const dispatch = imageDispatch(['brick.png', 'brick.png']);
    expect(dispatch.textureRegistry.images).toEqual(['brick.png']);
    expect(dispatch.textureRegistry.textureImage).toEqual([0]);
    expect(dispatch.textures).toHaveLength(1);
    const src = pathTraceComputeWgsl({ dispatch });
    expect(src).not.toMatch(/\bm1_tex_tex\b|\bm1_samp_tex\b/);
  });

  it('emits no texture bindings when no material samples an image', () => {
    const graph = brickGraph();
    const surface = resolveSurface(graph, {})!;
    const dispatch = buildMaterialDispatch([{ materialIndex: 0, graph, surface }]);
    const src = pathTraceComputeWgsl({ dispatch });
    expect(dispatch.textures).toEqual([]);
    expect(src).not.toContain('texture_2d<f32>');
  });

  it('wires the variant texture sampling to the registry texture/sampler slots (T057k)', () => {
    const dispatch = imageDispatch(['brick.png']);
    const src = pathTraceComputeWgsl({ dispatch });
    // The lowered image node samples its own slot at the interpolated st primvar.
    // The megakernel is a compute pipeline, so it must sample an explicit LOD
    // (textureSample is fragment-only).
    expect(src).toContain('textureSampleLevel(m0_tex_tex, m0_samp_tex');
    expect(src).toContain('vary.v_st');
  });
});


describe('buildPathTraceUniform layout', () => {
  it('enables adaptive sampling without changing the existing transport fields', () => {
    const scene = fakeScene();
    const uniform = buildPathTraceUniform(scene, 7, 1, 128, 128);
    const adaptive = buildPathTraceUniform(scene, 7, 1, 128, 128, 0, undefined, undefined, true);
    const transmission = buildPathTraceUniform(scene, 7, 1, 128, 128, 0, undefined, undefined, false, 'transmission');
      const custom = buildPathTraceUniform(scene, 7, 1, 128, 128, 0, undefined, undefined, false, 'custom:mask:material_mask:7');
      expect(custom[83]).toBe(13);
      expect(custom[109]).toBe(7);
    const target = buildPathTraceUniform(scene, 7, 1, 128, 128, 0, undefined, undefined, true, 'beauty', 0.125);
    expect(uniform[82]).toBe(0);
    expect(adaptive[82]).toBe(1);
    expect(uniform[83]).toBe(0);
    expect(transmission[83]).toBe(6);
    expect(uniform[75]).toBeCloseTo(0.05);
    expect(target[75]).toBe(0.125);
    adaptive[82] = 0;
    expect(adaptive).toEqual(uniform);
  });
  it.each([false, true])('disables all environment transport without changing other lights (textured=%s)', hasTexture => {
    const scene = fakeScene();
    scene.environment = {
      radiance: [1, 2, 3], hasTexture, intensity: 3, tint: [0.3, 0.6, 0.9],
      sh: new Float32Array(27).fill(2), envResX: 4, envResY: 2, envTotalSum: 8,
    };
    const enabled = buildPathTraceUniform(scene, 0, 1, 256, 256);
    scene.environment.enabled = false;
    const disabled = buildPathTraceUniform(scene, 0, 1, 256, 256);
    expect([...disabled.slice(28, 32)]).toEqual([0, 0, 0, 0]);
    expect(disabled[39]).toBe(0);
    expect([...disabled.slice(40, 75)]).toEqual(Array(35).fill(0));
    expect(disabled[75]).toBeCloseTo(0.05);
    expect(disabled.slice(20, 28)).toEqual(enabled.slice(20, 28));
    scene.environment.enabled = true;
    expect(buildPathTraceUniform(scene, 0, 1, 256, 256)).toEqual(enabled);
  });
  it('packs a zero-intensity textured dome as black, not as a constant white tint', () => {
    const scene = fakeScene();
    scene.environment = { radiance: [1, 1, 1], hasTexture: true, intensity: 0, tint: [1, 1, 1],
      envResX: 4, envResY: 2, envTotalSum: 8 };
    const uniform = buildPathTraceUniform(scene, 0, 1, 256, 256);
    expect([...uniform.slice(28, 32)]).toEqual([0, 0, 0, 0]);
    expect(uniform[39]).toBe(0);
  });
  it('packs converted transport without changing the ordinary USD defaults', () => {
    const scene = fakeScene();
    expect([...buildPathTraceUniform(scene, 0, 1, 512, 512).slice(100, 104)]).toEqual([64, 3, 0, 0]);
    scene.settings = { converted: true, maxDepth: 3, rouletteDepth: 2 };
    scene.analyticLightCount = 17;
    expect([...buildPathTraceUniform(scene, 0, 1, 512, 512).slice(100, 104)]).toEqual([3, 2, 17, 1]);
  });
  it('overrides only the path-tracing depth uniform', () => {
    const scene = fakeScene();
    scene.settings = { converted: true, maxDepth: 3, rouletteDepth: 2 };
    const overridden = buildPathTraceUniform(scene, 0, 1, 512, 512, 0, undefined, 16);
    expect([...overridden.slice(100, 104)]).toEqual([16, 2, 0, 1]);
    expect([...buildPathTraceUniform(scene, 0, 1, 512, 512).slice(100, 104)]).toEqual([3, 2, 0, 1]);
  });
  it('packs camera projection and aperture settings without changing transport', () => {
    const scene = fakeScene();
    const lens = { exposure: 0, contrast: 1, saturation: 1, vignette: 0, projection: 'fisheye' as const,
      apertureRadius: 0.25, focusDistance: 8, bokehBlades: 6, bokehRotation: 90 };
    const normal = buildPathTraceUniform(scene, 0, 1, 512, 256);
    const changed = buildPathTraceUniform(scene, 0, 1, 512, 256, 0, undefined, undefined, false, 'beauty', 0.05, lens);
    expect(changed.slice(0, 104)).toEqual(normal.slice(0, 104));
    expect([...changed.slice(104, 108)]).toEqual([1, 0.25, 8, 6]);
    expect(changed[108]).toBeCloseTo(Math.PI / 2);
    const source = pathTraceComputeWgsl({ displayAovs: true });
    expect(source).toContain('if (U.lens.x < 0.5 && U.lens.y == 0.0) { break; }');
    expect(source).toContain('else { hitCoverage = 1.0; }');
  });
  it('enables a display-only panorama camera without changing transport rays', () => {
    const scene = fakeScene();
    const normal = buildPathTraceUniform(scene, 0, 1, 512, 512);
    expect(normal[81]).toBe(0);
    scene.camera.backgroundInvViewProj = [...scene.camera.invViewProj].map((n) => n * 2);
    const backdrop = buildPathTraceUniform(scene, 0, 1, 512, 512);
    expect(backdrop[81]).toBe(1);
    expect(Array.from(backdrop.slice(0, 16))).toEqual(Array.from(normal.slice(0, 16)));
    expect(Array.from(backdrop.slice(84, 100))).toEqual(scene.camera.backgroundInvViewProj);
    const code = pathTraceComputeWgsl({ environment: true });
    expect(code).toContain('if (cameraSegment && U.envTexture.y > 0.5)');
    expect(code).toContain('env_radiance(backgroundDirection)');
    expect(code.indexOf('cameraSegment = false;')).toBeGreaterThan(code.indexOf('if (opacity <= 0.0'));
  });
  it('defaults to a full image and packs an explicit tile after the SH coefficients', () => {
    const full = buildPathTraceUniform(fakeScene(), 0, 1, 512, 512);
    expect(Array.from(full.slice(76, 80))).toEqual([0, 0, 512, 512]);
    const tile = pathTraceTile(512, 512, 6);
    const tiled = buildPathTraceUniform(fakeScene(), 0, 1, 512, 512, 10, tile);
    expect(Array.from(tiled.slice(76, 80))).toEqual([384, 0, 64, 64]);
    expect(tiled[19]).toBe(10);
  });

  it('packs invViewProj, eye, light, environment and frame counters', () => {
    const u = buildPathTraceUniform(fakeScene(), 7, 2, 320, 180);
    expect(u.length).toBe(PT_BASE_UNIFORM_SIZE / 4);
    // invViewProj occupies floats 0..15 (identity).
    expect(u[0]).toBeCloseTo(1);
    expect(u[5]).toBeCloseTo(1);
    // eye at 16..18.
    expect(u[16]).toBeCloseTo(1);
    expect(u[17]).toBeCloseTo(2);
    expect(u[18]).toBeCloseTo(3);
    // light direction 20..22, color 24..26, intensity 27.
    expect(u[22]).toBeCloseTo(-1);
    expect(u[24]).toBeCloseTo(1);
    expect(u[25]).toBeCloseTo(0.5);
    expect(u[26]).toBeCloseTo(0.25);
    expect(u[27]).toBeCloseTo(4);
    // environment 28..30.
    expect(u[28]).toBeCloseTo(0.1);
    expect(u[30]).toBeCloseTo(0.3);
    // frame counters 32..35.
    expect(u[32]).toBeCloseTo(7);
    expect(u[33]).toBeCloseTo(2);
    expect(u[34]).toBeCloseTo(320);
    expect(u[35]).toBeCloseTo(180);
    expect(u[80]).toBe(1);
  });

  it('restores normalized HDR samples without scaling SH or the original-unit CDF', () => {
    const scene = fakeScene();
    scene.environment = {
      radiance: [1, 1, 1], hasTexture: true, intensity: 3,
      textureRadianceScale: 2, envResX: 2048, envResY: 1024, envTotalSum: 900000,
      sh: new Float32Array(27).fill(0.5),
    };
    const u = buildPathTraceUniform(scene, 0, 1, 256, 256);
    expect(u[31]).toBe(3);
    expect(u[38]).toBe(900000);
    expect(u[40]).toBe(0.5);
    expect(u[80]).toBe(2);
    const shader = pathTraceComputeWgsl({ environment: true });
    expect(shader).toContain('return c * U.envTexture.x * U.env.xyz * U.env.w;');
    // Sampling and MIS read the texel probability of the original-unit CDF, not the scaled texture.
    expect(shader).toContain('return env_map_pdf(uv, env_map_uv_probability(uv));');
    expect(shader).toContain('uvS, 0.0).xyz * U.envTexture.x');
  });
});

describe('PathTraceBackend', () => {
  function mockDevice() {
    const createComputePipeline = vi.fn((_desc: any) => ({ id: 'pipeline' }));
    const createShaderModule = vi.fn((_desc: any) => ({ id: 'module' }));
    return {
      device: { createComputePipeline, createShaderModule } as unknown as GPUDevice,
      createComputePipeline,
      createShaderModule,
    };
  }

  it('creates a compute pipeline from the generated WGSL with an auto layout', () => {
    const { device, createComputePipeline, createShaderModule } = mockDevice();
    const backend = new PathTraceBackend(device);
    backend.createPipeline();
    expect(createShaderModule).toHaveBeenCalledOnce();
    const shaderArg = createShaderModule.mock.calls[0]![0];
    expect(shaderArg.code).toContain(`fn ${PT_COMPUTE_ENTRY}`);
    const pipelineArg = createComputePipeline.mock.calls[0]![0];
    expect(pipelineArg.layout).toBe('auto');
    expect(pipelineArg.compute.entryPoint).toBe(PT_COMPUTE_ENTRY);
  });

  it('caches the pipeline across calls', () => {
    const { device, createComputePipeline } = mockDevice();
    const backend = new PathTraceBackend(device);
    backend.createPipeline();
    backend.createPipeline();
    expect(createComputePipeline).toHaveBeenCalledOnce();
  });
  it('preserves specialization options when generating its own module', () => {
    const { device, createShaderModule } = mockDevice();
    new PathTraceBackend(device, { opaque: true, analyticLights: true, maxLobes: 1 }).createPipeline();
    expect(createShaderModule.mock.calls[0]![0].code).toBe(pathTraceComputeWgsl({ opaque: true, analyticLights: true, maxLobes: 1 }));
  });

  it('tracks and resets the progressive frame counter', () => {
    const { device } = mockDevice();
    const backend = new PathTraceBackend(device);
    expect(backend.advanceFrame()).toBe(0);
    expect(backend.advanceFrame()).toBe(1);
    expect(backend.frameIndex).toBe(2);
    backend.resetAccumulation();
    expect(backend.frameIndex).toBe(0);
  });

  it('computes the workgroup count to cover an image', () => {
    expect(PathTraceBackend.workgroupCount(320, 180)).toEqual([40, 23]);
  });

  it('counts a sample only after all image tiles and resets to the first tile', () => {
    const { device } = mockDevice();
    const backend = new PathTraceBackend(device);
    const tileCount = pathTraceTileCount(512, 512);
    for (let index = 0; index < tileCount; index++) {
      expect(backend.frameIndex).toBe(0);
      const step = backend.advanceTile(512, 512);
      expect(step.frameIndex).toBe(0);
      expect(step.tile).toEqual(pathTraceTile(512, 512, index));
    }
    expect(backend.frameIndex).toBe(1);
    expect(backend.advanceTile(512, 512)).toEqual({ tile: pathTraceTile(512, 512, 0), frameIndex: 1 });
    backend.resetAccumulation();
    expect(backend.frameIndex).toBe(0);
    expect(backend.advanceTile(512, 512)).toEqual({ tile: pathTraceTile(512, 512, 0), frameIndex: 0 });
  });

  it('restarts the tile grid after a full-image interactive sample', () => {
    const { device } = mockDevice();
    const backend = new PathTraceBackend(device);
    backend.advanceTile(128, 128);
    backend.advanceTile(128, 128);
    expect(backend.advanceFrame()).toBe(0);
    expect(backend.advanceTile(128, 128)).toEqual({ tile: pathTraceTile(128, 128, 0), frameIndex: 1 });
    backend.resetAccumulation();
    expect(backend.advanceFrame()).toBe(0);
    expect(backend.advanceTile(128, 128)).toEqual({ tile: pathTraceTile(128, 128, 0), frameIndex: 1 });
  });

  it.each([[256, 256], [17, 13], [3, 2]])(
    'preserves all 16 samples per pixel and full-frame uniforms when tiled at %ix%i',
    (width, height) => {
      const { device } = mockDevice();
      const backend = new PathTraceBackend(device);
      const scene = fakeScene();
      const samples = 16;
      const visits = new Uint8Array(width * height * samples);
      for (let f = 0; f < samples; f++) {
        const full = buildPathTraceUniform(scene, f, 1, width, height, 10);
        let tiles = 0;
        while (backend.frameIndex === f) {
          const { tile, frameIndex } = backend.advanceTile(width, height);
          expect(frameIndex).toBe(f);
          const tiled = buildPathTraceUniform(scene, frameIndex, 1, width, height, 10, tile);
          expect(tiled.slice(0, 76)).toEqual(full.slice(0, 76));
          expect(tiled.slice(80)).toEqual(full.slice(80));
          for (let y = tile.y; y < tile.y + tile.height; y++) {
            for (let x = tile.x; x < tile.x + tile.width; x++) {
              visits[(f * height + y) * width + x]! += 1;
            }
          }
          tiles++;
        }
        expect(tiles).toBe(16);
      }
      expect(backend.frameIndex).toBe(samples);
      expect(visits.every((count) => count === 1)).toBe(true);
    },
  );
});

describe('path-tracing tiles', () => {
  it.each([[256, 16], [512, 64], [1024, 256]])('bounds tiles to 64 pixels at resolution %i', (size, count) => {
    expect(pathTraceTileCount(size, size)).toBe(count);
    const lastTile = pathTraceTile(size, size, count - 1);
    expect(lastTile.x + lastTile.width).toBe(size);
    expect(lastTile.y + lastTile.height).toBe(size);
    for (let index = 0; index < count; index++) {
      const tile = pathTraceTile(size, size, index);
      expect(tile.width).toBeLessThanOrEqual(64);
      expect(tile.height).toBeLessThanOrEqual(64);
    }
  });

  it.each([[512, 512], [17, 13], [3, 2]])('covers every pixel exactly once for %ix%i', (width, height) => {
    const visits = new Uint8Array(width * height);
    for (let index = 0; index < pathTraceTileCount(width, height); index++) {
      const tile = pathTraceTile(width, height, index);
      for (let y = tile.y; y < tile.y + tile.height; y++) {
        for (let x = tile.x; x < tile.x + tile.width; x++) {
          visits[y * width + x]! += 1;
        }
      }
    }
    expect(Array.from(visits)).toEqual(Array(width * height).fill(1));
  });

  it('uses global pixels and rejects workgroup padding outside the tile', () => {
    const src = pathTraceComputeWgsl();
    expect(src).toContain('if (gid.x >= u32(U.tile.z) || gid.y >= u32(U.tile.w)) { return; }');
    expect(src).toContain('let pixelCoord = gid.xy + vec2<u32>(U.tile.xy);');
    expect(src).toContain('let pixel = pixelCoord.y * width + pixelCoord.x;');
    expect(src).toContain('var state = pcg_hash(pixel + 0x9e3779b9u * (frameIndex + 1u));');
    expect(src).toContain('camera_ray(vec2<f32>(pixelCoord), dims, jitter, apertureSample)');
  });
});
