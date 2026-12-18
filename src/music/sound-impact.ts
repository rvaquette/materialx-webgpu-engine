// Impact sounds: particle bounces (src/render/particle-compute.ts) heard as the modes of the struck
// material. A material is a few modes (frequency, decay, gain) and a contact noise; presets cover metal,
// glass, wood, stone and plastic, scaled by the size of the struck object, and a MaterialX surface is
// sorted into one of them. Modal synthesis is linear: the sound of many hits is the sum of each hit's
// decaying modes, so impacts are evaluated per sample without state and placed in space one by one.

import type { ParticleContact, ParticleSimulation } from '../render/particle-compute.ts';
import { validateParticleSimulation } from '../render/particle-compute.ts';

export interface SoundMode {
  /** Hz. */
  frequency: number;
  /** Seconds to fall by e (60 dB in about 6.9 times as long). */
  decay: number;
  gain: number;
}

export interface SoundMaterial {
  modes: SoundMode[];
  /** Level of the short contact noise, 0 to 1. */
  noise: number;
}

export const SOUND_MATERIAL_NAMES = ['metal', 'glass', 'wood', 'stone', 'plastic'] as const;
export type SoundMaterialName = typeof SOUND_MATERIAL_NAMES[number];
export const MAX_SOUND_MODES = 8;

interface MaterialPreset { base: number; ratios: number[]; gains: number[]; decay: number; damping: number; noise: number }
// Mode ratios: free bar (metal), thin shell (glass), plank (wood), block (stone), plate (plastic).
// Each mode decays in decay / (1 + damping × frequency): the higher ones die first.
const PRESETS: Record<SoundMaterialName, MaterialPreset> = {
  metal: { base: 520, ratios: [1, 2.76, 5.4, 8.93, 13.34, 18.64], gains: [1, 0.7, 0.5, 0.35, 0.25, 0.15], decay: 1.6, damping: 0.00015, noise: 0.05 },
  glass: { base: 1400, ratios: [1, 2.32, 4.25, 6.63, 9.38], gains: [1, 0.6, 0.45, 0.3, 0.2], decay: 0.9, damping: 0.0002, noise: 0.08 },
  wood: { base: 380, ratios: [1, 2.57, 4.2, 6.1, 8.3], gains: [1, 0.6, 0.4, 0.25, 0.15], decay: 0.09, damping: 0.0006, noise: 0.35 },
  stone: { base: 900, ratios: [1, 1.83, 2.95, 4.2, 5.7], gains: [1, 0.8, 0.6, 0.45, 0.3], decay: 0.035, damping: 0.0004, noise: 0.6 },
  plastic: { base: 700, ratios: [1, 2.2, 3.7, 5.3], gains: [1, 0.5, 0.3, 0.2], decay: 0.06, damping: 0.0008, noise: 0.3 },
};

/** Modes of a preset for an object `size` scene units across (1: about the size of the preset): bigger is lower and longer. */
export function soundMaterial(name: SoundMaterialName, size = 1): SoundMaterial {
  const preset = PRESETS[name];
  if (!preset) throw new RangeError(`Unknown sound material '${String(name)}'; use ${SOUND_MATERIAL_NAMES.join(', ')}.`);
  if (!(Number.isFinite(size) && size > 0)) throw new RangeError('Sound material size must be positive.');
  const scale = Math.min(20, Math.max(0.05, size));
  return {
    noise: preset.noise,
    modes: preset.ratios.map((ratio, i) => {
      const frequency = Math.min(18000, Math.max(30, preset.base * ratio / scale));
      return { frequency, decay: preset.decay * Math.sqrt(scale) / (1 + preset.damping * frequency), gain: preset.gains[i]! };
    }),
  };
}

