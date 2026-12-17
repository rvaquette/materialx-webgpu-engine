export type ScoreAudioWaveform = 'sine' | 'triangle' | 'square' | 'piano' | 'organ' | 'sax';
export const SCORE_AUDIO_WAVEFORMS: readonly ScoreAudioWaveform[] = ['sine', 'triangle', 'square', 'piano', 'organ', 'sax'];

export interface ScoreAudioNote {
  time: number;
  duration: number;
  midi: number;
  velocity: number;
}

export interface ScoreAudioDefinition {
  notes: ScoreAudioNote[];
  waveform: ScoreAudioWaveform;
  /** Wet level of the synthetic room reverberation, from 0 (dry) to 1. */
  reverb: number;
  /**
   * Recorded notes, as audio file URLs by MIDI pitch: each note plays the nearest recording,
   * transposed by its playback rate, instead of the synthesized waveform.
   */
  samples?: Readonly<Record<number, string>>;
}

const SAMPLE_RATE = 48_000;
const MAX_DURATION_SECONDS = 180;

export function createScoreAudioDefinition(
  animation: unknown, waveform: unknown = 'sine', reverb: unknown = 0, samples?: unknown,
): ScoreAudioDefinition {
  if (!SCORE_AUDIO_WAVEFORMS.includes(waveform as ScoreAudioWaveform)) {
    throw new Error('waveform must be sine, triangle, square, piano, organ or sax.');
  }
  if (typeof reverb !== 'number' || !Number.isFinite(reverb) || reverb < 0 || reverb > 1) {
    throw new Error('reverb must be a number from 0 to 1.');
  }
  let sampleUrls: Record<number, string> | undefined;
  if (samples !== undefined) {
    const entries = typeof samples === 'object' && samples !== null && !Array.isArray(samples) ? Object.entries(samples) : [];
    if (!entries.length || entries.length > 128) throw new Error('samples must map 1 to 128 MIDI pitches to audio file URLs.');
    sampleUrls = {};
    for (const [key, url] of entries) {
      const midi = Number(key);
      if (!Number.isInteger(midi) || midi < 0 || midi > 127 || typeof url !== 'string' || !url) {
        throw new Error(`samples["${key}"] must map a MIDI pitch (0 to 127) to an audio file URL.`);
      }
      sampleUrls[midi] = url;
    }
  }
  if (typeof animation !== 'object' || animation === null || Array.isArray(animation)) {
    throw new Error('scoreAudio expects animation data returned by scoreImage(..., { animation: true }).');
  }
  const { notes } = animation as { notes?: unknown };
  if (!Array.isArray(notes) || notes.length === 0 || notes.length > 100_000) {
    throw new Error('scoreAudio expects between 1 and 100000 notes.');
  }
  const events = notes.map((value, index): ScoreAudioNote => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw new Error(`scoreAudio notes[${index}] must be an object.`);
    }
    const { time, duration, midi, velocity: rawVelocity } = value as Record<string, unknown>;
    const velocity = rawVelocity === undefined ? 1 : rawVelocity;
    if (typeof time !== 'number' || !Number.isFinite(time) || time < 0
      || typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0
      || time + duration > MAX_DURATION_SECONDS
      || typeof midi !== 'number' || !Number.isInteger(midi) || midi < 0 || midi > 127
      || typeof velocity !== 'number' || !Number.isFinite(velocity) || velocity < 0 || velocity > 1) {
      throw new Error(`scoreAudio notes[${index}] has invalid time, duration, MIDI pitch or normalized velocity.`);
    }
    return { time, duration, midi, velocity };
  });
  events.sort((a, b) => a.time - b.time || a.midi - b.midi);
  return { notes: events, waveform: waveform as ScoreAudioWaveform, reverb, ...(sampleUrls ? { samples: sampleUrls } : {}) };
}

type SampleBank = Array<{ midi: number; buffer: AudioBuffer }>;
/** Recordings peak around 0.12: brings them to the level of the synthesized timbres. */
const SAMPLE_GAIN = 3;
const decodedSamples = new Map<string, Promise<AudioBuffer>>();

