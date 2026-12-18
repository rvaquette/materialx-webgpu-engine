// Sound analysis for audio-reactive visuals: the level and a log-frequency spectrum of a sound
// shader, AUDIO_ANALYSIS_RATE frames per second. The GPU renders the sound (dry: before the room
// reverberation), then analyses it with Hann-windowed FFTs (soundAnalysisWgsl). Frame k describes
// the window that ends at k / AUDIO_ANALYSIS_RATE seconds, so the values only depend on the
// instant: playback, seeking and video export read the same ones. Scripts read them in JavaScript
// (soundAnalysis); implicit fields and simulations linked to the sound read them in WGSL from the
// scene grid.

import { ENDLESS_SOUND_SECONDS, soundShaderEnd, soundShaderRenderer, type SoundShaderDefinition, type SoundShaderRenderer } from './sound-shader.ts';

/** Analysis frames per second of sound. */
export const AUDIO_ANALYSIS_RATE = 60;
/** Spectrum bands, log-spaced from AUDIO_MIN_HZ to AUDIO_MAX_HZ (band centres). */
export const AUDIO_BANDS = 64;
export const AUDIO_MIN_HZ = 30;
export const AUDIO_MAX_HZ = 16000;
/** Sound analysed at most (an endless sound: its whole timeline); later instants read zero. */
export const MAX_AUDIO_ANALYSIS_SECONDS = ENDLESS_SOUND_SECONDS;
/** Decibels mapped to [0, 1]: the level (RMS, 0 dB = full-scale sine) and the band amplitudes. */
export const AUDIO_LEVEL_DB = [-60, 0] as const;
export const AUDIO_SPECTRUM_DB = [-75, -15] as const;
/** Values per frame: the level, then the bands. */
export const AUDIO_FRAME_VALUES = 1 + AUDIO_BANDS;
/** vec4 cells per frame in the scene grid. */
export const AUDIO_FRAME_CELLS = Math.ceil(AUDIO_FRAME_VALUES / 4);
/** WGSL functions of fields and simulations linked to a sound. */
export const AUDIO_HELPERS = ['audioLevel', 'audioSpectrum'] as const;

export interface SoundAnalysis {
  /** Frame k: values at k / AUDIO_ANALYSIS_RATE seconds. */
  frames: number;
  /** frames × AUDIO_FRAME_VALUES values in [0, 1]. */
  data: Float32Array;
}

/** Cells of a sound's analysis in the scene grid (simulation.ts). */
export interface AudioRegion {
  base: number;
  frames: number;
}

export function audioAnalysisSeconds(sound: SoundShaderDefinition): number {
  return Math.min(MAX_AUDIO_ANALYSIS_SECONDS, soundShaderEnd(sound) ?? ENDLESS_SOUND_SECONDS);
}

export function audioAnalysisFrames(sound: SoundShaderDefinition): number {
  return Math.floor(audioAnalysisSeconds(sound) * AUDIO_ANALYSIS_RATE + 1e-6) + 1;
}

/** Frequency in Hz at position x in [0, 1] of the spectrum (band b is at x = b / (AUDIO_BANDS - 1)). */
export function audioFrequency(x: number): number {
  return AUDIO_MIN_HZ * (AUDIO_MAX_HZ / AUDIO_MIN_HZ) ** Math.min(1, Math.max(0, x));
}

/** Short FFT window: about 46 ms (2048 samples at 44.1 kHz), at most 2048 samples (16 KiB of workgroup memory). */
export function audioWindowSize(sampleRate: number): number {
  return Math.min(2048, 2 ** Math.round(Math.log2(sampleRate * 0.0464)));
}

/** Last sample (excluded) of the window of frame k. */
const frameEnd = (frame: number, sampleRate: number): number => Math.round(frame * sampleRate / AUDIO_ANALYSIS_RATE);

/** Bands narrower than a bin of the short window read a LOW_SCALE times longer one, every LOW_EVERY frames (interpolated between). */
const LOW_SCALE = 4;
const LOW_EVERY = 4;

