// Priorité 42 : visualisation de Korobeiniki proche de la vidéo de référence de Polyfjord.
// Partition MusicXML gravée en vecteurs et extrudée sur papier Paper001 en relief, formes
// lumineuses arrondies à l'avant qui sautent de note en note en laissant une traînée, caméra rasante et son.
const MODE = "raster";      // "raster" : aperçu rapide ; "still" : images path tracing ; "final" : vidéo à 60 i/s (heures)
// Améliorations actives (cumulatives) : 0 rendu de base ; 1 ambiance sombre éclairée par les voix ;
// 2 flash, onde et écrasement à l'impact ; 3 arcs selon l'intervalle, traînée longue, flou de
// mouvement ; 4 caméra cinématographique ; 5 nuances → intensité ; 6 post-traitement ; 7 qualité finale.
const STEPS = 7;
const MEASURES = 0;           // 0 : partition complète (89 mesures, environ 152 s) ; sinon les N premières
const FPS = 60;
const VIDEO = [0, 20];        // plage rendue par la vidéo, en secondes (segments : ≤ 60 s)
const SAMPLES = STEPS >= 7 ? 48 : 16; // échantillons par image de la vidéo finale, débruitée image par image
const DEPTH = STEPS >= 7 ? 3 : 2;     // rebonds du path tracer : l'éclairage direct des formes lumineuses domine
const TC = 24;                // codes temporels USD par seconde
const OFFSET = [-0.62, 0.36, 0.52]; // caméra : décalage constant depuis le point suivi

const score = await scoreImage("./examples/music/korobeiniki-piano.musicxml", {
  animation: true, vector: true, ...(MEASURES ? { excerptMeasures: MEASURES } : {}),
});
const music = score.animation;
const end = Math.max(...music.notes.map(note => note.time + note.duration));
log(`Korobeiniki : ${MEASURES || "toutes les"} mesures, ${music.notes.length} notes, ${end.toFixed(2)} s, ${music.glyphs.length} glyphes.`);

// Échelle : un interligne de portée vaut 0,1 unité de scène ; la gravure garde ses proportions.
const gaps = [];
for (let i = 0; i + 1 < music.staffLines.length; i++) {
  const gap = music.staffLines[i + 1] - music.staffLines[i];
  if (gap < 0.06) gaps.push(gap);
}
const space = gaps.reduce((sum, gap) => sum + gap, 0) / gaps.length;
const length = 0.1 / space;
const width = length * score.width / score.height;
const INK = 0.012;
const point = (note, lift = 0) => [(note.x - 0.5) * width, INK + 0.015 + lift, (note.y - 0.5) * length];

// --- Papier et encre -------------------------------------------------------------------------
uv = new Texcoord("vector2");
tiling = new Multiply("vector2");
tiling.in1 = uv.out;
tiling.in2 = [(width + 4) / 2.6, (length + 4) / 2.6 * 1024 / 600];
paperColor = new Image("color3");
paperColor.file = "./examples/music/paper001-color.jpg";
paperColor.colorspace = "srgb_texture";
paperColor.texcoord = tiling.out;
paperRough = new Image("float");
paperRough.file = "./examples/music/paper001-roughness.jpg";
paperRough.texcoord = tiling.out;
paperNormalMap = new Image("vector3");
paperNormalMap.file = "./examples/music/paper001-normal.jpg";
paperNormalMap.texcoord = tiling.out;
paperNormal = new Normalmap();
paperNormal.in = paperNormalMap.out;
paperNormal.scale = 3;
paper = new StandardSurface();
paper.base_color = paperColor.out * [0.78, 0.72, 0.66];
paper.specular = 0.3;
paper.specular_roughness = paperRough.out;
paper.normal = paperNormal.out;

ink = new StandardSurface();
ink.base_color = [0.006, 0.0055, 0.005];
ink.specular = 0.45;
ink.specular_roughness = 0.42;

