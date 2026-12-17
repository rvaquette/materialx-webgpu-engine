// Priorité 43, démonstration 1 : orgue de lumière.
// La mélodie des 20 premières secondes de Korobeiniki (partition piano de la priorité 42) joue sur un orgue :
// un tuyau de laiton par hauteur jouée, du grave à gauche à l'aigu à droite. Chaque note allume son
// tuyau et en fait jaillir une gerbe d'étincelles de sa couleur, qui s'amenuisent et s'éteignent en
// une seconde ; la lumière se reflète sur le laiton et le sol poli, au son d'un orgue synthétisé par
// un shader de son (jeu de fonds du moteur et bourdon 16', tuyaux placés dans l'image stéréo).
const MODE = "raster";       // "raster" : aperçu rapide ; "still" : image path tracing ; "final" : vidéo (long)
const VIDEO = [0, 20];       // plage jouée et rendue, en secondes
const FPS = 30;
const SAMPLES = 16;          // échantillons par image de la vidéo, débruitée
const TC = 24;               // codes temporels USD par seconde

const score = await scoreImage("./examples/music/korobeiniki-piano.musicxml", { animation: true, vector: true });
const music = score.animation;
// Seule la voix principale (la mélodie, la plus aiguë en moyenne) joue l'orgue : l'accompagnement
// allumait d'autres tuyaux en même temps et brouillait la lecture de la mélodie.
const inWindow = music.notes.filter(note => note.time >= VIDEO[0] && note.time < VIDEO[1]);
const voiceOf = note => `${note.part}:${note.voice}`;
const voiceKeys = [...new Set(inWindow.map(voiceOf))];
const meanPitch = key => { const notes = inWindow.filter(note => voiceOf(note) === key); return notes.reduce((sum, note) => sum + note.midi, 0) / notes.length; };
const melody = voiceKeys.reduce((best, key) => meanPitch(key) > meanPitch(best) ? key : best);
const played = inWindow.filter(note => voiceOf(note) === melody);
const pitches = [...new Set(played.map(note => note.midi))].sort((a, b) => a - b);
log(`Voix principale ${melody} : ${played.length} notes entre ${VIDEO[0]} et ${VIDEO[1]} s ; ${pitches.length} tuyaux (MIDI ${pitches[0]} à ${pitches.at(-1)}).`);

// --- Matériaux ------------------------------------------------------------------------------------
brass = new StandardSurface();
brass.metalness = 1;
brass.base_color = [0.96, 0.76, 0.42];
brass.specular_roughness = 0.16;
stone = new StandardSurface();
stone.base_color = [0.05, 0.045, 0.04];
stone.specular = 0.6;
stone.specular_roughness = 0.22;
wood = new StandardSurface();
wood.base_color = [0.09, 0.04, 0.02];
wood.specular_roughness = 0.45;

new Plane({ width: 40, length: 40, material: stone });
const SPACING = 0.75;
const BASE = 0.6;
const pedestal = new Cube({ material: wood });
pedestal.scale = [pitches.length * SPACING + 1.2, BASE, 1.2];
pedestal.translate = [0, BASE / 2, -0.4];

// --- Façade : du grave à gauche à l'aigu à droite, comme un clavier, sur un arc ------------------
const pipes = pitches.map((midi, rank) => {
  // L'allumage suit ainsi le contour de la mélodie : une phrase qui monte avance vers la droite.
  const slot = rank - (pitches.length - 1) / 2;
  const x = slot * SPACING;
  const z = -0.05 * x * x;
  const height = 1.6 + 5 * 2 ** (-rank / 9);
  const radius = 0.12 + 0.14 * 2 ** (-rank / 14);
  const crown = BASE + height;
  const pipe = new Cylinder({ radius, height, axis: "Y", resolution: 32, material: brass });
  pipe.translate = [x, BASE + height / 2, z];
  return { midi, x, z, crown, rank, radius, height };
});