/** How a band reads the short spectrum (mean of bins [from, to], or the power interpolated at from + t), or the long window (`low`). */
interface BandReading { low: boolean; from: number; to: number; t: number; hz: number }

function bandReadings(sampleRate: number): BandReading[] {
  const size = audioWindowSize(sampleRate);
  const halfBand = 0.5 / (AUDIO_BANDS - 1);
  const binHz = sampleRate / size;
  return Array.from({ length: AUDIO_BANDS }, (_, band): BandReading => {
    const x = band / (AUDIO_BANDS - 1);
    const hz = audioFrequency(x);
    const from = audioFrequency(x - halfBand) / binHz;
    const to = audioFrequency(x + halfBand) / binHz;
    // Narrower than a short bin: one long Hann window centred on the band (DFT at its centre).
    if (to - from < 1) return { low: true, from: 0, to: 0, t: 0, hz };
    return { low: false, from: Math.ceil(from), to: Math.floor(to), t: -1, hz };
  });
}

const lowAnchor = (frame: number): number => Math.floor(frame / LOW_EVERY) * LOW_EVERY;

/** Sound samples [start, end) that the analysis of frames [first, end) reads. */
export function audioFramesSpan(sampleRate: number, first: number, end: number): [number, number] {
  const size = audioWindowSize(sampleRate);
  return [frameEnd(lowAnchor(first), sampleRate) - size * LOW_SCALE, frameEnd(lowAnchor(end - 1) + LOW_EVERY, sampleRate)];
}

/**
 * Analysis passes for a short window of `size` samples (size / 2 complex points in workgroup
 * memory). `mxAnalyzeLow` measures each band narrower than a short bin over a LOW_SCALE times
 * longer Hann window ending at every LOW_EVERY-th frame (one workgroup per anchor and band).
 * `mxAnalyzeFrame` (one workgroup per frame) takes the FFT of the real short window as a half-size
 * complex FFT, then writes the level and the bands, the low ones interpolated between anchors.
 */
