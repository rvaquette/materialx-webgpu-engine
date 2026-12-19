// Grid simulations: Shadertoy-style buffers (one per pass) stepped on the GPU at a fixed rate of
// scene time. Each pass is a user WGSL function `fn name(pos: vec2f, frame: u32, time: f32) -> vec4f`
// (`pos: vec3f` for a 3D buffer, `-> vec4u` for raw bits) evaluated per cell; pass k writes buffer k
// after reading the buffers of earlier passes of the same step and the previous step's values of
// the others. A pass marked `once` only runs at step 0 (baked data). Implicit surfaces read the
// latest buffers through the same `grid*` helpers. Every simulation of a scene lives in one storage
// buffer of vec4u cells (SimulationLayout), followed by its live inputs (gridInput).

import { checkUserWgsl, MAX_USER_WGSL_LENGTH, stripWgslComments } from './wgsl-source.ts';
import { validateSoundShader, type SoundShaderDefinition, type SoundShaderInput } from '../music/sound-shader.ts';
import { AUDIO_FRAME_CELLS, AUDIO_HELPERS, audioAnalysisFrames, audioHelpersWgsl, type AudioRegion } from '../music/sound-analysis.ts';

export interface SimulationPass {
  name: string;
  width: number;
  height: number;
  /** 1 for a 2D buffer. */
  depth: number;
  /** Computed at step 0 only; later steps keep its buffer. */
  once: boolean;
}

export interface SimulationSettings {
  /** WGSL declaring every pass function (shared helpers, constants and structs allowed). */
  code: string;
  /** Passes in execution order; pass k writes buffer k. */
  passes: SimulationPass[];
  /** Default buffer size (passes without their own) and `gridSize()`. */
  width: number;
  height: number;
  /** Steps per second of scene time. */
  rate: number;
  /** Initial live inputs (gridInput), up to SIMULATION_INPUTS × 4 numbers; not part of the identity. */
  inputs: number[];
  /** Each step only depends on its instant (no state carried over): only the last step is computed. */
  stateless: boolean;
  /** Sound whose analysis the passes (and linked fields) read with audioLevel / audioSpectrum. */
  sound?: SoundShaderDefinition;
}

/** Pass as written in a script: a function name, or an object overriding the default size. */
export interface SimulationPassInput { name: string; width?: number; height?: number; depth?: number; once?: boolean }

/** Property values accepted from scripts and USD before cross-checks. */
export interface SimulationInput extends Omit<SimulationSettings, 'passes' | 'sound'> {
  passes: Array<string | SimulationPassInput>;
  sound?: SoundShaderInput;
}

export const SIMULATION_DEFAULTS = { rate: 60 } as const;
export const MAX_SIMULATION_PASSES = 8;
export const MAX_SIMULATION_SIZE = 4096;
/** Cells of all buffers of one simulation (16 bytes each, 64 MiB). */
export const MAX_SIMULATION_CELLS = 1 << 22;
/** Steps simulated to reach one instant; later instants keep the last state. */
export const MAX_SIMULATION_STEPS = 1 << 20;
/** vec4 live inputs per simulation (gridInput). */
export const SIMULATION_INPUTS = 16;
/** Binding of the read-only `mxGrid` buffer in the implicit-surface shaders (raster frame group, PT and volume group 0). */
export const SIMULATION_GRID_BINDING = 12;
export const SIMULATION_WORKGROUP_SIZE = 8;
/** Functions every pass and every linked implicit field can call. */
export const SIMULATION_HELPERS = [
  'gridSize', 'bufferSize', 'gridLoad', 'gridLoadBits', 'gridLoad3', 'gridLoadBits3', 'gridSample', 'gridSample3', 'gridInput',
] as const;
/** Environment-map helpers of the passes (also given to implicit fields, see implicit.ts). */
export const ENVIRONMENT_HELPERS = ['envSample', 'envSize'] as const;
export { MAX_USER_WGSL_LENGTH };