// --- Tuyaux allumés et étincelles déclenchés par les notes -----------------------------------------
const intervals = (notes, shortest = 0.25, longest = 0.8) => {
  const spans = notes.map(note => [note.time, note.time + Math.max(shortest, Math.min(note.duration, longest))])
    .sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const span of spans) {
    if (merged.length && span[0] <= merged.at(-1)[1] + 0.05) merged.at(-1)[1] = Math.max(merged.at(-1)[1], span[1]);
    else merged.push([...span]);
  }
  return merged;
};
// Couleur propre à chaque tuyau, sur tout le spectre : rouge pour le grave (0), violet pour l'aigu (1).
const pipeColor = k => {
  const hue = 300 * k;
  const channel = n => {
    const h = (n + hue / 60) % 6;
    return 1 - Math.max(0, Math.min(1, Math.min(h, 4 - h)));
  };
  return [channel(5), channel(3), channel(1)];
};
for (const pipe of pipes) {
  const notes = played.filter(note => note.midi === pipe.midi);
  const color = pipeColor(pipe.rank / Math.max(1, pitches.length - 1));

  // Comme les têtes de notes de la priorité 42 : le tuyau qui joue s'allume de sa couleur pendant
  // toute la durée de la note ; il éclaire ses voisins et le sol en path tracing.
  const glowing = new StandardSurface();
  glowing.base_color = [0, 0, 0];
  glowing.specular = 0;
  glowing.emission = 3;
  glowing.emission_color = color;
  const lit = new Cylinder({ radius: pipe.radius * 1.04, height: pipe.height, axis: "Y", resolution: 32, material: glowing });
  lit.translate = [pipe.x, BASE + pipe.height / 2, pipe.z];
  const sounding = [{ time: -1, visible: false }];
  for (const [from, to] of intervals(notes, 0.08, Infinity)) sounding.push({ time: from * TC, visible: true }, { time: to * TC, visible: false });
  lit.visibilityKeyframes = sounding;

  // Étincelles de la couleur du tuyau : chaque système a son prototype émissif, masqué lui-même.
  const sparkMaterial = new StandardSurface();
  sparkMaterial.base = 0;
  sparkMaterial.specular = 0;
  sparkMaterial.emission = 5;
  sparkMaterial.emission_color = color;
  const streak = new Cylinder({ radius: 0.5, height: 1, axis: "Y", resolution: 6, material: sparkMaterial });
  const sparks = new ParticleSystem({ prototype: streak, preset: "sparks", duration: VIDEO[1] * TC });
  sparks.count = Math.min(512, notes.length * 24);
  sparks.seed = 11 + pipe.rank;
  sparks.bursts = notes.map(note => note.time);
  // Durée de vie d'une seconde : les étincelles s'amincissent jusqu'à disparaître.
  sparks.lifetime = 1;
  sparks.fade = 1;
  sparks.origin = [pipe.x, pipe.crown + 0.1, pipe.z];
  sparks.velocity = [0, 6.5, 0];
  sparks.velocitySpread = [2.4, 2.2, 2.4];
  sparks.size = 0.035;
  sparks.trail = 0.08;
  sparks.ground = 0.02;
}

// --- Éclairage, caméra, son -----------------------------------------------------------------------
new DomeLight({ intensity: 0.05, color: [0.55, 0.65, 1] });
// Lumière chaude d'appoint, haute et derrière la caméra : modèle le laiton des tuyaux.
new SphereLight({ radius: 0.8, intensity: 60, color: [1, 0.75, 0.5], translate: [-5, 9, 18] });
// Lumière froide, haute et à droite : reflets bleutés sur le laiton et le sol.
new SphereLight({ radius: 0.5, intensity: 120, color: [0.75, 0.85, 1], translate: [4, 10, 9] });

const lookAt = [0, 3.4, -0.3];
const tallest = Math.max(...pipes.map(pipe => pipe.crown));
for (let t = VIDEO[0]; t <= VIDEO[1] + 1e-9; t += 0.25) {
  // Vue presque frontale, pour lire les tuyaux du grave à l'aigu ; lent travelling qui se rapproche.
  const p = (t - VIDEO[0]) / (VIDEO[1] - VIDEO[0]);
  const ease = p * p * (3 - 2 * p);
  const eye = [-2.5 + 5 * ease, 4.2 + 0.8 * Math.sin(Math.PI * p), 11.5 - 3 * ease];
  setCamera({ eye, target: [lookAt[0] + 0.5 * ease, Math.min(lookAt[1], tallest / 2 + 0.8), lookAt[2]], fov: 42, near: 0.05, far: 200 });
  await addCameraKeyframe(t * TC);
}
await setCameraTime(VIDEO[0] * TC);
// Son : un shader de son joue la mélodie sur le jeu de fonds d'orgue de la bibliothèque du moteur,
// doublé d'un bourdon 16' (une octave plus grave, plus doux) ; chaque tuyau sonne à sa place sur la
// façade, du grave à gauche à l'aigu à droite (panoramique à puissance constante).
sound = new SoundShader({ notes: played, reverb: 0.55 });
sound.code = /* wgsl */ `
const LOW = ${pitches[0].toFixed(1)};
const HIGH = ${Math.max(pitches.at(-1), pitches[0] + 1).toFixed(1)};
fn mainSound(samp: i32, time: f32) -> vec2f {
  var out = vec2f(0.0);
  for (var i = firstActiveNote(time); i < noteCount(); i++) {
    let note = noteAt(i);
    if (note.x > time) { break; }
    let tone = instrumentVoice(ORGAN, note, samp) + 0.45 * instrumentVoice(ORGAN, vec4f(note.xy, note.z - 12.0, note.w), samp);
    let pan = 1.5708 * mix(0.15, 0.85, clamp((note.z - LOW) / (HIGH - LOW), 0.0, 1.0));
    out += tone * vec2f(cos(pan), sin(pan));
  }
  return out;
}`;
await soundtrack(sound);

const pathTraced = MODE !== "raster";
render.backend = pathTraced ? "pathtracing" : "raster";
grade = pathTraced ? new LensShader() : new ImageShader();
grade.bloomStrength = 1.2;
grade.bloomThreshold = 1;
grade.vignette = 0.4;
grade.contrast = 1.08;
if (pathTraced) {
  grade.apertureRadius = 0.015;
  grade.focusDistance = 11;
}
await postprocess(grade.out);
render.tonemap = "acesFilmic";
render.denoise = pathTraced;
if (pathTraced) render.depth = 6;
render.resolution = 512;
await setTime(4.2 * TC);
await setCameraTime(4.2 * TC);
await render(MODE === "raster" ? 1 : 64);
// Exports (décommenter) : image de l'instant courant, puis vidéo avec le son de l'orgue.
// await save(`p43-orgue-${MODE}.png`);
// await video("p43-orgue.mp4", { start: VIDEO[0] * TC, end: VIDEO[1] * TC, fps: FPS, samples: SAMPLES, denoise: true });
