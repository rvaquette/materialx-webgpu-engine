export interface ColorTransform {
  readonly transfer: 'linear' | 'srgb' | number;
  /** Matrix columns in MaterialX/WGSL order. */
  readonly matrix?: readonly [number, number, number, number, number, number, number, number, number];
}

const ACESCG = [
  1.705050992658, -0.130256417507, -0.024003356805,
  -0.621792120657, 1.140804736575, -0.128968976065,
  -0.083258872001, -0.010548319068, 1.15297233287,
] as const;
const ADOBE_RGB = [
   1.39835574, -2.50233861e-16, 2.77555756e-17,
  -0.398355744, 1, -0.0429289893,
  0, 0, 1.04292899,
] as const;
const DISPLAY_P3 = [
  1.22493029, -0.04205868, -0.01964128,
  -0.22492968, 1.04205894, -0.07864794,
  0.00000006, -0.00000001, 1.09828925,
] as const;
const ACES2065_1 = [
  2.521686186744, -0.276479914230, -0.015378064966,
  -1.134130988240, 1.372719087668, -0.152975335867,
  -0.387555198504, -0.096239173438, 1.16835340083,
] as const;
const REC2020 = [
  1.660491002108, -0.124550474522, -0.018150763355,
  -0.587641138788, 1.132899897126, -0.100578898008,
  -0.072849863320, -0.008349422604, 1.11872966136,
] as const;
const CIE_XYZ_D65 = [
  3.240969941905, -0.969243636281, 0.055630079697,
  -1.53738317757, 1.875967501508, -0.203976958889,
  -0.498610760293, 0.041555057407, 1.056971514243,
] as const;

export const COLOR_TRANSFORMS: ReadonlyMap<string, ColorTransform> = new Map([
  ['g18_rec709_to_lin_rec709', { transfer: 1.8 }],
  ['g22_rec709_to_lin_rec709', { transfer: 2.2 }],
  ['g18_ap1_to_lin_rec709', { transfer: 1.8, matrix: ACESCG }],
  ['rec709_display_to_lin_rec709', { transfer: 2.4 }],
  ['acescg_to_lin_rec709', { transfer: 'linear', matrix: ACESCG }],
  ['g22_ap1_to_lin_rec709', { transfer: 2.2, matrix: ACESCG }],
  ['srgb_texture_to_lin_rec709', { transfer: 'srgb' }],
  ['lin_adobergb_to_lin_rec709', { transfer: 'linear', matrix: ADOBE_RGB }],
  ['adobergb_to_lin_rec709', { transfer: 563 / 256, matrix: ADOBE_RGB }],
  ['srgb_displayp3_to_lin_rec709', { transfer: 'srgb', matrix: DISPLAY_P3 }],
  ['lin_displayp3_to_lin_rec709', { transfer: 'linear', matrix: DISPLAY_P3 }],
  ['lin_ap0_scene_to_lin_rec709', { transfer: 'linear', matrix: ACES2065_1 }],
  ['lin_rec2020_scene_to_lin_rec709', { transfer: 'linear', matrix: REC2020 }],
  ['lin_ciexyzd65_scene_to_lin_rec709', { transfer: 'linear', matrix: CIE_XYZ_D65 }],
  ['srgb_ap1_scene_to_lin_rec709', { transfer: 'srgb', matrix: ACESCG }],
]);

/** MaterialX image colorspaces converted to the engine working space. */
export const COLORSPACE_TO_LIN_REC709: ReadonlyMap<string, ColorTransform | null> = new Map([
  ['data', null],
  ['raw', null],
  ['Raw', null],
  ['lin_rec709', null],
  ['lin_srgb', null],
  ['srgb_texture', { transfer: 'srgb' }],
  ['g18_rec709', { transfer: 1.8 }],
  ['g22_rec709', { transfer: 2.2 }],
  ['rec709_display', { transfer: 2.4 }],
  ['acescg', { transfer: 'linear', matrix: ACESCG }],
  ['lin_ap1', { transfer: 'linear', matrix: ACESCG }],
  ['g18_ap1', { transfer: 1.8, matrix: ACESCG }],
  ['g22_ap1', { transfer: 2.2, matrix: ACESCG }],
  ['adobergb', { transfer: 563 / 256, matrix: ADOBE_RGB }],
  ['lin_adobergb', { transfer: 'linear', matrix: ADOBE_RGB }],
  ['srgb_displayp3', { transfer: 'srgb', matrix: DISPLAY_P3 }],
  ['lin_displayp3', { transfer: 'linear', matrix: DISPLAY_P3 }],
  ['lin_ap0_scene', { transfer: 'linear', matrix: ACES2065_1 }],
  ['lin_rec2020_scene', { transfer: 'linear', matrix: REC2020 }],
  ['lin_ciexyzd65_scene', { transfer: 'linear', matrix: CIE_XYZ_D65 }],
  ['srgb_ap1_scene', { transfer: 'srgb', matrix: ACESCG }],
]);

