import { chromium, expect, test } from '@playwright/test';

for (const graphBacked of [false, true]) for (const media of [false, true]) test(`accumulates colored unlit shadow transmission on WebGPU (${graphBacked ? 'graph' : 'record'}, ${media ? 'medium' : 'vacuum'})`, async ({ baseURL }) => {
    const browser = await chromium.launch({
      channel: 'chrome', args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist'],
    });
    try {
      const page = await browser.newPage();
      await page.route('**/unlit-shadow-blank', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
      await page.goto(`${baseURL}/unlit-shadow-blank`);
      const result = await page.evaluate(async ({ graphBacked, media }) => {
        const adapter = await navigator.gpu?.requestAdapter();
        if (!adapter) throw new Error('WebGPU unavailable');
        const device = await adapter.requestDevice();
        const computePath = '/src/render/pathtracing/compute.ts';
        const recordPath = '/src/render/pathtracing/material-record.ts';
        const dispatchPath = '/src/render/pathtracing/material-variant.ts';
        const surfacePath = '/src/materialx/surface-graph.ts';
        const { pathTraceComputeWgsl } = await import(computePath);
        const { packLayeredMaterial } = await import(recordPath);
        const { buildMaterialDispatch } = await import(dispatchPath);
        const { resolveSurface } = await import(surfacePath);
        const input = (name: string, type: string, value: string) => ({
          name, type, source: { kind: 'value', type, value }, provenance: { namePath: `/surface/${name}` },
        });
        const graph = {
          terminals: [{ name: 'surfaceshader', type: 'surfaceshader', nodeId: 'surface', provenance: { namePath: '/surface' } }],
          nodes: new Map([
            ['surface', { id: 'surface', type: 'surfaceshader', category: 'surface_unlit', provenance: { namePath: '/surface' },
              inputs: [input('transmission', 'float', '1'), { name: 'transmission_color', type: 'color3',
                source: { kind: 'connection', nodeId: 'tint' }, provenance: { namePath: '/surface/transmission_color' } },
              input('opacity', 'float', '0.5')] }],
            ['tint', { id: 'tint', type: 'color3', category: 'constant', provenance: { namePath: '/tint' },
              inputs: [input('value', 'color3', '0.1, 0.3, 0.5')] }],
          ]),
        };
        const surface = resolveSurface(graph);
        if (!surface) throw new Error('Unable to resolve unlit surface');
        const dispatch = graphBacked ? buildMaterialDispatch([{ materialIndex: 0, graph, surface }]) : undefined;
        const code = pathTraceComputeWgsl({ unlitTransmission: true, media, ...(dispatch ? { dispatch } : {}) }) + `
  @group(1) @binding(0) var<storage, read_write> result: array<vec4f>;
  @compute @workgroup_size(1)
  fn test_shadows(@builtin(global_invocation_id) id: vec3u) {
    let distance = array<f32, 3>(0.5, 1.5, 3.0)[id.x];
    var state = 1u;
    result[id.x] = vec4f(${media ? 'mx_transmittance(vec3f(0.0), vec3f(0.0, 0.0, 1.0), distance, 1u, &state)' : 'mx_shadow_transmittance(vec3f(0.0), vec3f(0.0, 0.0, 1.0), distance)'}, 1.0);
  }`;
        const module = device.createShaderModule({ code });
        const errors = (await module.getCompilationInfo()).messages.filter(message => message.type === 'error');
        if (errors.length) throw new Error(errors.map(message => message.message).join('\n'));
        const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'test_shadows' } });
        const nodes = new Float32Array([-2, -2, 0.99, 0, 2, 2, 2.01, 0, 0, 2, 0, 0]);
        const triangle = (z: number) => [-1, -1, z, 1, -1, z, 0, 1, z, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0];
        const tris = new Float32Array([...triangle(1), ...triangle(2)]);
        const unlit = packLayeredMaterial({ lobes: [], opacity: 0.5, unlitTransmission: [0.1, 0.3, 0.5] });
        const medium = packLayeredMaterial({ lobes: [], opacity: 1 }, { absorption: [0.2, 0.4, 0.6], scattering: [0, 0, 0], anisotropy: 0 });
        const materials = new Float32Array(unlit.length + medium.length);
        materials.set(unlit); materials.set(medium, unlit.length);
        const buffer = (data: Float32Array | Uint32Array) => {
          const out = device.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
          device.queue.writeBuffer(out, 0, data);
          return out;
        };
        const output = device.createBuffer({ size: 48, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
        const readback = device.createBuffer({ size: 48, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
        const inputGroup = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [
          { binding: 1, resource: { buffer: buffer(nodes) } }, { binding: 2, resource: { buffer: buffer(tris) } },
          { binding: 3, resource: { buffer: buffer(new Uint32Array([0, 1])) } }, { binding: 4, resource: { buffer: buffer(materials) } },
          ...(graphBacked ? [
            { binding: 6, resource: { buffer: buffer(new Float32Array(12)) } },
            { binding: 7, resource: { buffer: buffer(new Float32Array(24)) } },
          ] : []),
        ] });
        const outputGroup = device.createBindGroup({ layout: pipeline.getBindGroupLayout(1), entries: [{ binding: 0, resource: { buffer: output } }] });
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginComputePass();
        pass.setPipeline(pipeline); pass.setBindGroup(0, inputGroup); pass.setBindGroup(1, outputGroup); pass.dispatchWorkgroups(3); pass.end();
        encoder.copyBufferToBuffer(output, 0, readback, 0, 48);
        device.queue.submit([encoder.finish()]);
        await readback.mapAsync(GPUMapMode.READ);
        const values = Array.from(new Float32Array(readback.getMappedRange().slice(0)));
        device.destroy();
        return values;
      }, { graphBacked, media });
      const factors = [1, 1, 1, 0.55, 0.65, 0.75, 0.55 ** 2, 0.65 ** 2, 0.75 ** 2];
      for (let ray = 0; ray < 3; ray++) {
        for (let channel = 0; channel < 3; channel++) {
          const attenuation = media ? Math.exp(-[0.2, 0.4, 0.6][channel]! * [0.5, 1.5, 3][ray]!) : 1;
          expect(result[ray * 4 + channel]).toBeCloseTo(factors[ray * 3 + channel]! * attenuation, 4);
        }
      }
    } finally {
      await browser.close();
    }
  });

