import { describe, expect, it, vi } from 'vitest';
import { implicitLibraryWgsl, implicitProgram, validateImplicitCode, validateImplicitSettings } from '../../src/scene/implicit.ts';
import {
  simulationComputeWgsl, simulationLayout, simulationStepCount, validateSimulationSettings, type SimulationInput, type SimulationSettings,
} from '../../src/scene/simulation.ts';
import { SimulationRuntime } from '../../src/render/simulation-runtime.ts';

const pass = (name: string, returns = 'vec4f', pos = 'vec2f'): string =>
  `fn ${name}(pos: ${pos}, frame: u32, time: f32) -> ${returns} { return ${returns}(0); }`;
const settings = (overrides: Partial<SimulationInput> = {}): SimulationSettings => validateSimulationSettings({
  code: `${pass('a')}\n${pass('b', 'vec4u')}`, passes: ['a', 'b'], width: 8, height: 4, ...overrides,
});
const bounds = { min: [-1, -1, -1], max: [1, 1, 1] };
const field = 'fn sdf(p: vec3f, time: f32) -> f32 { return gridLoad(1u, vec2i(0)).x; }';

describe('grid simulations', () => {
  it('validates passes, their own sizes and reserved names', () => {
    expect(settings()).toMatchObject({ width: 8, height: 4, rate: 60, inputs: [],
      passes: [{ name: 'a', width: 8, height: 4, depth: 1, once: false }, { name: 'b', width: 8, height: 4, depth: 1, once: false }] });
    const volume = settings({ code: `${pass('a', 'vec4f', 'vec3f')}\n${pass('b')}`, passes: [{ name: 'a', width: 4, height: 4, depth: 4, once: true }, 'b'] });
    expect(volume.passes[0]).toEqual({ name: 'a', width: 4, height: 4, depth: 4, once: true });
    expect(() => settings({ passes: [{ name: 'a', depth: 4 }, 'b'] })).toThrow(/fn a\(pos: vec3f/);
    expect(() => settings({ passes: ['c'] })).toThrow(/fn c\(pos: vec2f/);
    expect(() => settings({ passes: [{ name: 'a', size: 2 } as never] })).toThrow(/unknown keys: size/);
    expect(() => settings({ code: `${pass('a')}\n${pass('b')}\nfn envSample() {}` })).toThrow(/reserved name 'envSample'/);
    expect(() => settings({ width: 4096, height: 4096 })).toThrow(/cells/);
    expect(() => settings({ inputs: Array(65).fill(0) })).toThrow(/inputs/);
    expect(() => validateImplicitSettings({ code: `${field}\nfn gridSize() -> f32 { return 1.0; }`, bounds, simulation: settings() }))
      .toThrow(/the simulation provides it/);
    expect(() => validateImplicitCode('fn sdf(p: vec3f, time: f32) -> f32 { return 1.0; }\nfn cameraEye() -> vec3f { return vec3f(0.0); }'))
      .toThrow(/the engine provides it/);
  });

  it('starts every instant from step 0 at a fixed rate', () => {
    expect(simulationStepCount({ rate: 60 }, -1)).toBe(0);
    expect(simulationStepCount({ rate: 60 }, 0)).toBe(1);
    expect(simulationStepCount({ rate: 60 }, 0.5)).toBe(31);
  });

  it('packs distinct simulations and their inputs in one grid and links each field to its cells', () => {
    const first = settings({ inputs: [1, 2] });
    const second = settings({ width: 2, height: 2 });
    const implicits = [first, settings({ inputs: [3] }), second].map(simulation => validateImplicitSettings({ code: field, bounds, simulation }));
    const layout = simulationLayout(implicits)!;
    // Inputs are not part of a simulation's identity: the second field shares the first one's cells.
    expect(layout.simulations.map(entry => [entry.grid.base, entry.grid.inputs, entry.grid.buffers.map(buffer => buffer.offset)]))
      .toEqual([[0, 64, [0, 32]], [80, 8, [0, 4]]]);
    expect([layout.cells, layout.scratchCells]).toEqual([104, 32]);
    const library = implicitLibraryWgsl([implicitProgram(implicits[2]!, layout)]);
    expect(library).toContain('fn mxi0_gridLoadBits3(b: u32, p: vec3i) -> vec4u');
    expect(library).toContain('return mxGrid[80u + d.x + (u32(p.z) * d.z + u32(p.y)) * d.y + u32(p.x)];');
    expect(library).toContain('fn mxi0_gridInput(i: u32) -> vec4f { return bitcast<vec4f>(mxGrid[88u + min(i, 15u)]); }');
    expect(library).toContain('return mxi0_gridLoad(1u, vec2i(0)).x;');
    expect(library).toContain('fn mxi0_envSample(d: vec3f, lod: f32) -> vec3f { return mx_implicit_env(d, lod); }');
    expect(library).toContain('arrayLength(&mxGrid)');
    const volume = settings({ code: `${pass('a', 'vec4f', 'vec3f')}\n${pass('b', 'vec4u')}`, passes: [{ name: 'a', width: 4, height: 4, depth: 4 }, 'b'] });
    const wgsl = simulationComputeWgsl(volume, simulationLayout([{ simulation: volume }])!.simulations[0]!.grid);
    expect(wgsl).toContain('mxSimOut[(id.z * 4u + id.y) * 4u + id.x] = bitcast<vec4u>(a(vec3f(id) + 0.5, mxStep.frame, mxStep.time));');
    expect(wgsl).toContain('mxSimOut[(id.z * 4u + id.y) * 8u + id.x] = b(vec2f(id.xy) + 0.5, mxStep.frame, mxStep.time);');
    expect(wgsl).toContain('fn envSample(d: vec3f, lod: f32) -> vec3f {');
  });

  it('advances by the missing steps, skips once passes after step 0 and writes live inputs', async () => {
    vi.stubGlobal('GPUShaderStage', { COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', { STORAGE: 128, COPY_DST: 8, COPY_SRC: 4, UNIFORM: 64 });
    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4 });
    try {
      const log: string[] = [];
      const writes: Array<{ offset: number; data: number[] }> = [];
      const object = () => ({ destroy: () => undefined, createView: () => ({}) });
      const device = {
        limits: { maxStorageBufferBindingSize: 1 << 27, maxBufferSize: 1 << 28 },
        createShaderModule: () => ({ getCompilationInfo: async () => ({ messages: [] }) }),
        createBindGroupLayout: object, createPipelineLayout: object, createBindGroup: object, createBuffer: object,
        createTexture: object, createSampler: object,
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
        queue: {
          writeBuffer: (_buffer: unknown, offset: number, data: unknown) => {
            if (data instanceof Float32Array) writes.push({ offset, data: [...data.slice(0, 3)] });
          },
          submit: () => undefined,
        },
      } as unknown as GPUDevice;
      const simulation = settings({ rate: 10, inputs: [5], passes: [{ name: 'a', once: true }, 'b'] });
      const layout = simulationLayout([{ simulation }])!;
      const { runtime } = await SimulationRuntime.create(device, layout);
      // Inputs land after the two 8 × 4 buffers (cell 64, 16 bytes each).
      expect(writes).toEqual([{ offset: 64 * 16, data: [5, 0, 0] }]);
      expect(runtime!.advance(0.25)).toBe(true);
      expect(log.splice(0)).toEqual(['mx_sim_pass0', 'mx_sim_pass1', 'mx_sim_pass1', 'mx_sim_pass1']);
      expect(runtime!.advance(0.29)).toBe(false);
      runtime!.advance(0.35);
      expect(log.splice(0)).toEqual(['mx_sim_pass1']);
      runtime!.advance(0.1);
      expect(log.splice(0)).toEqual(['clear', 'mx_sim_pass0', 'mx_sim_pass1', 'mx_sim_pass1']);
      expect(runtime!.setInputs(layout.simulations[0]!.key, [7, 8])).toBe(true);
      expect(writes.at(-1)).toEqual({ offset: 64 * 16, data: [7, 8, 0] });
      expect(runtime!.setInputs('other', [1])).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
