import { validateImageShaderSettings, type ImageShaderSettings } from '../materialx/engine-shaders.ts';

export function imageShaderUniformData(settings: ImageShaderSettings): Float32Array {
  return new Float32Array([
    settings.exposure, settings.contrast, settings.saturation, settings.vignette,
    settings.distortion ?? 0, settings.chromaticAberration ?? 0, 0, 0,
    settings.toon ? 1 : 0, settings.toonLevels ?? 4,
    settings.outlineStrength ?? 0, settings.outlineThreshold ?? 0.12,
  ]);
}

export const imageShaderWgsl = /* wgsl */ `
struct Settings { values: vec4f, lens: vec4f, toon: vec4f };
@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var<uniform> settings: Settings;
@group(0) @binding(2) var selectionMask: texture_2d<f32>;
@group(0) @binding(3) var bloom: texture_2d<f32>;
@group(0) @binding(4) var<uniform> bloomSettings: vec4f;

struct VertexOutput {
  @builtin(position) position: vec4f,
};

@vertex fn vs(@builtin(vertex_index) i: u32) -> VertexOutput {
  let uv = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  var output: VertexOutput;
  output.position = vec4f(uv * 2.0 - 1.0, 0.0, 1.0);
  return output;
}

fn sampleColor(uv: vec2f, dimensions: vec2f) -> vec3f {
  if (any(uv < vec2f(0.0)) || any(uv >= vec2f(1.0))) { return vec3f(0.0); }
  return textureLoad(source, vec2i(uv * dimensions), 0).rgb;
}

fn sourceColor(pixel: vec2i, dimensions: vec2i) -> vec3f {
  return textureLoad(source, clamp(pixel, vec2i(0), dimensions - vec2i(1)), 0).rgb;
}

fn colorContrast(a: vec3f, b: vec3f) -> f32 {
  let delta = abs(a - b);
  return max(max(delta.x, delta.y), delta.z);
}

fn shade(position: vec4f) -> vec4f {
  let pixelDimensions = vec2i(textureDimensions(source));
  let maskDimensions = vec2i(textureDimensions(selectionMask));
  let dimensions = vec2f(pixelDimensions);
  let uv = position.xy / dimensions;
  let centered = (uv - vec2f(0.5)) * vec2f(dimensions.x / dimensions.y, 1.0);
  let radiusSquared = dot(centered, centered);
  let distorted = vec2f(0.5) + centered * vec2f(dimensions.y / dimensions.x, 1.0)
    * (1.0 + settings.lens.x * radiusSquared);
  let aberration = centered * vec2f(dimensions.y / dimensions.x, 1.0)
    * (settings.lens.y * radiusSquared);
  let red = sampleColor(distorted + aberration, dimensions).r;
  let green = sampleColor(distorted, dimensions).g;
  let blue = sampleColor(distorted - aberration, dimensions).b;
  var color = vec3f(red, green, blue) * exp2(settings.values.x);
  color = (color - vec3f(0.18)) * settings.values.y + vec3f(0.18);
  let luminance = dot(color, vec3f(0.2126, 0.7152, 0.0722));
  color = mix(vec3f(luminance), color, settings.values.z);
  let vignette = smoothstep(0.35, 0.75, sqrt(radiusSquared) * 1.41421356);
  color *= 1.0 - settings.values.w * vignette;
  if (settings.toon.x > 0.5) {
    let levels = max(2.0, round(settings.toon.y));
    let steps = levels - 1.0;
    let toonLuminance = dot(color, vec3f(0.2126, 0.7152, 0.0722));
    let band = floor(clamp(toonLuminance, 0.0, 1.0) * steps + 0.5) / steps;
    color *= band / max(toonLuminance, 1e-4);
  }
  if (settings.toon.z > 0.0) {
    let pixel = vec2i(position.xy);
    let center = sourceColor(pixel, pixelDimensions);
    var edge = 0.0;
    edge = max(edge, colorContrast(center, sourceColor(pixel + vec2i(-1, -1), pixelDimensions)));
    edge = max(edge, colorContrast(center, sourceColor(pixel + vec2i(0, -1), pixelDimensions)));
    edge = max(edge, colorContrast(center, sourceColor(pixel + vec2i(1, -1), pixelDimensions)));
    edge = max(edge, colorContrast(center, sourceColor(pixel + vec2i(-1, 0), pixelDimensions)));
    edge = max(edge, colorContrast(center, sourceColor(pixel + vec2i(1, 0), pixelDimensions)));
    edge = max(edge, colorContrast(center, sourceColor(pixel + vec2i(-1, 1), pixelDimensions)));
    edge = max(edge, colorContrast(center, sourceColor(pixel + vec2i(0, 1), pixelDimensions)));
    edge = max(edge, colorContrast(center, sourceColor(pixel + vec2i(1, 1), pixelDimensions)));
    let threshold = settings.toon.w;
    let outline = smoothstep(threshold, threshold + 0.08, edge) * settings.toon.z;
    color = mix(color, vec3f(0.0), outline);
  }
  if (settings.lens.z > 0.5) {
    let maskPixel = clamp(vec2i(position.xy), vec2i(0), maskDimensions - vec2i(1));
    let selected = textureLoad(selectionMask, maskPixel, 0).r > 0.5;
    var neighboringSelection = false;
    var neighboringNonSelection = false;
    for (var y = -1; y <= 1; y++) {
      for (var x = -1; x <= 1; x++) {
        if (x == 0 && y == 0) { continue; }
        let neighbor = textureLoad(selectionMask, clamp(maskPixel + vec2i(x, y), vec2i(0), maskDimensions - vec2i(1)), 0).r > 0.5;
        neighboringSelection = neighboringSelection || neighbor;
        neighboringNonSelection = neighboringNonSelection || !neighbor;
      }
    }
    if ((selected && neighboringNonSelection) || (!selected && neighboringSelection)) {
      color = mix(color, vec3f(1.0, 0.72, 0.05), 0.95);
    }
  }
  return vec4f(color, 1.0);
}

@fragment fn fs(@builtin(position) position: vec4f) -> @location(0) vec4f {
  return shade(position);
}

@fragment fn fsBloom(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let base = shade(position);
  let size = vec2i(textureDimensions(bloom));
  let sourceSize = vec2f(textureDimensions(source));
  let p = position.xy / sourceSize * vec2f(size) - vec2f(0.5);
  let origin = vec2i(floor(p));
  let f = fract(p);
  let a = textureLoad(bloom, clamp(origin, vec2i(0), size - vec2i(1)), 0).rgb;
  let b = textureLoad(bloom, clamp(origin + vec2i(1, 0), vec2i(0), size - vec2i(1)), 0).rgb;
  let c = textureLoad(bloom, clamp(origin + vec2i(0, 1), vec2i(0), size - vec2i(1)), 0).rgb;
  let d = textureLoad(bloom, clamp(origin + vec2i(1, 1), vec2i(0), size - vec2i(1)), 0).rgb;
  return vec4f(base.rgb + mix(mix(a, b, f.x), mix(c, d, f.x), f.y) * bloomSettings.x, base.a);
}
`;