test('transports unlit emission and transmission across two path-traced surfaces', async ({ baseURL }) => {
  test.setTimeout(180_000);
  const browser = await chromium.launch({
    channel: 'chrome', args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist'],
  });
  try {
    const page = await browser.newPage();
    await page.route('**/unlit-path-blank', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
    await page.goto(`${baseURL}/unlit-path-blank`);
    const result = await page.evaluate(async () => {
      const adapter = await navigator.gpu?.requestAdapter();
      if (!adapter) throw new Error('WebGPU unavailable');
      const device = await adapter.requestDevice();
      const computePath = '/src/render/pathtracing/compute.ts';
      const recordPath = '/src/render/pathtracing/material-record.ts';
      const { pathTraceComputeWgsl, PT_UNIFORM_SIZE } = await import(computePath);
      const { packLayeredMaterial } = await import(recordPath);
      const code = pathTraceComputeWgsl({ unlitTransmission: true, maxLobes: 1 }) + `
@group(1) @binding(0) var<storage, read_write> result: array<vec4f>;
@compute @workgroup_size(1)
fn test_path() {
  var state = 1u;
  result[0] = vec4f(integrate(vec3f(0.0), vec3f(0.0, 0.0, 1.0), vec3f(0.0, 0.0, 1.0), &state), 1.0);
}`;
      const module = device.createShaderModule({ code });
      const errors = (await module.getCompilationInfo()).messages.filter(message => message.type === 'error');
      if (errors.length) throw new Error(errors.map(message => message.message).join('\n'));
      const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'test_path' } });
      const nodes = new Float32Array([-2, -2, 0.99, 0, 2, 2, 2.01, 0, 0, 2, 0, 0]);
      const triangle = (z: number) => [-1, -1, z, 1, -1, z, 0, 1, z, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0];
      const tris = new Float32Array([...triangle(1), ...triangle(2)]);
      const material = packLayeredMaterial({ lobes: [], opacity: 1, emission: [0.1, 0.2, 0.3], unlitTransmission: [0.1, 0.3, 0.5] });
      const buffer = (data: Float32Array | Uint32Array, usage: GPUBufferUsageFlags = GPUBufferUsage.STORAGE) => {
        const out = device.createBuffer({ size: data.byteLength, usage: usage | GPUBufferUsage.COPY_DST });
        device.queue.writeBuffer(out, 0, data);
        return out;
      };
      const uniform = new Float32Array(PT_UNIFORM_SIZE / 4);
      uniform.set([0, 0, -1, 0], 20);
      uniform.set([0.2, 0.4, 0.6, 0], 28);
      uniform[100] = 4;
      const output = device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
      const readback = device.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      const input = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [
        { binding: 0, resource: { buffer: buffer(uniform, GPUBufferUsage.UNIFORM) } },
        { binding: 1, resource: { buffer: buffer(nodes) } }, { binding: 2, resource: { buffer: buffer(tris) } },
        { binding: 3, resource: { buffer: buffer(new Uint32Array([0, 1])) } }, { binding: 4, resource: { buffer: buffer(material) } },
      ] });
      const outputGroup = device.createBindGroup({ layout: pipeline.getBindGroupLayout(1), entries: [{ binding: 0, resource: { buffer: output } }] });
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline); pass.setBindGroup(0, input); pass.setBindGroup(1, outputGroup); pass.dispatchWorkgroups(1); pass.end();
      encoder.copyBufferToBuffer(output, 0, readback, 0, 16);
      device.queue.submit([encoder.finish()]);
      await readback.mapAsync(GPUMapMode.READ);
      const values = Array.from(new Float32Array(readback.getMappedRange().slice(0)));
      device.destroy();
      return values;
    });
    [0.112, 0.296, 0.6, 1].forEach((value, index) => expect(result[index]).toBeCloseTo(value, 5));
  } finally {
    await browser.close();
  }
});

