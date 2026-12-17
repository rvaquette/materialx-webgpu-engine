import { expect, test } from '@playwright/test';

test('MusicXML score image is rendered and malformed XML is rejected', async ({ page }) => {
  await page.route('**/music-test-blank', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }));
  await page.goto('/music-test-blank');
  const result = await page.evaluate(async () => {
    const modulePath = '/src/music/score-image.ts';
    const { renderScoreImage } = await import(/* @vite-ignore */ modulePath);
    const response = await fetch('/examples/music/p41-score.musicxml');
    if (!response.ok) throw new Error(`Score fixture: HTTP ${response.status}`);
    const score = await renderScoreImage(await response.text());
    const image = new Image();
    image.src = score.image;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas 2D unavailable');
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let darkPixels = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i]! < 100 && pixels[i + 1]! < 100 && pixels[i + 2]! < 100 && pixels[i + 3]! > 0) darkPixels++;
    }
    let error = '';
    const childrenBefore = document.body.childElementCount;
    try {
      await renderScoreImage('<score-partwise><part>');
    } catch (reason) {
      error = String(reason);
    }
    return { width: score.width, height: score.height, darkPixels, error, childrenBefore, childrenAfter: document.body.childElementCount };
  });

  expect(result.width).toBeGreaterThan(0);
  expect(result.height).toBeGreaterThan(0);
  expect(result.darkPixels).toBeGreaterThan(100);
  expect(result.error).toBeTruthy();
  expect(result.childrenAfter).toBe(result.childrenBefore);
});

test('MXL excerpt renders the first ten seconds over the Paper001 texture', async ({ page }) => {
  await page.route('**/music-test-blank', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }));
  await page.goto('/music-test-blank');
  const result = await page.evaluate(async () => {
    const modulePath = '/src/music/score-image.ts';
    const { decodeMxlMusicXml, renderScoreImage } = await import(/* @vite-ignore */ modulePath);
    const response = await fetch('/examples/music/arabesque.mxl');
    if (!response.ok) throw new Error(`Arabesque MXL: HTTP ${response.status}`);
    const xml = decodeMxlMusicXml(new Uint8Array(await response.arrayBuffer()));
    const score = await renderScoreImage(xml, true, {
      excerptSeconds: 10,
      paperTextureUrl: '/examples/music/paper001-color.jpg',
    });
    const image = new Image();
    image.src = score.image;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas 2D unavailable');
    context.drawImage(image, 0, 0);
    const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let min = 255, max = 0;
    for (let y = 0; y < Math.min(20, canvas.height); y++) {
      for (let x = 0; x < Math.min(20, canvas.width); x++) {
        const value = data[(y * canvas.width + x) * 4]!;
        min = Math.min(min, value);
        max = Math.max(max, value);
      }
    }
    const lineY = Math.round(score.animation!.staffLines[0]! * canvas.height);
    let lineBrightness = 0;
    for (let x = 0; x < canvas.width; x++) {
      const index = (lineY * canvas.width + x) * 4;
      lineBrightness += data[index]! + data[index + 1]! + data[index + 2]!;
    }
    return {
      width: score.width,
      height: score.height,
      animation: score.animation,
      paperVariation: max - min,
      lineBrightness: lineBrightness / canvas.width,
    };
  });
  expect(result.width).toBeGreaterThan(0);
  expect(result.height).toBeLessThanOrEqual(8192);
  expect(result.animation?.notes.length).toBeGreaterThan(0);
  expect(Math.max(...result.animation!.notes.map((note: { time: number; duration: number }) => note.time + note.duration)))
    .toBeLessThanOrEqual(10.001);
  expect(result.paperVariation).toBeGreaterThan(1);
  expect(result.lineBrightness).toBeLessThan(160);
});

