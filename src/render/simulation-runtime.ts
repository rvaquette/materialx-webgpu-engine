// GPU state of a scene's grid simulations (src/scene/simulation.ts): the shared grid buffer read
// by implicit fields, one compute pipeline per pass, and the step counter of each simulation.
// `advance(seconds)` encodes the missing steps (or restarts from zeros when time goes back), so
// every instant shows the same state whatever the playback, seek or export order. Live inputs
// (gridInput) are written into each simulation's input cells without a rebuild.

import { compileShaderWithDiagnostics, type ShaderCompilationError } from '../gpu/shader-diagnostics.ts';
import { audioRegionData, type AudioRegion, type SoundAnalysis } from '../music/sound-analysis.ts';
import {
  SIMULATION_INPUTS, SIMULATION_STEP_STRIDE, SIMULATION_WORKGROUP_SIZE, simulationComputeWgsl, simulationEntryPoint,
  simulationStepCount, type SimulationGrid, type SimulationLayout, type SimulationSettings,
} from '../scene/simulation.ts';

/** Steps whose uniforms are written at once (each step is still its own submission). */
const STEPS_PER_SUBMIT = 128;
const CELL_BYTES = 16;

interface SimulationProgram {
  key: string;
  settings: SimulationSettings;
  grid: SimulationGrid;
  pipelines: GPUComputePipeline[];
  uniform: GPUBuffer;
  bindGroup: GPUBindGroup;
  steps: number;
}

/** The scene's environment map as the passes read it (envSample); absent = black. */
export interface SimulationEnvironment { view: GPUTextureView; sampler: GPUSampler }

type EnvironmentFallback = { texture: GPUTexture; view: GPUTextureView; sampler: GPUSampler };

export class SimulationRuntime {
  readonly key: string;
  /** Latest buffers and inputs of every simulation (SimulationGrid cell ranges), bound read-only by the renderers. */
  readonly buffer: GPUBuffer;
  readonly #device: GPUDevice;
  readonly #scratch: GPUBuffer;
  readonly #programs: SimulationProgram[];
  readonly #layout: GPUBindGroupLayout;
  readonly #fallback: EnvironmentFallback;
  #environment = false;

  private constructor(device: GPUDevice, key: string, buffer: GPUBuffer, scratch: GPUBuffer, programs: SimulationProgram[],
    layout: GPUBindGroupLayout, fallback: EnvironmentFallback) {
    this.#device = device;
    this.key = key;
    this.buffer = buffer;
    this.#scratch = scratch;
    this.#programs = programs;
    this.#layout = layout;
    this.#fallback = fallback;
  }

