// Native implicit surfaces: a user WGSL signed-distance field `sdf(p, time)` sphere-traced
// on the GPU by both the raster and the path tracer, instead of being polygonized. The
// field is authored in object space; the scene carries a bounding-box proxy mesh whose
// triangles tell each backend where to march. Time is the scene time in seconds.

import type { RawMesh } from '../geometry/prepare.ts';
import type { SceneAsset } from './types.ts';
import { validateSdfBounds, type SdfBounds } from './sdf.ts';
import {
  ENVIRONMENT_HELPERS, MAX_USER_WGSL_LENGTH, SIMULATION_HELPERS, simulationGridOf, simulationHelpersWgsl, soundRegionOf, surfaceRegionOf, validateSimulationSettings,
  type SimulationGrid, type SimulationLayout, type SimulationSettings,
} from './simulation.ts';
import { checkUserWgsl, stripWgslComments, wgslTopLevelDeclarations } from './wgsl-source.ts';
import { validateSoundShader, type SoundShaderDefinition, type SoundShaderInput } from '../music/sound-shader.ts';
import { AUDIO_HELPERS, audioHelpersWgsl, type AudioRegion } from '../music/sound-analysis.ts';
import { baseSurfaceHelpersWgsl } from './implicit-base.ts';

export interface ImplicitSurfaceSettings {
  /** WGSL defining `fn sdf(p: vec3f, time: f32) -> f32` and optionally `fn attributes(p: vec3f, time: f32) -> vec4f`. */
  code: string;
  bounds: SdfBounds;
  maxSteps: number;
  /** Hit tolerance relative to the distance travelled along the ray (object units). */
  precision: number;
  /** Fraction of the field value advanced per step (< 1 for non-Lipschitz fields). */
  stepScale: number;
  /** Object-space offset of the tetrahedral gradient probes. */
  normalEpsilon: number;
  /** Recentre the marching box (object XZ) under the camera: the field stays put, so it reads as unbounded. */
  follow?: boolean;
  /** Grid simulation whose buffers the field reads with the `grid*` helpers. */
  simulation?: SimulationSettings;
  /** Sound whose analysis the field reads with audioLevel / audioSpectrum (else the simulation's). */
  sound?: SoundShaderDefinition;
  /**
   * Prim path of a mesh the field is anchored to: its triangles lying entirely inside `bounds` are
   * removed from it and become the zero level of `surfaceDistance(p)` (implicit-base.ts).
   */
  base?: string;
  /** Runtime only: packed base triangles and their BVH (grid cells), set when the scene is loaded. */
  surfaceData?: Uint32Array;
}

export const IMPLICIT_DEFAULTS = { maxSteps: 256, precision: 0.0005, stepScale: 1, normalEpsilon: 0.0005, follow: false } as const;
/** Implicit instances per scene the path tracer uniform can describe (the BVH picks the ones a ray crosses). */
export const MAX_IMPLICIT_INSTANCES = 64;
/** Primvar name exposing `attributes(p, time)` to MaterialX (`geompropvalue` vector4). */
export const IMPLICIT_ATTRIBUTE_PRIMVAR = 'sdf';
/** vec4 records per implicit instance in the path-tracing uniform. */
export const IMPLICIT_RECORD_VEC4 = 9;
/** Proxy triangles carry this value in their first normal slot (scene-buffers.ts). */
export const IMPLICIT_PROXY_SENTINEL = -1.0e30;
/** Custom USD attribute holding the JSON-encoded ImplicitSurfaceSettings on the proxy Mesh. */
export const IMPLICIT_USD_ATTRIBUTE = 'engine:implicit';
/** Functions every field can call: the scene's environment map and the camera position. */
export const IMPLICIT_HELPERS = [...ENVIRONMENT_HELPERS, 'cameraEye'] as const;

const SDF_SIGNATURE = /\bfn\s+sdf\s*\(\s*\w+\s*:\s*vec3(?:f|<f32>)\s*,\s*\w+\s*:\s*f32\s*\)\s*->\s*f32\b/;
const ATTRIBUTES_SIGNATURE = /\bfn\s+attributes\s*\(\s*\w+\s*:\s*vec3(?:f|<f32>)\s*,\s*\w+\s*:\s*f32\s*\)\s*->\s*vec4(?:f|<f32>)/;
const V3 = String.raw`\w+\s*:\s*vec3(?:f|<f32>)`, F = String.raw`\w+\s*:\s*f32`, V2 = String.raw`\w+\s*:\s*vec2(?:f|<f32>)`;
const SHADE_SIGNATURE = new RegExp(String.raw`\bfn\s+shade\s*\(\s*${V3}\s*,\s*${V3}\s*,\s*${V3}\s*,\s*${F}\s*,\s*${F}\s*,\s*${V2}\s*\)\s*->\s*vec3(?:f|<f32>)`);
const SKY_SIGNATURE = new RegExp(String.raw`\bfn\s+sky\s*\(\s*${V3}\s*,\s*${F}\s*,\s*${V2}\s*\)\s*->\s*vec3(?:f|<f32>)`);

