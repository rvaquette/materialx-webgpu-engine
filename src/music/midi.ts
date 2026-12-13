export interface MidiNoteEvent {
  time: number;
  duration: number;
  midi: number;
  velocity: number;
  channel: number;
  track: number;
}

export interface MidiTrack {
  index: number;
  name?: string;
  notes: MidiNoteEvent[];
}

export interface MidiFile {
  tempo: number;
  tempoDefault: boolean;
  tracks: MidiTrack[];
  diagnostics: string[];
}

interface TempoEvent {
  tick: number;
  microsecondsPerQuarter: number;
  track: number;
  order: number;
}

interface PendingNote {
  tick: number;
  velocity: number;
}

interface RawNote extends MidiNoteEvent {
  startTick: number;
  endTick: number;
}

interface RawTrack {
  index: number;
  name?: string;
  notes: RawNote[];
  danglingNotes: number;
}

const MAX_MIDI_BYTES = 16 * 1024 * 1024;
const MAX_TRACKS = 256;
const MAX_EVENTS = 1_000_000;
const DEFAULT_TEMPO = 500_000;

function readU16(bytes: Uint8Array, offset: number): number {
  return bytes[offset]! * 256 + bytes[offset + 1]!;
}

function readU32(bytes: Uint8Array, offset: number): number {
  return bytes[offset]! * 0x1000000 + bytes[offset + 1]! * 0x10000
    + bytes[offset + 2]! * 0x100 + bytes[offset + 3]!;
}

function readVlq(bytes: Uint8Array, cursor: { value: number }, end: number): number {
  let value = 0;
  for (let count = 0; count < 4; count++) {
    if (cursor.value >= end) throw new Error('MIDI: variable-length quantity is truncated.');
    const byte = bytes[cursor.value++]!;
    value = value * 128 + (byte & 0x7f);
    if ((byte & 0x80) === 0) return value;
  }
  throw new Error('MIDI: variable-length quantity exceeds four bytes.');
}

function decodeText(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes).replace(/\0/g, '').trim();
}

function parseTrack(
  bytes: Uint8Array,
  start: number,
  end: number,
  index: number,
  tempoEvents: TempoEvent[],
  eventCounter: { value: number },
): RawTrack {
  const cursor = { value: start };
  let tick = 0;
  let runningStatus = 0;
  let order = 0;
  let name: string | undefined;
  const notes: RawNote[] = [];
  const pending = new Map<string, PendingNote[]>();
  while (cursor.value < end) {
    tick += readVlq(bytes, cursor, end);
    if (!Number.isSafeInteger(tick)) throw new Error('MIDI: accumulated track time is out of range.');
    const first = bytes[cursor.value]!;
    let status: number;
    let firstData: number | undefined;
    if (first >= 0x80) {
      status = first;
      cursor.value++;
      if (status < 0xf0) runningStatus = status;
      else runningStatus = 0;
    } else {
      if (runningStatus === 0) throw new Error('MIDI: running status has no preceding channel event.');
      status = runningStatus;
      firstData = first;
      cursor.value++;
    }

    if (status === 0xff) {
      if (cursor.value >= end) throw new Error('MIDI: meta event type is truncated.');
      const type = bytes[cursor.value++]!;
      const length = readVlq(bytes, cursor, end);
      if (cursor.value + length > end) throw new Error('MIDI: meta event payload is truncated.');
      if (type === 0x03 && name === undefined) name = decodeText(bytes.subarray(cursor.value, cursor.value + length)) || undefined;
      if (type === 0x51) {
        if (length !== 3) throw new Error('MIDI: tempo event must contain three bytes.');
        const microsecondsPerQuarter = readU24(bytes, cursor.value);
        if (microsecondsPerQuarter <= 0) throw new Error('MIDI: tempo must be positive.');
        tempoEvents.push({ tick, microsecondsPerQuarter, track: index, order: order++ });
      }
      cursor.value += length;
      if (type === 0x2f) break;
      continue;
    }

    if (status === 0xf0 || status === 0xf7) {
      const length = readVlq(bytes, cursor, end);
      if (cursor.value + length > end) throw new Error('MIDI: system-exclusive payload is truncated.');
      cursor.value += length;
      continue;
    }

    if (status < 0x80 || status >= 0xf0) throw new Error(`MIDI: unsupported status byte 0x${status.toString(16)}.`);
    const kind = status & 0xf0;
    const channel = status & 0x0f;
    const dataLength = kind === 0xc0 || kind === 0xd0 ? 1 : 2;
    if (cursor.value + dataLength - (firstData === undefined ? 0 : 1) > end) {
      throw new Error('MIDI: channel event payload is truncated.');
    }
    const data1 = firstData ?? bytes[cursor.value++]!;
    const data2 = dataLength === 2 ? bytes[cursor.value++]! : 0;
    if (data1 >= 0x80 || (dataLength === 2 && data2 >= 0x80)) {
      throw new Error('MIDI: malformed channel event.');
    }
    eventCounter.value++;
    if (eventCounter.value > MAX_EVENTS) throw new Error(`MIDI: event limit ${MAX_EVENTS} exceeded.`);

    const key = `${channel}:${data1}`;
    if (kind === 0x90 && data2 > 0) {
      const queue = pending.get(key) ?? [];
      queue.push({ tick, velocity: data2 });
      pending.set(key, queue);
    } else if (kind === 0x80 || (kind === 0x90 && data2 === 0)) {
      const queue = pending.get(key);
      const note = queue?.shift();
      if (note && tick > note.tick) {
        notes.push({
          time: 0,
          duration: 0,
          midi: data1,
          velocity: note.velocity / 127,
          channel,
          track: index,
          startTick: note.tick,
          endTick: tick,
        });
      }
      if (queue?.length === 0) pending.delete(key);
    }
  }
  const danglingNotes = [...pending.values()].reduce((count, queue) => count + queue.length, 0);
  return { index, ...(name ? { name } : {}), notes, danglingNotes };
}

