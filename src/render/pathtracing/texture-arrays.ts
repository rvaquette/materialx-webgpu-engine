import { UDIM_COLUMNS, UDIM_ROWS } from '../../assets/udim.ts';
import type { WgslBinding } from '../../compiler/wgsl.ts';
import type { PtDeviceBindings, PtTextureBinding } from './device-bindings.ts';
import { buildSurfaceDispatch, type PtMaterialDispatch } from './material-variant.ts';

/** Pack only equal-sized, equal-format views. No resampling or color conversion.
 *  UDIM color arrays with matching tiles share one array: each keeps a contiguous
 *  layer range and its lookup map stores the shifted layers (`udimLayerOffsets`),
 *  so `mx_sample_udim` and the packed lookup helpers are unchanged. */
export function packPtTextureArrays(
  dispatch: PtMaterialDispatch, bindings: PtDeviceBindings, maxLayers: number,
): { dispatch: PtMaterialDispatch; bindings: PtDeviceBindings } {
  if (!Number.isInteger(maxLayers) || maxLayers < 1) throw new Error('Invalid texture array layer limit.');
  const groups = new Map<string, PtTextureBinding[]>();
  const singles: PtTextureBinding[][] = [];
  const udimGroups = new Map<string, { textures: PtTextureBinding[]; layers: number }>();
  const udimGrouped = new Map<PtTextureBinding, PtTextureBinding[]>();
  const udimOffsets = new Map<string, number>();
  for (const texture of bindings.textures) {
    if (texture.textureKind !== 'udim') continue;
    const tiles = bindings.images[texture.imageIndex]?.udim;
    const first = tiles?.[0]?.image;
    if (!first || tiles.length > maxLayers
      || !tiles.every(({ image }) => image.componentType === 'uint8' && image.channels === 4
        && image.width === first.width && image.height === first.height)) continue;
    const key = JSON.stringify([texture.format, texture.colorSpace ?? '', first.width, first.height]);
    let group = udimGroups.get(key);
    if (!group || group.layers + tiles.length > maxLayers) {
      group = { textures: [], layers: 0 };
      udimGroups.set(key, group);
    }
    udimOffsets.set(`${texture.handle}_udim_index`, group.layers);
    group.layers += tiles.length;
    group.textures.push(texture);
    udimGrouped.set(texture, group.textures);
  }
  for (const texture of bindings.textures) {
    const udimGroup = udimGrouped.get(texture);
    if (udimGroup) {
      if (udimGroup[0] === texture) singles.push(udimGroup);
      continue;
    }
    const image = bindings.images[texture.imageIndex];
    const index = texture.textureKind === 'udim-index';
    const eligible = image && (index || !texture.textureKind)
      && image.componentType === 'uint8' && image.channels === 4;
    if (!eligible) {
      singles.push([texture]);
      continue;
    }
    const key = JSON.stringify([texture.format, texture.colorSpace ?? '', index ? UDIM_COLUMNS : image.width, index ? UDIM_ROWS : image.height, index]);
    let group = groups.get(key);
    if (!group || group.length === maxLayers) {
      group = [];
      groups.set(key, group);
      singles.push(group);
    }
    group.push(texture);
  }
  const textures: WgslBinding[] = [];
  const packed: PtTextureBinding[] = [];
  const helpers: string[] = [];
  let surface = dispatch.dispatcherWgsl;
  let opacity = dispatch.opacityDispatcherWgsl;
  const variants = dispatch.variants.map(variant => ({
    ...variant, ...(variant.opacity ? { opacity: { ...variant.opacity } } : {}),
  }));
  const replace = (pattern: RegExp, replacement: string): void => {
    surface = surface.replace(pattern, replacement);
    opacity = opacity.replace(pattern, replacement);
    for (const variant of variants) {
      variant.fnCode = variant.fnCode.replace(pattern, replacement);
      if (variant.opacity) variant.opacity.fnCode = variant.opacity.fnCode.replace(pattern, replacement);
    }
  };
  for (const group of singles) {
    const first = group[0]!;
    const binding = packed.length;
    const original = dispatch.textures.find(texture => texture.binding === first.binding)!;
    const offsets = group.map(texture => udimOffsets.get(texture.handle) ?? 0);
    const shifted = offsets.some(offset => offset > 0) ? { udimLayerOffsets: offsets } : {};
    if (group.length === 1) {
      textures.push({ ...original, binding });
      packed.push({ ...first, binding, ...shifted });
      continue;
    }
    const handle = `pt_array_${binding}`;
    if (first.textureKind === 'udim') {
      textures.push({ ...original, binding, handle, textureKind: 'array' });
      packed.push({ ...first, binding, handle, textureKind: 'array', arrayImages: group.map(texture => texture.imageIndex) });
      for (const texture of group) replace(new RegExp(`\\b${escapeRegExp(texture.handle)}\\b`, 'g'), handle);
      continue;
    }
    const index = first.textureKind === 'udim-index';
    const textureKind = index ? 'index-array' : 'array';
    textures.push({ ...original, binding, handle, textureKind });
    packed.push({ ...first, binding, handle, textureKind, arrayImages: group.map(texture => texture.imageIndex), ...shifted });
    if (index) {
      helpers.push(`fn ${handle}_udim(layer: i32, tex: texture_2d_array<f32>, samp: sampler, uv: vec2f, level: f32, fallback: vec4f) -> vec4f {
  if (!(uv.x >= 0.0 && uv.x < 10.0 && uv.y >= 0.0 && uv.y < 100.0)) { return fallback; }
  let mapped = textureLoad(${handle}, vec2i(floor(uv)), layer, 0).r;
  if (mapped == 0u) { return fallback; }
  let local = fract(uv);
  return textureSampleLevel(tex, samp, vec2f(local.x, 1.0 - local.y), i32(mapped - 1u), level);
}`);
    } else {
      helpers.push(`fn ${handle}_sample(layer: i32, samp: sampler, uv: vec2f, level: f32) -> vec4f {
  return textureSampleLevel(${handle}, samp, uv, layer, level);
}
fn ${handle}_dimensions(level: i32) -> vec2u { return textureDimensions(${handle}, level); }`);
    }
    group.forEach((texture, layer) => {
      const escaped = escapeRegExp(texture.handle);
      if (index) {
        replace(new RegExp(`\\bmx_sample_udim\\(\\s*([^,]+),\\s*${escaped}\\s*,`, 'g'), `${handle}_udim(${layer}, $1,`);
      } else {
        replace(new RegExp(`\\btextureSampleLevel\\(\\s*${escaped}\\s*,`, 'g'), `${handle}_sample(${layer},`);
        replace(new RegExp(`\\btextureDimensions\\(\\s*${escaped}\\s*,`, 'g'), `${handle}_dimensions(`);
      }
      if (new RegExp(`\\b${escaped}\\b`).test(surface) || new RegExp(`\\b${escaped}\\b`).test(opacity)) {
        throw new Error(`Unsupported texture operation while packing ${texture.handle}.`);
      }
    });
  }
  const registry = {
    ...dispatch.textureRegistry, textures, textureImage: packed.map(texture => texture.imageIndex),
    textureArrayImages: packed.map(texture => texture.arrayImages),
    textureUdimLayerOffsets: packed.map(texture => texture.udimLayerOffsets),
  };
  return {
    dispatch: {
      ...dispatch, variants, textures, textureRegistry: registry,
      preludes: [...dispatch.preludes, ...helpers],
      dispatcherWgsl: variants.length ? buildSurfaceDispatch(variants) : surface, opacityDispatcherWgsl: opacity,
    },
    bindings: { ...bindings, textures: packed },
  };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