test('Korobeiniki MusicXML renders complete measures for a 20–25 second melody', async ({ page }) => {
  await page.route('**/music-test-blank', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }));
  await page.goto('/music-test-blank');
  const result = await page.evaluate(async () => {
    const modulePath = '/src/music/score-image.ts';
    const { renderScoreImage } = await import(/* @vite-ignore */ modulePath);
    const response = await fetch('/examples/music/korobeiniki.musicxml');
    if (!response.ok) throw new Error(`Korobeiniki MusicXML: HTTP ${response.status}`);
    const score = await renderScoreImage(await response.text(), true);
    if (!score.animation) throw new Error('Korobeiniki animation data missing');
    return {
      tempo: score.animation.tempo,
      notes: score.animation.notes.map((note: { midi: number; time: number; duration: number }) =>
        ({ midi: note.midi, time: note.time, duration: note.duration })),
    };
  });
  expect(result.tempo).toBe(144);
  expect(result.notes.slice(0, 5).map((note: { midi: number }) => note.midi)).toEqual([64, 68, 71, 68, 64]);
  expect(result.notes[0].duration).toBeCloseTo(0.625, 4);
  expect(result.notes[1].time).toBeCloseTo(0.625, 4);
  expect(result.notes[1].duration).toBeCloseTo(5 / 24, 4);
  const duration = Math.max(...result.notes.map((note: { time: number; duration: number }) => note.time + note.duration));
  expect(duration).toBeGreaterThan(20);
  expect(duration).toBeLessThan(25);
  expect(duration).toBeCloseTo(14 * 4 * 60 / 144, 4);
});

test('MusicXML animation maps notes, chords and tempo to their engraved positions', async ({ page }) => {
  await page.route('**/music-test-blank', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }));
  await page.goto('/music-test-blank');
  const result = await page.evaluate(async () => {
    const modulePath = '/src/music/score-image.ts';
    const { renderScoreImage } = await import(/* @vite-ignore */ modulePath);
    const xml = await (await fetch('/examples/music/p41-score.musicxml')).text();
    const score = await renderScoreImage(xml, true);
    if (!score.animation) throw new Error('Animation data missing');
    const image = new Image();
    image.src = score.image;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas 2D unavailable');
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    const headHasInk = score.animation.notes.map((note: { x: number; y: number }) => {
      const x = Math.round(note.x * canvas.width);
      const y = Math.round(note.y * canvas.height);
      for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
        const index = ((y + dy) * canvas.width + x + dx) * 4;
        if (data[index]! + data[index + 1]! + data[index + 2]! > 400) return true;
      }
      return false;
    });
    const at90 = await renderScoreImage(xml.replace('</attributes>',
      '</attributes><direction><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>90</per-minute></metronome></direction-type><sound tempo="90"/></direction>'), true);
    const part = xml.match(/<part id="P1">[\s\S]*?<\/part>/)?.[0];
    if (!part) throw new Error('Fixture part missing');
    const ensembleXml = xml.replace('</part-list>', '<score-part id="P2"><part-name>Autre voix</part-name></score-part></part-list>')
      .replace('</score-partwise>', `${part.replace('id="P1"', 'id="P2"')}</score-partwise>`);
    const ensemble = await renderScoreImage(ensembleXml, true);
    const changed = await renderScoreImage(xml.replace('</measure>', '<direction><direction-type><words>Tempo</words></direction-type><sound tempo="90"/></direction></measure>'), true);
    const tempoChange = { before: score.animation.notes.at(-1).time, after: changed.animation!.notes.at(-1)!.time };
    const background = [...data.slice(0, 3)];
    return { animation: score.animation, headHasInk, background, tempo90: at90.animation?.tempo, ensemble: ensemble.animation, tempoChange };
  });
  expect(result.animation.tempo).toBe(120);
  expect(result.animation.tempoDefault).toBe(true);
  expect(result.animation.notes).toHaveLength(13);
  expect(result.animation.staffLines).toHaveLength(5);
  expect(result.animation.staffLines).toEqual([...result.animation.staffLines].sort((a: number, b: number) => a - b));
  expect(result.background.every((channel: number) => channel < 32)).toBe(true);
  expect(result.animation.notes[0]).toMatchObject({ time: 0, duration: 0.5, midi: 60, part: 'P1', voice: 1 });
  const chord = result.animation.notes.filter((note: { time: number }) => note.time === 2);
  expect(chord.map((note: { midi: number }) => note.midi)).toEqual([69, 72]);
  expect(chord[0].x).toBeCloseTo(chord[1].x);
  expect(chord[0].y).not.toBe(chord[1].y);
  expect(result.headHasInk.every(Boolean)).toBe(true);
  expect(result.tempo90).toBe(90);
  expect(result.ensemble?.notes).toHaveLength(26);
  const firstNotes = result.ensemble!.notes.filter((note: { time: number }) => note.time === 0);
  expect(firstNotes.map((note: { part: string }) => note.part)).toEqual(['P1', 'P2']);
  expect(firstNotes[0].y).not.toBe(firstNotes[1].y);
  expect(result.tempoChange.after).toBeGreaterThan(result.tempoChange.before);
});