export const bloomWgsl = /* wgsl */ `
@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var<uniform> settings: vec4f;

@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let uv = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4f(uv * 2.0 - 1.0, 0.0, 1.0);
}

fn load(pixel: vec2i) -> vec3f {
  let size = vec2i(textureDimensions(source));
  return textureLoad(source, clamp(pixel, vec2i(0), size - vec2i(1)), 0).rgb;
}

@fragment fn extract(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let origin = vec2i(position.xy) * 2;
  var sum = vec3f(0.0);
  for (var y = 0; y < 2; y++) {
    for (var x = 0; x < 2; x++) {
      let color = load(origin + vec2i(x, y));
      let brightness = max(max(color.r, color.g), color.b);
      let threshold = settings.y / (1.0 + settings.y);
      sum += color * max(brightness - threshold, 0.0) / max(brightness, 1e-5);
    }
  }
  return vec4f(sum * 0.25, 1.0);
}

@fragment fn blur(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let pixel = vec2i(position.xy);
  var sum = vec3f(0.0);
  var total = 0.0;
  for (var y = -2; y <= 2; y++) {
    for (var x = -2; x <= 2; x++) {
      let weight = exp(-f32(x * x + y * y) * 0.5);
      sum += load(pixel + vec2i(x, y)) * weight;
      total += weight;
    }
  }
  return vec4f(sum / total, 1.0);
}
`;

