import { DEFAULT_ENVIRONMENT_SHADER, type EnvironmentShaderSettings } from '../materialx/engine-shaders.ts';

/** Presets are procedural HDR environments, not bundled photographic HDRIs. */
export const LIGHTING_PRESETS = {
  studio: {
    ...DEFAULT_ENVIRONMENT_SHADER, model: 'studio',
    horizonColor: [0.18, 0.18, 0.18], groundColor: [0.04, 0.04, 0.04],
    sunIntensity: 6,
  },
  exterior: { ...DEFAULT_ENVIRONMENT_SHADER, model: 'sky' },
  gradient: {
    ...DEFAULT_ENVIRONMENT_SHADER, model: 'gradient',
    zenithColor: [0.3, 0.38, 0.5], horizonColor: [0.65, 0.68, 0.72],
    groundColor: [0.1, 0.1, 0.1], sunIntensity: 0,
  },
} satisfies Record<string, EnvironmentShaderSettings>;

export type LightingPreset = keyof typeof LIGHTING_PRESETS;
export type LightingSource = LightingPreset | 'scene' | 'custom';

export function identifyLightingSource(settings: EnvironmentShaderSettings | undefined): LightingSource {
  if (!settings) return 'scene';
  for (const name of ['studio', 'exterior', 'gradient'] as const) {
    const preset = LIGHTING_PRESETS[name];
    const keys = Object.keys(preset) as (keyof EnvironmentShaderSettings)[];
    if (keys.every(key => {
      const expected = preset[key];
      const actual = settings[key];
      return Array.isArray(expected)
        ? Array.isArray(actual) && expected.length === actual.length && expected.every((value, index) => value === actual[index])
        : expected === actual;
    })) return name;
  }
  return 'custom';
}

/** Return an independent copy so later edits cannot mutate a preset. */
export function lightingPreset(name: LightingPreset): EnvironmentShaderSettings {
  const preset: EnvironmentShaderSettings = LIGHTING_PRESETS[name];
  if (!preset) throw new Error(`Unknown lighting preset: ${name}`);
  return {
    ...preset,
    zenithColor: [...preset.zenithColor], horizonColor: [...preset.horizonColor],
    groundColor: [...preset.groundColor], sunColor: [...preset.sunColor],
    sunDirection: [...preset.sunDirection],
  };
}
