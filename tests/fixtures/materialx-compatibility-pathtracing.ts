import inventory from '../../docs/generated/materialx-nodedefs.json';
import { prepareCpuValueProbe } from '../../scripts/materialx-compatibility-cpu.ts';
import { resolveSurface } from '../../src/materialx/surface-graph.ts';
import { SURFACE_IR_UPSTREAM } from '../../src/compiler/surface-ir.ts';
import { runNodeOnGpu } from '../../src/gpu/exec.ts';
import { buildMaterialDispatch } from '../../src/render/pathtracing/material-variant.ts';
import { pathTraceClosureDispatch, pathTraceComputeWgsl, PT_UNIFORM_FLOATS } from '../../src/render/pathtracing/compute.ts';
import { PT_MATERIAL_RECORD_FLOATS } from '../../src/render/pathtracing/material-record.ts';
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

export async function materialxPathTracingProbes(limit?: number, offset = 0) {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('No WebGPU adapter is available.');
  const device = await adapter.requestDevice();
  const results: { nodedef: string; status: 'matched' | 'different' | 'error'; expected?: number[]; actual?: number[]; message?: string }[] = [];
  const resources: GPUBuffer[] = [];
  const upload = (data: Float32Array | Uint32Array, usage: GPUBufferUsageFlags) => {
    const result = device.createBuffer({ size: data.byteLength, usage: usage | GPUBufferUsage.COPY_DST });
    resources.push(result);
    device.queue.writeBuffer(result, 0, data);
    return result;
  };
  try {
    const uniforms = new Float32Array(PT_UNIFORM_FLOATS);
    uniforms.set([0, 0, -1, 0], 20);
    uniforms.set([1, 1, 0, 0], 100);
    const nodes = new Float32Array([-1, -1, -0.01, 0, 3, 3, 0.01, 0, 0, 1, 0, 0]);
    const positions = [[-1, -1, 0], [3, -1, 0], [-1, 3, 0]];
    const triangles = new Float32Array(19);
    for (let i = 0; i < 3; i++) {
      triangles.set(positions[i]!, i * 3);
      triangles.set([0, 0, 1], 9 + i * 3);
    }
    const material = new Float32Array(PT_MATERIAL_RECORD_FLOATS);
    const uv = new Float32Array(75);
    uv.set([0.25, 0.5, 0.25, 0.5, 0.25, 0.5, 0], 0);
    uv.set(IDENTITY, 7);
    uv.set(IDENTITY, 23);
    uv.set([0, 1, 2], 39);
    for (let i = 0; i < 3; i++) uv.set([...positions[i]!, 0, 0, 1, 1, 0, 0, 1, 1], 42 + i * 11);
    const tangent = new Float32Array([1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1]);
    const inputs = [
      upload(uniforms, GPUBufferUsage.UNIFORM),
      upload(nodes, GPUBufferUsage.STORAGE), upload(triangles, GPUBufferUsage.STORAGE),
      upload(new Uint32Array([0]), GPUBufferUsage.STORAGE), upload(material, GPUBufferUsage.STORAGE),
      device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC }),
      upload(uv, GPUBufferUsage.STORAGE), upload(tangent, GPUBufferUsage.STORAGE),
    ];
    resources.push(inputs[5]!);
    const readback = device.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    resources.push(readback);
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
        const resolved = resolveSurface(graph, {
          supportedUpstream: SURFACE_IR_UPSTREAM,
          onDiagnostic: diagnostic => { if (diagnostic.level !== 'info') diagnostics.push(diagnostic.message); },
        });
        if (!resolved || diagnostics.length) throw new Error(diagnostics.join('\n') || 'Could not resolve standard surface.');
        const dispatch = buildMaterialDispatch([{ materialIndex: 0, graph, surface: resolved }]);
        const closureDispatch = pathTraceClosureDispatch(dispatch, material);
        const code = pathTraceComputeWgsl({ dispatch, closureDispatch, maxLobes: 1, pruneUnusedFunctions: true }) + `
@compute @workgroup_size(1) fn p28_probe() {
  mx_begin_sample(0u, 0u);
  var state = pcg_hash(12345u);
  let origin = vec3f(0, 0, 1);
  let direction = vec3f(0, 0, -1);
  let hit = traverse(origin, direction, 100.0, false);
  accum[0] = vec4f(integrate(origin, direction, direction, &state), select(0.0, 1.0, hit.hitAny));
}`;
        const module = device.createShaderModule({ code });
        const messages = (await module.getCompilationInfo()).messages.filter(message => message.type === 'error');
        if (messages.length) throw new Error(messages.map(message => `${message.lineNum}:${message.linePos} ${message.message}`).join('\n'));
        const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'p28_probe' } });
        const group = device.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: inputs.map((item, binding) => ({ binding, resource: { buffer: item } })),
        });
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginComputePass();
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, group);
        pass.dispatchWorkgroups(1);
        pass.end();
        encoder.copyBufferToBuffer(inputs[5]!, 0, readback, 0, 16);
        device.queue.submit([encoder.finish()]);
        await readback.mapAsync(GPUMapMode.READ);
        const pixel = Array.from(new Float32Array(readback.getMappedRange().slice(0, 16)));
        readback.unmap();
        if (pixel[3] !== 1) throw new Error(`Path-tracing probe missed its triangle (alpha ${pixel[3]}).`);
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
