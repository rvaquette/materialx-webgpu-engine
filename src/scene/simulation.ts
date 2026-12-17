// Grid simulations: Shadertoy-style buffers (one per pass) stepped on the GPU at a fixed rate of
// scene time. Each pass is a user WGSL function `fn name(pos: vec2f, frame: u32, time: f32) -> vec4f`
// (or `-> vec4u` for raw bits) evaluated per cell; pass k writes buffer k after reading the
// buffers of earlier passes of the same step and the previous step's values of the others.
// Implicit surfaces read the latest buffers through the same `grid*` helpers. Every
// simulation of a scene lives in one storage buffer of vec4u cells (SimulationLayout).

import { checkUserWgsl, stripWgslComments } from './wgsl-source.ts';

export interface SimulationSettings {
  /** WGSL declaring every pass function (shared helpers, constants and structs allowed). */
  code: string;
  /** Pass function names in execution order; pass k writes buffer k. */
  passes: string[];
  width: number;
  height: number;
  /** Steps per second of scene time. */
  rate: number;
}

export const SIMULATION_DEFAULTS = { rate: 60 } as const;
export const MAX_SIMULATION_PASSES = 8;
export const MAX_SIMULATION_SIZE = 4096;
/** Cells of all buffers of one simulation (16 bytes each, 64 MiB). */
export const MAX_SIMULATION_CELLS = 1 << 22;
/** Steps simulated to reach one instant; later instants keep the last state. */
export const MAX_SIMULATION_STEPS = 1 << 20;
/** Binding of the read-only `mxGrid` buffer in the implicit-surface shaders (raster frame group, PT and volume group 0). */
export const SIMULATION_GRID_BINDING = 12;
export const SIMULATION_WORKGROUP_SIZE = 8;
/** Functions every pass and every linked implicit field can call. */
export const SIMULATION_HELPERS = ['gridSize', 'gridLoad', 'gridLoadBits', 'gridSample'] as const;
const MAX_CODE_LENGTH = 65536;

const passSignature = (name: string): RegExp => new RegExp(String.raw`\bfn\s+${name}\s*\(\s*\w+\s*:\s*vec2(?:f|<f32>)\s*,\s*\w+\s*:\s*u32\s*,\s*\w+\s*:\s*f32\s*\)\s*->\s*vec4(f|u|<f32>|<u32>)`);

function integer(value: unknown, name: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(`${name} must be an integer from ${min} to ${max}.`);
  }
  return value;
}

/** Property-local checks (types, ranges, names); cross-checks against the code run in validateSimulationSettings. */
export function validateSimulationProperty<K extends keyof SimulationSettings>(name: K, value: unknown): SimulationSettings[K] {
  switch (name) {
    case 'code':
      if (typeof value !== 'string' || !value.trim()) throw new TypeError('simulation code must be a WGSL source string.');
      if (value.length > MAX_CODE_LENGTH) throw new RangeError(`simulation WGSL exceeds ${MAX_CODE_LENGTH} characters.`);
      return value.replace(/\r\n?/g, '\n') as SimulationSettings[K];
    case 'passes':
      if (!Array.isArray(value) || value.length < 1 || value.length > MAX_SIMULATION_PASSES) {
        throw new RangeError(`simulation passes must list 1 to ${MAX_SIMULATION_PASSES} function names.`);
      }
      for (const pass of value) {
        if (typeof pass !== 'string' || !/^[A-Za-z_]\w*$/.test(pass)) throw new TypeError('simulation passes must be WGSL function names.');
      }
      if (new Set(value).size !== value.length) throw new SyntaxError('simulation passes must be distinct.');
      return [...value] as SimulationSettings[K];
    case 'width':
    case 'height':
      return integer(value, `simulation ${name}`, 1, MAX_SIMULATION_SIZE) as SimulationSettings[K];
    case 'rate':
      if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 1000) {
        throw new RangeError('simulation rate must be a finite number of steps per second in (0, 1000].');
      }
      return value as SimulationSettings[K];
    default:
      throw new TypeError(`simulation has no property '${String(name)}'.`);
  }
}

