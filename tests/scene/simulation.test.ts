import { describe, expect, it, vi } from 'vitest';
import { implicitLibraryWgsl, implicitProgram, validateImplicitSettings } from '../../src/scene/implicit.ts';
import {
  simulationComputeWgsl, simulationLayout, simulationStepCount, validateSimulationSettings, type SimulationSettings,
} from '../../src/scene/simulation.ts';
import { SimulationRuntime } from '../../src/render/simulation-runtime.ts';

const pass = (name: string, returns = 'vec4f'): string =>
  `fn ${name}(pos: vec2f, frame: u32, time: f32) -> ${returns} { return ${returns}(0); }`;
const settings = (overrides: Partial<SimulationSettings> = {}): SimulationSettings => validateSimulationSettings({
  code: `${pass('a')}\n${pass('b', 'vec4u')}`, passes: ['a', 'b'], width: 8, height: 4, ...overrides,
});
const bounds = { min: [-1, -1, -1], max: [1, 1, 1] };
const field = 'fn sdf(p: vec3f, time: f32) -> f32 { return gridLoad(1u, vec2i(0)).x; }';

describe('grid simulations', () => {
  it('validates pass functions and reserved names', () => {
    expect(settings()).toMatchObject({ passes: ['a', 'b'], width: 8, height: 4, rate: 60 });
    expect(() => settings({ passes: ['c'] })).toThrow(/fn c\(pos: vec2f/);
    expect(() => settings({ code: `${pass('a')}\nfn b(p: vec2f) -> vec4f { return vec4f(0); }` })).toThrow(/fn b\(pos: vec2f/);
    expect(() => settings({ code: `${pass('a')}\n${pass('b')}\nfn gridLoad() {}` })).toThrow(/reserved name 'gridLoad'/);
    expect(() => settings({ width: 4096, height: 4096 })).toThrow(/cells/);
    expect(() => validateImplicitSettings({ code: `${field}\nfn gridSize() -> f32 { return 1.0; }`, bounds, simulation: settings() }))
      .toThrow(/the simulation provides it/);
  });

  it('starts every instant from step 0 at a fixed rate', () => {
    expect(simulationStepCount({ rate: 60 }, -1)).toBe(0);
    expect(simulationStepCount({ rate: 60 }, 0)).toBe(1);
    expect(simulationStepCount({ rate: 60 }, 0.5)).toBe(31);
  });

  it('packs distinct simulations in one grid and links each field to its cells', () => {
    const first = settings();
    const second = settings({ width: 2, height: 2 });
    const implicits = [first, first, second].map(simulation => validateImplicitSettings({ code: field, bounds, simulation }));
    const layout = simulationLayout(implicits)!;
    expect(layout.simulations.map(entry => entry.grid)).toEqual([
      { base: 0, width: 8, height: 4, buffers: 2 }, { base: 64, width: 2, height: 2, buffers: 2 },
    ]);
    expect([layout.cells, layout.scratchCells]).toEqual([72, 32]);
    const program = implicitProgram(implicits[2]!, layout);
    expect(program.grid).toEqual({ base: 64, width: 2, height: 2, buffers: 2 });
    const library = implicitLibraryWgsl([program]);
    expect(library).toContain('fn mxi0_gridLoadBits(b: u32, p: vec2i) -> vec4u');
    expect(library).toContain('mxGrid[64u + min(b, 1u) * 4u');
    expect(library).toContain('return mxi0_gridLoad(1u, vec2i(0)).x;');
    expect(library).toContain('arrayLength(&mxGrid)');
    const wgsl = simulationComputeWgsl(first, layout.simulations[0]!.grid);
    expect(wgsl).toContain('mxSimOut[id.y * 8u + id.x] = bitcast<vec4u>(a(vec2f(id.xy) + 0.5, mxStep.frame, mxStep.time));');
    expect(wgsl).toContain('mxSimOut[id.y * 8u + id.x] = b(vec2f(id.xy) + 0.5, mxStep.frame, mxStep.time);');
  });

  it('advances by the missing steps and restarts from zeros when time goes back', async () => {
    vi.stubGlobal('GPUShaderStage', { COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', { STORAGE: 128, COPY_DST: 8, COPY_SRC: 4, UNIFORM: 64 });
    const log: string[] = [];
    const object = () => ({ destroy: () => undefined });
    const device = {
      limits: { maxStorageBufferBindingSize: 1 << 27, maxBufferSize: 1 << 28 },
      createShaderModule: () => ({ getCompilationInfo: async () => ({ messages: [] }) }),
      createBindGroupLayout: object, createPipelineLayout: object, createBindGroup: object, createBuffer: object,
      createComputePipelineAsync: async ({ compute }: { compute: { entryPoint: string } }) => compute.entryPoint,
      createCommandEncoder: () => ({
        beginComputePass: () => ({
          setPipeline: (pipeline: string) => log.push(pipeline), setBindGroup: () => undefined,
          dispatchWorkgroups: () => undefined, end: () => undefined,
        }),
        copyBufferToBuffer: () => undefined,
        clearBuffer: () => log.push('clear'),
        finish: () => ({}),
      }),
      queue: { writeBuffer: () => undefined, submit: () => undefined },
    } as unknown as GPUDevice;
    const layout = simulationLayout([{ simulation: settings({ rate: 10 }) }])!;
    const { runtime } = await SimulationRuntime.create(device, layout);
    expect(runtime!.advance(0.25)).toBe(true);
    expect(log.splice(0)).toEqual(['mx_sim_pass0', 'mx_sim_pass1', 'mx_sim_pass0', 'mx_sim_pass1', 'mx_sim_pass0', 'mx_sim_pass1']);
    expect(runtime!.advance(0.29)).toBe(false);
    runtime!.advance(0.35);
    expect(log.splice(0)).toEqual(['mx_sim_pass0', 'mx_sim_pass1']);
    runtime!.advance(0.1);
    expect(log.splice(0)).toEqual(['clear', 'mx_sim_pass0', 'mx_sim_pass1', 'mx_sim_pass0', 'mx_sim_pass1']);
    vi.unstubAllGlobals();
  });
});
