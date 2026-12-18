// Priorité 48 — sons d'impact selon la matière. Un bras articulé joue d'un « xylophone » dont chaque
// barre est d'une matière différente : acier, laiton, verre, chêne, ardoise, marbre et plastique. Ce
// ne sont pas des notes : chaque barre sonne comme sa matière, déduite de son matériau MaterialX
// (métal s'il est métallique, verre s'il est transmissif, bois s'il est chaud et mat, pierre s'il est
// rugueux, plastique sinon) et de sa longueur (plus longue, plus grave et plus longue à s'éteindre).
// Le bras (base tournante, épaule, coude) porte une mailloche qui saute de barre en barre en arc ;
// sa cinématique est calculée en WGSL à partir du temps (ImplicitSurface), et le script calcule les
// mêmes instants de frappe pour les impacts (sound.impacts : une source par barre, material: la barre).
// npm run script -- examples/scripts/p48-xylophone-matieres.js --out docs/images/p48

const DURATION = 12;
const TC = 24;
const FPS = 30;
const STILL = 3.9;            // instant de l'image fixe (la mailloche frappe le verre)
const START = 0.6;            // première frappe
const BEAT = 0.3;             // entre deux frappes
const TOP = 0.555;            // dessus des barres
const PATH_TRACED = true;
const RESOLUTION = [1280, 720];
const mobile = capabilities()?.mobile === true;

// Barres : matériau MaterialX, longueur. L'ordre de frappe suit PATTERN (indices de barres).
const BARS = [
  { name: "acier", length: 0.72, surface: { base_color: [0.62, 0.64, 0.66], metalness: 1, specular_roughness: 0.18 } },
  { name: "chêne", length: 0.67, surface: { base_color: [0.45, 0.28, 0.14], specular_roughness: 0.55 } },
  { name: "verre", length: 0.62, surface: { base_color: [1, 1, 1], transmission: 1, specular_roughness: 0.02 } },
  { name: "ardoise", length: 0.57, surface: { base_color: [0.16, 0.17, 0.19], specular_roughness: 0.7 } },
  { name: "laiton", length: 0.52, surface: { base_color: [0.95, 0.7, 0.32], metalness: 1, specular_roughness: 0.22 } },
  { name: "marbre", length: 0.47, surface: { base_color: [0.88, 0.86, 0.82], specular_roughness: 0.55 } },
  { name: "plastique", length: 0.42, surface: { base_color: [0.8, 0.08, 0.06], specular_roughness: 0.25 } },
];
const PATTERN = [0, 2, 4, 6, 5, 3, 1, 3, 6, 0, 4, 2, 5, 1, 6, 3];
const barX = i => (i - (BARS.length - 1) / 2) * 0.17;
const lift = (from, to) => 0.12 + 0.12 * Math.abs(barX(to) - barX(from));

// Frappes : la mailloche arrive en arc d'une barre à l'autre ; sa vitesse verticale au contact
// (hauteur de l'arc × π / BEAT) règle la force du coup.
const strikes = [];
for (let n = 0; START + n * BEAT < DURATION - 0.5; n++) {
  const bar = PATTERN[n % PATTERN.length];
  const from = n === 0 ? bar : PATTERN[(n - 1) % PATTERN.length];
  strikes.push({ time: START + n * BEAT, bar, speed: lift(from, bar) * Math.PI / BEAT });
}
log(`${strikes.length} frappes.`);