/** Checks the pass code, its pass functions, the grid size and the step rate. */
export function validateSimulationSettings(value: unknown): SimulationSettings {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new TypeError('simulation must be an object.');
  const input = value as Partial<Record<keyof SimulationSettings, unknown>>;
  const code = validateSimulationProperty('code', input.code);
  const stripped = stripWgslComments(code);
  const names = checkUserWgsl(stripped, 'simulation');
  const reserved = names.find(name => (SIMULATION_HELPERS as readonly string[]).includes(name) || /^mx[A-Z_]/.test(name));
  if (reserved) throw new SyntaxError(`simulation WGSL cannot declare reserved name '${reserved}'.`);
  const passes = validateSimulationProperty('passes', input.passes);
  for (const name of passes) {
    if (!names.includes(name) || !passSignature(name).test(stripped)) {
      throw new SyntaxError(`simulation pass must be declared as fn ${name}(pos: vec2f, frame: u32, time: f32) -> vec4f (or vec4u).`);
    }
  }
  const width = validateSimulationProperty('width', input.width);
  const height = validateSimulationProperty('height', input.height);
  if (width * height * passes.length > MAX_SIMULATION_CELLS) {
    throw new RangeError(`simulation width × height × passes exceeds ${MAX_SIMULATION_CELLS} cells.`);
  }
  const rate = validateSimulationProperty('rate', input.rate ?? SIMULATION_DEFAULTS.rate);
  return { code, passes, width, height, rate };
}

/** Steps whose results make up the state shown at `seconds`: step k runs with frame k and time k / rate. */
export function simulationStepCount(settings: Pick<SimulationSettings, 'rate'>, seconds: number): number {
  if (!(seconds >= 0)) return 0;
  return Math.min(MAX_SIMULATION_STEPS, Math.floor(seconds * settings.rate + 1e-6) + 1);
}

export const simulationKey = (settings: SimulationSettings): string =>
  JSON.stringify([settings.code, settings.passes, settings.width, settings.height, settings.rate]);

/** Cell range of a simulation's buffers inside the shared grid buffer. */
export interface SimulationGrid {
  /** First cell (vec4u index) of buffer 0; buffer k starts at base + k × width × height. */
  base: number;
  width: number;
  height: number;
  buffers: number;
}

export interface SimulationLayout {
  key: string;
  simulations: Array<{ key: string; settings: SimulationSettings; grid: SimulationGrid }>;
  /** Cells of the shared grid buffer. */
  cells: number;
  /** Cells of the largest single buffer (the pass output scratch). */
  scratchCells: number;
}

/** Packs the distinct simulations of a scene, in first-use order, into one grid buffer. */
export function simulationLayout(sources: Iterable<{ simulation?: SimulationSettings }>): SimulationLayout | undefined {
  const simulations: SimulationLayout['simulations'] = [];
  let cells = 0;
  let scratchCells = 0;
  for (const { simulation } of sources) {
    if (!simulation) continue;
    const key = simulationKey(simulation);
    if (simulations.some(entry => entry.key === key)) continue;
    const size = simulation.width * simulation.height;
    simulations.push({ key, settings: simulation, grid: { base: cells, width: simulation.width, height: simulation.height, buffers: simulation.passes.length } });
    cells += size * simulation.passes.length;
    scratchCells = Math.max(scratchCells, size);
  }
  if (!simulations.length) return undefined;
  return { key: JSON.stringify(simulations.map(entry => entry.key)), simulations, cells, scratchCells };
}

export function simulationGridOf(layout: SimulationLayout | undefined, settings: SimulationSettings | undefined): SimulationGrid | undefined {
  if (!layout || !settings) return undefined;
  const key = simulationKey(settings);
  return layout.simulations.find(entry => entry.key === key)?.grid;
}