export function soundAnalysisWgsl(size: number): string {
  const half = size / 2;
  const db = (value: string, [low, high]: readonly [number, number]): string =>
    `clamp((${value} - (${low.toFixed(1)})) / ${(high - low).toFixed(1)}, 0.0, 1.0)`;
  return /* wgsl */ `struct MxAnalysis { firstFrame: u32, frames: u32, rate: u32, bufferStart: i32, firstAnchor: u32, lowCount: u32, length: u32, pad: u32 };
@group(0) @binding(0) var<uniform> mxA: MxAnalysis;
@group(0) @binding(1) var<storage, read> mxSamples: array<vec2f>;
@group(0) @binding(2) var<storage, read> mxBands: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> mxLow: array<f32>;
@group(0) @binding(4) var<storage, read_write> mxOut: array<f32>;

const N = ${size}u;
const HALF = ${half}u;
const BITS = ${Math.log2(half)}u;
const LONG = ${size * LOW_SCALE}u;
const TAU = 6.283185307;
var<workgroup> mxPartial: array<vec2f, 256>;
var<workgroup> mxZ: array<vec2f, ${half}>;
var<workgroup> mxPower: array<f32, ${half + 1}>;

// Last sample (excluded) of the window of a frame: round(frame * rate / ${AUDIO_ANALYSIS_RATE}).
fn mxFrameEnd(frame: u32) -> i32 { return i32((frame * mxA.rate + ${AUDIO_ANALYSIS_RATE / 2}u) / ${AUDIO_ANALYSIS_RATE}u); }
fn mxSample(index: i32) -> f32 {
  let i = index - mxA.bufferStart;
  if (i < 0 || u32(i) >= mxA.length) { return 0.0; }
  let s = mxSamples[i];
  return 0.5 * (s.x + s.y);
}
fn mxDb(power: f32) -> f32 { return 3.0103 * log2(power + 1e-20); }
fn mxRotate(z: vec2f, angle: f32) -> vec2f {
  let w = vec2f(cos(angle), sin(angle));
  return vec2f(z.x * w.x - z.y * w.y, z.x * w.y + z.y * w.x);
}
fn mxSum(t: u32) {
  for (var s = 128u; s > 0u; s >>= 1u) {
    if (t < s) { mxPartial[t] += mxPartial[t + s]; }
    workgroupBarrier();
  }
}

@compute @workgroup_size(256)
fn mxAnalyzeLow(@builtin(workgroup_id) wg: vec3u, @builtin(local_invocation_index) t: u32) {
  let start = mxFrameEnd(mxA.firstAnchor + ${LOW_EVERY}u * wg.x) - i32(LONG);
  let band = mxBands[u32(mxLow[wg.y])];
  let cycles = band.y / f32(mxA.rate);
  var sum = vec2f(0.0);
  for (var n = t; n < LONG; n += 256u) {
    let x = mxSample(start + i32(n)) * (0.5 - 0.5 * cos(TAU * f32(n) / f32(LONG)));
    let phase = TAU * fract(cycles * f32(n));
    sum += x * vec2f(cos(phase), -sin(phase));
  }
  mxPartial[t] = sum;
  workgroupBarrier();
  mxSum(t);
  if (t == 0u) {
    let x = mxPartial[0] * (4.0 / f32(LONG));
    mxLow[mxA.lowCount + wg.x * mxA.lowCount + wg.y] = dot(x, x);
  }
}

@compute @workgroup_size(256)
fn mxAnalyzeFrame(@builtin(workgroup_id) wg: vec3u, @builtin(local_invocation_index) t: u32) {
  let frame = mxA.firstFrame + wg.x;
  let start = mxFrameEnd(frame) - i32(N);
  // Even samples become the real parts, odd samples the imaginary parts, in bit-reversed order.
  var energy = 0.0;
  for (var m = t; m < HALF; m += 256u) {
    let a = mxSample(start + i32(2u * m));
    let b = mxSample(start + i32(2u * m + 1u));
    energy += a * a + b * b;
    let w = 0.5 - 0.5 * cos(TAU * vec2f(f32(2u * m), f32(2u * m + 1u)) / f32(N));
    mxZ[reverseBits(m) >> (32u - BITS)] = vec2f(a, b) * w;
  }
  mxPartial[t] = vec2f(energy, 0.0);
  workgroupBarrier();
  for (var len = 2u; len <= HALF; len <<= 1u) {
    let span = len >> 1u;
    for (var j = t; j < HALF / 2u; j += 256u) {
      let k = j % span;
      let a = (j / span) * len + k;
      let x = mxRotate(mxZ[a + span], -TAU * f32(k) / f32(len));
      let z = mxZ[a];
      mxZ[a + span] = z - x;
      mxZ[a] = z + x;
    }
    workgroupBarrier();
  }
  // X[k] = (Z[k] + conj Z[HALF - k]) / 2 + e^(-2πik / N) (Z[k] - conj Z[HALF - k]) / 2i; the Hann sum is N / 2.
  for (var k = t; k <= HALF; k += 256u) {
    let z = mxZ[k % HALF];
    let c = mxZ[(HALF - k) % HALF] * vec2f(1.0, -1.0);
    let x = 0.5 * (z + c) + mxRotate(0.5 * vec2f(z.y - c.y, c.x - z.x), -TAU * f32(k) / f32(N)) ;
    mxPower[k] = dot(x, x) * (16.0 / f32(N * N));
  }
  mxSum(t);
  let out = wg.x * ${AUDIO_FRAME_VALUES}u;
  if (t == 0u) {
    // RMS of the window, 0 dB for a full-scale sine.
    mxOut[out] = ${db('mxDb(2.0 * mxPartial[0].x / f32(N))', AUDIO_LEVEL_DB)};
  }
  if (t < ${AUDIO_BANDS}u) {
    let band = mxBands[t];
    var power = 0.0;
    if (band.w >= 0.0) {
      // Long window: anchors around the frame.
      let anchor = (frame - mxA.firstAnchor) / ${LOW_EVERY}u;
      let i = mxA.lowCount + anchor * mxA.lowCount + u32(band.w);
      power = mix(mxLow[i], mxLow[i + mxA.lowCount], f32(frame % ${LOW_EVERY}u) / ${LOW_EVERY}.0);
    } else {
      var count = 0.0;
      for (var k = u32(band.x); k <= min(u32(band.z), HALF); k++) {
        power += mxPower[k];
        count += 1.0;
      }
      power = select(0.0, power / count, count > 0.0);
    }
    mxOut[out + 1u + t] = ${db('mxDb(power)', AUDIO_SPECTRUM_DB)};
  }
}
`;
}

