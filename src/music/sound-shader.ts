// Sound shaders: a WGSL `mainSound(samp, time) -> vec2f`, like Shadertoy's Sound tab, evaluated for
// every audio sample on the GPU. Playback renders it ahead of the Web Audio clock in short blocks
// (sample-exact, without end); video export renders the exported interval offline. Score notes reach
// the shader through a storage buffer, with an engine library of instruments to play them.
// Spatial sound: notes may carry a position and the sound may follow scene objects (emitters); the
// listener is the camera along its keyframes (a SoundListener track), so `spatial()` gives each ear
// its gain and arrival delay, the same in playback and export. Stateful sound: `voice` runs one GPU
// thread per sounding note, sample after sample, with its own state memory (strings, waveguides,
// resonant filters); `effects` runs once over the mix in time order (feedback echo, chorus,
// compression). Both resume from their saved states, so any order of renders gives the same samples.
import { checkUserWgsl, MAX_USER_WGSL_LENGTH, stripWgslComments, wgslTopLevelDeclarations } from '../scene/wgsl-source.ts';
import { computeParticleContacts } from '../render/particle-compute.ts';
import { soundImpactData, validateSoundImpacts, type SoundImpactData, type SoundImpacts } from './sound-impact.ts';

export type SoundVector = [number, number, number];

export interface SoundNote {
  /** Start, in seconds. */
  time: number;
  /** Written length, in seconds. */
  duration: number;
  /** MIDI pitch (fractional values bend the pitch). */
  midi: number;
  /** Normalized velocity, 0 to 1. */
  velocity: number;
  /** Scene position the note is heard from (notePosition, spatialScore). */
  position?: SoundVector;
}

/** Position of an emitter from `time` seconds (linear between keys, held before the first and after the last). */
export interface SoundEmitterKey {
  time: number;
  position: SoundVector;
}

export interface SoundShaderDefinition {
  code: string;
  /** Samples per second, also the rate of `samp`. */
  sampleRate: number;
  /** Seconds; undefined: until the last note has died away, or without end when there is no note. */
  duration?: number;
  /** Score notes sorted by start, read with noteAt()/firstActiveNote()/scoreInstrument(). */
  notes: readonly SoundNote[];
  /** Wet level of the synthetic room reverberation applied after the shader, 0 (dry) to 1. */
  reverb: number;
  /** Trajectories read by emitterPosition(i, time); absent when empty. */
  emitters?: readonly (readonly SoundEmitterKey[])[];
  /** Scene units per second travelled by sound (arrival delays, Doppler); absent at the default. */
  speedOfSound?: number;
  /** Outer-ear and shoulder echoes telling the elevation (spatialEcho); absent when off. */
  elevation?: boolean;
  /** Seconds a stateful voice keeps sounding after its note, and the effects after the last note; absent at the default (1). */
  tail?: number;
  /** Particle bounces heard as impacts on their materials (impactScore); absent when empty. */
  impacts?: readonly SoundImpacts[];
  /** Reverberation of the scene's own geometry (sound rays, replacing `reverb`); absent when off. */
  room?: SoundRoom;
}

/**
 * Room acoustics settings: the source of the traced rays (default: 1 m in front of the listener), the
 * listener (default: the camera when the sound starts) and the ray count.
 */
export interface SoundRoom {
  source?: SoundVector;
  listener?: SoundVector;
  rays?: number;
}

/** Stereo impulse response of the room's reflections relative to the dry sound, at `rate` samples per second. */
export type SoundRoomImpulse = (rate: number) => Promise<readonly [Float32Array, Float32Array] | undefined>;

export type SoundShaderInput = Partial<Omit<SoundShaderDefinition, 'notes' | 'emitters' | 'impacts' | 'room'>> & {
  impacts?: readonly unknown[];
  /** true: traced room with the default settings. */
  room?: SoundRoom | boolean | null;
  /** Velocity defaults to 1. */
  notes?: readonly (Omit<SoundNote, 'velocity'> & { velocity?: number })[];
  emitters?: readonly (readonly SoundEmitterKey[])[];
};

export const SOUND_SHADER_DEFAULTS = { sampleRate: 44_100, reverb: 0, speedOfSound: 343, emitters: [], elevation: false, tail: 1, impacts: [] } as const;
export const SOUND_SHADER_PROPERTIES = ['code', 'notes', 'duration', 'sampleRate', 'reverb', 'emitters', 'speedOfSound', 'elevation', 'tail', 'impacts', 'room'] as const;
/** Seconds of room response traced (and heard after the sound's end). */
export const SOUND_ROOM_SECONDS = 3;
const MAX_ROOM_RAYS = 100_000;
export type SoundShaderProperty = typeof SOUND_SHADER_PROPERTIES[number];
export const MAX_SOUND_SECONDS = 3600;
/** Timeline length given to a sound without end. */
export const ENDLESS_SOUND_SECONDS = 600;
export const MAX_SOUND_EXPORT_SECONDS = 180;
const MAX_SOUND_NOTES = 100_000;
export const MAX_SOUND_EMITTERS = 64;
const MAX_EMITTER_KEYS = 100_000;
/** Arrival delays are capped (1 s: 343 m at the speed of sound in air). */
export const MAX_SOUND_DELAY = 1;
/** Samples per pass of a stateful sound (voice lanes hold one sub-block each); blocks are aligned on multiples. */
export const SOUND_STATE_BLOCK = 16384;
/** Stateful voices (notes) sounding together; later notes beyond are not played. */
export const MAX_SOUND_VOICES = 128;
/** State floats of each voice, and of the effects bus. */
export const SOUND_VOICE_MEMORY = 4096;
export const SOUND_BUS_MEMORY = 131072;
/** Library voices die away within this time after the written end of their note. */
const NOTE_TAIL_SECONDS = 0.5;
const REVERB_SECONDS = 1.8;
export const SOUND_INSTRUMENTS = ['SINE', 'TRIANGLE', 'SQUARE', 'PIANO', 'ORGAN', 'SAX'] as const;
/** Functions and constants the engine declares for every sound shader. */
export const SOUND_HELPERS = [
  'sampleRate', 'noteCount', 'noteAt', 'firstNoteFrom', 'firstActiveNote', 'midiHz', 'noiseAt',
  'instrumentVoice', 'scoreInstrument', 'listenerPosition', 'emitterCount', 'emitterPosition', 'notePosition',
  'spatial', 'spatialDirection', 'spatialEchoCount', 'spatialEcho', 'emitterSource', 'emitterSpatial', 'spatialVoice', 'spatialScore',
  'stateSize', 'stateLoad', 'stateStore', 'pluck', 'reed', 'svf', 'echo', 'chorus', 'compress',
  'impactCount', 'impactAt', 'impactPosition', 'impactSound', 'impactScore', ...SOUND_INSTRUMENTS,
] as const;

const MAIN_SOUND_SIGNATURE = /\bfn\s+mainSound\s*\(\s*\w+\s*:\s*i32\s*,\s*\w+\s*:\s*f32\s*\)\s*->\s*vec2(?:f|<f32>)/;
const VOICE_SIGNATURE = /\bfn\s+voice\s*\(\s*\w+\s*:\s*vec4(?:f|<f32>)\s*,\s*\w+\s*:\s*u32\s*,\s*\w+\s*:\s*i32\s*\)\s*->\s*vec2(?:f|<f32>)/;
const EFFECTS_SIGNATURE = /\bfn\s+effects\s*\(\s*\w+\s*:\s*vec2(?:f|<f32>)\s*,\s*\w+\s*:\s*i32\s*,\s*\w+\s*:\s*f32\s*\)\s*->\s*vec2(?:f|<f32>)/;

/** Which stages a sound declares: mainSound (stateless, per sample), voice (per note) and effects (over the mix). */
export function soundStages(code: string): { main: boolean; voice: boolean; effects: boolean } {
  const names = wgslTopLevelDeclarations(stripWgslComments(code));
  return { main: names.includes('mainSound'), voice: names.includes('voice'), effects: names.includes('effects') };
}

/** Seconds a stateful voice sounds after its note (SoundShaderDefinition.tail). */
export const soundVoiceTail = (sound: Pick<SoundShaderDefinition, 'tail'>): number => sound.tail ?? SOUND_SHADER_DEFAULTS.tail;

function checkSoundCode(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError('code must be a WGSL source string.');
  if (value.length > MAX_USER_WGSL_LENGTH) throw new RangeError(`sound WGSL exceeds ${MAX_USER_WGSL_LENGTH} characters.`);
  const code = stripWgslComments(value);
  const names = checkUserWgsl(code, 'sound');
  if (names.includes('voice') && !VOICE_SIGNATURE.test(code)) throw new SyntaxError('voice must be declared as fn voice(note: vec4f, index: u32, n: i32) -> vec2f.');
  if (names.includes('effects') && !EFFECTS_SIGNATURE.test(code)) {
    throw new SyntaxError('effects must be declared as fn effects(input: vec2f, samp: i32, time: f32) -> vec2f.');
  }
  if (!MAIN_SOUND_SIGNATURE.test(code) && !names.includes('voice')) {
    throw new SyntaxError('sound WGSL must declare fn mainSound(samp: i32, time: f32) -> vec2f (or fn voice(note: vec4f, index: u32, n: i32) -> vec2f).');
  }
  const reserved = names.find(name => (SOUND_HELPERS as readonly string[]).includes(name) || /^mx_?sound/i.test(name));
  if (reserved) throw new SyntaxError(`sound WGSL cannot declare '${reserved}': the engine provides it.`);
  return value.replace(/\r\n?/g, '\n');
}

const isVector = (value: unknown): value is SoundVector =>
  Array.isArray(value) && value.length === 3 && value.every(item => typeof item === 'number' && Number.isFinite(item));

