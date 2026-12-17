// GPU state of a scene's grid simulations (src/scene/simulation.ts): the shared grid buffer read
// by implicit fields, one compute pipeline per pass, and the step counter of each simulation.
// `advance(seconds)` encodes the missing steps (or restarts from zeros when time goes back), so
// every instant shows the same state whatever the playback, seek or export order.

import { compileShaderWithDiagnostics, type ShaderCompilationError } from '../gpu/shader-diagnostics.ts';
import {
  SIMULATION_STEP_STRIDE, SIMULATION_WORKGROUP_SIZE, simulationComputeWgsl, simulationEntryPoint, simulationStepCount,
  type SimulationGrid, type SimulationLayout, type SimulationSettings,
} from '../scene/simulation.ts';

/** Steps encoded per queue submission (and per-step uniforms written at once). */
const STEPS_PER_SUBMIT = 128;
const CELL_BYTES = 16;

interface SimulationProgram {
  settings: SimulationSettings;
  grid: SimulationGrid;
  pipelines: GPUComputePipeline[];
  uniform: GPUBuffer;
  bindGroup: GPUBindGroup;
  steps: number;
}

export class SimulationRuntime {
  readonly key: string;
  /** Latest buffers of every simulation (SimulationGrid cell ranges), bound read-only by the renderers. */
  readonly buffer: GPUBuffer;
  readonly #device: GPUDevice;
  readonly #scratch: GPUBuffer;
  readonly #programs: SimulationProgram[];

  private constructor(device: GPUDevice, key: string, buffer: GPUBuffer, scratch: GPUBuffer, programs: SimulationProgram[]) {
    this.#device = device;
    this.key = key;
    this.buffer = buffer;
    this.#scratch = scratch;
    this.#programs = programs;
  }

  /** Compiles every pass; WGSL errors are returned instead of a runtime. */
  static async create(device: GPUDevice, layout: SimulationLayout): Promise<{ runtime?: SimulationRuntime; errors: ShaderCompilationError[] }> {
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
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: 8 } },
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
      label: 'Simulation pass output', size: layout.scratchCells * CELL_BYTES, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    });
    const programs = layout.simulations.map(({ settings, grid }, index): SimulationProgram => {
      const uniform = device.createBuffer({
        label: `Simulation ${index} steps`, size: STEPS_PER_SUBMIT * SIMULATION_STEP_STRIDE,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      const bindGroup = device.createBindGroup({
        layout: bindGroupLayout, entries: [
          { binding: 0, resource: { buffer } },
          { binding: 1, resource: { buffer: scratch } },
          { binding: 2, resource: { buffer: uniform, size: 8 } },
        ],
      });
      return { settings, grid, pipelines: pipelines[index]!, uniform, bindGroup, steps: 0 };
    });
    return { runtime: new SimulationRuntime(device, layout.key, buffer, scratch, programs), errors };
  }

  /** Brings every simulation to its state at `seconds` of scene time; true when a buffer changed. */
  advance(seconds: number): boolean {
    const device = this.#device;
    let changed = false;
    for (const program of this.#programs) {
      const target = simulationStepCount(program.settings, seconds);
      if (target === program.steps) continue;
      changed = true;
      const { base, width, height, buffers } = program.grid;
      const cells = width * height;
      let encoder = device.createCommandEncoder({ label: 'Simulation steps' });
      if (target < program.steps) {
        encoder.clearBuffer(this.buffer, base * CELL_BYTES, cells * buffers * CELL_BYTES);
        program.steps = 0;
      }
      const groups: [number, number] = [Math.ceil(width / SIMULATION_WORKGROUP_SIZE), Math.ceil(height / SIMULATION_WORKGROUP_SIZE)];
      while (program.steps < target) {
        const count = Math.min(STEPS_PER_SUBMIT, target - program.steps);
        const data = new DataView(new ArrayBuffer(count * SIMULATION_STEP_STRIDE));
        for (let step = 0; step < count; step++) {
          const frame = program.steps + step;
          data.setUint32(step * SIMULATION_STEP_STRIDE, frame, true);
          data.setFloat32(step * SIMULATION_STEP_STRIDE + 4, frame / program.settings.rate, true);
        }
        device.queue.writeBuffer(program.uniform, 0, data.buffer);
        for (let step = 0; step < count; step++) {
          program.pipelines.forEach((pipeline, pass) => {
            const compute = encoder.beginComputePass({ label: `Simulation pass ${pass}` });
            compute.setPipeline(pipeline);
            compute.setBindGroup(0, program.bindGroup, [step * SIMULATION_STEP_STRIDE]);
            compute.dispatchWorkgroups(groups[0], groups[1]);
            compute.end();
            encoder.copyBufferToBuffer(this.#scratch, 0, this.buffer, (base + pass * cells) * CELL_BYTES, cells * CELL_BYTES);
          });
        }
        device.queue.submit([encoder.finish()]);
        encoder = device.createCommandEncoder({ label: 'Simulation steps' });
        program.steps += count;
      }
      if (target === 0) device.queue.submit([encoder.finish()]);
    }
    return changed;
  }

  destroy(): void {
    this.buffer.destroy();
    this.#scratch.destroy();
    for (const program of this.#programs) program.uniform.destroy();
  }
}
