// Sound shaders: a WGSL `mainSound(samp, time) -> vec2f`, like Shadertoy's Sound tab, evaluated for
// every audio sample on the GPU. Playback renders it ahead of the Web Audio clock in short blocks
// (sample-exact, without end); video export renders the exported interval offline. Score notes reach
// the shader through a storage buffer, with an engine library of instruments to play them.
import { MAX_USER_WGSL_LENGTH } from '../scene/simulation.ts';
import { checkUserWgsl, stripWgslComments } from '../scene/wgsl-source.ts';

export interface SoundNote {
  /** Start, in seconds. */
  time: number;
  /** Written length, in seconds. */
  duration: number;
  /** MIDI pitch (fractional values bend the pitch). */
  midi: number;
  /** Normalized velocity, 0 to 1. */
  velocity: number;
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
}

export type SoundShaderInput = Partial<Omit<SoundShaderDefinition, 'notes'>> & { notes?: readonly SoundNote[] };

export const SOUND_SHADER_DEFAULTS = { sampleRate: 44_100, reverb: 0 } as const;
export const SOUND_SHADER_PROPERTIES = ['code', 'notes', 'duration', 'sampleRate', 'reverb'] as const;
export type SoundShaderProperty = typeof SOUND_SHADER_PROPERTIES[number];
export const MAX_SOUND_SECONDS = 3600;
/** Timeline length given to a sound without end. */
export const ENDLESS_SOUND_SECONDS = 600;
export const MAX_SOUND_EXPORT_SECONDS = 180;
const MAX_SOUND_NOTES = 100_000;
/** Library voices die away within this time after the written end of their note. */
const NOTE_TAIL_SECONDS = 0.5;
const REVERB_SECONDS = 1.8;
export const SOUND_INSTRUMENTS = ['SINE', 'TRIANGLE', 'SQUARE', 'PIANO', 'ORGAN', 'SAX'] as const;
/** Functions and constants the engine declares for every sound shader. */
export const SOUND_HELPERS = [
  'sampleRate', 'noteCount', 'noteAt', 'firstNoteFrom', 'firstActiveNote', 'midiHz', 'noiseAt',
  'instrumentVoice', 'scoreInstrument', ...SOUND_INSTRUMENTS,
] as const;

const MAIN_SOUND_SIGNATURE = /\bfn\s+mainSound\s*\(\s*\w+\s*:\s*i32\s*,\s*\w+\s*:\s*f32\s*\)\s*->\s*vec2(?:f|<f32>)/;

function checkSoundCode(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError('code must be a WGSL source string.');
  if (value.length > MAX_USER_WGSL_LENGTH) throw new RangeError(`sound WGSL exceeds ${MAX_USER_WGSL_LENGTH} characters.`);
  const code = stripWgslComments(value);
  if (!MAIN_SOUND_SIGNATURE.test(code)) throw new SyntaxError('sound WGSL must declare fn mainSound(samp: i32, time: f32) -> vec2f.');
  const names = checkUserWgsl(code, 'sound');
  const reserved = names.find(name => (SOUND_HELPERS as readonly string[]).includes(name) || /^mx_?sound/i.test(name));
  if (reserved) throw new SyntaxError(`sound WGSL cannot declare '${reserved}': the engine provides it.`);
  return value.replace(/\r\n?/g, '\n');
}

function checkNotes(value: unknown): SoundNote[] {
  if (!Array.isArray(value) || value.length > MAX_SOUND_NOTES) throw new RangeError(`notes must be an array of at most ${MAX_SOUND_NOTES} notes.`);
  const notes = value.map((item, index): SoundNote => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) throw new TypeError(`notes[${index}] must be an object.`);
    const { time, duration, midi, velocity = 1 } = item as Record<string, unknown>;
    if (typeof time !== 'number' || !Number.isFinite(time) || time < 0
      || typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0 || time + duration > MAX_SOUND_SECONDS
      || typeof midi !== 'number' || !Number.isFinite(midi) || midi < 0 || midi > 127
      || typeof velocity !== 'number' || !Number.isFinite(velocity) || velocity < 0 || velocity > 1) {
      throw new RangeError(`notes[${index}] needs time >= 0, duration > 0 (ending by ${MAX_SOUND_SECONDS} s), midi 0 to 127 and velocity 0 to 1.`);
    }
    return { time, duration, midi, velocity };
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
    default:
      throw new TypeError(`SoundShader has no property '${String(name)}'.`);
  }
}

export function validateSoundShader(input: SoundShaderInput): SoundShaderDefinition {
  if (input.code === undefined) throw new TypeError('SoundShader needs code declaring fn mainSound(samp: i32, time: f32) -> vec2f.');
  const duration = validateSoundShaderProperty('duration', input.duration);
  return {
    code: validateSoundShaderProperty('code', input.code)!,
    sampleRate: validateSoundShaderProperty('sampleRate', input.sampleRate ?? SOUND_SHADER_DEFAULTS.sampleRate)!,
    ...(duration === undefined ? {} : { duration }),
    notes: validateSoundShaderProperty('notes', input.notes ?? [])!,
    reverb: validateSoundShaderProperty('reverb', input.reverb ?? SOUND_SHADER_DEFAULTS.reverb)!,
  };
}

