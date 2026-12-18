import { chromium, expect, test } from '@playwright/test';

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

// Sound shaders run on WebGPU: installed Chrome, as Playwright's headless shell has no adapter.
test('sound shader instruments play their pitch and envelopes, with reverberation and a playback clock', async ({ baseURL }) => {
  const browser = await chromium.launch({
    channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'],
  });
  const page = await browser.newPage();
  try {
    await page.route('**/music-test-blank', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }));
    await page.goto(`${baseURL}/music-test-blank`);
    test.skip(!await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU indisponible dans Chrome.');
    const result = await page.evaluate(async () => {
      const modulePath = '/src/music/sound-shader.ts';
      const m = await import(/* @vite-ignore */ modulePath);
      const device = await (await navigator.gpu.requestAdapter())!.requestDevice();
      const rate = 44_100;
      const peak = (data: Float32Array, from: number, to: number, stride = 2): number => {
        let value = 0;
        for (let i = Math.floor(from * rate); i < Math.floor(to * rate); i++) value = Math.max(value, Math.abs(data[i * stride]!));
        return value;
      };
      // Fundamental by autocorrelation: the first strong peak after the correlation turns negative.
      const pitch = (data: Float32Array, from: number): number => {
        const start = Math.floor(from * rate);
        const sums: number[] = [];
        for (let lag = 0; lag < 800; lag++) {
          let sum = 0;
          for (let i = 0; i < 4096; i++) sum += data[(start + i) * 2]! * data[(start + i + lag) * 2]!;
          sums.push(sum);
        }
        const dip = sums.findIndex(sum => sum < 0);
        const best = Math.max(...sums.slice(dip));
        return rate / sums.findIndex((sum, i) => i > dip && sum >= 0.8 * best && sum >= sums[i - 1]! && sum >= (sums[i + 1] ?? -Infinity));
      };
      const render = async (instrument: string, notes: object[], reverb = 0, seconds = 1.5) => {
        const sound = m.validateSoundShader({
          code: `fn mainSound(samp: i32, time: f32) -> vec2f { return vec2f(scoreInstrument(${instrument}, samp)); }`, notes, reverb,
        });
        const renderer = await m.SoundShaderRenderer.create(device, sound);
        return { sound, renderer, samples: await renderer.render(0, seconds * rate) };
      };
      const note = (midi: number, duration = 1) => [{ time: 0, duration, midi }];
      const instruments: Record<string, number> = {};
      for (const instrument of m.SOUND_INSTRUMENTS) instruments[instrument] = pitch((await render(instrument, note(69))).samples, 0.3);
      const piano = (await render('PIANO', note(60, 0.2))).samples;
      const organ = (await render('ORGAN', note(60))).samples;
      const sax = (await render('SAX', note(62))).samples;
      const wet = await render('PIANO', note(60, 0.2), 0.5);
      // Without notes the shader does not read them: the notes binding must stay in the layout.
      const free = await (await m.SoundShaderRenderer.create(device, m.validateSoundShader({
        code: 'fn mainSound(samp: i32, time: f32) -> vec2f { return vec2f(0.5 * sin(6.2831853 * fract(440.0 * time))); }',
      }))).render(0, rate / 10);
      const noNotes = peak(free, 0, 0.1);
      const dryTail = peak(piano, 0.6, 0.9);
      const wetTail = peak((await m.renderSoundShaderAudio(wet.renderer, 0, 1)).getChannelData(0), 0.6, 0.9, 1);
      let error = '';
      try {
        await m.SoundShaderRenderer.create(device, m.validateSoundShader({ code: 'fn mainSound(samp: i32, time: f32) -> vec2f {\n  return 1.0;\n}' }));
      } catch (caught) { error = String(caught); }
      const playback = new m.SoundShaderPlayback(wet.sound, async () => wet.renderer);
      await playback.play(0.25);
      const deadline = performance.now() + 3000;
      while (playback.time <= 0.25 && performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
      const playingTime = playback.time;
      const pausedTime = playback.pause();
      await playback.close();
      return {
        instruments, error, dryTail, wetTail, playingTime, pausedTime, stopped: !playback.playing, noNotes,
        piano: { attack: peak(piano, 0, 0.05), sustain: peak(piano, 0.15, 0.2) },
        organ: { early: peak(organ, 0.1, 0.2), late: peak(organ, 0.8, 0.9), after: peak(organ, 1.4, 1.5) },
        sax: { onset: peak(sax, 0, 0.005), early: peak(sax, 0.1, 0.2), late: peak(sax, 0.8, 0.9), after: peak(sax, 1.4, 1.5) },
      };
    });
    for (const frequency of Object.values(result.instruments)) expect(frequency).toBeCloseTo(440, -1);
    expect(result.noNotes).toBeCloseTo(0.5, 2);
    expect(result.error).toMatch(/line 2: .*vec2/);
    // A struck string decays from its attack; the room keeps it ringing after the damper.
    expect(result.piano.attack).toBeGreaterThan(0.1);
    expect(result.piano.sustain).toBeLessThan(result.piano.attack);
    expect(result.wetTail).toBeGreaterThan(result.dryTail * 4);
    // An organ pipe holds its level (the celeste rank beats slowly against it) until released, then stops.
    expect(result.organ.late).toBeGreaterThan(result.organ.early * 0.75);
    expect(result.organ.after).toBeLessThan(result.organ.late * 0.01);
    // A blown reed swells in, sustains through its vibrato, then stops at release.
    expect(result.sax.onset).toBeLessThan(result.sax.early * 0.5);
    expect(result.sax.late).toBeGreaterThan(result.sax.early * 0.6);
    expect(result.sax.after).toBeLessThan(result.sax.late * 0.01);
    expect(result.playingTime).toBeGreaterThan(0.25);
    expect(result.pausedTime).toBeCloseTo(result.playingTime, 1);
    expect(result.stopped).toBe(true);
  } finally {
    await browser.close();
  }
});