/** A post-display pass with a private source texture, never sampling its output target. */
export class DisplayImageShader {
  readonly #device: GPUDevice;
  readonly #format: GPUTextureFormat;
  #uniform: GPUBuffer | undefined;
  #plainUniform: GPUBuffer | undefined;
  #pipeline: GPURenderPipeline | undefined;
  #settings: ImageShaderSettings | undefined;
  #texture: GPUTexture | undefined;
  #view: GPUTextureView | undefined;
  #bindGroup: GPUBindGroup | undefined;
  #plainBindGroup: GPUBindGroup | undefined;
  #selectionMask: GPUTextureView | undefined;
  #emptyMask: GPUTexture | undefined;
  #bloomUniform: GPUBuffer | undefined;
  #bloomPipeline: GPURenderPipeline | undefined;
  #extractPipeline: GPURenderPipeline | undefined;
  #blurPipeline: GPURenderPipeline | undefined;
  #bloomTextures: GPUTexture[] = [];
  #extractBindGroup: GPUBindGroup | undefined;
  #blurBindGroup: GPUBindGroup | undefined;
  #bloomBindGroup: GPUBindGroup | undefined;
  #plainBloomBindGroup: GPUBindGroup | undefined;
  #width = 0;
  #height = 0;

  constructor(device: GPUDevice, format: GPUTextureFormat, settings: ImageShaderSettings | undefined) {
    this.#device = device;
    this.#format = format;
    this.#settings = undefined;
    if (settings) this.setSettings(settings);
  }

  get enabled(): boolean {
    return this.#settings !== undefined || this.#selectionMask !== undefined;
  }

