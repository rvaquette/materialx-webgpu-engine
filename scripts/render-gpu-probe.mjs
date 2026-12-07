export async function probeRenderGpu(page, preference, requireHardware) {
  return page.evaluate(async ({ preference, requireHardware }) => {
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: preference });
    if (!adapter) throw new Error('No WebGPU adapter available in this Windows session.');
    const info = adapter.info;
    const fallback = info.isFallbackAdapter ?? adapter.isFallbackAdapter;
    const description = [info.vendor, info.architecture, info.device, info.description].join(' ');
    const hardware = fallback !== true && !/swiftshader|llvmpipe|lavapipe|software|basic render|warp\b/i.test(description)
      && (fallback === false || description.trim().length > 0);
    if (requireHardware && !hardware) throw new Error('A hardware WebGPU adapter is required; software rendering is refused.');
    const device = await adapter.requestDevice();
    try {
      const output = device.createBuffer({ size: 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
      const readback = device.createBuffer({ size: 4, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      try {
        const pipeline = await device.createComputePipelineAsync({
          layout: 'auto',
          compute: { module: device.createShaderModule({ code:
            '@group(0) @binding(0) var<storage, read_write> result: u32; @compute @workgroup_size(1) fn main() { result = 40u; }',
          }), entryPoint: 'main' },
        });
        const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: output } }] });
        const commands = device.createCommandEncoder();
        const pass = commands.beginComputePass();
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, group);
        pass.dispatchWorkgroups(1);
        pass.end();
        commands.copyBufferToBuffer(output, 0, readback, 0, 4);
        device.queue.submit([commands.finish()]);
        await readback.mapAsync(GPUMapMode.READ);
        if (new Uint32Array(readback.getMappedRange())[0] !== 40) throw new Error('WebGPU compute/readback validation failed.');
        readback.unmap();
      } finally { output.destroy(); readback.destroy(); }
    } finally { device.destroy(); }
    return { vendor: info.vendor, architecture: info.architecture, device: info.device, description: info.description, hardware };
  }, { preference, requireHardware });
}