export const COLORSPACE_TO_TRANSFORM_NODE: ReadonlyMap<string, string | null> = new Map([
  ['data', null],
  ['raw', null],
  ['Raw', null],
  ['lin_rec709', null],
  ['lin_srgb', null],
  ['srgb_texture', 'srgb_texture_to_lin_rec709'],
  ['g18_rec709', 'g18_rec709_to_lin_rec709'],
  ['g22_rec709', 'g22_rec709_to_lin_rec709'],
  ['rec709_display', 'rec709_display_to_lin_rec709'],
  ['acescg', 'acescg_to_lin_rec709'],
  ['lin_ap1', 'acescg_to_lin_rec709'],
  ['g18_ap1', 'g18_ap1_to_lin_rec709'],
  ['g22_ap1', 'g22_ap1_to_lin_rec709'],
  ['adobergb', 'adobergb_to_lin_rec709'],
  ['lin_adobergb', 'lin_adobergb_to_lin_rec709'],
  ['srgb_displayp3', 'srgb_displayp3_to_lin_rec709'],
  ['lin_displayp3', 'lin_displayp3_to_lin_rec709'],
  ['lin_ap0_scene', 'lin_ap0_scene_to_lin_rec709'],
  ['lin_rec2020_scene', 'lin_rec2020_scene_to_lin_rec709'],
  ['lin_ciexyzd65_scene', 'lin_ciexyzd65_scene_to_lin_rec709'],
  ['srgb_ap1_scene', 'srgb_ap1_scene_to_lin_rec709'],
]);

/** MaterialX Color Interop Forum and OCIO aliases for supported colorspace names. */
const COLORSPACE_ALIASES: ReadonlyMap<string, string> = new Map([
  ['srgb_tx', 'srgb_texture'],
  ['none', 'data'],
  ['gamma18', 'g18_rec709'],
  ['gamma22', 'g22_rec709'],
  ['gamma24', 'rec709_display'],
  ['g18_rec709_scene', 'g18_rec709'],
  ['g22_rec709_scene', 'g22_rec709'],
  ['g24_rec709_scene', 'rec709_display'],
  ['lin_rec709_scene', 'lin_rec709'],
  ['lin_ap1_scene', 'acescg'],
  ['g22_ap1_scene', 'g22_ap1'],
  ['srgb_rec709_scene', 'srgb_texture'],
  ['lin_adobergb_scene', 'lin_adobergb'],
  ['g22_adobergb_scene', 'adobergb'],
  ['srgb_p3d65_scene', 'srgb_displayp3'],
  ['lin_p3d65_scene', 'lin_displayp3'],
  ['ACES2065-1', 'lin_ap0_scene'],
  ['Utility - sRGB - Texture', 'srgb_texture'],
  ['sRGB Encoded Rec.709 (sRGB)', 'srgb_texture'],
  ['sRGB Encoded P3-D65', 'srgb_displayp3'],
  ['CIE XYZ-D65 - Scene-referred', 'lin_ciexyzd65_scene'],
  ['Linear P3-D65', 'lin_displayp3'],
  ['Linear Rec.2020', 'lin_rec2020_scene'],
  ['Gamma 2.2 Encoded AdobeRGB', 'adobergb'],
  ['Gamma 2.4 Encoded Rec.709', 'rec709_display'],
]);

export function canonicalColorSpace(colorSpace: string): string {
  return COLORSPACE_ALIASES.get(colorSpace) ?? colorSpace;
}

export function colorSpaceTransform(colorSpace: string): ColorTransform | null {
  const canonical = canonicalColorSpace(colorSpace);
  if (!COLORSPACE_TO_LIN_REC709.has(canonical)) {
    throw new Error(`Unsupported MaterialX image colorspace '${colorSpace}'.`);
  }
  return COLORSPACE_TO_LIN_REC709.get(canonical)!;
}

export function transformColor(color: readonly number[], transform: ColorTransform): number[] {
  const rgb = color.slice(0, 3).map(value => {
    if (transform.transfer === 'linear') return value;
    if (transform.transfer === 'srgb') {
      return value > 0.04045 ? (Math.max(value + 0.055, 0) / 1.055) ** 2.4 : value / 12.92;
    }
    return Math.max(value, 0) ** transform.transfer;
  });
  if (transform.matrix) {
    const m = transform.matrix;
    const [r, g, b] = rgb;
    rgb[0] = m[0] * r! + m[3] * g! + m[6] * b!;
    rgb[1] = m[1] * r! + m[4] * g! + m[7] * b!;
    rgb[2] = m[2] * r! + m[5] * g! + m[8] * b!;
  }
  return color.length === 4 ? [...rgb, color[3]!] : rgb;
}
