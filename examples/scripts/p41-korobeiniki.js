// Priorité 41 : extrait animé du motif traditionnel de Korobeiniki.
const score = await scoreImage("./examples/music/korobeiniki.musicxml", {
  animation: true,
});
const music = score.animation;
log("Korobeiniki : mélodie traditionnelle russe, 14 mesures complètes à 144 BPM (environ 23,3 secondes).");
log("Mesure : 4/4 (quatre noires par mesure ; la mesure ne fixe pas le tempo).");
log(music.tempoDefault ? `Tempo absent : ${music.tempo} noires/minute par défaut.` : `Tempo : ${music.tempo} noires/minute.`);
log("Les notes viennent du MusicXML ; le script dessine le papier, la portée et les notes.");
const end = Math.round(Math.max(...music.notes.map(note => (note.time + note.duration) * 24)));
texture = new Image();
texture.file = "./examples/music/paper001-color.jpg";
texture.colorspace = "srgb_texture";
paper = new StandardSurface();
paper.base_color = texture.out * [0.11, 0.12, 0.15];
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
staffInk = new StandardSurface();
staffInk.base_color = [0.018, 0.016, 0.014];
staffInk.metalness = 0;
staffInk.specular = 0.1;
staffInk.specular_roughness = 0.78;
noteMetal = new StandardSurface();
noteMetal.base_color = [0.72, 0.34, 0.1];
noteMetal.metalness = 0.72;
noteMetal.specular = 0.8;
noteMetal.specular_roughness = 0.22;
noteMetal.emission = 4.5;
noteMetal.emission_color = [1, 0.4, 0.12];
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
trailMaterial.emission = 2.5;
trailMaterial.emission_color = [1, 0.38, 0.1];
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
    const hiddenAt = Math.min(timelineEnd, visibleAt + 16, activeEnd + 16);
    if (height < 0.004 || visibleAt >= hiddenAt) continue;
    const horizontal = Math.hypot(delta[0], delta[1]);
    const degrees = 180 / Math.PI;
    const segment = new Cylinder({
      radius: 0.008,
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
new Plane({ width: width + 2.4, length: length + 2.4, material: paper });
for (const y of music.staffLines) {
  new Cylinder({ radius: 0.0045, height: width, axis: "X", resolution: 32,
    translate: [0, 0.008, (y - 0.5) * length], material: staffInk });
}
new DistantLight({ intensity: 1, rotate: [-42, -28, 0], color: [0.84, 0.91, 1] });
new DistantLight({ intensity: 0.4, rotate: [28, 52, 0], color: [1, 0.55, 0.26] });
new PointLight({ translate: [-2.4, 3.2, 1.5], radius: 0.12, intensity: 12, color: [0.72, 0.84, 1] });
new PointLight({ translate: [2.5, 2.4, -1.6], radius: 0.3, intensity: 8, color: [1, 0.58, 0.3] });

if (music.notes.length) {
  const point = note => [(note.x - 0.5) * width, radius, (note.y - 0.5) * length];
  const staffSpaces = [];
  for (let staff = 0; staff + 4 < music.staffLines.length; staff += 5) {
    for (let line = 0; line < 4; line++) {
      staffSpaces.push(Math.abs(music.staffLines[staff + line + 1] - music.staffLines[staff + line]) * length);
    }
  }
  const staffSpace = staffSpaces.length
    ? staffSpaces.reduce((sum, value) => sum + value, 0) / staffSpaces.length
    : length * 0.01;
  const horizontalStaffSpace = staffSpace * (width / score.width) / (length / score.height);
  const headWidth = horizontalStaffSpace * 1.5;
  const headHeight = staffSpace;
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
  const addPlayedPart = (createPart, hit) => {
    const unplayed = createPart(notePlastic);
    setPlayedVisibility(unplayed, hit, false);
    const played = createPart(noteMetal);
    setPlayedVisibility(played, hit, true);
  };
  const addNoteSegment = (from, to, lineRadius, hit) => {
    const dx = to[0] - from[0];
    const dz = to[1] - from[1];
    const segmentLength = Math.hypot(dx, dz);
    addPlayedPart(material => new Cylinder({
      radius: lineRadius,
      height: segmentLength,
      axis: "Z",
      resolution: 12,
      translate: [(from[0] + to[0]) / 2, 0.028, (from[1] + to[1]) / 2],
      rotate: [0, Math.atan2(dx, dz) * 180 / Math.PI, 0],
      material,
    }), hit);
  };
  const staffCenters = [];
  for (let i = 0; i + 4 < music.staffLines.length; i += 5) {
    staffCenters.push(music.staffLines.slice(i, i + 5).reduce((sum, line) => sum + line, 0) / 5);
  }
  for (const note of music.notes) {
    const position = point(note);
    const hit = note.time * 24;
    const durationBeats = note.duration * music.tempo / 60;
    const openHead = durationBeats >= 2;
    const stemmed = durationBeats < 4;
    if (openHead) {
      const segments = 12;
      for (let segment = 0; segment < segments; segment++) {
        const fromAngle = segment * Math.PI * 2 / segments;
        const toAngle = (segment + 1) * Math.PI * 2 / segments;
        addNoteSegment(
          [position[0] + headWidth / 2 * Math.cos(fromAngle), position[2] + headHeight / 2 * Math.sin(fromAngle)],
          [position[0] + headWidth / 2 * Math.cos(toAngle), position[2] + headHeight / 2 * Math.sin(toAngle)],
          horizontalStaffSpace * 0.1,
          hit,
        );
      }
    } else {
      addPlayedPart(material => new Sphere({ radius: headHeight / 2, resolution: 16, scale: [headWidth / headHeight, 0.12, 1],
        translate: [position[0], 0.028, position[2]], material }), hit);
    }
    const center = staffCenters.reduce((closest, candidate) =>
      Math.abs(candidate - note.y) < Math.abs(closest - note.y) ? candidate : closest, staffCenters[0] ?? 0.5);
    const stemDirection = note.y > center ? -1 : 1;
    if (stemmed) {
      const stemLength = staffSpace * 3.5;
      const stemX = position[0] - stemDirection * headWidth / 2;
      const stemStart = position[2] + stemDirection * headHeight / 2;
      const stemEnd = stemStart + stemDirection * stemLength;
      addPlayedPart(material => new Cylinder({ radius: horizontalStaffSpace * 0.05, height: stemLength, axis: "Z", resolution: 12,
        translate: [stemX, 0.028, (stemStart + stemEnd) / 2], material }), hit);

      const flagCount = durationBeats < 1 ? Math.min(4, Math.ceil(Math.log2(1 / durationBeats))) : 0;
      for (let flag = 0; flag < flagCount; flag++) {
        const flagZ = stemEnd + stemDirection * flag * staffSpace * 0.42;
        const bend = [stemX + horizontalStaffSpace * 0.58, flagZ + stemDirection * staffSpace * 0.42];
        const tip = [bend[0] + horizontalStaffSpace * 0.32, bend[1] + stemDirection * staffSpace * 0.45];
        addNoteSegment([stemX, flagZ], bend, horizontalStaffSpace * 0.1, hit);
        addNoteSegment(bend, tip, horizontalStaffSpace * 0.1, hit);
      }
    }
  }
  const groups = new Map();
  for (const note of music.notes) {
    const key = `${note.part}:${note.voice}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(note);
  }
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
            radius + 0.12 * 4 * u * (1 - u),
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
          { time: (show + hit) / 2, translate: [(start[0] + target[0]) / 2, radius + 0.12, (start[2] + target[2]) / 2] },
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
  let smoothedBall;
  let smoothedEye;
  let smoothedAim;
  let heading = [1, 0];
  for (const [index, key] of (cameraFollowKeys ?? []).entries()) {
    if (key.time === cameraTime) continue;
    const elapsed = cameraTime < 0 ? 0 : (key.time - cameraTime) / 24;
    const alpha = cameraTime < 0 ? 1 : 1 - Math.exp(-elapsed / 0.3);
    smoothedBall = smoothedBall
      ? smoothedBall.map((value, axis) => value + (key.translate[axis] - value) * alpha)
      : [...key.translate];
    const next = cameraFollowKeys[Math.min(index + 8, cameraFollowKeys.length - 1)];
    const dx = next.translate[0] - key.translate[0];
    const dz = next.translate[2] - key.translate[2];
    const directionLength = Math.hypot(dx, dz);
    if (directionLength > 1e-4) heading = [dx / directionLength, dz / directionLength];
    const [x, y, z] = smoothedBall;
    const desiredEye = [x - heading[0] * 1.6, 0.6 + y * 0.15, z - heading[1] * 1.6];
    const desiredAim = [next.translate[0], 0.02, next.translate[2]];
    smoothedEye = smoothedEye
      ? smoothedEye.map((value, axis) => value + (desiredEye[axis] - value) * alpha)
      : desiredEye;
    smoothedAim = smoothedAim
      ? smoothedAim.map((value, axis) => value + (desiredAim[axis] - value) * alpha)
      : desiredAim;
    setCamera({ eye: smoothedEye, target: smoothedAim, fov: 36 });
    await addCameraKeyframe(key.time);
    cameraTime = key.time;
  }
  if (cameraTime < end) await addCameraKeyframe(end);
  await setCameraTime(0);
}
const grade = new ImageShader();
grade.bloomStrength = 0.8;
grade.bloomThreshold = 1.1;
await postprocess(grade.out);
render.backend = "raster";
render.resolution = 512;
render.environment = true;
await render();
sound = new SoundShader({ notes: music.notes });
sound.code = /* wgsl */ `fn mainSound(samp: i32, time: f32) -> vec2f { return vec2f(0.8 * scoreInstrument(SINE, samp)); }`;
await soundtrack(sound);
await setTime(24);
await render();
// Exports (décommenter) : image à 1 s, puis vidéo complète avec le son.
// await save("p41-korobeiniki.png");
// await setTime(0);
// await video("p41-korobeiniki.mp4", { start: 0, end, fps: 25 });