// The analysis of a sound shader runs on WebGPU (installed Chrome) and must not depend on its chunks.
test('sound analysis measures the level and the spectrum of a sound shader on the GPU', async ({ baseURL }) => {
  const browser = await chromium.launch({
    channel: 'chrome', args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist'],
  });
  const page = await browser.newPage();
  try {
    await page.route('**/music-test-blank', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }));
    await page.goto(`${baseURL}/music-test-blank`);
    test.skip(!await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU indisponible dans Chrome.');
    const result = await page.evaluate(async () => {
      const shaderPath = '/src/music/sound-shader.ts';
      const analysisPath = '/src/music/sound-analysis.ts';
      const s = await import(/* @vite-ignore */ shaderPath);
      const a = await import(/* @vite-ignore */ analysisPath);
      const device = await (await navigator.gpu.requestAdapter())!.requestDevice();
      // 1 kHz from 0.5 s, then a 65.4 Hz bass (C2) from 4 s; 10 s span more than one analysis chunk.
      const sound = s.validateSoundShader({ duration: 10, code: `fn mainSound(samp: i32, time: f32) -> vec2f {
  let tone = select(0.0, 0.6 * sin(6.2831853 * fract(1000.0 * time)), time >= 0.5);
  let bass = select(0.0, 0.3 * sin(6.2831853 * fract(65.406 * time)), time >= 4.0);
  return vec2f(tone + bass);
}` });
      const started = performance.now();
      const analysis = await a.soundAnalysis(device, sound);
      const seconds = (performance.now() - started) / 1000;
      const at = (hz: number) => Math.log(hz / a.AUDIO_MIN_HZ) / Math.log(a.AUDIO_MAX_HZ / a.AUDIO_MIN_HZ);
      const spectrum = (t: number, hz: number) => a.audioSpectrumAt(analysis, t, at(hz));
      return {
        frames: analysis.frames, seconds, cached: a.soundAnalysis(device, sound) === a.soundAnalysis(device, sound),
        silentAtOnset: [a.audioLevelAt(analysis, 0.5), spectrum(0.5, 1000)],
        level: a.audioLevelAt(analysis, 2),
        tone: [spectrum(2, 1000), spectrum(2, 100), spectrum(2, 8000), spectrum(2, 65)],
        bass: [spectrum(6, 65), spectrum(6, 40), spectrum(6, 120)],
        // Frame 480 starts the second chunk: a steady sound reads the same on both sides.
        boundary: [7.95, 8, 8.05].map(t => [a.audioLevelAt(analysis, t), spectrum(t, 1000), spectrum(t, 65)]),
      };
    });
    expect(result.frames).toBe(601);
    expect(result.cached).toBe(true);
    expect(result.silentAtOnset).toEqual([0, 0]);
    // RMS of a 0.6 sine: -4.4 dB on the [-60, 0] dB scale.
    expect(result.level).toBeCloseTo(0.926, 2);
    expect(result.tone[0]).toBeGreaterThan(0.95);
    for (const value of result.tone.slice(1)) expect(value).toBeLessThan(0.05);
    // The long window resolves the bass from its neighbouring bands.
    expect(result.bass[0]).toBeGreaterThan(0.85);
    for (const value of result.bass.slice(1)) expect(value).toBeLessThan(0.5);
    for (const values of result.boundary.slice(1)) {
      values.forEach((value, i) => expect(value).toBeCloseTo(result.boundary[0]![i]!, 2));
    }
    console.log(`sound analysis: ${result.seconds.toFixed(2)} s for 10 s of sound`);
  } finally {
    await browser.close();
  }
});

