import { expect, test } from '@playwright/test';

test.use({ launchOptions: { args: ['--enable-unsafe-webgpu', '--use-angle=swiftshader'] } });

test('coated glass transmits on both sides on the GPU', async ({ page }) => {
  await page.goto('/');
  const rows = await page.evaluate(async () => {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) return undefined;
    const device = await adapter.requestDevice();
    const load = new Function('path', 'return import(path)') as (path: string) => Promise<Record<string, string>>;
    const { CLOSURE_LIBRARY_PRELUDE } = await load('/src/compiler/closure-library.ts');
    const { LAYERED_CLOSURE_PRELUDE } = await load('/src/compiler/surface-wgsl.ts');
    const shader = `${LAYERED_CLOSURE_PRELUDE}
${CLOSURE_LIBRARY_PRELUDE}
@group(0) @binding(0) var<storage, read_write> result: array<vec4f>;
@compute @workgroup_size(1)
fn main(@builtin(global_invocation_id) id: vec3u) {
  var c: LayeredClosure;
  c.lobeCount = 1u;
  c.lobes[0].kind = MX_LOBE_DIELECTRIC_TRANSMISSION;
  c.lobes[0].weight = 1.0;
  c.lobes[0].color = vec3f(1.0);
  c.lobes[0].roughness = 0.05;
  c.lobes[0].ior = 1.5;
  c.hasCoat = 1u;
  c.coat.weight = 1.0;
  c.coat.color = vec3f(0.5, 1.0, 0.5);
  c.coat.roughness = 0.1;
  c.coat.ior = 1.7;
  let side = select(1.0, -1.0, id.x == 1u);
  let wo = vec3f(0.0, 0.0, side);
  let ev = mx_closure_eval(c, wo, -wo);
  let s = mx_closure_sample(c, wo, vec3f(0.0, 0.0, 0.5));
  result[id.x] = vec4f(ev.value.r, ev.value.g, ev.pdf, select(0.0, s.value.g, s.valid));
}`;
    const pipeline = await device.createComputePipelineAsync({
      layout: 'auto', compute: { module: device.createShaderModule({ code: shader }), entryPoint: 'main' },
    });
    const output = device.createBuffer({ size: 32, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    const readback = device.createBuffer({ size: 32, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    try {
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: output } }],
      }));
      pass.dispatchWorkgroups(2);
      pass.end();
      encoder.copyBufferToBuffer(output, 0, readback, 0, 32);
      device.queue.submit([encoder.finish()]);
      await readback.mapAsync(GPUMapMode.READ);
      const values = Array.from(new Float32Array(readback.getMappedRange().slice(0)));
      readback.unmap();
      return [values.slice(0, 4), values.slice(4, 8)];
    } finally {
      output.destroy();
      readback.destroy();
      device.destroy();
    }
  });
  test.skip(!rows, 'WebGPU adapter unavailable');
  for (const [red, green, pdf, sampled] of rows!) {
    expect(green).toBeGreaterThan(0);
    expect(red! / green!).toBeCloseTo(0.5, 4);
    expect(pdf).toBeGreaterThan(0);
    expect(sampled).toBeGreaterThan(0);
  }
});