function checkEmitters(value: unknown): SoundEmitterKey[][] {
  if (!Array.isArray(value) || value.length > MAX_SOUND_EMITTERS) throw new RangeError(`emitters must be an array of at most ${MAX_SOUND_EMITTERS} trajectories.`);
  let total = 0;
  return value.map((keys, index) => {
    if (!Array.isArray(keys) || !keys.length) throw new TypeError(`emitters[${index}] must be a non-empty array of { time, position } keys.`);
    total += keys.length;
    if (total > MAX_EMITTER_KEYS) throw new RangeError(`emitters hold at most ${MAX_EMITTER_KEYS} keys.`);
    return keys.map((key: unknown, k): SoundEmitterKey => {
      const { time, position } = (typeof key === 'object' && key !== null ? key : {}) as Record<string, unknown>;
      if (typeof time !== 'number' || !Number.isFinite(time) || time < 0 || !isVector(position)
        || (k > 0 && time <= (keys[k - 1] as SoundEmitterKey).time)) {
        throw new RangeError(`emitters[${index}][${k}] needs a time >= 0 after the previous key and a position of 3 finite numbers.`);
      }
      return { time, position: [...position] as SoundVector };
    });
  });
}

function checkNotes(value: unknown): SoundNote[] {
  if (!Array.isArray(value) || value.length > MAX_SOUND_NOTES) throw new RangeError(`notes must be an array of at most ${MAX_SOUND_NOTES} notes.`);
  const notes = value.map((item, index): SoundNote => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) throw new TypeError(`notes[${index}] must be an object.`);
    const { time, duration, midi, velocity = 1, position } = item as Record<string, unknown>;
    if (typeof time !== 'number' || !Number.isFinite(time) || time < 0
      || typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0 || time + duration > MAX_SOUND_SECONDS
      || typeof midi !== 'number' || !Number.isFinite(midi) || midi < 0 || midi > 127
      || typeof velocity !== 'number' || !Number.isFinite(velocity) || velocity < 0 || velocity > 1) {
      throw new RangeError(`notes[${index}] needs time >= 0, duration > 0 (ending by ${MAX_SOUND_SECONDS} s), midi 0 to 127 and velocity 0 to 1.`);
    }
    if (position !== undefined && !isVector(position)) throw new RangeError(`notes[${index}].position must be 3 finite numbers.`);
    return { time, duration, midi, velocity, ...(position === undefined ? {} : { position: [...position] as SoundVector }) };
  });
  return notes.sort((a, b) => a.time - b.time || a.midi - b.midi);
}

/** Checks one property; the result is the stored (normalized) value. */
export function validateSoundShaderProperty<K extends SoundShaderProperty>(name: K, value: unknown): SoundShaderInput[K] {
  switch (name) {
    case 'code': return checkSoundCode(value) as SoundShaderInput[K];
    case 'notes': return checkNotes(value) as unknown as SoundShaderInput[K];
    case 'duration':
      if (value === undefined || value === null) return undefined as SoundShaderInput[K];
      if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > MAX_SOUND_SECONDS) {
        throw new RangeError(`duration must be a number of seconds in (0, ${MAX_SOUND_SECONDS}], or null for a sound without end.`);
      }
      return value as SoundShaderInput[K];
    case 'sampleRate':
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 8000 || value > 96_000) {
        throw new RangeError('sampleRate must be an integer from 8000 to 96000.');
      }
      return value as SoundShaderInput[K];
    case 'reverb':
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) throw new RangeError('reverb must be a number from 0 to 1.');
      return value as SoundShaderInput[K];
    case 'emitters':
      return checkEmitters(value) as unknown as SoundShaderInput[K];
    case 'speedOfSound':
      if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 1e9) {
        throw new RangeError('speedOfSound must be a positive number of scene units per second.');
      }
      return value as SoundShaderInput[K];
    case 'elevation':
      if (typeof value !== 'boolean') throw new TypeError('elevation must be a boolean.');
      return value as SoundShaderInput[K];
    case 'tail':
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 30) throw new RangeError('tail must be a number of seconds from 0 to 30.');
      return value as SoundShaderInput[K];
    case 'impacts':
      return validateSoundImpacts(value) as unknown as SoundShaderInput[K];
    case 'room': {
      if (value === undefined || value === null || value === false) return undefined as SoundShaderInput[K];
      if (value === true) return {} as SoundShaderInput[K];
      if (typeof value !== 'object' || Array.isArray(value)) throw new TypeError('room must be true, false or { source, listener, rays }.');
      const { source, listener, rays, ...rest } = value as Record<string, unknown>;
      const extra = Object.keys(rest)[0];
      if (extra) throw new TypeError(`room has no setting '${extra}' (source, listener, rays).`);
      if (source !== undefined && !isVector(source)) throw new RangeError('room.source must be 3 finite numbers.');
      if (listener !== undefined && !isVector(listener)) throw new RangeError('room.listener must be 3 finite numbers.');
      if (rays !== undefined && (typeof rays !== 'number' || !Number.isInteger(rays) || rays < 100 || rays > MAX_ROOM_RAYS)) {
        throw new RangeError(`room.rays must be an integer from 100 to ${MAX_ROOM_RAYS}.`);
      }
      return {
        ...(source === undefined ? {} : { source: [...source] as SoundVector }),
        ...(listener === undefined ? {} : { listener: [...listener] as SoundVector }), ...(rays === undefined ? {} : { rays }),
      } as SoundShaderInput[K];
    }
    default:
      throw new TypeError(`SoundShader has no property '${String(name)}'.`);
  }
}

export function validateSoundShader(input: SoundShaderInput): SoundShaderDefinition {
  if (input.code === undefined) throw new TypeError('SoundShader needs code declaring fn mainSound(samp: i32, time: f32) -> vec2f.');
  const duration = validateSoundShaderProperty('duration', input.duration);
  const emitters = validateSoundShaderProperty('emitters', input.emitters ?? [])!;
  const speedOfSound = validateSoundShaderProperty('speedOfSound', input.speedOfSound ?? SOUND_SHADER_DEFAULTS.speedOfSound)!;
  const tail = validateSoundShaderProperty('tail', input.tail ?? SOUND_SHADER_DEFAULTS.tail)!;
  const impacts = validateSoundImpacts(input.impacts ?? []);
  const room = validateSoundShaderProperty('room', input.room) as SoundRoom | undefined;
  return {
    code: validateSoundShaderProperty('code', input.code)!,
    sampleRate: validateSoundShaderProperty('sampleRate', input.sampleRate ?? SOUND_SHADER_DEFAULTS.sampleRate)!,
    ...(duration === undefined ? {} : { duration }),
    notes: checkNotes(input.notes ?? []),
    reverb: validateSoundShaderProperty('reverb', input.reverb ?? SOUND_SHADER_DEFAULTS.reverb)!,
    // Defaults stay implicit: a sound without spatial settings keeps its identity (caches, saved scenes).
    ...(emitters.length ? { emitters } : {}),
    ...(speedOfSound === SOUND_SHADER_DEFAULTS.speedOfSound ? {} : { speedOfSound }),
    ...(validateSoundShaderProperty('elevation', input.elevation ?? false) ? { elevation: true } : {}),
    ...(tail === SOUND_SHADER_DEFAULTS.tail ? {} : { tail }),
    ...(impacts.length ? { impacts } : {}),
    ...(room ? { room } : {}),
  };
}

/** Seconds the reverberation rings after the shader's samples: the traced room, else the synthetic one. */
function reverbSeconds(sound: SoundShaderDefinition): number {
  return sound.room ? SOUND_ROOM_SECONDS : sound.reverb > 0 ? REVERB_SECONDS : 0;
}

/** Whether the sound places notes or emitters in the scene (their arrival delays lengthen it). */
export function isSpatialSound(sound: SoundShaderDefinition): boolean {
  return !!sound.emitters?.length || !!sound.impacts?.length || sound.notes.some(note => note.position);
}

/** End of the sound in seconds (with the reverberation tail), or undefined for a sound without end. */
export function soundShaderEnd(sound: SoundShaderDefinition): number | undefined {
  if (sound.duration !== undefined) return sound.duration;
  if (!sound.notes.length) return undefined;
  const last = Math.max(...sound.notes.map(note => note.time + note.duration));
  const stages = soundStages(sound.code);
  const ring = Math.max(NOTE_TAIL_SECONDS, stages.voice || stages.effects ? soundVoiceTail(sound) : 0);
  return Math.min(MAX_SOUND_SECONDS, last + ring + reverbSeconds(sound) + (isSpatialSound(sound) ? MAX_SOUND_DELAY : 0));
}