  setSelectionMask(mask: GPUTextureView | undefined): void {
    if (mask === this.#selectionMask) return;
    this.#selectionMask = mask;
    if (mask) this.#ensurePipeline();
    if (this.#pipeline) this.#writeUniforms();
    if (this.#view && this.#uniform && this.#pipeline) this.#bindSource();
  }

  setSettings(settings: ImageShaderSettings | undefined): void {
    if (settings) validateImageShaderSettings(settings);
    this.#settings = settings ? { ...settings } : undefined;
    if (this.#settings) {
      this.#ensurePipeline();
    } else this.resize();
    if (!(this.#settings?.bloomStrength ?? 0)) this.#destroyBloomTextures();
    else if (this.#view) this.#ensureBloomTextures();
    if (this.#pipeline) this.#writeUniforms();
  }

  #ensurePipeline(): void {
    if (this.#pipeline) return;
    const module = this.#device.createShaderModule({ label: 'Post-display image shader', code: imageShaderWgsl });
    this.#pipeline = this.#device.createRenderPipeline({
      label: 'Post-display image shader',
      layout: 'auto',
      vertex: { module, entryPoint: 'vs' },
      fragment: { module, entryPoint: 'fs', targets: [{ format: this.#format }] },
      primitive: { topology: 'triangle-list' },
    });
    this.#uniform = this.#device.createBuffer({ size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.#plainUniform = this.#device.createBuffer({ size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.#emptyMask = this.#device.createTexture({
      label: 'Empty selection mask',
      size: [1, 1],
      format: 'r8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    this.#device.queue.writeTexture(
      { texture: this.#emptyMask }, new Uint8Array([0]), { bytesPerRow: 1, rowsPerImage: 1 }, [1, 1, 1],
    );
    this.#writeUniforms();
  }

  #writeUniforms(): void {
    const data = this.#settings ? imageShaderUniformData(this.#settings) : new Float32Array(12);
    if (!this.#settings) data.set([0, 1, 1, 0]);
    data[6] = this.#selectionMask ? 1 : 0;
    this.#device.queue.writeBuffer(this.#uniform!, 0, data);
    data[6] = 0;
    this.#device.queue.writeBuffer(this.#plainUniform!, 0, data);
    if (this.#bloomUniform) {
      this.#device.queue.writeBuffer(this.#bloomUniform, 0, new Float32Array([
        this.#settings?.bloomStrength ?? 0, this.#settings?.bloomThreshold ?? 1, 0, 0,
      ]));
    }
  }

  #bindSource(): void {
    if (!this.#view || !this.#pipeline || !this.#uniform || !this.#plainUniform || !this.#emptyMask) return;
    this.#bindGroup = this.#device.createBindGroup({
      layout: this.#pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: this.#view },
        { binding: 1, resource: { buffer: this.#uniform } },
        { binding: 2, resource: this.#selectionMask ?? this.#emptyMask.createView() },
      ],
    });
    this.#plainBindGroup = this.#device.createBindGroup({
      layout: this.#pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: this.#view },
        { binding: 1, resource: { buffer: this.#plainUniform } },
        { binding: 2, resource: this.#emptyMask.createView() },
      ],
    });
    if (this.#bloomTextures.length) this.#bindBloom();
  }

  #ensureBloomTextures(): void {
    if (this.#bloomTextures.length || !this.#view) return;
    if (!this.#bloomPipeline) {
      const displayModule = this.#device.createShaderModule({ label: 'Bloom composite', code: imageShaderWgsl });
      const module = this.#device.createShaderModule({ label: 'Bloom extraction and blur', code: bloomWgsl });
      const pipeline = (shader: GPUShaderModule, entryPoint: string): GPURenderPipeline =>
        this.#device.createRenderPipeline({
          label: `Bloom ${entryPoint}`, layout: 'auto',
          vertex: { module: shader, entryPoint: 'vs' },
          fragment: { module: shader, entryPoint, targets: [{ format: this.#format }] },
          primitive: { topology: 'triangle-list' },
        });
      const extractPipeline = pipeline(module, 'extract');
      const blurPipeline = pipeline(module, 'blur');
      const bloomPipeline = pipeline(displayModule, 'fsBloom');
      const bloomUniform = this.#device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      this.#extractPipeline = extractPipeline;
      this.#blurPipeline = blurPipeline;
      this.#bloomPipeline = bloomPipeline;
      this.#bloomUniform = bloomUniform;
      this.#writeUniforms();
    }
    const textures: GPUTexture[] = [];
    try {
      for (let i = 0; i < 2; i++) {
        textures.push(this.#device.createTexture({
          label: i === 0 ? 'Bloom highlights' : 'Bloom blur',
          size: [Math.ceil(this.#width / 2), Math.ceil(this.#height / 2)],
          format: this.#format,
          usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT,
        }));
      }
      this.#bloomTextures = textures;
      this.#bindBloom();
    } catch (error) {
      if (this.#bloomTextures.length) this.#destroyBloomTextures();
      else for (const texture of textures) texture.destroy();
      throw error;
    }
  }

  #bindBloom(): void {
    if (!this.#view || !this.#uniform || !this.#plainUniform || !this.#emptyMask
      || !this.#bloomUniform || !this.#extractPipeline || !this.#blurPipeline || !this.#bloomPipeline) return;
    const highlights = this.#bloomTextures[0]!.createView();
    const blurred = this.#bloomTextures[1]!.createView();
    this.#extractBindGroup = this.#device.createBindGroup({
      layout: this.#extractPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: this.#view },
        { binding: 1, resource: { buffer: this.#bloomUniform } },
      ],
    });
    this.#blurBindGroup = this.#device.createBindGroup({
      layout: this.#blurPipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: highlights }],
    });
    const composite = (uniform: GPUBuffer, mask: GPUTextureView): GPUBindGroup =>
      this.#device.createBindGroup({
        layout: this.#bloomPipeline!.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: this.#view! },
          { binding: 1, resource: { buffer: uniform } },
          { binding: 2, resource: mask },
          { binding: 3, resource: blurred },
          { binding: 4, resource: { buffer: this.#bloomUniform! } },
        ],
      });
    this.#bloomBindGroup = composite(this.#uniform, this.#selectionMask ?? this.#emptyMask.createView());
    this.#plainBloomBindGroup = composite(this.#plainUniform, this.#emptyMask.createView());
  }

  #destroyBloomTextures(): void {
    for (const texture of this.#bloomTextures) texture.destroy();
    this.#bloomTextures = [];
    this.#extractBindGroup = undefined;
    this.#blurBindGroup = undefined;
    this.#bloomBindGroup = undefined;
    this.#plainBloomBindGroup = undefined;
  }

  targetView(width: number, height: number, output: GPUTextureView): GPUTextureView {
    if (!this.enabled) return output;
    this.#ensurePipeline();
    if (width !== this.#width || height !== this.#height) {
      const texture = this.#device.createTexture({
        label: 'Post-display image shader source',
        size: [width, height],
        format: this.#format,
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT,
      });
      let view: GPUTextureView;
      try {
        view = texture.createView();
      } catch (error) {
        texture.destroy();
        throw error;
      }
      this.#texture?.destroy();
      this.#texture = texture;
      this.#view = view;
      this.#width = width;
      this.#height = height;
      this.#destroyBloomTextures();
      this.#bindSource();
    }
    if ((this.#settings?.bloomStrength ?? 0) > 0) this.#ensureBloomTextures();
    return this.#view!;
  }

  resize(): void {
    this.#destroyBloomTextures();
    this.#texture?.destroy();
    this.#texture = undefined;
    this.#view = undefined;
    this.#bindGroup = undefined;
    this.#plainBindGroup = undefined;
    this.#width = 0;
    this.#height = 0;
  }

  record(encoder: GPUCommandEncoder, output: GPUTextureView, includeSelection = true): void {
    const useBloom = (this.#settings?.bloomStrength ?? 0) > 0;
    const bindGroup = useBloom
      ? (includeSelection ? this.#bloomBindGroup : this.#plainBloomBindGroup)
      : (includeSelection ? this.#bindGroup : this.#plainBindGroup);
    if (useBloom && !bindGroup) throw new Error('The bloom source textures are not initialized.');
    if (!this.enabled || !this.#pipeline || !bindGroup) return;
    if (useBloom) {
      const renderBloom = (pipeline: GPURenderPipeline, group: GPUBindGroup, texture: GPUTexture): void => {
        const pass = encoder.beginRenderPass({
          colorAttachments: [{ view: texture.createView(), loadOp: 'clear', storeOp: 'store',
            clearValue: { r: 0, g: 0, b: 0, a: 1 } }],
        });
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, group);
        pass.draw(3);
        pass.end();
      };
      renderBloom(this.#extractPipeline!, this.#extractBindGroup!, this.#bloomTextures[0]!);
      renderBloom(this.#blurPipeline!, this.#blurBindGroup!, this.#bloomTextures[1]!);
    }
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: output, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } }],
    });
    pass.setPipeline(useBloom ? this.#bloomPipeline! : this.#pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.draw(3);
    pass.end();
  }

  apply(target: GPUTextureView, width: number, height: number, includeSelection = true): void {
    if (!this.enabled) return;
    if (width !== this.#width || height !== this.#height || !this.#bindGroup) {
      throw new Error('The image-shader source texture must match the display dimensions.');
    }
    const encoder = this.#device.createCommandEncoder();
    this.record(encoder, target, includeSelection);
    this.#device.queue.submit([encoder.finish()]);
  }

  destroy(): void {
    this.resize();
    this.#uniform?.destroy();
    this.#plainUniform?.destroy();
    this.#bloomUniform?.destroy();
    this.#emptyMask?.destroy();
  }
}
