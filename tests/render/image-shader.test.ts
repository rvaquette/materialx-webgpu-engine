import { afterEach, describe, expect, it, vi } from 'vitest';
import { bloomWgsl, DisplayImageShader, imageShaderUniformData, imageShaderWgsl } from '../../src/render/image-shader.ts';
import { DEFAULT_IMAGE_SHADER, validateImageShaderSettings, type ImageShaderSettings } from '../../src/materialx/engine-shaders.ts';

afterEach(() => vi.unstubAllGlobals());

describe('post-display image shader', () => {
  it('packs display and lens controls without modifying render accumulation', () => {
    const settings: ImageShaderSettings = {
      exposure: 1.5, contrast: 0.8, saturation: 1.2, vignette: 0.3, distortion: 0.2, chromaticAberration: 0.01,
      toon: true, toonLevels: 5, outlineStrength: 0.75, outlineThreshold: 0.2,
    };
    expect([...imageShaderUniformData(settings)]).toEqual([
      1.5, 0.8, 1.2, 0.3, 0.2, 0.01, 0, 0, 1, 5, 0.75, 0.2,
    ].map(Math.fround));
    expect(imageShaderWgsl).toContain('textureLoad(source');
    expect(imageShaderWgsl).toContain('texture_2d<f32>');
    expect(imageShaderWgsl).toContain('sampleColor(distorted + aberration');
    expect(imageShaderWgsl).toContain('let band = floor(clamp(toonLuminance');
    expect(imageShaderWgsl).toContain('colorContrast(center, sourceColor');
  });

  it('uses a distinct sampled source and render output in the fullscreen pass', () => {
    expect(imageShaderWgsl).toContain('@group(0) @binding(0) var source');
    expect(imageShaderWgsl).toContain('@fragment fn fs');
    expect(imageShaderWgsl).toContain('return vec4f(color, 1.0)');
  });

  it('validates finite bloom settings and their inclusive ranges', () => {
    for (const [name, values] of [
      ['bloomStrength', [-1, 2.01, NaN, Infinity]],
      ['bloomThreshold', [-0.01, 4.01, NaN, Infinity]],
    ] as const) {
      for (const value of values) {
        expect(() => validateImageShaderSettings({ ...DEFAULT_IMAGE_SHADER, [name]: value })).toThrow(/bloom/);
      }
    }
    for (const value of [0, 1, 2]) {
      expect(() => validateImageShaderSettings({ ...DEFAULT_IMAGE_SHADER, bloomStrength: value, bloomThreshold: value * 2 })).not.toThrow();
    }
    expect(() => validateImageShaderSettings({ ...DEFAULT_IMAGE_SHADER, bloomStrength: null as unknown as number })).toThrow(/bloom/);
    expect(() => validateImageShaderSettings({ ...DEFAULT_IMAGE_SHADER, bloomThreshold: null as unknown as number })).toThrow(/bloom/);
  });

  it('allocates bloom only when enabled, records half-resolution passes and releases resources', () => {
    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 1, COPY_DST: 2, RENDER_ATTACHMENT: 4 });
    vi.stubGlobal('GPUBufferUsage', { UNIFORM: 1, COPY_DST: 2 });
    const textures: { label: string; size: number[]; destroy: ReturnType<typeof vi.fn>; createView: () => GPUTextureView }[] = [];
    const buffers: { destroy: ReturnType<typeof vi.fn> }[] = [];
    const writes: number[][] = [];
    const device = {
      createShaderModule: vi.fn((desc: unknown) => desc),
      createRenderPipeline: vi.fn((desc: GPURenderPipelineDescriptor) => ({
        label: desc.label, getBindGroupLayout: () => ({}),
      })),
      createBuffer: vi.fn(() => {
        const buffer = { destroy: vi.fn() };
        buffers.push(buffer);
        return buffer;
      }),
      createTexture: vi.fn((desc: GPUTextureDescriptor) => {
        const texture = {
          label: String(desc.label), size: desc.size as number[], destroy: vi.fn(),
          createView: () => ({ label: desc.label }) as GPUTextureView,
        };
        textures.push(texture);
        return texture;
      }),
      createBindGroup: vi.fn((desc: GPUBindGroupDescriptor) => desc),
      queue: { writeTexture: vi.fn(), writeBuffer: vi.fn((_buffer: unknown, _offset: number, data: Float32Array) => writes.push([...data])) },
    } as unknown as GPUDevice;
    const passes: { pipeline?: { label: string }; view: GPUTextureView }[] = [];
    const encoder = {
      beginRenderPass: (desc: GPURenderPassDescriptor) => {
        const entry: { pipeline?: { label: string }; view: GPUTextureView } = { view: [...desc.colorAttachments][0]!.view as GPUTextureView };
        passes.push(entry);
        return { setPipeline: (pipeline: { label: string }) => { entry.pipeline = pipeline; }, setBindGroup: vi.fn(), draw: vi.fn(), end: vi.fn() };
      },
    } as unknown as GPUCommandEncoder;
    const output = {} as GPUTextureView;
    const disabled = new DisplayImageShader(device, 'rgba8unorm', undefined);
    expect(disabled.targetView(101, 51, output)).toBe(output);
    disabled.record(encoder, output);
    expect(textures).toHaveLength(0);
    expect(passes).toHaveLength(0);
    disabled.destroy();
    const shader = new DisplayImageShader(device, 'rgba8unorm', DEFAULT_IMAGE_SHADER);
    shader.targetView(101, 51, output);
    shader.record(encoder, output);
    expect(textures.map(texture => texture.label)).toEqual(['Empty selection mask', 'Post-display image shader source']);
    expect(passes.map(pass => pass.pipeline?.label)).toEqual(['Post-display image shader']);

    shader.setSettings({ ...DEFAULT_IMAGE_SHADER, bloomStrength: 1.5, bloomThreshold: 2 });
    expect(writes).toContainEqual([1.5, 2, 0, 0]);
    expect(textures.slice(2).map(texture => texture.size)).toEqual([[51, 26], [51, 26]]);
    shader.targetView(101, 51, output);
    expect(textures).toHaveLength(4);
    expect(() => shader.setSettings({ ...DEFAULT_IMAGE_SHADER, bloomStrength: NaN })).toThrow(/bloom/);
    passes.length = 0;
    shader.record(encoder, output, false);
    expect(passes.map(pass => pass.pipeline?.label)).toEqual(['Bloom extract', 'Bloom blur', 'Bloom fsBloom']);
    expect(passes.map(pass => (pass.view as { label?: string }).label)).toEqual(['Bloom highlights', 'Bloom blur', undefined]);
    expect(bloomWgsl).toContain('settings.y / (1.0 + settings.y)');
    expect(imageShaderWgsl).toContain('bloomSettings.x');

    shader.targetView(50, 20, output);
    expect(textures[2]!.destroy).toHaveBeenCalledOnce();
    expect(textures[3]!.destroy).toHaveBeenCalledOnce();
    expect(textures.slice(-2).map(texture => texture.size)).toEqual([[25, 10], [25, 10]]);
    const lastBloom = textures.slice(-2);
    shader.setSettings(DEFAULT_IMAGE_SHADER);
    expect(lastBloom.every(texture => texture.destroy.mock.calls.length === 1)).toBe(true);
    passes.length = 0;
    shader.record(encoder, output);
    expect(passes.map(pass => pass.pipeline?.label)).toEqual(['Post-display image shader']);
    shader.destroy();
    expect(buffers.every(buffer => buffer.destroy.mock.calls.length === 1)).toBe(true);
  });
});