test('MusicXML animation performs repeats, grace notes, ornaments, transposition and measure repeats', async ({ page }) => {
  await page.route('**/music-test-blank', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }));
  await page.goto('/music-test-blank');
  const result = await page.evaluate(async () => {
    const modulePath = '/src/music/score-image.ts';
    const { renderScoreImage } = await import(/* @vite-ignore */ modulePath);
    const xml = await (await fetch('/examples/music/p41-score.musicxml')).text();
    type N = { time: number; duration: number; midi: number; x: number };
    const notes = async (source: string): Promise<N[]> => (await renderScoreImage(source, true)).animation!.notes as N[];
    const plain = await notes(xml);
    const repeated = await notes(xml.replace('</measure>', '<barline location="right"><repeat direction="backward"/></barline></measure>'));
    const grace = await notes(xml.replace('<note><pitch><step>F</step>',
      '<note><grace/><pitch><step>E</step><octave>4</octave></pitch><voice>1</voice><type>eighth</type></note><note><pitch><step>F</step>'));
    const trill = await notes(xml.replace('<note><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration><type>half</type></note>',
      '<note><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration><type>half</type><notations><ornaments><trill-mark/></ornaments></notations></note>'));
    const transposed = await notes(xml.replace('</attributes>', '<transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose></attributes>'));
    const measures = xml.split('<measure number="2">');
    const simile = await notes(`${measures[0]}<measure number="2"><attributes><measure-style><measure-repeat type="start">1</measure-repeat></measure-style></attributes><note><rest measure="yes"/><duration>4</duration></note></measure><measure number="3"><attributes><measure-style><measure-repeat type="stop"/></measure-style></attributes>${measures[1]!.split('<measure number="3">')[1]}`);
    return { plain, repeated, grace, trill, transposed, simile };
  });
  expect(result.repeated).toHaveLength(result.plain.length + 3);
  expect(result.repeated.filter((note: { midi: number; time: number }) => note.midi === 60 && note.time < 4).map((note: { time: number }) => note.time)).toEqual([0, 2]);
  const f = result.grace.find((note: { midi: number }) => note.midi === 65)!;
  const graceNote = result.grace.find((note: { midi: number; time: number }) => note.midi === 64 && note.time > f.time - 0.2 && note.time < f.time);
  expect(graceNote).toBeDefined();
  expect(f.time - graceNote!.time).toBeLessThan(0.1);
  expect(f.time - graceNote!.time).toBeGreaterThan(0);
  const trillNotes = result.trill.filter((note: { time: number }) => note.time >= 7);
  expect(trillNotes.length).toBeGreaterThan(4);
  expect(new Set(trillNotes.map((note: { midi: number }) => note.midi))).toEqual(new Set([60, 62]));
  expect(result.transposed[0]!.midi).toBe(58);
  const replay = result.simile.filter((note: { time: number }) => note.time >= 2 && note.time < 4);
  expect(replay.map((note: { midi: number }) => note.midi)).toEqual([60, 64, 67]);
  expect(replay[0]!.x).toBeGreaterThan(result.simile[0]!.x);
});

