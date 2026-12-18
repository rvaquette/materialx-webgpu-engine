// Priorité 48 — sons d'impact. Interrupteurs polyrythmiques, scène originale d'après
// « Lightswitch polyrhythm » de Polyfjord (https://www.youtube.com/shorts/Ns7ZBsxl-IE) : huit
// interrupteurs muraux, et devant chacun un bras articulé qui sort de l'étagère et bascule
// l'interrupteur à son propre tempo (3 à 10 appuis toutes les 12 s) : les clics forment une
// polyrythmie qui se réaligne à chaque cycle, et les basculeurs s'allument et s'éteignent en décalé.
// Les bras, les basculeurs et la lueur sont calculés en WGSL à partir du temps (ImplicitSurface) ;
// le script calcule les mêmes instants d'appui et en fait des impacts (sound.impacts, hits) qui
// sonnent comme le plastique du basculeur, doublé du bois de la plaque, chacun entendu depuis son
// interrupteur ; un léger bruit de servo accompagne chaque bras qui bouge.
// npm run script -- examples/scripts/p48-interrupteurs.js --out docs/images/p48

const LOOP = 12;           // secondes : cycle de la polyrythmie
const DURATION = 24;       // deux cycles
const TC = 24;             // codes temporels USD par seconde
const FPS = 30;
const STILL = 11;          // instant de l'image fixe (le 4e bras appuie)
const SWITCHES = 8;
const SPACING = 0.32;      // entre interrupteurs (m)
const PLATE_Y = 0.42;      // centre des plaques
const PATH_TRACED = true;  // image fixe éclairée par les basculeurs allumés
const RESOLUTION = [1280, 720];
const mobile = capabilities()?.mobile === true;

const switchX = k => (k - (SWITCHES - 1) / 2) * SPACING;
const pressesPerLoop = k => k + 3;

// Instants d'appui (le doigt touche le basculeur) : au milieu de chaque période du bras.
const hits = [];
for (let k = 0; k < SWITCHES; k++) {
  const period = LOOP / pressesPerLoop(k);
  for (let n = 0; (n + 0.5) * period < DURATION; n++) {
    // Appuis pairs : le haut du basculeur (allumer) ; impairs : le bas (éteindre).
    hits.push({ time: (n + 0.5) * period, position: [switchX(k), PLATE_Y + (n % 2 === 0 ? 0.06 : -0.06), 0.09], speed: 3 });
  }
}
hits.sort((a, b) => a.time - b.time);
log(`${hits.length} appuis en ${DURATION} s.`);

