export type ScoreAudioWaveform = 'sine' | 'triangle' | 'square';

export interface ScoreAudioNote {
  time: number;
  duration: number;
  midi: number;
  velocity: number;
}

export interface ScoreAudioDefinition {
  notes: ScoreAudioNote[];
  waveform: ScoreAudioWaveform;
}

const SAMPLE_RATE = 48_000;
const MAX_DURATION_SECONDS = 180;

export function createScoreAudioDefinition(animation: unknown, waveform: unknown = 'sine'): ScoreAudioDefinition {
  if (waveform !== 'sine' && waveform !== 'triangle' && waveform !== 'square') {
    throw new Error('waveform must be sine, triangle or square.');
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
  return { notes: events, waveform };
}

function scheduleNotes(
  context: BaseAudioContext,
  score: ScoreAudioDefinition,
  scoreStart: number,
  baseTime: number,
  scoreEnd: number,
): { master: GainNode; voices: Array<{ oscillator: OscillatorNode; endTime: number }> } {
  const master = context.createGain();
  master.gain.value = 0.22;
  master.connect(context.destination);
  const voices: Array<{ oscillator: OscillatorNode; endTime: number }> = [];
  for (const note of score.notes) {
    const noteEnd = Math.min(note.time + note.duration, scoreEnd);
    if (noteEnd <= scoreStart) continue;
    const startTime = baseTime + Math.max(note.time, scoreStart) - scoreStart;
    const endTime = baseTime + noteEnd - scoreStart;
    const duration = endTime - startTime;
    const attack = Math.min(0.012, duration * 0.25);
    const release = Math.min(0.045, duration * 0.5);
    const oscillator = context.createOscillator();
    const envelope = context.createGain();
    oscillator.type = score.waveform;
    oscillator.frequency.setValueAtTime(440 * 2 ** ((note.midi - 69) / 12), startTime);
    envelope.gain.setValueAtTime(0, startTime);
    const peak = 0.28 * note.velocity;
    envelope.gain.linearRampToValueAtTime(peak, startTime + attack);
    envelope.gain.setValueAtTime(peak, endTime - release);
    envelope.gain.linearRampToValueAtTime(0, endTime);
    oscillator.connect(envelope);
    envelope.connect(master);
    oscillator.start(startTime);
    oscillator.stop(endTime);
    voices.push({ oscillator, endTime });
  }
  return { master, voices };
}

export class ScoreAudioPlayback {
  readonly #score: ScoreAudioDefinition;
  #context: AudioContext | undefined;
  #master: GainNode | undefined;
  #voices: Array<{ oscillator: OscillatorNode; endTime: number }> = [];
  #scoreStart = 0;
  #contextStart = 0;
  #playing = false;

  constructor(score: ScoreAudioDefinition) {
    this.#score = score;
  }

  get playing(): boolean {
    return this.#playing;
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
    this.#playing = false;
    this.#stopVoices();
    await context.resume();
    this.#scoreStart = scoreTime;
    this.#contextStart = context.currentTime + 0.025;
    const scheduled = scheduleNotes(this.#context, this.#score, scoreTime, this.#contextStart, MAX_DURATION_SECONDS);
    this.#master = scheduled.master;
    this.#voices = scheduled.voices;
    for (const voice of this.#voices) {
      voice.oscillator.addEventListener('ended', () => {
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
  }

  #stopVoices(): void {
    const context = this.#context;
    if (!context) return;
    const now = context.currentTime;
    if (this.#master) {
      this.#master.gain.cancelScheduledValues(now);
      this.#master.gain.setValueAtTime(this.#master.gain.value, now);
      this.#master.gain.linearRampToValueAtTime(0, now + 0.012);
      this.#master = undefined;
    }
    for (const voice of this.#voices) {
      if (now < voice.endTime) voice.oscillator.stop(now + 0.012);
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
  scheduleNotes(context, score, start, 0, start + duration);
  return context.startRendering();
}
