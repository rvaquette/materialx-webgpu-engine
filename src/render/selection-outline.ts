import type { GeometryResource, InstanceResource } from './scene-resources.ts';
import type { SceneDraw } from './raster/scene-frame.ts';

const selectionOutlineWgsl = /* wgsl */ `
struct Transform { model: mat4x4f, viewProj: mat4x4f };
@group(0) @binding(0) var<uniform> transform: Transform;

struct VertexOutput {
  @builtin(position) position: vec4f,
};

@vertex fn vs(@location(0) position: vec3f) -> VertexOutput {
  var output: VertexOutput;
  output.position = transform.viewProj * transform.model * vec4f(position, 1.0);
  return output;
}

@fragment fn fs() -> @location(0) f32 {
  return 1.0;
}
`;

interface SelectionGeometry {
  positionBuffer: GPUBuffer;
  indexBuffer: GPUBuffer;
  indexCount: number;
  sourcePositions: Float32Array;
}

interface SelectionInstance {
  draw: SceneDraw;
  instance: InstanceResource;
}

export class SelectionOutlineRenderer {
  readonly #device: GPUDevice;
  readonly #geometries: ReadonlyMap<string, GeometryResource>;
  readonly #instances: ReadonlyMap<string, InstanceResource>;
  readonly #geometryBuffers = new Map<string, SelectionGeometry>();
  readonly #uniforms = new Map<string, GPUBuffer>();
  #bindGroupLayout: GPUBindGroupLayout | undefined;
  #pipelineLayout: GPUPipelineLayout | undefined;
  #depthPipeline: GPURenderPipeline | undefined;
  #maskPipeline: GPURenderPipeline | undefined;
  #maskTexture: GPUTexture | undefined;
  #maskView: GPUTextureView | undefined;
  #depthTexture: GPUTexture | undefined;
  #depthView: GPUTextureView | undefined;
  #width = 0;
  #height = 0;
  #selectedPath: string | undefined;
  #dirty = true;

  constructor(
    device: GPUDevice,
    geometries: ReadonlyMap<string, GeometryResource>,
    instances: readonly InstanceResource[],
  ) {
    this.#device = device;
    this.#geometries = geometries;
    this.#instances = new Map(instances.map(instance => [instance.id, instance]));
  }