// Cinématique commune aux bras et aux basculeurs (WGSL).
const kinematics = /* wgsl */ `
const SWITCHES = ${SWITCHES}.0;
const LOOP = ${LOOP.toFixed(1)};
const SPACING = ${SPACING.toFixed(3)};
const PLATE_Y = ${PLATE_Y.toFixed(3)};
const PRESS = 0.6;            // durée d'un geste d'appui (s)
const L1 = 0.21;              // bras
const L2 = 0.2;               // avant-bras
const TILT = 0.17;            // demi-angle entre les deux faces du basculeur, et son basculement (rad)

fn switchX(k: f32) -> f32 { return (k - 0.5 * (SWITCHES - 1.0)) * SPACING; }
fn period(k: f32) -> f32 { return LOOP / (k + 3.0); }
// Appuis faits à l'instant time (le n-ième a lieu à (n + 0,5) × période).
fn pressesDone(k: f32, time: f32) -> f32 { return max(floor(time / period(k) + 0.5), 0.0); }
// Basculeur à deux faces : +1 allumé (face du haut enfoncée, à plat ; face du bas saillante, à
// presser pour éteindre), -1 éteint (l'inverse) ; il bascule en 40 ms après chaque appui.
fn rocker(k: f32, time: f32) -> f32 {
  let done = pressesDone(k, time);
  let since = time - (done - 0.5) * period(k);
  let state = select(-1.0, 1.0, done % 2.0 == 1.0);
  if (done < 0.5) { return -1.0; }
  return mix(-state, state, smoothstep(0.0, 0.04, since));
}
// Lueur du basculeur allumé, qui monte et descend en 60 ms.
fn glow(k: f32, time: f32) -> f32 { return smoothstep(-0.6, 1.0, rocker(k, time)); }
// Bout du doigt dans le plan (y, z) du bras : au repos, ou vers le haut ou le bas du basculeur
// pendant le geste, l'appui le plus proche ayant lieu au milieu du geste.
fn fingertip(k: f32, time: f32) -> vec2f {
  let n = floor(time / period(k));
  let contact = (n + 0.5) * period(k);
  let reach = 1.0 - smoothstep(0.0, 0.5 * PRESS, abs(time - contact));
  let up = select(-0.06, 0.06, n % 2.0 == 0.0);
  let rest = vec2f(0.24 + 0.015 * sin(1.3 * time + k), 0.2);
  let goal = vec2f(PLATE_Y + up, 0.085 - 0.012 * smoothstep(0.85, 1.0, reach));
  let e = reach * reach * (3.0 - 2.0 * reach);
  return mix(rest, goal, e);
}
// Articulations (y, z) : épaule, coude, poignet, doigt. Le doigt pointe vers le mur ; le coude
// plie vers le haut et loin du mur (deux segments, cosinus).
struct Arm { shoulder: vec2f, elbow: vec2f, wrist: vec2f, tip: vec2f };
fn arm(k: f32, time: f32) -> Arm {
  let tip = fingertip(k, time);
  let wrist = tip + vec2f(-0.02, 0.06);
  let shoulder = vec2f(0.09, 0.24);
  let toward = wrist - shoulder;
  let d = clamp(length(toward), abs(L1 - L2) + 1e-3, L1 + L2 - 1e-3);
  let dir = toward / max(length(toward), 1e-6);
  let side = vec2f(dir.y, -dir.x) * select(1.0, -1.0, dir.y < 0.0);
  let along = (L1 * L1 + d * d - L2 * L2) / (2.0 * d);
  let elbow = shoulder + dir * along + side * sqrt(max(L1 * L1 - along * along, 0.0));
  return Arm(shoulder, elbow, wrist, tip);
}
fn segment(p: vec3f, a: vec3f, b: vec3f, r: f32) -> f32 {
  let pa = p - a;
  let ba = b - a;
  return length(pa - ba * clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0)) - r;
}
fn nearest(p: vec3f) -> f32 { return clamp(round(p.x / SPACING + 0.5 * (SWITCHES - 1.0)), 0.0, SWITCHES - 1.0); }
fn at(x: f32, yz: vec2f) -> vec3f { return vec3f(x, yz.x, yz.y); }
`;

