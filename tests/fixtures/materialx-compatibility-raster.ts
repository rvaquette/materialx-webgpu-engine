import inventory from '../../docs/generated/materialx-nodedefs.json';
import { prepareCpuValueProbe } from '../../scripts/materialx-compatibility-cpu.ts';
import { resolveSurface } from '../../src/materialx/surface-graph.ts';
import { emitLayeredSurface } from '../../src/compiler/surface-wgsl.ts';
import { assembleIrForwardShader } from '../../src/render/raster/ir-forward.ts';
import { runNodeOnGpu } from '../../src/gpu/exec.ts';
import { SURFACE_IR_UPSTREAM } from '../../src/compiler/surface-ir.ts';
import {
  OBJECT_TO_WORLD_INPUT, WORLD_TO_OBJECT_INPUT, OBJECT_POSITION_INPUT,
  OBJECT_NORMAL_INPUT, OBJECT_TANGENT_INPUT, OBJECT_BITANGENT_INPUT,
} from '../../src/compiler/ir.ts';
import type { ResolvedGraph, ResolvedInput, ResolvedNode } from '../../src/materialx/graph.ts';

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const TYPES = new Set(['float', 'color3', 'color4', 'vector2', 'vector3', 'vector4']);
const provenance = { namePath: '/probe' };
const literal = (name: string, value: string): ResolvedInput => ({
  name, type: 'float', source: { kind: 'value', type: 'float', value }, provenance,
});

