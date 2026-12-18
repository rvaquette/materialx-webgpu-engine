import { describe, expect, it } from 'vitest';
import {
  isSpatialSound, soundListener, soundShaderEnd, soundShaderWgsl, soundSpaceData, soundStages, SOUND_LIBRARY_WGSL, validateSoundShader,
} from '../../src/music/sound-shader.ts';

const code = 'fn mainSound(samp: i32, time: f32) -> vec2f { return spatialScore(PIANO, samp); }';

describe('spatial sound shaders', () => {
  it('keeps default spatial settings implicit and validates note positions, emitters and the speed of sound', () => {
    expect(validateSoundShader({ code })).toEqual({ code, sampleRate: 44_100, notes: [], reverb: 0 });
    const sound = validateSoundShader({
      code, speedOfSound: 100,
      notes: [{ time: 1, duration: 0.5, midi: 60, position: [1, 2, 3] }, { time: 0, duration: 0.5, midi: 62 }],
      emitters: [[{ time: 0, position: [0, 0, -2] }, { time: 2, position: [4, 0, -2] }], [{ time: 0, position: [1, 1, 1] }]],
    });
    expect(sound.notes).toEqual([{ time: 0, duration: 0.5, midi: 62, velocity: 1 }, { time: 1, duration: 0.5, midi: 60, velocity: 1, position: [1, 2, 3] }]);
    expect(sound.speedOfSound).toBe(100);
    expect(isSpatialSound(sound)).toBe(true);
    // The last note ends at 1.5 s, then the library tail (0.5 s) and the longest arrival delay (1 s).
    expect(soundShaderEnd(sound)).toBe(3);
    expect(() => validateSoundShader({ code, notes: [{ time: 0, duration: 1, midi: 60, position: [0, 0] as never }] })).toThrow(/position must be 3 finite/);
    expect(() => validateSoundShader({ code, emitters: [[{ time: 1, position: [0, 0, 0] }, { time: 1, position: [1, 0, 0] }]] }))
      .toThrow(/emitters\[0\]\[1\] needs a time/);
    expect(() => validateSoundShader({ code, emitters: [[]] })).toThrow(/non-empty array/);
    expect(() => validateSoundShader({ code, speedOfSound: 0 })).toThrow(/speedOfSound/);
    expect(validateSoundShader({ code, elevation: true }).elevation).toBe(true);
    expect(validateSoundShader({ code, elevation: false })).not.toHaveProperty('elevation');
    expect(() => validateSoundShader({ code, elevation: 1 as never })).toThrow(/elevation must be a boolean/);
  });

  it('validates the traced room and rings its response after the sound', () => {
    const notes = [{ time: 0, duration: 1, midi: 60 }];
    expect(validateSoundShader({ code, room: false })).not.toHaveProperty('room');
    expect(validateSoundShader({ code, room: true }).room).toEqual({});
    expect(validateSoundShader({ code, room: { source: [1, 2, 3], rays: 2000 } }).room).toEqual({ source: [1, 2, 3], rays: 2000 });
    expect(() => validateSoundShader({ code, room: { rays: 10 } })).toThrow(/room.rays/);
    expect(() => validateSoundShader({ code, room: { source: [0, 0] as never } })).toThrow(/room.source/);
    expect(() => validateSoundShader({ code, room: { wet: 1 } as never })).toThrow(/no setting 'wet'/);
    // 1 s of note, the library tail (0.5 s), then the 3 s of traced response instead of the synthetic reverberation.
    expect(soundShaderEnd(validateSoundShader({ code, notes, room: true, reverb: 0.5 }))).toBe(4.5);
  });

  it('packs emitters, their keys and the note positions for the shader', () => {
    const sound = validateSoundShader({
      code, speedOfSound: 340, elevation: true,
      notes: [{ time: 0, duration: 1, midi: 60 }, { time: 1, duration: 1, midi: 64, position: [5, 0, 0] }],
      emitters: [[{ time: 0, position: [0, 1, 2] }, { time: 3, position: [3, 1, 2] }]],
    });
    expect([...soundSpaceData(sound)]).toEqual([
      1, 2, 340, 6, // emitters, notes, speed of sound, first note position
      1, 0, 8, 8, // elevation cues, impacts (none), first impact, first material
      0, 0, 0, 0, // seconds an impact sounds
      4, 2, 0, 0, // emitter 0: keys from vec4 4, two keys
      0, 0, 1, 2,
      3, 3, 1, 2,
      0, 0, 0, 0, // note 0 has no position
      5, 0, 0, 1,
    ]);
  });

  it('orients the listener from the camera eye towards its target, Y up', () => {
    const { rate, frames } = soundListener([{ eye: [1, 2, 3], target: [1, 2, 0] }, { eye: [0, 0, 0], target: [4, 0, 0] }, { eye: [0, 0, 0], target: [0, 5, 0] }]);
    expect(rate).toBe(60);
    // Looking down -Z: right is +X; looking down +X: right is +Z; looking straight up keeps +X.
    expect([...frames].map(value => value + 0)).toEqual([1, 2, 3, 0, 1, 0, 0, 0, 0, 0, -1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0]);
    // The engine library declares the spatial helpers next to the instruments.
    for (const name of ['fn spatial(position: vec3f, time: f32) -> vec4f', 'fn spatialScore(instrument: i32, samp: i32) -> vec2f',
      'fn emitterPosition(i: u32, time: f32) -> vec3f', 'fn listenerPosition(time: f32) -> vec3f']) expect(SOUND_LIBRARY_WGSL).toContain(name);
  });

  it('accepts stateful voices and effects, with or without mainSound, and rings them for their tail', () => {
    const voice = 'fn voice(note: vec4f, index: u32, n: i32) -> vec2f { return vec2f(pluck(note, n, 0u, 1.0)); }';
    const effects = 'fn effects(input: vec2f, samp: i32, time: f32) -> vec2f { return echo(0u, 1000u, input, 0.01, 0.5, 0.5); }';
    const notes = [{ time: 0, duration: 1, midi: 60 }];
    const sound = validateSoundShader({ code: `${voice}\n${effects}`, notes, tail: 3 });
    expect(soundStages(sound.code)).toEqual({ main: false, voice: true, effects: true });
    expect(sound.tail).toBe(3);
    expect(validateSoundShader({ code: voice })).not.toHaveProperty('tail');
    // The note ends at 1 s; voices and effects ring 3 s more.
    expect(soundShaderEnd(sound)).toBe(4);
    const wgsl = soundShaderWgsl(sound.code);
    expect(wgsl).toContain('fn mainSound(samp: i32, time: f32) -> vec2f { return vec2f(0.0); }');
    expect(wgsl).toContain('fn mxSoundVoicesMain(');
    expect(wgsl).toContain('fn mxSoundBusMain(');
    expect(soundShaderWgsl(code)).not.toContain('fn mxSoundVoicesMain(');
    expect(() => validateSoundShader({ code: effects })).toThrow(/must declare fn mainSound\(samp: i32, time: f32\) -> vec2f \(or fn voice/);
    expect(() => validateSoundShader({ code: 'fn voice(note: vec4f, n: i32) -> vec2f { return vec2f(0.0); }' })).toThrow(/voice must be declared/);
    expect(() => validateSoundShader({ code: `${code}\nfn effects(input: vec2f) -> vec2f { return input; }` })).toThrow(/effects must be declared/);
    expect(() => validateSoundShader({ code: `${code}\nfn echo() {}` })).toThrow(/cannot declare 'echo'/);
    expect(() => validateSoundShader({ code, tail: 31 })).toThrow(/tail must be/);
  });
});