test('MIDI timing, tempo and velocity align to the MusicXML engraving', async ({ page }) => {
  await page.route('**/music-test-blank', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }));
  await page.goto('/music-test-blank');
  const result = await page.evaluate(async () => {
    const scoreModule = '/src/music/score-image.ts';
    const midiModule = '/src/music/midi.ts';
    const [{ renderScoreImage }, { parseMidiFile }] = await Promise.all([
      import(/* @vite-ignore */ scoreModule),
      import(/* @vite-ignore */ midiModule),
    ]);
    const xml = await (await fetch('/examples/music/p41-score.musicxml')).text();
    const bytes = Uint8Array.from([
      0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 1, 0xe0,
      0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, 26,
      0, 0xff, 0x51, 3, 0x0f, 0x42, 0x40,
      0, 0xff, 3, 2, 0x50, 0x31,
      0, 0x90, 60, 64,
      0x81, 0x70, 0x80, 60, 0,
      0, 0xff, 0x2f, 0,
    ]);
    const midi = parseMidiFile(bytes);
    const score = await renderScoreImage(xml, true, { midi });
    const note = score.animation?.notes.find((candidate: { midi: number }) => candidate.midi === 60);
    return { tempo: score.animation?.tempo, tempoDefault: score.animation?.tempoDefault, note, diagnostics: score.animation?.diagnostics };
  });
  expect(result.tempo).toBe(60);
  expect(result.tempoDefault).toBe(false);
  expect(result.note).toMatchObject({ time: 0, duration: 0.5, midi: 60, velocity: 64 / 127, part: 'P1' });
  expect(result.note?.x).toBeGreaterThan(0);
  expect(result.diagnostics).toContain('12 MusicXML note(s) had no MIDI match and retain MusicXML timing.');
});

test('Vector engraving extracts glyph outlines aligned with the notes of a measure excerpt', async ({ page }) => {
  await page.route('**/music-test-blank', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }));
  await page.goto('/music-test-blank');
  const result = await page.evaluate(async () => {
    const modulePath = '/src/music/score-image.ts';
    const { renderScoreImage } = await import(/* @vite-ignore */ modulePath);
    const xml = await (await fetch('/examples/music/korobeiniki-piano.musicxml')).text();
    const score = await renderScoreImage(xml, true, { vector: true, excerptMeasures: 30 });
    const animation = score.animation!;
    const heads = animation.glyphs!.filter((glyph: { kind: string }) => glyph.kind === 'notehead');
    const inside = (contour: number[], x: number, y: number): boolean => {
      let result = false;
      for (let i = 0, j = contour.length - 2; i < contour.length; j = i, i += 2) {
        if ((contour[i + 1]! > y) !== (contour[j + 1]! > y)
          && x < (contour[j]! - contour[i]!) * (y - contour[i + 1]!) / (contour[j + 1]! - contour[i + 1]!) + contour[i]!) result = !result;
      }
      return result;
    };
    const covered = animation.notes.filter((note: { x: number; y: number }) => heads.some((head: { contours: number[][] }) =>
      head.contours.some(contour => {
        const xs = contour.filter((_, i) => i % 2 === 0), ys = contour.filter((_, i) => i % 2 === 1);
        const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
        return inside(contour, cx, cy) && Math.abs(cx - note.x) < 0.002 && Math.abs(cy - note.y) < 0.02;
      }))).length;
    let error = '';
    try { await renderScoreImage(xml, true, { excerptMeasures: 200 }); } catch (reason) { error = String(reason); }
    return {
      notes: animation.notes.length, covered, staffLines: animation.staffLines.length,
      end: Math.max(...animation.notes.map((note: { time: number; duration: number }) => note.time + note.duration)),
      kinds: [...new Set(animation.glyphs!.map((glyph: { kind: string }) => glyph.kind))], error,
    };
  });
  expect(result.notes).toBe(345);
  expect(result.covered).toBe(result.notes);
  expect(result.staffLines).toBe(10);
  expect(result.end).toBeCloseTo(16 * 2 + 14 * 4 * 60 / 140, 3);
  expect(result.kinds).toEqual(expect.arrayContaining(['notehead', 'stem', 'beam', 'staff', 'barline', 'clef']));
  expect(result.error).toContain("n'a que 89 mesures");
});

