// Priorité 49 — acoustique de salle par lancer de rayons sonores. Trois volumes fermés, vus par leur
// façade de verre : un salon meublé (tapis, canapé, rideaux : tissus absorbants), un couloir carrelé
// étroit et un grand hall de pierre au parquet de chêne. roomAcoustics() lance des rayons sonores
// depuis l'enceinte de chaque salle sur les maillages de la scène (les mêmes BVH que le path tracer) ;
// chaque surface absorbe selon son matériau MaterialX (tissu s'il est très rugueux ou a du sheen, bois,
// pierre, verre, métal), l'air absorbe les aigus, et la décroissance de l'énergie reçue à la place de
// l'auditeur (pastille au sol) donne le temps de réverbération RT60 en trois bandes (250, 1000, 4000 Hz).
// sound.room = { source, listener } fait entendre la réponse de la salle choisie : claquements de mains
// puis quelques notes, et la queue de réverbération propre à chaque volume.
// npm run script -- examples/scripts/p49-trois-salles.js --out docs/images/p49

const DURATION = 14;
const TC = 24;
const WALL = 0.2;
const RAYS = 5000;
// Raster : la scène reste jouable pendant le rendu (« Play with sound » pendant un rendu path tracing
// en relance l'accumulation). true pour l'image de la documentation.
const PATH_TRACED = false;
const RESOLUTION = [1280, 720];
const mobile = capabilities()?.mobile === true;

function surfaceOf(color, roughness, extra) {
  const shader = new StandardSurface();
  shader.base_color = color;
  shader.specular_roughness = roughness;
  for (const [input, value] of Object.entries(extra ?? {})) shader[input] = value;
  return shader;
}
// Verre peu opaque : transparent aussi en raster ; acoustiquement, c'est du verre (transmission).
const glass = surfaceOf([1, 1, 1], 0.02, { transmission: 1, opacity: [0.25, 0.25, 0.25] });
const plaster = surfaceOf([0.86, 0.84, 0.8], 0.6);
const oak = surfaceOf([0.45, 0.28, 0.14], 0.55);
const marble = surfaceOf([0.88, 0.86, 0.82], 0.55);
const granite = surfaceOf([0.42, 0.42, 0.44], 0.75);
const velvet = surfaceOf([0.42, 0.08, 0.1], 0.6, { sheen: 1, sheen_color: [0.9, 0.5, 0.5] });
const wool = surfaceOf([0.2, 0.28, 0.45], 0.95);
const acousticTile = surfaceOf([0.92, 0.92, 0.9], 0.95);
const linen = surfaceOf([0.78, 0.72, 0.6], 0.6, { sheen: 0.8 });
const blackMetal = surfaceOf([0.05, 0.05, 0.05], 0.35, { metalness: 1 });
const marker = surfaceOf([1, 0.55, 0.1], 0.4, { emission: 3, emission_color: [1, 0.45, 0.05] });

function slab(center, size, material) {
  const piece = new Cube({ material });
  piece.translate = center;
  piece.scale = size;
  return piece;
}

// Une salle fermée de [x0, x1] × [0, h] × [-d, 0] : sol, plafond, murs, façade de verre (z = 0).
function buildRoom(x0, x1, d, h, floorMaterial, wallMaterial, ceilingMaterial) {
  const w = x1 - x0, cx = (x0 + x1) / 2;
  slab([cx, -WALL / 2, -d / 2], [w + 2 * WALL, WALL, d + 2 * WALL], floorMaterial);
  slab([cx, h + WALL / 2, -d / 2], [w + 2 * WALL, WALL, d + 2 * WALL], ceilingMaterial);
  slab([cx, h / 2, -d - WALL / 2], [w + 2 * WALL, h, WALL], wallMaterial);
  slab([x0 - WALL / 2, h / 2, -d / 2], [WALL, h, d], wallMaterial);
  slab([x1 + WALL / 2, h / 2, -d / 2], [WALL, h, d], wallMaterial);
  slab([cx, h / 2, WALL / 2], [w, h, WALL], glass);
  const lamp = new SphereLight({ radius: 0.15, intensity: 12 * h * h, color: [1, 0.9, 0.78] });
  lamp.translate = [cx, h - 0.35, -d / 2];
}

// L'enceinte, tournée vers l'auditeur (la source est 0,3 m devant, hors de la boîte), et la pastille
// de l'auditeur au sol.
function placeMarkers(source, listener) {
  const dx = listener[0] - source[0], dz = listener[2] - source[2];
  const away = Math.hypot(dx, dz);
  const bx = source[0] - 0.3 * dx / away, bz = source[2] - 0.3 * dz / away;
  slab([bx, source[1], bz], [0.3, 0.45, 0.3], blackMetal);
  const stand = new Cylinder({ radius: 0.03, height: source[1] - 0.22, material: blackMetal });
  stand.translate = [bx, (source[1] - 0.22) / 2, bz];
  const spot = new Disk({ radius: 0.3, axis: "Y", material: marker });
  spot.translate = [listener[0], 0.005, listener[2]];
}

