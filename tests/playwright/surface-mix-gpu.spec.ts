import { chromium, expect, test } from '@playwright/test';

test('connected mix shades separate branches in raster and samples them in path tracing', async ({ baseURL }) => {
    const browser = await chromium.launch({
      channel: 'chrome', args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist'],
    });

test('constant surface mix endpoints compile and retain the selected unlit closure on WebGPU', async ({ baseURL }) => {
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
        const { pathTraceComputeWgsl } = await import(computePath);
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
      let c = mx_eval_material_sample(0u, vary, (f32(i) + 0.5) / 1000.0);
      sum += c.emission;
    }
    output[0] = vec4f(sum / 1000.0, mx_surface_layered_0_weight(vary));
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
        device.destroy();
        return { pixel, values };
      });
      expect(result.pixel[0]! / 255).toBeCloseTo(Math.sin(0.5), 2);
      expect(result.pixel[2]! / 255).toBeCloseTo(1 - Math.sin(0.5), 2);
      expect(result.values[0]).toBeCloseTo(Math.sin(0.5), 2);
      expect(result.values[2]).toBeCloseTo(1 - Math.sin(0.5), 2);
      expect(result.values[3]).toBeCloseTo(Math.sin(0.5), 5);
    } finally {
      await browser.close();
    }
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
