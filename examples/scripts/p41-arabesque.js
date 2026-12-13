// Priorité 41 : extrait animé de l'Arabesque fournie (mesures 1 à 5).
const score = await scoreImage("./examples/music/arabesque.mxl", {
  animation: true,
  excerptSeconds: 10,
  paperTexture: "./examples/music/paper001-color.jpg",
});
const music = score.animation;
log("Arabesque : mesures 1 à 5, extrait de 10 secondes.");
log("Mesure : 4/4 (quatre noires par mesure ; la mesure ne fixe pas le tempo).");
log(music.tempoDefault ? `Tempo absent : ${music.tempo} noires/minute par défaut.` : `Tempo : ${music.tempo} noires/minute.`);
texture = new Image();
texture.file = score.image;
texture.colorspace = "srgb_texture";
paper = new StandardSurface();
paper.base_color = texture.out;
paper.specular_roughness = 0.9;
glow = new StandardSurface();
glow.base_color = [0.68, 0.3, 0.055];
glow.metalness = 1;
glow.specular = 1;
glow.specular_roughness = 0.06;
glow.coat = 0.8;
glow.coat_roughness = 0.05;
glow.emission = 0.9;
glow.emission_color = [1, 0.52, 0.18];
staffMetal = new StandardSurface();
staffMetal.base_color = [0.36, 0.5, 0.72];
staffMetal.metalness = 1;
staffMetal.specular = 1;
staffMetal.specular_roughness = 0.1;
noteMetal = new StandardSurface();
noteMetal.base_color = [0.72, 0.34, 0.1];
noteMetal.metalness = 0.72;
noteMetal.specular = 0.8;
noteMetal.specular_roughness = 0.22;
noteMetal.emission = 0.22;
noteMetal.emission_color = [1, 0.28, 0.06];
notePlastic = new StandardSurface();
notePlastic.base_color = [0.008, 0.012, 0.02];
notePlastic.metalness = 0;
notePlastic.specular = 0.16;
notePlastic.specular_roughness = 0.42;
trailTexture = new Image();
trailTexture.file = "./examples/music/trail-glow.svg";
trailTexture.colorspace = "srgb_texture";
trailMaterial = new StandardSurface();
trailMaterial.base_color = trailTexture.out;
trailMaterial.emission = 1.8;
trailMaterial.emission_color = trailTexture.out;
trailMaterial.specular_roughness = 0.28;
const width = 6;
const length = 4 * width * score.height / score.width;
const radius = 0.022;
function addTrailSegments(keys, timelineEnd, activeEnd = timelineEnd) {
  for (let i = 1; i < keys.length; i++) {
    const from = keys[i - 1];
    const to = keys[i];
    const delta = to.translate.map((value, axis) => value - from.translate[axis]);
    const height = Math.hypot(...delta);
    const visibleAt = to.time;
    const hiddenAt = Math.min(timelineEnd, visibleAt + 8, activeEnd + 8);
    if (height < 0.004 || visibleAt >= hiddenAt) continue;
    const horizontal = Math.hypot(delta[0], delta[1]);
    const degrees = 180 / Math.PI;
    const segment = new Cylinder({
      radius: 0.011,
      height,
      axis: "Y",
      resolution: 10,
      translate: from.translate.map((value, axis) => (value + to.translate[axis]) / 2),
      rotate: [Math.atan2(delta[2], horizontal) * degrees, 0, Math.atan2(-delta[0], delta[1]) * degrees],
      material: trailMaterial,
    });
    segment.visibilityKeyframes = [
      { time: 0, visible: false },
      { time: visibleAt, visible: true },
      { time: hiddenAt, visible: false },
    ];
  }
}
new Plane({ width, length, material: paper });
for (const y of music.staffLines) {
  new Cylinder({ radius: 0.0045, height: width, axis: "X", resolution: 32,
    translate: [0, 0.008, (y - 0.5) * length], material: staffMetal });
}
new DistantLight({ intensity: 1, rotate: [-42, -28, 0], color: [0.84, 0.91, 1] });
new DistantLight({ intensity: 0.4, rotate: [28, 52, 0], color: [1, 0.55, 0.26] });
new PointLight({ translate: [-2.4, 3.2, 1.5], radius: 0.12, intensity: 12, color: [0.72, 0.84, 1] });
new PointLight({ translate: [2.5, 2.4, -1.6], radius: 0.3, intensity: 8, color: [1, 0.58, 0.3] });