// Spatial sound runs in the sound shader on WebGPU: ear gains, arrival delays and Doppler shift.
test('spatial sound shaders place notes and moving emitters around the listener', async ({ baseURL }) => {
  const browser = await chromium.launch({
    channel: 'chrome', args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist'],
  });
  const page = await browser.newPage();
  try {
    await page.route('**/music-test-blank', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }));
    await page.goto(`${baseURL}/music-test-blank`);
    test.skip(!await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU indisponible dans Chrome.');
    const result = await page.evaluate(async () => {
      const modulePath = '/src/music/sound-shader.ts';
      const m = await import(/* @vite-ignore */ modulePath);
      const device = await (await navigator.gpu.requestAdapter())!.requestDevice();
      const rate = 44_100;
      const render = async (input: object, seconds: number, listener?: object) =>
        (await m.SoundShaderRenderer.create(device, m.validateSoundShader(input))).render(0, seconds * rate, listener);
      const onset = (data: Float32Array, ear: number) => { let i = 0; while (Math.abs(data[2 * i + ear]!) < 1e-4) i++; return i; };
      const rms = (data: Float32Array, ear: number, from: number, to: number) => {
        let sum = 0;
        for (let i = from * rate; i < to * rate; i++) sum += data[2 * i + ear]! ** 2;
        return Math.sqrt(sum / ((to - from) * rate));
      };
      // Upward zero crossings per second.
      const pitch = (data: Float32Array, from: number, to: number) => {
        let crossings = 0;
        for (let i = from * rate; i < to * rate; i++) if (data[2 * i]! <= 0 && data[2 * i + 2]! > 0) crossings++;
        return crossings / (to - from);
      };
      // A note 5 units to the right of the default listener (origin, looking down -Z).
      const right = await render({ code: 'fn mainSound(samp: i32, time: f32) -> vec2f { return spatialScore(SINE, samp); }',
        notes: [{ time: 0, duration: 1, midi: 69, position: [5, 0, 0] }] }, 0.8);
      // The same note heard by a listener at (5, 0, 5) looking at it: in front, from 5 units.
      const facing = await render({ code: 'fn mainSound(samp: i32, time: f32) -> vec2f { return spatialScore(SINE, samp); }',
        notes: [{ time: 0, duration: 1, midi: 69, position: [5, 0, 0] }] }, 0.8, m.soundListener([{ eye: [5, 0, 5], target: [5, 0, 0] }]));
      // A 440 Hz emitter coming at 100 units per second (speed of sound 343) from 200 units ahead.
      const doppler = await render({
        code: `fn mainSound(samp: i32, time: f32) -> vec2f {
  let ears = emitterSpatial(0u, time);
  return 0.5 * vec2f(sin(6.2831853 * fract(440.0 * (time - ears.z))), sin(6.2831853 * fract(440.0 * (time - ears.w))));
}`, emitters: [[{ time: 0, position: [0, 0, -200] }, { time: 2, position: [0, 0, 0] }]], duration: 1.5 }, 1.5);
      // The echoes (delay, gain) of a direction, written as samples: sample n is echo n.
      const echoes = async (position: number[], elevation = true) => {
        const samples = await render({ elevation, code: `fn mainSound(samp: i32, time: f32) -> vec2f {
  let n = u32(samp);
  if (n >= spatialEchoCount()) { return vec2f(9.0); }
  return spatialEcho(spatialDirection(vec3f(${position.map(v => v.toFixed(1)).join(', ')}), 0.0), n);
}` }, 16 / rate);
        const list: number[][] = [];
        for (let n = 0; n < 16 && samples[2 * n] !== 1; n++) list.push([samples[2 * n]!, samples[2 * n + 1]!]);
        return list;
      };
      const directions = [[0, 5, -0.01], [0, 0, -5], [0, -4, -3], [0, 0, 5]];
      const lists = await Promise.all(directions.map(position => echoes(position)));
      return {
        plain: await echoes([0, 5, 0], false), mainEcho: lists.map(list => list[2]![0]! * 44_100),
        gains: lists[1]!.slice(0, 6).map(([, gain]) => gain), shoulder: lists.map(list => list[6]![1]),
        onsets: [onset(right, 0), onset(right, 1)], levels: [rms(right, 0, 0.3, 0.6), rms(right, 1, 0.3, 0.6)],
        facing: [rms(facing, 0, 0.3, 0.6), rms(facing, 1, 0.3, 0.6)], doppler: pitch(doppler, 1.2, 1.4),
      };
    });
    // 5 units at 343 per second: 14.6 ms, less half the interaural delay for the near (right) ear.
    expect(result.onsets[1]).toBeCloseTo((5 / 343 - 0.5 * 0.0875 / 343 * (Math.PI / 2 + 1)) * 44_100, -1);
    // The far ear hears it 0.66 ms later and about 9.5 dB softer.
    expect(result.onsets[0]! - result.onsets[1]!).toBeCloseTo(0.0875 / 343 * (Math.PI / 2 + 1) * 44_100, -1);
    expect(result.levels[1]! / result.levels[0]!).toBeCloseTo(3, 1);
    expect(result.facing[0]).toBeCloseTo(result.facing[1]!, 4);
    expect(result.facing[0]! / result.levels[1]!).toBeCloseTo(1 / Math.sqrt(1.8), 1);
    // Moving source: 440 / (1 - 100 / 343) = 621 Hz.
    expect(result.doppler).toBeGreaterThan(612);
    expect(result.doppler).toBeLessThan(630);
    // Elevation cues off: the direct sound alone.
    expect(result.plain).toEqual([[0, 1]]);
    // The main outer-ear echo (gain -1) comes later as the source goes down, which lowers the notch it
    // carves (A cos(θ / 2) sin(D (90° - φ)) + B samples at 44.1 kHz); behind, it is as short as above.
    const [above, front, below, behind] = result.mainEcho;
    expect(above).toBeCloseTo(4, 1);
    expect(front).toBeCloseTo(5 * Math.SQRT1_2 + 4, 1);
    expect(below).toBeCloseTo(5 * Math.sin(0.5 * (Math.PI / 2 + Math.atan2(4, 3))) + 4, 1);
    expect(behind).toBeCloseTo(4, 1);
    expect(result.gains).toEqual([1, 0.5, -1, 0.5, -0.25, 0.25]);
    expect(result.shoulder[0]).toBeGreaterThan(0.1);
    expect(result.shoulder[2]).toBe(0);
  } finally {
    await browser.close();
  }
});