const ROOMS = [
  { label: "Salon meublé", x0: -9, x1: -4, depth: 4, height: 2.7, source: [-7.8, 1.2, -1.2], listener: [-5.2, 1.6, -2.4] },
  { label: "Couloir carrelé", x0: -3.2, x1: -1.6, depth: 10, height: 2.7, source: [-2.4, 1.2, -1.5], listener: [-2.4, 1.6, -8.5] },
  { label: "Grand hall", x0: -0.6, x1: 11.4, depth: 16, height: 7, source: [3.5, 1.6, -4], listener: [7, 1.6, -11] },
];

// Salon : parquet, plâtre, plafond de dalles acoustiques, grand tapis de laine, canapé et fauteuils de
// velours, rideaux de lin, bibliothèque : une pièce « sourde ».
buildRoom(-9, -4, 4, 2.7, oak, plaster, acousticTile);
slab([-6.5, 0.01, -2], [4, 0.02, 3], wool);
slab([-8.2, 0.4, -3.3], [0.8, 0.8, 0.8], velvet);
slab([-4.9, 0.4, -1.2], [0.8, 0.8, 0.8], velvet);
slab([-6.6, 0.25, -3.5], [2.2, 0.5, 0.8], velvet);
slab([-6.6, 0.65, -3.85], [2.2, 0.5, 0.2], velvet);
slab([-8.95, 1.3, -2], [0.08, 2.5, 3.2], linen);
slab([-4.3, 1, -3.7], [0.4, 2, 0.5], oak);

// Couloir : marbre partout, sauf le plafond de plâtre.
buildRoom(-3.2, -1.6, 10, 2.7, marble, marble, plaster);

// Grand hall : pierre, parquet de chêne, deux rangées de piliers.
buildRoom(-0.6, 11.4, 16, 7, oak, granite, granite);
for (const pz of [-4, -8, -12]) {
  for (const px of [1, 9.8]) {
    const pillar = new Cylinder({ radius: 0.35, height: 7, material: granite });
    pillar.translate = [px, 3.5, pz];
  }
}
for (const room of ROOMS) placeMarkers(room.source, room.listener);

const ground = new Plane({ width: 60, length: 60, material: surfaceOf([0.3, 0.3, 0.28], 0.8) });
ground.translate = [1, -WALL - 0.01, -6];
new DomeLight({ intensity: 0.5, color: [0.75, 0.82, 1] });
new DistantLight({ rotate: [-35, 25, 0], color: [1, 0.93, 0.85], intensity: 1.2 });

// Temps de réverbération de chaque salle, comparés à la formule de Sabine (0,161 V / A).
const results = [];
for (const room of ROOMS) {
  const measured = await roomAcoustics({ source: room.source, listener: room.listener, rays: RAYS });
  const volume = (room.x1 - room.x0) * room.depth * room.height;
  results.push({ room, measured, volume });
  log(`${room.label} (${volume.toFixed(0)} m³) : RT60 ${measured.rt60.map(v => v.toFixed(2)).join(" / ")} s`
    + ` à ${measured.bands.join(" / ")} Hz, auditeur ${measured.lineOfSight ? "en vue directe" : "masqué"}.`);
}
addText(["Réverbération (RT60 à 250 / 1000 / 4000 Hz)"]
  .concat(results.map(entry => `${entry.room.label} : ${entry.measured.rt60.map(v => v.toFixed(2)).join(" / ")} s`))
  .concat(["Choisir la salle entendue, puis Play with sound."]).join("\n"));

// Son : claquements de mains, puis quelques notes de piano ; la fin laisse entendre la queue.
const notes = [62, 66, 69, 74, 69, 66, 62].map((midi, i) => ({ time: 6 + 0.7 * i, duration: 0.3, midi, velocity: 0.8 }));
sound = new SoundShader({ duration: DURATION, notes });
sound.code = /* wgsl */ `
fn clap(samp: i32, time: f32) -> f32 {
  if (time > 5.5) { return 0.0; }
  let t = fract(time / 1.4) * 1.4;
  // Deux chocs de paumes à 8 ms d'écart, puis l'extinction.
  let body = exp(-t * 45.0) + 0.6 * exp(-max(t - 0.008, 0.0) * 60.0) * step(0.008, t);
  return noiseAt(samp) * body;
}
fn mainSound(samp: i32, time: f32) -> vec2f {
  let s = 0.45 * clap(samp, time) + 0.7 * scoreInstrument(PIANO, samp);
  return vec2f(s);
}`;
function hear(label) {
  const chosen = ROOMS.find(room => room.label === label);
  sound.room = chosen ? { source: chosen.source, listener: chosen.listener, rays: RAYS } : false;
  return soundtrack(sound);
}
const HEARD = "Grand hall";
await hear(HEARD);
// Un choix fait pendant le rendu ci-dessous est appliqué à la fin du script.
roomChoice = addChoice("Salle", ROOMS.map(room => room.label).concat(["Sans salle"]), value => hear(value));
roomChoice.value = HEARD;

setCamera({ eye: [0.4, 6.5, 11], target: [0.8, 1.2, -6], fov: 62, projection: "perspective" });
render.resolution = mobile ? 256 : RESOLUTION.join("x");
render.environment = true;
render.tonemap = "acesFilmic";
if (PATH_TRACED && !mobile) {
  render.backend = "pathtracing";
  render.denoise = true;
  await render(128);
} else {
  render.backend = "raster";
  await render(1);
}
// await save("p49-trois-salles.png");
render.backend = "raster";
await setTime(0);