function readU24(bytes: Uint8Array, offset: number): number {
  return bytes[offset]! * 0x10000 + bytes[offset + 1]! * 0x100 + bytes[offset + 2]!;
}

function secondsAtTick(tick: number, ppqn: number, tempos: readonly TempoEvent[]): number {
  let seconds = 0;
  let previousTick = 0;
  let tempo = DEFAULT_TEMPO;
  for (const event of tempos) {
    if (event.tick >= tick) break;
    seconds += (event.tick - previousTick) * tempo / (ppqn * 1_000_000);
    previousTick = event.tick;
    tempo = event.microsecondsPerQuarter;
  }
  return seconds + (tick - previousTick) * tempo / (ppqn * 1_000_000);
}

export function parseMidiFile(bytes: Uint8Array): MidiFile {
  if (bytes.length < 14 || bytes.length > MAX_MIDI_BYTES) {
    throw new Error(`MIDI: file must contain a header and be no larger than ${MAX_MIDI_BYTES} bytes.`);
  }
  if (decodeText(bytes.subarray(0, 4)) !== 'MThd') throw new Error('MIDI: MThd header is missing.');
  const headerLength = readU32(bytes, 4);
  if (headerLength < 6 || 8 + headerLength > bytes.length) throw new Error('MIDI: header length is invalid.');
  const format = readU16(bytes, 8);
  const declaredTracks = readU16(bytes, 10);
  const division = readU16(bytes, 12);
  if (format > 1 || declaredTracks === 0 || declaredTracks > MAX_TRACKS || (format === 0 && declaredTracks !== 1)) {
    throw new Error(`MIDI: format ${format} or track count ${declaredTracks} is unsupported.`);
  }
  if ((division & 0x8000) !== 0 || division === 0) {
    throw new Error('MIDI: SMPTE or zero time division is unsupported; use ticks per quarter note.');
  }

  let offset = 8 + headerLength;
  const tempoEvents: TempoEvent[] = [];
  const eventCounter = { value: 0 };
  const rawTracks: RawTrack[] = [];
  for (let index = 0; index < declaredTracks; index++) {
    if (offset + 8 > bytes.length || decodeText(bytes.subarray(offset, offset + 4)) !== 'MTrk') {
      throw new Error(`MIDI: track ${index + 1} chunk is missing or truncated.`);
    }
    const length = readU32(bytes, offset + 4);
    const start = offset + 8;
    const end = start + length;
    if (end > bytes.length) throw new Error(`MIDI: track ${index + 1} payload is truncated.`);
    rawTracks.push(parseTrack(bytes, start, end, index, tempoEvents, eventCounter));
    offset = end;
  }
  if (offset !== bytes.length) throw new Error('MIDI: unexpected data after the declared tracks.');

  tempoEvents.sort((a, b) => a.tick - b.tick || a.track - b.track || a.order - b.order);
  const deduplicatedTempos = tempoEvents.filter((event, index) =>
    index === tempoEvents.length - 1 || tempoEvents[index + 1]!.tick !== event.tick);
  const initialTempo = deduplicatedTempos.find(event => event.tick === 0)?.microsecondsPerQuarter ?? DEFAULT_TEMPO;
  const unmatchedOn = rawTracks.reduce((count, track) => count + track.danglingNotes, 0);
  const tracks: MidiTrack[] = rawTracks.map(track => {
    const notes = track.notes.map(({ startTick, endTick, ...note }) => {
      const start = secondsAtTick(startTick, division, deduplicatedTempos);
      const end = secondsAtTick(endTick, division, deduplicatedTempos);
      return { ...note, time: start, duration: end - start };
    });
    return { index: track.index, ...(track.name ? { name: track.name } : {}), notes };
  });
  const noteCount = tracks.reduce((count, track) => count + track.notes.length, 0);
  if (!noteCount) throw new Error('MIDI: no complete pitched note events were found.');
  if (unmatchedOn > 0) {
    return {
      tempo: 60_000_000 / initialTempo,
      tempoDefault: !deduplicatedTempos.some(event => event.tick === 0),
      tracks,
      diagnostics: [`${unmatchedOn} MIDI note(s) without note-off were ignored.`],
    };
  }
  return {
    tempo: 60_000_000 / initialTempo,
    tempoDefault: !deduplicatedTempos.some(event => event.tick === 0),
    tracks,
    diagnostics: [],
  };
}

