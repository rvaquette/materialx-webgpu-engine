import type { DecodedPixelImage } from './images.ts';
import { canonicalColorSpace, colorSpaceTransform, transformColor } from '../compiler/color-transforms.ts';

export type MaterialColorTextureFormat = 'rgba8unorm' | 'rgba8unorm-srgb' | 'rgba16float';

export function materialColorTextureFormat(colorSpace?: string): MaterialColorTextureFormat {
  if (!colorSpace) return 'rgba8unorm';
  const transform = colorSpaceTransform(colorSpace);
  if (canonicalColorSpace(colorSpace) === 'srgb_texture') return 'rgba8unorm-srgb';
  return transform ? 'rgba16float' : 'rgba8unorm';
}

function halfToFloat(value: number): number {
  const sign = (value & 0x8000) === 0 ? 1 : -1;
  const exponent = (value >> 10) & 0x1f;
  const fraction = value & 0x3ff;
  if (exponent === 0) return sign * 2 ** -14 * (fraction / 1024);
  if (exponent === 31) return fraction === 0 ? sign * Infinity : NaN;
  return sign * 2 ** (exponent - 15) * (1 + fraction / 1024);
}

function floatToHalf(value: number): number {
  if (!Number.isFinite(value) || Math.abs(value) > 65504) {
    throw new Error(`MaterialX color conversion is outside rgba16float range: ${value}.`);
  }
  const sign = value < 0 || Object.is(value, -0) ? 0x8000 : 0;
  const absolute = Math.abs(value);
  if (absolute === 0) return sign;
  if (absolute < 2 ** -14) return sign | Math.round(absolute / 2 ** -24);

  const exponent = Math.floor(Math.log2(absolute));
  const fraction = absolute / 2 ** exponent - 1;
  let encodedExponent = exponent + 15;
  let encodedFraction = Math.round(fraction * 1024);
  if (encodedFraction === 1024) {
    encodedExponent++;
    encodedFraction = 0;
  }
  if (encodedExponent >= 31) {
    throw new Error(`MaterialX color conversion is outside rgba16float range: ${value}.`);
  }
  return sign | (encodedExponent << 10) | encodedFraction;
}

function component(image: DecodedPixelImage, index: number): number {
  const value = image.data[index]!;
  switch (image.componentType) {
    case 'uint8': return value / 255;
    case 'uint16': return value / 65535;
    case 'float16': return image.data instanceof Uint16Array ? halfToFloat(value) : value;
    case 'float32': return value;
  }
}

export function convertColorImageToLinearRec709(
  image: DecodedPixelImage,
  colorSpace: string,
): DecodedPixelImage {
  const transform = colorSpaceTransform(colorSpace);
  if (!transform || canonicalColorSpace(colorSpace) === 'srgb_texture') return image;

  const convert = (source: DecodedPixelImage): DecodedPixelImage => {
    if (source.channels !== 4 || source.data.length !== source.width * source.height * 4) {
      throw new Error('Color-managed material textures require decoded RGBA pixels.');
    }
    const data = new Uint16Array(source.width * source.height * 4);
    for (let i = 0; i < data.length; i += 4) {
      const rgba = transformColor([
        component(source, i), component(source, i + 1), component(source, i + 2), component(source, i + 3),
      ], transform);
      for (let channel = 0; channel < 4; channel++) data[i + channel] = floatToHalf(rgba[channel]!);
    }
    return { ...source, data, componentType: 'float16', colorSpace: 'lin_rec709' };
  };

  if (!image.udim) return convert(image);
  const tiles = image.udim.map(({ tile, image: pixels }) => ({ tile, image: convert(pixels) }));
  return { ...tiles[0]!.image, udim: tiles };
}

export function linearRec709Color(color: readonly number[], colorSpace: string): number[] {
  const transform = colorSpaceTransform(colorSpace);
  return transform ? transformColor(color, transform) : [...color];
}