/** Engine declarations appended to the user code (so compiler line numbers stay the user's). */
export const SOUND_LIBRARY_WGSL = /* wgsl */ `
struct MxSoundParams { start: i32, count: u32, rate: f32, noteCount: u32, longest: f32, voiceCount: u32, tail: f32, pad: f32 }
@group(0) @binding(0) var<uniform> mxSound: MxSoundParams;
@group(0) @binding(1) var<storage, read_write> mxSoundOut: array<vec2f>;
@group(0) @binding(2) var<storage, read> mxSoundNotes: array<vec4f>;
// Spatial data (SoundSpace): header (emitters, notes, speed of sound, first note position), options
// (elevation cues, impacts, first impact, first material), impacts (seconds an impact sounds), emitter
// directory (first key, key count), keys (time, position), note positions (xyz, 1 when placed),
// impacts ((time, position), (amplitude, material, random, 0)), materials ((modes, noise), modes
// (frequency, decay, gain)) of 9 vec4 each.
@group(0) @binding(3) var<storage, read> mxSoundSpace: array<vec4f>;
// Listener track (SoundListener): header (frames, frames per second), then eye, right and forward per frame.
@group(0) @binding(4) var<storage, read> mxSoundListener: array<vec4f>;
// Stateful sound: voice memories (one per lane), then the effects memory; voice lanes (one block each);
// voices of the block (note, lane, first sample to run, 1 to clear the memory first).
@group(0) @binding(5) var<storage, read_write> mxSoundState: array<f32>;
@group(0) @binding(6) var<storage, read_write> mxSoundLanes: array<vec2f>;
@group(0) @binding(7) var<storage, read> mxSoundVoices: array<vec4i>;
const mxSoundVoiceMemory = ${SOUND_VOICE_MEMORY}u;
const mxSoundBusMemory = ${SOUND_BUS_MEMORY}u;
const mxSoundBlock = ${SOUND_STATE_BLOCK}u;
const mxSoundMaxVoices = ${MAX_SOUND_VOICES}u;
var<private> mxSoundStateBase: u32;
var<private> mxSoundStateSize: u32 = 1u;

const SINE = 0;
const TRIANGLE = 1;
const SQUARE = 2;
const PIANO = 3;
const ORGAN = 4;
const SAX = 5;
const mxSoundTau = 6.283185307;
const mxSoundPianoPartials = array<f32, 12>(1.0, 0.55, 0.32, 0.22, 0.14, 0.1, 0.07, 0.05, 0.035, 0.025, 0.018, 0.012);
const mxSoundOrganPartials = array<f32, 8>(1.0, 0.62, 0.34, 0.42, 0.12, 0.2, 0.0, 0.16);
// Outer-ear echoes (Brown & Duda 1998): gains, delay amplitudes and offsets (samples at 44.1 kHz), elevation scale.
const mxSoundPinnaGain = array<f32, 5>(0.5, -1.0, 0.5, -0.25, 0.25);
const mxSoundPinnaA = array<f32, 5>(1.0, 5.0, 5.0, 5.0, 5.0);
const mxSoundPinnaB = array<f32, 5>(2.0, 4.0, 7.0, 11.0, 13.0);
const mxSoundPinnaD = array<f32, 5>(1.0, 0.5, 0.5, 0.5, 0.5);
const mxSoundSaxPartials = array<f32, 15>(1.0, 0.9, 0.62, 0.55, 0.42, 0.33, 0.27, 0.2, 0.16, 0.12, 0.09, 0.07, 0.05, 0.04, 0.03);

fn sampleRate() -> f32 { return mxSound.rate; }
fn noteCount() -> u32 { return mxSound.noteCount; }
// Note i, by start: (start in seconds, length in seconds, MIDI pitch, velocity 0 to 1).
fn noteAt(i: u32) -> vec4f { return mxSoundNotes[min(i, arrayLength(&mxSoundNotes) - 1u)]; }
// First note starting at t or later.
fn firstNoteFrom(t: f32) -> u32 {
  var lo = 0u;
  var hi = mxSound.noteCount;
  loop {
    if (lo >= hi) { break; }
    let mid = (lo + hi) / 2u;
    if (mxSoundNotes[mid].x < t) { lo = mid + 1u; } else { hi = mid; }
  }
  return lo;
}
// First note that may still sound at t with the library instruments (they die away 0.5 s after the end).
fn firstActiveNote(t: f32) -> u32 { return firstNoteFrom(t - mxSound.longest - ${NOTE_TAIL_SECONDS.toFixed(1)}); }
fn midiHz(midi: f32) -> f32 { return 440.0 * exp2((midi - 69.0) / 12.0); }
// Reproducible white noise in [-1, 1] for a sample index (PCG hash).
fn noiseAt(samp: i32) -> f32 {
  var h = u32(samp) * 747796405u + 2891336453u;
  h = ((h >> ((h >> 28u) + 4u)) ^ h) * 277803737u;
  h = (h >> 22u) ^ h;
  return f32(h) / 2147483647.5 - 1.0;
}
// Phases in cycles stay small (fract) so sin() keeps its precision on long notes.
fn mxSoundSin(cycles: f32) -> f32 { return sin(mxSoundTau * fract(cycles)); }

fn mxSoundBasic(kind: i32, x: f32, len: f32, f: f32, v: f32, nyquist: f32) -> f32 {
  let attack = min(0.012, len * 0.25);
  let release = min(0.045, len * 0.5);
  let env = 0.28 * v * clamp(x / attack, 0.0, 1.0) * clamp((len - x) / release, 0.0, 1.0);
  if (env <= 0.0) { return 0.0; }
  let base = fract(f * x);
  if (kind == SINE) { return env * mxSoundSin(base); }
  // Band-limited triangle (odd harmonics, 1/k², alternating) or square (odd harmonics, 1/k).
  var s = 0.0;
  for (var k = 1; k <= 63; k += 2) {
    let n = f32(k);
    if (n * f > nyquist) { break; }
    if (kind == TRIANGLE) { s += select(1.0, -1.0, (k / 2) % 2 == 1) * mxSoundSin(n * base) / (n * n) * 0.8106; }
    else { s += mxSoundSin(n * base) / n * 1.2732; }
  }
  return env * s;
}

// Struck string: slightly stretched partials, fast attack, decay by pitch, darker as it rings,
// damped at the written end.
fn mxSoundPiano(x: f32, len: f32, f: f32, midi: f32, v: f32, nyquist: f32) -> f32 {
  let decay = clamp(1.1 * exp2(-(midi - 60.0) / 18.0), 0.35, 2.5);
  var env = 0.32 * v * clamp(x / 0.004, 0.0, 1.0);
  if (x > len) { env *= exp(-(x - len) / 0.06); }
  var s = 0.0;
  for (var k = 0; k < 12; k++) {
    let n = f32(k + 1);
    let fk = f * n * sqrt(1.0 + 0.0004 * n * n);
    if (fk > nyquist) { break; }
    s += mxSoundPianoPartials[k] * exp(-x * (1.0 + 0.6 * (n - 1.0)) / decay) * mxSoundSin(fk * x);
  }
  return env * s * 0.62;
}

// Pipe organ principal chorus (8', 4', 2 2/3', 2', 1 3/5', 1'): the upper partials speak first
// (chiff), a slightly sharp second rank breathes, the pipe sustains then stops.
fn mxSoundOrgan(x: f32, len: f32, f: f32, v: f32, nyquist: f32) -> f32 {
  let attack = min(0.035, len * 0.25);
  var env = 0.28 * v * smoothstep(0.0, attack, x);
  if (x > len) { env *= exp(-(x - len) / 0.08); }
  let base = fract(f * x);
  let celeste = fract(f * 1.0015 * x);
  var s = 0.0;
  for (var k = 0; k < 8; k++) {
    let n = f32(k + 1);
    if (f * n > nyquist) { break; }
    let chiff = 1.0 + 0.8 * (n - 1.0) / 7.0 * exp(-x / 0.03);
    s += mxSoundOrganPartials[k] * chiff * (mxSoundSin(n * base) + 0.35 * mxSoundSin(n * celeste));
  }
  return env * s * 0.4;
}

// Blown conical reed: the pitch scoops up into the note, the tone opens with the breath, a vibrato
// grows on held notes, breath noise under the tone.
fn mxSoundSax(x: f32, len: f32, f: f32, v: f32, samp: i32, nyquist: f32) -> f32 {
  let attack = min(0.045, len * 0.3);
  var env = 0.3 * v * smoothstep(0.0, attack, x) * mix(1.0, 0.82, 1.0 - exp(-max(x - attack, 0.0) / 0.12));
  if (x > len) { env *= exp(-(x - len) / 0.035); }
  var cycles = f * (x - 0.03 * 0.018 * (1.0 - exp(-x / 0.018)));
  let depth = 0.006 * clamp((x - 0.18) / 0.42, 0.0, 1.0) * select(0.0, 1.0, len > 0.3);
  cycles += f * depth * (1.0 - cos(mxSoundTau * 5.2 * x)) / (mxSoundTau * 5.2);
  let base = fract(cycles);
  let opening = select(mix(2.0, 5.0 + 5.0 * v, x / attack), mix(3.0 + 4.0 * v, 5.0 + 5.0 * v, exp(-(x - attack) / 0.15)), x > attack);
  let cutoff = f * opening;
  var s = 0.0;
  for (var k = 0; k < 15; k++) {
    let n = f32(k + 1);
    if (f * n > nyquist) { break; }
    let r = f * n / cutoff;
    s += mxSoundSaxPartials[k] / sqrt(1.0 + r * r * r * r) * mxSoundSin(n * base);
  }
  s += noiseAt(samp) * (0.25 * exp(-x / 0.04) + 0.04);
  return env * s * 0.5;
}

// One note of a library instrument (SINE, TRIANGLE, SQUARE, PIANO, ORGAN, SAX) at sample samp.
fn instrumentVoice(instrument: i32, note: vec4f, samp: i32) -> f32 {
  let x = f32(samp - i32(round(note.x * mxSound.rate))) / mxSound.rate;
  if (x < 0.0 || x > note.y + ${NOTE_TAIL_SECONDS.toFixed(1)}) { return 0.0; }
  let f = midiHz(note.z);
  let nyquist = 0.45 * mxSound.rate;
  switch instrument {
    case 3: { return mxSoundPiano(x, note.y, f, note.z, note.w, nyquist); }
    case 4: { return mxSoundOrgan(x, note.y, f, note.w, nyquist); }
    case 5: { return mxSoundSax(x, note.y, f, note.w, samp, nyquist); }
    default: { return mxSoundBasic(instrument, x, note.y, f, note.w, nyquist); }
  }
}

// Every score note played by a library instrument at sample samp.
fn scoreInstrument(instrument: i32, samp: i32) -> f32 {
  let t = f32(samp) / mxSound.rate;
  var i = firstActiveNote(t);
  var s = 0.0;
  for (var k = 0; k < 1024; k++) {
    if (i >= mxSound.noteCount) { break; }
    let note = mxSoundNotes[i];
    if (note.x > t) { break; }
    s += instrumentVoice(instrument, note, samp);
    i++;
  }
  return s;
}

// Listener at time: eye (k = 0), right (1) or forward (2), linear between the frames of its track.
fn mxSoundListen(time: f32, k: u32) -> vec3f {
  let head = mxSoundListener[0];
  let last = max(u32(head.x), 1u) - 1u;
  let x = clamp(time * head.y, 0.0, f32(last));
  let i = min(u32(x), last);
  let j = min(i + 1u, last);
  return mix(mxSoundListener[1u + 3u * i + k].xyz, mxSoundListener[1u + 3u * j + k].xyz, x - f32(i));
}
fn listenerPosition(time: f32) -> vec3f { return mxSoundListen(time, 0u); }
fn emitterCount() -> u32 { return u32(mxSoundSpace[0].x); }
// Position of emitter i (sound.emitters) at time, linear between its keys.
fn emitterPosition(i: u32, time: f32) -> vec3f {
  if (i >= emitterCount()) { return vec3f(0.0); }
  let entry = mxSoundSpace[3u + i];
  let first = u32(entry.x);
  let count = u32(entry.y);
  var lo = 0u;
  var hi = count;
  loop {
    if (lo >= hi) { break; }
    let mid = (lo + hi) / 2u;
    if (mxSoundSpace[first + mid].x <= time) { lo = mid + 1u; } else { hi = mid; }
  }
  let a = mxSoundSpace[first + max(lo, 1u) - 1u];
  let b = mxSoundSpace[first + min(lo, count - 1u)];
  return mix(a.yzw, b.yzw, clamp((time - a.x) / max(b.x - a.x, 1e-6), 0.0, 1.0));
}
// Position of note i (xyz) and 1 when the note has one, else 0.
fn notePosition(i: u32) -> vec4f {
  if (i >= mxSound.noteCount) { return vec4f(0.0); }
  return mxSoundSpace[u32(mxSoundSpace[0].w) + i];
}
// A sound emitted at position and heard at time: ear gains (x: left, y: right) and arrival delays in
// seconds (z, w). Gains fall as 1 / distance beyond 1 unit, the far ear is shadowed and sources
// behind are a little duller; delays are distance / speed of sound (capped at 1 s) plus the
// interaural time difference of a 8.75 cm head (Woodworth). A delay that changes gives the Doppler shift.
fn spatial(position: vec3f, time: f32) -> vec4f {
  let offset = position - mxSoundListen(time, 0u);
  let d = length(offset);
  let forward = mxSoundListen(time, 2u);
  let dir = select(forward, offset / d, d > 1e-4);
  let side = clamp(dot(dir, mxSoundListen(time, 1u)), -1.0, 1.0);
  let itd = 0.0875 / 343.0 * (asin(side) + side);
  let delay = min(d / mxSoundSpace[0].z, 1.0);
  let gain = (0.85 + 0.15 * smoothstep(-1.0, 0.0, dot(dir, forward))) / max(d, 1.0);
  return vec4f(gain * sqrt(1.0 - 0.8 * side), gain * sqrt(1.0 + 0.8 * side), max(delay + 0.5 * itd, 0.0), max(delay - 0.5 * itd, 0.0));
}
// Direction of a sound emitted at position and heard at time, in the listener's frame: azimuth
// (x, radians from the front, positive to the right, -π to π) and elevation (y, positive above).
fn spatialDirection(position: vec3f, time: f32) -> vec2f {
  let forward = mxSoundListen(time, 2u);
  let right = mxSoundListen(time, 1u);
  let offset = position - mxSoundListen(time, 0u);
  let d = length(offset);
  let dir = select(forward, offset / d, d > 1e-4);
  return vec2f(atan2(dot(dir, right), dot(dir, forward)), asin(clamp(dot(dir, cross(right, forward)), -1.0, 1.0)));
}
// Echoes heard per ear: 1 (the direct sound), or 7 with sound.elevation.
fn spatialEchoCount() -> u32 { return select(1u, 7u, mxSoundSpace[1].x > 0.5); }
// Echo n of a sound coming from direction (spatialDirection): extra delay in seconds (x) and gain (y).
// Echo 0 is the direct sound. With sound.elevation, echoes 1 to 5 are the reflections of the outer
// ear and 6 the shoulder's (Brown & Duda structural model, 1998): their delays move with the
// elevation and the azimuth, carving the spectral notches that tell above from below and front from back.
fn spatialEcho(direction: vec2f, n: u32) -> vec2f {
  if (n == 0u) { return vec2f(0.0, 1.0); }
  if (n >= spatialEchoCount()) { return vec2f(0.0); }
  if (n <= 5u) {
    let k = n - 1u;
    // Delay in samples at 44.1 kHz: A cos(θ / 2) sin(D (90° - φ)) + B.
    let samples = mxSoundPinnaA[k] * cos(0.5 * direction.x) * sin(mxSoundPinnaD[k] * (1.5707963 - direction.y)) + mxSoundPinnaB[k];
    return vec2f(samples / 44100.0, mxSoundPinnaGain[k]);
  }
  // Shoulder: 1.2 ms (180° - θ) / 180° (1 - 0.00004 ((φ - 80°) 180° / (180° + θ))²), none from below.
  let theta = degrees(abs(direction.x));
  let ratio = (degrees(direction.y) - 80.0) * 180.0 / (180.0 + theta);
  let ms = 1.2 * (180.0 - theta) / 180.0 * (1.0 - 0.00004 * ratio * ratio);
  return vec2f(max(ms, 0.0) * 0.001, 0.25 * smoothstep(-0.6, -0.2, direction.y) * smoothstep(0.05, 0.2, ms));
}
// Where emitter i was when the sound heard at time left it: the delay is solved by fixed-point steps
// (exact Doppler shift for a moving source slower than sound).
fn emitterSource(i: u32, time: f32) -> vec3f {
  let eye = mxSoundListen(time, 0u);
  var delay = 0.0;
  for (var k = 0; k < 4; k++) { delay = min(distance(emitterPosition(i, time - delay), eye) / mxSoundSpace[0].z, 1.0); }
  return emitterPosition(i, time - delay);
}
// Ears of emitter i heard at time (spatial() from emitterSource()).
fn emitterSpatial(i: u32, time: f32) -> vec4f { return spatial(emitterSource(i, time), time); }
// A library note heard through ears s (spatial()) and echoes from direction (spatialEcho): each ear
// plays each echo delayed, between two samples.
fn mxSoundEars(instrument: i32, note: vec4f, s: vec4f, direction: vec2f, echoes: u32, samp: i32) -> vec2f {
  var out = vec2f(0.0);
  // One voice call site (drivers inline every call): k = 4 × echo + 2 × ear + neighbour sample.
  for (var k = 0u; k < 4u * echoes; k++) {
    let echo = spatialEcho(direction, k / 4u);
    let ear = (k / 2u) % 2u;
    let delayed = f32(samp) - (s[2u + ear] + echo.x) * mxSound.rate;
    let base = floor(delayed);
    let w = select(1.0 - (delayed - base), delayed - base, k % 2u == 1u) * echo.y;
    if (w != 0.0) { out[ear] += s[ear] * w * instrumentVoice(instrument, note, i32(base) + i32(k % 2u)); }
  }
  return out;
}
// One note of a library instrument at sample samp, heard from position.
fn spatialVoice(instrument: i32, note: vec4f, position: vec3f, samp: i32) -> vec2f {
  let t = f32(samp) / mxSound.rate;
  return mxSoundEars(instrument, note, spatial(position, t), spatialDirection(position, t), spatialEchoCount(), samp);
}
// Every score note at sample samp: notes with a position are heard from it, the others in the middle.
fn spatialScore(instrument: i32, samp: i32) -> vec2f {
  let t = f32(samp) / mxSound.rate;
  var i = firstNoteFrom(t - mxSound.longest - ${(NOTE_TAIL_SECONDS + MAX_SOUND_DELAY).toFixed(1)});
  var out = vec2f(0.0);
  for (var k = 0; k < 1024; k++) {
    if (i >= mxSound.noteCount) { break; }
    let note = mxSoundNotes[i];
    if (note.x > t) { break; }
    let place = notePosition(i);
    let placed = place.w > 0.0;
    out += mxSoundEars(instrument, note, select(vec4f(1.0, 1.0, 0.0, 0.0), spatial(place.xyz, t), placed),
      spatialDirection(place.xyz, t), select(1u, spatialEchoCount(), placed), samp);
    i++;
  }
  return out;
}

fn impactCount() -> u32 { return u32(mxSoundSpace[1].y); }
// Impact i, by time: (time in seconds, amplitude 0 to 1, material, random 0 to 1).
fn impactAt(i: u32) -> vec4f {
  let at = u32(mxSoundSpace[1].z) + 2u * min(i, max(impactCount(), 1u) - 1u);
  let b = mxSoundSpace[at + 1u];
  return vec4f(mxSoundSpace[at].x, b.x, b.y, b.z);
}
fn impactPosition(i: u32) -> vec3f { return mxSoundSpace[u32(mxSoundSpace[1].z) + 2u * min(i, max(impactCount(), 1u) - 1u)].yzw; }
// Impact i heard x seconds after it struck (0 before): its material's modes, each fading in its own
// time and slightly detuned per hit, the higher ones duller for softer hits, over a short contact noise.
fn impactSound(i: u32, x: f32) -> f32 {
  if (x < 0.0 || i >= impactCount()) { return 0.0; }
  let hit = impactAt(i);
  let at = u32(mxSoundSpace[1].w) + 9u * u32(hit.z);
  let head = mxSoundSpace[at];
  let count = u32(head.x);
  var s = 0.0;
  for (var k = 0u; k < count; k++) {
    let mode = mxSoundSpace[at + 1u + k];
    let detune = 1.0 + 0.03 * (fract(hit.w * 7.13 + f32(k) * 0.618) - 0.5);
    let bright = mix(1.0, sqrt(hit.y), f32(k) / max(f32(count) - 1.0, 1.0));
    s += mode.z * bright * exp(-x / mode.y) * mxSoundSin(mode.x * detune * x + hit.w);
  }
  s += head.y * exp(-x / 0.003) * noiseAt(i32(x * mxSound.rate) + i32(hit.w * 1048576.0));
  return 0.3 * hit.y * s * smoothstep(0.0, 0.0005, x);
}
// Every impact sounding at sample samp, each heard from where it struck (spatial(), echoes of
// spatialEcho with sound.elevation).
fn impactScore(samp: i32) -> vec2f {
  let t = f32(samp) / mxSound.rate;
  let count = impactCount();
  var lo = 0u;
  var hi = count;
  let earliest = t - mxSoundSpace[2].x - ${MAX_SOUND_DELAY.toFixed(1)};
  loop {
    if (lo >= hi) { break; }
    let mid = (lo + hi) / 2u;
    if (impactAt(mid).x < earliest) { lo = mid + 1u; } else { hi = mid; }
  }
  var out = vec2f(0.0);
  for (var i = lo; i < min(count, lo + 4096u); i++) {
    let struck = impactAt(i).x;
    if (struck > t) { break; }
    let place = impactPosition(i);
    let ears = spatial(place, t);
    let direction = spatialDirection(place, t);
    // One impactSound call site: k = 2 × echo + ear.
    for (var k = 0u; k < 2u * spatialEchoCount(); k++) {
      let echo = spatialEcho(direction, k / 2u);
      out[k % 2u] += ears[k % 2u] * echo.y * impactSound(i, t - struck - ears[2u + k % 2u] - echo.x);
    }
  }
  return out;
}

// State memory of the running voice (stateSize() floats, zero when its note starts) or of the
// effects (kept from time 0). Only voice() and effects() may use it: mainSound runs every sample at once.
fn stateSize() -> u32 { return mxSoundStateSize; }
fn stateLoad(i: u32) -> f32 { return mxSoundState[mxSoundStateBase + min(i, mxSoundStateSize - 1u)]; }
fn stateStore(i: u32, value: f32) { mxSoundState[mxSoundStateBase + min(i, mxSoundStateSize - 1u)] = value; }

// Plucked string (Karplus-Strong) for voice(): a burst of noise circulates in a delay line one period
// long, averaged at each pass and tuned by an all-pass; it fades in decay seconds (60 dB), then within
// 70 ms after its note. State [base, base + rate / f + 4).
fn pluck(note: vec4f, n: i32, base: u32, decay: f32) -> f32 {
  let period = mxSound.rate / midiHz(note.z);
  let length = u32(clamp(floor(period - 0.5), 2.0, f32(mxSoundStateSize - base - 4u)));
  let c = (1.0 - (period - 0.5 - f32(length))) / (1.0 + (period - 0.5 - f32(length)));
  let ring = base + 3u + u32(n) % length;
  if (u32(n) < length) {
    let y = note.w * noiseAt(n * 7919 + i32(note.z * 131.0) + i32(note.x * 1000.0));
    stateStore(ring, y);
    return 0.3 * y;
  }
  let x = f32(n) / mxSound.rate;
  let fade = select(decay, 0.07, x > note.y);
  let old = stateLoad(ring);
  let average = 0.5 * (old + stateLoad(base));
  stateStore(base, old);
  let tuned = c * average + stateLoad(base + 1u) - c * stateLoad(base + 2u);
  stateStore(base + 1u, average);
  stateStore(base + 2u, tuned);
  let y = tuned * exp2(-9.965784 * period / (max(fade, 1e-3) * mxSound.rate));
  stateStore(ring, y);
  return 0.3 * y;
}

// Clarinet-like reed (waveguide, after STK) for voice(): a bore delay line half a period long, a reed
// reflection table driven by the breath (attack, vibrato on held notes, breath noise) and a low-pass
// at the bell; the breath stops at the end of the note. State [base, base + rate / (2 f)).
fn reed(note: vec4f, n: i32, base: u32) -> f32 {
  let length = u32(clamp(round(mxSound.rate / midiHz(note.z) * 0.5 - 1.5), 2.0, f32(mxSoundStateSize - base - 2u)));
  let x = f32(n) / mxSound.rate;
  var breath = (0.55 + 0.25 * note.w) * clamp(x / 0.02, 0.0, 1.0) * clamp(1.0 + (note.y - x) / 0.05, 0.0, 1.0);
  breath *= 1.0 + 0.04 * sin(mxSoundTau * fract(5.0 * x)) * smoothstep(0.2, 0.6, x);
  breath += breath * 0.08 * noiseAt(n + i32(note.z * 977.0));
  let ring = base + 1u + u32(n) % length;
  let bore = stateLoad(ring);
  let filtered = 0.5 * (bore + stateLoad(base));
  stateStore(base, bore);
  let pressure = -0.95 * filtered - breath;
  stateStore(ring, breath + pressure * clamp(0.7 - 0.3 * pressure, -1.0, 1.0));
  return 0.5 * bore;
}

// Resonant state-variable filter (Simper, trapezoidal): low-pass (x), band-pass (y) and high-pass (z)
// of input at cutoff Hz with resonance q (0.5: soft, 10: ringing). State [base, base + 2).
fn svf(base: u32, input: f32, cutoff: f32, q: f32) -> vec3f {
  let g = tan(3.14159265 * clamp(cutoff, 10.0, 0.45 * mxSound.rate) / mxSound.rate);
  let k = 1.0 / max(q, 0.05);
  let a1 = 1.0 / (1.0 + g * (g + k));
  let ic1 = stateLoad(base);
  let ic2 = stateLoad(base + 1u);
  let v1 = a1 * ic1 + g * a1 * (input - ic2);
  let v2 = ic2 + g * v1;
  stateStore(base, 2.0 * v1 - ic1);
  stateStore(base + 1u, 2.0 * v2 - ic2);
  return vec3f(v2, v1, input - k * v1 - v2);
}

// Stereo delay line of size samples: the sound of lag samples ago (between two samples); then write the new one.
fn mxSoundDelay(base: u32, size: u32, lag: f32) -> vec2f {
  let w = u32(stateLoad(base)) % size;
  let r = f32(w + size) - clamp(lag, 1.0, f32(size - 1u));
  let r0 = u32(floor(r)) % size;
  let r1 = (r0 + 1u) % size;
  let a = vec2f(stateLoad(base + 1u + 2u * r0), stateLoad(base + 2u + 2u * r0));
  let b = vec2f(stateLoad(base + 1u + 2u * r1), stateLoad(base + 2u + 2u * r1));
  return mix(a, b, fract(r));
}
fn mxSoundDelayWrite(base: u32, size: u32, value: vec2f) {
  let w = u32(stateLoad(base)) % size;
  stateStore(base + 1u + 2u * w, value.x);
  stateStore(base + 2u + 2u * w, value.y);
  stateStore(base, f32((w + 1u) % size));
}

// Feedback echo: input plus wet × the sound of seconds ago, fed back with feedback (< 1).
// State [base, base + 1 + 2 size), seconds below size / rate.
fn echo(base: u32, size: u32, input: vec2f, seconds: f32, feedback: f32, wet: f32) -> vec2f {
  let delayed = mxSoundDelay(base, size, seconds * mxSound.rate);
  mxSoundDelayWrite(base, size, input + feedback * delayed);
  return input + wet * delayed;
}

// Chorus: the left and right channels read the recent sound 7 to 7 + depth ms ago, swinging at rate Hz
// in opposite phases (time: the current time). State [base, base + 1 + 2 size), size above (0.007 + depth / 1000) × rate.
fn chorus(base: u32, size: u32, input: vec2f, time: f32, rate: f32, depth: f32, wet: f32) -> vec2f {
  let swing = 0.5 + 0.5 * sin(mxSoundTau * fract(rate * time) + vec2f(0.0, 3.14159265));
  let lag = (0.007 + 0.001 * depth * swing) * mxSound.rate;
  let left = mxSoundDelay(base, size, lag.x).x;
  let right = mxSoundDelay(base, size, lag.y).y;
  mxSoundDelayWrite(base, size, input);
  return input + wet * (vec2f(left, right) - input);
}

// Compressor: above threshold dB, the level rises ratio times more slowly; the envelope follows the
// peaks with attack and release in seconds. State [base, base + 1).
fn compress(base: u32, input: vec2f, threshold: f32, ratio: f32, attack: f32, release: f32) -> vec2f {
  let peak = max(abs(input.x), abs(input.y));
  var envelope = stateLoad(base);
  envelope = peak + exp(-1.0 / (max(select(release, attack, peak > envelope), 1e-4) * mxSound.rate)) * (envelope - peak);
  stateStore(base, envelope);
  let over = max(6.0206 * log2(max(envelope, 1e-6)) - threshold, 0.0);
  return input * exp2(-over * (1.0 - 1.0 / max(ratio, 1.0)) / 6.0206);
}

@compute @workgroup_size(64)
fn mxSoundMain(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= mxSound.count) { return; }
  let samp = mxSound.start + i32(id.x);
  mxSoundOut[id.x] = mainSound(samp, f32(samp) / mxSound.rate);
}
`;