test('composes overlapping unlit triangles in one draw over the raster background', async ({ baseURL }) => {
  const browser = await chromium.launch({
    channel: 'chrome', args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist'],
  });
  try {
    const page = await browser.newPage();
    await page.route('**/unlit-test-blank', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
    await page.goto(`${baseURL}/unlit-test-blank`);
    const pixels = await page.evaluate(async () => {
      const adapter = await navigator.gpu?.requestAdapter();
      if (!adapter) throw new Error('WebGPU unavailable');
      const device = await adapter.requestDevice();
      const surfacePath = '/src/materialx/surface-graph.ts';
      const wgslPath = '/src/compiler/surface-wgsl.ts';
      const forwardPath = '/src/render/raster/ir-forward.ts';
      const backendPath = '/src/render/raster/backend.ts';
      const resourcesPath = '/src/render/scene-resources.ts';
      const { resolveSurface } = await import(surfacePath);
      const { emitLayeredSurface } = await import(wgslPath);
      const { assembleIrForwardShader } = await import(forwardPath);
      const { RasterBackend } = await import(backendPath);
      const { createSceneBindGroups } = await import(resourcesPath);
      const input = (name: string, type: string, value: string) => ({
        name, type, source: { kind: 'value', type, value }, provenance: { namePath: `/surface/${name}` },
      });
      const graph = {
        terminals: [{ name: 'surfaceshader', type: 'surfaceshader', nodeId: 'surface', provenance: { namePath: '/surface' } }],
        nodes: new Map([['surface', { id: 'surface', type: 'surfaceshader', category: 'surface_unlit', provenance: { namePath: '/surface' },
          inputs: [input('emission_color', 'color3', '0.1, 0.2, 0.3'), input('transmission', 'float', '0.5'),
            input('transmission_color', 'color3', '0.2, 0.6, 1'), input('opacity', 'float', '0.5')] }]]),
      };
      const surface = resolveSurface(graph);
      if (!surface) throw new Error('Unable to resolve unlit surface');
      const surfaceModule = emitLayeredSurface(graph, surface);
      const shader = assembleIrForwardShader(surfaceModule, { rasterQuality: 'interactive' });
      if (!shader.unlitFilter) throw new Error('Missing unlit filter');
      const backend = new RasterBackend({ device, outputFormat: 'rgba8unorm', hdrFormat: 'rgba8unorm' });
      device.pushErrorScope('validation');
      const module = device.createShaderModule({ code: shader.code });
      const errors = (await module.getCompilationInfo()).messages.filter(message => message.type === 'error');
      if (errors.length) throw new Error(errors.map(message => message.message).join('\n'));
      const pipeline = await backend.createSceneVariantPipelineAsync('transmission', 'test', shader.code, module, false, undefined, true);
      const filter = backend.sceneFilterPipeline('transmission', 'test');
      if (!filter) throw new Error('Missing filter pipeline');
      const frame = device.createBuffer({ size: 496, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      const frameData = new Float32Array(124);
      for (const offset of [0, 16, 92]) for (let i = 0; i < 4; i++) frameData[offset + i * 5] = 1;
      frameData.set([0, 0, 1, 1], 32);
      frameData.set([0, 0, -1, 0], 36);
      device.queue.writeBuffer(frame, 0, frameData);
      const material = device.createBuffer({ size: 48, usage: GPUBufferUsage.UNIFORM });
      const bindings = { frame, material };
      const groups = createSceneBindGroups(device, { surfaceModule, sceneShader: shader }, bindings, (i: number) => pipeline.getBindGroupLayout(i));
      const filterGroups = createSceneBindGroups(device, { surfaceModule, sceneShader: shader }, bindings, (i: number) => filter.getBindGroupLayout(i));
      const vertex = (data: Float32Array) => {
        const buffer = device.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
        device.queue.writeBuffer(buffer, 0, data);
        return buffer;
      };
      const index = device.createBuffer({ size: 24, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(index, 0, new Uint32Array([0, 1, 2, 0, 1, 2]));
      const target = device.createTexture({ size: [1, 1], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
      const depth = device.createTexture({ size: [1, 1], format: 'depth24plus', usage: GPUTextureUsage.RENDER_ATTACHMENT });
      const readback = device.createBuffer({ size: 256, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      const encoder = device.createCommandEncoder();
      backend.recordScenePass(encoder, { pass: 'transmission', hdrView: target.createView(), depthView: depth.createView(),
        clearColor: [0.2, 0.4, 0.6], draws: [{
          pipelineKey: 'test', materialBindGroup: groups.materialBindGroup, frameBindGroup: groups.frameBindGroup,
          filterBindGroups: { materialBindGroup: filterGroups.materialBindGroup, frameBindGroup: filterGroups.frameBindGroup },
          positionBuffer: vertex(new Float32Array([-1, -1, 0.5, 3, -1, 0.5, -1, 3, 0.5])),
          normalBuffer: vertex(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1])),
          texcoordBuffer: vertex(new Float32Array([0, 0, 0, 0, 0, 0])),
          tangentBuffer: vertex(new Float32Array([1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1])),
          indexBuffer: index, indexCount: 6,
        }] });
      encoder.copyTextureToBuffer({ texture: target }, { buffer: readback, bytesPerRow: 256 }, [1, 1]);
      device.queue.submit([encoder.finish()]);
      await readback.mapAsync(GPUMapMode.READ);
      const result = Array.from(new Uint8Array(readback.getMappedRange().slice(0, 4)));
      const error = await device.popErrorScope();
      if (error) throw new Error(error.message);
      device.destroy();
      return result;
    });
    expect(pixels[0]).toBeCloseTo(0.138 * 255, -1);
    expect(pixels[1]).toBeCloseTo(0.334 * 255, -1);
    expect(pixels[2]).toBeCloseTo(0.60 * 255, -1);
  } finally {
    await browser.close();
  }
});