/** End of the sound in seconds (with the reverberation tail), or undefined for a sound without end. */
export function soundShaderEnd(sound: SoundShaderDefinition): number | undefined {
  if (sound.duration !== undefined) return sound.duration;
  if (!sound.notes.length) return undefined;
  const last = Math.max(...sound.notes.map(note => note.time + note.duration));
  return Math.min(MAX_SOUND_SECONDS, last + NOTE_TAIL_SECONDS + (sound.reverb > 0 ? REVERB_SECONDS : 0));
}

/** Engine declarations appended to the user code (so compiler line numbers stay the user's). */
export const SOUND_LIBRARY_WGSL = /* wgsl */ `
struct MxSoundParams { start: i32, count: u32, rate: f32, noteCount: u32, longest: f32, pad0: f32, pad1: f32, pad2: f32 }
@group(0) @binding(0) var<uniform> mxSound: MxSoundParams;
@group(0) @binding(1) var<storage, read_write> mxSoundOut: array<vec2f>;
@group(0) @binding(2) var<storage, read> mxSoundNotes: array<vec4f>;

const SINE = 0;
const TRIANGLE = 1;
const SQUARE = 2;
const PIANO = 3;
const ORGAN = 4;
const SAX = 5;
const mxSoundTau = 6.283185307;
const mxSoundPianoPartials = array<f32, 12>(1.0, 0.55, 0.32, 0.22, 0.14, 0.1, 0.07, 0.05, 0.035, 0.025, 0.018, 0.012);
const mxSoundOrganPartials = array<f32, 8>(1.0, 0.62, 0.34, 0.42, 0.12, 0.2, 0.0, 0.16);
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

@compute @workgroup_size(64)
fn mxSoundMain(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= mxSound.count) { return; }
  let samp = mxSound.start + i32(id.x);
  mxSoundOut[id.x] = mainSound(samp, f32(samp) / mxSound.rate);
}
`;

export function soundShaderWgsl(code: string): string {
  return `${code}\n${SOUND_LIBRARY_WGSL}`;
}

/** Samples per GPU dispatch (64-thread workgroups, under the 65535 workgroup limit). */
const CHUNK_SAMPLES = 1 << 18;

// Explicit layout: an automatic one drops the notes binding when the shader does not read the notes.
const bindGroupLayouts = new WeakMap<GPUDevice, GPUBindGroupLayout>();
function soundBindGroupLayout(device: GPUDevice): GPUBindGroupLayout {
  let layout = bindGroupLayouts.get(device);
  if (!layout) {
    layout = device.createBindGroupLayout({
      label: 'sound shader',
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      ],
    });
    bindGroupLayouts.set(device, layout);
  }
  return layout;
}
function soundPipelineLayout(device: GPUDevice): GPUPipelineLayout {
  return device.createPipelineLayout({ label: 'sound shader', bindGroupLayouts: [soundBindGroupLayout(device)] });
}

/** Evaluates a sound shader on one device; blocks render one after another. */
export class SoundShaderRenderer {
  readonly device: GPUDevice;
  readonly sound: SoundShaderDefinition;
  readonly #pipeline: GPUComputePipeline;
  readonly #notes: GPUBuffer;
  readonly #params: GPUBuffer;
  #queue: Promise<unknown> = Promise.resolve();

  private constructor(device: GPUDevice, sound: SoundShaderDefinition, pipeline: GPUComputePipeline) {
    this.device = device;
    this.sound = sound;
    this.#pipeline = pipeline;
    const notes = new Float32Array(Math.max(1, sound.notes.length) * 4);
    sound.notes.forEach((note, i) => notes.set([note.time, note.duration, note.midi, note.velocity], i * 4));
    this.#notes = device.createBuffer({ label: 'sound shader notes', size: notes.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.#notes, 0, notes);
    this.#params = device.createBuffer({ label: 'sound shader params', size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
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
    const pipeline = await device.createComputePipelineAsync({ label: 'sound shader', layout: soundPipelineLayout(device), compute: { module, entryPoint: 'mxSoundMain' } });
    return new SoundShaderRenderer(device, sound, pipeline);
  }