const passSignature = (name: string, depth: number): RegExp =>
  new RegExp(String.raw`\bfn\s+${name}\s*\(\s*\w+\s*:\s*vec${depth > 1 ? 3 : 2}(?:f|<f32>)\s*,\s*\w+\s*:\s*u32\s*,\s*\w+\s*:\s*f32\s*\)\s*->\s*vec4(f|u|<f32>|<u32>)`);

function integer(value: unknown, name: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(`${name} must be an integer from ${min} to ${max}.`);
  }
  return value;
}

function passInput(value: unknown): string | SimulationPassInput {
  const name = typeof value === 'string' ? value : typeof value === 'object' && value !== null ? (value as { name?: unknown }).name : undefined;
  if (typeof name !== 'string' || !/^[A-Za-z_]\w*$/.test(name)) {
    throw new TypeError('simulation passes must be WGSL function names or { name, width, height, depth, once }.');
  }
  if (typeof value === 'string') return value;
  const { name: _name, width, height, depth, once, ...extra } = value as Record<string, unknown>;
  if (Object.keys(extra).length) throw new TypeError(`simulation pass ${name} has unknown keys: ${Object.keys(extra).join(', ')}.`);
  if (once !== undefined && typeof once !== 'boolean') throw new TypeError(`simulation pass ${name}: once must be a boolean.`);
  return {
    name,
    ...(width === undefined ? {} : { width: integer(width, `simulation pass ${name} width`, 1, MAX_SIMULATION_SIZE) }),
    ...(height === undefined ? {} : { height: integer(height, `simulation pass ${name} height`, 1, MAX_SIMULATION_SIZE) }),
    ...(depth === undefined ? {} : { depth: integer(depth, `simulation pass ${name} depth`, 1, MAX_SIMULATION_SIZE) }),
    ...(once ? { once } : {}),
  };
}

/** Property-local checks (types, ranges, names); cross-checks against the code run in validateSimulationSettings. */
export function validateSimulationProperty<K extends keyof SimulationInput>(name: K, value: unknown): SimulationInput[K] {
  switch (name) {
    case 'code':
      if (typeof value !== 'string' || !value.trim()) throw new TypeError('simulation code must be a WGSL source string.');
      if (value.length > MAX_USER_WGSL_LENGTH) throw new RangeError(`simulation WGSL exceeds ${MAX_USER_WGSL_LENGTH} characters.`);
      return value.replace(/\r\n?/g, '\n') as SimulationInput[K];
    case 'passes': {
      if (!Array.isArray(value) || value.length < 1 || value.length > MAX_SIMULATION_PASSES) {
        throw new RangeError(`simulation passes must list 1 to ${MAX_SIMULATION_PASSES} passes.`);
      }
      const passes = value.map(passInput);
      const names = passes.map(pass => typeof pass === 'string' ? pass : pass.name);
      if (new Set(names).size !== names.length) throw new SyntaxError('simulation passes must be distinct.');
      return passes as SimulationInput[K];
    }
    case 'width':
    case 'height':
      return integer(value, `simulation ${name}`, 1, MAX_SIMULATION_SIZE) as SimulationInput[K];
    case 'rate':
      if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 1000) {
        throw new RangeError('simulation rate must be a finite number of steps per second in (0, 1000].');
      }
      return value as SimulationInput[K];
    case 'inputs':
      if (!Array.isArray(value) || value.length > SIMULATION_INPUTS * 4 || value.some(item => typeof item !== 'number' || !Number.isFinite(item))) {
        throw new RangeError(`simulation inputs must be up to ${SIMULATION_INPUTS * 4} finite numbers.`);
      }
      return [...value] as SimulationInput[K];
    case 'stateless':
      if (typeof value !== 'boolean') throw new TypeError('simulation stateless must be a boolean.');
      return value as SimulationInput[K];
    case 'sound':
      if (value === undefined || value === null) return undefined as SimulationInput[K];
      if (typeof value !== 'object' || Array.isArray(value)) throw new TypeError('simulation sound must be a SoundShader.');
      return validateSoundShader(value as SoundShaderInput) as SimulationInput[K];
    default:
      throw new TypeError(`simulation has no property '${String(name)}'.`);
  }
}

