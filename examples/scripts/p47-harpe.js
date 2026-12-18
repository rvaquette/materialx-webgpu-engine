// Priorité 47 — synthèse avec état. Une harpe de 12 cordes pincées (Karplus-Strong : une salve de
// bruit circule dans une ligne à retard d'une période, amortie à chaque passage) accompagne une
// clarinette (guide d'onde : colonne d'air, anche, souffle) passée dans un filtre résonant qui
// s'ouvre et se ferme. Chaque note est une voix : un thread GPU la calcule échantillon après
// échantillon avec sa propre mémoire (fonction voice). Le mélange passe ensuite par un chorus, un écho
// réinjecté et un compresseur, calculés dans l'ordre du temps depuis 0 (fonction effects). Le son
// reste identique en lecture, après un déplacement dans la barre de temps et en export vidéo.
// À l'image, chaque corde vibre selon l'énergie du son à sa hauteur (audioSpectrum, priorité 45).
// npm run script -- examples/scripts/p47-harpe.js --out docs/images/p47

const DURATION = 16;     // secondes
const TC = 24;           // codes temporels USD par seconde
const FPS = 30;
const STILL = 9.1;       // instant de l'image fixe
const STRINGS = [48, 50, 52, 53, 55, 57, 59, 60, 62, 64, 65, 67]; // do 3 à sol 4, gamme de do
const RESOLUTION = [1280, 720];
const mobile = capabilities()?.mobile === true;

// Arpèges brisés sur do, la mineur, fa et sol (4 s chacun) ; clarinette au-dessus (MIDI 72 et plus).
const chords = [[48, 52, 55, 60, 64, 67], [57, 60, 64, 57, 60, 64], [53, 57, 60, 65, 57, 60], [55, 59, 62, 67, 62, 59]];
const notes = [];
for (let bar = 0; bar < 4; bar++) {
  for (let step = 0; step < 16; step++) {
    notes.push({ time: 4 * bar + 0.25 * step, duration: 1.2, midi: chords[bar][step % 6], velocity: 0.55 + 0.3 * (step % 4 === 0 ? 1 : 0) });
  }
}
const melody = [[76, 1], [74, 0.5], [72, 0.5], [74, 1], [76, 1], [77, 1.5], [76, 0.5], [74, 1], [72, 1],
  [72, 1], [74, 0.5], [76, 0.5], [79, 1], [77, 1], [76, 1], [74, 1.5], [72, 0.5]];
let clock = 0.5;
for (const [tone, beats] of melody) {
  notes.push({ time: clock, duration: beats * 0.95, midi: tone, velocity: 0.8 });
  clock += beats;
}

sound = new SoundShader({ notes, duration: DURATION, tail: 1.5 });
sound.code = /* wgsl */ `
// Une voix par note : la clarinette (MIDI 72 et plus) passe dans un filtre passe-bas résonant dont la
// coupure suit une lente oscillation ; les cordes sont placées de gauche à droite comme sur la harpe.
fn voice(note: vec4f, index: u32, n: i32) -> vec2f {
  let x = f32(n) / sampleRate();
  if (note.z >= 72.0) {
    let cutoff = 900.0 + 2600.0 * (0.5 + 0.5 * sin(6.2831853 * fract(0.35 * (note.x + x))));
    let tone = svf(1000u, reed(note, n, 0u), cutoff, 3.0).x;
    return 0.8 * tone * vec2f(0.55, 0.45);
  }
  let pan = (note.z - 48.0) / 19.0;
  return pluck(note, n, 0u, 2.5) * vec2f(1.0 - 0.6 * pan, 0.4 + 0.6 * pan);
}
// Le mélange : chorus léger, écho réinjecté à la croche pointée, compresseur.
fn effects(input: vec2f, samp: i32, time: f32) -> vec2f {
  let wide = chorus(0u, 1500u, input, time, 0.6, 3.0, 0.35);
  let spaced = echo(3001u, 40000u, wide, 0.375, 0.35, 0.3);
  return compress(83002u, spaced, -18.0, 3.0, 0.005, 0.25);
}`;
await soundtrack(sound);

