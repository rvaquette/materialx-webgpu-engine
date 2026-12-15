// Priorité 41, étape 2 : trajectoires précalculées sur les notes MusicXML.
const score = await scoreImage("./examples/music/p41-score.musicxml", { animation: true });
const music = score.animation;
log("Mesure : 4/4 (quatre noires par mesure ; la mesure ne fixe pas le tempo).");
log(music.tempoDefault ? `Tempo absent : ${music.tempo} noires/minute par défaut.` : `Tempo : ${music.tempo} noires/minute.`);
texture = new Image();
texture.file = score.image;
texture.colorspace = "srgb_texture";
paper = new StandardSurface();
paper.base_color = texture.out;
paper.specular_roughness = 0.9;
glow = new StandardSurface();
glow.base_color = [1, 0.45, 0.06];
glow.emission = 8;
glow.emission_color = [1, 0.35, 0.03];
const width = 6;
const length = width * score.height / score.width;
const radius = 0.022;
new Plane({ width, length, material: paper });
new DistantLight({ intensity: 3, rotate: [-45, 0, 0] });

if (music.notes.length) {
  const point = note => [(note.x - 0.5) * width, radius, (note.y - 0.5) * length];
  const groups = new Map();
  for (const note of music.notes) {
    const key = `${note.part}:${note.voice}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(note);
  }
  const end = Math.max(240, ...music.notes.map(note => (note.time + note.duration) * 24));
  for (const voice of groups.values()) {
    const primary = [];
    const chords = [];
    for (const note of voice) {
      if (primary.length && primary[primary.length - 1].time === note.time) chords.push(note);
      else primary.push(note);
    }
    const first = point(primary[0]);
    const keys = [{ time: 0, translate: first }];
    for (let i = 1; i < primary.length; i++) {
      const a = primary[i - 1];
      const b = primary[i];
      const from = point(a);
      const to = point(b);
      for (let step = 1; step <= 8; step++) {
        const u = step / 8;
        keys.push({
          time: (a.time + (b.time - a.time) * u) * 24,
          translate: [
            from[0] + (to[0] - from[0]) * u,
            radius + 0.4 * 4 * u * (1 - u),
            from[2] + (to[2] - from[2]) * u,
          ],
        });
      }
    }
    if (keys[keys.length - 1].time < end) keys.push({ time: end, translate: point(primary[primary.length - 1]) });
    const ball = new Sphere({ radius, resolution: 16, material: glow });
    ball.translateKeyframes = keys;
    for (const note of chords) {
      const hit = note.time * 24;
      const show = Math.max(0, hit - 6);
      const hide = hit + 6;
      const target = point(note);
      const previous = primary.filter(item => item.time < note.time).at(-1);
      const start = previous ? point(previous) : target;
      const extra = new Sphere({ radius, resolution: 16, material: glow });
      if (show < hit) {
        extra.translateKeyframes = [
          { time: show, translate: start },
          { time: (show + hit) / 2, translate: [(start[0] + target[0]) / 2, radius + 0.3, (start[2] + target[2]) / 2] },
          { time: hit, translate: target },
          { time: hide, translate: target },
        ];
        extra.visibilityKeyframes = [
          ...(show > 0 ? [{ time: 0, visible: false }] : []),
          { time: show, visible: true },
          { time: hide, visible: false },
        ];
      } else {
        extra.translate = target;
        extra.visibilityKeyframes = [{ time: 0, visible: true }, { time: hide, visible: false }];
      }
    }
  }

  let cameraTime = -1;
  for (const note of music.notes) {
    const time = note.time * 24;
    if (time === cameraTime) continue;
    const position = point(note);
    if (cameraTime < 0 && time > 0) {
      setCamera({ eye: [position[0], 2.4, position[2] + 1.8], target: [position[0], 0, position[2]], fov: 32 });
      await addCameraKeyframe(0);
    }
    setCamera({ eye: [position[0], 2.4, position[2] + 1.8], target: [position[0], 0, position[2]], fov: 32 });
    await addCameraKeyframe(time);
    cameraTime = time;
  }
  if (cameraTime < end) await addCameraKeyframe(end);
  await setCameraTime(0);
}
render.backend = "raster";
render.resolution = 512;
await render();
// await save("p41-etape-2.png");
// await video("p41-etape-2.mp4", { start: 0, end: 240, fps: 25 });