export async function materialxRasterProbes(limit?: number, offset = 0) {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('No WebGPU adapter is available.');
  const device = await adapter.requestDevice();
  const results: { nodedef: string; status: 'matched' | 'different' | 'error'; expected?: number[]; actual?: number[]; message?: string }[] = [];
  const resources: { destroy(): void }[] = [];
  const buffer = (data: Float32Array, usage: GPUBufferUsageFlags) => {
    const result = device.createBuffer({ size: data.byteLength, usage: usage | GPUBufferUsage.COPY_DST });
    resources.push(result);
    device.queue.writeBuffer(result, 0, data);
    return result;
  };
  try {
    const frame = new Float32Array(108);
    frame.set(IDENTITY, 0);
    frame.set(IDENTITY, 16);
    frame.set([0, 0, 2, 0], 32);
    frame.set([0, 0, -1, 0], 36);
    frame.set(IDENTITY, 92);
    const frameBuffer = buffer(frame, GPUBufferUsage.UNIFORM);
    const vertices = new Float32Array([
      -1, -1, 0, 0, 0, 1, 0.25, 0.5, 1, 0, 0, 1,
       3, -1, 0, 0, 0, 1, 0.25, 0.5, 1, 0, 0, 1,
      -1,  3, 0, 0, 0, 1, 0.25, 0.5, 1, 0, 0, 1,
    ]);
    const vertexBuffer = buffer(vertices, GPUBufferUsage.VERTEX);
    const environment = device.createTexture({ size: [1, 1], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING });
    const target = device.createTexture({ size: [1, 1], format: 'rgba32float', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
    const readback = device.createBuffer({ size: 256, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    resources.push(environment, target, readback);
    const sampler = device.createSampler();
    let eligible = 0;
    for (const definition of inventory.definitions) {
      if (definition.origin !== 'library' || definition.cpuProbe.status !== 'evaluated'
          || definition.outputs.length !== 1 || !TYPES.has(definition.outputs[0]!.type)) continue;
      if (eligible++ < offset) continue;
      if (limit !== undefined && results.length >= limit) break;
      device.pushErrorScope('validation');
      let result: typeof results[number];
      try {
        const probe = prepareCpuValueProbe(definition);
        if (probe.status !== 'evaluated') throw new Error(`Stale CPU probe: ${definition.nodedef}.`);
        const value = await runNodeOnGpu(device, probe.ir, {
          varyings: {
            position: [0, 0, 0], normal: [0, 0, 1], tangent: [1, 0, 0],
            bitangent: [0, 1, 0], texcoord: [0.25, 0.5], viewDir: [0, 0, 1],
          },
          inputs: {
            [OBJECT_TO_WORLD_INPUT]: IDENTITY, [WORLD_TO_OBJECT_INPUT]: IDENTITY,
            [OBJECT_POSITION_INPUT]: [0, 0, 0], [OBJECT_NORMAL_INPUT]: [0, 0, 1],
            [OBJECT_TANGENT_INPUT]: [1, 0, 0], [OBJECT_BITANGENT_INPUT]: [0, 1, 0],
          },
        });
        const raw = [...value.output];
        const expected = raw.length === 1 ? [raw[0]!, raw[0]!, raw[0]!]
          : raw.length === 2 ? [raw[0]!, raw[1]!, 0] : raw.slice(0, 3);
        const surface: ResolvedNode = {
          id: 'surface', category: 'standard_surface', type: 'surfaceshader', provenance,
          inputs: [
            literal('base', '0'), literal('specular', '0'), literal('emission', '1'),
            { name: 'emission_color', type: 'color3', source: { kind: 'connection', nodeId: 'probe' }, provenance },
          ],
        };
        const graph: ResolvedGraph = {
          nodes: new Map([...probe.graph.nodes, ['surface', surface]]),
          terminals: [{ name: 'surfaceshader', type: 'surfaceshader', nodeId: 'surface', provenance }],
        };
        const diagnostics: string[] = [];
        const sink = (diagnostic: { level: string; message: string }) => {
          if (diagnostic.level !== 'info') diagnostics.push(`${diagnostic.level}: ${diagnostic.message}`);
        };
        const resolved = resolveSurface(graph, { onDiagnostic: sink, supportedUpstream: SURFACE_IR_UPSTREAM });
        if (!resolved) throw new Error('Could not resolve standard surface.');
        const material = emitLayeredSurface(graph, resolved, sink);
        if (diagnostics.length) throw new Error(diagnostics.join('\n'));
        const shader = assembleIrForwardShader(material, { rasterQuality: 'interactive' });
        const module = device.createShaderModule({ code: shader.code });
        const messages = (await module.getCompilationInfo()).messages.filter(message => message.type === 'error');
        if (messages.length) throw new Error(messages.map(message => `${message.lineNum}:${message.linePos} ${message.message}`).join('\n'));
        const pipeline = await device.createRenderPipelineAsync({
          layout: 'auto',
          vertex: { module, entryPoint: shader.vertexEntry, buffers: [{
            arrayStride: 48, attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },
              { shaderLocation: 1, offset: 12, format: 'float32x3' },
              { shaderLocation: 2, offset: 24, format: 'float32x2' },
              { shaderLocation: 3, offset: 32, format: 'float32x4' },
            ],
          }] },
          fragment: { module, entryPoint: shader.fragmentEntry, targets: [{ format: 'rgba32float' }] },
        });
        const frameGroup = device.createBindGroup({ layout: pipeline.getBindGroupLayout(3), entries: [
          { binding: 0, resource: { buffer: frameBuffer } },
          { binding: 4, resource: environment.createView() },
          { binding: 5, resource: sampler },
        ] });
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginRenderPass({ colorAttachments: [{
          view: target.createView(), loadOp: 'clear', storeOp: 'store',
          clearValue: { r: -17, g: -17, b: -17, a: 0 },
        }] });
        pass.setPipeline(pipeline);
        pass.setBindGroup(3, frameGroup);
        pass.setVertexBuffer(0, vertexBuffer);
        pass.draw(3);
        pass.end();
        encoder.copyTextureToBuffer({ texture: target }, { buffer: readback, bytesPerRow: 256 }, [1, 1]);
        device.queue.submit([encoder.finish()]);
        await readback.mapAsync(GPUMapMode.READ);
        const pixel = Array.from(new Float32Array(readback.getMappedRange().slice(0, 16)));
        readback.unmap();
        if (pixel[3] !== 1) throw new Error(`Raster probe did not draw an opaque pixel (alpha ${pixel[3]}).`);
        const actual = pixel.slice(0, 3);
        if ([...expected, ...actual].some(component => !Number.isFinite(component))) throw new Error('Non-finite probe output.');
        const matched = actual.every((component, index) =>
          Math.abs(component - expected[index]!) <= 1e-4 * Math.max(1, Math.abs(expected[index]!)));
        result = { nodedef: definition.nodedef, status: matched ? 'matched' : 'different', expected, actual };
      } catch (error) {
        result = { nodedef: definition.nodedef, status: 'error', message: error instanceof Error ? `${error.name}: ${error.message}` : String(error) };
      }
      const validation = await device.popErrorScope();
      if (validation) result = { nodedef: definition.nodedef, status: 'error', message: [result.message, validation.message].filter(Boolean).join('\n') };
      results.push(result);
    }
    return { adapter: { vendor: adapter.info.vendor, architecture: adapter.info.architecture, device: adapter.info.device }, results };
  } finally {
    for (const resource of resources) resource.destroy();
    device.destroy();
  }
}