/** Checks the pass code, its pass functions, the buffer sizes and the step rate. */
export function validateSimulationSettings(value: unknown): SimulationSettings {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new TypeError('simulation must be an object.');
  const input = value as Partial<Record<keyof SimulationInput, unknown>>;
  const code = validateSimulationProperty('code', input.code);
  const stripped = stripWgslComments(code);
  const names = checkUserWgsl(stripped, 'simulation');
  const sound = validateSimulationProperty('sound', input.sound) as SoundShaderDefinition | undefined;
  const reserved = names.find(name => (SIMULATION_HELPERS as readonly string[]).includes(name)
    || (ENVIRONMENT_HELPERS as readonly string[]).includes(name) || /^mx[A-Z_]/.test(name)
    || (sound !== undefined && (AUDIO_HELPERS as readonly string[]).includes(name)));
  if (reserved) throw new SyntaxError(`simulation WGSL cannot declare reserved name '${reserved}'.`);
  const width = validateSimulationProperty('width', input.width);
  const height = validateSimulationProperty('height', input.height);
  const passes = validateSimulationProperty('passes', input.passes).map((pass): SimulationPass => {
    const entry = typeof pass === 'string' ? { name: pass } : pass;
    const depth = entry.depth ?? 1;
    if (!names.includes(entry.name) || !passSignature(entry.name, depth).test(stripped)) {
      throw new SyntaxError(`simulation pass must be declared as fn ${entry.name}(pos: vec${depth > 1 ? 3 : 2}f, frame: u32, time: f32) -> vec4f (or vec4u).`);
    }
    return { name: entry.name, width: entry.width ?? width, height: entry.height ?? height, depth, once: entry.once ?? false };
  });
  const cells = passes.reduce((sum, pass) => sum + pass.width * pass.height * pass.depth, 0);
  if (cells > MAX_SIMULATION_CELLS) throw new RangeError(`simulation buffers exceed ${MAX_SIMULATION_CELLS} cells.`);
  const rate = validateSimulationProperty('rate', input.rate ?? SIMULATION_DEFAULTS.rate);
  const inputs = validateSimulationProperty('inputs', input.inputs ?? []);
  const stateless = validateSimulationProperty('stateless', input.stateless ?? false);
  return { code, passes, width, height, rate, inputs, stateless, ...(sound ? { sound } : {}) };
}

/** Steps whose results make up the state shown at `seconds`: step k runs with frame k and time k / rate. */
export function simulationStepCount(settings: Pick<SimulationSettings, 'rate'>, seconds: number): number {
  if (!(seconds >= 0)) return 0;
  return Math.min(MAX_SIMULATION_STEPS, Math.floor(seconds * settings.rate + 1e-6) + 1);
}

/** Identity of a simulation: everything but its live inputs. */
export const simulationKey = (settings: SimulationSettings): string =>
  JSON.stringify([settings.code, settings.passes, settings.width, settings.height, settings.rate, settings.stateless,
    ...(settings.sound ? [settings.sound] : [])]);

export interface SimulationBuffer {
  /** First cell, relative to the simulation's base. */
  offset: number;
  width: number;
  height: number;
  depth: number;
}

/** Cell ranges of a simulation inside the shared grid buffer. */
export interface SimulationGrid {
  base: number;
  /** Default size (gridSize()). */
  width: number;
  height: number;
  buffers: SimulationBuffer[];
  /** First of the SIMULATION_INPUTS input cells, relative to base. */
  inputs: number;
  /** Analysis of the linked sound (absolute cells). */
  audio?: AudioRegion;
}

