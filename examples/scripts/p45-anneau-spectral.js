// Priorité 45 — visuels pilotés par le son. Un anneau de 72 barres danse sur les 24 premières
// secondes de Korobeiniki : chaque barre suit une bande du spectre du SoundShader (graves devant,
// aigus au fond, en miroir), lue en WGSL par audioSpectrum(time, x) grâce à la propriété `sound`
// de l'ImplicitSurface. La sphère centrale bat au niveau du son, lu en JavaScript par
// soundAnalysis(sound).level(t) et gravé en clés d'échelle. Les deux lisent la même analyse,
// calculée une fois sur le son rendu par le GPU : la lecture et l'export vidéo restent synchrones,
// sans table de données dans le code WGSL.
// npm run script -- examples/scripts/p45-anneau-spectral.js --out docs/images/p45

const DURATION = 24;     // secondes de musique
const TC = 24;           // codes temporels USD par seconde
const FPS = 30;
const STILL = 10.25;     // instant de l'image fixe, en secondes
const BARS = 72;
const RADIUS = 3.2;
const RESOLUTION = [1280, 720];
const mobile = capabilities()?.mobile === true;

const score = await scoreImage("./examples/music/korobeiniki-piano.musicxml", { animation: true, vector: true });
const notes = score.animation.notes.filter(note => note.time < DURATION);
log(`Korobeiniki : ${notes.length} notes sur ${DURATION} s.`);

// Son : piano de la bibliothèque du moteur, doublé d'une basse une octave plus bas.
sound = new SoundShader({ notes, reverb: 0.3 });
sound.code = /* wgsl */ `
fn mainSound(samp: i32, time: f32) -> vec2f {
  var bass = 0.0;
  for (var i = firstActiveNote(time); i < noteCount(); i++) {
    let note = noteAt(i);
    if (note.x > time) { break; }
    if (note.z < 60.0) { bass += instrumentVoice(TRIANGLE, vec4f(note.xy, note.z - 12.0, note.w), samp); }
  }
  return vec2f(0.55 * scoreInstrument(PIANO, samp)) + vec2f(0.35, 0.3) * bass;
}`;
await soundtrack(sound);

// L'anneau : une barre biseautée par bande, sa hauteur suit le spectre à l'instant `time`.
const ring = /* wgsl */ `
const BARS = ${BARS}.0;
const RADIUS = ${RADIUS.toFixed(2)};
const HALF = vec3f(0.17, 0.0, 0.1);   // demi-profondeur radiale, -, demi-largeur
const BEVEL = 0.035;
const TAU = 6.2831853;
const TALLEST = 2.6;

// Position dans le spectre (0 = 30 Hz, 1 = 16 kHz) de la barre k : graves devant (+X), aigus au fond.
fn band(k: f32) -> f32 {
  let s = (k + 0.5) / BARS;
  return mix(0.08, 0.8, 1.0 - abs(2.0 * s - 1.0));
}
fn barHeight(k: f32, time: f32) -> f32 {
  let v = audioSpectrum(time, band(k));
  return 0.12 + (TALLEST - 0.12) * v * v;
}

fn barDistance(p: vec3f, k: f32, h: f32) -> f32 {
  let a = (k + 0.5) / BARS * TAU;
  let axis = vec2f(cos(a), sin(a));
  let d = p.xz - axis * RADIUS;
  let local = vec3f(dot(d, axis), p.y - 0.5 * h, dot(d, vec2f(-axis.y, axis.x)));
  let q = abs(local) - (HALF + vec3f(0.0, 0.5 * h, 0.0)) + BEVEL;
  return length(max(q, vec3f(0.0))) + min(max(q.x, max(q.y, q.z)), 0.0) - BEVEL;
}

fn sectorOf(p: vec3f) -> f32 { return min(floor(fract(atan2(p.z, p.x) / TAU) * BARS), BARS - 1.0); }

// Distance exacte aux barres du secteur du point et de ses deux voisins ; toute autre barre est
// au-delà du bord de ces trois secteurs, hors de la couronne, ou sous la plus haute barre possible.
fn sdf(p: vec3f, time: f32) -> f32 {
  let k0 = sectorOf(p);
  var d = 1e9;
  for (var i = -1; i <= 1; i++) {
    let k = (k0 + f32(i) + BARS) % BARS;
    d = min(d, barDistance(p, k, barHeight(k, time)));
  }
  let r = length(p.xz);
  let s = fract(atan2(p.z, p.x) / TAU) * BARS - k0;
  let wedge = r * sin(min(min(s + 1.0, 2.0 - s) * TAU / BARS, 1.5707963));
  let outside = max(max(wedge, RADIUS - HALF.x - 0.2 - r), max(r - RADIUS - HALF.x - 0.2, p.y - TALLEST));
  return min(d, max(outside, 0.0) + 0.002);
}

fn hue(x: f32) -> vec3f {
  return clamp(0.5 + 0.5 * cos(TAU * (0.62 * x + vec3f(0.55, 0.75, 0.95))), vec3f(0.0), vec3f(1.0));
}

// rgb : couleur de la bande ; a : lumière émise, croissante vers le sommet des barres qui sonnent.
fn attributes(p: vec3f, time: f32) -> vec4f {
  let k = sectorOf(p);
  let level = audioSpectrum(time, band(k));
  let crest = smoothstep(0.0, 0.12 + (TALLEST - 0.12) * level * level, p.y);
  return vec4f(hue(band(k)), level * level * level * (0.15 + 0.85 * crest));
}
`;