// Stateful sound runs voices and effects sample after sample on WebGPU, the same in any render order.
test('stateful sound shaders play strings, reeds, filters and effects, the same in any render order', async ({ baseURL }) => {
  const browser = await chromium.launch({
    channel: 'chrome', args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist'],
  });
  const page = await browser.newPage();
  try {
    await page.route('**/music-test-blank', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }));
    await page.goto(`${baseURL}/music-test-blank`);
    test.skip(!await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU indisponible dans Chrome.');
    const result = await page.evaluate(async () => {
      const modulePath = '/src/music/sound-shader.ts';
      const m = await import(/* @vite-ignore */ modulePath);
      const device = await (await navigator.gpu.requestAdapter())!.requestDevice();
      const rate = 44_100;
      const create = (input: object) => m.SoundShaderRenderer.create(device, m.validateSoundShader(input));
      const peak = (data: Float32Array, from: number, to: number) => {
        let value = 0;
        for (let i = Math.floor(from * rate); i < Math.floor(to * rate); i++) value = Math.max(value, Math.abs(data[2 * i]!));
        return value;
      };
      const pitch = (data: Float32Array, from: number): number => {
        const start = Math.floor(from * rate);
        const sums: number[] = [];
        for (let lag = 0; lag < 800; lag++) {
          let sum = 0;
          for (let i = 0; i < 4096; i++) sum += data[(start + i) * 2]! * data[(start + i + lag) * 2]!;
          sums.push(sum);
        }
        const dip = sums.findIndex(sum => sum < 0);
        const best = Math.max(...sums.slice(dip));
        return rate / sums.findIndex((sum, i) => i > dip && sum >= 0.8 * best && sum >= sums[i - 1]! && sum >= (sums[i + 1] ?? -Infinity));
      };
      const note = [{ time: 0.05, duration: 1.5, midi: 69 }];
      const string = await (await create({ notes: note, tail: 0.5,
        code: 'fn voice(note: vec4f, index: u32, n: i32) -> vec2f { return vec2f(pluck(note, n, 0u, 1.0)); }' })).render(0, 2 * rate);
      const clarinet = await (await create({ notes: note,
        code: 'fn voice(note: vec4f, index: u32, n: i32) -> vec2f { return vec2f(reed(note, n, 0u)); }' })).render(0, rate);
      // 200 Hz and 5 kHz through the same 500 Hz low-pass.
      const lowPass = async (hz: number) => peak(await (await create({ notes: note,
        code: `fn voice(note: vec4f, index: u32, n: i32) -> vec2f {
  return vec2f(svf(0u, sin(6.2831853 * fract(${hz}.0 * f32(n) / sampleRate())), 500.0, 0.7071).x);
}` })).render(0, rate), 0.5, 0.9);
      // A click at 0.1 s through a 0.25 s echo fed back at one half.
      const echoes = await (await create({ duration: 1.2, code: `fn mainSound(samp: i32, time: f32) -> vec2f { return vec2f(select(0.0, 1.0, samp == 4410)); }
fn effects(input: vec2f, samp: i32, time: f32) -> vec2f { return echo(0u, 20000u, input, 0.25, 0.5, 1.0); }` })).render(0, 1.2 * rate);
      // A full-scale tone compressed above -20 dB at 4:1 settles near -15 dB.
      const squeezed = await (await create({ duration: 1, code: `fn mainSound(samp: i32, time: f32) -> vec2f { return vec2f(sin(6.2831853 * fract(220.0 * time))); }
fn effects(input: vec2f, samp: i32, time: f32) -> vec2f { return compress(0u, input, -20.0, 4.0, 0.002, 0.2); }` })).render(0, rate);
      // Voices and effects rendered in one piece, then by jumps back and forth: the same samples.
      const piece = { notes: [0, 0.3, 0.9, 1.4, 2.2].map((time, i) => ({ time, duration: 0.8, midi: 57 + 3 * i })), duration: 3.2, code: `
fn voice(note: vec4f, index: u32, n: i32) -> vec2f { return vec2f(pluck(note, n, 0u, 2.0), reed(note, n, 2048u)); }
fn effects(input: vec2f, samp: i32, time: f32) -> vec2f {
  let wide = chorus(0u, 2000u, input, time, 0.8, 4.0, 0.5);
  return echo(4001u, 60000u, wide, 0.37, 0.6, 0.6);
}` };
      const whole = await (await create(piece)).render(0, 3.2 * rate);
      const jumper = await create(piece);
      const parts = [[2.6, 0.5], [0.4, 0.7], [1.1, 1.2], [1.1, 1.2], [0, 0.2]];
      const differences: number[] = [];
      for (const [from, length] of parts) {
        const samples = await jumper.render(Math.round(from! * rate), Math.round(length! * rate));
        let difference = 0;
        for (let i = 0; i < samples.length; i++) difference = Math.max(difference, Math.abs(samples[i]! - whole[Math.round(from! * rate) * 2 + i]!));
        differences.push(difference);
      }
      // Ten seconds of effects: a jump back resumes from the checkpoint saved near 4.5 s.
      const long = { duration: 10, code: `fn mainSound(samp: i32, time: f32) -> vec2f { return vec2f(0.2 * noiseAt(samp) * step(0.5, fract(time))); }
fn effects(input: vec2f, samp: i32, time: f32) -> vec2f { return echo(0u, 60000u, input, 1.3, 0.7, 0.8); }` };
      const longWhole = await (await create(long)).render(0, 10 * rate);
      const longJumper = await create(long);
      await longJumper.render(8 * rate, rate);
      const resumed = await longJumper.render(6 * rate, rate);
      let longDifference = 0;
      for (let i = 0; i < resumed.length; i++) longDifference = Math.max(longDifference, Math.abs(resumed[i]! - longWhole[12 * rate + i]!));
      differences.push(longDifference);
      return {
        string: { pitch: pitch(string, 0.3), early: peak(string, 0.2, 0.3), late: peak(string, 1.2, 1.3), damped: peak(string, 1.8, 1.9) },
        clarinet: { pitch: pitch(clarinet, 0.4), level: peak(clarinet, 0.4, 0.6) },
        lowPass: [await lowPass(200), await lowPass(5000)],
        echoes: [0.1, 0.35, 0.6, 0.85].map(t => peak(echoes, t - 0.002, t + 0.002)), between: peak(echoes, 0.15, 0.3),
        squeezed: peak(squeezed, 0.8, 1), differences,
      };
    });
    // Plucked A4: in tune, fading over its 1 s decay, damped after the note.
    expect(result.string.pitch).toBeCloseTo(440, -1);
    expect(result.string.late).toBeLessThan(0.5 * result.string.early);
    expect(result.string.damped).toBeLessThan(0.01);
    expect(Math.abs(result.clarinet.pitch / 440 - 1)).toBeLessThan(0.03);
    expect(result.clarinet.level).toBeGreaterThan(0.05);
    expect(result.lowPass[0]).toBeGreaterThan(0.9);
    expect(result.lowPass[1]).toBeLessThan(0.02);
    // The click, its first echo (wet 1), then each pass fed back at one half.
    result.echoes.forEach((value, i) => expect(value).toBeCloseTo([1, 1, 0.5, 0.25][i]!, 2));
    expect(result.between).toBeLessThan(1e-6);
    expect(result.squeezed).toBeCloseTo(10 ** (-15 / 20), 1);
    for (const difference of result.differences) expect(difference).toBe(0);
  } finally {
    await browser.close();
  }
});