new Plane({ width: width + 4, length: length + 4, material: paper });
const engraved = new Set(["notehead", "stem", "flag", "beam", "ledger", "barline", "staff", "clef", "keysignature",
  "timesignature", "modifier", "tie"]);
new Extrusion({
  shapes: music.glyphs.filter(glyph => engraved.has(glyph.kind)).map(glyph => glyph.contours),
  width, length, depth: INK, material: ink,
});

// --- Trajectoires : une forme lumineuse par note simultanée de chaque voix-----------------------------
const voices = new Map();
for (const note of music.notes) {
  const key = `${note.part}:${note.voice}`;
  if (!voices.has(key)) voices.set(key, new Map());
  const onsets = voices.get(key);
  if (!onsets.has(note.time)) onsets.set(note.time, []);
  onsets.get(note.time).push(note);
}
const lanes = [];
for (const [key, onsets] of voices) {
  const steps = [...onsets].sort((a, b) => a[0] - b[0]).map(([time, notes]) => ({ time, notes: notes.sort((a, b) => b.midi - a.midi) }));
  const count = Math.max(...steps.map(step => step.notes.length));
  for (let lane = 0; lane < count; lane++) {
    lanes.push({ key, lane, hits: steps.map(step => ({ time: step.time, note: step.notes[Math.min(lane, step.notes.length - 1)] })) });
  }
}
log(`Voix : ${[...voices.keys()].join(", ")} ; ${lanes.length} formes lumineuses.`);
// Nuance de la note (vélocité MusicXML) à partir de l'étape 5, sinon une intensité moyenne.
const loudness = note => STEPS >= 5 ? note.velocity ?? 0.7 : 0.7;
// Hauteur du saut : selon la durée du vol, et à partir de l'étape 3 selon l'intervalle franchi.
const hop = (flight, from, to) => STEPS >= 3
  ? (0.03 + 0.3 * Math.min(flight, 0.6)) * (0.55 + 0.09 * Math.min(Math.abs(to.midi - from.midi), 12))
  : 0.06 + 0.45 * Math.min(flight, 0.5);
// Position sur la trajectoire à l'instant t, next étant l'indice de la première frappe à t ou après.
const segmentPosition = (hits, t, next) => {
  if (t <= hits[0].time) return point(hits[0].note);
  if (next >= hits.length) return point(hits[hits.length - 1].note);
  const hitFrom = hits[next - 1], hitTo = hits[next];
  const progress = (t - hitFrom.time) / (hitTo.time - hitFrom.time);
  const fromPoint = point(hitFrom.note), toPoint = point(hitTo.note);
  return [fromPoint[0] + (toPoint[0] - fromPoint[0]) * progress,
    fromPoint[1] + hop(hitTo.time - hitFrom.time, hitFrom.note, hitTo.note) * 4 * progress * (1 - progress),
    fromPoint[2] + (toPoint[2] - fromPoint[2]) * progress];
};
const frames = Math.round(end * FPS);
const samples = Array.from({ length: frames + 1 }, (_, i) => i / FPS);
// Trajectoire échantillonnée une fois à chaque image : les instants croissent, l'indice de la frappe
// suivante aussi (une recherche dans toutes les frappes à chaque image coûte des minutes en script).
const traceOf = hits => {
  let nextHit = 1;
  return samples.map(t => {
    while (nextHit < hits.length && t > hits[nextHit].time) nextHit++;
    return segmentPosition(hits, t, nextHit);
  });
};
// Position d'une voix à l'image i (bornée à la fin de la partition).
const pathAt = (lane, i) => lane.path[Math.min(Math.max(i, 0), frames)];