// Le xylophone : cadre sombre, barres couchées sur deux rails.
const steel = new StandardSurface();
steel.base_color = [0.08, 0.08, 0.09];
steel.metalness = 1;
steel.specular_roughness = 0.4;
for (const z of [-0.17, 0.17]) {
  const rail = new Cylinder({ radius: 0.015, height: 1.3, axis: "X", material: steel });
  rail.translate = [0, 0.47, z];
  for (const x of [-0.6, 0.6]) {
    const leg = new Cylinder({ radius: 0.014, height: 0.47, material: steel });
    leg.translate = [x, 0.235, z];
  }
}
const bars = BARS.map((bar, i) => {
  const surface = new StandardSurface();
  for (const [input, value] of Object.entries(bar.surface)) surface[input] = value;
  const object = new Cylinder({ radius: 0.035, height: bar.length, axis: "Z", material: surface });
  object.translate = [barX(i), TOP - 0.035, 0];
  // Le coup fait vibrer la barre un instant.
  const keys = [{ time: 0, scale: 1 }];
  for (const strike of strikes) {
    if (strike.bar !== i) continue;
    keys.push({ time: (strike.time - 0.01) * TC, scale: 1 }, { time: strike.time * TC, scale: [1.08, 1.08, 1] },
      { time: (strike.time + 0.15) * TC, scale: 1 });
  }
  keys.push({ time: DURATION * TC, scale: 1 });
  object.scaleKeyframes = keys;
  return object;
});

// Le bras et sa mailloche (WGSL) : la tête suit l'arc entre deux barres ; le manche remonte vers la
// main ; deux segments relient l'épaule à la main, le coude vers le haut, la base tourne vers la main.
const armCode = /* wgsl */ `
const COUNT = ${BARS.length}.0;
const START = ${START.toFixed(2)};
const BEAT = ${BEAT.toFixed(2)};
const TOP = ${TOP.toFixed(3)};
const PATTERN = array<f32, ${PATTERN.length}>(${PATTERN.map(i => `${i}.0`).join(", ")});
const L1 = 0.46;
const L2 = 0.42;
const SHOULDER = vec3f(0.0, 0.32, -0.62);
fn barX(i: f32) -> f32 { return (i - 0.5 * (COUNT - 1.0)) * 0.17; }
fn barAt(n: f32) -> f32 { return PATTERN[u32(max(n, 0.0)) % ${PATTERN.length}u]; }
// Tête de la mailloche : sur la barre de la frappe n à son instant, en arc vers la suivante.
fn head(time: f32) -> vec3f {
  let n = floor((time - START) / BEAT);
  let u = clamp((time - START) / BEAT - n, 0.0, 1.0);
  let previous = select(barAt(n), barAt(0.0), n < 0.0);
  let next = select(barAt(n + 1.0), barAt(0.0), n < 0.0);
  let x = mix(barX(previous), barX(next), smoothstep(0.0, 1.0, u));
  let height = select(0.12 + 0.12 * abs(barX(next) - barX(previous)), 0.12, n < 0.0);
  return vec3f(x, TOP + 0.028 + height * sin(3.14159265 * u), 0.05);
}
struct Arm { elbow: vec3f, hand: vec3f, head: vec3f };
fn arm(time: f32) -> Arm {
  let h = head(time);
  let hand = h + vec3f(0.0, 0.13, -0.11);
  let ground = vec2f(hand.x - SHOULDER.x, hand.z - SHOULDER.z);
  let heading = ground / max(length(ground), 1e-6);
  let r = length(ground);
  let rise = hand.y - SHOULDER.y;
  let d = clamp(length(vec2f(r, rise)), abs(L1 - L2) + 1e-3, L1 + L2 - 1e-3);
  let along = (L1 * L1 + d * d - L2 * L2) / (2.0 * d);
  let up = sqrt(max(L1 * L1 - along * along, 0.0));
  let dir = vec2f(r, rise) / max(length(vec2f(r, rise)), 1e-6);
  // Coude dans le plan vertical de la main, au-dessus de la droite épaule-main.
  let elbow2 = dir * along + vec2f(-dir.y, dir.x) * up;
  let elbow = SHOULDER + vec3f(heading.x * elbow2.x, elbow2.y, heading.y * elbow2.x);
  return Arm(elbow, hand, h);
}
fn segment(p: vec3f, a: vec3f, b: vec3f, r: f32) -> f32 {
  let pa = p - a;
  let ba = b - a;
  return length(pa - ba * clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0)) - r;
}
// Distances des pièces : base, bras, avant-bras, rotules, manche, tête.
fn parts(p: vec3f, time: f32) -> array<f32, 6> {
  let a = arm(time);
  let base = min(segment(p, vec3f(SHOULDER.x, 0.0, SHOULDER.z), SHOULDER, 0.035),
    length(max(abs(p - vec3f(SHOULDER.x, 0.02, SHOULDER.z)) - vec3f(0.08, 0.02, 0.08), vec3f(0.0))) - 0.01);
  let limbs = min(segment(p, SHOULDER, a.elbow, 0.026), segment(p, a.elbow, a.hand, 0.022));
  let joints = min(length(p - SHOULDER) - 0.042, min(length(p - a.elbow) - 0.036, length(p - a.hand) - 0.03));
  let stick = segment(p, a.hand, a.head, 0.007);
  let ball = length(p - a.head) - 0.028;
  return array<f32, 6>(base, limbs, joints, stick, ball, 0.0);
}
fn sdf(p: vec3f, time: f32) -> f32 {
  let d = parts(p, time);
  return min(min(min(d[0], d[1]), min(d[2], d[3])), d[4]);
}
// Couleur (rgb) et métal (a) de la pièce la plus proche.
fn attributes(p: vec3f, time: f32) -> vec4f {
  let d = parts(p, time);
  let nearest = min(min(min(d[0], d[1]), min(d[2], d[3])), d[4]);
  if (nearest == d[2]) { return vec4f(1.0, 0.66, 0.3, 1.0); }
  if (nearest == d[3]) { return vec4f(0.35, 0.22, 0.12, 0.0); }
  if (nearest == d[4]) { return vec4f(0.75, 0.08, 0.05, 0.0); }
  if (nearest == d[0]) { return vec4f(0.12, 0.12, 0.13, 1.0); }
  return vec4f(0.88, 0.88, 0.86, 0.0);
}
`;
const attributes = new Geompropvalue("vector4");
attributes.geomprop = "sdf";
const color = new Convert("ND_convert_vector4_color3");
color.in = attributes.out;
const channels = new Separate4("ND_separate4_vector4");
channels.in = attributes.out;
const robot = new StandardSurface();
robot.base_color = color.out;
robot.metalness = channels.outw;
robot.specular_roughness = 0.3;
new ImplicitSurface({ sdf: armCode, bounds: { min: [-0.75, 0, -0.75], max: [0.75, 1.3, 0.25] }, maxSteps: 160, precision: 0.0006, material: robot });