  setSelectedPath(path: string | undefined): void {
    if (path === this.#selectedPath) return;
    this.#selectedPath = path;
    this.#dirty = true;
  }

  ensure(width: number, height: number): GPUTextureView {
    this.#ensurePipeline();
    if (width !== this.#width || height !== this.#height) {
      const mask = this.#device.createTexture({
        label: 'Selected object mask',
        size: [width, height],
        format: 'r8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT,
      });
      const depth = this.#device.createTexture({
        label: 'Selected object depth',
        size: [width, height],
        format: 'depth32float',
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
      this.#maskTexture?.destroy();
      this.#depthTexture?.destroy();
      this.#maskTexture = mask;
      this.#maskView = mask.createView();
      this.#depthTexture = depth;
      this.#depthView = depth.createView();
      this.#width = width;
      this.#height = height;
      this.#dirty = true;
    }
    return this.#maskView!;
  }

  record(
    encoder: GPUCommandEncoder,
    width: number,
    height: number,
    viewProj: readonly number[],
    draws: readonly SceneDraw[],
    hidden: ReadonlySet<string>,
  ): GPUTextureView | undefined {
    const selectedPath = this.#selectedPath;
    if (!selectedPath) return undefined;
    const maskView = this.ensure(width, height);
    if (!this.#dirty) return maskView;
    this.#dirty = false;

    const visible = new Map<string, SelectionInstance>();
    for (const draw of draws) {
      if (hidden.has(draw.instanceId) || visible.has(draw.instanceId)) continue;
      const instance = this.#instances.get(draw.instanceId);
      if (instance) visible.set(draw.instanceId, { draw, instance });
    }
    const selected = [...visible.values()].filter(item => item.instance.primPath === selectedPath);
    if (selected.length === 0) {
      const clear = encoder.beginRenderPass({
        colorAttachments: [{ view: maskView, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } }],
      });
      clear.end();
      return maskView;
    }

    const geometryFor = (item: SelectionInstance): SelectionGeometry | undefined => {
      const geometry = this.#geometries.get(item.draw.prototypeId);
      const positions = geometry?.streams.find(stream => stream.name === 'position')?.data;
      if (!geometry || !positions || geometry.indices.length === 0) return undefined;
      let buffers = this.#geometryBuffers.get(item.draw.prototypeId);
      if (!buffers) {
        const positionBuffer = this.#device.createBuffer({
          label: `Selection positions: ${item.draw.prototypeId}`,
          size: positions.byteLength,
          usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
        });
        const indexBuffer = this.#device.createBuffer({
          label: `Selection indices: ${item.draw.prototypeId}`,
          size: geometry.indices.byteLength,
          usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
        });
        buffers = { positionBuffer, indexBuffer, indexCount: geometry.indices.length, sourcePositions: positions };
        this.#device.queue.writeBuffer(positionBuffer, 0, positions);
        this.#device.queue.writeBuffer(indexBuffer, 0, geometry.indices);
        this.#geometryBuffers.set(item.draw.prototypeId, buffers);
      } else if (buffers.sourcePositions !== positions) {
        this.#device.queue.writeBuffer(buffers.positionBuffer, 0, positions);
        buffers.sourcePositions = positions;
      }
      return buffers;
    };
    const bindDraw = (pass: GPURenderPassEncoder, item: SelectionInstance): void => {
      const geometry = geometryFor(item);
      if (!geometry) return;
      let uniform = this.#uniforms.get(item.draw.instanceId);
      if (!uniform) {
        uniform = this.#device.createBuffer({ size: 128, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
        this.#uniforms.set(item.draw.instanceId, uniform);
      }
      const matrices = new Float32Array(32);
      matrices.set(item.draw.model, 0);
      matrices.set(viewProj, 16);
      this.#device.queue.writeBuffer(uniform, 0, matrices);
      const bindGroup = this.#device.createBindGroup({
        layout: this.#bindGroupLayout!,
        entries: [{ binding: 0, resource: { buffer: uniform } }],
      });
      pass.setBindGroup(0, bindGroup);
      pass.setVertexBuffer(0, geometry.positionBuffer);
      pass.setIndexBuffer(geometry.indexBuffer, 'uint32');
      pass.drawIndexed(geometry.indexCount);
    };

    const depth = encoder.beginRenderPass({
      colorAttachments: [],
      depthStencilAttachment: {
        view: this.#depthView!, depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store',
      },
    });
    depth.setPipeline(this.#depthPipeline!);
    for (const item of visible.values()) bindDraw(depth, item);
    depth.end();

    const mask = encoder.beginRenderPass({
      colorAttachments: [{ view: maskView, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } }],
      depthStencilAttachment: {
        view: this.#depthView!, depthLoadOp: 'load', depthStoreOp: 'store',
      },
    });
    mask.setPipeline(this.#maskPipeline!);
    for (const item of selected) bindDraw(mask, item);
    mask.end();
    return maskView;
  }

  invalidate(): void {
    this.#dirty = true;
  }

  destroy(): void {
    this.#maskTexture?.destroy();
    this.#depthTexture?.destroy();
    for (const buffers of this.#geometryBuffers.values()) {
      buffers.positionBuffer.destroy();
      buffers.indexBuffer.destroy();
    }
    for (const uniform of this.#uniforms.values()) uniform.destroy();
    this.#geometryBuffers.clear();
    this.#uniforms.clear();
  }

  #ensurePipeline(): void {
    if (this.#depthPipeline && this.#maskPipeline) return;
    const module = this.#device.createShaderModule({ label: 'Selected object outline mask', code: selectionOutlineWgsl });
    this.#bindGroupLayout = this.#device.createBindGroupLayout({
      entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform', minBindingSize: 128 } }],
    });
    this.#pipelineLayout = this.#device.createPipelineLayout({ bindGroupLayouts: [this.#bindGroupLayout] });
    const descriptor: Omit<GPURenderPipelineDescriptor, 'fragment'> = {
      layout: this.#pipelineLayout,
      vertex: {
        module, entryPoint: 'vs',
        buffers: [{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] }],
      },
      primitive: { topology: 'triangle-list', cullMode: 'back' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' },
    };
    this.#depthPipeline = this.#device.createRenderPipeline({ ...descriptor });
    this.#maskPipeline = this.#device.createRenderPipeline({
      ...descriptor,
      fragment: { module, entryPoint: 'fs', targets: [{ format: 'r8unorm' }] },
      depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'equal' },
    });
  }
}
