// T057g: build the path tracer megakernel's material dispatcher. Each scene
// material backed by a resolved surface graph is lowered to a renamed fill
// function `mx_surface_layered_<materialIndex>` (emitSurfaceVariant, surface-
// wgsl.ts); this module assembles them under a single
// `mx_eval_material(matId, vary) -> LayeredClosure` that switches on the material
// id and falls back to the packed constant record (mx_material_closure, T057b)
// for materials without a graph. Preludes, texture/sampler bindings and the
// MxVaryings fields are merged across variants so the megakernel can declare each
// once. Texture/sampler handles are namespaced per material (emitSurfaceVariant
// prefixes them `m<index>_`) so distinct materials never collide; compatible
// texture/sampler handles are then remapped to shared bindings (T057j).
// Additive and pure-string (Node-testable): compute.ts wires it in T057i.
// Structurally identical surface functions share a call site; compatible packed
// texture layers and differing constants or uniforms become per-material arguments.
// A parallel opacity switch calls dependency-pruned functions or the packed record.

import type { ResolvedGraph } from '../../materialx/graph.ts';
import type { ResolvedSurface } from '../../materialx/surface-graph.ts';
import { emitSurfaceVariant, selectedGpuSurface, type SurfaceVariantModule } from '../../compiler/surface-wgsl.ts';
import { surfaceGraphToLayered } from '../../compiler/surface-lower.ts';
import type { IrType } from '../../compiler/ir.ts';
import type { WgslBinding, WgslUniformField } from '../../compiler/wgsl.ts';
import { buildTextureRegistry, type PtTextureRegistry } from './texture-registry.ts';

/** Dispatcher entry assembled into the megakernel. */
export const PT_MATERIAL_DISPATCH_ENTRY = 'mx_eval_material';
/** Constant-record fallback the dispatcher calls for materials without a graph. */
const PT_MATERIAL_FALLBACK = 'mx_material_closure';
/** Opacity-only dispatcher used by alpha visibility rays. */
export const PT_MATERIAL_OPACITY_ENTRY = 'mx_eval_material_opacity';
/** Present only when some variant's opacity reads MxVaryings; record/constant cases do not. */
export const PT_MATERIAL_OPACITY_VARYINGS = 'mx_material_opacity_reads_varyings';
/** Packed-record opacity reader (material-record.ts, slot 1). */
const PT_MATERIAL_OPACITY_FALLBACK = 'mx_material_opacity';

/** One scene material to lower as a megakernel variant, keyed by its index in the
 *  packed materials buffer (the same id the megakernel dispatches on). */
export interface PtVariantSource {
  materialIndex: number;
  graph: ResolvedGraph;
  surface: ResolvedSurface;
}

export type PtMaterialVariantCache = Map<number, {
  graph: ResolvedGraph;
  surface: ResolvedSurface;
  variant: SurfaceVariantModule;
}>;

/** The assembled dispatcher plus the merged declarations the megakernel emits
 *  once around it. */
export interface PtMaterialDispatch {
  /** Lowered variants, sorted by material index. */
  variants: SurfaceVariantModule[];
  /** Per-variant fill functions followed by the mx_eval_material switch. */
  dispatcherWgsl: string;
  /** Per-variant opacity-only functions followed by the mx_eval_material_opacity
   *  switch (and PT_MATERIAL_OPACITY_VARYINGS when opacityReadsVaryings). */
  opacityDispatcherWgsl: string;
  sssSubsetDispatcherWgsl?: string;
  /** True when at least one variant's opacity depends on hit varyings. */
  opacityReadsVaryings: boolean;
  /** Node helper preludes required by the variants (deduplicated). */
  preludes: string[];
  /** Texture bindings across all variants, renumbered to a global binding layout. */
  textures: WgslBinding[];
  /** Sampler bindings across all variants, renumbered to a global binding layout. */
  samplers: WgslBinding[];
  /** Deduplicated texture registry (shared images across materials, T057j). */
  textureRegistry: PtTextureRegistry;
  /** Uniform fields across all variants, deduplicated by field name. */
  uniforms: WgslUniformField[];
  /** MxVaryings primvar fields merged across variants. */
  primvarFields: Map<string, IrType>;
  /** MxVaryings extra input fields merged across variants. */
  extraInputs: Map<string, IrType>;
}