const attributes = new Geompropvalue("vector4");
attributes.geomprop = "sdf";
const color = new Convert("ND_convert_vector4_color3");
color.in = attributes.out;
const channels = new Separate4("ND_separate4_vector4");
channels.in = attributes.out;
const bars = new StandardSurface();
bars.base_color = color.out * 0.25;
bars.metalness = 0.4;
bars.specular_roughness = 0.25;
bars.emission = channels.outw * 2;
bars.emission_color = color.out;

const reach = RADIUS + 0.5;
new ImplicitSurface({
  sdf: ring,
  sound,
  bounds: { min: [-reach, -0.05, -reach], max: [reach, 2.75, reach] },
  maxSteps: 192,
  precision: 0.0008,
  material: bars,
});

// La sphère centrale : le niveau du son, lu en JavaScript, devient des clés d'échelle.
analysis = await soundAnalysis(sound);
log(`Analyse : ${analysis.frames} images à ${analysis.rate} par seconde, ${analysis.bands} bandes de ` +
  `${Math.round(analysis.frequency(0))} Hz à ${Math.round(analysis.frequency(1))} Hz.`);
const core = new StandardSurface();
core.base_color = [0.05, 0.04, 0.03];
core.specular_roughness = 0.2;
core.emission = 0.7;
core.emission_color = [1, 0.55, 0.25];
heart = new Sphere({ radius: 0.55, material: core });
heart.translate = [0, 1.1, 0];
// Le niveau varie peu sur ce piano (environ 0,65 à 0,72) : sa plage utile est étirée.
const beats = [];
for (let i = 0; i <= DURATION * FPS; i++) {
  const t = i / FPS;
  const pulse = Math.min(1, Math.max(0, (analysis.level(t) - 0.6) / 0.14));
  beats.push({ time: t * TC, scale: 0.55 + 0.9 * pulse * pulse });
}
heart.scaleKeyframes = beats;

const ground = new StandardSurface();
ground.base_color = [0.01, 0.01, 0.014];
ground.specular = 0.9;
ground.specular_roughness = 0.12;
new Plane({ width: 60, length: 60, material: ground });

new DomeLight({ intensity: 0.08, color: [0.5, 0.6, 1] });
new DistantLight({ rotate: [-40, 30, 0], color: [1, 0.9, 0.8], intensity: 0.6 });

// Lent tour de l'anneau.
const cameraAt = t => {
  const angle = 0.35 + 0.9 * t / DURATION;
  return {
    eye: [9.5 * Math.cos(angle), 4.4 + 0.4 * Math.sin(0.3 * t), 9.5 * Math.sin(angle)],
    target: [0, 0.9, 0],
    fov: 40,
    projection: "perspective",
  };
};
for (let t = 0; t <= DURATION + 1e-9; t += 0.5) {
  setCamera(cameraAt(t));
  await addCameraKeyframe(t * TC);
}

grade = new ImageShader();
grade.bloomStrength = 1;
grade.bloomThreshold = 1.1;
grade.vignette = 0.35;
await postprocess(grade.out);

render.backend = "raster";
render.resolution = mobile ? 256 : RESOLUTION.join("x");
render.environment = true;
render.tonemap = "acesFilmic";
await setTime(STILL * TC);
await setCameraTime(STILL * TC);
await render(1);
// await save("p45-anneau-spectral.png");
// await video("p45-anneau-spectral.mp4", { start: 0, end: DURATION * TC, fps: FPS });
// La scène démarre au début du morceau : « Play with sound » joue tout depuis 0.
await setTime(0);
await setCameraTime(0);
