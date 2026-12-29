import { chromium, expect, test } from '@playwright/test';
import { existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { join } from 'node:path';

test('signed mixes preserve coverage and colored unlit transmission on WebGPU', async ({ baseURL }) => {
  test.setTimeout(300_000);
  const browser = await chromium.launch({
    channel: 'chrome', args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist'],
  });
  try {
    const page = await browser.newPage();
    await page.route('**/surface-mix-signed', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
    await page.goto(`${baseURL}/surface-mix-signed`);
    const result = await page.evaluate(async () => {
      const adapter = await navigator.gpu?.requestAdapter();
      if (!adapter) throw new Error('WebGPU unavailable');
      const device = await adapter.requestDevice();
      const surfacePath = '/src/materialx/surface-graph.ts';
      const compilerPath = '/src/compiler/surface-wgsl.ts';
      const rasterPath = '/src/render/raster/ir-forward.ts';
      const dispatchPath = '/src/render/pathtracing/material-variant.ts';
      const computePath = '/src/render/pathtracing/compute.ts';
      const { resolveSurface } = await import(surfacePath);
      const { emitLayeredSurface } = await import(compilerPath);
      const { assembleIrForwardShader } = await import(rasterPath);
      const { buildMaterialDispatch } = await import(dispatchPath);
      const { pathTraceComputeWgsl, PT_UNIFORM_SIZE } = await import(computePath);
      const value = (name: string, type: string, v: string) => ({
        name, type, source: { kind: 'value', type, value: v }, provenance: { namePath: name },
      });
      const conn = (name: string, type: string, nodeId: string) => ({
        name, type, source: { kind: 'connection', nodeId }, provenance: { namePath: name },
      });
      const node = (id: string, category: string, type: string, inputs: unknown[]) => ({
        id, category, type, inputs, provenance: { namePath: id },
      });
      const emission = (color: string) => [value('base', 'float', '0'), value('specular', 'float', '0'),
        value('emission', 'float', '1'), value('emission_color', 'color3', color)];
      const graph = {
        terminals: [{ name: 'surfaceshader', type: 'surfaceshader', nodeId: 'mix', provenance: { namePath: 'mix' } }],
        nodes: new Map([
          ['mix', node('mix', 'mix', 'surfaceshader', [conn('fg', 'surfaceshader', 'red'), conn('bg', 'surfaceshader', 'blue'), conn('mix', 'float', 'weight')])],
          ['red', node('red', 'surface_unlit', 'surfaceshader', [
            value('emission', 'float', '1'), value('emission_color', 'color3', '0.6,0.2,0.4'),
            value('opacity', 'float', '0.6'), value('transmission', 'float', '0.8'),
            value('transmission_color', 'color3', '0.25,0.5,1'),
          ])],
          ['blue', node('blue', 'standard_surface', 'surfaceshader', [...emission('0.2,0.6,0.4'), value('opacity', 'color3', '0.2,0.2,0.2')])],
          ['weight', node('weight', 'constant', 'float', [value('value', 'float', '1.5')])],
        ]),
      };
      const surface = resolveSurface(graph);
      const shader = assembleIrForwardShader(emitLayeredSurface(graph, surface), { rasterQuality: 'interactive' });
      const module = device.createShaderModule({ code: shader.code });
      const errors = (await module.getCompilationInfo()).messages.filter(m => m.type === 'error');
      if (errors.length) throw new Error(errors.map(m => m.message).join('\n'));
      const pipeline = await device.createRenderPipelineAsync({
        layout: 'auto',
        vertex: { module, entryPoint: shader.vertexEntry, buffers: [{ arrayStride: 48, attributes: [
          { shaderLocation: 0, offset: 0, format: 'float32x3' }, { shaderLocation: 1, offset: 12, format: 'float32x3' },
          { shaderLocation: 2, offset: 24, format: 'float32x2' }, { shaderLocation: 3, offset: 32, format: 'float32x4' },
        ] }] },
        fragment: { module, entryPoint: shader.fragmentEntry, targets: [{ format: 'rgba8unorm' }] },
      });
      const buffer = (data: Float32Array | Uint32Array, usage: GPUBufferUsageFlags) => {
        const out = device.createBuffer({ size: data.byteLength, usage: usage | GPUBufferUsage.COPY_DST });
        device.queue.writeBuffer(out, 0, data);
        return out;
      };
      const vertices = new Float32Array([
        -1,-1,0, 0,0,1, 0,0, 1,0,0,1, 3,-1,0, 0,0,1, 0,0, 1,0,0,1, -1,3,0, 0,0,1, 0,0, 1,0,0,1,
      ]);
      const frameData = new Float32Array(108);
      for (const offset of [0, 16, 92]) for (const i of [0, 5, 10, 15]) frameData[offset + i] = 1;
      frameData.set([0, 0, 2, 1], 32);
      frameData.set([0, 0, -1, 0], 36);
      const frame = buffer(frameData, GPUBufferUsage.UNIFORM);
      const vertex = buffer(vertices, GPUBufferUsage.VERTEX);
      const env = device.createTexture({ size: [1, 1], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING });
      const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(3), entries: [
        { binding: 0, resource: { buffer: frame } },
        { binding: 4, resource: env.createView() }, { binding: 5, resource: device.createSampler() },
      ] });
      const target = device.createTexture({ size: [1, 1], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
      const rasterRead = device.createBuffer({ size: 256, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginRenderPass({ colorAttachments: [{ view: target.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }] });
      pass.setPipeline(pipeline); pass.setBindGroup(3, group); pass.setVertexBuffer(0, vertex); pass.draw(3); pass.end();
      encoder.copyTextureToBuffer({ texture: target }, { buffer: rasterRead, bytesPerRow: 256 }, [1, 1]);
      device.queue.submit([encoder.finish()]);
      await rasterRead.mapAsync(GPUMapMode.READ);
      const pixel = Array.from(new Uint8Array(rasterRead.getMappedRange().slice(0, 4)));
      const filterPipeline = await device.createRenderPipelineAsync({
        layout: 'auto',
        vertex: { module, entryPoint: shader.vertexEntry, buffers: [{ arrayStride: 48, attributes: [
          { shaderLocation: 0, offset: 0, format: 'float32x3' }, { shaderLocation: 1, offset: 12, format: 'float32x3' },
          { shaderLocation: 2, offset: 24, format: 'float32x2' }, { shaderLocation: 3, offset: 32, format: 'float32x4' },
        ] }] },
        fragment: { module, entryPoint: shader.fragmentEntry, constants: { MX_UNLIT_FILTER: 1 }, targets: [{ format: 'rgba8unorm' }] },
      });
      const filterGroup = device.createBindGroup({ layout: filterPipeline.getBindGroupLayout(3), entries: [
        { binding: 0, resource: { buffer: frame } }, { binding: 4, resource: env.createView() },
        { binding: 5, resource: device.createSampler() },
      ] });
      const filterRead = device.createBuffer({ size: 256, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      const filterEncoder = device.createCommandEncoder();
      const filterPass = filterEncoder.beginRenderPass({ colorAttachments: [{ view: target.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }] });
      filterPass.setPipeline(filterPipeline); filterPass.setBindGroup(3, filterGroup); filterPass.setVertexBuffer(0, vertex);
      filterPass.draw(3); filterPass.end();
      filterEncoder.copyTextureToBuffer({ texture: target }, { buffer: filterRead, bytesPerRow: 256 }, [1, 1]);
      device.queue.submit([filterEncoder.finish()]);
      await filterRead.mapAsync(GPUMapMode.READ);
      const filter = Array.from(new Uint8Array(filterRead.getMappedRange().slice(0, 4)));
      const dispatch = buildMaterialDispatch([{ materialIndex: 0, graph, surface }]);
      const code = pathTraceComputeWgsl({ dispatch, unlitTransmission: true, maxLobes: 1,
        closureDispatch: { kinds: new Set<number>(), thinFilm: false, spatialSubsurface: false } }) + `
@group(1) @binding(0) var<storage, read_write> output: array<vec4f>;
@compute @workgroup_size(64)
fn test_signed(@builtin(global_invocation_id) id: vec3u) {
  mx_sample_index = id.x;
  mx_sample_dimension = 0u;
  mx_pixel_seed = 1u;
  var state = id.x + 1u;
  let direction = select(vec3f(0.0, 0.0, 1.0), vec3f(0.0, 0.0, -1.0), id.x == 0u);
  output[id.x] = vec4f(integrate(vec3f(0.0), direction, direction, &state), 1.0);
  if (id.x == 0u) {
    output[1024] = vec4f(mx_shadow_transmittance(vec3f(0.0), vec3f(0.0, 0.0, 1.0), 2.0), 1.0);
    let missHit = traverse_min(vec3f(0.0), direction, 1e30, false, 1e-4);
    output[1025] = vec4f(U.env.xyz, select(-1.0, missHit.t, missHit.hitAny));
  }
}`;
      const computeModule = device.createShaderModule({ code });
      const computeErrors = (await computeModule.getCompilationInfo()).messages.filter(m => m.type === 'error');
      if (computeErrors.length) throw new Error(computeErrors.map(m => m.message).join('\n'));
      const compute = await device.createComputePipelineAsync({ layout: 'auto', compute: { module: computeModule, entryPoint: 'test_signed' } });
      const uniform = new Float32Array(PT_UNIFORM_SIZE / 4);
      uniform.set([0, 0, -1, 0], 20);
      uniform.set([1, 1, 1, 0], 28);
      uniform[100] = 4;
      const nodes = new Float32Array([-2, -2, 0.99, 0, 2, 2, 1.01, 0, 0, 1, 0, 0]);
      const triangle = new Float32Array([-1, -1, 1, 1, -1, 1, 0, 1, 1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0]);
      const output = device.createBuffer({ size: 1026 * 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
      const read = device.createBuffer({ size: 1026 * 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      const inputs = device.createBindGroup({ layout: compute.getBindGroupLayout(0), entries: [
        { binding: 0, resource: { buffer: buffer(uniform, GPUBufferUsage.UNIFORM) } },
        { binding: 1, resource: { buffer: buffer(nodes, GPUBufferUsage.STORAGE) } },
        { binding: 2, resource: { buffer: buffer(triangle, GPUBufferUsage.STORAGE) } },
        { binding: 3, resource: { buffer: buffer(new Uint32Array([0]), GPUBufferUsage.STORAGE) } },
        { binding: 4, resource: { buffer: buffer(new Float32Array(1024), GPUBufferUsage.STORAGE) } },
        { binding: 6, resource: { buffer: buffer(new Float32Array(6), GPUBufferUsage.STORAGE) } },
        { binding: 7, resource: { buffer: buffer(new Float32Array(12), GPUBufferUsage.STORAGE) } },
      ] });
      const outputs = device.createBindGroup({ layout: compute.getBindGroupLayout(1), entries: [{ binding: 0, resource: { buffer: output } }] });
      const ce = device.createCommandEncoder();
      const cp = ce.beginComputePass(); cp.setPipeline(compute); cp.setBindGroup(0, inputs); cp.setBindGroup(1, outputs); cp.dispatchWorkgroups(16); cp.end();
      ce.copyBufferToBuffer(output, 0, read, 0, 1026 * 16);
      device.queue.submit([ce.finish()]);
      await read.mapAsync(GPUMapMode.READ);
      const data = new Float32Array(read.getMappedRange().slice(0));
      const path = [0, 0, 0];
      for (let i = 1; i < 1024; i++) for (let channel = 0; channel < 3; channel++) path[channel]! += data[i * 4 + channel]! / 1023;
      const shadow = Array.from(data.slice(1024 * 4, 1024 * 4 + 3));
      device.destroy();
      const start = code.indexOf('// Environment reached by BSDF');
      return { pixel, path, filter, shadow, miss: Array.from(data.slice(0, 3)), debug: Array.from(data.slice(1025 * 4, 1026 * 4)), snippet: code.slice(start, start + 500) };
    });
    console.log(result);
    [0.8, 0, 0.4].forEach((value, index) => {
      expect(result.pixel[index]! / 255).toBeCloseTo(value, 2);
      expect(result.path[index]).toBeCloseTo([1.08, 0.68, 1.48][index]!, 1);
      expect(result.filter[index]! / 255).toBeCloseTo(Math.min(1, [0.44, 0.68, 1.16][index]!), 2);
      expect(result.shadow[index]).toBeCloseTo([0.44, 0.68, 1.16][index]!, 4);
    });
    expect(result.pixel[3]! / 255).toBeCloseTo(0.8, 2);
  } finally {
    await browser.close();
  }
});

test('connected mix shades separate branches in raster and samples them in path tracing', async ({ baseURL }) => {
    test.setTimeout(300_000);
    const browser = await chromium.launch({
      channel: 'chrome', args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist'],
    });

    try {
      const page = await browser.newPage();
      await page.route('**/surface-mix-numeric', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
      await page.goto(`${baseURL}/surface-mix-numeric`);
      const result = await page.evaluate(async () => {
        const adapter = await navigator.gpu?.requestAdapter();
        if (!adapter) throw new Error('WebGPU unavailable');
        const device = await adapter.requestDevice();
        const surfacePath = '/src/materialx/surface-graph.ts';
        const compilerPath = '/src/compiler/surface-wgsl.ts';
        const rasterPath = '/src/render/raster/ir-forward.ts';
        const dispatchPath = '/src/render/pathtracing/material-variant.ts';
        const computePath = '/src/render/pathtracing/compute.ts';
        const { resolveSurface } = await import(surfacePath);
        const { emitLayeredSurface } = await import(compilerPath);
        const { assembleIrForwardShader } = await import(rasterPath);
        const { buildMaterialDispatch } = await import(dispatchPath);
        const { pathTraceComputeWgsl, PT_UNIFORM_SIZE } = await import(computePath);
        const value = (name: string, type: string, v: string) => ({
          name, type, source: { kind: 'value', type, value: v }, provenance: { namePath: name },
        });
        const conn = (name: string, type: string, nodeId: string) => ({
          name, type, source: { kind: 'connection', nodeId }, provenance: { namePath: name },
        });
        const node = (id: string, category: string, type: string, inputs: unknown[]) => ({
          id, category, type, inputs, provenance: { namePath: id },
        });
        const emission = (color: string) => [value('base', 'float', '0'), value('specular', 'float', '0'),
          value('emission', 'float', '1'), value('emission_color', 'color3', color)];
        const graph = {
          terminals: [{ name: 'surfaceshader', type: 'surfaceshader', nodeId: 'mix', provenance: { namePath: 'mix' } }],
          nodes: new Map([
            ['mix', node('mix', 'mix', 'surfaceshader', [conn('fg', 'surfaceshader', 'red'), conn('bg', 'surfaceshader', 'blue'), conn('mix', 'float', 'weight')])],
            ['red', node('red', 'standard_surface', 'surfaceshader', emission('1,0,0'))],
            ['blue', node('blue', 'standard_surface', 'surfaceshader', emission('0,0,1'))],
            ['weight', node('weight', 'sin', 'float', [value('in', 'float', '0.5')])],
          ]),
        };
        const surface = resolveSurface(graph);
        if (!surface) throw new Error('Unable to resolve mix');
        const shader = assembleIrForwardShader(emitLayeredSurface(graph, surface), { rasterQuality: 'interactive' });
        const module = device.createShaderModule({ code: shader.code });
        const errors = (await module.getCompilationInfo()).messages.filter(m => m.type === 'error');
        if (errors.length) throw new Error(errors.map(m => m.message).join('\n'));
        const pipeline = await device.createRenderPipelineAsync({
          layout: 'auto',
          vertex: { module, entryPoint: shader.vertexEntry, buffers: [{ arrayStride: 48, attributes: [
            { shaderLocation: 0, offset: 0, format: 'float32x3' }, { shaderLocation: 1, offset: 12, format: 'float32x3' },
            { shaderLocation: 2, offset: 24, format: 'float32x2' }, { shaderLocation: 3, offset: 32, format: 'float32x4' },
          ] }] },
          fragment: { module, entryPoint: shader.fragmentEntry, targets: [{ format: 'rgba8unorm' }] },
        });
        const vertices = new Float32Array([
          -1,-1,0, 0,0,1, 0,0, 1,0,0,1, 3,-1,0, 0,0,1, 0,0, 1,0,0,1, -1,3,0, 0,0,1, 0,0, 1,0,0,1,
        ]);
        const vertex = device.createBuffer({ size: vertices.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
        device.queue.writeBuffer(vertex, 0, vertices);
        const frameData = new Float32Array(108);
        for (const offset of [0, 16, 92]) for (const i of [0, 5, 10, 15]) frameData[offset + i] = 1;
        frameData.set([0, 0, 2, 1], 32);
        frameData.set([0, 0, -1, 0], 36);
        const frame = device.createBuffer({ size: frameData.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
        device.queue.writeBuffer(frame, 0, frameData);
        const env = device.createTexture({ size: [1, 1], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING });
        const frameGroup = device.createBindGroup({ layout: pipeline.getBindGroupLayout(3), entries: [
          { binding: 0, resource: { buffer: frame } }, { binding: 4, resource: env.createView() },
          { binding: 5, resource: device.createSampler() },
        ] });
        const target = device.createTexture({ size: [1, 1], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
        const rasterRead = device.createBuffer({ size: 256, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginRenderPass({ colorAttachments: [{ view: target.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }] });
        pass.setPipeline(pipeline); pass.setBindGroup(3, frameGroup); pass.setVertexBuffer(0, vertex); pass.draw(3); pass.end();
        encoder.copyTextureToBuffer({ texture: target }, { buffer: rasterRead, bytesPerRow: 256 }, [1, 1]);
        device.queue.submit([encoder.finish()]);
        await rasterRead.mapAsync(GPUMapMode.READ);
        const pixel = Array.from(new Uint8Array(rasterRead.getMappedRange().slice(0, 4)));
        const dispatch = buildMaterialDispatch([{ materialIndex: 0, graph, surface }]);
        const computeCode = pathTraceComputeWgsl({ dispatch }) + `
  @group(1) @binding(0) var<storage, read_write> output: array<vec4f>;
  @compute @workgroup_size(1)
  fn test_mix() {
    var vary: MxVaryings;
    var sum = vec3f(0.0);
    for (var i = 0u; i < 1000u; i++) {
      let sample = mx_eval_material_weighted(0u, vary, (f32(i) + 0.5) / 1000.0);
      sum += sample.surface.emission * sample.factor;
    }
    output[0] = vec4f(sum / 1000.0, mx_surface_layered_0_weight(vary));
  }
  @compute @workgroup_size(64)
  fn test_mixed_integrator(@builtin(global_invocation_id) id: vec3u) {
    mx_sample_index = id.x;
    mx_sample_dimension = 0u;
    mx_pixel_seed = 1u;
    var state = id.x + 1u;
    output[id.x] = vec4f(integrate(vec3f(0.0), vec3f(0.0, 0.0, 1.0), vec3f(0.0, 0.0, 1.0), &state), 1.0);
  }`;
        const cm = device.createShaderModule({ code: computeCode });
        const computeErrors = (await cm.getCompilationInfo()).messages.filter(m => m.type === 'error');
        if (computeErrors.length) throw new Error(computeErrors.map(m => m.message).join('\n'));
        const cp = await device.createComputePipelineAsync({ layout: 'auto', compute: { module: cm, entryPoint: 'test_mix' } });
        const materials = device.createBuffer({ size: 4096, usage: GPUBufferUsage.STORAGE });
        const out = device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
        const read = device.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
        const g0 = device.createBindGroup({ layout: cp.getBindGroupLayout(0), entries: [{ binding: 4, resource: { buffer: materials } }] });
        const g1 = device.createBindGroup({ layout: cp.getBindGroupLayout(1), entries: [{ binding: 0, resource: { buffer: out } }] });
        const ce = device.createCommandEncoder();
        const cpass = ce.beginComputePass(); cpass.setPipeline(cp); cpass.setBindGroup(0, g0); cpass.setBindGroup(1, g1);
        cpass.dispatchWorkgroups(1); cpass.end(); ce.copyBufferToBuffer(out, 0, read, 0, 16);
        device.queue.submit([ce.finish()]);
        await read.mapAsync(GPUMapMode.READ);
        const values = Array.from(new Float32Array(read.getMappedRange().slice(0)));
        const integratedPipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module: cm, entryPoint: 'test_mixed_integrator' } });
        const makeBuffer = (data: Float32Array | Uint32Array, usage: GPUBufferUsageFlags = GPUBufferUsage.STORAGE) => {
          const buffer = device.createBuffer({ size: data.byteLength, usage: usage | GPUBufferUsage.COPY_DST });
          device.queue.writeBuffer(buffer, 0, data);
          return buffer;
        };
        const uniform = new Float32Array(PT_UNIFORM_SIZE / 4);
        uniform.set([0, 0, -1, 0], 20);
        const nodes = new Float32Array([-2, -2, 0.99, 0, 2, 2, 1.01, 0, 0, 1, 0, 0]);
        const triangle = new Float32Array([-1, -1, 1, 1, -1, 1, 0, 1, 1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0]);
        const integratedOutput = device.createBuffer({ size: 1024 * 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
        const integratedRead = device.createBuffer({ size: 1024 * 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
        const integratedInputs = device.createBindGroup({ layout: integratedPipeline.getBindGroupLayout(0), entries: [
          { binding: 0, resource: { buffer: makeBuffer(uniform, GPUBufferUsage.UNIFORM) } },
          { binding: 1, resource: { buffer: makeBuffer(nodes) } }, { binding: 2, resource: { buffer: makeBuffer(triangle) } },
          { binding: 3, resource: { buffer: makeBuffer(new Uint32Array([0])) } }, { binding: 4, resource: { buffer: materials } },
          { binding: 6, resource: { buffer: makeBuffer(new Float32Array(6)) } },
          { binding: 7, resource: { buffer: makeBuffer(new Float32Array(12)) } },
        ] });
        const integratedGroup = device.createBindGroup({ layout: integratedPipeline.getBindGroupLayout(1),
          entries: [{ binding: 0, resource: { buffer: integratedOutput } }] });
        const ie = device.createCommandEncoder();
        const ip = ie.beginComputePass(); ip.setPipeline(integratedPipeline); ip.setBindGroup(0, integratedInputs);
        ip.setBindGroup(1, integratedGroup); ip.dispatchWorkgroups(16); ip.end();
        ie.copyBufferToBuffer(integratedOutput, 0, integratedRead, 0, 1024 * 16);
        device.queue.submit([ie.finish()]);
        await integratedRead.mapAsync(GPUMapMode.READ);
        const integratedData = new Float32Array(integratedRead.getMappedRange().slice(0));
        const integrated = [0, 0, 0];
        for (let i = 0; i < 1024; i++) for (let channel = 0; channel < 3; channel++) {
          integrated[channel]! += integratedData[i * 4 + channel]! / 1024;
        }
        const textured = { ...graph, nodes: new Map(graph.nodes) };
        textured.nodes.set('weight', node('weight', 'image', 'float', [value('file', 'filename', 'weight.png')]));
        textured.nodes.set('red', node('red', 'standard_surface', 'surfaceshader', [
          conn('base_color', 'color3', 'redImage'),
        ]));
        textured.nodes.set('redImage', node('redImage', 'image', 'color3', [value('file', 'filename', 'red.png')]));
        const texturedShader = assembleIrForwardShader(emitLayeredSurface(textured, resolveSurface(textured)), { rasterQuality: 'interactive' });
        const texturedModule = device.createShaderModule({ code: texturedShader.code });
        const textureErrors = (await texturedModule.getCompilationInfo()).messages.filter(m => m.type === 'error');
        if (textureErrors.length) throw new Error(textureErrors.map(m => m.message).join('\n'));
        await device.createRenderPipelineAsync({
          layout: 'auto',
          vertex: { module: texturedModule, entryPoint: texturedShader.vertexEntry, buffers: [{ arrayStride: 48, attributes: [
            { shaderLocation: 0, offset: 0, format: 'float32x3' }, { shaderLocation: 1, offset: 12, format: 'float32x3' },
            { shaderLocation: 2, offset: 24, format: 'float32x2' }, { shaderLocation: 3, offset: 32, format: 'float32x4' },
          ] }] },
          fragment: { module: texturedModule, entryPoint: texturedShader.fragmentEntry, targets: [{ format: 'rgba8unorm' }] },
        });
        const nested = { ...graph, nodes: new Map(graph.nodes) };
        nested.nodes.set('mix', node('mix', 'mix', 'surfaceshader', [
          conn('fg', 'surfaceshader', 'inner'), conn('bg', 'surfaceshader', 'blue'), conn('mix', 'float', 'weight'),
        ]));
        nested.nodes.set('inner', node('inner', 'mix', 'surfaceshader', [
          conn('fg', 'surfaceshader', 'red'), conn('bg', 'surfaceshader', 'green'), value('mix', 'float', '0.25'),
        ]));
        nested.nodes.set('green', node('green', 'standard_surface', 'surfaceshader', emission('0,1,0')));
        const nestedSurface = resolveSurface(nested);
        const nestedShader = assembleIrForwardShader(emitLayeredSurface(nested, nestedSurface), { rasterQuality: 'interactive' });
        const nestedModule = device.createShaderModule({ code: nestedShader.code });
        const nestedErrors = (await nestedModule.getCompilationInfo()).messages.filter(m => m.type === 'error');
        if (nestedErrors.length) throw new Error(nestedErrors.map(m => m.message).join('\n'));
        const nestedPipeline = await device.createRenderPipelineAsync({
          layout: 'auto',
          vertex: { module: nestedModule, entryPoint: nestedShader.vertexEntry, buffers: [{ arrayStride: 48, attributes: [
            { shaderLocation: 0, offset: 0, format: 'float32x3' }, { shaderLocation: 1, offset: 12, format: 'float32x3' },
            { shaderLocation: 2, offset: 24, format: 'float32x2' }, { shaderLocation: 3, offset: 32, format: 'float32x4' },
          ] }] },
          fragment: { module: nestedModule, entryPoint: nestedShader.fragmentEntry, targets: [{ format: 'rgba8unorm' }] },
        });
        const nestedFrame = device.createBindGroup({ layout: nestedPipeline.getBindGroupLayout(3), entries: [
          { binding: 0, resource: { buffer: frame } }, { binding: 4, resource: env.createView() },
          { binding: 5, resource: device.createSampler() },
        ] });
        const nestedRead = device.createBuffer({ size: 256, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
        const nestedEncoder = device.createCommandEncoder();
        const nestedPass = nestedEncoder.beginRenderPass({ colorAttachments: [{ view: target.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }] });
        nestedPass.setPipeline(nestedPipeline); nestedPass.setBindGroup(3, nestedFrame); nestedPass.setVertexBuffer(0, vertex);
        nestedPass.draw(3); nestedPass.end();
        nestedEncoder.copyTextureToBuffer({ texture: target }, { buffer: nestedRead, bytesPerRow: 256 }, [1, 1]);
        device.queue.submit([nestedEncoder.finish()]);
        await nestedRead.mapAsync(GPUMapMode.READ);
        const nestedPixel = Array.from(new Uint8Array(nestedRead.getMappedRange().slice(0, 4)));
        const nestedDispatch = buildMaterialDispatch([{ materialIndex: 0, graph: nested, surface: nestedSurface }]);
        const nestedComputeCode = pathTraceComputeWgsl({ dispatch: nestedDispatch }) + `
  @group(1) @binding(0) var<storage, read_write> output: array<vec4f>;
  @compute @workgroup_size(1)
  fn test_nested_mix() {
    var vary: MxVaryings;
    var sum = vec3f(0.0);
    for (var i = 0u; i < 1000u; i++) {
      let sample = mx_eval_material_weighted(0u, vary, (f32(i) + 0.5) / 1000.0);
      sum += sample.surface.emission * sample.factor;
    }
    output[0] = vec4f(sum / 1000.0, 1.0);
  }
  @compute @workgroup_size(64)
  fn test_nested_integrator(@builtin(global_invocation_id) id: vec3u) {
    mx_sample_index = id.x;
    mx_sample_dimension = 0u;
    mx_pixel_seed = 1u;
    var state = id.x + 1u;
    output[id.x] = vec4f(integrate(vec3f(0.0), vec3f(0.0, 0.0, 1.0), vec3f(0.0, 0.0, 1.0), &state), 1.0);
  }`;
        const nestedComputeModule = device.createShaderModule({ code: nestedComputeCode });
        const nestedComputeErrors = (await nestedComputeModule.getCompilationInfo()).messages.filter(m => m.type === 'error');
        if (nestedComputeErrors.length) throw new Error(nestedComputeErrors.map(m => m.message).join('\n'));
        const nestedCompute = await device.createComputePipelineAsync({ layout: 'auto', compute: { module: nestedComputeModule, entryPoint: 'test_nested_mix' } });
        const nestedOutput = device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
        const nestedComputeRead = device.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
        const nestedInputs = device.createBindGroup({ layout: nestedCompute.getBindGroupLayout(0), entries: [{ binding: 4, resource: { buffer: materials } }] });
        const nestedOutputs = device.createBindGroup({ layout: nestedCompute.getBindGroupLayout(1), entries: [{ binding: 0, resource: { buffer: nestedOutput } }] });
        const nestedComputeEncoder = device.createCommandEncoder();
        const nestedComputePass = nestedComputeEncoder.beginComputePass();
        nestedComputePass.setPipeline(nestedCompute); nestedComputePass.setBindGroup(0, nestedInputs);
        nestedComputePass.setBindGroup(1, nestedOutputs); nestedComputePass.dispatchWorkgroups(1); nestedComputePass.end();
        nestedComputeEncoder.copyBufferToBuffer(nestedOutput, 0, nestedComputeRead, 0, 16);
        device.queue.submit([nestedComputeEncoder.finish()]);
        await nestedComputeRead.mapAsync(GPUMapMode.READ);
        const nestedValues = Array.from(new Float32Array(nestedComputeRead.getMappedRange().slice(0)));
        const nestedIntegratedPipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module: nestedComputeModule, entryPoint: 'test_nested_integrator' } });
        const nestedIntegratedOutput = device.createBuffer({ size: 1024 * 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
        const nestedIntegratedRead = device.createBuffer({ size: 1024 * 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
        const nestedIntegratedInputs = device.createBindGroup({ layout: nestedIntegratedPipeline.getBindGroupLayout(0), entries: [
          { binding: 0, resource: { buffer: makeBuffer(uniform, GPUBufferUsage.UNIFORM) } },
          { binding: 1, resource: { buffer: makeBuffer(nodes) } }, { binding: 2, resource: { buffer: makeBuffer(triangle) } },
          { binding: 3, resource: { buffer: makeBuffer(new Uint32Array([0])) } }, { binding: 4, resource: { buffer: materials } },
          { binding: 6, resource: { buffer: makeBuffer(new Float32Array(6)) } },
          { binding: 7, resource: { buffer: makeBuffer(new Float32Array(12)) } },
        ] });
        const nestedIntegratedGroup = device.createBindGroup({ layout: nestedIntegratedPipeline.getBindGroupLayout(1),
          entries: [{ binding: 0, resource: { buffer: nestedIntegratedOutput } }] });
        const nestedIntegratedEncoder = device.createCommandEncoder();
        const nestedIntegratedPass = nestedIntegratedEncoder.beginComputePass();
        nestedIntegratedPass.setPipeline(nestedIntegratedPipeline); nestedIntegratedPass.setBindGroup(0, nestedIntegratedInputs);
        nestedIntegratedPass.setBindGroup(1, nestedIntegratedGroup); nestedIntegratedPass.dispatchWorkgroups(16); nestedIntegratedPass.end();
        nestedIntegratedEncoder.copyBufferToBuffer(nestedIntegratedOutput, 0, nestedIntegratedRead, 0, 1024 * 16);
        device.queue.submit([nestedIntegratedEncoder.finish()]);
        await nestedIntegratedRead.mapAsync(GPUMapMode.READ);
        const nestedIntegratedData = new Float32Array(nestedIntegratedRead.getMappedRange().slice(0));
        const nestedIntegrated = [0, 0, 0];
        for (let i = 0; i < 1024; i++) for (let channel = 0; channel < 3; channel++) {
          nestedIntegrated[channel]! += nestedIntegratedData[i * 4 + channel]! / 1024;
        }
        device.destroy();
        return { pixel, values, integrated, nestedPixel, nestedValues, nestedIntegrated };
      });
      expect(result.pixel[0]! / 255).toBeCloseTo(Math.sin(0.5), 2);
      expect(result.pixel[2]! / 255).toBeCloseTo(1 - Math.sin(0.5), 2);
      expect(result.values[0]).toBeCloseTo(Math.sin(0.5), 2);
      expect(result.values[2]).toBeCloseTo(1 - Math.sin(0.5), 2);
      expect(result.values[3]).toBeCloseTo(Math.sin(0.5), 5);
      expect(result.integrated[0]).toBeCloseTo(Math.sin(0.5), 2);
      expect(result.integrated[2]).toBeCloseTo(1 - Math.sin(0.5), 2);
      const nestedExpected = [0.25 * Math.sin(0.5), 0.75 * Math.sin(0.5), 1 - Math.sin(0.5)];
      nestedExpected.forEach((value, index) => {
        expect(result.nestedPixel[index]! / 255).toBeCloseTo(value, 2);
        expect(result.nestedValues[index]).toBeCloseTo(value, 2);
        expect(result.nestedIntegrated[index]).toBeCloseTo(value, 2);
      });
    } finally {
      await browser.close();
    }
  });

test('constant surface mix endpoints compile and retain the selected unlit closure on WebGPU', async ({ baseURL }) => {
  const browser = await chromium.launch({
    channel: 'chrome', args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist'],
  });
  try {
    const page = await browser.newPage();
    await page.route('**/surface-mix-blank', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
    await page.goto(`${baseURL}/surface-mix-blank`);
    const result = await page.evaluate(async () => {
      const adapter = await navigator.gpu?.requestAdapter();
      if (!adapter) throw new Error('WebGPU unavailable');
      const device = await adapter.requestDevice();
      const surfacePath = '/src/materialx/surface-graph.ts';
      const compilerPath = '/src/compiler/surface-wgsl.ts';
      const rasterPath = '/src/render/raster/ir-forward.ts';
      const dispatchPath = '/src/render/pathtracing/material-variant.ts';
      const computePath = '/src/render/pathtracing/compute.ts';
      const { resolveSurface } = await import(surfacePath);
      const { emitLayeredSurface } = await import(compilerPath);
      const { assembleIrForwardShader } = await import(rasterPath);
      const { buildMaterialDispatch } = await import(dispatchPath);
      const { pathTraceComputeWgsl } = await import(computePath);
      const input = (name: string, type: string, value: string) => ({
        name, type, source: { kind: 'value', type, value }, provenance: { namePath: name },
      });
      const connection = (name: string, nodeId: string) => ({
        name, type: 'surfaceshader', source: { kind: 'connection', nodeId }, provenance: { namePath: name },
      });
      const node = (id: string, category: string, inputs: unknown[]) => ({
        id, category, type: 'surfaceshader', inputs, provenance: { namePath: id },
      });
      const graph = {
        terminals: [{ name: 'surfaceshader', type: 'surfaceshader', nodeId: 'mix', provenance: { namePath: 'mix' } }],
        nodes: new Map([
          ['mix', node('mix', 'mix', [connection('fg', 'unlit'), connection('bg', 'other'), input('mix', 'float', '1')])],
          ['unlit', node('unlit', 'surface_unlit', [input('emission_color', 'color3', '0.2,0.3,0.4'),
            input('transmission', 'float', '0.7'), input('opacity', 'float', '0.6')])],
          ['other', node('other', 'standard_surface', [])],
        ]),
      };
      const surface = resolveSurface(graph);
      if (!surface) throw new Error('Unable to resolve surface');
      const raster = assembleIrForwardShader(emitLayeredSurface(graph, surface));
      const rasterModule = device.createShaderModule({ code: raster.code });
      const rasterErrors = (await rasterModule.getCompilationInfo()).messages.filter(m => m.type === 'error');
      if (rasterErrors.length) throw new Error(rasterErrors.map(m => m.message).join('\n'));
      await device.createRenderPipelineAsync({
        layout: 'auto',
        vertex: { module: rasterModule, entryPoint: raster.vertexEntry, buffers: [{
          arrayStride: 48, attributes: [
            { shaderLocation: 0, offset: 0, format: 'float32x3' }, { shaderLocation: 1, offset: 12, format: 'float32x3' },
            { shaderLocation: 2, offset: 24, format: 'float32x2' }, { shaderLocation: 3, offset: 32, format: 'float32x4' },
          ],
        }] },
        fragment: { module: rasterModule, entryPoint: raster.fragmentEntry, targets: [{ format: 'rgba8unorm' }] },
      });
      const dispatch = buildMaterialDispatch([{ materialIndex: 0, graph, surface }]);
      const code = pathTraceComputeWgsl({ dispatch, unlitTransmission: true }) + `
@group(1) @binding(0) var<storage, read_write> output: array<vec4f>;
@compute @workgroup_size(1)
fn test_selected_mix() {
  var vary: MxVaryings;
  let c = mx_surface_layered_0(vary);
  output[0] = vec4f(c.emission, c.opacity);
  output[1] = vec4f(c.unlitTransmission, f32(c.hasUnlitTransmission));
}`;
      const module = device.createShaderModule({ code });
      const errors = (await module.getCompilationInfo()).messages.filter(m => m.type === 'error');
      if (errors.length) throw new Error(errors.map(m => m.message).join('\n'));
      const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'test_selected_mix' } });
      const output = device.createBuffer({ size: 32, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
      const readback = device.createBuffer({ size: 32, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(1), entries: [{ binding: 0, resource: { buffer: output } }] });
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline); pass.setBindGroup(1, group); pass.dispatchWorkgroups(1); pass.end();
      encoder.copyBufferToBuffer(output, 0, readback, 0, 32);
      device.queue.submit([encoder.finish()]);
      await readback.mapAsync(GPUMapMode.READ);
      const values = Array.from(new Float32Array(readback.getMappedRange().slice(0)));
      device.destroy();
      return { values, unlitFilter: raster.unlitFilter };
    });
    expect(result.unlitFilter).toBe(true);
    [0.2, 0.3, 0.4, 0.6, 0.7, 0.7, 0.7, 1].forEach((value, i) => expect(result.values[i]).toBeCloseTo(value));
  } finally {
    await browser.close();
  }
});

test('real mixedoutput documents render as weighted complete closures', async ({ baseURL }) => {
  test.setTimeout(300_000);
  const coreRoot = process.env['MX_CORE_DIR']
    ?? 'D:\\WebGL2\\MaterialX\\MaterialX-rva\\javascript\\build\\installed\\JavaScript\\MaterialX';
  const libraryRoot = process.env['MX_LIB_ROOT'] ?? join('vendor', 'materialx', 'libraries');
  const coreFile = join(coreRoot, 'JsMaterialXCore.js');
  test.skip(!existsSync(coreFile) || !existsSync(libraryRoot), 'MaterialX Core not installed');
  const names = ['mixedoutput', 'mixedoutput2'];
  const fixtureJson = await new Promise<string>((resolve, reject) => execFile(process.execPath,
    [join('node_modules', 'vite-node', 'dist', 'cli.mjs'), join('tests', 'playwright', 'surface-mix-fixtures-helper.ts')],
    (error, stdout) => error ? reject(error) : resolve(stdout)));
  const fixtures = JSON.parse(fixtureJson) as Array<{ terminals: never[]; nodes: [string, never][] }>;
  const browser = await chromium.launch({
    channel: 'chrome', args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist'],
  });
  try {
    const page = await browser.newPage();
    await page.route('**/surface-mix-fixture', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
    await page.goto(`${baseURL}/surface-mix-fixture`);
    for (const [index] of names.entries()) {
      const graphData = fixtures[index]!;
      const pixels = await page.evaluate(async data => {
        const adapter = await navigator.gpu?.requestAdapter();
        if (!adapter) throw new Error('WebGPU unavailable');
        const device = await adapter.requestDevice();
        const surfacePath = '/src/materialx/surface-graph.ts';
        const compilerPath = '/src/compiler/surface-wgsl.ts';
        const rasterPath = '/src/render/raster/ir-forward.ts';
        const dispatchPath = '/src/render/pathtracing/material-variant.ts';
        const computePath = '/src/render/pathtracing/compute.ts';
        const { resolveSurface } = await import(surfacePath);
        const { emitLayeredSurface } = await import(compilerPath);
        const { assembleIrForwardShader } = await import(rasterPath);
        const { buildMaterialDispatch } = await import(dispatchPath);
        const { pathTraceComputeWgsl, PT_UNIFORM_SIZE } = await import(computePath);
        const graph = { terminals: data.terminals, nodes: new Map(data.nodes) };
        const surface = resolveSurface(graph);
        if (!surface) throw new Error('Could not resolve fixture');
        const compiled = emitLayeredSurface(graph, surface);
        const shader = assembleIrForwardShader(compiled, { rasterQuality: 'interactive' });
        const weightLine = `let mixWeight = ${compiled.mix.weightEntry}(vary);`;
        if (!shader.code.includes(weightLine)) throw new Error('Mix weight evaluator missing');
        const versions = [shader.code, shader.code.replace(weightLine, 'let mixWeight = 0.0;'),
          shader.code.replace(weightLine, 'let mixWeight = 1.0;')];
        const vertices = new Float32Array([
          -1,-1,0, 0,0,1, 0,0, 1,0,0,1, 3,-1,0, 0,0,1, 0,0, 1,0,0,1, -1,3,0, 0,0,1, 0,0, 1,0,0,1,
        ]);
        const vertex = device.createBuffer({ size: vertices.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
        device.queue.writeBuffer(vertex, 0, vertices);
        const frameData = new Float32Array(108);
        for (const offset of [0, 16, 92]) for (const i of [0, 5, 10, 15]) frameData[offset + i] = 1;
        frameData.set([0, 0, 2, 1], 32);
        frameData.set([0, 0, -1, 0], 36);
        frameData.set([1, 1, 1, 0.3], 40);
        const frame = device.createBuffer({ size: frameData.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
        device.queue.writeBuffer(frame, 0, frameData);
        const env = device.createTexture({ size: [1, 1], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING });
        const values: number[][] = [];
        for (const code of versions) {
          const module = device.createShaderModule({ code });
          const errors = (await module.getCompilationInfo()).messages.filter(m => m.type === 'error');
          if (errors.length) throw new Error(errors.map(m => m.message).join('\n'));
          const pipeline = await device.createRenderPipelineAsync({
            layout: 'auto',
            vertex: { module, entryPoint: shader.vertexEntry, buffers: [{ arrayStride: 48, attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' }, { shaderLocation: 1, offset: 12, format: 'float32x3' },
              { shaderLocation: 2, offset: 24, format: 'float32x2' }, { shaderLocation: 3, offset: 32, format: 'float32x4' },
            ] }] },
            fragment: { module, entryPoint: shader.fragmentEntry, targets: [{ format: 'rgba8unorm' }] },
          });
          const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(3), entries: [
            { binding: 0, resource: { buffer: frame } }, { binding: 4, resource: env.createView() },
            { binding: 5, resource: device.createSampler() },
          ] });
          const target = device.createTexture({ size: [1, 1], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
          const read = device.createBuffer({ size: 256, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
          const encoder = device.createCommandEncoder();
          const pass = encoder.beginRenderPass({ colorAttachments: [{ view: target.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }] });
          pass.setPipeline(pipeline); pass.setBindGroup(3, group); pass.setVertexBuffer(0, vertex); pass.draw(3); pass.end();
          encoder.copyTextureToBuffer({ texture: target }, { buffer: read, bytesPerRow: 256 }, [1, 1]);
          device.queue.submit([encoder.finish()]);
          await read.mapAsync(GPUMapMode.READ);
          values.push(Array.from(new Uint8Array(read.getMappedRange().slice(0, 4))));
        }
        const dispatch = buildMaterialDispatch([{ materialIndex: 0, graph, surface }]);
        const computeCode = pathTraceComputeWgsl({ dispatch, opaque: true }) + `
@group(1) @binding(0) var<storage, read_write> output: array<vec4f>;
@compute @workgroup_size(64)
fn render_fixture(@builtin(global_invocation_id) id: vec3u) {
  mx_sample_index = id.x;
  mx_sample_dimension = 0u;
  mx_pixel_seed = 1u;
  var state = id.x + 1u;
  output[id.x] = vec4f(integrate(vec3f(0.0), vec3f(0.0, 0.0, 1.0), vec3f(0.0, 0.0, 1.0), &state), 1.0);
}`;
        const computeModule = device.createShaderModule({ code: computeCode });
        const computeErrors = (await computeModule.getCompilationInfo()).messages.filter(m => m.type === 'error');
        if (computeErrors.length) throw new Error(computeErrors.map(m => m.message).join('\n'));
        const compute = await device.createComputePipelineAsync({ layout: 'auto', compute: { module: computeModule, entryPoint: 'render_fixture' } });
        const buffer = (data: Float32Array | Uint32Array, usage: GPUBufferUsageFlags = GPUBufferUsage.STORAGE) => {
          const out = device.createBuffer({ size: data.byteLength, usage: usage | GPUBufferUsage.COPY_DST });
          device.queue.writeBuffer(out, 0, data);
          return out;
        };
        const uniform = new Float32Array(PT_UNIFORM_SIZE / 4);
        uniform.set([0, 0, 1, 0], 20);
        uniform.set([1, 1, 1, 0.3], 24);
        uniform[100] = 1;
        const nodes = new Float32Array([-2, -2, 0.99, 0, 2, 2, 1.01, 0, 0, 1, 0, 0]);
        const triangle = new Float32Array([-1, -1, 1, 1, -1, 1, 0, 1, 1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0]);
        const output = device.createBuffer({ size: 1024 * 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
        const read = device.createBuffer({ size: 1024 * 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
        const inputs = device.createBindGroup({ layout: compute.getBindGroupLayout(0), entries: [
          { binding: 0, resource: { buffer: buffer(uniform, GPUBufferUsage.UNIFORM) } },
          { binding: 1, resource: { buffer: buffer(nodes) } }, { binding: 2, resource: { buffer: buffer(triangle) } },
          { binding: 3, resource: { buffer: buffer(new Uint32Array([0])) } },
          { binding: 4, resource: { buffer: buffer(new Float32Array(1024)) } },
          { binding: 6, resource: { buffer: buffer(new Float32Array(6)) } },
          { binding: 7, resource: { buffer: buffer(new Float32Array(12)) } },
        ] });
        const outputs = device.createBindGroup({ layout: compute.getBindGroupLayout(1), entries: [{ binding: 0, resource: { buffer: output } }] });
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginComputePass(); pass.setPipeline(compute); pass.setBindGroup(0, inputs); pass.setBindGroup(1, outputs);
        pass.dispatchWorkgroups(16); pass.end(); encoder.copyBufferToBuffer(output, 0, read, 0, 1024 * 16);
        device.queue.submit([encoder.finish()]);
        await read.mapAsync(GPUMapMode.READ);
        const pathData = new Float32Array(read.getMappedRange().slice(0));
        const path = [0, 0, 0];
        for (let i = 0; i < 1024; i++) for (let channel = 0; channel < 3; channel++) path[channel]! += pathData[i * 4 + channel]! / 1024;
        device.destroy();
        return { values, path };
      }, graphData);
      for (let channel = 0; channel < 3; channel++) {
        expect(Math.abs(pixels.values[0]![channel]! - ((1 - Math.sin(0.5)) * pixels.values[1]![channel]!
          + Math.sin(0.5) * pixels.values[2]![channel]!))).toBeLessThan(2);
      }
      expect(pixels.values[2]![0]!).toBeGreaterThan(pixels.values[1]![0]!);
      expect(pixels.values[1]![2]!).toBeGreaterThan(pixels.values[2]![2]!);
      expect(pixels.path[0]!).toBeGreaterThan(0);
      expect(pixels.path[2]!).toBeGreaterThan(0);
    }
  } finally {
    await browser.close();
  }
});
