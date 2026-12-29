import { describe, expect, it } from 'vitest';
import { colorSpaceTransform, transformColor } from '../../src/compiler/color-transforms.ts';
import { convertColorImageToLinearRec709, materialColorTextureFormat } from '../../src/assets/color-management.ts';

function halfToFloat(value: number): number {
  const sign = (value & 0x8000) === 0 ? 1 : -1;
  const exponent = (value >> 10) & 0x1f;
  const fraction = value & 0x3ff;
  if (exponent === 0) return sign * 2 ** -14 * fraction / 1024;
  if (exponent === 31) return fraction === 0 ? sign * Infinity : NaN;
  return sign * 2 ** (exponent - 15) * (1 + fraction / 1024);
}

describe('MaterialX texture color management', () => {
  it('converts declared nonlinear and scene spaces to linear Rec.709 while preserving alpha', () => {
    const gammaImage = convertColorImageToLinearRec709({
      kind: 'pixels', data: new Uint8Array([128, 64, 32, 127]), componentType: 'uint8',
      channels: 4, width: 1, height: 1, colorSpace: 'g22_rec709',
    }, 'g22_rec709');
    expect(gammaImage.componentType).toBe('float16');
    if (!(gammaImage.data instanceof Uint16Array)) throw new Error('Expected half-float image data.');
    expect(halfToFloat(gammaImage.data[0]!)).toBeCloseTo((128 / 255) ** 2.2, 4);
    expect(halfToFloat(gammaImage.data[3]!)).toBeCloseTo(127 / 255, 4);

    const ap0 = [1, 0, 0, 0.37];
    expect(transformColor(ap0, colorSpaceTransform('lin_ap0_scene')!)[3]).toBe(0.37);
    expect(materialColorTextureFormat('lin_ap0_scene')).toBe('rgba16float');
    expect(materialColorTextureFormat('srgb_texture')).toBe('rgba8unorm-srgb');
    expect(materialColorTextureFormat('data')).toBe('rgba8unorm');
  });

  it('leaves linear and data images untouched and rejects undeclared spaces', () => {
    const image = {
      kind: 'pixels' as const, data: new Uint8Array([1, 2, 3, 4]), componentType: 'uint8' as const,
      channels: 4 as const, width: 1, height: 1, colorSpace: 'lin_rec709',
    };
    expect(convertColorImageToLinearRec709(image, 'lin_rec709')).toBe(image);
    expect(convertColorImageToLinearRec709(image, 'data')).toBe(image);
    expect(() => materialColorTextureFormat('unknown')).toThrow(/Unsupported MaterialX image colorspace/);
  });

  it('treats the OCIO srgb_tx alias as srgb_texture', () => {
    const image = {
      kind: 'pixels' as const, data: new Uint8Array([128, 64, 32, 255]), componentType: 'uint8' as const,
      channels: 4 as const, width: 1, height: 1, colorSpace: 'srgb_tx',
    };
    expect(materialColorTextureFormat('srgb_tx')).toBe('rgba8unorm-srgb');
    expect(convertColorImageToLinearRec709(image, 'srgb_tx')).toBe(image);
    expect(colorSpaceTransform('srgb_tx')).toEqual(colorSpaceTransform('srgb_texture'));
  });

  it('treats gamma22 as the Rec.709 gamma 2.2 transfer', () => {
    const color = [0.5, 0.25, 1, 0.3];
    expect(transformColor(color, colorSpaceTransform('gamma22')!)).toEqual([0.5 ** 2.2, 0.25 ** 2.2, 1, 0.3]);
    expect(materialColorTextureFormat('gamma22')).toBe('rgba16float');
  });

  it('uses the same image conversions for Color Interop aliases', () => {
    for (const [alias, canonical] of [
      ['none', 'data'], ['lin_rec709_scene', 'lin_rec709'], ['gamma18', 'g18_rec709'],
      ['gamma24', 'rec709_display'], ['g18_rec709_scene', 'g18_rec709'],
      ['g22_rec709_scene', 'g22_rec709'], ['g24_rec709_scene', 'rec709_display'],
      ['lin_ap1_scene', 'acescg'], ['g22_ap1_scene', 'g22_ap1'],
      ['srgb_rec709_scene', 'srgb_texture'], ['lin_adobergb_scene', 'lin_adobergb'],
      ['g22_adobergb_scene', 'adobergb'], ['srgb_p3d65_scene', 'srgb_displayp3'],
      ['lin_p3d65_scene', 'lin_displayp3'],
      ['ACES2065-1', 'lin_ap0_scene'], ['Utility - sRGB - Texture', 'srgb_texture'],
      ['sRGB Encoded Rec.709 (sRGB)', 'srgb_texture'], ['sRGB Encoded P3-D65', 'srgb_displayp3'],
      ['CIE XYZ-D65 - Scene-referred', 'lin_ciexyzd65_scene'], ['Linear P3-D65', 'lin_displayp3'],
      ['Linear Rec.2020', 'lin_rec2020_scene'], ['Gamma 2.2 Encoded AdobeRGB', 'adobergb'],
      ['Gamma 2.4 Encoded Rec.709', 'rec709_display'],
    ]) {
      expect(colorSpaceTransform(alias!)).toEqual(colorSpaceTransform(canonical!));
      expect(materialColorTextureFormat(alias!)).toBe(materialColorTextureFormat(canonical!));
    }
  });
});
