import { describe, expect, it } from 'vitest';
import { soundImpactData, soundMaterial, soundMaterialName, validateSoundImpacts, validateSoundMaterial } from '../../src/music/sound-impact.ts';
import { soundSpaceData, validateSoundShader } from '../../src/music/sound-shader.ts';
import type { ParticleSimulation } from '../../src/render/particle-compute.ts';

const particles: ParticleSimulation = {
  count: 4, seed: 1, emission: { kind: 'burst' }, lifetime: 2, origin: [0, 2, 0], positionSpread: [0, 0, 0], velocity: [0, 0, 0],
  velocitySpread: [0, 0, 0], gravity: [0, -9.8, 0], wind: [0, 0, 0], turbulence: 0, step: 0.01, restitution: 0.5, ground: 0,
};

describe('impact sounds', () => {
  it('scales material presets with the struck object and sorts MaterialX surfaces into them', () => {
    const small = soundMaterial('metal', 0.5);
    const large = soundMaterial('metal', 2);
    expect(small.modes[0]!.frequency).toBeCloseTo(4 * large.modes[0]!.frequency, 6);
    expect(large.modes[0]!.decay).toBeGreaterThan(small.modes[0]!.decay);
    // Higher modes die first.
    expect(large.modes.at(-1)!.decay).toBeLessThan(large.modes[0]!.decay);
    expect(soundMaterialName({ transmission: 1 })).toBe('glass');
    expect(soundMaterialName({ metalness: 1, color: [0.9, 0.6, 0.2] })).toBe('metal');
    expect(soundMaterialName({ color: [0.45, 0.25, 0.1], roughness: 0.6 })).toBe('wood');
    expect(soundMaterialName({ color: [0.5, 0.5, 0.5], roughness: 0.8 })).toBe('stone');
    expect(soundMaterialName({ color: [0.2, 0.4, 0.9], roughness: 0.2 })).toBe('plastic');
    expect(soundMaterialName({ color: [0.8, 0.08, 0.06], roughness: 0.25 })).toBe('plastic');
    expect(() => soundMaterial('rubber' as never)).toThrow(/Unknown sound material/);
    expect(() => validateSoundMaterial({ modes: [] }, 'm')).toThrow(/1 to 8 modes/);
    expect(() => validateSoundMaterial({ modes: [{ frequency: 10, decay: 1, gain: 1 }] }, 'm')).toThrow(/frequency from 20/);
  });

  it('turns contacts into impacts on the struck material, sorted, and packs them for the shader', () => {
    const [source] = validateSoundImpacts([{ particles, ground: soundMaterial('wood'), sphere: undefined, minSpeed: 1 }]);
    expect(source).toMatchObject({ minSpeed: 1, speedScale: 5 });
    expect(() => validateSoundImpacts([{ particles }])).toThrow(/ground or sphere material/);
    const data = soundImpactData([source!], [[
      { time: 0.8, position: [1, 0, 0], speed: 10, surface: 0, particle: 1 },
      { time: 0.5, position: [0, 0, 0], speed: 2.5, surface: 0, particle: 0 },
      { time: 0.6, position: [0, 0, 0], speed: 0.5, surface: 0, particle: 2 },
      { time: 0.7, position: [0, 1, 0], speed: 4, surface: 1, particle: 3 },
    ]]);
    // Too slow, or on the silent sphere: dropped; full strength at speedScale and above.
    expect(data.events.map(event => [event.time, event.amplitude, event.material])).toEqual([[0.5, 0.5, 0], [0.8, 1, 0]]);
    expect(data.materials).toHaveLength(1);
    expect(data.ring).toBeCloseTo(6.91 * soundMaterial('wood').modes[0]!.decay, 6);
    const sound = validateSoundShader({ code: 'fn mainSound(samp: i32, time: f32) -> vec2f { return impactScore(samp); }', impacts: [source] });
    const space = soundSpaceData(sound, data);
    // Header: no emitters or notes; impacts from vec4 4, materials from vec4 8.
    expect([...space.subarray(0, 12)]).toEqual([0, 0, 343, 3, 0, 2, 4, 8, data.ring, 0, 0, 0].map(Math.fround));
    expect([...space.subarray(16, 24)]).toEqual([0.5, 0, 0, 0, 0.5, 0, Math.fround(data.events[0]!.seed), 0]);
    expect(space[32]).toBe(5);
  });
});