/** Decodes the score's recordings once per URL; an offline context decodes without a user gesture. */
async function loadSamples(score: ScoreAudioDefinition): Promise<SampleBank | undefined> {
  if (!score.samples) return undefined;
  const Offline = globalThis.OfflineAudioContext;
  if (!Offline) throw new Error('OfflineAudioContext is unavailable; score samples cannot be decoded.');
  return Promise.all(Object.entries(score.samples).map(async ([midi, url]) => {
    let decoded = decodedSamples.get(url);
    if (!decoded) {
      decoded = fetch(url).then(async response => {
        if (!response.ok) throw new Error(`Score sample ${url}: HTTP ${response.status}.`);
        return new Offline(1, 1, SAMPLE_RATE).decodeAudioData(await response.arrayBuffer());
      });
      decodedSamples.set(url, decoded);
      decoded.catch(() => decodedSamples.delete(url));
    }
    return { midi: Number(midi), buffer: await decoded };
  }));
}

const PIANO_PARTIALS = [0, 1, 0.55, 0.32, 0.22, 0.14, 0.1, 0.07, 0.05, 0.035, 0.025, 0.018, 0.012];
/** Pipe organ principal registration: 8' + 4' + 2 2/3' + 2' + 1 3/5' + 1' ranks. */
const ORGAN_PARTIALS = [0, 1, 0.62, 0.34, 0.42, 0.12, 0.2, 0, 0.16];
/** Conical-bore reed: all harmonics, strong low partials and a slowly falling bright tail. */
const SAX_PARTIALS = [0, 1, 0.9, 0.62, 0.55, 0.42, 0.33, 0.27, 0.2, 0.16, 0.12, 0.09, 0.07, 0.05, 0.04, 0.03];