// Forme lumineuse : une tête arrondie prolongée sans raccord par une traînée qui s'affine vers
// l'arrière. Le tube suit toute la trajectoire ; st.s donne l'instant de chaque point (s × durée)
// et le matériau ne garde que les TRAIL dernières secondes, de plus en plus transparentes. L'effilé
// découpe le tube vu de côté : un point de largeur relative k reste visible si |N·V| ≥ √(1 − k²),
// V étant la direction de la caméra,
// ce qui réduit sa largeur apparente à k fois le rayon.
const RADIUS = 0.015;
const TRAIL = STEPS >= 3 ? 0.8 : 0.45;
// Une couleur par voix (main droite violette, main gauche verte), comme les captures de référence.
// Couleurs saturées et émission modérée : au-delà, le tone mapping blanchit toutes les voix.
const COLORS = [[0.55, 0.12, 1], [0.08, 1, 0.22], [1, 0.42, 0.05], [0.1, 0.5, 1]];
const colorOf = key => COLORS[[...voices.keys()].indexOf(key) % COLORS.length];
const emissive = (color, strength) => {
  const surface = new StandardSurface();
  surface.base_color = [0, 0, 0];
  surface.specular = 0;
  surface.emission = strength;
  surface.emission_color = color;
  return surface;
};
st = new Texcoord("vector2");
stParts = new Separate2("ND_separate2_vector2");
stParts.in = st.out;
clock = new Time();
age = clock.out - stParts.outx * (frames / FPS);
fade = new Clamp("float");
fade.in = 1 - age / TRAIL;
fade.low = 0;
fade.high = 1;
visible = new Ifgreatereq("float");
visible.value1 = age;
visible.value2 = 0;
visible.in1 = fade.out;
visible.in2 = 0;
surfaceNormal = new Normal();
surfaceNormal.space = "world";
// La caméra garde un décalage constant (OFFSET) : sa direction de vue est quasi constante.
facing = new Dotproduct("ND_dotproduct_vector3");
facing.in1 = surfaceNormal.out;
facing.in2 = OFFSET.map(value => value / Math.hypot(...OFFSET));
facingAmount = new Absval("float");
facingAmount.in = facing.out;
edge = new Sqrt("float");
edge.in = 1 - fade.out * fade.out;
tapered = new Ifgreatereq("float");
tapered.value1 = facingAmount.out;
tapered.value2 = edge.out;
tapered.in1 = visible.out;
tapered.in2 = 0;
trailOpacity = new Convert("ND_convert_float_color3");
trailOpacity.in = tapered.out;
const trailOf = color => {
  const surface = emissive(color, 2.2);
  surface.opacity = trailOpacity.out;
  return surface;
};

// À partir de l'étape 1, la scène est sombre : la lumière des voix éclaire le papier autour d'elles.
const HEAD_LIGHT = STEPS >= 1 ? 350 : 6;
for (const lane of lanes) {
  const color = colorOf(lane.key);
  lane.path = traceOf(lane.hits);
  const keys = lane.path.map((translate, i) => ({ time: samples[i] * TC, translate }));
  const front = new Sphere({ radius: RADIUS, resolution: 24, material: emissive(color, 2.2) });
  front.translateKeyframes = keys;
  if (STEPS >= 2) {
    // Écrasement à l'impact, d'autant plus marqué que la note est forte ; ignoré entre notes trop
    // rapprochées (arpèges, ornements).
    const squash = [];
    lane.hits.forEach((hit, k) => {
      const before = k ? hit.time - lane.hits[k - 1].time : Infinity;
      const after = k + 1 < lane.hits.length ? lane.hits[k + 1].time - hit.time : Infinity;
      if (hit.time < 0.05 || before < 0.14 || after < 0.14) return;
      const v = loudness(hit.note);
      squash.push({ time: (hit.time - 0.04) * TC, scale: 1 },
        { time: hit.time * TC, scale: [1 + 0.6 * v, 1 - 0.5 * v, 1 + 0.6 * v] },
        { time: (hit.time + 0.09) * TC, scale: 1 });
    });
    if (squash.length >= 2) front.scaleKeyframes = squash;
  }
  // Le path tracer éclaire par une sphère lumineuse confondue avec la tête ; le raster par un point.
  const light = MODE === "raster"
    ? new PointLight({ radius: RADIUS, intensity: HEAD_LIGHT / 3, color })
    : new SphereLight({ radius: RADIUS * 1.02, intensity: HEAD_LIGHT, color });
  light.translateKeyframes = keys;
  new Tube({ points: keys.map(key => key.translate), radius: RADIUS, resolution: 12, material: trailOf(color) });
}