  /** Compiles every pass; WGSL errors are returned instead of a runtime. */
  static async create(device: GPUDevice, layout: SimulationLayout, environment?: SimulationEnvironment):
    Promise<{ runtime?: SimulationRuntime; errors: ShaderCompilationError[] }> {
    const bytes = layout.cells * CELL_BYTES;
    const limit = Math.min(device.limits.maxStorageBufferBindingSize, device.limits.maxBufferSize);
    if (bytes > limit) throw new RangeError(`Simulation buffers need ${bytes} bytes; this GPU binds at most ${limit}.`);
    const compiled = await Promise.all(layout.simulations.map(({ settings, grid }, index) =>
      compileShaderWithDiagnostics(device, simulationComputeWgsl(settings, grid), `Simulation ${index}`)));
    const errors = compiled.flatMap(result => result.errors);
    if (errors.length) return { errors };
    const bindGroupLayout = device.createBindGroupLayout({
      label: 'Simulation step', entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: 16 } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'float' } },
        { binding: 4, visibility: GPUShaderStage.COMPUTE, sampler: { type: 'filtering' } },
      ],
    });
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [bindGroupLayout] });
    const pipelines = await Promise.all(layout.simulations.map(({ settings }, index) => Promise.all(settings.passes.map((_, pass) =>
      device.createComputePipelineAsync({
        label: `Simulation ${index} pass ${pass}`, layout: pipelineLayout,
        compute: { module: compiled[index]!.module, entryPoint: simulationEntryPoint(pass) },
      })))));
    const buffer = device.createBuffer({
      label: 'Simulation grid', size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
    const scratch = device.createBuffer({
      label: 'Simulation pass output', size: Math.max(layout.scratchCells, 1) * CELL_BYTES, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    });
    const texture = device.createTexture({ label: 'Simulation environment fallback', size: [1, 1], format: 'rgba16float', usage: GPUTextureUsage.TEXTURE_BINDING });
    const fallback = { texture, view: texture.createView(), sampler: device.createSampler() };
    const programs = layout.simulations.map(({ key, settings, grid }, index): SimulationProgram => ({
      key, settings, grid, pipelines: pipelines[index]!, steps: 0,
      uniform: device.createBuffer({
        label: `Simulation ${index} steps`, size: STEPS_PER_SUBMIT * SIMULATION_STEP_STRIDE,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      }),
      bindGroup: undefined as unknown as GPUBindGroup,
    }));
    const runtime = new SimulationRuntime(device, layout.key, buffer, scratch, programs, bindGroupLayout, fallback);
    runtime.setEnvironment(environment);
    for (const program of programs) runtime.#writeInputs(program, program.settings.inputs);
    for (const { data, base } of layout.surfaces) device.queue.writeBuffer(buffer, base * CELL_BYTES, data);
    return { runtime, errors };
  }

  /** Rebinds the environment map the passes sample; later steps read it (steps already taken are kept). */
  setEnvironment(environment: SimulationEnvironment | undefined): void {
    this.#environment = environment !== undefined;
    const { view, sampler } = environment ?? this.#fallback;
    for (const program of this.#programs) {
      program.bindGroup = this.#device.createBindGroup({
        layout: this.#layout, entries: [
          { binding: 0, resource: { buffer: this.buffer } },
          { binding: 1, resource: { buffer: this.#scratch } },
          { binding: 2, resource: { buffer: program.uniform, size: 16 } },
          { binding: 3, resource: view },
          { binding: 4, resource: sampler },
        ],
      });
    }
  }

  /**
   * Replaces the live inputs of the simulation `key` (simulationKey); false when the scene has none.
   * A stateless simulation recomputes its current step at the next `advance`, even at the same instant.
   */
  setInputs(key: string, values: readonly number[]): boolean {
    const program = this.#programs.find(candidate => candidate.key === key);
    if (!program) return false;
    this.#writeInputs(program, values);
    if (program.settings.stateless && program.steps > 0) program.steps--;
    return true;
  }

  #writeInputs(program: SimulationProgram, values: readonly number[]): void {
    const data = new Float32Array(SIMULATION_INPUTS * 4);
    data.set(values.slice(0, data.length));
    this.#device.queue.writeBuffer(this.buffer, (program.grid.base + program.grid.inputs) * CELL_BYTES, data);
  }

  /** Stores a linked sound's analysis in its grid cells (SimulationLayout.sounds). */
  writeAudio(region: AudioRegion, analysis: SoundAnalysis): void {
    if (analysis.frames !== region.frames) throw new Error('Sound analysis does not match its grid cells.');
    this.#device.queue.writeBuffer(this.buffer, region.base * CELL_BYTES, audioRegionData(analysis));
  }

  /** Brings every simulation to its state at `seconds` of scene time; true when a buffer changed. */
  advance(seconds: number): boolean {
    const device = this.#device;
    let changed = false;
    for (const program of this.#programs) {
      const target = simulationStepCount(program.settings, seconds);
      if (target === program.steps) continue;
      changed = true;
      const { base, buffers } = program.grid;
      let encoder = device.createCommandEncoder({ label: 'Simulation steps' });
      // A stateless simulation only depends on the instant: after step 0 (its `once` passes), only
      // the last step is computed, so a slow step never makes the view catch up on more of them.
      const stateless = program.settings.stateless;
      if (target < program.steps) {
        if (stateless && target > 0) program.steps = target - 1;
        else {
          encoder.clearBuffer(this.buffer, base * CELL_BYTES, program.grid.inputs * CELL_BYTES);
          program.steps = 0;
        }
      }
      while (program.steps < target) {
        if (stateless && program.steps > 0) program.steps = Math.max(program.steps, target - 1);
        const count = stateless ? 1 : Math.min(STEPS_PER_SUBMIT, target - program.steps);
        const data = new DataView(new ArrayBuffer(count * SIMULATION_STEP_STRIDE));
        for (let step = 0; step < count; step++) {
          const frame = program.steps + step;
          data.setUint32(step * SIMULATION_STEP_STRIDE, frame, true);
          data.setFloat32(step * SIMULATION_STEP_STRIDE + 4, frame / program.settings.rate, true);
          data.setUint32(step * SIMULATION_STEP_STRIDE + 8, this.#environment ? 1 : 0, true);
        }
        device.queue.writeBuffer(program.uniform, 0, data.buffer);
        // One submission per step: a heavy step (a baked volume) never joins others in a
        // command buffer long enough to trip the driver's watchdog.
        for (let step = 0; step < count; step++) {
          const frame = program.steps + step;
          program.pipelines.forEach((pipeline, index) => {
            const pass = program.settings.passes[index]!;
            if (pass.once && frame > 0) return;
            const buffer = buffers[index]!;
            const compute = encoder.beginComputePass({ label: `Simulation pass ${pass.name}` });
            compute.setPipeline(pipeline);
            compute.setBindGroup(0, program.bindGroup, [step * SIMULATION_STEP_STRIDE]);
            compute.dispatchWorkgroups(Math.ceil(buffer.width / SIMULATION_WORKGROUP_SIZE),
              Math.ceil(buffer.height / SIMULATION_WORKGROUP_SIZE), buffer.depth);
            compute.end();
            const cells = buffer.width * buffer.height * buffer.depth;
            encoder.copyBufferToBuffer(this.#scratch, 0, this.buffer, (base + buffer.offset) * CELL_BYTES, cells * CELL_BYTES);
          });
          device.queue.submit([encoder.finish()]);
          encoder = device.createCommandEncoder({ label: 'Simulation steps' });
        }
        program.steps += count;
      }
      if (target === 0) device.queue.submit([encoder.finish()]);
    }
    return changed;
  }

  destroy(): void {
    this.buffer.destroy();
    this.#scratch.destroy();
    this.#fallback.texture.destroy();
    for (const program of this.#programs) program.uniform.destroy();
  }
}