test('Full piano score interprets tempo changes, ties, rolled chords and the fermata', async ({ page }) => {
  await page.route('**/music-test-blank', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }));
  await page.goto('/music-test-blank');
  const result = await page.evaluate(async () => {
    const modulePath = '/src/music/score-image.ts';
    const { renderScoreImage } = await import(/* @vite-ignore */ modulePath);
    const xml = await (await fetch('/examples/music/korobeiniki-piano.musicxml')).text();
    const notes = (await renderScoreImage(xml, true, { vector: true })).animation!.notes as { time: number; duration: number; midi: number; voice: number; velocity?: number }[];
    const noFermata = (await renderScoreImage(xml.replaceAll('<fermata', '<fermata-off').replaceAll('</fermata>', '</fermata-off>'), true, { vector: true })).animation!.notes as { time: number }[];
    const onsets = new Map<string, number[]>();
    for (const note of notes) {
      const key = `${note.voice}:${Math.round(note.time / 0.25)}`;
      onsets.set(key, [...onsets.get(key) ?? [], note.time]);
    }
    const rolled = [...onsets.values()].filter(times => times.length > 2 && new Set(times.map(t => t.toFixed(4))).size === times.length).length;
    return {
      end: Math.max(...notes.map(note => note.time + note.duration)),
      endWithoutFermata: Math.max(...noFermata.map(note => note.time)),
      lastOnset: Math.max(...notes.map(note => note.time)),
      rolled,
      velocities: [notes[0]!.velocity, notes.at(-1)!.velocity, notes.every(note => note.velocity! > 0 && note.velocity! <= 1)],
    };
  });
  expect(result.end).toBeGreaterThan(148);
  expect(result.end).toBeLessThan(160);
  expect(result.lastOnset - result.endWithoutFermata).toBeGreaterThan(0.5);
  expect(result.rolled).toBeGreaterThan(0);
  // f (sound dynamics 106.67) at the start, p (71.11) after the closing diminuendo.
  expect(result.velocities).toEqual([expect.closeTo(0.756, 2), expect.closeTo(0.504, 2), true]);
});

