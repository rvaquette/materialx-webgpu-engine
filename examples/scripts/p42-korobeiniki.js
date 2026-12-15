// Priorité 42 : visualisation de Korobeiniki proche de la vidéo de référence de Polyfjord.
// Partition MusicXML gravée en vecteurs et extrudée sur papier Paper001 en relief, formes
// lumineuses arrondies à l'avant qui sautent de note en note en laissant une traînée, caméra rasante et son.
const MODE = "raster";      // "raster" : aperçu rapide ; "still" : images path tracing ; "final" : vidéo 512 px à 60 i/s (heures)
const MEASURES = 0;           // 0 : partition complète (89 mesures, environ 152 s) ; sinon les N premières
const FPS = 60;
const VIDEO = [0, 20];        // plage rendue par la vidéo, en secondes (segments : ≤ 60 s)
const SAMPLES = 2;            // échantillons par image de la vidéo finale, débruitée image par image
const DEPTH = 2;              // rebonds du path tracer : l'éclairage direct des formes lumineuses domine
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
const hop = flight => 0.06 + 0.45 * Math.min(flight, 0.5);
const positionAt = (hits, t) => {
  if (t <= hits[0].time) return point(hits[0].note);
  for (let k = 1; k < hits.length; k++) {
    const hitFrom = hits[k - 1], hitTo = hits[k];
    if (t > hitTo.time) continue;
    const progress = (t - hitFrom.time) / (hitTo.time - hitFrom.time);
    const start = point(hitFrom.note), stop = point(hitTo.note);
    return [start[0] + (stop[0] - start[0]) * progress,
      start[1] + hop(hitTo.time - hitFrom.time) * 4 * progress * (1 - progress),
      start[2] + (stop[2] - start[2]) * progress];
  }
  return point(hits[hits.length - 1].note);
};
const frames = Math.round(end * FPS);
const samples = Array.from({ length: frames + 1 }, (_, i) => i / FPS);

// Forme lumineuse : une tête arrondie prolongée sans raccord par une traînée qui s'affine vers
// l'arrière. Le tube suit toute la trajectoire ; st.s donne l'instant de chaque point (s × durée)
// et le matériau ne garde que les TRAIL dernières secondes, de plus en plus transparentes. L'effilé
// découpe le tube vu de côté : un point de largeur relative k reste visible si |N·V| ≥ √(1 − k²),
// V étant la direction de la caméra,
// ce qui réduit sa largeur apparente à k fois le rayon.
const RADIUS = 0.015;
const TRAIL = 0.45;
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

for (const lane of lanes) {
  const color = colorOf(lane.key);
  const keys = samples.map(t => ({ time: t * TC, translate: positionAt(lane.hits, t) }));
  const front = new Sphere({ radius: RADIUS, resolution: 24, material: emissive(color, 2.2) });
  front.translateKeyframes = keys;
  // Le path tracer éclaire par une sphère lumineuse confondue avec la tête ; le raster par un point.
  const light = MODE === "raster"
    ? new PointLight({ radius: RADIUS, intensity: 2, color })
    : new SphereLight({ radius: RADIUS * 1.02, intensity: 6, color });
  light.translateKeyframes = keys;
  new Tube({ points: keys.map(key => key.translate), radius: RADIUS, resolution: 12, material: trailOf(color) });
}