/** Preset of a surface from its MaterialX inputs: glass when transmissive, metal when metallic, wood when warm and matte, stone when rough. */
export function soundMaterialName(surface: { metalness?: number | undefined; transmission?: number | undefined; roughness?: number | undefined; color?: readonly number[] }): SoundMaterialName {
  if ((surface.transmission ?? 0) >= 0.5) return 'glass';
  if ((surface.metalness ?? 0) >= 0.5) return 'metal';
  const [r = 0.8, g = 0.8, b = 0.8] = surface.color ?? [];
  const saturation = Math.max(r, g, b) > 0 ? 1 - Math.min(r, g, b) / Math.max(r, g, b) : 0;
  const roughness = surface.roughness ?? 0.2;
  // A glossy warm surface (red plastic) is not wood.
  if (r > b + 0.05 && r >= g && saturation >= 0.25 && roughness >= 0.35) return 'wood';
  return roughness >= 0.5 ? 'stone' : 'plastic';
}

export function validateSoundMaterial(value: unknown, label: string): SoundMaterial {
  const { modes, noise = 0 } = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  if (!Array.isArray(modes) || modes.length < 1 || modes.length > MAX_SOUND_MODES) {
    throw new RangeError(`${label} needs 1 to ${MAX_SOUND_MODES} modes { frequency, decay, gain }.`);
  }
  if (typeof noise !== 'number' || !Number.isFinite(noise) || noise < 0 || noise > 1) throw new RangeError(`${label}.noise must be from 0 to 1.`);
  return {
    noise,
    modes: modes.map((mode: unknown, i): SoundMode => {
      const { frequency, decay, gain } = (typeof mode === 'object' && mode !== null ? mode : {}) as Record<string, unknown>;
      if (typeof frequency !== 'number' || !(frequency >= 20 && frequency <= 20000) || typeof decay !== 'number' || !(decay >= 0.001 && decay <= 20)
        || typeof gain !== 'number' || !(gain >= 0 && gain <= 1)) {
        throw new RangeError(`${label}.modes[${i}] needs a frequency from 20 to 20000 Hz, a decay from 0.001 to 20 s and a gain from 0 to 1.`);
      }
      return { frequency, decay, gain };
    }),
  };
}

/** A hit given by the script (a mechanism, a hand): when, where, and how fast it strikes. */
export interface SoundHit { time: number; position: [number, number, number]; speed: number }

/**
 * Impact sources: the bounces of a particle simulation, the ground and the sphere each sounding with
 * their material (silent without), or hits given by the script, sounding with `ground`.
 */
export interface SoundImpacts {
  particles?: ParticleSimulation;
  hits?: SoundHit[];
  ground?: SoundMaterial;
  sphere?: SoundMaterial;
  /** Slower bounces are silent (resting particles touch the ground at every step). */
  minSpeed: number;
  /** Bounce speed of a full-strength impact. */
  speedScale: number;
}

export const MAX_SOUND_IMPACT_SOURCES = 8;
const MAX_SOUND_HITS = 100_000;
export const SOUND_IMPACT_DEFAULTS = { minSpeed: 0.5, speedScale: 5 } as const;

