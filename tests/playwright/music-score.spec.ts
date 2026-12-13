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
    let unsupported = '';
    try {
      await renderScoreImage(xml.replace('</measure>', '<barline><repeat direction="backward"/></barline></measure>'), true);
    } catch (reason) { unsupported = String(reason); }
    let tempoChange = '';
    try {
      await renderScoreImage(xml.replace('</measure>', '<direction><direction-type><words>Tempo</words></direction-type><sound tempo="90"/></direction></measure>'), true);
    } catch (reason) { tempoChange = String(reason); }
    const background = [...data.slice(0, 3)];
    return { animation: score.animation, headHasInk, background, tempo90: at90.animation?.tempo, ensemble: ensemble.animation, unsupported, tempoChange };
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
  expect(result.unsupported).toContain('<repeat>');
  expect(result.tempoChange).toContain('tempo doit précéder les notes');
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