export interface ScoreNoteForMidi {
  time: number;
  duration: number;
  midi: number;
  part: string;
  voice: number;
  velocity?: number;
}

export interface MidiPart {
  id: string;
  name?: string;
}

export interface MidiAlignment<T extends ScoreNoteForMidi = ScoreNoteForMidi> {
  notes: T[];
  diagnostics: string[];
  matched: number;
}

function normalizeName(value: string): string {
  return value.trim().toLowerCase().replace(/[\s_-]+/g, ' ');
}

export function alignMidiNotes<T extends ScoreNoteForMidi>(
  scoreNotes: readonly T[],
  midi: MidiFile,
  parts: readonly MidiPart[],
  durationLimit?: number,
): MidiAlignment<T> {
  const notes = scoreNotes.map(note => ({ ...note }));
  const diagnostics = [...midi.diagnostics];
  const midiNotesByTrack = new Map<number, MidiNoteEvent[]>();
  for (const track of midi.tracks) {
    const events = track.notes
      .filter(event => durationLimit === undefined || event.time < durationLimit)
      .map(event => durationLimit === undefined ? event : {
        ...event,
        duration: Math.min(event.duration, durationLimit - event.time),
      })
      .filter(event => event.duration > 0);
    midiNotesByTrack.set(track.index, events);
  }
  const activeTracks = midi.tracks.filter(track => (midiNotesByTrack.get(track.index)?.length ?? 0) > 0);
  const partIds = [...new Set(notes.map(note => note.part))];
  const partByName = new Map<string, string[]>();
  for (const part of parts) {
    for (const label of [part.id, part.name].filter((value): value is string => Boolean(value))) {
      const key = normalizeName(label);
      const ids = partByName.get(key) ?? [];
      if (!ids.includes(part.id)) ids.push(part.id);
      partByName.set(key, ids);
    }
  }
  const assignments = new Map<number, string>();
  const assignedParts = new Set<string>();
  for (const track of activeTracks) {
    if (!track.name) continue;
    const candidates = partByName.get(normalizeName(track.name));
    if (candidates?.length === 1 && !assignedParts.has(candidates[0]!)) {
      assignments.set(track.index, candidates[0]!);
      assignedParts.add(candidates[0]!);
    }
  }
  const unmatchedTracks = activeTracks.filter(track => !assignments.has(track.index));
  const unmatchedParts = partIds.filter(part => !assignedParts.has(part));
  if (unmatchedTracks.length === unmatchedParts.length && unmatchedTracks.length > 0) {
    unmatchedTracks.forEach((track, index) => {
      assignments.set(track.index, unmatchedParts[index]!);
    });
    diagnostics.push('MIDI tracks without a unique name match were paired to MusicXML parts by track order.');
  }
  const globallyUnmappedTracks = activeTracks.filter(track => !assignments.has(track.index));

  const usedMidi = new Set<MidiNoteEvent>();
  const matchedScore = new Set<number>();
  const matchGroup = (indices: number[], events: MidiNoteEvent[]): void => {
    const scoreByPitch = new Map<number, number[]>();
    for (const index of indices) {
      const pitch = notes[index]!.midi;
      const group = scoreByPitch.get(pitch) ?? [];
      group.push(index);
      scoreByPitch.set(pitch, group);
    }
    const midiByPitch = new Map<number, MidiNoteEvent[]>();
    for (const event of events) {
      if (usedMidi.has(event)) continue;
      const group = midiByPitch.get(event.midi) ?? [];
      group.push(event);
      midiByPitch.set(event.midi, group);
    }
    for (const [pitch, scoreGroup] of scoreByPitch) {
      scoreGroup.sort((a, b) => notes[a]!.time - notes[b]!.time
        || notes[a]!.part.localeCompare(notes[b]!.part) || notes[a]!.voice - notes[b]!.voice);
      const midiGroup = midiByPitch.get(pitch) ?? [];
      midiGroup.sort((a, b) => a.time - b.time || a.track - b.track || a.channel - b.channel);
      for (let index = 0; index < Math.min(scoreGroup.length, midiGroup.length); index++) {
        const scoreIndex = scoreGroup[index]!;
        const event = midiGroup[index]!;
        notes[scoreIndex] = { ...notes[scoreIndex]!, time: event.time, duration: event.duration, velocity: event.velocity };
        matchedScore.add(scoreIndex);
        usedMidi.add(event);
      }
    }
  };

  for (const part of partIds) {
    const events = activeTracks.filter(track => assignments.get(track.index) === part)
      .flatMap(track => midiNotesByTrack.get(track.index) ?? []);
    if (!events.length) continue;
    matchGroup(notes.flatMap((note, index) => note.part === part ? [index] : []), events);
  }

  const remainingScore = notes.flatMap((_, index) => matchedScore.has(index) ? [] : [index]);
  const fallbackTracks = assignments.size === 0 ? activeTracks : globallyUnmappedTracks;
  const fallbackScore = assignments.size === 0
    ? remainingScore
    : remainingScore.filter(index => !assignedParts.has(notes[index]!.part));
  const remainingTracks = fallbackTracks.filter(track =>
    (midiNotesByTrack.get(track.index) ?? []).some(event => !usedMidi.has(event)));
  if (remainingTracks.length > 0 && fallbackScore.length > 0) {
    if (assignments.size === 0 || globallyUnmappedTracks.length > 0) {
      diagnostics.push('Unmapped MIDI parts were matched globally by pitch and note order.');
    }
    matchGroup(fallbackScore, remainingTracks.flatMap(track => midiNotesByTrack.get(track.index) ?? []));
  }

  const unmatchedXml = notes.length - matchedScore.size;
  const unmatchedMidi = activeTracks.flatMap(track => midiNotesByTrack.get(track.index) ?? []).length - usedMidi.size;
  if (unmatchedXml) diagnostics.push(`${unmatchedXml} MusicXML note(s) had no MIDI match and retain MusicXML timing.`);
  if (unmatchedMidi) diagnostics.push(`${unmatchedMidi} MIDI note(s) had no MusicXML position and were ignored.`);
  if (matchedScore.size === 0) throw new Error(`MIDI: no notes matched MusicXML by part and pitch. ${diagnostics.join(' ')}`);
  notes.sort((a, b) => a.time - b.time || a.part.localeCompare(b.part) || a.voice - b.voice || a.midi - b.midi);
  return { notes, diagnostics, matched: matchedScore.size };
}