interface AnalysisPipelines { layout: GPUBindGroupLayout; low: GPUComputePipeline; frame: GPUComputePipeline }
const pipelineCache = new WeakMap<GPUDevice, Map<number, Promise<AnalysisPipelines>>>();

function analysisPipelines(device: GPUDevice, size: number): Promise<AnalysisPipelines> {
  let bySize = pipelineCache.get(device);
  if (!bySize) pipelineCache.set(device, bySize = new Map());
  let pipelines = bySize.get(size);
  if (!pipelines) {
    pipelines = (async () => {
      const module = device.createShaderModule({ label: 'sound analysis', code: soundAnalysisWgsl(size) });
      const errors = (await module.getCompilationInfo()).messages.filter(message => message.type === 'error');
      if (errors.length) throw new Error(`Sound analysis WGSL: ${errors.map(message => `line ${message.lineNum}: ${message.message}`).join(' | ')}`);
      const storage = (type: GPUBufferBindingType) => ({ visibility: GPUShaderStage.COMPUTE, buffer: { type } });
      const layout = device.createBindGroupLayout({
        label: 'sound analysis',
        entries: [
          { binding: 0, ...storage('uniform') }, { binding: 1, ...storage('read-only-storage') }, { binding: 2, ...storage('read-only-storage') },
          { binding: 3, ...storage('storage') }, { binding: 4, ...storage('storage') },
        ],
      });
      const pipelineLayout = device.createPipelineLayout({ label: 'sound analysis', bindGroupLayouts: [layout] });
      const [low, frame] = await Promise.all(['mxAnalyzeLow', 'mxAnalyzeFrame'].map(entryPoint =>
        device.createComputePipelineAsync({ label: `sound analysis ${entryPoint}`, layout: pipelineLayout, compute: { module, entryPoint } })));
      return { layout, low: low!, frame: frame! };
    })();
    bySize.set(size, pipelines);
    pipelines.catch(() => bySize.delete(size));
  }
  return pipelines;
}

/** Frames rendered and analysed at once. */
const CHUNK_FRAMES = AUDIO_ANALYSIS_RATE * 8;

