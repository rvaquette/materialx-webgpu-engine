// Colonnes sonores (scène originale) : un cadran chromatique de colonnes hexagonales arrondies,
// en anneaux autour d'un moyeu, qui danse sur les 24 premières secondes de Korobeiniki.
// Chacun des 12 secteurs est une hauteur de note (do en face de la caméra de départ, puis
// dans le sens chromatique) : quand elle joue, ses colonnes montent et s'allument de sa couleur,
// et l'impulsion se propage du centre vers les anneaux extérieurs. Le script calcule
// l'enveloppe de chaque hauteur et la grave dans le code WGSL du champ (ImplicitSurface),
// en table de 8 bits à 24 échantillons par seconde ; le son est un SoundShader (piano du moteur).
// npm run script -- examples/scripts/colonnes-sonores.js --out docs/images/colonnes-sonores

const DURATION = 24;     // secondes de musique
const RATE = 24;         // échantillons d'enveloppe par seconde
const FPS = 30;
const TC = 24;           // codes temporels USD par seconde
const STILL = 10.25;     // instant de l'image fixe, en secondes (accord de quatre hauteurs)
const RINGS = 9;         // anneaux de colonnes autour du moyeu
const SIZE = 0.5;        // rayon des cellules hexagonales
const RESOLUTION = [1280, 720];
const mobile = capabilities()?.mobile === true;

const score = await scoreImage("./examples/music/korobeiniki-piano.musicxml", { animation: true, vector: true });
const notes = score.animation.notes.filter(note => note.time < DURATION);
log(`Korobeiniki : ${notes.length} notes sur ${DURATION} s.`);

// Enveloppe d'une note : attaque brève, décroissance vers un palier tant qu'elle est tenue,
// puis extinction rapide ; le maximum des notes d'une même hauteur donne son niveau.
const envelope = (note, t) => {
  const age = t - note.time;
  if (age < 0) return 0;
  const velocity = note.velocity ?? 1;
  const held = Math.min(age, note.duration);
  const level = velocity * Math.min(1, age / 0.02) * (0.4 + 0.6 * Math.exp(-3 * held));
  return age <= note.duration ? level : level * Math.exp(-7 * (age - note.duration));
};
const samples = Math.ceil((DURATION + 1) * RATE) + 1;
const byPitch = Array.from({ length: 12 }, (_, pc) => notes.filter(note => note.midi % 12 === pc));
const levels = Array.from({ length: samples }, (_, i) =>
  byPitch.map(group => Math.min(1, Math.max(0, ...group.map(note => envelope(note, i / RATE))))));
const words = [];
for (const row of levels) {
  for (let group = 0; group < 3; group++) {
    let word = 0;
    for (let lane = 0; lane < 4; lane++) word += Math.round(255 * row[group * 4 + lane]) * 2 ** (8 * lane);
    words.push(`${word}u`);
  }
}
// Plus fort niveau sur l'instant et les retards des anneaux (RINGS × 55 ms) : borne la hauteur
// de toutes les colonnes, pour que la marche avance librement au-dessus d'elles.
const lag = Math.ceil(RINGS * 0.055 * RATE) + 1;
const peaks = [];
for (let i = 0; i < samples; i += 4) {
  let word = 0;
  for (let lane = 0; lane < 4; lane++) {
    let peak = 0;
    for (let j = Math.max(0, i + lane - lag); j <= Math.min(samples - 1, i + lane + 1); j++) peak = Math.max(peak, ...levels[j]);
    word += Math.min(255, Math.ceil(255 * peak)) * 2 ** (8 * lane);
  }
  peaks.push(`${word}u`);
}