/** Deterministic stereo room impulse: decaying noise, so exported audio is reproducible. */
function roomImpulse(context: BaseAudioContext, seconds = 1.8): AudioBuffer {
  const length = Math.ceil(seconds * context.sampleRate);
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

function scheduleNotes(
  context: BaseAudioContext,
  score: ScoreAudioDefinition,
  scoreStart: number,
  baseTime: number,
  scoreEnd: number,
  destination: AudioNode = context.destination,
  bank?: SampleBank,
): { master: GainNode; voices: Array<{ source: AudioScheduledSourceNode; endTime: number }> } {
  const master = context.createGain();
  master.gain.value = 0.22;
  master.connect(destination);
  if (score.reverb > 0) {
    const room = context.createConvolver();
    room.normalize = true;
    room.buffer = roomImpulse(context);
    const wet = context.createGain();
    wet.gain.value = score.reverb;
    master.connect(room);
    room.connect(wet);
    wet.connect(destination);
  }
  const piano = score.waveform === 'piano'
    ? context.createPeriodicWave(new Float32Array(PIANO_PARTIALS.length), Float32Array.from(PIANO_PARTIALS))
    : undefined;
  const organ = score.waveform === 'organ'
    ? context.createPeriodicWave(new Float32Array(ORGAN_PARTIALS.length), Float32Array.from(ORGAN_PARTIALS))
    : undefined;
  const sax = score.waveform === 'sax'
    ? context.createPeriodicWave(new Float32Array(SAX_PARTIALS.length), Float32Array.from(SAX_PARTIALS))
    : undefined;
  const voices: Array<{ source: AudioScheduledSourceNode; endTime: number }> = [];
  for (const note of score.notes) {
    const noteEnd = Math.min(note.time + note.duration, scoreEnd);
    if (noteEnd <= scoreStart) continue;
    const startTime = baseTime + Math.max(note.time, scoreStart) - scoreStart;
    const endTime = baseTime + noteEnd - scoreStart;
    const duration = endTime - startTime;
    if (bank) {
      const sample = bank.reduce((best, entry) => Math.abs(entry.midi - note.midi) < Math.abs(best.midi - note.midi) ? entry : best);
      const length = sample.buffer.duration;
      const rate = 2 ** ((note.midi - sample.midi) / 12);
      const source = context.createBufferSource();
      source.buffer = sample.buffer;
      source.playbackRate.value = rate;
      // A note held beyond its recording loops the recording's sustained part.
      let offset = Math.max(0, scoreStart - note.time) * rate;
      if (note.duration * rate > length - 0.05) {
        source.loop = true;
        source.loopStart = Math.min(1, length * 0.4);
        source.loopEnd = length - 0.02;
        if (offset > source.loopEnd) offset = source.loopStart + (offset - source.loopStart) % (source.loopEnd - source.loopStart);
      } else if (offset >= length) {
        continue;
      }
      const envelope = context.createGain();
      const peak = SAMPLE_GAIN * note.velocity;
      envelope.gain.setValueAtTime(0, startTime);
      envelope.gain.linearRampToValueAtTime(peak, startTime + 0.005);
      envelope.gain.setValueAtTime(peak, Math.max(startTime + 0.005, endTime));
      envelope.gain.setTargetAtTime(0, Math.max(startTime + 0.005, endTime), 0.05);
      source.connect(envelope);
      envelope.connect(master);
      const stopTime = endTime + 0.4;
      source.start(startTime, offset);
      source.stop(stopTime);
      voices.push({ source, endTime: stopTime });
      continue;
    }
    const frequency = 440 * 2 ** ((note.midi - 69) / 12);
    const oscillator = context.createOscillator();
    const envelope = context.createGain();
    oscillator.frequency.setValueAtTime(frequency, startTime);
    envelope.gain.setValueAtTime(0, startTime);
    let stopTime = endTime;
    if (piano) {
      // Struck string: fast attack, pitch-dependent decay, damped at the written end, darker as it rings.
      oscillator.setPeriodicWave(piano);
      const peak = 0.32 * note.velocity;
      const decay = Math.min(2.5, Math.max(0.35, 1.1 * 2 ** (-(note.midi - 60) / 18)));
      envelope.gain.linearRampToValueAtTime(peak, startTime + 0.004);
      envelope.gain.setTargetAtTime(0, startTime + 0.004, decay);
      envelope.gain.setTargetAtTime(0, endTime, 0.06);
      stopTime = endTime + 0.4;
      const tone = context.createBiquadFilter();
      tone.type = 'lowpass';
      tone.frequency.setValueAtTime(Math.min(16_000, frequency * 10), startTime);
      tone.frequency.setTargetAtTime(Math.min(16_000, frequency * 3), startTime, 0.25);
      oscillator.connect(tone);
      tone.connect(envelope);
    } else if (sax) {
      // Blown reed: the pitch scoops up into the note, the tone opens with the breath, a
      // vibrato grows on held notes, and the note sustains until released.
      oscillator.setPeriodicWave(sax);
      oscillator.frequency.setValueAtTime(frequency * 0.97, startTime);
      oscillator.frequency.setTargetAtTime(frequency, startTime, 0.018);
      const attack = Math.min(0.045, duration * 0.3);
      const release = Math.min(0.07, duration * 0.4);
      const peak = 0.3 * note.velocity;
      envelope.gain.linearRampToValueAtTime(peak, startTime + attack);
      envelope.gain.setTargetAtTime(peak * 0.82, startTime + attack, 0.12);
      envelope.gain.setValueAtTime(peak * 0.82, Math.max(startTime + attack, endTime - release));
      envelope.gain.linearRampToValueAtTime(0, endTime);
      const tone = context.createBiquadFilter();
      tone.type = 'lowpass';
      tone.Q.value = 1.2;
      tone.frequency.setValueAtTime(Math.min(16_000, frequency * 2), startTime);
      tone.frequency.setTargetAtTime(Math.min(16_000, frequency * (5 + 5 * note.velocity)), startTime, 0.02);
      tone.frequency.setTargetAtTime(Math.min(16_000, frequency * (3 + 4 * note.velocity)), startTime + attack, 0.15);
      if (duration > 0.3) {
        const vibrato = context.createOscillator();
        const depth = context.createGain();
        vibrato.frequency.value = 5.2;
        depth.gain.setValueAtTime(0, startTime);
        depth.gain.setValueAtTime(0, startTime + 0.18);
        depth.gain.linearRampToValueAtTime(frequency * 0.006, Math.min(endTime, startTime + 0.6));
        vibrato.connect(depth);
        depth.connect(oscillator.frequency);
        vibrato.start(startTime);
        vibrato.stop(endTime);
        voices.push({ source: vibrato, endTime });
      }
      oscillator.connect(tone);
      tone.connect(envelope);
    } else {
      // Organ pipes speak more slowly than a plucked oscillator and sustain until released.
      const attack = Math.min(organ ? 0.035 : 0.012, duration * 0.25);
      const release = Math.min(organ ? 0.08 : 0.045, duration * 0.5);
      if (organ) oscillator.setPeriodicWave(organ);
      else oscillator.type = score.waveform as OscillatorType;
      const peak = 0.28 * note.velocity;
      envelope.gain.linearRampToValueAtTime(peak, startTime + attack);
      envelope.gain.setValueAtTime(peak, endTime - release);
      envelope.gain.linearRampToValueAtTime(0, endTime);
      oscillator.connect(envelope);
    }
    envelope.connect(master);
    oscillator.start(startTime);
    oscillator.stop(stopTime);
    voices.push({ source: oscillator, endTime: stopTime });
  }
  return { master, voices };
}

export class ScoreAudioPlayback {
  readonly #score: ScoreAudioDefinition;
  #context: AudioContext | undefined;
  #output: GainNode | undefined;
  #master: GainNode | undefined;
  #voices: Array<{ source: AudioScheduledSourceNode; endTime: number }> = [];
  #scoreStart = 0;
  #contextStart = 0;
  #playing = false;
  #muted = false;
  readonly #samples: Promise<SampleBank | undefined>;

  constructor(score: ScoreAudioDefinition) {
    this.#score = score;
    // Recordings load ahead of the first Play; a failure is reported when playback starts.
    this.#samples = loadSamples(score);
    this.#samples.catch(() => {});
  }

  get playing(): boolean {
    return this.#playing;
  }

  /** Silences the playback without stopping it: the score clock keeps driving the animation. */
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
      ? this.#scoreStart + Math.max(0, this.#context.currentTime - this.#contextStart)
      : this.#scoreStart;
  }

  async play(scoreTime: number): Promise<void> {
    if (!Number.isFinite(scoreTime) || scoreTime < 0 || scoreTime > MAX_DURATION_SECONDS) {
      throw new Error('Audio playback time is outside the supported range.');
    }
    const Context = globalThis.AudioContext;
    if (!Context) throw new Error('AudioContext is unavailable; score playback cannot continue.');
    const context = this.#context ??= new Context();
    if (!this.#output) {
      this.#output = context.createGain();
      this.#output.gain.value = this.#muted ? 0 : 1;
      this.#output.connect(context.destination);
    }
    this.#playing = false;
    this.#stopVoices();
    await context.resume();
    const bank = await this.#samples;
    this.#scoreStart = scoreTime;
    this.#contextStart = context.currentTime + 0.025;
    const scheduled = scheduleNotes(context, this.#score, scoreTime, this.#contextStart, MAX_DURATION_SECONDS, this.#output, bank);
    this.#master = scheduled.master;
    this.#voices = scheduled.voices;
    for (const voice of this.#voices) {
      voice.source.addEventListener('ended', () => {
        this.#voices = this.#voices.filter(current => current !== voice);
      }, { once: true });
    }
    this.#playing = true;
  }

  pause(): number {
    const time = this.time;
    this.#stopVoices();
    this.#scoreStart = time;
    this.#playing = false;
    return time;
  }

  async close(): Promise<void> {
    this.pause();
    if (this.#context && this.#context.state !== 'closed') await this.#context.close();
    this.#context = undefined;
    this.#output = undefined;
  }

  #stopVoices(): void {
    const context = this.#context;
    if (!context) return;
    const now = context.currentTime;
    if (this.#master) {
      const master = this.#master;
      master.gain.cancelScheduledValues(now);
      master.gain.setValueAtTime(master.gain.value, now);
      master.gain.linearRampToValueAtTime(0, now + 0.012);
      // Lets the reverberation tail fade, then frees this playback's audio graph.
      setTimeout(() => master.disconnect(), 2500);
      this.#master = undefined;
    }
    for (const voice of this.#voices) {
      if (now < voice.endTime) voice.source.stop(now + 0.012);
    }
    this.#voices = [];
  }
}

export async function renderScoreAudio(
  score: ScoreAudioDefinition,
  start: number,
  duration: number,
): Promise<AudioBuffer> {
  if (!Number.isFinite(start) || start < 0 || !Number.isFinite(duration)
    || duration <= 0 || duration > MAX_DURATION_SECONDS) {
    throw new Error(`Audio export duration must be in (0, ${MAX_DURATION_SECONDS}] seconds.`);
  }
  const Offline = globalThis.OfflineAudioContext;
  if (!Offline) throw new Error('OfflineAudioContext is unavailable; audio video export cannot continue.');
  const frameCount = Math.ceil(duration * SAMPLE_RATE);
  const context = new Offline(2, frameCount, SAMPLE_RATE);
  scheduleNotes(context, score, start, 0, start + duration, context.destination, await loadSamples(score));
  return context.startRendering();
}