  /** Stereo samples [start, start + count) of the shader, interleaved (left, right). */
  render(start: number, count: number): Promise<Float32Array> {
    if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(count) || count < 0 || start + count > 2 ** 31 - 1) {
      return Promise.reject(new RangeError('Sound sample range is outside the supported range.'));
    }
    const result = this.#queue.then(() => this.#render(start, count));
    this.#queue = result.catch(() => {});
    return result;
  }

  async #render(start: number, count: number): Promise<Float32Array> {
    const out = new Float32Array(count * 2);
    const longest = Math.max(0, ...this.sound.notes.map(note => note.duration));
    for (let offset = 0; offset < count; offset += CHUNK_SAMPLES) {
      const size = Math.min(CHUNK_SAMPLES, count - offset);
      const params = new DataView(new ArrayBuffer(32));
      params.setInt32(0, start + offset, true);
      params.setUint32(4, size, true);
      params.setFloat32(8, this.sound.sampleRate, true);
      params.setUint32(12, this.sound.notes.length, true);
      params.setFloat32(16, longest, true);
      this.device.queue.writeBuffer(this.#params, 0, params.buffer);
      const output = this.device.createBuffer({ label: 'sound shader output', size: size * 8, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
      const readback = this.device.createBuffer({ label: 'sound shader readback', size: size * 8, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      try {
        this.device.pushErrorScope('validation');
        const bindGroup = this.device.createBindGroup({
          layout: soundBindGroupLayout(this.device),
          entries: [
            { binding: 0, resource: { buffer: this.#params } },
            { binding: 1, resource: { buffer: output } },
            { binding: 2, resource: { buffer: this.#notes } },
          ],
        });
        const encoder = this.device.createCommandEncoder({ label: 'sound shader' });
        const pass = encoder.beginComputePass();
        pass.setPipeline(this.#pipeline);
        pass.setBindGroup(0, bindGroup);
        pass.dispatchWorkgroups(Math.ceil(size / 64));
        pass.end();
        encoder.copyBufferToBuffer(output, 0, readback, 0, size * 8);
        this.device.queue.submit([encoder.finish()]);
        const error = await this.device.popErrorScope();
        if (error) throw new Error(`Sound shader: ${error.message}`);
        await readback.mapAsync(GPUMapMode.READ);
        const samples = new Float32Array(readback.getMappedRange());
        // A NaN or infinite sample would silence the whole output: muted, then clipped to [-1, 1].
        for (let i = 0; i < samples.length; i++) {
          const value = samples[i]!;
          out[offset * 2 + i] = Number.isFinite(value) ? Math.max(-1, Math.min(1, value)) : 0;
        }
        readback.unmap();
      } finally {
        output.destroy();
        readback.destroy();
      }
    }
    return out;
  }

  destroy(): void {
    this.#notes.destroy();
    this.#params.destroy();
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

/** Destination of the shader samples: dry, plus the room reverberation when requested. */
function soundInput(context: BaseAudioContext, sound: SoundShaderDefinition, destination: AudioNode): GainNode {
  const input = context.createGain();
  input.connect(destination);
  if (sound.reverb > 0) {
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
  #context: AudioContext | undefined;
  #output: GainNode | undefined;
  #input: GainNode | undefined;
  #sources: AudioBufferSourceNode[] = [];
  #generation = 0;
  #soundStart = 0;
  #contextStart = 0;
  #playing = false;
  #muted = false;

  constructor(sound: SoundShaderDefinition, renderer: () => Promise<SoundShaderRenderer>, onError: (error: unknown) => void = () => {}) {
    this.#sound = sound;
    this.#renderer = renderer;
    this.#onError = onError;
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
      // The shader's own rate keeps consecutive blocks sample-exact (no resampling at their joins).
      try { this.#context = new Context({ sampleRate: rate, latencyHint: 'playback' }); } catch { this.#context = new Context(); }
    }
    const context = this.#context;
    if (!this.#output) {
      this.#output = context.createGain();
      this.#output.gain.value = this.#muted ? 0 : 1;
      this.#output.connect(context.destination);
    }
    await context.resume();
    const renderer = await this.#renderer();
    let sample = Math.round(time * rate);
    const first = await this.#block(renderer, sample);
    if (generation !== this.#generation) return;
    this.#input = soundInput(context, this.#sound, this.#output);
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
    return count > 0 ? renderer.render(sample, count) : Promise.resolve(undefined);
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
      setTimeout(() => input.disconnect(), 2500);
      this.#input = undefined;
    }
    for (const source of this.#sources) source.stop(now + 0.012);
    this.#sources = [];
  }
}

/** Offline render of [start, start + duration) seconds, reverberation included, for video export. */
export async function renderSoundShaderAudio(renderer: SoundShaderRenderer, start: number, duration: number): Promise<AudioBuffer> {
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
  const preroll = sound.reverb > 0 ? Math.min(first, Math.ceil(REVERB_SECONDS * rate)) : 0;
  const last = Math.min(first + frames, end === undefined ? Infinity : Math.round(end * rate));
  const samples = await renderer.render(first - preroll, Math.max(0, last - first + preroll));
  const context = new Offline(2, preroll + frames, rate);
  const source = context.createBufferSource();
  source.buffer = audioBuffer(context, samples, rate);
  source.connect(soundInput(context, sound, context.destination));
  source.start(0);
  const rendered = await context.startRendering();
  if (!preroll) return rendered;
  const trimmed = new AudioBuffer({ numberOfChannels: 2, length: frames, sampleRate: rate });
  for (let channel = 0; channel < 2; channel++) trimmed.copyToChannel(rendered.getChannelData(channel).subarray(preroll), channel);
  return trimmed;
}