const floor = new StandardSurface();
floor.base_color = [0.22, 0.2, 0.19];
floor.specular_roughness = 0.6;
new Plane({ width: 30, length: 30, material: floor });
new DomeLight({ intensity: 0.35, color: [0.75, 0.8, 1] });
new DistantLight({ rotate: [-50, 30, 0], color: [1, 0.92, 0.82], intensity: 1.6 });

// Son : une source d'impacts par barre, qui sonne comme son matériau MaterialX (material: la barre).
sound = new SoundShader({ duration: DURATION });
sound.impacts = BARS.map((bar, i) => ({
  hits: strikes.filter(strike => strike.bar === i).map(strike => ({ time: strike.time, position: [barX(i), TOP, 0.05], speed: strike.speed })),
  material: bars[i],
  speedScale: 2.2,
}));
sound.code = /* wgsl */ `fn mainSound(samp: i32, time: f32) -> vec2f { return 2.5 * impactScore(samp); }`;
await soundtrack(sound);

setCamera({ eye: [0.95, 1.2, 1.5], target: [0, 0.45, -0.18], fov: 40, projection: "perspective" });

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
// await save("p48-xylophone-matieres.png");
// render.backend = "raster";
// await video("p48-xylophone-matieres.mp4", { start: 0, end: DURATION * TC, fps: FPS });
// La scène démarre au début, en raster : « Play with sound » joue le morceau depuis 0.
render.backend = "raster";
await setTime(0);