/** Entry points of stateful sounds: one thread per sounding note, the sum of their lanes, and the effects. */
const SOUND_VOICES_WGSL = /* wgsl */ `
@compute @workgroup_size(64)
fn mxSoundVoicesMain(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= mxSound.voiceCount) { return; }
  let entry = mxSoundVoices[id.x];
  let index = u32(entry.x);
  let lane = u32(entry.y);
  mxSoundStateBase = lane * mxSoundVoiceMemory;
  mxSoundStateSize = mxSoundVoiceMemory;
  if (entry.w != 0) {
    for (var j = 0u; j < mxSoundVoiceMemory; j++) { mxSoundState[mxSoundStateBase + j] = 0.0; }
  }
  let note = mxSoundNotes[index];
  let onset = i32(round(note.x * mxSound.rate));
  let end = onset + i32(round((note.y + mxSound.tail) * mxSound.rate));
  let stop = mxSound.start + i32(mxSound.count);
  // Sample after sample: from the block start, or from the note start when it is replayed.
  for (var s = entry.z; s < stop; s++) {
    var out = vec2f(0.0);
    if (s >= onset && s < end) { out = voice(note, index, s - onset); }
    if (s >= mxSound.start) { mxSoundLanes[lane * mxSoundBlock + u32(s - mxSound.start)] = out; }
  }
}

@compute @workgroup_size(64)
fn mxSoundGather(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= mxSound.count) { return; }
  var sum = mxSoundOut[id.x];
  for (var k = 0u; k < mxSound.voiceCount; k++) { sum += mxSoundLanes[u32(mxSoundVoices[k].y) * mxSoundBlock + id.x]; }
  mxSoundOut[id.x] = sum;
}
`;
const SOUND_EFFECTS_WGSL = /* wgsl */ `
@compute @workgroup_size(1)
fn mxSoundBusMain() {
  mxSoundStateBase = mxSoundMaxVoices * mxSoundVoiceMemory;
  mxSoundStateSize = mxSoundBusMemory;
  for (var i = 0u; i < mxSound.count; i++) {
    let samp = mxSound.start + i32(i);
    mxSoundOut[i] = effects(mxSoundOut[i], samp, f32(samp) / mxSound.rate);
  }
}
`;