/** Renders the sound and analyses it on the GPU, chunk by chunk. */
export async function analyzeSoundShader(renderer: SoundShaderRenderer): Promise<SoundAnalysis> {
  const { device, sound } = renderer;
  const rate = sound.sampleRate;
  const size = audioWindowSize(rate);
  const frames = audioAnalysisFrames(sound);
  const data = new Float32Array(frames * AUDIO_FRAME_VALUES);
  const { layout, low, frame } = await analysisPipelines(device, size);
  const readings = bandReadings(rate);
  const lowBands = readings.flatMap((reading, band) => (reading.low ? [band] : []));
  // Band records (from, hz, to, long-window index or -1); the low buffer starts with the band numbers.
  const bands = new Float32Array(readings.flatMap(reading =>
    [reading.from, reading.hz, reading.to, reading.low ? lowBands.indexOf(readings.indexOf(reading)) : -1]));
  const anchorsPerChunk = CHUNK_FRAMES / LOW_EVERY + 2;
  const maxSamples = audioFramesSpan(rate, 0, CHUNK_FRAMES).reduce((a, b) => b - a) + 8;
  const buffer = (label: string, bytes: number, usage: number): GPUBuffer => device.createBuffer({ label, size: Math.max(16, bytes), usage });
  const params = buffer('sound analysis params', 32, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
  const samples = buffer('sound analysis samples', maxSamples * 8, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
  const bandBuffer = buffer('sound analysis bands', bands.byteLength, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
  const lowBuffer = buffer('sound analysis low bands', (1 + anchorsPerChunk) * lowBands.length * 4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
  const output = buffer('sound analysis output', CHUNK_FRAMES * AUDIO_FRAME_VALUES * 4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC);
  const readback = buffer('sound analysis readback', CHUNK_FRAMES * AUDIO_FRAME_VALUES * 4, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST);
  try {
    device.queue.writeBuffer(bandBuffer, 0, bands);
    device.queue.writeBuffer(lowBuffer, 0, new Float32Array(lowBands));
    const group = device.createBindGroup({
      layout, entries: [params, samples, bandBuffer, lowBuffer, output].map((resource, binding) => ({ binding, resource: { buffer: resource } })),
    });
    for (let first = 0; first < frames; first += CHUNK_FRAMES) {
      const end = Math.min(frames, first + CHUNK_FRAMES);
      const [from, to] = audioFramesSpan(rate, first, end);
      const start = Math.max(0, from);
      const stereo = await renderer.render(start, to - start);
      device.queue.writeBuffer(samples, 0, stereo);
      const firstAnchor = lowAnchor(first);
      const anchors = (lowAnchor(end - 1) - firstAnchor) / LOW_EVERY + 2;
      const uniforms = new DataView(new ArrayBuffer(32));
      [first, end - first, rate].forEach((value, i) => uniforms.setUint32(i * 4, value, true));
      uniforms.setInt32(12, start, true);
      [firstAnchor, lowBands.length, stereo.length / 2].forEach((value, i) => uniforms.setUint32(16 + i * 4, value, true));
      device.queue.writeBuffer(params, 0, uniforms.buffer);
      device.pushErrorScope('validation');
      const encoder = device.createCommandEncoder({ label: 'sound analysis' });
      const pass = encoder.beginComputePass({ label: 'sound analysis' });
      pass.setBindGroup(0, group);
      if (lowBands.length) {
        pass.setPipeline(low);
        pass.dispatchWorkgroups(anchors, lowBands.length);
      }
      pass.setPipeline(frame);
      pass.dispatchWorkgroups(end - first);
      pass.end();
      encoder.copyBufferToBuffer(output, 0, readback, 0, (end - first) * AUDIO_FRAME_VALUES * 4);
      device.queue.submit([encoder.finish()]);
      const error = await device.popErrorScope();
      if (error) throw new Error(`Sound analysis: ${error.message}`);
      await readback.mapAsync(GPUMapMode.READ, 0, (end - first) * AUDIO_FRAME_VALUES * 4);
      data.set(new Float32Array(readback.getMappedRange(0, (end - first) * AUDIO_FRAME_VALUES * 4)), first * AUDIO_FRAME_VALUES);
      readback.unmap();
    }
  } finally {
    for (const resource of [params, samples, bandBuffer, lowBuffer, output, readback]) resource.destroy();
  }
  return { frames, data };
}

const analyses = new WeakMap<GPUDevice, Map<string, Promise<SoundAnalysis>>>();
/** Analyses kept per device (scene rebuilds and scripts reuse them). */
const CACHED_ANALYSES = 4;

/** The analysis of a sound on a device, computed once for identical sounds. */
export function soundAnalysis(device: GPUDevice, sound: SoundShaderDefinition): Promise<SoundAnalysis> {
  let byDevice = analyses.get(device);
  if (!byDevice) analyses.set(device, byDevice = new Map());
  const key = JSON.stringify(sound);
  let analysis = byDevice.get(key);
  if (analysis) byDevice.delete(key);
  else {
    analysis = soundShaderRenderer(device, sound).then(analyzeSoundShader);
    analysis.catch(() => byDevice.delete(key));
  }
  byDevice.set(key, analysis);
  for (const oldest of byDevice.keys()) {
    if (byDevice.size <= CACHED_ANALYSES) break;
    byDevice.delete(oldest);
  }
  return analysis;
}

function audioValue(analysis: SoundAnalysis, time: number, index: number): number {
  const x = time * AUDIO_ANALYSIS_RATE;
  if (!Number.isFinite(x)) return 0;
  const frame = Math.floor(x);
  const at = (k: number): number => (k >= 0 && k < analysis.frames ? analysis.data[k * AUDIO_FRAME_VALUES + index]! : 0);
  const a = at(frame);
  return a + (at(frame + 1) - a) * (x - frame);
}

/** Level at `time` seconds in [0, 1] (linear between frames), like WGSL audioLevel. */
export function audioLevelAt(analysis: SoundAnalysis, time: number): number {
  return audioValue(analysis, time, 0);
}

/** Spectrum at `time` seconds and position x in [0, 1] (linear between frames and bands), like WGSL audioSpectrum. */
export function audioSpectrumAt(analysis: SoundAnalysis, time: number, x: number): number {
  const band = Math.min(1, Math.max(0, Number.isFinite(x) ? x : 0)) * (AUDIO_BANDS - 1);
  const low = Math.min(Math.floor(band), AUDIO_BANDS - 2);
  const a = audioValue(analysis, time, 1 + low);
  return a + (audioValue(analysis, time, 2 + low) - a) * (band - low);
}

/** Analysis values in grid cells (AUDIO_FRAME_CELLS vec4 per frame). */
export function audioRegionData(analysis: SoundAnalysis): Float32Array {
  const data = new Float32Array(analysis.frames * AUDIO_FRAME_CELLS * 4);
  for (let frame = 0; frame < analysis.frames; frame++) {
    data.set(analysis.data.subarray(frame * AUDIO_FRAME_VALUES, (frame + 1) * AUDIO_FRAME_VALUES), frame * AUDIO_FRAME_CELLS * 4);
  }
  return data;
}

/**
 * `audioLevel(time)` and `audioSpectrum(time, x)` over a sound's analysis in `mxGrid` (declared by
 * the host shader), interpolated like audioLevelAt / audioSpectrumAt.
 */
export function audioHelpersWgsl(region: AudioRegion): string {
  const stride = AUDIO_FRAME_CELLS * 4;
  return /* wgsl */ `fn mxAudioAt(frame: i32, i: u32) -> f32 {
  if (frame < 0 || frame >= ${region.frames}) { return 0.0; }
  let index = u32(frame) * ${stride}u + i;
  return bitcast<vec4f>(mxGrid[${region.base}u + index / 4u])[index % 4u];
}
fn mxAudio(time: f32, i: u32) -> f32 {
  let x = time * ${AUDIO_ANALYSIS_RATE}.0;
  let f = floor(x);
  var v = vec2f(0.0);
  // One load call site: drivers that inline every call keep the helper small.
  for (var k = 0; k < 2; k++) { v[k] = mxAudioAt(i32(f) + k, i); }
  return mix(v.x, v.y, x - f);
}
fn audioLevel(time: f32) -> f32 { return mxAudio(time, 0u); }
fn audioSpectrum(time: f32, x: f32) -> f32 {
  let b = clamp(x, 0.0, 1.0) * ${AUDIO_BANDS - 1}.0;
  let lo = min(u32(b), ${AUDIO_BANDS - 2}u);
  var v = vec2f(0.0);
  for (var k = 0u; k < 2u; k++) { v[k] = mxAudio(time, 1u + lo + k); }
  return mix(v.x, v.y, b - f32(lo));
}
`;
}
