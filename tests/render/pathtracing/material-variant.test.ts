// T057g: buildMaterialDispatch (src/render/pathtracing/material-variant.ts)
// lowers each graph-backed scene material to a renamed fill function and
// assembles the megakernel's mx_eval_material switch with a constant-record
// fallback. These structural tests build ResolvedGraphs as plain data, resolve +
// dispatch, and assert on the generated WGSL and merged bindings. No WebGPU is
// exercised (pure string builder).

import { describe, it, expect } from 'vitest';
import type {
  ResolvedGraph,
  ResolvedInput,
  ResolvedNode,
  ResolvedValueSource,
} from '../../../src/materialx/graph.ts';
import { resolveSurface } from '../../../src/materialx/surface-graph.ts';
import { emitSurfaceVariant } from '../../../src/compiler/surface-wgsl.ts';
import { surfaceGraphToLayered } from '../../../src/compiler/surface-lower.ts';
import { packPtTextureArrays } from '../../../src/render/pathtracing/texture-arrays.ts';
import type { PtDeviceBindings } from '../../../src/render/pathtracing/device-bindings.ts';
import {
  buildMaterialDispatch,
  buildOpacityDispatch,
  PT_MATERIAL_OPACITY_ENTRY,
  PT_MATERIAL_OPACITY_VARYINGS,
  type PtMaterialVariantCache,
  type PtVariantSource,
} from '../../../src/render/pathtracing/material-variant.ts';

function value(name: string, type: string, raw: string, colorSpace?: string): ResolvedInput {
  const source: ResolvedValueSource = { kind: 'value', value: raw, type };
  return colorSpace !== undefined
    ? { name, type, source, colorSpace, provenance: { namePath: `/mat/${name}` } }
    : { name, type, source, provenance: { namePath: `/mat/${name}` } };
}

function conn(name: string, type: string, nodeId: string): ResolvedInput {
  return { name, type, source: { kind: 'connection', nodeId }, provenance: { namePath: `/mat/${name}` } };
}

function upstream(id: string, category: string, type: string, inputs: ResolvedInput[]): ResolvedNode {
  return { id, category, type, inputs, provenance: { namePath: `/mat/${id}` } };
}

function surfaceGraph(category: string, surfaceInputs: ResolvedInput[], upstreamNodes: ResolvedNode[] = []): ResolvedGraph {
  const surfaceId = 'SR';
  const surface: ResolvedNode = {
    id: surfaceId,
    category,
    type: 'surfaceshader',
    inputs: surfaceInputs,
    provenance: { namePath: `/mat/${surfaceId}` },
  };
  const nodes = new Map<string, ResolvedNode>([[surfaceId, surface]]);
  for (const n of upstreamNodes) nodes.set(n.id, n);
  return {
    terminals: [{ name: 'surfaceshader', type: 'surfaceshader', nodeId: surfaceId, provenance: { namePath: `/mat/${surfaceId}` } }],
    nodes,
  };
}

/** Build a PtVariantSource at a given material index from a resolved graph. */
function source(materialIndex: number, graph: ResolvedGraph): PtVariantSource {
  const surface = resolveSurface(graph, {});
  expect(surface).not.toBeNull();
  return { materialIndex, graph, surface: surface! };
}

/** A standard_surface with its base_color driven by a tiled image on `file`. */
function texturedBaseColor(file: string): ResolvedGraph {
  return surfaceGraph(
    'standard_surface',
    [conn('base_color', 'color3', 'tex')],
    [upstream('tex', 'image', 'color3', [value('file', 'filename', file, 'srgb_texture')])],
  );
}

describe('emitSurfaceVariant (T057g)', () => {
  it('renames the fill function by material index and omits the shared preludes', () => {
    const graph = surfaceGraph('standard_surface', [value('base_color', 'color3', '0.8, 0.1, 0.1')]);
    const variant = emitSurfaceVariant(graph, resolveSurface(graph, {})!, 5);
    expect(variant.index).toBe(5);
    expect(variant.fnName).toBe('mx_surface_layered_5');
    expect(variant.fnCode.startsWith('fn mx_surface_layered_5(vary: MxVaryings) -> LayeredClosure {')).toBe(true);
    // The fill function alone: no closure library / struct preludes baked in.
    expect(variant.fnCode).not.toContain('struct LayeredClosure {');
    expect(variant.fnCode).not.toContain('fn mx_closure_eval');
  });
});

