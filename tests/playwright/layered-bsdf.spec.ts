import { chromium, expect, test } from '@playwright/test';

function referenceAlbedos(z: number, roughness: number): [number, number] {
  const steps = 384;
  const x = Math.sqrt(1 - z * z);
  const alpha = Math.max(roughness * roughness, 1e-3);
  const g1 = (c: number) => 2 * c / (c + Math.sqrt(alpha * alpha + (1 - alpha * alpha) * c * c));
  let dielectric = 0;
  let sheen = 0;
  for (let r = 0; r < steps; r++) {
    const u = (r + 0.5) / steps;
    const hz = Math.sqrt((1 - u) / (1 + (alpha * alpha - 1) * u));
    const hr = Math.sqrt(1 - hz * hz);
    const radius = Math.sqrt(u);
    const iz = Math.sqrt(1 - u);
    for (let p = 0; p < steps; p++) {
      const phi = 2 * Math.PI * (p + 0.5) / steps;
      const dotH = x * hr * Math.cos(phi) + z * hz;
      const reflectedZ = 2 * dotH * hz - z;
      if (dotH > 0 && reflectedZ > 0) {
        const fresnel = 0.04 + 0.96 * Math.pow(1 - dotH, 5);
        dielectric += fresnel * g1(z) * g1(reflectedZ) * dotH / (z * hz);
      }
      const ix = radius * Math.cos(phi);
      const iy = radius * Math.sin(phi);
      const length = Math.hypot(x + ix, iy, z + iz);
      const halfZ = (z + iz) / length;
      const d = (2 + 1 / roughness) * Math.pow(Math.max(0, 1 - halfZ * halfZ), 0.5 / roughness) / (2 * Math.PI);
      sheen += Math.PI * d / (4 * (iz + z - iz * z));
    }
  }
  return [dielectric / (steps * steps), sheen / (steps * steps)];
}

test('layered BSDF normals, sampling and directional albedos agree with independent numerical references', async ({ baseURL }) => {
  const browser = await chromium.launch({
    channel: 'chrome', args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist'],
  });
  try {
    const page = await browser.newPage();
    await page.route('**/layered-bsdf-blank', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
    await page.goto(`${baseURL}/layered-bsdf-blank`);
    const result = await page.evaluate(async () => {
      const adapter = await navigator.gpu?.requestAdapter();
      if (!adapter) throw new Error('WebGPU adapter unavailable');
      const device = await adapter.requestDevice();
      const surfacePath = '/src/compiler/surface-wgsl.ts';
      const closurePath = '/src/compiler/closure-library.ts';
      const surface = await import(/* @vite-ignore */ surfacePath);
      const closure = await import(/* @vite-ignore */ closurePath);
      const code = `${surface.LAYERED_CLOSURE_PRELUDE}\n${closure.CLOSURE_LIBRARY_PRELUDE}
@group(0) @binding(0) var<storage, read_write> output: array<vec4f>;
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  var c: LayeredClosure;
  c.lobeCount = 2u;
  c.lobes[0].kind = MX_LOBE_OREN_NAYAR_DIFFUSE;
  c.lobes[0].weight = 0.3;
  c.lobes[0].color = vec3f(1.0, 0.0, 0.0);
  c.lobes[0].shadingNormal = vec3f(0.0, 0.0, 1.0);
  c.lobes[1].kind = MX_LOBE_OREN_NAYAR_DIFFUSE;
  c.lobes[1].weight = 0.7;
  c.lobes[1].color = vec3f(0.0, 1.0, 0.0);
  c.lobes[1].shadingNormal = vec3f(0.6, 0.0, 0.8);
  let wo = vec3f(0.0, 0.0, 1.0);
  let u = vec3f((f32(i) + 0.5) / 128.0, fract(f32(i) * 0.61803398875), fract(f32(i) * 0.41421356237));
  let s = mx_closure_sample(c, wo, u);
  output[i * 3u] = vec4f(s.wi, s.pdf);
  output[i * 3u + 1u] = vec4f(s.value, select(0.0, 1.0, s.valid));
  if (i < 12u) {
    let roughnesses = array<f32, 4>(0.1, 0.3, 0.6, 1.0);
    let cosines = array<f32, 3>(0.1, 0.5, 1.0);
    let roughness = roughnesses[i % 4u];
    let cosine = cosines[i / 4u];
    output[i * 3u + 2u] = vec4f(mx_layer_dielectric_albedo(cosine, roughness, 1.5),
      mx_layer_sheen_albedo(cosine, roughness), 0.0, 0.0);
  }
}`;
      const shader = device.createShaderModule({ code });
      const info = await shader.getCompilationInfo();
      const errors = info.messages.filter(message => message.type === 'error').map(message => message.message);
      if (errors.length) throw new Error(errors.join('\n'));
      const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module: shader, entryPoint: 'main' } });
      const size = 128 * 3 * 16;
      const output = device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
      const readback = device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      const bindGroup = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: output } }] });
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bindGroup);
      pass.dispatchWorkgroups(2);
      pass.end();
      encoder.copyBufferToBuffer(output, 0, readback, 0, size);
      device.queue.submit([encoder.finish()]);
      await readback.mapAsync(GPUMapMode.READ);
      return Array.from(new Float32Array(readback.getMappedRange().slice(0)));
    });
    let valid = 0;
    let rejected = 0;
    for (let i = 0; i < 128; i++) {
      const offset = i * 12;
      if (result[offset + 7] === 0) { rejected++; continue; }
      valid++;
      const x = result[offset]!;
      const z = result[offset + 2]!;
      const cosine = Math.max(0, 0.6 * x + 0.8 * z);
      expect(z).toBeGreaterThan(0);
      expect(result[offset + 3]).toBeCloseTo((0.3 * z + 0.7 * cosine) / Math.PI, 5);
      expect(result[offset + 4]).toBeCloseTo(0.3 / Math.PI, 5);
      expect(result[offset + 5]).toBeCloseTo(0.7 * cosine / (Math.PI * z), 5);
    }
    expect(valid).toBeGreaterThan(80);
    expect(rejected).toBeGreaterThan(0);
    const roughnesses = [0.1, 0.3, 0.6, 1];
    const cosines = [0.1, 0.5, 1];
    for (let i = 0; i < 12; i++) {
      const reference = referenceAlbedos(cosines[Math.floor(i / 4)]!, roughnesses[i % 4]!);
      expect(Math.abs(result[i * 12 + 8]! - reference[0]), `dielectric case ${i}`).toBeLessThan(0.02);
      expect(Math.abs(result[i * 12 + 9]! - reference[1]), `sheen case ${i}`).toBeLessThan(0.02);
    }
  } finally {
    await browser.close();
  }
});