export function validateSoundImpacts(value: unknown): SoundImpacts[] {
  if (!Array.isArray(value) || value.length > MAX_SOUND_IMPACT_SOURCES) throw new RangeError(`impacts must be an array of at most ${MAX_SOUND_IMPACT_SOURCES} sources.`);
  return value.map((item: unknown, i): SoundImpacts => {
    const source = (typeof item === 'object' && item !== null ? item : {}) as Record<string, unknown>;
    let particles: ParticleSimulation | undefined;
    let hits: SoundHit[] | undefined;
    if (source.hits !== undefined) {
      if (source.particles !== undefined) throw new TypeError(`impacts[${i}] takes particles or hits, not both.`);
      if (!Array.isArray(source.hits) || source.hits.length > MAX_SOUND_HITS) throw new RangeError(`impacts[${i}].hits must be at most ${MAX_SOUND_HITS} hits.`);
      hits = source.hits.map((hit: unknown, h): SoundHit => {
        const { time, position, speed } = (typeof hit === 'object' && hit !== null ? hit : {}) as Record<string, unknown>;
        if (typeof time !== 'number' || !(time >= 0 && time <= 3600) || typeof speed !== 'number' || !(speed >= 0 && speed <= 1000)
          || !Array.isArray(position) || position.length !== 3 || !position.every(value => typeof value === 'number' && Number.isFinite(value))) {
          throw new RangeError(`impacts[${i}].hits[${h}] needs a time from 0 to 3600 s, a position of 3 finite numbers and a speed from 0 to 1000.`);
        }
        return { time, position: [position[0], position[1], position[2]], speed };
      });
    } else {
      particles = structuredClone(source.particles) as ParticleSimulation;
      if (typeof particles !== 'object' || particles === null) throw new TypeError(`impacts[${i}] needs particles (a particle simulation) or hits.`);
      validateParticleSimulation(particles);
    }
    const minSpeed = source.minSpeed ?? SOUND_IMPACT_DEFAULTS.minSpeed;
    const speedScale = source.speedScale ?? SOUND_IMPACT_DEFAULTS.speedScale;
    if (typeof minSpeed !== 'number' || !(minSpeed >= 0 && minSpeed <= 1000) || typeof speedScale !== 'number' || !(speedScale > 0 && speedScale <= 1000)) {
      throw new RangeError(`impacts[${i}] needs minSpeed from 0 to 1000 and speedScale in (0, 1000].`);
    }
    if (source.ground === undefined && source.sphere === undefined) throw new RangeError(`impacts[${i}] needs a ground or sphere material.`);
    return {
      ...(particles ? { particles } : { hits: hits! }), minSpeed, speedScale,
      ...(source.ground === undefined ? {} : { ground: validateSoundMaterial(source.ground, `impacts[${i}].ground`) }),
      ...(source.sphere === undefined ? {} : { sphere: validateSoundMaterial(source.sphere, `impacts[${i}].sphere`) }),
    };
  });
}

/** An impact: when, where, how hard (0 to 1), on which material (SoundImpactData.materials), and a random value. */
export interface SoundImpactEvent {
  time: number;
  position: [number, number, number];
  amplitude: number;
  material: number;
  seed: number;
}

export interface SoundImpactData {
  events: SoundImpactEvent[];
  materials: SoundMaterial[];
  /** Seconds an impact may still sound (60 dB down on its slowest mode). */
  ring: number;
}

/** Impacts of the contacts of each source, sorted by time. */
export function soundImpactData(sources: readonly SoundImpacts[], contacts: readonly (readonly ParticleContact[])[]): SoundImpactData {
  const materials: SoundMaterial[] = [];
  const indexOf = (material: SoundMaterial | undefined): number => {
    if (!material) return -1;
    const key = JSON.stringify(material);
    const found = materials.findIndex(entry => JSON.stringify(entry) === key);
    if (found >= 0) return found;
    materials.push(material);
    return materials.length - 1;
  };
  const events: SoundImpactEvent[] = [];
  sources.forEach((source, s) => {
    const surfaces = [indexOf(source.ground), indexOf(source.sphere)];
    for (const contact of contacts[s] ?? []) {
      const material = surfaces[contact.surface]!;
      if (material < 0 || contact.speed < source.minSpeed) continue;
      // A reproducible random value per bounce: slight detuning and noise of each hit.
      const seed = ((contact.particle * 2654435761 + Math.round(contact.time * 1e4) * 40503 + s * 9973) >>> 0) / 4294967296;
      events.push({ time: contact.time, position: [...contact.position], amplitude: Math.min(1, contact.speed / source.speedScale), material, seed });
    }
  });
  events.sort((a, b) => a.time - b.time || a.seed - b.seed);
  const ring = Math.max(0, ...materials.flatMap(material => material.modes.map(mode => 6.91 * mode.decay)));
  return { events, materials, ring: Math.min(ring, 10) };
}