export function soundShaderWgsl(code: string): string {
  const stages = soundStages(code);
  // The engine library follows the user code, so compiler line numbers stay the user's.
  return [
    code,
    stages.main ? '' : 'fn mainSound(samp: i32, time: f32) -> vec2f { return vec2f(0.0); }',
    SOUND_LIBRARY_WGSL,
    stages.voice ? SOUND_VOICES_WGSL : '',
    stages.effects ? SOUND_EFFECTS_WGSL : '',
  ].join('\n');
}

/** A listener pose: the camera eye and the point it looks at (Y up). */
export interface SoundListenerPose { eye: SoundVector; target: SoundVector }

/** Listener track: `frames` holds eye, right and forward (vec4 each) per frame, `rate` frames per second. */
export interface SoundListener { rate: number; frames: Float32Array }

/** Listener frames per second of a moving camera. */
export const SOUND_LISTENER_RATE = 60;

/** Track of listener poses taken every 1 / rate seconds from 0 (one pose: a still listener). */
export function soundListener(poses: readonly SoundListenerPose[], rate = SOUND_LISTENER_RATE): SoundListener {
  if (!poses.length) throw new RangeError('A sound listener needs at least one pose.');
  const frames = new Float32Array(poses.length * 12);
  poses.forEach(({ eye, target }, i) => {
    let forward = [target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]];
    let length = Math.hypot(...forward);
    forward = length > 1e-9 ? forward.map(value => value / length) : [0, 0, -1];
    // right = forward × up (Y up); looking straight up or down keeps +X.
    let right = [-forward[2]!, 0, forward[0]!];
    length = Math.hypot(...right);
    right = length > 1e-6 ? right.map(value => value / length) : [1, 0, 0];
    frames.set([...eye, 0, ...right, 0, ...forward, 0], i * 12);
  });
  return { rate, frames };
}