export interface SimulationLayout {
  key: string;
  simulations: Array<{ key: string; settings: SimulationSettings; grid: SimulationGrid }>;
  /** Analyses of the linked sounds, written by the runtime once computed. */
  sounds: Array<{ key: string; sound: SoundShaderDefinition; region: AudioRegion }>;
  /** Packed base meshes of anchored implicit fields (implicit-base.ts), written once by the runtime. */
  surfaces: Array<{ data: Uint32Array; base: number }>;
  /** Cells of the shared grid buffer. */
  cells: number;
  /** Cells of the largest single buffer (the pass output scratch). */
  scratchCells: number;
}

/**
 * Packs the distinct simulations of a scene, in first-use order, into one grid buffer, followed by
 * the analyses of the distinct sounds linked to them or directly to implicit fields, then by the
 * base meshes of anchored fields.
 */
export function simulationLayout(sources: Iterable<{ simulation?: SimulationSettings; sound?: SoundShaderDefinition; surfaceData?: Uint32Array }>): SimulationLayout | undefined {
  const simulations: SimulationLayout['simulations'] = [];
  const linked: SoundShaderDefinition[] = [];
  const packed: Uint32Array[] = [];
  let cells = 0;
  let scratchCells = 0;
  for (const { simulation, sound, surfaceData } of sources) {
    if (sound) linked.push(sound);
    if (surfaceData && !packed.includes(surfaceData)) packed.push(surfaceData);
    if (!simulation) continue;
    if (simulation.sound) linked.push(simulation.sound);
    const key = simulationKey(simulation);
    if (simulations.some(entry => entry.key === key)) continue;
    let offset = 0;
    const buffers = simulation.passes.map(({ width, height, depth }) => {
      const buffer = { offset, width, height, depth };
      offset += width * height * depth;
      scratchCells = Math.max(scratchCells, width * height * depth);
      return buffer;
    });
    simulations.push({ key, settings: simulation, grid: { base: cells, width: simulation.width, height: simulation.height, buffers, inputs: offset } });
    cells += offset + SIMULATION_INPUTS;
  }
  const sounds: SimulationLayout['sounds'] = [];
  for (const sound of linked) {
    const key = JSON.stringify(sound);
    if (sounds.some(entry => entry.key === key)) continue;
    const region = { base: cells, frames: audioAnalysisFrames(sound) };
    sounds.push({ key, sound, region });
    cells += region.frames * AUDIO_FRAME_CELLS;
  }
  for (const { settings, grid } of simulations) {
    const audio = audioRegionOf(sounds, settings.sound);
    if (audio) grid.audio = audio;
  }
  const surfaces = packed.map(data => {
    const entry = { data, base: cells };
    cells += data.length / 4;
    return entry;
  });
  if (!simulations.length && !sounds.length && !surfaces.length) return undefined;
  return {
    key: JSON.stringify([...simulations.map(entry => entry.key), ...sounds.map(entry => entry.key), ...surfaces.map(entry => surfaceKey(entry.data))]),
    simulations, sounds, surfaces, cells, scratchCells,
  };
}

/** Content key of packed base cells (FNV-1a), so a changed base mesh is another layout. */
function surfaceKey(data: Uint32Array): string {
  let hash = 0x811c9dc5;
  for (const value of data) hash = Math.imul(hash ^ value, 0x01000193) >>> 0;
  return `surface:${data.length}:${hash.toString(16)}`;
}

/** First grid cell of a packed base mesh. */
export function surfaceRegionOf(layout: SimulationLayout | undefined, data: Uint32Array | undefined): number | undefined {
  return data ? layout?.surfaces.find(entry => entry.data === data)?.base : undefined;
}

function audioRegionOf(sounds: SimulationLayout['sounds'], sound: SoundShaderDefinition | undefined): AudioRegion | undefined {
  if (!sound) return undefined;
  const key = JSON.stringify(sound);
  return sounds.find(entry => entry.key === key)?.region;
}