if (music.notes.length) {
  const point = note => [(note.x - 0.5) * width, radius, (note.y - 0.5) * length];
  const setPlayedVisibility = (object, hit, played) => {
    if (hit <= 0) {
      object.visible = played;
      return;
    }
    object.visibilityKeyframes = [
      { time: 0, visible: !played },
      { time: hit, visible: played },
    ];
  };
  const staffCenters = [];
  for (let i = 0; i + 4 < music.staffLines.length; i += 5) {
    staffCenters.push(music.staffLines.slice(i, i + 5).reduce((sum, line) => sum + line, 0) / 5);
  }
  for (const note of music.notes) {
    const position = point(note);
    const hit = note.time * 24;
    const head = new Sphere({ radius: 0.05 / 3, resolution: 16, scale: [1.9, 0.26, 1.25],
      translate: [position[0], 0.028, position[2]], material: notePlastic });
    setPlayedVisibility(head, hit, false);
    const playedHead = new Sphere({ radius: 0.05 / 3, resolution: 16, scale: [1.9, 0.26, 1.25],
      translate: [position[0], 0.028, position[2]], material: noteMetal });
    setPlayedVisibility(playedHead, hit, true);
    const center = staffCenters.reduce((closest, candidate) =>
      Math.abs(candidate - note.y) < Math.abs(closest - note.y) ? candidate : closest, staffCenters[0] ?? 0.5);
    const stemDirection = note.y > center ? -1 : 1;
    const stemLength = 0.16 / 3;
    const stem = new Cylinder({ radius: 0.01 / 3, height: stemLength, axis: "Z", resolution: 12,
      translate: [position[0] - stemDirection * 0.03, 0.026, position[2] + stemDirection * stemLength / 2],
      material: notePlastic });
    setPlayedVisibility(stem, hit, false);
    const playedStem = new Cylinder({ radius: 0.01 / 3, height: stemLength, axis: "Z", resolution: 12,
      translate: [position[0] - stemDirection * 0.03, 0.026, position[2] + stemDirection * stemLength / 2],
      material: noteMetal });
    setPlayedVisibility(playedStem, hit, true);
  }
  const groups = new Map();
  for (const note of music.notes) {
    const key = `${note.part}:${note.voice}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(note);
  }
  const end = Math.max(240, ...music.notes.map(note => (note.time + note.duration) * 24));
  let cameraFollowKeys;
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
    cameraFollowKeys ??= keys;
    const ball = new Sphere({ radius, resolution: 16, material: glow });
    ball.translateKeyframes = keys;
    addTrailSegments(keys, end);
    for (const note of chords) {
      const hit = note.time * 24;
      const show = Math.max(0, hit - 6);
      const hide = hit + 6;
      const target = point(note);
      const previous = primary.filter(item => item.time < note.time).at(-1);
      const start = previous ? point(previous) : target;
      const extra = new Sphere({ radius, resolution: 16, material: glow });
      if (show < hit) {
        const chordKeys = [
          { time: show, translate: start },
          { time: (show + hit) / 2, translate: [(start[0] + target[0]) / 2, radius + 0.3, (start[2] + target[2]) / 2] },
          { time: hit, translate: target },
          { time: hide, translate: target },
        ];
        extra.translateKeyframes = chordKeys;
        addTrailSegments(chordKeys, end, hide);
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
  let smoothedTarget;
  for (const key of cameraFollowKeys ?? []) {
    if (key.time === cameraTime) continue;
    const elapsed = cameraTime < 0 ? 0 : (key.time - cameraTime) / 24;
    const alpha = cameraTime < 0 ? 1 : 1 - Math.exp(-elapsed / 0.2);
    smoothedTarget = smoothedTarget
      ? smoothedTarget.map((value, axis) => value + (key.translate[axis] - value) * alpha)
      : [...key.translate];
    const [x, y, z] = smoothedTarget;
    setCamera({ eye: [x + 0.18, 3.2 + y * 0.3, z + 0.75], target: [x, y, z], fov: 38 });
    await addCameraKeyframe(key.time);
    cameraTime = key.time;
  }
  if (cameraTime < end) await addCameraKeyframe(end);
  await setCameraTime(0);
}
const grade = new ImageShader();
grade.bloomStrength = 0.65;
grade.bloomThreshold = 1.1;
await postprocess(grade.out);
render.backend = "raster";
render.resolution = 512;
render.environment = true;
await render();
await scoreAudio(music, { waveform: "sine" });
await setTime(24);
await render();
await save("p41-arabesque.png");
await setTime(0);
await video("p41-arabesque.mp4", { start: 0, end: 240, fps: 25 });