// Bras blancs : pied, bras, avant-bras et doigt en crochet.
const armsCode = kinematics + /* wgsl */ `
fn sdf(p: vec3f, time: f32) -> f32 {
  let k = nearest(p);
  let x = switchX(k);
  let a = arm(k, time);
  var d = segment(p, vec3f(x, -0.05, 0.24), at(x, a.shoulder), 0.024);
  d = min(d, segment(p, at(x, a.shoulder), at(x, a.elbow), 0.02));
  d = min(d, segment(p, at(x, a.elbow), at(x, a.wrist), 0.017));
  // Crochet : du poignet vers le haut, puis vers le mur jusqu'au bout du doigt.
  let hook = at(x, a.wrist + vec2f(0.045, -0.02));
  d = min(d, segment(p, at(x, a.wrist), hook, 0.012));
  d = min(d, segment(p, hook, at(x, a.tip + vec2f(0.02, 0.0)), 0.012));
  d = min(d, segment(p, at(x, a.tip + vec2f(0.02, 0.0)), at(x, a.tip), 0.012));
  // Un autre bras est au moins à la tranche du voisin : un écart d'interrupteurs moins l'écart du
  // point et l'épaisseur d'un bras (jamais nul, sinon la marche verrait une surface entre les cases).
  return min(d, SPACING - abs(p.x - x) - 0.04);
}
`;
// Rotules dorées aux articulations.
const jointsCode = kinematics + /* wgsl */ `
fn sdf(p: vec3f, time: f32) -> f32 {
  let k = nearest(p);
  let x = switchX(k);
  let a = arm(k, time);
  var d = length(p - at(x, a.shoulder)) - 0.03;
  d = min(d, length(p - at(x, a.elbow)) - 0.027);
  d = min(d, length(p - at(x, a.wrist)) - 0.022);
  return min(d, SPACING - abs(p.x - x) - 0.04);
}
`;
// Basculeurs : deux demi-palettes qui s'écartent du mur vers leurs bouts (un V ouvert de 2 × TILT)
// et pivotent ensemble au centre de la plaque ; lumineux quand ils sont allumés.
const rockersCode = kinematics + /* wgsl */ `
fn roundedBox(q: vec3f, half: vec3f, r: f32) -> f32 {
  let b = abs(q) - half + r;
  return length(max(b, vec3f(0.0))) + min(max(b.x, max(b.y, b.z)), 0.0) - r;
}
fn turn(q: vec3f, angle: f32) -> vec3f {
  let c = cos(angle);
  let s = sin(angle);
  return vec3f(q.x, c * q.y - s * q.z, s * q.y + c * q.z);
}
fn rockerDistance(p: vec3f, k: f32, time: f32) -> f32 {
  let q = turn(p - vec3f(switchX(k), PLATE_Y, 0.05), TILT * rocker(k, time));
  // Face du haut penchée de TILT vers l'extérieur, face du bas de même, jointes au pivot.
  let top = roundedBox(turn(q, -TILT) - vec3f(0.0, 0.045, 0.011), vec3f(0.034, 0.047, 0.011), 0.006);
  let bottom = roundedBox(turn(q, TILT) - vec3f(0.0, -0.045, 0.011), vec3f(0.034, 0.047, 0.011), 0.006);
  return min(top, bottom);
}
fn sdf(p: vec3f, time: f32) -> f32 {
  let k = nearest(p);
  return min(rockerDistance(p, k, time), SPACING - abs(p.x - switchX(k)) - 0.05);
}
fn attributes(p: vec3f, time: f32) -> vec4f { return vec4f(glow(nearest(p), time), 0.0, 0.0, 0.0); }
`;

const reach = 0.5 * SWITCHES * SPACING + 0.1;
const white = new StandardSurface();
white.base_color = [0.86, 0.85, 0.82];
white.specular_roughness = 0.32;
new ImplicitSurface({ sdf: armsCode, bounds: { min: [-reach, -0.05, 0.05], max: [reach, 0.75, 0.62] }, maxSteps: 160, precision: 0.0006, material: white });
const gold = new StandardSurface();
gold.base_color = [1, 0.62, 0.28];
gold.metalness = 1;
gold.specular_roughness = 0.2;
new ImplicitSurface({ sdf: jointsCode, bounds: { min: [-reach, 0, 0.05], max: [reach, 0.75, 0.62] }, maxSteps: 96, precision: 0.0006, material: gold });

const attributes = new Geompropvalue("vector4");
attributes.geomprop = "sdf";
const channels = new Separate4("ND_separate4_vector4");
channels.in = attributes.out;
const lamp = new StandardSurface();
lamp.base_color = [0.95, 0.9, 0.8];
lamp.specular_roughness = 0.25;
lamp.subsurface = 0.3;
lamp.emission = channels.outx * 5;
lamp.emission_color = [1, 0.62, 0.25];
new ImplicitSurface({ sdf: rockersCode, bounds: { min: [-reach, PLATE_Y - 0.12, 0.02], max: [reach, PLATE_Y + 0.12, 0.12] }, maxSteps: 96, precision: 0.0005, material: lamp });