export function simulationGridOf(layout: SimulationLayout | undefined, settings: SimulationSettings | undefined): SimulationGrid | undefined {
  if (!layout || !settings) return undefined;
  const key = simulationKey(settings);
  return layout.simulations.find(entry => entry.key === key)?.grid;
}

/** Cells of a sound's analysis in the scene grid. */
export function soundRegionOf(layout: SimulationLayout | undefined, sound: SoundShaderDefinition | undefined): AudioRegion | undefined {
  return layout ? audioRegionOf(layout.sounds, sound) : undefined;
}

/** Declaration of the shared grid buffer read by implicit-surface shaders. */
export function simulationGridBindingWgsl(group: number): string {
  return `@group(${group}) @binding(${SIMULATION_GRID_BINDING}) var<storage, read> mxGrid: array<vec4u>;`;
}

/**
 * Grid helpers over one simulation's buffers in `mxGrid`. Cell p covers [p, p + 1) (origin
 * bottom-left, like fragCoord). Loads outside a buffer read zeros (like WebGL texelFetch);
 * `gridSample`/`gridSample3` filter (bi/tri)linearly between cell centres over uv in [0, 1] and
 * clamp to the edge cells. 2D loads read the first layer of a 3D buffer.
 */
export function simulationHelpersWgsl(grid: SimulationGrid): string {
  const { base, width, height, buffers } = grid;
  const cases = buffers.slice(0, -1).map((buffer, index) =>
    `    case ${index}u: { return vec4u(${buffer.offset}u, ${buffer.width}u, ${buffer.height}u, ${buffer.depth}u); }`);
  const last = buffers[buffers.length - 1]!;
  return /* wgsl */ `fn mxBuffer(b: u32) -> vec4u {
  switch b {
${cases.join('\n')}
    default: { return vec4u(${last.offset}u, ${last.width}u, ${last.height}u, ${last.depth}u); }
  }
}
fn gridSize() -> vec2f { return vec2f(${width}.0, ${height}.0); }
fn bufferSize(b: u32) -> vec3f { return vec3f(mxBuffer(b).yzw); }
fn gridLoadBits3(b: u32, p: vec3i) -> vec4u {
  let d = mxBuffer(b);
  if (any(p < vec3i(0)) || any(vec3u(p) >= d.yzw)) { return vec4u(0u); }
  return mxGrid[${base}u + d.x + (u32(p.z) * d.z + u32(p.y)) * d.y + u32(p.x)];
}
fn gridLoadBits(b: u32, p: vec2i) -> vec4u { return gridLoadBits3(b, vec3i(p, 0)); }
fn gridLoad3(b: u32, p: vec3i) -> vec4f { return bitcast<vec4f>(gridLoadBits3(b, p)); }
fn gridLoad(b: u32, p: vec2i) -> vec4f { return bitcast<vec4f>(gridLoadBits3(b, vec3i(p, 0))); }
fn gridSample(b: u32, uv: vec2f) -> vec4f {
  let size = vec2i(mxBuffer(b).yz);
  let x = uv * vec2f(size) - 0.5;
  let f = x - floor(x);
  let lo = clamp(vec2i(floor(x)), vec2i(0), size - 1);
  let hi = clamp(vec2i(floor(x)) + 1, vec2i(0), size - 1);
  // One load call site: drivers that inline every call keep the helper small.
  var sum = vec4f(0.0);
  for (var k = 0u; k < 4u; k++) {
    let corner = vec2u(k & 1u, k >> 1u) == vec2u(1u);
    let w = select(1.0 - f, f, corner);
    sum += w.x * w.y * gridLoad(b, select(lo, hi, corner));
  }
  return sum;
}
fn gridSample3(b: u32, uvw: vec3f) -> vec4f {
  let size = vec3i(mxBuffer(b).yzw);
  let x = uvw * vec3f(size) - 0.5;
  let f = x - floor(x);
  let lo = clamp(vec3i(floor(x)), vec3i(0), size - 1);
  let hi = clamp(vec3i(floor(x)) + 1, vec3i(0), size - 1);
  var sum = vec4f(0.0);
  for (var k = 0u; k < 8u; k++) {
    let corner = vec3u(k & 1u, (k >> 1u) & 1u, k >> 2u) == vec3u(1u);
    let w = select(1.0 - f, f, corner);
    sum += w.x * w.y * w.z * gridLoad3(b, select(lo, hi, corner));
  }
  return sum;
}
fn gridInput(i: u32) -> vec4f { return bitcast<vec4f>(mxGrid[${base + grid.inputs}u + min(i, ${SIMULATION_INPUTS - 1}u)]); }
${grid.audio ? audioHelpersWgsl(grid.audio) : ''}`;
}