const wgsl = /* wgsl */ `
const SIZE = ${SIZE.toFixed(4)};
const APOTHEM = SIZE * 0.8660254;     // apothème d'une cellule
const COLUMN = APOTHEM - 0.07;        // apothème d'une colonne (joint de 0,14 entre colonnes)
const BEVEL = 0.05;
const RINGS = ${RINGS}.0;
const RATE = ${RATE}.0;
const SAMPLES = ${samples}u;
// Niveaux des 12 hauteurs, 4 par mot (8 bits chacun), 3 mots par échantillon.
const LEVELS = array<u32, ${words.length}>(${words.join(",")});
// Borne du niveau de toutes les colonnes autour de chaque échantillon, 4 par mot.
const PEAKS = array<u32, ${peaks.length}>(${peaks.join(",")});

fn levelAt(i: u32, pc: u32) -> f32 {
  return f32((LEVELS[i * 3u + pc / 4u] >> (8u * (pc % 4u))) & 255u) / 255.0;
}
fn level(pc: u32, t: f32) -> f32 {
  let s = clamp(t * RATE, 0.0, f32(SAMPLES - 1u));
  let i = u32(s);
  return mix(levelAt(i, pc), levelAt(min(i + 1u, SAMPLES - 1u), pc), fract(s));
}
// Hauteur que ne dépasse aucune colonne à l'instant time.
fn ceiling(time: f32) -> f32 {
  let i = u32(clamp(time * RATE, 0.0, f32(SAMPLES - 1u)));
  let peak = f32((PEAKS[i / 4u] >> (8u * (i % 4u))) & 255u) / 255.0;
  return 0.25 + 2.6 * peak;
}

struct Cell { center: vec2f, ring: f32, pc: u32 };

// Cellule de coordonnées axiales (q, r) d'une grille hexagonale à sommets sur l'axe X ; le
// secteur de 30° de son centre donne la hauteur de note.
fn cellAt(cq: f32, cr: f32) -> Cell {
  let center = vec2f(1.5 * SIZE * cq, 1.7320508 * SIZE * (cr + 0.5 * cq));
  let ring = 0.5 * (abs(cq) + abs(cr) + abs(cq + cr));
  let turn = fract(atan2(center.y, center.x) / 6.2831853 + 1.0 / 24.0);
  return Cell(center, ring, min(u32(turn * 12.0), 11u));
}

// Cellule du point, par arrondi en coordonnées cubiques.
fn cellOf(xz: vec2f) -> Cell {
  let q = (2.0 / 3.0) * xz.x / SIZE;
  let r = (-xz.x / 3.0 + 0.57735027 * xz.y) / SIZE;
  let s = -q - r;
  var cq = round(q);
  var cr = round(r);
  let cs = round(s);
  let dq = abs(cq - q);
  let dr = abs(cr - r);
  let ds = abs(cs - s);
  if (dq > dr && dq > ds) { cq = -cr - cs; } else if (dr > ds) { cr = -cq - cs; }
  return cellAt(cq, cr);
}

struct Column { height: f32, energy: f32 };

fn columnOf(c: Cell, time: f32) -> Column {
  var energy = 0.0;
  if (c.ring < 0.5) {
    // Le moyeu suit la note la plus forte.
    for (var pc = 0u; pc < 12u; pc++) { energy = max(energy, level(pc, time)); }
  } else {
    // L'impulsion atteint l'anneau k avec un retard de k × 55 ms et s'atténue vers le bord.
    energy = level(c.pc, time - 0.055 * c.ring) * (1.0 - 0.06 * c.ring);
  }
  let idle = 0.05 * (0.5 + 0.5 * sin(1.6 * time - 0.8 * c.ring + 0.52 * f32(c.pc)));
  return Column(0.15 + idle + (2.6 - 0.12 * c.ring) * energy, energy);
}

// Prisme hexagonal arrondi de y = -0,2 à y = h.
fn columnDistance(p: vec3f, c: Cell, h: f32) -> f32 {
  let a = abs(p.xz - c.center);
  let side = max(a.y, 0.8660254 * a.x + 0.5 * a.y) - (COLUMN - BEVEL);
  let vertical = abs(p.y - 0.5 * (h - 0.2)) - (0.5 * (h + 0.2) - BEVEL);
  return length(max(vec2f(side, vertical), vec2f(0.0))) + min(max(side, vertical), 0.0) - BEVEL;
}

// Chaque colonne a sa propre hauteur : le champ mesure exactement la colonne de la cellule du
// point et celles de ses 6 voisines ; toute autre colonne est au-delà d'une cellule voisine,
// donc à plus de (distance au bord + SIZE), ou au-dessus de toutes les colonnes.
fn sdf(p: vec3f, time: f32) -> f32 {
  let home = cellOf(p.xz);
  let a = abs(p.xz - home.center);
  let edge = APOTHEM - max(a.y, 0.8660254 * a.x + 0.5 * a.y);
  var d = max(edge + SIZE, p.y - ceiling(time));
  let q = home.center.x / (1.5 * SIZE);
  let r = home.center.y / (1.7320508 * SIZE) - 0.5 * q;
  let offsets = array<vec2f, 7>(vec2f(0.0, 0.0), vec2f(1.0, 0.0), vec2f(1.0, -1.0), vec2f(0.0, -1.0),
    vec2f(-1.0, 0.0), vec2f(-1.0, 1.0), vec2f(0.0, 1.0));
  for (var i = 0; i < 7; i++) {
    let c = cellAt(round(q + offsets[i].x), round(r + offsets[i].y));
    if (c.ring <= RINGS) { d = min(d, columnDistance(p, c, columnOf(c, time).height)); }
  }
  return d;
}

fn hue(pc: u32) -> vec3f {
  let x = f32(pc) / 12.0;
  return clamp(1.6 * (0.5 + 0.5 * cos(6.2831853 * (x + vec3f(0.0, 0.333, 0.667)))) - 0.3, vec3f(0.0), vec3f(1.0));
}

// rgb : couleur de la hauteur de note (blanc chaud au moyeu) ; a : lumière émise, concentrée
// vers le sommet des colonnes qui jouent.
fn attributes(p: vec3f, time: f32) -> vec4f {
  let c = cellOf(p.xz);
  let column = columnOf(c, time);
  let color = select(hue(c.pc), vec3f(1.0, 0.85, 0.6), c.ring < 0.5);
  let top = smoothstep(0.3 * column.height, column.height, p.y);
  return vec4f(color, column.energy * (0.2 + 0.8 * top));
}
`;