/** Declaration of the shared grid buffer read by implicit-surface shaders. */
export function simulationGridBindingWgsl(group: number): string {
  return `@group(${group}) @binding(${SIMULATION_GRID_BINDING}) var<storage, read> mxGrid: array<vec4u>;`;
}

/**
 * `gridSize()`, `gridLoadBits(b, p)`, `gridLoad(b, p)` and `gridSample(b, uv)` over one simulation's
 * buffers in `mxGrid`. Cell p covers [p, p + 1) (origin bottom-left, like fragCoord). Loads outside
 * the grid read zeros (like WebGL texelFetch); `gridSample` filters bilinearly between cell centres
 * over uv in [0, 1] and clamps to the edge cells.
 */
export function simulationHelpersWgsl(grid: SimulationGrid): string {
  const { base, width, height, buffers } = grid;
  return /* wgsl */ `fn gridSize() -> vec2f { return vec2f(${width}.0, ${height}.0); }
fn gridLoadBits(b: u32, p: vec2i) -> vec4u {
  if (any(p < vec2i(0)) || any(p >= vec2i(${width}, ${height}))) { return vec4u(0u); }
  return mxGrid[${base}u + min(b, ${buffers - 1}u) * ${width * height}u + u32(p.y) * ${width}u + u32(p.x)];
}
fn gridLoad(b: u32, p: vec2i) -> vec4f { return bitcast<vec4f>(gridLoadBits(b, p)); }
fn gridSample(b: u32, uv: vec2f) -> vec4f {
  let x = uv * gridSize() - 0.5;
  let f = x - floor(x);
  let lo = clamp(vec2i(floor(x)), vec2i(0), vec2i(${width - 1}, ${height - 1}));
  let hi = clamp(vec2i(floor(x)) + 1, vec2i(0), vec2i(${width - 1}, ${height - 1}));
  let bottom = mix(gridLoad(b, lo), gridLoad(b, vec2i(hi.x, lo.y)), f.x);
  let top = mix(gridLoad(b, vec2i(lo.x, hi.y)), gridLoad(b, hi), f.x);
  return mix(bottom, top, f.y);
}
`;
}

export const simulationEntryPoint = (pass: number): string => `mx_sim_pass${pass}`;

/** Bytes between the per-step uniforms (dynamic offset alignment). */
export const SIMULATION_STEP_STRIDE = 256;

/**
 * Compute module of one simulation: binding 0 reads the shared grid, binding 1 receives the pass
 * output (copied to the pass's buffer afterwards), binding 2 holds (frame, time) at a dynamic offset.
 */
export function simulationComputeWgsl(settings: SimulationSettings, grid: SimulationGrid): string {
  const stripped = stripWgslComments(settings.code);
  const entries = settings.passes.map((name, index) => {
    const bits = passSignature(name).exec(stripped)![1]!.includes('u');
    const value = `${name}(vec2f(id.xy) + 0.5, mxStep.frame, mxStep.time)`;
    return `@compute @workgroup_size(${SIMULATION_WORKGROUP_SIZE}, ${SIMULATION_WORKGROUP_SIZE})
fn ${simulationEntryPoint(index)}(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= ${grid.width}u || id.y >= ${grid.height}u) { return; }
  mxSimOut[id.y * ${grid.width}u + id.x] = ${bits ? value : `bitcast<vec4u>(${value})`};
}`;
  });
  return /* wgsl */ `@group(0) @binding(0) var<storage, read> mxGrid: array<vec4u>;
@group(0) @binding(1) var<storage, read_write> mxSimOut: array<vec4u>;
struct MxSimStep { frame: u32, time: f32 };
@group(0) @binding(2) var<uniform> mxStep: MxSimStep;
${simulationHelpersWgsl(grid)}
${stripped}
${entries.join('\n')}
`;
}