/** `envSize()` and `envSample(d, lod)` (or the given names): latlong lookups (the viewer's mapping) of the scene's environment map. */
export function environmentHelpersWgsl(texture: string, sampler: string, enabled: string, size = 'envSize', sample = 'envSample'): string {
  return /* wgsl */ `fn ${size}() -> vec2f { return vec2f(textureDimensions(${texture})); }
fn ${sample}(d: vec3f, lod: f32) -> vec3f {
  if (!(${enabled})) { return vec3f(0.0); }
  let n = normalize(d);
  let uv = vec2f(atan2(n.z, n.x) * 0.15915494 + 0.5, acos(clamp(n.y, -1.0, 1.0)) * 0.31830989);
  return textureSampleLevel(${texture}, ${sampler}, uv, clamp(lod, 0.0, f32(textureNumLevels(${texture}) - 1u))).rgb;
}
`;
}

export const simulationEntryPoint = (pass: number): string => `mx_sim_pass${pass}`;

/** Bytes between the per-step uniforms (dynamic offset alignment). */
export const SIMULATION_STEP_STRIDE = 256;

/**
 * Compute module of one simulation: binding 0 reads the shared grid, binding 1 receives the pass
 * output (copied to the pass's buffer afterwards), binding 2 holds (frame, time, environment flag)
 * at a dynamic offset, bindings 3 and 4 the scene's environment map and its sampler.
 */
export function simulationComputeWgsl(settings: SimulationSettings, grid: SimulationGrid): string {
  const stripped = stripWgslComments(settings.code);
  const entries = settings.passes.map((pass, index) => {
    const bits = passSignature(pass.name, pass.depth).exec(stripped)![1]!.includes('u');
    const pos = pass.depth > 1 ? 'vec3f(id) + 0.5' : 'vec2f(id.xy) + 0.5';
    const value = `${pass.name}(${pos}, mxStep.frame, mxStep.time)`;
    return `@compute @workgroup_size(${SIMULATION_WORKGROUP_SIZE}, ${SIMULATION_WORKGROUP_SIZE}, 1)
fn ${simulationEntryPoint(index)}(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= ${pass.width}u || id.y >= ${pass.height}u || id.z >= ${pass.depth}u) { return; }
  mxSimOut[(id.z * ${pass.height}u + id.y) * ${pass.width}u + id.x] = ${bits ? value : `bitcast<vec4u>(${value})`};
}`;
  });
  return /* wgsl */ `@group(0) @binding(0) var<storage, read> mxGrid: array<vec4u>;
@group(0) @binding(1) var<storage, read_write> mxSimOut: array<vec4u>;
struct MxSimStep { frame: u32, time: f32, environment: u32 };
@group(0) @binding(2) var<uniform> mxStep: MxSimStep;
@group(0) @binding(3) var mxEnvTexture: texture_2d<f32>;
@group(0) @binding(4) var mxEnvSampler: sampler;
${simulationHelpersWgsl(grid)}
${environmentHelpersWgsl('mxEnvTexture', 'mxEnvSampler', 'mxStep.environment != 0u')}
${stripped}
${entries.join('\n')}
`;
}
