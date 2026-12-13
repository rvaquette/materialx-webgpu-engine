import { describe, expect, it } from 'vitest';
import { alignMidiNotes, parseMidiFile, type MidiFile } from '../../src/music/midi.ts';

function vlq(value: number): number[] {
  const bytes = [value & 0x7f];
  for (value >>>= 7; value > 0; value >>>= 7) bytes.unshift((value & 0x7f) | 0x80);
  return bytes;
}

function chunk(name: string, payload: number[]): number[] {
  const length = payload.length;
  return [...new TextEncoder().encode(name), length >>> 24, length >>> 16 & 0xff, length >>> 8 & 0xff, length & 0xff, ...payload];
}

function midiFile(tracks: number[][], format = 1, division = 480): Uint8Array {
  const header = [
    ...new TextEncoder().encode('MThd'), 0, 0, 0, 6,
    format >>> 8, format & 0xff, tracks.length >>> 8, tracks.length & 0xff,
    division >>> 8, division & 0xff,
  ];
  return Uint8Array.from([...header, ...tracks.flatMap(track => chunk('MTrk', track))]);
}

function event(delta: number, ...bytes: number[]): number[] {
  return [...vlq(delta), ...bytes];
}

function tempo(tickDelta: number, micros: number): number[] {
  return event(tickDelta, 0xff, 0x51, 0x03, micros >>> 16, micros >>> 8 & 0xff, micros & 0xff);
}

describe('Standard MIDI file import', () => {
  it('parses track names, running status, velocities, and tempo changes into seconds', () => {
    const name = [...new TextEncoder().encode('Piano')];
    const conductor = [...tempo(0, 500_000), ...tempo(480, 1_000_000), ...event(0, 0xff, 0x2f, 0)];
    const performance = [
      ...event(0, 0xff, 0x03, ...vlq(name.length), ...name),
      ...event(0, 0x90, 60, 100),
      ...event(0, 61, 64),
      ...event(480, 0x80, 60, 0),
      ...event(0, 61, 0),
      ...event(0, 0x90, 62, 80),
      ...event(480, 0x90, 62, 0),
      ...event(0, 0xff, 0x2f, 0),
    ];
    const parsed = parseMidiFile(midiFile([conductor, performance]));
    expect(parsed.tempo).toBe(120);
    expect(parsed.tempoDefault).toBe(false);
    expect(parsed.tracks[1]?.name).toBe('Piano');
    expect(parsed.tracks[1]?.notes).toMatchObject([
      { time: 0, duration: 0.5, midi: 60, velocity: 100 / 127, channel: 0 },
      { time: 0, duration: 0.5, midi: 61, velocity: 64 / 127, channel: 0 },
      { time: 0.5, duration: 1, midi: 62, velocity: 80 / 127, channel: 0 },
    ]);
  });

  it('aligns by part, pitch, and occurrence order while reporting unmatched events', () => {
    const scoreNotes = [
      { x: 0.1, y: 0.2, time: 0, duration: 0.5, midi: 60, part: 'P1', voice: 1 },
      { x: 0.2, y: 0.3, time: 0.5, duration: 0.5, midi: 60, part: 'P1', voice: 1 },
      { x: 0.3, y: 0.4, time: 0, duration: 1, midi: 62, part: 'P2', voice: 1 },
      { x: 0.4, y: 0.5, time: 1.5, duration: 0.5, midi: 67, part: 'P2', voice: 1 },
    ];
    const midi: MidiFile = {
      tempo: 90,
      tempoDefault: false,
      tracks: [
        { index: 0, name: 'Piano', notes: [
          { time: 0.2, duration: 0.4, midi: 60, velocity: 0.5, channel: 0, track: 0 },
          { time: 0.8, duration: 0.3, midi: 60, velocity: 1, channel: 0, track: 0 },
          { time: 1, duration: 0.2, midi: 65, velocity: 0.8, channel: 0, track: 0 },
        ] },
        { index: 1, name: 'Voice', notes: [
          { time: 0.25, duration: 0.6, midi: 62, velocity: 0.75, channel: 1, track: 1 },
        ] },
      ],
      diagnostics: [],
    };
    const result = alignMidiNotes(scoreNotes, midi, [
      { id: 'P1', name: 'Piano' }, { id: 'P2', name: 'Voice' },
    ]);
    expect(result.notes).toMatchObject([
      { time: 0.2, duration: 0.4, midi: 60, velocity: 0.5, x: 0.1 },
      { time: 0.25, duration: 0.6, midi: 62, velocity: 0.75, x: 0.3 },
      { time: 0.8, duration: 0.3, midi: 60, velocity: 1, x: 0.2 },
      { time: 1.5, duration: 0.5, midi: 67, x: 0.4 },
    ]);
    expect(result.matched).toBe(3);
    expect(result.diagnostics).toContain('1 MusicXML note(s) had no MIDI match and retain MusicXML timing.');
    expect(result.diagnostics).toContain('1 MIDI note(s) had no MusicXML position and were ignored.');
  });

  it('uses track order when names are missing and clips events to the excerpt', () => {
    const result = alignMidiNotes([
      { time: 0, duration: 1, midi: 60, part: 'P1', voice: 1 },
    ], {
      tempo: 120,
      tempoDefault: true,
      tracks: [{ index: 0, notes: [
        { time: 0.2, duration: 0.8, midi: 60, velocity: 0.6, channel: 0, track: 0 },
      ] }],
      diagnostics: [],
    }, [{ id: 'P1' }], 0.5);
    expect(result.notes[0]).toMatchObject({ time: 0.2, duration: 0.3, velocity: 0.6 });
    expect(result.diagnostics).toContain('MIDI tracks without a unique name match were paired to MusicXML parts by track order.');
  });

  it('rejects malformed or unsupported SMF data and reports incomplete note pairs', () => {
    expect(() => parseMidiFile(new Uint8Array())).toThrow(/header/);
    expect(() => parseMidiFile(midiFile([[...event(0, 0xff, 0x2f, 0)]], 0, 0xe728))).toThrow(/SMPTE/);
    expect(() => parseMidiFile(midiFile([[...event(0, 0x90, 60, 100), ...event(0, 0xff, 0x2f, 0)]], 0)))
      .toThrow(/no complete pitched note/);
    const parsed = parseMidiFile(midiFile([[
      ...event(0, 0x90, 60, 100),
      ...event(120, 0x90, 60, 0),
      ...event(0, 0x90, 62, 100),
      ...event(0, 0xff, 0x2f, 0),
    ]], 0));
    expect(parsed.tracks[0]?.notes).toHaveLength(1);
    expect(parsed.diagnostics).toEqual(['1 MIDI note(s) without note-off were ignored.']);
  });
});
