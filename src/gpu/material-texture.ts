import { GpuLimitError } from './device.ts';
import type { DecodedPixelImage } from '../assets/images.ts';
import { UDIM_COLUMNS, UDIM_ROWS, udimLayerIndex } from '../assets/udim.ts';
import type { WgslBinding } from '../compiler/wgsl.ts';
import { isPlaceholderImage, placeholderPixels } from '../assets/streaming-images.ts';
import { convertColorImageToLinearRec709 } from '../assets/color-management.ts';

type MaterialTextureDevice = Pick<GPUDevice, 'createTexture'> & {
  limits: Pick<GPUSupportedLimits, 'maxTextureDimension2D' | 'maxTextureArrayLayers'>;
  queue: Pick<GPUQueue, 'writeTexture'>;
};

/** Upload compatible views as separate layers, preserving their original pixels.
 *  UDIM color images contribute all their tiles, in tile order. */
export function uploadMaterialImageArray(
  device: MaterialTextureDevice, images: readonly (DecodedPixelImage | undefined)[],
  format: GPUTextureFormat, index = false, colorSpace?: string, udimLayerOffsets?: readonly number[],
): GPUTexture {
  const first = images[0];
  if (!first || images.some(image => !image)) throw new Error('Texture array requires decoded images.');
  const convertedImages = !index && colorSpace && format === 'rgba16float'
    ? images.map(image => isPlaceholderImage(image) ? float16PlaceholderImage(image!) : convertColorImageToLinearRec709(image!, colorSpace))
    : images;
  const uploadImages = index ? convertedImages
    : convertedImages.flatMap(image => image!.udim ? image!.udim.map(tile => tile.image) : [image]);
  const width = index ? UDIM_COLUMNS : first.width;
  const height = index ? UDIM_ROWS : first.height;
  if (width > device.limits.maxTextureDimension2D || height > device.limits.maxTextureDimension2D
    || uploadImages.length > device.limits.maxTextureArrayLayers) {
    throw new GpuLimitError(`Material texture array exceeds device limits: ${width} x ${height} x ${uploadImages.length}.`, uploadImages.length > device.limits.maxTextureArrayLayers ? 'maxTextureArrayLayers' : 'maxTextureDimension2D', uploadImages.length > device.limits.maxTextureArrayLayers ? uploadImages.length : Math.max(width, height), uploadImages.length > device.limits.maxTextureArrayLayers ? device.limits.maxTextureArrayLayers : device.limits.maxTextureDimension2D);
  }
  for (const image of uploadImages) {
    const float16 = format === 'rgba16float';
    if (index ? !image!.udim?.length
      : image!.width !== width || image!.height !== height || image!.channels !== 4
        || (float16
          ? image!.componentType !== 'float16' || !(image!.data instanceof Uint16Array)
          : image!.componentType !== 'uint8' || !(image!.data instanceof Uint8Array))) {
      throw new Error('Incompatible image in material texture array.');
    }
  }
  const texture = device.createTexture({
    size: [width, height, uploadImages.length], format,
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  try {
    uploadImages.forEach((image, layer) => {
      const data = index ? udimLayerIndex(image!, udimLayerOffsets?.[layer] ?? 0)
        : isPlaceholderImage(image) && format === 'rgba16float' ? float16Placeholder(width * height)
        : isPlaceholderImage(image) ? placeholderPixels(image!, format) : image!.data;
      device.queue.writeTexture({ texture, origin: [0, 0, layer] }, data,
        { bytesPerRow: width * (format === 'rgba16float' ? 8 : 4), rowsPerImage: height }, [width, height, 1]);
    });
    return texture;
  } catch (error) {
    texture.destroy();
    throw error;
  }
}

/** Shared raster/compute upload; UDIM indices are integer textures, never sRGB. */
export function uploadMaterialImage(
  device: MaterialTextureDevice,
  image: DecodedPixelImage | undefined,
  format: GPUTextureFormat,
  textureKind?: WgslBinding['textureKind'],
  colorSpace?: string,
  udimLayerOffset = 0,
): GPUTexture {
  if (textureKind && !image?.udim?.length) throw new Error('UDIM texture requires decoded tiles.');
  const isIndex = textureKind === 'udim-index';
  const layers = textureKind === 'udim' ? image!.udim!.length : 1;
  const width = isIndex ? UDIM_COLUMNS : image?.width ?? 1;
  const height = isIndex ? UDIM_ROWS : image?.height ?? 1;
  const sourceImages = textureKind === 'udim' ? image!.udim!.map(tile => tile.image) : [image];
  const images = !isIndex && colorSpace && format === 'rgba16float'
    ? sourceImages.map(pixels => pixels
      ? isPlaceholderImage(pixels) ? float16PlaceholderImage(pixels) : convertColorImageToLinearRec709(pixels, colorSpace)
      : undefined)
    : sourceImages;
  if (!isIndex && images.some(pixels => pixels !== undefined &&
      (pixels.width !== width || pixels.height !== height || pixels.channels !== 4 ||
       pixels.data.length !== width * height * 4 ||
       (format === 'rgba16float'
         ? pixels.componentType !== 'float16' || !(pixels.data instanceof Uint16Array)
         : pixels.componentType !== 'uint8' || !(pixels.data instanceof Uint8Array))))) {
    throw new Error('Material texture upload requires matching decoded RGBA pixels; higher precision is preserved in compiled scenes but unsupported by this GPU upload format.');
  }
  if (width > device.limits.maxTextureDimension2D || height > device.limits.maxTextureDimension2D ||
      layers > device.limits.maxTextureArrayLayers) {
    throw new GpuLimitError(`Material texture exceeds device limits: ${width} x ${height} x ${layers}.`, layers > device.limits.maxTextureArrayLayers ? 'maxTextureArrayLayers' : 'maxTextureDimension2D', layers > device.limits.maxTextureArrayLayers ? layers : Math.max(width, height), layers > device.limits.maxTextureArrayLayers ? device.limits.maxTextureArrayLayers : device.limits.maxTextureDimension2D);
  }
  const texture = device.createTexture({
    size: [width, height, layers],
    format: isIndex ? 'r32uint' : format,
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  try {
    if (isIndex) {
      device.queue.writeTexture({ texture }, udimLayerIndex(image!, udimLayerOffset), { bytesPerRow: width * 4, rowsPerImage: height }, [width, height, 1]);
    } else {
      images.forEach((pixels, layer) => {
        if (pixels?.channels === 4) {
          const data = isPlaceholderImage(pixels) && format === 'rgba16float' ? float16Placeholder(width * height)
            : isPlaceholderImage(pixels) ? placeholderPixels(pixels, format) : pixels.data;
          device.queue.writeTexture({ texture, origin: [0, 0, layer] }, data,
            { bytesPerRow: width * (format === 'rgba16float' ? 8 : 4), rowsPerImage: height }, [width, height, 1]);
        }
      });
    }
    return texture;
  } catch (error) {
    texture.destroy();
    throw error;
  }
}

function float16Placeholder(pixelCount: number): Uint16Array {
  const pixels = new Uint16Array(pixelCount * 4);
  for (let i = 0; i < pixels.length; i += 4) {
    pixels[i] = 0x3800;
    pixels[i + 1] = 0x3800;
    pixels[i + 2] = 0x3800;
    pixels[i + 3] = 0x3c00;
  }
  return pixels;
}

function float16PlaceholderImage(image: DecodedPixelImage): DecodedPixelImage {
  return {
    ...image, componentType: 'float16', channels: 4, data: float16Placeholder(image.width * image.height),
    colorSpace: 'lin_rec709',
  };
}