/** At the origin, looking down -Z: the listener of renders without a camera (analysis). */
export const DEFAULT_SOUND_LISTENER = soundListener([{ eye: [0, 0, 0], target: [0, 0, -1] }]);

/** Spatial data of a sound (see mxSoundSpace): emitters, their keys, the note positions, impacts and their materials. */
export function soundSpaceData(sound: SoundShaderDefinition, impacts?: SoundImpactData): Float32Array {
  const emitters = sound.emitters ?? [];
  const keys = emitters.reduce((sum, track) => sum + track.length, 0);
  const notesAt = 3 + emitters.length + keys;
  const impactsAt = notesAt + Math.max(1, sound.notes.length);
  const events = impacts?.events ?? [];
  const materialsAt = impactsAt + 2 * events.length;
  const data = new Float32Array((materialsAt + 9 * (impacts?.materials.length ?? 0)) * 4);
  data.set([emitters.length, sound.notes.length, sound.speedOfSound ?? SOUND_SHADER_DEFAULTS.speedOfSound, notesAt,
    sound.elevation ? 1 : 0, events.length, impactsAt, materialsAt, impacts?.ring ?? 0]);
  let next = 3 + emitters.length;
  emitters.forEach((track, i) => {
    data.set([next, track.length], (3 + i) * 4);
    for (const key of track) data.set([key.time, ...key.position], 4 * next++);
  });
  sound.notes.forEach((note, i) => { if (note.position) data.set([...note.position, 1], (notesAt + i) * 4); });
  events.forEach((event, i) => data.set([event.time, ...event.position, event.amplitude, event.material, event.seed], (impactsAt + 2 * i) * 4));
  impacts?.materials.forEach((material, i) => {
    data.set([material.modes.length, material.noise], (materialsAt + 9 * i) * 4);
    material.modes.forEach((mode, k) => data.set([mode.frequency, mode.decay, mode.gain], (materialsAt + 9 * i + 1 + k) * 4));
  });
  return data;
}

/** Impacts of a sound's particle sources, from their contacts on the GPU over the sound (10 minutes without end). */
export async function soundImpacts(device: GPUDevice, sound: SoundShaderDefinition): Promise<SoundImpactData | undefined> {
  if (!sound.impacts?.length) return undefined;
  const seconds = Math.min(MAX_SOUND_SECONDS, sound.duration ?? soundShaderEnd(sound) ?? ENDLESS_SOUND_SECONDS);
  // Hits given by the script strike the ground material, in order.
  const contacts = await Promise.all(sound.impacts.map(async source => source.particles
    ? (await computeParticleContacts(device, source.particles, seconds, source.minSpeed)).contacts
    : (source.hits ?? []).map((hit, particle) => ({ ...hit, surface: 0 as const, particle }))));
  return soundImpactData(sound.impacts, contacts);
}

/** Samples per GPU dispatch of a stateless sound (64-thread workgroups, under the 65535 workgroup limit). */
const CHUNK_SAMPLES = 1 << 18;
/** Effects state saved every SOUND_CHECKPOINT_BLOCKS blocks (about 4.5 s at 44.1 kHz), at most MAX_CHECKPOINTS kept. */
const SOUND_CHECKPOINT_BLOCKS = 12;
const MAX_CHECKPOINTS = 64;

// Explicit layout: an automatic one drops the notes binding when the shader does not read the notes.
const bindGroupLayouts = new WeakMap<GPUDevice, GPUBindGroupLayout>();
function soundBindGroupLayout(device: GPUDevice): GPUBindGroupLayout {
  let layout = bindGroupLayouts.get(device);
  if (!layout) {
    const storage = (binding: number, type: GPUBufferBindingType): GPUBindGroupLayoutEntry =>
      ({ binding, visibility: GPUShaderStage.COMPUTE, buffer: { type } });
    layout = device.createBindGroupLayout({
      label: 'sound shader',
      entries: [
        storage(0, 'uniform'), storage(1, 'storage'), storage(2, 'read-only-storage'), storage(3, 'read-only-storage'),
        storage(4, 'read-only-storage'), storage(5, 'storage'), storage(6, 'storage'), storage(7, 'read-only-storage'),
      ],
    });
    bindGroupLayouts.set(device, layout);
  }
  return layout;
}
function soundPipelineLayout(device: GPUDevice): GPUPipelineLayout {
  return device.createPipelineLayout({ label: 'sound shader', bindGroupLayouts: [soundBindGroupLayout(device)] });
}

interface SoundPipelines { main: GPUComputePipeline; voices?: GPUComputePipeline; gather?: GPUComputePipeline; bus?: GPUComputePipeline }

/**
 * Evaluates a sound shader on one device; blocks render one after another. Stateful sounds keep
 * each voice's state in a lane while its note sounds (continued block after block, or replayed from
 * the note start after a jump) and the effects state from time 0 (resumed from the nearest saved
 * checkpoint after a jump back): any order of renders gives the same samples.
 */
export class SoundShaderRenderer {
  readonly device: GPUDevice;
  readonly sound: SoundShaderDefinition;
  readonly #pipelines: SoundPipelines;
  readonly #notes: GPUBuffer;
  readonly #space: GPUBuffer;
  readonly #params: GPUBuffer;
  readonly #state: GPUBuffer;
  readonly #lanes: GPUBuffer;
  readonly #voices: GPUBuffer;
  readonly #longest: number;
  readonly #tail: number;
  #listener: GPUBuffer | undefined;
  #listenerData: SoundListener | undefined;
  #queue: Promise<unknown> = Promise.resolve();
  /** Note sounding in each voice lane and the next sample its state is at. */
  #laneNotes: Array<{ note: number; next: number } | undefined> = [];
  /** Sample the effects state is at, and saved states by sample. */
  #busNext = 0;
  #checkpoints = new Map<number, GPUBuffer>();

  /** Impacts heard (particle bounces); undefined without impact sources. */
  readonly impacts: SoundImpactData | undefined;

  private constructor(device: GPUDevice, sound: SoundShaderDefinition, pipelines: SoundPipelines, impacts: SoundImpactData | undefined) {
    this.device = device;
    this.sound = sound;
    this.#pipelines = pipelines;
    const notes = new Float32Array(Math.max(1, sound.notes.length) * 4);
    sound.notes.forEach((note, i) => notes.set([note.time, note.duration, note.midi, note.velocity], i * 4));
    this.#notes = device.createBuffer({ label: 'sound shader notes', size: notes.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.#notes, 0, notes);
    this.impacts = impacts;
    const space = soundSpaceData(sound, impacts);
    this.#space = device.createBuffer({ label: 'sound shader space', size: space.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.#space, 0, space);
    this.#params = device.createBuffer({ label: 'sound shader params', size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const stateful = Boolean(pipelines.voices || pipelines.bus);
    const storage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC;
    this.#state = device.createBuffer({ label: 'sound shader state', size: stateful ? (MAX_SOUND_VOICES * SOUND_VOICE_MEMORY + SOUND_BUS_MEMORY) * 4 : 16, usage: storage });
    this.#lanes = device.createBuffer({ label: 'sound shader voice lanes', size: pipelines.voices ? MAX_SOUND_VOICES * SOUND_STATE_BLOCK * 8 : 16, usage: storage });
    this.#voices = device.createBuffer({ label: 'sound shader voices', size: MAX_SOUND_VOICES * 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.#longest = Math.max(0, ...sound.notes.map(note => note.duration));
    this.#tail = soundVoiceTail(sound);
  }

  /** Compiles the shader; WGSL errors are reported with the line numbers of the user code. */
  static async create(device: GPUDevice, sound: SoundShaderDefinition): Promise<SoundShaderRenderer> {
    const module = device.createShaderModule({ label: 'sound shader', code: soundShaderWgsl(sound.code) });
    const userLines = sound.code.split('\n').length;
    const errors = (await module.getCompilationInfo()).messages.filter(message => message.type === 'error');
    if (errors.length) {
      throw new SyntaxError(`sound WGSL: ${errors.slice(0, 5).map(message =>
        message.lineNum > userLines ? message.message : `line ${message.lineNum}: ${message.message}`).join(' | ')}`);
    }
    const stages = soundStages(sound.code);
    const pipeline = (entryPoint: string): Promise<GPUComputePipeline> =>
      device.createComputePipelineAsync({ label: `sound shader ${entryPoint}`, layout: soundPipelineLayout(device), compute: { module, entryPoint } });
    const [main, voices, gather, bus, impacts] = await Promise.all([
      pipeline('mxSoundMain'),
      stages.voice ? pipeline('mxSoundVoicesMain') : undefined,
      stages.voice ? pipeline('mxSoundGather') : undefined,
      stages.effects ? pipeline('mxSoundBusMain') : undefined,
      soundImpacts(device, sound),
    ]);
    return new SoundShaderRenderer(device, sound, { main, ...(voices ? { voices, gather: gather! } : {}), ...(bus ? { bus } : {}) }, impacts);
  }