// Impact sounds: particle bounces computed on WebGPU with the view's steps, heard as material modes.
test('impact sounds follow particle bounces and ring with the modes of the struck material', async ({ baseURL }) => {
  const browser = await chromium.launch({
    channel: 'chrome', args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist'],
  });
  const page = await browser.newPage();
  try {
    await page.route('**/music-test-blank', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }));
    await page.goto(`${baseURL}/music-test-blank`);
    test.skip(!await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU indisponible dans Chrome.');
    const result = await page.evaluate(async () => {
      const shaderPath = '/src/music/sound-shader.ts';
      const impactPath = '/src/music/sound-impact.ts';
      const particlePath = '/src/render/particle-compute.ts';
      const [s, i, p] = await Promise.all([import(/* @vite-ignore */ shaderPath), import(/* @vite-ignore */ impactPath), import(/* @vite-ignore */ particlePath)]);
      const device = await (await navigator.gpu.requestAdapter())!.requestDevice();
      const rate = 44_100;
      const drop = {
        count: 1, seed: 1, emission: { kind: 'burst' }, lifetime: 2.5, origin: [0, 2, 0], positionSpread: [0, 0, 0], velocity: [0, 0, 0],
        velocitySpread: [0, 0, 0], gravity: [0, -9.8, 0], wind: [0, 0, 0], turbulence: 0, step: 0.012, restitution: 0.5, ground: 0,
      };
      const ground = (await p.computeParticleContacts(device, drop, 2, 0.5)).contacts;
      // The view at the first contact shows the particle on the ground.
      const shown = await p.computeParticleSamples(device, drop, ground[0].time, ground[0].time);
      const sphere = (await p.computeParticleContacts(device, { ...drop, ground: undefined, sphere: { center: [0, 0, 0], radius: 0.5 } }, 1, 0.5)).contacts;
      // Goertzel power of the left channel around one frequency over [from, to).
      const power = (data: Float32Array, hz: number, from: number, to: number) => {
        let s1 = 0, s2 = 0;
        const k = 2 * Math.cos(2 * Math.PI * hz / rate);
        for (let n = from * rate; n < to * rate; n++) { const s0 = data[2 * n]! + k * s1 - s2; s2 = s1; s1 = s0; }
        return (s1 * s1 + s2 * s2 - k * s1 * s2) / ((to - from) * rate) ** 2;
      };
      const peak = (data: Float32Array, from: number, to: number) => {
        let value = 0;
        for (let n = Math.floor(from * rate); n < to * rate; n++) value = Math.max(value, Math.abs(data[2 * n]!));
        return value;
      };
      const hit = async (material: string) => {
        const renderer = await s.SoundShaderRenderer.create(device, s.validateSoundShader({
          duration: 1.5, code: 'fn mainSound(samp: i32, time: f32) -> vec2f { return impactScore(samp); }',
          impacts: [{ hits: [{ time: 0.1, position: [0, 0, -1], speed: 5 }], ground: i.soundMaterial(material) }],
        }));
        return renderer.render(0, 1.5 * rate);
      };
      const metal = await hit('metal');
      const wood = await hit('wood');
      // End to end: the bounces of the drop become the impacts of a sound.
      const bouncing = await s.SoundShaderRenderer.create(device, s.validateSoundShader({
        duration: 2, code: 'fn mainSound(samp: i32, time: f32) -> vec2f { return impactScore(samp); }',
        impacts: [{ particles: drop, ground: i.soundMaterial('stone') }],
      }));
      const heard = await bouncing.render(0, 2 * rate);
      return {
        ground: ground.slice(0, 2).map((contact: { time: number; speed: number; surface: number }) => [contact.time, contact.speed, contact.surface]), shownY: shown.positions[1],
        sphere: sphere.slice(0, 1).map((contact: { time: number; speed: number; surface: number; position: number[] }) => [contact.time, contact.speed, contact.surface, contact.position[1]]),
        metal: { mode: power(metal, 520, 0.2, 0.4), off: power(metal, 400, 0.2, 0.4), early: peak(metal, 0.15, 0.25), late: peak(metal, 1.0, 1.1), before: peak(metal, 0, 0.09) },
        wood: { early: peak(wood, 0.1, 0.15), late: peak(wood, 0.6, 0.7) },
        events: bouncing.impacts.events.map((event: { time: number; amplitude: number }) => [event.time, event.amplitude]),
        onset: peak(heard, ground[0].time - 0.03, ground[0].time - 0.006), struck: peak(heard, ground[0].time, ground[0].time + 0.05),
      };
    });
    // Free fall from 2 m: sqrt(2 h / g) = 0.639 s at sqrt(2 g h) = 6.26 m/s, then half as fast 0.639 s later.
    expect(result.ground[0]![0]).toBeCloseTo(0.639, 1);
    expect(result.ground[0]![1]).toBeCloseTo(6.26, 0);
    expect(result.ground[1]![0]! - result.ground[0]![0]!).toBeCloseTo(0.639, 1);
    expect(result.ground[1]![1]).toBeCloseTo(3.13, 0);
    expect(result.shownY).toBeCloseTo(0, 1);
    // Onto the sphere of radius 0.5: 1.5 m of fall.
    expect(result.sphere[0]![0]).toBeCloseTo(Math.sqrt(3 / 9.8), 1);
    expect(result.sphere[0]![2]).toBe(1);
    expect(result.sphere[0]![3]).toBeCloseTo(0.5, 2);
    // Metal rings on its first mode (520 Hz) and long; wood dies within half a second; nothing before the hit.
    expect(result.metal.mode).toBeGreaterThan(20 * result.metal.off);
    expect(result.metal.late).toBeGreaterThan(0.3 * result.metal.early);
    expect(result.metal.before).toBe(0);
    expect(result.wood.late).toBeLessThan(0.01 * result.wood.early);
    // Bounces at 6.26 then 3.13 m/s (speedScale 5): full, then 0.63 strength; heard when they strike.
    expect(result.events[0]![1]).toBe(1);
    expect(result.events[1]![1]).toBeCloseTo(0.63, 1);
    expect(result.onset).toBe(0);
    expect(result.struck).toBeGreaterThan(0.01);
  } finally {
    await browser.close();
  }
});