function dedupUniforms(items: readonly WgslUniformField[]): WgslUniformField[] {
  const seen = new Map<string, WgslUniformField>();
  for (const u of items) if (!seen.has(u.field)) seen.set(u.field, u);
  return [...seen.values()];
}

function mergeMaps(maps: readonly Map<string, IrType>[]): Map<string, IrType> {
  const out = new Map<string, IrType>();
  for (const m of maps) for (const [k, v] of m) if (!out.has(k)) out.set(k, v);
  return out;
}

interface SharedArgument {
  type: string;
  value: string;
}

function sharedSurface(variant: SurfaceVariantModule): { code: string; args: SharedArgument[] } {
  const args: SharedArgument[] = [];
  const uniforms = new Map(variant.uniforms.map(field => [field.field, field.wgslType]));
  const uniformArgs = new Map<string, string>();
  let code = variant.fnCode.replace(`fn ${variant.fnName}(`, 'fn mx_shared_surface(');
  code = code.replace(/\bu\.([A-Za-z_]\w*)\b/g, (match, field: string) => {
    const type = uniforms.get(field);
    if (!type) return match;
    let name = uniformArgs.get(field);
    if (!name) {
      name = `mx_shared_arg_${args.length}`;
      uniformArgs.set(field, name);
      args.push({ type, value: match });
    }
    return name;
  });
  code = code.replace(/\b(pt_array_\d+_(?:sample|udim))\((\d+),/g, (_match, helper: string, layer: string) => {
    const name = `mx_shared_arg_${args.length}`;
    args.push({ type: 'i32', value: layer });
    return `${helper}(${name},`;
  });
  const number = '-?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?[iu]?';
  const literal = `(?:${number}|true|false|vec[234][fiu]\\(\\s*${number}(?:\\s*,\\s*${number})*\\s*\\))`;
  code = code.replace(new RegExp(`\\blet (e\\d+) = (${literal});`, 'g'), (match, variable: string, value: string) => {
    // An unsuffixed integer may acquire a different type from its use site.
    if (/^-?\d+$/.test(value)) return match;
    const vector = /^(vec[234][fiu])\(/.exec(value);
    const type = vector ? vector[1]! : value === 'true' || value === 'false' ? 'bool'
      : value.endsWith('u') ? 'u32' : value.endsWith('i') || !/[.eE]/.test(value) ? 'i32' : 'f32';
    const name = `mx_shared_arg_${args.length}`;
    args.push({ type, value });
    return `let ${variable} = ${name};`;
  });
  return { code, args };
}

/** Share one call site for structurally identical surfaces with compatible resources. */
export function buildSurfaceDispatch(variants: readonly SurfaceVariantModule[]): string {
  const groups = new Map<string, { variant: SurfaceVariantModule; code: string; args: SharedArgument[]; members: { index: number; args: SharedArgument[] }[] }>();
  for (const variant of variants) {
    const { code, args } = sharedSurface(variant);
    const key = JSON.stringify([code, args.map(arg => arg.type),
      variant.opacity === undefined || /\bmx_shared_arg_\d+\b/.test(variant.fnCode) ? variant.index : null]);
    const group = groups.get(key);
    if (group) group.members.push({ index: variant.index, args });
    else groups.set(key, { variant, code, args, members: [{ index: variant.index, args }] });
  }
  const functions: string[] = [];
  const cases: string[] = [];
  for (const group of groups.values()) {
    const { variant, members, args } = group;
    if (members.length === 1) {
      functions.push(variant.fnCode);
      cases.push(`    case ${variant.index}u: { return ${variant.fnName}(vary); }`);
      continue;
    }
    let code = group.code;
    const dynamic = args.map((arg, index) => ({ ...arg, index }))
      .filter(arg => {
        if (members.some(member => member.args[arg.index]!.value !== arg.value)) return true;
        code = code.replace(new RegExp(`\\bmx_shared_arg_${arg.index}\\b`, 'g'), arg.value);
        return false;
      });
    const parameters = dynamic.map(arg => `, mx_shared_arg_${arg.index}: ${arg.type}`).join('');
    functions.push(code.replace('fn mx_shared_surface(vary: MxVaryings', `fn ${variant.fnName}(vary: MxVaryings${parameters}`));
    const declarations = dynamic.map(arg => `      var mx_shared_arg_${arg.index}: ${arg.type};`);
    const assignments = dynamic.length === 0 ? [] : [
      '      switch matId {',
      ...members.map(member => `        case ${member.index}u: { ${dynamic.map(arg => `mx_shared_arg_${arg.index} = ${member.args[arg.index]!.value};`).join(' ')} }`),
      '        default: {}',
      '      }',
    ];
    const argumentsWgsl = dynamic.map(arg => `, mx_shared_arg_${arg.index}`).join('');
    cases.push([
      `    case ${members.map(member => `${member.index}u`).join(', ')}: {`,
      ...declarations, ...assignments,
      `      return ${variant.fnName}(vary${argumentsWgsl});`,
      '    }',
    ].join('\n'));
  }
  const fns = functions.join('\n\n');
  const mixed = variants.filter(variant => variant.mix);
  const sampleDispatcher = mixed.length ? `
fn mx_material_is_mix(matId: u32) -> bool {
  switch matId {
    case ${mixed.map(v => `${v.index}u`).join(', ')}: { return true; }
    default: { return false; }
  }
}
fn mx_eval_material_sample(matId: u32, vary: MxVaryings, choice: f32) -> LayeredClosure {
  switch matId {
${mixed.map(v => `    case ${v.index}u: {
      let weight = ${v.mix!.weightEntry}(vary);
      if (!(weight >= 0.0 && weight <= 1.0)) {
        var invalid: LayeredClosure;
        invalid.opacity = 1.0;
        invalid.hasEmission = 1u;
        invalid.emission = vec3f(bitcast<f32>(0x7fc00000u));
        return invalid;
      }
      return ${v.mix!.branchEntry}(vary, choice < weight);
    }`).join('\n')}
    default: { return ${PT_MATERIAL_DISPATCH_ENTRY}(matId, vary); }
  }
}` : '';
  return `${fns ? fns + '\n\n' : ''}fn ${PT_MATERIAL_DISPATCH_ENTRY}(matId: u32, vary: MxVaryings) -> LayeredClosure {\n  switch matId {\n${cases.join('\n')}${cases.length ? '\n' : ''}    default: { return ${PT_MATERIAL_FALLBACK}(matId); }\n  }\n}${sampleDispatcher}`;
}

/** Lower graph-backed materials and assemble the dispatcher, reusing unchanged variants. */
export function buildMaterialDispatch(
  sources: readonly PtVariantSource[], cache?: PtMaterialVariantCache,
): PtMaterialDispatch {
  const indices = new Set(sources.map(source => source.materialIndex));
  if (cache) for (const index of cache.keys()) if (!indices.has(index)) cache.delete(index);
  const variants = [...sources]
    .sort((a, b) => a.materialIndex - b.materialIndex)
    .map((source) => {
      const cached = cache?.get(source.materialIndex);
      // Mix branches can be refreshed from graph nodes replaced in place by the editor.
      const variant = source.surface.family !== 'mix' && cached?.graph === source.graph && cached.surface === source.surface
        ? cached.variant : emitSurfaceVariant(source.graph, source.surface, source.materialIndex);
      cache?.set(source.materialIndex, { graph: source.graph, surface: source.surface, variant });
      // Texture aliases belong to this dispatch, not to the cached raw variant.
      return { ...variant, ...(variant.opacity ? { opacity: { ...variant.opacity } } : {}) };
    });

  const preludes = [...new Set(variants.flatMap((v) => v.preludes))];
  const textureRegistry = buildTextureRegistry(variants);
  const aliases = textureRegistry.bindingAliases;
  if (aliases?.size) {
    const handles = new RegExp(`\\b(${[...aliases.keys()].join('|')})\\b`, 'g');
    const remap = (code: string): string => code.replace(handles, handle => aliases.get(handle)!);
    for (const variant of variants) {
      variant.fnCode = remap(variant.fnCode);
      if (variant.opacity) variant.opacity = { ...variant.opacity, fnCode: remap(variant.opacity.fnCode) };
    }
  }
  const textures = textureRegistry.textures;
  const samplers = textureRegistry.samplers;
  const uniforms = dedupUniforms(variants.flatMap((v) => v.uniforms));
  const primvarFields = mergeMaps(variants.map((v) => v.primvarFields));
  const extraInputs = mergeMaps(variants.map((v) => v.extraInputs));

  const dispatcherWgsl = buildSurfaceDispatch(variants);
  const { opacityDispatcherWgsl, opacityReadsVaryings } = buildOpacityDispatch(variants);
  const subsetCases = sources.map(source => {
    const surface = variants.find(v => v.index === source.materialIndex)?.mix
      ? source.surface : selectedGpuSurface(source.graph, source.surface);
    const subset = surface.family === 'surface'
      ? surfaceGraphToLayered(surface, source.graph).lobes.find(lobe => lobe.kind === 'subsurface')?.subsurfaceSubset ?? 0 : 0;
    return `    case ${source.materialIndex}u: { return ${subset}u; }`;
  });
  const sssSubsetDispatcherWgsl = `fn mx_eval_material_sss_subset(matId: u32) -> u32 {
  switch matId {
${subsetCases.join('\n')}
    default: { return mx_material_sss_subset(matId); }
  }
}`;

  return {
    variants, dispatcherWgsl, opacityDispatcherWgsl, opacityReadsVaryings, sssSubsetDispatcherWgsl,
    preludes, textures, samplers, textureRegistry, uniforms, primvarFields, extraInputs,
  };
}

/** Assemble the opacity-only dispatcher; `closureFor` names each fallback closure. */
export function buildOpacityDispatch(
  variants: readonly SurfaceVariantModule[],
  closureFor: ReadonlyMap<number, string> = new Map(variants.map((v) => [v.index, v.fnName])),
): { opacityDispatcherWgsl: string; opacityReadsVaryings: boolean } {
  const shared = new Map<string, string>();
  const fns: string[] = [];
  const cases = new Map<string, number[]>();
  const varying: number[] = [];
  const addCase = (expression: string, index: number): void => {
    const indices = cases.get(expression) ?? [];
    indices.push(index);
    cases.set(expression, indices);
  };
  for (const variant of variants) {
    const opacity = variant.opacity;
    if (opacity === undefined) {
      // Hand-built module without an opacity evaluator: read the full closure.
      addCase(`clamp(${closureFor.get(variant.index)}(vary).opacity, 0.0, 1.0)`, variant.index);
      varying.push(variant.index);
      continue;
    }
    const key = opacity.fnCode.replace(`fn ${opacity.fnName}(`, 'fn opacity(');
    let name = shared.get(key);
    if (name === undefined) {
      name = opacity.fnName;
      fns.push(opacity.fnCode);
      shared.set(key, name);
    }
    addCase(`${name}(vary)`, variant.index);
    if (opacity.readsVaryings) varying.push(variant.index);
  }
  const caseLines = [...cases].map(([expression, indices]) =>
    `    case ${indices.map(index => `${index}u`).join(', ')}: { return ${expression}; }`);
  caseLines.push(`    default: { return clamp(${PT_MATERIAL_OPACITY_FALLBACK}(matId), 0.0, 1.0); }`);
  const parts = [...fns, `fn ${PT_MATERIAL_OPACITY_ENTRY}(matId: u32, vary: MxVaryings) -> f32 {\n  switch matId {\n${caseLines.join('\n')}\n  }\n}`];
  if (varying.length > 0) {
    parts.push(`fn ${PT_MATERIAL_OPACITY_VARYINGS}(matId: u32) -> bool {\n  switch matId {\n    case ${varying.map((i) => `${i}u`).join(', ')}: { return true; }\n    default: { return false; }\n  }\n}`);
  }
  return { opacityDispatcherWgsl: parts.join('\n\n'), opacityReadsVaryings: varying.length > 0 };
}