// Notes frappées : leur tête, en relief au-dessus de l'encre, s'allume de la couleur de la voix
// pendant LIT secondes. Chaque note retrouve sa tête gravée par sa position.
const LIT = 1.5;
const heads = music.glyphs.filter(glyph => glyph.kind === "notehead").map(glyph => {
  const xs = glyph.contours.flatMap(contour => contour.filter((_, i) => i % 2 === 0));
  const ys = glyph.contours.flatMap(contour => contour.filter((_, i) => i % 2 === 1));
  return { glyph, x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
});
// Les notes frappées au même instant dans une voix forment un seul objet, et seules celles de la
// plage VIDEO sont créées : le path tracer compile les paramètres de matériau par objet, dans une
// limite de 16 383 membres WGSL (environ 500 objets). Rendre une longue vidéo par segments.
const litMaterials = new Map([...voices.keys()].map(key => [key, emissive(colorOf(key), 1.6)]));
const litGroups = new Map();
for (const note of music.notes) {
  if (note.time + LIT < VIDEO[0] || note.time > VIDEO[1]) continue;
  const match = heads.find(head => Math.abs(head.x - note.x) < 0.002 && Math.abs(head.y - note.y) < 0.02);
  if (!match) continue;
  const key = `${note.part}:${note.voice}:${note.time}`;
  if (!litGroups.has(key)) litGroups.set(key, { voice: `${note.part}:${note.voice}`, time: note.time, shapes: [] });
  litGroups.get(key).shapes.push(match.glyph.contours);
}
for (const group of litGroups.values()) {
  const lit = new Extrusion({ shapes: group.shapes, width, length, depth: INK * 1.15, material: litMaterials.get(group.voice) });
  lit.visibilityKeyframes = [{ time: 0, visible: false }, { time: Math.max(1e-3, group.time) * TC, visible: true },
    { time: (group.time + LIT) * TC, visible: false }];
}
log(`${litGroups.size} groupes de têtes s'allument à la frappe entre ${VIDEO[0]} et ${VIDEO[1]} s.`);
// --- Éclairage d'ambiance et caméra rasante -----------------------------------------------------
new DomeLight({ intensity: 0.1, color: [0.9, 0.9, 1] });
new DistantLight({ intensity: 0.45, rotate: [-14, -70, 0], color: [1, 0.82, 0.62] });

const lead = lanes[0];
const bass = lanes[lanes.length - 1];
// Les deux portées (main droite et main gauche) restent dans le cadre : la caméra vise le milieu
// des voix et recule selon leur écart (90e centile sur la plage rendue, sauts de système exclus).
const voiceGaps = samples.filter((t, i) => i % 5 === 0 && t >= VIDEO[0] && t <= VIDEO[1]).map(t => {
  const a = positionAt(lead.hits, t), b = positionAt(bass.hits, t);
  return Math.hypot(a[0] - b[0], a[2] - b[2]);
}).sort((x, y) => x - y);
const SPREAD = voiceGaps[Math.floor(voiceGaps.length * 0.9)] ?? 0;
const CAMERA_SCALE = Math.max(1, SPREAD * 1.9 / Math.hypot(...OFFSET));
const DISTANCE = Math.hypot(...OFFSET) * CAMERA_SCALE;
log(`Écart des portées : ${SPREAD.toFixed(2)} ; recul de la caméra × ${CAMERA_SCALE.toFixed(2)}.`);
let smoothed;
for (let i = 0; i < samples.length; i += 5) {
  const t = samples[i];
  const a = positionAt(lead.hits, t + 0.15), b = positionAt(bass.hits, t + 0.15);
  const desired = [(a[0] + b[0]) / 2, 0.08, (a[2] + b[2]) / 2];
  const alpha = smoothed ? 1 - Math.exp(-(5 / FPS) / 0.45) : 1;
  smoothed = smoothed ? smoothed.map((value, axis) => value + (desired[axis] - value) * alpha) : desired;
  setCamera({ eye: smoothed.map((value, axis) => value + OFFSET[axis] * CAMERA_SCALE), target: smoothed, fov: 40, near: 0.02, far: 200 });
  await addCameraKeyframe(t * TC);
}
await setCameraTime(0);

await scoreAudio(music, { waveform: "piano", reverb: 0.3 });

// Le path tracer porte la profondeur de champ : la caméra garde une distance constante au point suivi.
const pathTraced = MODE !== "raster";
render.backend = pathTraced ? "pathtracing" : "raster";
grade = pathTraced ? new LensShader() : new ImageShader();
grade.bloomStrength = 0.9;
grade.bloomThreshold = 1.2;
grade.vignette = 0.35;
if (pathTraced) {
  grade.apertureRadius = 0.018;
  grade.focusDistance = DISTANCE;
}
await postprocess(grade.out);
render.tonemap = "acesFilmic";
render.denoise = pathTraced;
if (pathTraced) render.depth = DEPTH;
render.resolution = "1024x768";
await setTime(41.2 * TC);
await setCameraTime(41.2 * TC);
await render(MODE === "raster" ? 1 : MODE === "still" ? 64 : 256);
// Exports (décommenter) : image de l'instant courant, puis vidéo complète avec le son du piano.
// await save(`p42-${MODE}.png`);
// await video("p42-korobeiniki.mp4", { start: VIDEO[0] * TC, end: VIDEO[1] * TC, fps: FPS, samples: SAMPLES, denoise: true });