test('Piano timbre with room reverberation renders a decaying tail after the note', async ({ page }) => {
  await page.route('**/music-test-blank', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }));
  await page.goto('/music-test-blank');
  const result = await page.evaluate(async () => {
    const modulePath = '/src/music/score-audio.ts';
    const { createScoreAudioDefinition, renderScoreAudio } = await import(/* @vite-ignore */ modulePath);
    const peak = (data: Float32Array, from: number, to: number): number => {
      let value = 0;
      for (let i = Math.floor(from * 48_000); i < Math.floor(to * 48_000); i++) value = Math.max(value, Math.abs(data[i]!));
      return value;
    };
    const note = { notes: [{ time: 0, duration: 0.2, midi: 60 }] };
    const dry = (await renderScoreAudio(createScoreAudioDefinition(note, 'piano'), 0, 1)).getChannelData(0);
    const wet = (await renderScoreAudio(createScoreAudioDefinition(note, 'piano', 0.5), 0, 1)).getChannelData(0);
    return { attack: peak(dry, 0, 0.05), sustain: peak(dry, 0.15, 0.2), dryTail: peak(dry, 0.6, 0.9), wetTail: peak(wet, 0.6, 0.9),
      organ: await (async () => {
        const held = (await renderScoreAudio(createScoreAudioDefinition({ notes: [{ time: 0, duration: 1, midi: 60 }] }, 'organ'), 0, 1.3)).getChannelData(0);
        return { early: peak(held, 0.1, 0.2), late: peak(held, 0.8, 0.9), after: peak(held, 1.15, 1.3) };
      })(),
      sax: await (async () => {
        const held = (await renderScoreAudio(createScoreAudioDefinition({ notes: [{ time: 0, duration: 1, midi: 62 }] }, 'sax'), 0, 1.3)).getChannelData(0);
        return { onset: peak(held, 0, 0.01), early: peak(held, 0.1, 0.2), late: peak(held, 0.8, 0.9), after: peak(held, 1.15, 1.3) };
      })() };
  });
  expect(result.attack).toBeGreaterThan(0.02);
  expect(result.sustain).toBeLessThan(result.attack);
  expect(result.wetTail).toBeGreaterThan(result.dryTail * 4);
  // An organ pipe holds its level until released, then stops.
  expect(result.organ.late).toBeGreaterThan(result.organ.early * 0.9);
  expect(result.organ.after).toBeLessThan(result.organ.late * 0.05);
  // A blown reed swells in, sustains through its vibrato, then stops at release.
  expect(result.sax.onset).toBeLessThan(result.sax.early * 0.5);
  expect(result.sax.late).toBeGreaterThan(result.sax.early * 0.6);
  expect(result.sax.after).toBeLessThan(result.sax.late * 0.05);
});

test('Recorded samples play the nearest pitch, transposed, and stop at release', async ({ page }) => {
  await page.route('**/music-test-blank', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }));
  await page.goto('/music-test-blank');
  const result = await page.evaluate(async () => {
    const modulePath = '/src/music/score-audio.ts';
    const { createScoreAudioDefinition, renderScoreAudio } = await import(/* @vite-ignore */ modulePath);
    const peak = (data: Float32Array, from: number, to: number): number => {
      let value = 0;
      for (let i = Math.floor(from * 48_000); i < Math.floor(to * 48_000); i++) value = Math.max(value, Math.abs(data[i]!));
      return value;
    };
    // Fundamental by autocorrelation (60 to 1000 Hz): the first peak after the correlation turns
    // negative that comes close to the best one, so a multiple of the period is not taken for it.
    const pitch = (data: Float32Array, from: number): number => {
      const start = Math.floor(from * 48_000);
      const sums: number[] = [];
      for (let lag = 0; lag < 800; lag++) {
        let sum = 0;
        for (let i = 0; i < 4096; i++) sum += data[start + i]! * data[start + i + lag]!;
        sums.push(sum);
      }
      const dip = sums.findIndex(sum => sum < 0);
      const best = Math.max(...sums.slice(dip));
      const lag = sums.findIndex((sum, i) => i > dip && sum >= 0.8 * best && sum >= sums[i - 1]! && sum >= (sums[i + 1] ?? -Infinity));
      return 48_000 / lag;
    };
    const samples = { 64: '/examples/music/alto-sax/64.mp3' };
    const render = async (midi: number) => (await renderScoreAudio(
      createScoreAudioDefinition({ notes: [{ time: 0, duration: 0.5, midi }] }, 'sine', 0, samples), 0, 1.2)).getChannelData(0);
    const exact = await render(64);
    const shifted = await render(69);
    return { during: peak(exact, 0.1, 0.4), after: peak(exact, 1.0, 1.2), ratio: pitch(shifted, 0.15) / pitch(exact, 0.15) };
  });
  expect(result.during).toBeGreaterThan(0.02);
  expect(result.after).toBeLessThan(result.during * 0.05);
  // Five semitones up from the E4 recording: frequency ratio 2^(5/12) ≈ 1.335.
  expect(result.ratio).toBeCloseTo(2 ** (5 / 12), 1);
});