const attributes = new Geompropvalue("vector4");
attributes.geomprop = "sdf";
const color = new Convert("ND_convert_vector4_color3");
color.in = attributes.out;
const channels = new Separate4("ND_separate4_vector4");
channels.in = attributes.out;
const columns = new StandardSurface();
columns.base_color = color.out * 0.18;
columns.specular = 0.7;
columns.specular_roughness = 0.28;
columns.emission = channels.outw * 2.5;
columns.emission_color = color.out;

const reach = 1.5 * SIZE * RINGS + 2 * SIZE;
new ImplicitSurface({
  sdf: wgsl,
  bounds: { min: [-reach, -0.05, -reach], max: [reach, 3.05, reach] },
  maxSteps: 256,
  precision: 0.0008,
  material: columns,
});

const ground = new StandardSurface();
ground.base_color = [0.012, 0.012, 0.016];
ground.specular = 0.8;
ground.specular_roughness = 0.18;
new Plane({ width: 60, length: 60, material: ground });

new DomeLight({ intensity: 0.12, color: [0.5, 0.6, 1] });
new DistantLight({ rotate: [-38, 35, 0], color: [1, 0.86, 0.7], intensity: 1.2 });

// Lent tour du cadran, qui se rapproche et descend un peu.
const cameraAt = t => {
  const p = t / DURATION;
  const angle = 1.2 + 1.1 * p;
  const radius = 12.5 - 3 * p;
  return {
    eye: [radius * Math.cos(angle), 6.2 - 1.6 * p + 0.5 * Math.sin(0.4 * t), radius * Math.sin(angle)],
    target: [0, 0.5, 0],
    fov: 40,
    projection: "perspective",
  };
};
for (let t = 0; t <= DURATION + 1e-9; t += 0.25) {
  setCamera(cameraAt(t));
  await addCameraKeyframe(t * TC);
}
// Son : le piano de la bibliothèque du moteur joue les notes dans un shader de son.
sound = new SoundShader({ notes, reverb: 0.35 });
sound.code = /* wgsl */ `fn mainSound(samp: i32, time: f32) -> vec2f { return vec2f(0.6 * scoreInstrument(PIANO, samp)); }`;
await soundtrack(sound);

grade = new ImageShader();
grade.bloomStrength = 1;
grade.bloomThreshold = 1.2;
grade.vignette = 0.35;
await postprocess(grade.out);

render.backend = "raster";
render.resolution = mobile ? 256 : RESOLUTION.join("x");
render.environment = true;
render.tonemap = "acesFilmic";
await setTime(STILL * TC);
await setCameraTime(STILL * TC);
await render(1);
// await save("colonnes-sonores.png");
// await video("colonnes-sonores.mp4", { start: 0, end: DURATION * TC, fps: FPS });