// Notes frappées : leur tête, en relief au-dessus de l'encre, s'allume de la couleur de la voix
// pendant LIT secondes. Chaque note retrouve sa tête gravée par sa position. À partir de l'étape 2,
// la frappe jaillit en flash (FLASH secondes) et une onde lumineuse s'élargit autour de la note.
const LIT = 1.5;
const FLASH = 0.12;
const RIPPLE = 0.45;
const heads = music.glyphs.filter(glyph => glyph.kind === "notehead").map(glyph => {
  const xs = glyph.contours.flatMap(contour => contour.filter((_, i) => i % 2 === 0));
  const ys = glyph.contours.flatMap(contour => contour.filter((_, i) => i % 2 === 1));
  return { glyph, x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
});
// Les notes frappées au même instant dans une voix forment un seul objet, et seules celles de la
// plage VIDEO sont créées : le path tracer compile les paramètres de matériau par objet, dans une
// limite de 16 383 membres WGSL (environ 500 objets). Rendre une longue vidéo par segments.
// Les matériaux sont partagés par voix et par palier de nuance.
const litMaterials = new Map();
const litMaterial = (voice, level, v) => {
  const bucket = v < 0.55 ? 0 : v < 0.72 ? 1 : 2;
  const key = `${voice}:${level}:${bucket}`;
  if (!litMaterials.has(key)) {
    const scale = [0.6, 1, 1.5][bucket];
    litMaterials.set(key, emissive(colorOf(voice), { sustain: 1.6, flash: 7, ripple: 1.8 }[level] * scale));
  }
  return litMaterials.get(key);
};
const litGroups = new Map();
for (const note of music.notes) {
  if (note.time + LIT < VIDEO[0] || note.time > VIDEO[1]) continue;
  const match = heads.find(head => Math.abs(head.x - note.x) < 0.002 && Math.abs(head.y - note.y) < 0.02);
  if (!match) continue;
  const key = `${note.part}:${note.voice}:${note.time}`;
  if (!litGroups.has(key)) litGroups.set(key, { voice: `${note.part}:${note.voice}`, time: note.time, notes: [], shapes: [] });
  litGroups.get(key).shapes.push(match.glyph.contours);
  litGroups.get(key).notes.push(note);
}
const ring = Array.from({ length: 33 }, (_, i) => [Math.cos(i * Math.PI / 16), 0, Math.sin(i * Math.PI / 16)]);
for (const group of litGroups.values()) {
  const v = Math.max(...group.notes.map(loudness));
  const at = Math.max(1e-3, group.time) * TC;
  const lit = new Extrusion({ shapes: group.shapes, width, length, depth: INK * 1.15, material: litMaterial(group.voice, "sustain", v) });
  lit.visibilityKeyframes = [{ time: 0, visible: false }, { time: at + (STEPS >= 2 ? FLASH * TC : 0), visible: true },
    { time: (group.time + LIT) * TC, visible: false }];
  if (STEPS < 2) continue;
  const flash = new Extrusion({ shapes: group.shapes, width, length, depth: INK * 1.25, material: litMaterial(group.voice, "flash", v) });
  flash.visibilityKeyframes = [{ time: 0, visible: false }, { time: at, visible: true }, { time: at + FLASH * TC, visible: false }];
  for (const note of group.notes) {
    const wave = new Tube({ points: ring, radius: 0.02, resolution: 6, material: litMaterial(group.voice, "ripple", v) });
    wave.translate = point(note, -0.012);
    wave.visibilityKeyframes = [{ time: 0, visible: false }, { time: at, visible: true }, { time: at + RIPPLE * TC, visible: false }];
    wave.scaleKeyframes = [{ time: at, scale: RADIUS * 1.2 }, { time: at + RIPPLE * TC, scale: 0.05 + 0.09 * v }];
  }
}
log(`${litGroups.size} groupes de têtes s'allument à la frappe entre ${VIDEO[0]} et ${VIDEO[1]} s.`);
// --- Éclairage d'ambiance et caméra rasante -----------------------------------------------------
// Étape 1 : ciel froid très faible et lumière chaude rasante qui révèle le relief du papier.
new DomeLight(STEPS >= 1 ? { intensity: 0.07, color: [0.6, 0.7, 1] } : { intensity: 0.1, color: [0.9, 0.9, 1] });
new DistantLight(STEPS >= 1 ? { intensity: 0.3, rotate: [-7, -70, 0], color: [1, 0.75, 0.5] }
  : { intensity: 0.45, rotate: [-14, -70, 0], color: [1, 0.82, 0.62] });

const lead = lanes[0];
const bass = lanes[lanes.length - 1];
// Les deux portées (main droite et main gauche) restent dans le cadre : la caméra vise le milieu
// des voix et recule selon leur écart (90e centile sur la plage rendue, sauts de système exclus).
const voiceGaps = [];
for (let i = 0; i <= frames; i += 5) {
  if (samples[i] < VIDEO[0] || samples[i] > VIDEO[1]) continue;
  const gapLead = pathAt(lead, i), gapBass = pathAt(bass, i);
  voiceGaps.push(Math.hypot(gapLead[0] - gapBass[0], gapLead[2] - gapBass[2]));
}
voiceGaps.sort((x, y) => x - y);
const SPREAD = voiceGaps[Math.floor(voiceGaps.length * 0.9)] ?? 0;
const CAMERA_SCALE = Math.max(1, SPREAD * 1.9 / Math.hypot(...OFFSET));
const DISTANCE = Math.hypot(...OFFSET) * CAMERA_SCALE;
log(`Écart des portées : ${SPREAD.toFixed(2)} ; recul de la caméra × ${CAMERA_SCALE.toFixed(2)}.`);
// Étape 4 : caméra plus rasante qui oscille lentement autour de la partition, resserre le cadre
// sur les notes longues (point d'orgue), tremble sur les basses fortes et recule à la fin.
const strongBass = STEPS >= 4 ? bass.hits.filter(hit => hit.note.duration >= 0.2 && loudness(hit.note) >= 0.6) : [];
// Les instants demandés croissent : shakeFrom saute les basses dont le tremblement est éteint.
let shakeFrom = 0;
const shakeAt = t => {
  while (shakeFrom < strongBass.length && strongBass[shakeFrom].time < t - 0.4) shakeFrom++;
  let jolt = 0;
  for (let k = shakeFrom; k < strongBass.length && strongBass[k].time <= t; k++) {
    const since = t - strongBass[k].time;
    jolt += (loudness(strongBass[k].note) / 0.7) ** 2 * Math.exp(-since / 0.08) * Math.sin(since * 2 * Math.PI * 22);
  }
  return jolt * 0.004 * CAMERA_SCALE;
};
// La caméra anticipe : elle vise les voix AHEAD images (0,15 s) plus tard.
const AHEAD = Math.round(0.15 * FPS);
let smoothed, fov = 40;
let previous = -Infinity;
let leadIndex = -1;
for (let i = 0; i <= frames; i++) {
  const t = samples[i];
  // Une clé par image dans la plage rendue (tremblement), une toutes les 10 images ailleurs.
  const inside = t >= VIDEO[0] - 1 && t <= VIDEO[1] + 1;
  if (!inside && t - previous < 10 / FPS - 1e-9) continue;
  const dt = Number.isFinite(previous) ? t - previous : 0;
  previous = t;
  const a = pathAt(lead, i + AHEAD), b = pathAt(bass, i + AHEAD);
  const desired = [(a[0] + b[0]) / 2, 0.08, (a[2] + b[2]) / 2];
  const alpha = smoothed ? 1 - Math.exp(-dt / 0.45) : 1;
  smoothed = smoothed ? smoothed.map((value, axis) => value + (desired[axis] - value) * alpha) : desired;
  let camOffset = OFFSET.map(value => value * CAMERA_SCALE);
  let target = smoothed;
  if (STEPS >= 4) {
    const yaw = 10 * Math.PI / 180 * Math.sin(2 * Math.PI * t / 14);
    const ending = Math.min(1, Math.max(0, (t - (end - 5)) / 5));
    const away = 1 + 0.6 * ending * ending * (3 - 2 * ending);
    camOffset = [(camOffset[0] * Math.cos(yaw) - camOffset[2] * Math.sin(yaw)) * away, camOffset[1] * 0.85 * away,
      (camOffset[0] * Math.sin(yaw) + camOffset[2] * Math.cos(yaw)) * away];
    while (leadIndex + 1 < lead.hits.length && lead.hits[leadIndex + 1].time <= t) leadIndex++;
    const current = leadIndex >= 0 ? lead.hits[leadIndex] : undefined;
    const held = current && current.note.duration >= 0.9 && t - current.time < current.note.duration ? 1 : 0;
    fov += ((40 - 9 * held) - fov) * (1 - Math.exp(-dt / 0.6));
    const shake = shakeAt(t);
    target = [smoothed[0] + shake * 0.6, smoothed[1] + shake, smoothed[2]];
  }
  setCamera({ eye: target.map((value, axis) => value + camOffset[axis]), target, fov, near: 0.02, far: 200 });
  await addCameraKeyframe(t * TC);
}await setCameraTime(0);

// Son : le piano de la bibliothèque du moteur joue les deux mains dans un shader de son.
sound = new SoundShader({ notes: music.notes, reverb: 0.3 });
sound.code = /* wgsl */ `fn mainSound(samp: i32, time: f32) -> vec2f { return vec2f(0.6 * scoreInstrument(PIANO, samp)); }`;
await soundtrack(sound);

// Le path tracer porte la profondeur de champ : la caméra garde une distance constante au point suivi.
const pathTraced = MODE !== "raster";
render.backend = pathTraced ? "pathtracing" : "raster";
grade = pathTraced ? new LensShader() : new ImageShader();
// Étape 6 : halo plus large, vignettage marqué, contraste et saturation renforcés, légère aberration.
grade.bloomStrength = STEPS >= 6 ? 1.4 : 0.9;
grade.bloomThreshold = STEPS >= 6 ? 0.7 : 1.2;
grade.vignette = STEPS >= 6 ? 0.55 : 0.35;
if (STEPS >= 6) {
  grade.contrast = 1.12;
  grade.saturation = 1.2;
  grade.chromaticAberration = 0.003;
}
if (pathTraced) {
  grade.apertureRadius = 0.018;
  grade.focusDistance = DISTANCE;
}
await postprocess(grade.out);
render.tonemap = "acesFilmic";
render.denoise = pathTraced;
if (pathTraced) render.depth = DEPTH;
render.resolution = STEPS >= 7 ? "1920x1080" : "1024x768";
await setTime(41.2 * TC);
await setCameraTime(41.2 * TC);
await render(MODE === "raster" ? 1 : MODE === "still" ? 64 : 256);
// Exports (décommenter) : image de l'instant courant, puis vidéo complète avec le son du piano.
// await save(`p42-${MODE}.png`);
// Étape 3 : flou de mouvement sur une demi-image, en 4 sous-images.
// await video("p42-korobeiniki.mp4", { start: VIDEO[0] * TC, end: VIDEO[1] * TC, fps: FPS, samples: SAMPLES, denoise: true,
//   ...(STEPS >= 3 ? { shutter: [0, TC / FPS / 2], steps: 4 } : {}) });