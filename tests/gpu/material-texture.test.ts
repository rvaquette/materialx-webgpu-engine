import { afterEach, describe, expect, it, vi } from 'vitest';
import { uploadMaterialImage, uploadMaterialImageArray } from '../../src/gpu/material-texture.ts';
import { decodeUdimImage } from '../../src/assets/udim.ts';

afterEach(() => { vi.unstubAllGlobals(); });

describe('color-managed GPU uploads', () => {
  it('converts source texels to linear Rec.709 half-floats before filtering', () => {
    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, COPY_DST: 2 });
    const texture = { destroy: vi.fn() } as unknown as GPUTexture;
    const device = {
      limits: { maxTextureDimension2D: 8192, maxTextureArrayLayers: 256 },
      createTexture: vi.fn(() => texture),
      queue: { writeTexture: vi.fn() },
    };
    const image = {
      kind: 'pixels' as const, data: new Uint8Array([128, 64, 32, 127]), componentType: 'uint8' as const,
      channels: 4 as const, width: 1, height: 1, colorSpace: 'g22_rec709',
    };
    uploadMaterialImage(device, image, 'rgba16float', undefined, 'g22_rec709');
    expect(device.createTexture).toHaveBeenCalledWith({
      size: [1, 1, 1], format: 'rgba16float', usage: 6,
    });
    const pixel = device.queue.writeTexture.mock.calls[0]![1] as Uint16Array;
    const r = (pixel[0]! & 0x8000 ? -1 : 1) * 2 ** (((pixel[0]! >> 10) & 0x1f) - 15)
      * (1 + (pixel[0]! & 0x3ff) / 1024);
    const a = 2 ** (((pixel[3]! >> 10) & 0x1f) - 15) * (1 + (pixel[3]! & 0x3ff) / 1024);
    expect(r).toBeCloseTo((128 / 255) ** 2.2, 4);
    expect(a).toBeCloseTo(127 / 255, 4);
    expect(device.queue.writeTexture.mock.calls[0]![2]).toMatchObject({ bytesPerRow: 8, rowsPerImage: 1 });
  });
});