// Les cordes : un seul champ, chaque corde un fuseau dont le ventre s'élargit avec l'énergie du son à
// sa hauteur (l'empreinte d'une corde qui vibre trop vite pour l'œil).
const position = midi => Math.log(440 * 2 ** ((midi - 69) / 12) / 30) / Math.log(16000 / 30);
const strings = /* wgsl */ `
const COUNT = 12.0;
const BANDS = array<f32, 12>(${STRINGS.map(midi => position(midi).toFixed(5)).join(", ")});
fn neck(x: f32) -> f32 { return 3.95 - (x + 3.0) / 6.0 * 1.3; }
fn swing(k: f32, time: f32) -> f32 { return smoothstep(0.3, 0.75, audioSpectrum(time, BANDS[u32(k)])); }
fn stringDistance(p: vec3f, k: f32, time: f32) -> f32 {
  let x0 = -2.75 + 0.5 * k;
  let top = neck(x0);
  let y = clamp(p.y, 0.25, top);
  let r = 0.016 + 0.11 * swing(k, time) * sin(3.14159265 * (y - 0.25) / (top - 0.25));
  return length(vec3f(p.x - x0, p.y - y, p.z)) - r;
}
fn sdf(p: vec3f, time: f32) -> f32 {
  let k0 = clamp(round((p.x + 2.75) / 0.5), 0.0, COUNT - 1.0);
  var d = 1e9;
  for (var i = -1; i <= 1; i++) { d = min(d, stringDistance(p, clamp(k0 + f32(i), 0.0, COUNT - 1.0), time)); }
  // Les autres cordes sont à plus de 0,75 en x (moins leur rayon) du milieu de la case du point.
  return min(d, 0.66 - abs(p.x - (-2.75 + 0.5 * k0)));
}
fn attributes(p: vec3f, time: f32) -> vec4f {
  let k = clamp(round((p.x + 2.75) / 0.5), 0.0, COUNT - 1.0);
  return vec4f(1.0, 0.78, 0.45, swing(k, time));
}
`;
const attributes = new Geompropvalue("vector4");
attributes.geomprop = "sdf";
const glowColor = new Convert("ND_convert_vector4_color3");
glowColor.in = attributes.out;
const channels = new Separate4("ND_separate4_vector4");
channels.in = attributes.out;
const brass = new StandardSurface();
brass.base_color = [0.95, 0.75, 0.42];
brass.metalness = 1;
brass.specular_roughness = 0.25;
brass.emission = channels.outw * 3;
brass.emission_color = glowColor.out;
new ImplicitSurface({
  sdf: strings, sound,
  bounds: { min: [-3.1, 0.2, -0.2], max: [3.1, 4.0, 0.2] },
  maxSteps: 128,
  precision: 0.0008,
  material: brass,
});

// Le cadre de bois : socle et console inclinée.
const wood = new StandardSurface();
wood.base_color = [0.32, 0.16, 0.07];
wood.specular_roughness = 0.35;
const base = new Cylinder({ radius: 0.13, height: 6.4, axis: "X", material: wood });
base.translate = [0, 0.2, 0];
const neckBar = new Cylinder({ radius: 0.11, height: 6.3, axis: "X", material: wood });
neckBar.translate = [0, 3.3, 0];
neckBar.rotate = [0, 0, -12.2];
const pillar = new Cylinder({ radius: 0.12, height: 3.9, material: wood });
pillar.translate = [-3.1, 2.05, 0];

const floor = new StandardSurface();
floor.base_color = [0.08, 0.07, 0.07];
floor.specular_roughness = 0.5;
new Plane({ width: 60, length: 60, material: floor });
new DomeLight({ intensity: 0.25, color: [0.6, 0.65, 0.9] });
new DistantLight({ rotate: [-30, 25, 0], color: [1, 0.88, 0.75], intensity: 1.1 });

setCamera({ eye: [0.6, 2.3, 7.2], target: [0, 2.0, 0], fov: 45, projection: "perspective" });

grade = new ImageShader();
grade.bloomStrength = 0.8;
grade.bloomThreshold = 1.1;
grade.vignette = 0.3;
await postprocess(grade.out);

render.backend = "raster";
render.resolution = mobile ? 256 : RESOLUTION.join("x");
render.environment = true;
render.tonemap = "acesFilmic";
await setTime(STILL * TC);
await render(1);
// await save("p47-harpe.png");
// await video("p47-harpe.mp4", { start: 0, end: DURATION * TC, fps: FPS });
// La scène démarre au début : « Play with sound » joue le morceau depuis 0.
await setTime(0);