describe('buildMaterialDispatch (T057g)', () => {
  it('refreshes cached mix branches when editor graph nodes change in place', () => {
    const graph = surfaceGraph('mix', [
      conn('fg', 'surfaceshader', 'front'), conn('bg', 'surfaceshader', 'back'), value('mix', 'float', '1'),
    ], [upstream('front', 'surface_unlit', 'surfaceshader', [value('transmission', 'float', '0.1')]),
      upstream('back', 'standard_surface', 'surfaceshader', [])]);
    const item = source(0, graph);
    const cache: PtMaterialVariantCache = new Map();
    const before = buildMaterialDispatch([item], cache);
    (graph.nodes as Map<string, ResolvedNode>).set('front',
      upstream('front', 'surface_unlit', 'surfaceshader', [value('transmission', 'float', '0.8')]));
    const after = buildMaterialDispatch([item], cache);
    expect(before.dispatcherWgsl).toContain('0.1');
    expect(after.dispatcherWgsl).toContain('0.8');
    expect(after.variants[0]!.family).toBe('surface_unlit');
  });

  it('reuses unchanged variants without retaining aliases from the previous texture registry', () => {
    const first = source(0, texturedBaseColor('shared.png'));
    const second = source(1, texturedBaseColor('shared.png'));
    const cache: PtMaterialVariantCache = new Map();
    const shared = buildMaterialDispatch([first, second], cache);
    const unchanged = cache.get(1)!.variant;
    expect(shared.dispatcherWgsl).not.toContain('m1_tex_tex');

    const alone = buildMaterialDispatch([second], cache);
    expect(cache.get(1)!.variant).toBe(unchanged);
    expect(cache.has(0)).toBe(false);
    expect(alone.dispatcherWgsl).toContain('m1_tex_tex');
    expect(alone.dispatcherWgsl).toBe(buildMaterialDispatch([second]).dispatcherWgsl);

    const changed = source(1, texturedBaseColor('other.png'));
    buildMaterialDispatch([changed], cache);
    expect(cache.get(1)!.variant).not.toBe(unchanged);
  });

  it('dispatches uniform SSS groups from graphs instead of stale packed fallback records', () => {
    const skin = (label: string) => surfaceGraph('surface', [conn('bsdf', 'BSDF', 'skin')], [
      upstream('skin', 'LamaSSS', 'BSDF', [value('sssRadius', 'color3', '1,1,1'), value('sssSubset', 'string', label)]),
    ]);
    const sources = [source(0, skin('skin')), source(1, skin('skin')), source(2, skin('other'))];
    const key = surfaceGraphToLayered(sources[0]!.surface, sources[0]!.graph).lobes[0]!.subsurfaceSubset!;
    const other = surfaceGraphToLayered(sources[2]!.surface, sources[2]!.graph).lobes[0]!.subsurfaceSubset!;
    const dispatch = buildMaterialDispatch(sources);
    expect(key).not.toBe(other);
    expect(dispatch.sssSubsetDispatcherWgsl).toContain(`case 0u: { return ${key}u; }`);
    expect(dispatch.sssSubsetDispatcherWgsl).toContain(`case 1u: { return ${key}u; }`);
    expect(dispatch.sssSubsetDispatcherWgsl).toContain(`case 2u: { return ${other}u; }`);
    expect(dispatch.sssSubsetDispatcherWgsl).toContain('default: { return mx_material_sss_subset(matId); }');
  });
  it('shares identical constant variants without changing material indices', () => {
    const graph = surfaceGraph('disney_principled', [value('metallic', 'float', '1')]);
    const dispatch = buildMaterialDispatch([source(0, graph), source(7, graph)]);
    expect(dispatch.variants.map(v => v.index)).toEqual([0, 7]);
    expect(dispatch.dispatcherWgsl.match(/fn mx_surface_layered_/g)).toHaveLength(1);
    expect(dispatch.dispatcherWgsl).toContain('case 0u, 7u:');
    expect(dispatch.dispatcherWgsl.match(/return mx_surface_layered_0\(vary\)/g)).toHaveLength(1);
    expect(dispatch.variants[0]!.lobeCount).toBe(1);
    expect(dispatch.variants[0]!.features?.opaque).toBe(true);
  });

  it('assembles a switch over graph materials with a constant-record fallback', () => {
    const dispatch = buildMaterialDispatch([
      source(2, surfaceGraph('standard_surface', [value('base_color', 'color3', '0.2, 0.4, 0.6')])),
      source(0, surfaceGraph('standard_surface', [value('base_color', 'color3', '0.8, 0.1, 0.1')])),
    ]);
    // Variants sorted by material index.
    expect(dispatch.variants.map((v) => v.index)).toEqual([0, 2]);
    expect(dispatch.dispatcherWgsl).toContain('fn mx_eval_material(matId: u32, vary: MxVaryings) -> LayeredClosure {');
    expect(dispatch.dispatcherWgsl).toContain('case 0u, 2u:');
    expect(dispatch.dispatcherWgsl).toMatch(/case 0u: \{ mx_shared_arg_\d+ = vec3f\(0\.8, 0\.1, 0\.1\); \}/);
    expect(dispatch.dispatcherWgsl).toMatch(/case 2u: \{ mx_shared_arg_\d+ = vec3f\(0\.2, 0\.4, 0\.6\); \}/);
    expect(dispatch.dispatcherWgsl).toContain('default: { return mx_material_closure(matId); }');
    // The shared fill function precedes the dispatcher.
    expect(dispatch.dispatcherWgsl.indexOf('fn mx_surface_layered_0('))
      .toBeLessThan(dispatch.dispatcherWgsl.indexOf('fn mx_eval_material('));
  });

  it('falls back to only the constant record when no material has a graph', () => {
    const dispatch = buildMaterialDispatch([]);
    expect(dispatch.variants).toHaveLength(0);
    expect(dispatch.textures).toHaveLength(0);
    expect(dispatch.dispatcherWgsl).toBe(
      'fn mx_eval_material(matId: u32, vary: MxVaryings) -> LayeredClosure {\n  switch matId {\n    default: { return mx_material_closure(matId); }\n  }\n}',
    );
  });

  it('shares material functions after remapping compatible bindings', () => {
    const dispatch = buildMaterialDispatch([
      source(0, texturedBaseColor('albedo.png')),
      source(1, texturedBaseColor('albedo.png')),
    ]);
    expect(dispatch.textures).toHaveLength(1);
    expect(dispatch.textures.map((t) => t.binding)).toEqual([0]);
    expect(dispatch.samplers).toHaveLength(1);
    expect(dispatch.textures[0]!.group).toBe(1);
    expect(dispatch.samplers[0]!.group).toBe(2);
    expect(dispatch.dispatcherWgsl).toContain('m0_tex_tex');
    expect(dispatch.dispatcherWgsl).not.toContain('m1_tex_tex');
    expect(dispatch.dispatcherWgsl).not.toContain('m1_samp_tex');
    expect(dispatch.dispatcherWgsl).not.toContain('fn mx_surface_layered_1(');
    expect(dispatch.dispatcherWgsl).toContain('case 0u, 1u:');
    // The textured input forces the st primvar into the merged varyings.
    expect(dispatch.primvarFields.has('st')).toBe(true);
  });

  it.each([false, true])('shares compatible distinct images through array layers (UDIM: %s)', udim => {
    const suffix = udim ? '.<UDIM>.png' : '.png';
    const dispatch = buildMaterialDispatch([
      source(0, texturedBaseColor(`first${suffix}`)),
      source(1, texturedBaseColor(`second${suffix}`)),
    ]);
    expect(dispatch.dispatcherWgsl).toContain('fn mx_surface_layered_1(');
    const pixel = {
      kind: 'pixels' as const, componentType: 'uint8' as const, channels: 4 as const,
      width: 1, height: 1, colorSpace: 'raw', data: new Uint8Array([128, 128, 128, 255]),
    };
    const bindings: PtDeviceBindings = {
      group0: [], samplers: [],
      images: dispatch.textureRegistry.images.map(() => udim ? { ...pixel, udim: [{ tile: 1001, image: pixel }] } : pixel),
      textures: dispatch.textures.map(t => ({
        binding: t.binding, handle: t.handle, imageIndex: dispatch.textureRegistry.textureImage[t.binding]!,
        format: t.textureKind === 'udim-index' ? 'r32uint' : 'rgba8unorm',
        ...(t.textureKind ? { textureKind: t.textureKind } : {}),
      })),
    };
    const packed = packPtTextureArrays(dispatch, bindings, 256).dispatch.dispatcherWgsl;
    expect(packed.match(/fn mx_surface_layered_/g)).toHaveLength(1);
    expect(packed).toContain('case 0u, 1u:');
    expect(packed).toContain('case 0u: { mx_shared_arg_0 = 0; }');
    expect(packed).toContain('case 1u: { mx_shared_arg_0 = 1; }');
    expect(packed.match(/return mx_surface_layered_0\(vary, mx_shared_arg_0\)/g)).toHaveLength(1);
    expect(packed).toContain(udim ? '_udim(mx_shared_arg_0,' : '_sample(mx_shared_arg_0,');
  });

  it('keeps variants with incompatible texture formats separate', () => {
    const dispatch = buildMaterialDispatch([source(0, texturedBaseColor('first.png')), source(1, texturedBaseColor('second.png'))]);
    const pixel = {
      kind: 'pixels' as const, componentType: 'uint8' as const, channels: 4 as const,
      width: 1, height: 1, colorSpace: 'raw', data: new Uint8Array([128, 128, 128, 255]),
    };
    const packed = packPtTextureArrays(dispatch, {
      group0: [], samplers: [], images: [pixel, pixel],
      textures: dispatch.textures.map(t => ({
        binding: t.binding, handle: t.handle, imageIndex: dispatch.textureRegistry.textureImage[t.binding]!,
        format: t.binding === 0 ? 'rgba8unorm' : 'rgba8unorm-srgb',
      })),
    }, 256);
    expect(packed.dispatch.dispatcherWgsl.match(/fn mx_surface_layered_/g)).toHaveLength(2);
    expect(packed.dispatch.textures).toHaveLength(2);
  });

  it('keeps edited uniform values independent when sharing a surface', () => {
    const graph = surfaceGraph('standard_surface', [value('specular_roughness', 'float', '0.2')]);
    const editable = (index: number) => {
      const item = source(index, graph);
      const inputs = new Map(item.surface.inputs);
      inputs.set('specular_roughness', { ...inputs.get('specular_roughness')!, parameter: 'roughness' });
      return { ...item, surface: { ...item.surface, inputs } };
    };
    const dispatch = buildMaterialDispatch([editable(0), editable(1)]);
    expect(dispatch.dispatcherWgsl.match(/fn mx_surface_layered_/g)).toHaveLength(1);
    expect(dispatch.dispatcherWgsl).toContain('mx_shared_arg_0 = u.m0_roughness;');
    expect(dispatch.dispatcherWgsl).toContain('mx_shared_arg_0 = u.m1_roughness;');
    expect(dispatch.dispatcherWgsl.match(/return mx_surface_layered_0\(vary, mx_shared_arg_0\)/g)).toHaveLength(1);
  });
});