  /** Stereo samples [start, start + count) of the shader, interleaved (left, right), heard by `listener`. */
  render(start: number, count: number, listener: SoundListener = DEFAULT_SOUND_LISTENER): Promise<Float32Array> {
    if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(count) || count < 0 || start + count > 2 ** 31 - 1) {
      return Promise.reject(new RangeError('Sound sample range is outside the supported range.'));
    }
    const result = this.#queue.then(() => {
      this.#setListener(listener);
      return this.#render(start, count);
    });
    this.#queue = result.catch(() => {});
    return result;
  }

  #setListener(listener: SoundListener): void {
    if (listener === this.#listenerData) return;
    const data = new Float32Array(4 + listener.frames.length);
    data.set([listener.frames.length / 12, listener.rate]);
    data.set(listener.frames, 4);
    if (!this.#listener || this.#listener.size < data.byteLength) {
      this.#listener?.destroy();
      this.#listener = this.device.createBuffer({ label: 'sound shader listener', size: data.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    }
    this.device.queue.writeBuffer(this.#listener, 0, data);
    this.#listenerData = listener;
  }

  async #render(start: number, count: number): Promise<Float32Array> {
    const out = new Float32Array(count * 2);
    const { voices, bus } = this.#pipelines;
    const end = start + count;
    let from = start;
    if (bus) from = this.#restoreBus(start);
    // Stateful blocks are aligned on SOUND_STATE_BLOCK so that checkpoints fall on block edges.
    const block = voices || bus ? SOUND_STATE_BLOCK : CHUNK_SAMPLES;
    const output = this.device.createBuffer({ label: 'sound shader output', size: Math.max(16, Math.min(block, end - from) * 8), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    const readback = this.device.createBuffer({ label: 'sound shader readback', size: output.size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    try {
      for (let a = from; a < end;) {
        const b = voices || bus ? Math.min(end, (Math.floor(a / block) + 1) * block) : Math.min(end, a + block);
        const keep = Math.max(a, start);
        await this.#renderBlock(a, b, output, keep < b ? readback : undefined);
        if (keep < b) {
          await readback.mapAsync(GPUMapMode.READ, 0, (b - a) * 8);
          const samples = new Float32Array(readback.getMappedRange(0, (b - a) * 8));
          // A NaN or infinite sample would silence the whole output: muted, then clipped to [-1, 1].
          for (let i = (keep - a) * 2; i < samples.length; i++) {
            const value = samples[i]!;
            out[(a - start) * 2 + i] = Number.isFinite(value) ? Math.max(-1, Math.min(1, value)) : 0;
          }
          readback.unmap();
        }
        a = b;
      }
    } finally {
      output.destroy();
      readback.destroy();
    }
    return out;
  }

  /** Puts the effects state at `start` or before (nearest checkpoint, or time 0); returns the sample it is at. */
  #restoreBus(start: number): number {
    if (this.#busNext <= start) return this.#busNext;
    const saved = Math.max(0, ...[...this.#checkpoints.keys()].filter(sample => sample <= start));
    const encoder = this.device.createCommandEncoder({ label: 'sound shader effects restore' });
    const offset = MAX_SOUND_VOICES * SOUND_VOICE_MEMORY * 4;
    const checkpoint = this.#checkpoints.get(saved);
    if (checkpoint) encoder.copyBufferToBuffer(checkpoint, 0, this.#state, offset, SOUND_BUS_MEMORY * 4);
    else encoder.clearBuffer(this.#state, offset, SOUND_BUS_MEMORY * 4);
    this.device.queue.submit([encoder.finish()]);
    this.#busNext = checkpoint ? saved : 0;
    return this.#busNext;
  }

  /** Voices of the notes sounding in [a, b): their lanes, and where each one's state starts from. */
  #voiceTable(a: number, b: number): { table: Int32Array; count: number } {
    const rate = this.sound.sampleRate;
    const notes = this.sound.notes;
    const sounding: number[] = [];
    // Sorted by start: skip the notes ended before a, stop at the first one starting after b.
    const earliest = a / rate - this.#longest - this.#tail - 1;
    let lo = 0;
    let hi = notes.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (notes[mid]!.time < earliest) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo; i < notes.length && sounding.length < MAX_SOUND_VOICES; i++) {
      const note = notes[i]!;
      if (note.time * rate - 2 >= b) break;
      if ((note.time + note.duration + this.#tail) * rate + 2 > a) sounding.push(i);
    }
    const lanes = this.#laneNotes;
    const continued = new Map<number, number>();
    lanes.forEach((entry, lane) => { if (entry && entry.next === a && sounding.includes(entry.note)) continued.set(entry.note, lane); });
    const taken = new Set(continued.values());
    const table = new Int32Array(MAX_SOUND_VOICES * 4);
    let free = 0;
    sounding.forEach((note, i) => {
      let lane = continued.get(note);
      let resume = a;
      let reset = 0;
      if (lane === undefined) {
        while (taken.has(free)) free++;
        lane = free++;
        // A note met mid-way (a jump) is replayed from its start; its samples before a are not kept.
        resume = Math.min(a, Math.round(notes[note]!.time * rate) - 2);
        reset = 1;
      }
      table.set([note, lane, resume, reset], i * 4);
    });
    this.#laneNotes = [];
    sounding.forEach((note, i) => { this.#laneNotes[table[i * 4 + 1]!] = { note, next: b }; });
    return { table, count: sounding.length };
  }

  /** Encodes and submits the passes of [a, b) into `output` (then into `readback` when given). */
  async #renderBlock(a: number, b: number, output: GPUBuffer, readback: GPUBuffer | undefined): Promise<void> {
    const { main, voices, gather, bus } = this.#pipelines;
    const count = b - a;
    let voiceCount = 0;
    if (voices) {
      const { table, count: sounding } = this.#voiceTable(a, b);
      voiceCount = sounding;
      this.device.queue.writeBuffer(this.#voices, 0, table);
    }
    const params = new DataView(new ArrayBuffer(32));
    params.setInt32(0, a, true);
    params.setUint32(4, count, true);
    params.setFloat32(8, this.sound.sampleRate, true);
    params.setUint32(12, this.sound.notes.length, true);
    params.setFloat32(16, this.#longest, true);
    params.setUint32(20, voiceCount, true);
    params.setFloat32(24, this.#tail, true);
    this.device.queue.writeBuffer(this.#params, 0, params.buffer);
    this.device.pushErrorScope('validation');
    const bindGroup = this.device.createBindGroup({
      layout: soundBindGroupLayout(this.device),
      entries: [this.#params, output, this.#notes, this.#space, this.#listener!, this.#state, this.#lanes, this.#voices]
        .map((buffer, binding) => ({ binding, resource: { buffer } })),
    });
    const encoder = this.device.createCommandEncoder({ label: 'sound shader' });
    const pass = encoder.beginComputePass();
    pass.setBindGroup(0, bindGroup);
    pass.setPipeline(main);
    pass.dispatchWorkgroups(Math.ceil(count / 64));
    if (voices && voiceCount) {
      pass.setPipeline(voices);
      pass.dispatchWorkgroups(Math.ceil(voiceCount / 64));
      pass.setPipeline(gather!);
      pass.dispatchWorkgroups(Math.ceil(count / 64));
    }
    if (bus) {
      pass.setPipeline(bus);
      pass.dispatchWorkgroups(1);
    }
    pass.end();
    if (bus) {
      this.#busNext = b;
      if (b % (SOUND_STATE_BLOCK * SOUND_CHECKPOINT_BLOCKS) === 0 && !this.#checkpoints.has(b)) {
        if (this.#checkpoints.size >= MAX_CHECKPOINTS) {
          const oldest = this.#checkpoints.keys().next().value!;
          this.#checkpoints.get(oldest)!.destroy();
          this.#checkpoints.delete(oldest);
        }
        const checkpoint = this.device.createBuffer({ label: 'sound shader effects checkpoint', size: SOUND_BUS_MEMORY * 4, usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
        encoder.copyBufferToBuffer(this.#state, MAX_SOUND_VOICES * SOUND_VOICE_MEMORY * 4, checkpoint, 0, SOUND_BUS_MEMORY * 4);
        this.#checkpoints.set(b, checkpoint);
      }
    }
    if (readback) encoder.copyBufferToBuffer(output, 0, readback, 0, count * 8);
    this.device.queue.submit([encoder.finish()]);
    const error = await this.device.popErrorScope();
    if (error) {
      // The states no longer match the bookkeeping: start them over.
      this.#laneNotes = [];
      this.#busNext = Number.POSITIVE_INFINITY;
      throw new Error(`Sound shader: ${error.message}`);
    }
  }

  destroy(): void {
    for (const buffer of [this.#notes, this.#space, this.#params, this.#state, this.#lanes, this.#voices, ...this.#checkpoints.values()]) buffer.destroy();
    this.#listener?.destroy();
  }
}

const renderers = new WeakMap<GPUDevice, WeakMap<SoundShaderDefinition, Promise<SoundShaderRenderer>>>();

/** The renderer of a sound on a device, compiled once. */
export function soundShaderRenderer(device: GPUDevice, sound: SoundShaderDefinition): Promise<SoundShaderRenderer> {
  let byDevice = renderers.get(device);
  if (!byDevice) renderers.set(device, byDevice = new WeakMap());
  let renderer = byDevice.get(sound);
  if (!renderer) {
    renderer = SoundShaderRenderer.create(device, sound);
    byDevice.set(sound, renderer);
    renderer.catch(() => byDevice.delete(sound));
  }
  return renderer;
}

/** Deterministic stereo room impulse: decaying noise, so exported audio is reproducible. */
function roomImpulse(context: BaseAudioContext): AudioBuffer {
  const length = Math.ceil(REVERB_SECONDS * context.sampleRate);
  const impulse = context.createBuffer(2, length, context.sampleRate);
  let seed = 0x2f6b4a1d;
  for (let channel = 0; channel < 2; channel++) {
    const data = impulse.getChannelData(channel);
    for (let i = 0; i < length; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const t = i / context.sampleRate;
      data[i] = (seed / 0x100000000 * 2 - 1) * Math.exp(-t * 3.2) * Math.min(1, t / 0.004);
    }
  }
  return impulse;
}

/** Destination of the shader samples: dry, plus the traced room's reflections (`impulse`) or the synthetic reverberation. */
function soundInput(context: BaseAudioContext, sound: SoundShaderDefinition, destination: AudioNode,
  impulse?: readonly [Float32Array, Float32Array]): GainNode {
  const input = context.createGain();
  input.connect(destination);
  if (impulse) {
    // Relative to the direct sound already: no normalization, unit wet level.
    const room = context.createConvolver();
    room.normalize = false;
    const buffer = context.createBuffer(2, Math.max(1, impulse[0].length), context.sampleRate);
    buffer.copyToChannel(impulse[0] as Float32Array<ArrayBuffer>, 0);
    buffer.copyToChannel(impulse[1] as Float32Array<ArrayBuffer>, 1);
    room.buffer = buffer;
    input.connect(room);
    room.connect(destination);
  } else if (sound.reverb > 0) {
    const room = context.createConvolver();
    room.normalize = true;
    room.buffer = roomImpulse(context);
    const wet = context.createGain();
    wet.gain.value = sound.reverb;
    input.connect(room);
    room.connect(wet);
    wet.connect(destination);
  }
  return input;
}

function audioBuffer(context: BaseAudioContext, samples: Float32Array, rate: number): AudioBuffer {
  const frames = samples.length / 2;
  const buffer = context.createBuffer(2, Math.max(1, frames), rate);
  const left = buffer.getChannelData(0);
  const right = buffer.getChannelData(1);
  for (let i = 0; i < frames; i++) {
    left[i] = samples[i * 2]!;
    right[i] = samples[i * 2 + 1]!;
  }
  return buffer;
}

const BLOCK_SECONDS = 0.5;
/** Audio kept scheduled ahead of the clock. */
const LOOKAHEAD_SECONDS = 1.5;

/** Plays a sound shader on the Web Audio clock, rendering blocks ahead of it. */
export class SoundShaderPlayback {
  readonly #sound: SoundShaderDefinition;
  readonly #renderer: () => Promise<SoundShaderRenderer>;
  readonly #onError: (error: unknown) => void;
  readonly #listener: () => SoundListener;
  readonly #room: SoundRoomImpulse | undefined;
  #context: AudioContext | undefined;
  #output: GainNode | undefined;
  #input: GainNode | undefined;
  #sources: AudioBufferSourceNode[] = [];
  #generation = 0;
  #soundStart = 0;
  #contextStart = 0;
  #playing = false;
  #muted = false;

  /**
   * `listener` gives the listener track of each block as it is rendered (the camera, see soundListener);
   * `room` the impulse response of the scene when the sound sets `room`.
   */
  constructor(sound: SoundShaderDefinition, renderer: () => Promise<SoundShaderRenderer>, onError: (error: unknown) => void = () => {},
    listener: () => SoundListener = () => DEFAULT_SOUND_LISTENER, room?: SoundRoomImpulse) {
    this.#sound = sound;
    this.#renderer = renderer;
    this.#onError = onError;
    this.#listener = listener;
    this.#room = room;
  }

  get playing(): boolean {
    return this.#playing;
  }

  /** Silences the playback without stopping it: the sound clock keeps driving the animation. */
  get muted(): boolean {
    return this.#muted;
  }

  set muted(value: boolean) {
    this.#muted = value;
    const output = this.#output;
    if (!output || !this.#context) return;
    const now = this.#context.currentTime;
    output.gain.cancelScheduledValues(now);
    output.gain.setValueAtTime(output.gain.value, now);
    output.gain.linearRampToValueAtTime(value ? 0 : 1, now + 0.02);
  }

  get time(): number {
    return this.#playing && this.#context
      ? this.#soundStart + Math.max(0, this.#context.currentTime - this.#contextStart)
      : this.#soundStart;
  }

  async play(time: number): Promise<void> {
    if (!Number.isFinite(time) || time < 0 || time > MAX_SOUND_SECONDS) throw new Error('Audio playback time is outside the supported range.');
    const Context = globalThis.AudioContext;
    if (!Context) throw new Error('AudioContext is unavailable; the sound shader cannot play.');
    this.#stop();
    const generation = ++this.#generation;
    const rate = this.#sound.sampleRate;
    if (!this.#context) {
      // The device's own rate: forcing the shader rate made some browsers (VS Code's integrated
      // Chromium) play faster and higher after resuming. Web Audio resamples each block instead.
      this.#context = new Context();
    }
    const context = this.#context;
    if (!this.#output) {
      this.#output = context.createGain();
      this.#output.gain.value = this.#muted ? 0 : 1;
      this.#output.connect(context.destination);
    }
    await context.resume();
    const renderer = await this.#renderer();
    const impulse = this.#sound.room && this.#room ? await this.#room(context.sampleRate) : undefined;
    let sample = Math.round(time * rate);
    const first = await this.#block(renderer, sample);
    if (generation !== this.#generation) return;
    this.#input = soundInput(context, this.#sound, this.#output, impulse);
    this.#soundStart = time;
    this.#contextStart = context.currentTime + 0.03;
    let at = this.#contextStart;
    this.#playing = true;
    if (!first) return;
    at = this.#schedule(first, at);
    sample += first.length / 2;
    void (async () => {
      while (generation === this.#generation) {
        if (at - context.currentTime > LOOKAHEAD_SECONDS) {
          await new Promise(resolve => setTimeout(resolve, 50));
          continue;
        }
        const block = await this.#block(await this.#renderer(), sample);
        if (generation !== this.#generation || !block) return;
        at = this.#schedule(block, at);
        sample += block.length / 2;
      }
    })().catch((error: unknown) => {
      if (generation === this.#generation) this.#onError(error);
    });
  }

  /** The next block from sample `sample`, shortened at the end of the sound; undefined past it. */
  #block(renderer: SoundShaderRenderer, sample: number): Promise<Float32Array | undefined> {
    const rate = this.#sound.sampleRate;
    const end = this.#sound.duration ?? soundShaderEnd(this.#sound);
    const count = Math.min(Math.round(BLOCK_SECONDS * rate), end === undefined ? Infinity : Math.round(end * rate) - sample);
    return count > 0 ? renderer.render(sample, count, this.#listener()) : Promise.resolve(undefined);
  }

  /** Starts a block at context time `at` (skipping what is already late); returns the next block's time. */
  #schedule(samples: Float32Array, at: number): number {
    const context = this.#context!;
    const rate = this.#sound.sampleRate;
    const source = context.createBufferSource();
    source.buffer = audioBuffer(context, samples, rate);
    source.connect(this.#input!);
    const now = context.currentTime;
    source.start(Math.max(at, now), Math.max(0, now - at));
    this.#sources.push(source);
    source.addEventListener('ended', () => { this.#sources = this.#sources.filter(current => current !== source); }, { once: true });
    return at + samples.length / 2 / rate;
  }

  pause(): number {
    const time = this.time;
    this.#stop();
    this.#soundStart = time;
    return time;
  }

  async close(): Promise<void> {
    this.pause();
    if (this.#context && this.#context.state !== 'closed') await this.#context.close();
    this.#context = undefined;
    this.#output = undefined;
  }

  #stop(): void {
    this.#generation++;
    this.#playing = false;
    const context = this.#context;
    if (!context) return;
    const now = context.currentTime;
    if (this.#input) {
      const input = this.#input;
      input.gain.cancelScheduledValues(now);
      input.gain.setValueAtTime(input.gain.value, now);
      input.gain.linearRampToValueAtTime(0, now + 0.012);
      // Lets the reverberation tail fade, then frees this playback's audio graph.
      setTimeout(() => input.disconnect(), 1000 * reverbSeconds(this.#sound) + 700);
      this.#input = undefined;
    }
    for (const source of this.#sources) source.stop(now + 0.012);
    this.#sources = [];
  }
}

/**
 * Offline render of [start, start + duration) seconds heard by `listener`, reverberation included (the
 * traced room's `impulse` at the sound's rate when the sound sets `room`), for video export.
 */
export async function renderSoundShaderAudio(renderer: SoundShaderRenderer, start: number, duration: number,
  listener: SoundListener = DEFAULT_SOUND_LISTENER, impulse?: readonly [Float32Array, Float32Array]): Promise<AudioBuffer> {
  if (!Number.isFinite(start) || start < 0 || !Number.isFinite(duration) || duration <= 0 || duration > MAX_SOUND_EXPORT_SECONDS) {
    throw new Error(`Audio export duration must be in (0, ${MAX_SOUND_EXPORT_SECONDS}] seconds.`);
  }
  const Offline = globalThis.OfflineAudioContext;
  if (!Offline) throw new Error('OfflineAudioContext is unavailable; audio video export cannot continue.');
  const { sound } = renderer;
  const rate = sound.sampleRate;
  const end = soundShaderEnd(sound);
  const frames = Math.ceil(duration * rate);
  const first = Math.round(start * rate);
  // The reverberation of what played just before the interval is heard at its start.
  const room = sound.room ? impulse : undefined;
  const preroll = Math.min(first, Math.ceil((room ? SOUND_ROOM_SECONDS : sound.reverb > 0 ? REVERB_SECONDS : 0) * rate));
  const last = Math.min(first + frames, end === undefined ? Infinity : Math.round(end * rate));
  const samples = await renderer.render(first - preroll, Math.max(0, last - first + preroll), listener);
  const context = new Offline(2, preroll + frames, rate);
  const source = context.createBufferSource();
  source.buffer = audioBuffer(context, samples, rate);
  source.connect(soundInput(context, sound, context.destination, room));
  source.start(0);
  const rendered = await context.startRendering();
  if (!preroll) return rendered;
  const trimmed = new AudioBuffer({ numberOfChannels: 2, length: frames, sampleRate: rate });
  for (let channel = 0; channel < 2; channel++) trimmed.copyToChannel(rendered.getChannelData(channel).subarray(preroll), channel);
  return trimmed;
}