describe('UDIM GPU uploads', () => {
  it('rejects archived high-precision material pixels instead of uploading an empty texture or truncating them', () => {
    const device = {
      limits: { maxTextureDimension2D: 8192, maxTextureArrayLayers: 256 },
      createTexture: vi.fn<GPUDevice['createTexture']>(), queue: { writeTexture: vi.fn() },
    };
    expect(() => uploadMaterialImage(device, {
      kind: 'pixels', componentType: 'float32', channels: 4, width: 1, height: 1,
      colorSpace: 'lin_rec709', data: new Float32Array([0.12345, 70, -2, 1]),
    }, 'rgba8unorm')).toThrow('higher precision is preserved');
    expect(device.createTexture).not.toHaveBeenCalled();
  });

  it('uploads independent images and sparse UDIM lookup maps to distinct array layers', async () => {
    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, COPY_DST: 2 });
    const image = await decodeUdimImage('a.<UDIM>.jpg', [1001, 1012], async () => ({
      kind: 'pixels', componentType: 'uint8', channels: 4, width: 1, height: 1,
      colorSpace: 'raw', data: new Uint8Array([255, 0, 0, 255]),
    }));
    const destroy = vi.fn();
    const texture: GPUTexture = {
      __brand: 'GPUTexture', label: '', destroy,
      createView: () => ({ __brand: 'GPUTextureView', label: '' }),
      width: 1, height: 1, depthOrArrayLayers: 2, mipLevelCount: 1, sampleCount: 1,
      dimension: '2d', format: 'rgba8unorm-srgb', usage: 6,
    };
    const device = {
      limits: { maxTextureDimension2D: 8192, maxTextureArrayLayers: 256 },
      createTexture: vi.fn(() => texture), queue: { writeTexture: vi.fn() },
    };
    const { udim: tiles, ...plain } = image;
    const second = { ...plain, data: new Uint8Array([0, 255, 0, 255]) };
    uploadMaterialImageArray(device, [plain, second], 'rgba8unorm-srgb');
    expect(device.createTexture).toHaveBeenLastCalledWith({ size: [1, 1, 2], format: 'rgba8unorm-srgb', usage: 6 });
    expect(device.queue.writeTexture.mock.calls[0]![1]).toBe(image.data);
    expect(device.queue.writeTexture.mock.calls[1]![1]).toBe(second.data);
    expect(device.queue.writeTexture.mock.calls[1]![0].origin).toEqual([0, 0, 1]);
    const indexSecond = { ...second, udim: [{ tile: 1003, image: second }] };
    uploadMaterialImageArray(device, [image, indexSecond], 'r32uint', true, undefined, [0, 2]);
    expect(device.createTexture).toHaveBeenLastCalledWith({ size: [10, 100, 2], format: 'r32uint', usage: 6 });
    expect(device.queue.writeTexture.mock.calls[2]![1][11]).toBe(2);
    expect(device.queue.writeTexture.mock.calls[3]![1][2]).toBe(3);
    expect(device.queue.writeTexture.mock.calls[3]![1][11]).toBe(0);
    uploadMaterialImageArray(device, [image, indexSecond], 'rgba8unorm');
    expect(device.createTexture).toHaveBeenLastCalledWith({ size: [1, 1, 3], format: 'rgba8unorm', usage: 6 });
    expect(device.queue.writeTexture.mock.calls.slice(4).map(call => call[1]))
      .toEqual([tiles![0]!.image.data, tiles![1]!.image.data, second.data]);
    expect(() => uploadMaterialImageArray(device, [image, { ...second, width: 2 }], 'rgba8unorm')).toThrow('Incompatible');
    expect(() => uploadMaterialImageArray(device, [undefined], 'rgba8unorm')).toThrow('decoded');
    device.limits.maxTextureArrayLayers = 1;
    expect(() => uploadMaterialImageArray(device, [image, second], 'rgba8unorm')).toThrow('device limits');
    device.limits.maxTextureArrayLayers = 256;
    device.queue.writeTexture.mockImplementation(() => { throw new Error('upload failed'); });
    expect(() => uploadMaterialImageArray(device, [image, second], 'rgba8unorm')).toThrow('upload failed');
    expect(destroy).toHaveBeenCalledOnce();
  });

  it('uploads sparse color layers and a separate integer index with correct formats', async () => {
    const image = await decodeUdimImage('color.<UDIM>.jpg', [1001, 1012], async () => ({
      kind: 'pixels', componentType: 'uint8', channels: 4, width: 1, height: 1,
      colorSpace: 'raw', data: new Uint8Array([255, 0, 0, 255]),
    }));
    const destroy = vi.fn<GPUTexture['destroy']>(() => undefined);
    const texture: GPUTexture = {
      __brand: 'GPUTexture', label: '', destroy,
      createView: () => ({ __brand: 'GPUTextureView', label: '' }),
      width: 1, height: 1, depthOrArrayLayers: 2, mipLevelCount: 1, sampleCount: 1,
      dimension: '2d', format: 'rgba8unorm-srgb', usage: 6,
    };
    const createTexture = vi.fn<GPUDevice['createTexture']>(() => texture);
    const writeTexture = vi.fn();
    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, COPY_DST: 2 });
    const device = {
      limits: { maxTextureDimension2D: 8192, maxTextureArrayLayers: 256 },
      createTexture, queue: { writeTexture },
    };
    uploadMaterialImage(device, image, 'rgba8unorm-srgb', 'udim');
    uploadMaterialImage(device, image, 'rgba8unorm-srgb', 'udim-index');
    expect(createTexture.mock.calls).toEqual([
      [{ size: [1, 1, 2], format: 'rgba8unorm-srgb', usage: 6 }],
      [{ size: [10, 100, 1], format: 'r32uint', usage: 6 }],
    ]);
    expect(writeTexture.mock.calls[1]![0].origin).toEqual([0, 0, 1]);
    expect(writeTexture.mock.calls[2]![1][11]).toBe(2);
    expect(destroy).not.toHaveBeenCalled();
    expect(() => uploadMaterialImage(device, undefined, 'rgba8unorm', 'udim')).toThrow('decoded tiles');
    device.limits.maxTextureArrayLayers = 1;
    expect(() => uploadMaterialImage(device, image, 'rgba8unorm', 'udim')).toThrow('device limits');
  });
});