describe('buildMaterialDispatch opacity-only dispatcher', () => {
  const texturedAlpha = () => surfaceGraph('gltf_pbr', [
    value('alpha_mode', 'integer', '1'), conn('alpha', 'float', 'alphaTex'), conn('base_color', 'color3', 'albedoTex'),
  ], [
    upstream('alphaTex', 'image', 'float', [value('file', 'filename', 'alpha.png')]),
    upstream('albedoTex', 'image', 'color3', [value('file', 'filename', 'albedo.png')]),
  ]);

  it.each([false, true])('packs compiled image graphs in surface and opacity dispatchers (UDIM: %s)', udim => {
    const graph = texturedAlpha();
    if (udim) {
      for (const id of ['alphaTex', 'albedoTex']) {
        graph.nodes.get(id)!.inputs = [value('file', 'filename', `${id}.<UDIM>.png`)];
      }
    }
    const dispatch = buildMaterialDispatch([source(0, graph), source(1, graph)]);
    const pixel = {
      kind: 'pixels' as const, componentType: 'uint8' as const, channels: 4 as const,
      width: 1, height: 1, colorSpace: 'raw', data: new Uint8Array([128, 128, 128, 255]),
    };
    const bindings: PtDeviceBindings = {
      group0: [], samplers: [],
      images: dispatch.textureRegistry.images.map(() => udim ? { ...pixel, udim: [{ tile: 1001, image: pixel }] } : pixel),
      textures: dispatch.textures.map(t => ({
        binding: t.binding, handle: t.handle, imageIndex: dispatch.textureRegistry.textureImage[t.binding]!,
        format: t.textureKind === 'udim-index' ? 'r32uint' : 'rgba8unorm',
        ...(t.textureKind ? { textureKind: t.textureKind } : {}),
      })),
    };
    const packed = packPtTextureArrays(dispatch, bindings, 256);
    expect(packed.dispatch.textures).toHaveLength(udim ? 2 : 1);
    expect(packed.dispatch.opacityDispatcherWgsl).toContain('pt_array_');
    expect(packed.dispatch.dispatcherWgsl).toContain('pt_array_');
    expect(packed.dispatch.samplers).toBe(dispatch.samplers);
    for (const binding of bindings.textures) {
      expect(packed.dispatch.dispatcherWgsl).not.toContain(binding.handle);
      expect(packed.dispatch.opacityDispatcherWgsl).not.toContain(binding.handle);
    }
  });

  it('remaps shared regular textures and samplers in both surface and opacity functions', () => {
    const dispatch = buildMaterialDispatch([source(0, texturedAlpha()), source(1, texturedAlpha())]);
    expect(dispatch.textures).toHaveLength(2);
    expect(dispatch.samplers).toHaveLength(1);
    expect(dispatch.opacityDispatcherWgsl).toContain('m0_tex_alphaTex');
    expect(dispatch.opacityDispatcherWgsl).not.toContain('m0_tex_albedoTex');
    for (const code of [dispatch.dispatcherWgsl, dispatch.opacityDispatcherWgsl]) {
      expect(code).not.toMatch(/\bm1_(tex|samp)_(alphaTex|albedoTex)\b/);
      expect(code).toContain('m0_samp_');
    }
    expect(dispatch.dispatcherWgsl).toContain('case 0u, 1u:');
    expect(dispatch.opacityDispatcherWgsl).toContain('case 0u, 1u:');
  });

  it('switches mixed graph materials to opacity-only functions with a packed-record fallback', () => {
    const constant = surfaceGraph('open_pbr_surface', [value('geometry_opacity', 'float', '0.4')]);
    const dispatch = buildMaterialDispatch([source(0, texturedAlpha()), source(2, constant), source(5, constant)]);
    const wgsl = dispatch.opacityDispatcherWgsl;
    expect(wgsl).toContain(`fn ${PT_MATERIAL_OPACITY_ENTRY}(matId: u32, vary: MxVaryings) -> f32 {`);
    expect(wgsl).toContain('case 0u: { return mx_surface_opacity_0(vary); }');
    // Identical constant opacity functions are shared like the closure functions.
    expect(wgsl).toContain('case 2u, 5u: { return mx_surface_opacity_2(vary); }');
    expect(wgsl.match(/fn mx_surface_opacity_/g)).toHaveLength(2);
    expect(wgsl).toContain('0.4');
    expect(wgsl).toContain('default: { return clamp(mx_material_opacity(matId), 0.0, 1.0); }');
    // Only the textured material needs interpolated hit varyings.
    expect(dispatch.opacityReadsVaryings).toBe(true);
    expect(wgsl).toContain(`fn ${PT_MATERIAL_OPACITY_VARYINGS}(matId: u32) -> bool {`);
    expect(wgsl).toContain('case 0u: { return true; }');
    // Opacity never reconstructs lobes nor samples the albedo texture.
    expect(wgsl).not.toContain('LayeredClosure');
    expect(wgsl).not.toContain('MxBsdfLobe');
    expect(wgsl).not.toContain('m0_tex_albedoTex');
    expect(wgsl).toContain('m0_tex_alphaTex');
    expect(dispatch.dispatcherWgsl).toContain('m0_tex_albedoTex');
  });

  it('falls back to the packed opacity slot only when no material has a graph', () => {
    const dispatch = buildMaterialDispatch([]);
    expect(dispatch.opacityReadsVaryings).toBe(false);
    expect(dispatch.opacityDispatcherWgsl).toBe(
      'fn mx_eval_material_opacity(matId: u32, vary: MxVaryings) -> f32 {\n  switch matId {\n    default: { return clamp(mx_material_opacity(matId), 0.0, 1.0); }\n  }\n}',
    );
  });

  it('reads the full closure opacity for hand-built variants without an opacity evaluator', () => {
    const graph = surfaceGraph('standard_surface', [value('opacity', 'color3', '0.5, 0.5, 0.5')]);
    const variant = emitSurfaceVariant(graph, resolveSurface(graph, {})!, 1);
    expect(variant.opacity?.fnName).toBe('mx_surface_opacity_1');
    delete variant.opacity;
    const { opacityDispatcherWgsl, opacityReadsVaryings } = buildOpacityDispatch([variant]);
    expect(opacityDispatcherWgsl).toContain('case 1u: { return clamp(mx_surface_layered_1(vary).opacity, 0.0, 1.0); }');
    expect(opacityReadsVaryings).toBe(true);
  });
});