/** Checks the field source and reports which optional hooks it declares. */
export function validateImplicitCode(value: unknown): { code: string } & Omit<ImplicitProgram, 'code'> {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError('sdf must be a WGSL source string.');
  if (value.length > MAX_USER_WGSL_LENGTH) throw new RangeError(`sdf WGSL exceeds ${MAX_USER_WGSL_LENGTH} characters.`);
  const code = stripWgslComments(value);
  if (!SDF_SIGNATURE.test(code)) throw new SyntaxError('sdf WGSL must declare fn sdf(p: vec3f, time: f32) -> f32.');
  const names = checkUserWgsl(code, 'sdf');
  const helper = names.find(name => (IMPLICIT_HELPERS as readonly string[]).includes(name));
  if (helper) throw new SyntaxError(`sdf WGSL cannot declare '${helper}': the engine provides it.`);
  const hasAttributes = names.includes('attributes');
  if (hasAttributes && !ATTRIBUTES_SIGNATURE.test(code)) {
    throw new SyntaxError('attributes must be declared as fn attributes(p: vec3f, time: f32) -> vec4f.');
  }
  const hasShade = names.includes('shade');
  if (hasShade && !SHADE_SIGNATURE.test(code)) {
    throw new SyntaxError('shade must be declared as fn shade(p: vec3f, n: vec3f, rd: vec3f, t: f32, time: f32, uv: vec2f) -> vec3f.');
  }
  const hasSky = names.includes('sky');
  if (hasSky && !SKY_SIGNATURE.test(code)) throw new SyntaxError('sky must be declared as fn sky(rd: vec3f, time: f32, uv: vec2f) -> vec3f.');
  if (hasSky && !hasShade) throw new SyntaxError('sky requires a shade function.');
  return { code: value, hasAttributes, hasShade, hasSky };
}

function positive(value: unknown, name: string, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > max) {
    throw new RangeError(`${name} must be a finite number in (0, ${max}].`);
  }
  return value;
}