// Plaques de bois clair, mur et étagère de bois sombre.
const birch = new StandardSurface();
birch.base_color = [0.72, 0.52, 0.32];
birch.specular_roughness = 0.45;
for (let k = 0; k < SWITCHES; k++) {
  const plate = new Cube({ material: birch });
  plate.translate = [switchX(k), PLATE_Y, 0.025];
  plate.scale = [0.22, 0.3, 0.05];
}
const walnut = new StandardSurface();
walnut.base_color = [0.16, 0.09, 0.05];
walnut.specular_roughness = 0.4;
const wall = new Cube({ material: walnut });
wall.translate = [0, 0.6, -0.02];
wall.scale = [9, 2.4, 0.04];
const shelf = new Cube({ material: walnut });
shelf.translate = [0, -0.03, 0.3];
shelf.scale = [9, 0.06, 0.6];
// Sol sombre sous l'étagère.
const ground = new Plane({ width: 30, length: 30, material: walnut });
ground.translate = [0, -0.9, 0];
const slotColor = new StandardSurface();
slotColor.base_color = [0.01, 0.01, 0.01];
for (let k = 0; k < SWITCHES; k++) {
  const slot = new Cube({ material: slotColor });
  slot.translate = [switchX(k), 0.001, 0.24];
  slot.scale = [0.09, 0.002, 0.12];
}
new DomeLight({ intensity: 0.07, color: [0.6, 0.6, 0.8] });

// Son : chaque appui frappe le plastique du basculeur (clic aigu) et la plaque de bois (coup sourd),
// entendus depuis l'interrupteur ; un servo ronronne quand un bras bouge.
sound = new SoundShader({ duration: DURATION + 1 });
sound.impacts = [
  // Clic du basculeur : trois modes aigus très amortis (un matériau explicite).
  { hits, material: { modes: [{ frequency: 4200, decay: 0.012, gain: 1 }, { frequency: 6900, decay: 0.008, gain: 0.6 },
    { frequency: 9800, decay: 0.005, gain: 0.4 }], noise: 0.5 } },
  { hits, material: "wood", speedScale: 9 },
];
sound.code = /* wgsl */ `
${kinematics}
// Servo : un bourdonnement qui monte avec la vitesse du bras pendant le geste.
fn servo(k: f32, time: f32) -> f32 {
  let n = floor(time / period(k));
  let away = abs(time - (n + 0.5) * period(k));
  let motion = smoothstep(0.5 * PRESS, 0.05, away) * smoothstep(0.0, 0.05, away);
  let pitch = 140.0 + 25.0 * k + 90.0 * motion;
  return motion * (sin(6.2831853 * fract(pitch * time)) + 0.4 * sin(6.2831853 * fract(2.0 * pitch * time)));
}
fn mainSound(samp: i32, time: f32) -> vec2f {
  var whir = vec2f(0.0);
  for (var k = 0.0; k < SWITCHES; k += 1.0) {
    let ears = spatial(vec3f(switchX(k), 0.25, 0.3), time);
    whir += 0.015 * servo(k, time) * ears.xy;
  }
  return 2.5 * impactScore(samp) + whir;
}`;
await soundtrack(sound);

setCamera({ eye: [1.4, 0.85, 1.3], target: [-0.3, 0.3, 0.1], fov: 38, projection: "perspective" });

grade = new ImageShader();
grade.bloomStrength = 0.9;
grade.bloomThreshold = 1.0;
grade.vignette = 0.45;
await postprocess(grade.out);

render.resolution = mobile ? 256 : RESOLUTION.join("x");
render.environment = true;
render.tonemap = "acesFilmic";
await setTime(STILL * TC);
if (PATH_TRACED && !mobile) {
  render.backend = "pathtracing";
  render.denoise = true;
  await render(96);
} else {
  render.backend = "raster";
  await render(1);
}
// await save("p48-interrupteurs.png");
// render.backend = "raster";
// await video("p48-interrupteurs.mp4", { start: 0, end: DURATION * TC, fps: FPS });
// La scène démarre au début, en raster : « Play with sound » joue la polyrythmie depuis 0.
render.backend = "raster";
await setTime(0);