test('MusicXML notes render a non-silent audio buffer at the requested duration', async ({ page }) => {
  await page.route('**/music-test-blank', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }));
  await page.goto('/music-test-blank');
  const result = await page.evaluate(async () => {
    const modulePath = '/src/music/score-audio.ts';
    const { createScoreAudioDefinition, renderScoreAudio } = await import(/* @vite-ignore */ modulePath);
    const score = createScoreAudioDefinition({ notes: [{ time: 0, duration: 0.1, midi: 69 }] }, 'triangle');
    const audio = await renderScoreAudio(score, 0, 0.2);
    const channel = audio.getChannelData(0);
    let peak = 0;
    for (const sample of channel) peak = Math.max(peak, Math.abs(sample));
    return { duration: audio.duration, sampleRate: audio.sampleRate, peak };
  });
  expect(result.duration).toBeCloseTo(0.2);
  expect(result.sampleRate).toBe(48_000);
  expect(result.peak).toBeGreaterThan(0.02);
});

test('MIDI velocity scales the rendered note level', async ({ page }) => {
  await page.route('**/music-test-blank', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }));
  await page.goto('/music-test-blank');
  const result = await page.evaluate(async () => {
    const modulePath = '/src/music/score-audio.ts';
    const { createScoreAudioDefinition, renderScoreAudio } = await import(/* @vite-ignore */ modulePath);
    const renderPeak = async (velocity: number): Promise<number> => {
      const score = createScoreAudioDefinition({ notes: [{ time: 0, duration: 0.1, midi: 69, velocity }] });
      const audio = await renderScoreAudio(score, 0, 0.2);
      let peak = 0;
      for (const sample of audio.getChannelData(0)) peak = Math.max(peak, Math.abs(sample));
      return peak;
    };
    const quiet = await renderPeak(0.25);
    const loud = await renderPeak(1);
    return { quiet, loud };
  });
  expect(result.loud).toBeGreaterThan(0.02);
  expect(result.quiet / result.loud).toBeCloseTo(0.25, 2);
});

test('score audio playback advances on the audio clock and pauses at that time', async ({ page }) => {
  await page.route('**/music-test-blank', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }));
  await page.goto('/music-test-blank');
  await page.evaluate(() => {
    const button = document.createElement('button');
    button.id = 'start-audio';
    button.addEventListener('click', async () => {
      try {
        const modulePath = '/src/music/score-audio.ts';
        const { createScoreAudioDefinition, ScoreAudioPlayback } = await import(/* @vite-ignore */ modulePath);
        const playback = new ScoreAudioPlayback(createScoreAudioDefinition({
          notes: [{ time: 0, duration: 1, midi: 69 }],
        }));
        await playback.play(0);
        const deadline = performance.now() + 2_000;
        while (playback.time === 0 && performance.now() < deadline) {
          await new Promise(resolve => setTimeout(resolve, 25));
        }
        const playingTime = playback.time;
        const pausedTime = playback.pause();
        await playback.close();
        button.dataset.result = JSON.stringify({ playingTime, pausedTime, stopped: !playback.playing });
      } catch (error) {
        button.dataset.result = JSON.stringify({ error: String(error) });
      }
    });
    document.body.append(button);
  });
  await page.locator('#start-audio').click();
  await expect(page.locator('#start-audio')).toHaveAttribute('data-result', /.+/, { timeout: 10_000 });
  const result = JSON.parse((await page.locator('#start-audio').getAttribute('data-result'))!);
  expect(result.error).toBeUndefined();
  expect(result.playingTime).toBeGreaterThan(0);
  expect(result.pausedTime).toBeCloseTo(result.playingTime, 2);
  expect(result.stopped).toBe(true);
});