export function validateImplicitSettings(value: Partial<Record<keyof ImplicitSurfaceSettings, unknown>>): ImplicitSurfaceSettings {
  const { code: source } = validateImplicitCode(value.code);
  const code = source.replace(/\r\n?/g, '\n');
  const maxSteps = value.maxSteps ?? IMPLICIT_DEFAULTS.maxSteps;
  if (!Number.isInteger(maxSteps) || (maxSteps as number) < 1 || (maxSteps as number) > 4096) {
    throw new RangeError('maxSteps must be an integer from 1 to 4096.');
  }
  const follow = value.follow ?? false;
  if (typeof follow !== 'boolean') throw new TypeError('follow must be a boolean.');
  const simulation = value.simulation === undefined ? undefined : validateSimulationSettings(value.simulation);
  const declared = wgslTopLevelDeclarations(stripWgslComments(code));
  if (simulation) {
    const helper = declared.find(name => (SIMULATION_HELPERS as readonly string[]).includes(name));
    if (helper) throw new SyntaxError(`sdf WGSL cannot declare '${helper}': the simulation provides it.`);
  }
  if (value.sound !== undefined && value.sound !== null && (typeof value.sound !== 'object' || Array.isArray(value.sound))) {
    throw new TypeError('sound must be a SoundShader.');
  }
  const sound = value.sound ? validateSoundShader(value.sound as SoundShaderInput) : undefined;
  if (sound && simulation?.sound) throw new SyntaxError('sound is already given by the simulation: link it to one of them only.');
  if (sound || simulation?.sound) {
    const helper = declared.find(name => (AUDIO_HELPERS as readonly string[]).includes(name));
    if (helper) throw new SyntaxError(`sdf WGSL cannot declare '${helper}': the linked sound provides it.`);
  }
  const base = value.base ?? undefined;
  if (base !== undefined && (typeof base !== 'string' || !/^\/[^/]/.test(base))) throw new TypeError('base must be the absolute path of a mesh object.');
  if (base !== undefined && declared.includes('surfaceDistance')) {
    throw new SyntaxError("sdf WGSL cannot declare 'surfaceDistance': the base mesh provides it.");
  }
  if (base === undefined && /\bsurfaceDistance\s*\(/.test(stripWgslComments(code))) {
    throw new SyntaxError('surfaceDistance(p) needs a base mesh: set base to the object the field is anchored to.');
  }
  return {
    code,
    bounds: validateSdfBounds(value.bounds),
    maxSteps: maxSteps as number,
    precision: positive(value.precision ?? IMPLICIT_DEFAULTS.precision, 'precision', 0.1),
    stepScale: positive(value.stepScale ?? IMPLICIT_DEFAULTS.stepScale, 'stepScale', 1),
    normalEpsilon: positive(value.normalEpsilon ?? IMPLICIT_DEFAULTS.normalEpsilon, 'normalEpsilon', 1),
    ...(follow ? { follow } : {}),
    ...(simulation ? { simulation } : {}),
    ...(sound ? { sound } : {}),
    ...(base !== undefined ? { base } : {}),
  };
}

/** Shader program of a field; `layout` places its simulation's buffers, its sound's analysis and its base mesh in the scene grid. */
export function implicitProgram(settings: ImplicitSurfaceSettings, layout: SimulationLayout | undefined): ImplicitProgram {
  const grid = simulationGridOf(layout, settings.simulation);
  if (settings.simulation && !grid) throw new Error('Implicit surface simulation is missing from the scene grid layout.');
  const audio = soundRegionOf(layout, settings.sound);
  if (settings.sound && !audio) throw new Error('Implicit surface sound is missing from the scene grid layout.');
  // Without its packed triangles (streaming preview, compiled scene), the base surface reads as empty.
  const surface = settings.base === undefined ? undefined : surfaceRegionOf(layout, settings.surfaceData) ?? -1;
  return { ...validateImplicitCode(settings.code), ...(grid ? { grid } : {}), ...(audio ? { audio } : {}),
    ...(surface !== undefined ? { surface } : {}) };
}

/** Program cache key: the same code linked to another grid is another program. */
export const implicitProgramKey = (program: Pick<ImplicitProgram, 'code' | 'grid' | 'audio' | 'surface'>): string =>
  program.grid || program.audio || program.surface !== undefined
    ? `${program.code}\n// grid ${JSON.stringify([program.grid, program.audio, program.surface])}` : program.code;

/** Whether the field reads the scene grid buffer (`mxGrid`), which its host shader must then bind. */
export const implicitUsesGrid = (program: Pick<ImplicitProgram, 'grid' | 'audio' | 'surface'>): boolean =>
  !!(program.grid || program.audio || (program.surface ?? -1) >= 0);

/**
 * Object-space shift of the marching box for ollow surfaces: the box centre tracks the camera eye in
 * object X/Z (worldToObject column-major). Zero otherwise.
 */
export function implicitFollowOffset(settings: ImplicitSurfaceSettings, worldToObject: ArrayLike<number>, eye: ArrayLike<number>): [number, number, number] {
  if (!settings.follow) return [0, 0, 0];
  const m = worldToObject;
  const x = m[0]! * eye[0]! + m[4]! * eye[1]! + m[8]! * eye[2]! + m[12]!;
  const z = m[2]! * eye[0]! + m[6]! * eye[1]! + m[10]! * eye[2]! + m[14]!;
  const { min, max } = settings.bounds;
  return [x - (min[0] + max[0]) / 2, 0, z - (min[2] + max[2]) / 2];
}

/** Implicit-surface settings of every proxy Mesh, by prim path (the prototype id of its geometry). */
export function sceneImplicits(scene: Pick<SceneAsset, 'prims'>): Map<string, ImplicitSurfaceSettings> {
  const implicits = new Map<string, ImplicitSurfaceSettings>();
  for (const prim of scene.prims.values()) {
    if (prim.attributes.get('engine:primitive')?.value !== 'implicit') continue;
    const encoded = prim.attributes.get(IMPLICIT_USD_ATTRIBUTE)?.value;
    if (typeof encoded !== 'string') throw new Error(`Implicit surface ${prim.path} has no ${IMPLICIT_USD_ATTRIBUTE} attribute.`);
    try {
      implicits.set(prim.path, validateImplicitSettings(JSON.parse(encoded) as Record<string, unknown>));
    } catch (error) {
      throw new Error(`Implicit surface ${prim.path}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return implicits;
}

/** Closed outward box over the field bounds: the proxy both backends rasterize or traverse. */
export function implicitProxyMesh({ min, max }: SdfBounds): RawMesh {
  const points: number[] = [];
  for (let corner = 0; corner < 8; corner++) {
    points.push(corner & 1 ? max[0] : min[0], corner & 2 ? max[1] : min[1], corner & 4 ? max[2] : min[2]);
  }
  return {
    points, faceVertexCounts: [4, 4, 4, 4, 4, 4],
    faceVertexIndices: [0, 2, 3, 1, 4, 5, 7, 6, 0, 1, 5, 4, 2, 6, 7, 3, 0, 4, 6, 2, 1, 3, 7, 5],
  };
}

/** Renames every top-level declaration so several fields coexist with the engine WGSL.
 *  Struct member names (accessed as `.name`) keep their spelling inside struct bodies. */
export function prefixImplicitCode(code: string, prefix: string): string {
  const source = stripWgslComments(code);
  const names = wgslTopLevelDeclarations(source);
  if (names.length === 0) return source;
  const pattern = new RegExp(`(?<![.\\w])(${names.join('|')})\\b`, 'g');
  const member = new RegExp(`(?<![.\\w])(${names.join('|')})\\b(?!\\s*:)`, 'g');
  return source.replace(/(\bstruct\s+\w+\s*\{)([^}]*)(\})|[^]+?(?=\bstruct\s+\w+\s*\{|$)/g,
    (chunk: string, head?: string, body?: string, tail?: string) => head !== undefined
      ? `${head.replace(pattern, name => `${prefix}${name}`)}${body!.replace(member, name => `${prefix}${name}`)}${tail}`
      : chunk.replace(pattern, name => `${prefix}${name}`));
}

export interface ImplicitProgram {
  code: string;
  hasAttributes: boolean;
  /** Raster custom shading `shade(p, n, rd, t, time, uv)` replacing the MaterialX lighting. */
  hasShade?: boolean;
  /** Raster colour `sky(rd, time, uv)` of eye rays that leave the bounds without a hit. */
  hasSky?: boolean;
  /** Linked simulation buffers in the shared `mxGrid` buffer (declared by the host shader). */
  grid?: SimulationGrid;
  /** Analysis of the field's own sound in `mxGrid` (a simulation's sound comes with its grid). */
  audio?: AudioRegion;
  /** First grid cell of the packed base mesh (implicit-base.ts); -1 when it is not available. */
  surface?: number;
}

/**
 * WGSL shared by both backends: the prefixed user fields, `mx_implicit_sdf` /
 * `mx_implicit_attributes` (and raster `mx_implicit_shade` / `mx_implicit_sky`)
 * dispatchers and `mx_implicit_trace`. The field is called from a single site; the
 * four gradient probes reuse the marching loop so drivers that inline every call do
 * not duplicate the user code. Every field gets `envSample`, `envSize` and `cameraEye`:
 * the host shader defines `mx_implicit_env(d, lod)` and `mx_implicit_env_size()` and sets
 * `mx_implicit_eye` (object space) before tracing. Fields linked to a simulation get its
 * `grid*` helpers, and fields linked to a sound (theirs or their simulation's) `audioLevel` and
 * `audioSpectrum`; the host then declares `mxGrid` (simulationGridBindingWgsl), which the
 * dispatcher always references so auto layouts keep the binding.
 */
export function implicitLibraryWgsl(programs: readonly ImplicitProgram[]): string {
  const helpers = /* wgsl */ `fn envSize() -> vec2f { return mx_implicit_env_size(); }
fn envSample(d: vec3f, lod: f32) -> vec3f { return mx_implicit_env(d, lod); }
fn cameraEye() -> vec3f { return mx_implicit_eye; }
`;
  const user = programs.map((program, index) => prefixImplicitCode(
    `${program.grid ? simulationHelpersWgsl(program.grid) : ''}${program.audio ? audioHelpersWgsl(program.audio) : ''}${
      program.surface !== undefined ? baseSurfaceHelpersWgsl(program.surface) : ''}${helpers}${program.code}`,
    `mxi${index}_`));
  const grid = programs.some(implicitUsesGrid);
  const cases = programs.map((_, index) => `    case ${index}u: { return mxi${index}_sdf(p, time); }`);
  const normalCases = programs.flatMap((program, index) => program.surface !== undefined
    ? [`    case ${index}u: { return mxi${index}_mxSurfaceNormal(p, g, epsilon); }`] : []);
  const attributeCases = programs.flatMap((program, index) => program.hasAttributes
    ? [`    case ${index}u: { return mxi${index}_attributes(p, time); }`] : []);
  const shadeCases = programs.flatMap((program, index) => program.hasShade
    ? [`    case ${index}u: { return mxi${index}_shade(p, n, rd, t, time, uv); }`] : []);
  const skyCases = programs.flatMap((program, index) => program.hasSky
    ? [`    case ${index}u: { return mxi${index}_sky(rd, time, uv); }`] : []);
  return /* wgsl */ `var<private> mx_implicit_eye: vec3f;
${user.join('\n')}
fn mx_implicit_sdf(index: u32, p: vec3f, time: f32) -> f32 {
  switch index {
${cases.join('\n')}
    default: { return ${grid ? '1e30 + 0.0 * f32(arrayLength(&mxGrid))' : '1e30'}; }
  }
}
fn mx_implicit_attributes(index: u32, p: vec3f, time: f32) -> vec4f {
  switch index {
${attributeCases.join('\n')}
    default: { return vec4f(0.0); }
  }
}
// Gradient g at p (probed epsilon away) with the base mesh's share replaced by its interpolated normal.
fn mx_implicit_normal(index: u32, p: vec3f, g: vec3f, epsilon: f32) -> vec3f {
  switch index {
${normalCases.join('\n')}
    default: { return g; }
  }
}
fn mx_implicit_shade(index: u32, p: vec3f, n: vec3f, rd: vec3f, t: f32, time: f32, uv: vec2f) -> vec3f {
  switch index {
${shadeCases.join('\n')}
    default: { return vec3f(0.0); }
  }
}
fn mx_implicit_sky(index: u32, rd: vec3f, time: f32, uv: vec2f) -> vec3f {
  switch index {
${skyCases.join('\n')}
    default: { return vec3f(0.0); }
  }
}
struct MxImplicitHit { t: f32, normal: vec3f };
// Ray parameter interval [enter, exit] of ro + rd * t inside the box.
fn mx_implicit_box(ro: vec3f, rd: vec3f, lo: vec3f, hi: vec3f) -> vec2f {
  let inv = 1.0 / select(rd, vec3f(1e-20), abs(rd) < vec3f(1e-20));
  let a = (lo - ro) * inv;
  let b = (hi - ro) * inv;
  let near = min(a, b);
  let far = max(a, b);
  return vec2f(max(max(near.x, near.y), near.z), min(min(far.x, far.y), far.z));
}
// Sphere-traces field \`index\` along the object-space ray ro + rd * t over [t0, t1]; t is
// the caller's (world) parameter. A ray starting inside the bounds only reports a hit
// after leaving the surface once (self-intersection guard). settings = (maxSteps,
// precision, stepScale, normalEpsilon). The returned normal is the object-space gradient.
fn mx_implicit_trace(index: u32, ro: vec3f, rd: vec3f, t0: f32, t1: f32, armedAtStart: bool,
    wantNormal: bool, time: f32, settings: vec4f) -> MxImplicitHit {
  var result = MxImplicitHit(-1.0, vec3f(0.0));
  let len = max(length(rd), 1e-20);
  let maxSteps = u32(settings.x);
  var t = t0;
  var armed = armedAtStart;
  var probe = 0u;
  var hitT = -1.0;
  var p = ro + rd * t;
  for (var i = 0u; i < maxSteps + 4u; i++) {
    var e = vec3f(0.0);
    if (probe > 0u) {
      let k = probe - 1u;
      e = 0.5773 * (2.0 * vec3f(f32(((k + 3u) >> 1u) & 1u), f32((k >> 1u) & 1u), f32(k & 1u)) - 1.0);
    }
    let d = mx_implicit_sdf(index, p + settings.w * e, time);
    if (probe > 0u) {
      result.normal += e * d;
      probe++;
      if (probe > 4u) {
        result.t = hitT;
        result.normal = mx_implicit_normal(index, ro + rd * hitT, result.normal, settings.w);
        return result;
      }
      continue;
    }
    if (i >= maxSteps) { break; }
    let threshold = max(settings.y * t * len, 1e-6);
    if (armed && (abs(d) < threshold || (d < 0.0 && t <= t0))) {
      hitT = t;
      if (!wantNormal) { result.t = t; return result; }
      probe = 1u;
      continue;
    }
    if (armed) {
      // Inside a non-exact field after an overshoot, d < 0 steps back towards the surface.
      t = max(t + d * settings.z / len, t0);
    } else if (d < threshold) {
      t += max(abs(d), 1e-4) / len;
    } else {
      armed = true;
      t += d * settings.z / len;
    }
    if (t > t1) { break; }
    p = ro + rd * t;
  }
  return result;
}
`;
}
