// Araignée à huit pattes qui parcourt un chemin sinueux tiré au hasard au démarrage et franchit les
// rochers et les troncs posés en travers ; chaque patte est placée par cinématique inverse (IK).
// Une Simulation GPU sans état calcule la pose à chaque instant, une seule ImplicitSurface (SDF
// WGSL) dessine l'araignée, les obstacles et le sol.
// npm run script -- examples/scripts/araignee.js --out renders/araignee
//
// - Trajectoire : chemin ouvert de Catmull-Rom passant par N_POINTS points d'une marche aléatoire
//   (virages doux et lacets serrés, SEED), transmis à la Simulation par ses `inputs` ; la passe
//   « track » le rééchantillonne en TRACK_SAMPLES points régulièrement espacés. L'araignée s'arrête
//   au bout du chemin, pattes reposées.
// - Passe « obstacles » : N_OBSTACLES rochers (demi-ellipsoïdes) et troncs (cylindres couchés) de
//   0,15 à 0,3 de haut, tirés de la graine et posés sur le chemin. Leur relief donne une hauteur de
//   sol, lue par la marche et par le champ.
// - Passe « pose » : le corps suit le relief (hauteur moyenne sous lui, tangage selon la pente),
//   cycle de marche en tétrapode alterné (L1-R2-L3-R4 puis R1-L2-R3-L4, léger décalage d'avant en
//   arrière) : chaque pied reste posé sur le relief pendant l'appui, puis vole en arc au-dessus des
//   obstacles vers son prochain appui. IK analytique à deux segments (fémur, tibia) de la hanche à
//   la cheville, genou tiré vers le haut ; le tarse descend de la cheville au pied.
// - ImplicitSurface : sol infini (follow) où le chemin est tracé en pointillés, obstacles, et
//   l'araignée lue dans la grille, en trois modes (VIEW) :
//   « corps » : céphalothorax, abdomen, huit yeux, chélicères, pédipalpes et pattes posés sur le
//   squelette animé ; « squelette » : seulement l'armature, os octaédriques et rotules aux
//   articulations (comme dans Blender), sur un sol quadrillé ; « robot » : rendu avancé en path
//   tracing de l'araignée figée, devenue robot en chrome (doubles tiges, charnières et écrous) avec
//   des perles de verre blanc bleuté aux articulations ; le sol, les obstacles et le ciel ne changent pas.
// Les perles de verre sont des Sphere : une ImplicitSurface ne retrouve pas la face de sortie d'un
// rayon réfracté. Leur place vient de la même pose recalculée en JavaScript (poseJs).
// - Mode Recherche : le chemin de marche (ligne 0 de la passe « track ») part de l'araignée et passe
//   par les points cliqués au sol ; le script fait avancer l'araignée par les `inputs`. Le parcours
//   aléatoire (ligne 1) garde les obstacles en place.
// Interface (addChoice, addButton, addText, onClick) : liste Vue (corps, squelette, robot), boutons
// Suivi caméra, Recherche et Nouveau parcours, et un texte d'aide. La barre de temps est l'horloge
// hors Recherche (Play : marche, Stop : arrêt, curseur : instant, boucle sur le parcours).
// Touches : V vue suivante, F suivi caméra, R nouveau parcours.
// Son (« Play with sound ») : un léger bruit à chaque pied qui se pose, sourd en vue corps,
// métallique en vues squelette et robot ; chaque pied s'entend depuis l'endroit où il se pose, par
// rapport à la caméra (son spatialisé : notes avec position, spatial(), indice de hauteur par les
// échos de l'oreille, spatialEcho). Un SoundShader WGSL le
// synthétise à partir des instants et des points de pose calculés par la marche JavaScript.
const mobile = capabilities()?.mobile === true;
const VIEW = "corps"; // vue de départ : "corps", "squelette" ou "robot" (liste Vue ou touche V ensuite)
const MODE = "raster"; // moteur des vues animées : "raster" ou "pathtracing" (le robot est en path tracing)
const ROBOT_SAMPLES = 256; // échantillons par pixel de l'image du robot au démarrage (débruitée)
const SEED = null; // null : nouveau parcours à chaque exécution ; un entier le reproduit
const STILL = 6; // secondes : instant de l'image fixe
const TC = 24; // codes temporels par seconde
const RATE = 60; // pas par seconde de la Simulation : la pose affichée est celle de floor(t × RATE)
const N_POINTS = 12; // points de passage du parcours aléatoire (ils occupent inputs[0..23])
const MAX_WALK = 16; // points du chemin de marche, cliqués en mode Recherche (inputs[24..55])
const N_OBSTACLES = 10;
const TRACK_SAMPLES = 512;
const SPEED = 0.42; // vitesse moyenne (unités/s) ; l'allure varie de ±60 % au fil du temps
const STRIDE = 0.3; // distance parcourue par le corps pendant un cycle de pas
const DUTY = 0.6; // part du cycle où le pied est posé
const FOOT_R = 0.006;
// Pattes k = 0..3 d'avant en arrière : angles depuis le cap (rad) et longueur relative.
const LEG_ANGLE = [0.62, 1.22, 1.92, 2.55];
const HIP_ANGLE = [0.7, 1.25, 1.8, 2.35];
const LEG_SCALE = [1.15, 1.0, 0.95, 1.08];
const CAM_ANGLE = 2.3; // caméra de poursuite : angle autour de l'araignée depuis son cap (rad)
// caméra de poursuite [distance, plongée (rad), champ (°)] : animation, puis robot (plus serrée)
const CAM_WALK = [2.3, 0.5, 40];
const CAM_ROBOT = [1.9, 0.38, 34];

// --- Ciel et soleil, partagés par le raster (shade/sky), la DomeLight et la DistantLight ------------
const SUN = [0.5, 0.62, 0.6].map((v, _, a) => v / Math.hypot(...a));
const SUN_COLOR = [1, 0.93, 0.82];
const SUN_INTENSITY = 2.2;
const HORIZON = [0.44, 0.48, 0.53];
const ZENITH = [0.14, 0.25, 0.5];
const UNDER = [0.2, 0.17, 0.14];
const GLOW = [0.4, 0.33, 0.24];
const wgslVec = v => `vec3f(${v.map(c => c.toFixed(5)).join(", ")})`;

// Yeux : points de la surface du céphalothorax (ellipsoïde centré en z = 0,07, rayons 0,1 × 0,06 ×
// 0,125) dans quatre directions, symétrisés en x ; w = rayon de l'œil.
const EYE_SPEC = [[0.28, 0.5, 0.82, 0.017], [0.62, 0.35, 0.7, 0.012], [0.25, 0.8, 0.55, 0.011], [0.62, 0.62, 0.48, 0.01]];
const eyeWgsl = EYE_SPEC.map(([ex, ey, ez, er]) => {
  eyeNorm = Math.hypot(ex, ey, ez);
  eyeDir = [ex / eyeNorm, ey / eyeNorm, ez / eyeNorm];
  eyeReach = 1 / Math.hypot(eyeDir[0] / 0.1, eyeDir[1] / 0.06, eyeDir[2] / 0.125) - 0.4 * er;
  return `vec4f(${[eyeDir[0] * eyeReach, eyeDir[1] * eyeReach, 0.07 + eyeDir[2] * eyeReach, er].map(c => c.toFixed(5)).join(", ")})`;
}).join(", ");

// --- Code commun : chemin (buffer 0), obstacles (buffer 1) et réglages (inputs) ---------------------
// inputs : parcours aléatoire (x, z) × N_POINTS à partir de 0 (il porte les obstacles) ; chemin de
// marche (x, z) × MAX_WALK à partir de 24, inputs[56] son nombre de points ; inputs[57] distance
// parcourue imposée (mode Recherche, -1 : selon le temps) ; inputs[58] mode Recherche ; inputs[61]
// graine des obstacles, inputs[62] instant du départ (s), inputs[63] vue (0 corps, 1 squelette, 2 robot).
const wgslFloats = v => `array<f32, ${v.length}>(${v.map(c => c.toFixed(5)).join(", ")})`;
const common = /* wgsl */ `
const NPTS: i32 = ${N_POINTS};
const MAX_WALK: i32 = ${MAX_WALK};
const SUB: i32 = 16;
const TRACK_N: i32 = ${TRACK_SAMPLES};
const NOBS: i32 = ${N_OBSTACLES};
const SPEED: f32 = ${SPEED};
const STRIDE: f32 = ${STRIDE};
const DUTY: f32 = ${DUTY};
const FOOT_R: f32 = ${FOOT_R};
const PI: f32 = 3.14159265;
const UP = vec3f(0.0, 1.0, 0.0);
// Lignes du buffer 0 : chemin de marche et parcours des obstacles.
const WALK: i32 = 0;
const COURSE: i32 = 1;

fn walkCount() -> i32 { return clamp(i32(gridInput(14u).x), 2, MAX_WALK); }
fn walkOverride() -> f32 { return gridInput(14u).y; }
fn searchMode() -> bool { return gridInput(14u).z > 0.5; }
fn obstacleSeed() -> u32 { return u32(gridInput(15u).y); }
fn startTime() -> f32 { return gridInput(15u).z; }
fn skeletonMode() -> bool { let m = gridInput(15u).w; return m > 0.5 && m < 1.5; }
fn robotMode() -> bool { return gridInput(15u).w > 1.5; }
fn pointCount(row: i32) -> i32 { return select(NPTS, walkCount(), row == WALK); }
// Point de passage i (borné aux extrémités) : inputs[2i] du parcours, inputs[24 + 2i] du chemin.
fn ctrl(row: i32, i: i32) -> vec2f {
  let pair = clamp(i, 0, pointCount(row) - 1) + select(0, 12, row == WALK);
  let v = gridInput(u32(pair / 2));
  return select(v.xy, v.zw, (pair & 1) == 1);
}
// Distance parcourue t secondes après le départ : l'allure ralentit et accélère (SPEED × (1 ± 0,6)).
fn travelled(t: f32) -> f32 { return SPEED * (t + 0.6 * sin(0.9 * t) / 0.9); }
fn trackLength(row: i32) -> f32 { return max(gridLoad(0u, vec2i(0, row)).z, 1e-3); }
fn trackEnd() -> f32 { return max(trackLength(WALK) - 0.05, 0.0); }
fn trackSample(row: i32, i: i32) -> vec2f { return gridLoad(0u, vec2i(clamp(i, 0, TRACK_N - 1), row)).xy; }
fn trackAt(row: i32, s: f32) -> vec2f {
  let u = clamp(s / trackLength(row), 0.0, 1.0) * f32(TRACK_N - 1);
  let i = i32(floor(u));
  return mix(trackSample(row, i), trackSample(row, i + 1), u - floor(u));
}
// Repère horizontal du chemin à la distance s : origine au sol, cap f, droite r.
struct Frame { o: vec3f, f: vec3f, r: vec3f };
fn frameAt(row: i32, s: f32) -> Frame {
  let c = trackAt(row, s);
  let d = trackAt(row, s + 0.12) - trackAt(row, s - 0.12);
  let f = normalize(vec3f(d.x, 0.0, d.y) + vec3f(0.0, 0.0, 1e-6));
  return Frame(vec3f(c.x, 0.0, c.y), f, vec3f(-f.z, 0.0, f.x));
}
fn toWorld(F: Frame, v: vec3f) -> vec3f { return F.o + F.r * v.x + UP * v.y + F.f * v.z; }

// Obstacle i : ligne 0 (centre x, z, type 1 rocher / 2 tronc, angle), ligne 1 (rocher : demi-axes
// x, z et hauteur ; tronc : demi-longueur et rayon). xz -> repère de l'obstacle.
fn obstacleLocal(o: vec4f, xz: vec2f) -> vec2f {
  let d = xz - o.xy;
  let ca = cos(o.w);
  let sa = sin(o.w);
  return vec2f(ca * d.x + sa * d.y, -sa * d.x + ca * d.y);
}
// Hauteur du relief (dessus des obstacles, 0 ailleurs) : là où se posent les pieds.
fn obstacleHeight(xz: vec2f) -> f32 {
  var h = 0.0;
  for (var i = 0; i < NOBS; i++) {
    let o = gridLoad(1u, vec2i(i, 0));
    let g = gridLoad(1u, vec2i(i, 1));
    let l = obstacleLocal(o, xz);
    if (o.z < 1.5) {
      let e = l / max(g.xy, vec2f(1e-3));
      let e2 = dot(e, e);
      if (e2 < 1.0) { h = max(h, g.z * sqrt(1.0 - e2)); }
    } else if (abs(l.x) <= g.x && abs(l.y) < g.y) {
      h = max(h, g.y + sqrt(g.y * g.y - l.y * l.y));
    }
  }
  return h;
}
`;

// --- Simulation : chemin rééchantillonné, obstacles, puis marche et IK ------------------------------
const simulationCode = /* wgsl */ `
fn catmullRom(row: i32, i: i32, u: f32) -> vec2f {
  let p0 = ctrl(row, i - 1); let p1 = ctrl(row, i); let p2 = ctrl(row, i + 1); let p3 = ctrl(row, i + 2);
  return 0.5 * (2.0 * p1 + (p2 - p0) * u + (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * u * u
    + (3.0 * p1 - p0 - 3.0 * p2 + p3) * u * u * u);
}
fn densePoint(row: i32, i: i32) -> vec2f { return catmullRom(row, i / SUB, f32(i % SUB) / f32(SUB)); }

// Buffer 0 (TRACK_N × 2) : ligne 0 chemin de marche, ligne 1 parcours des obstacles ; point à
// l'abscisse curviligne x / (TRACK_N - 1) × longueur, z = longueur totale.
fn track(pos: vec2f, frame: u32, time: f32) -> vec4f {
  let row = i32(pos.y);
  let dense = (pointCount(row) - 1) * SUB;
  var total = 0.0;
  var prev = densePoint(row, 0);
  for (var i = 1; i <= dense; i++) {
    let q = densePoint(row, i);
    total += distance(prev, q);
    prev = q;
  }
  let want = floor(pos.x) / f32(TRACK_N - 1) * total;
  var acc = 0.0;
  prev = densePoint(row, 0);
  var hit = prev;
  for (var i = 1; i <= dense; i++) {
    let q = densePoint(row, i);
    let l = distance(prev, q);
    if (acc + l >= want) { hit = mix(prev, q, clamp((want - acc) / max(l, 1e-6), 0.0, 1.0)); break; }
    acc += l;
    prev = q;
  }
  return vec4f(hit, total, 0.0);
}

// Hachage entier (PCG) : même résultat sur GPU et en JavaScript (hash01Js).
fn hashU(x: u32) -> u32 {
  var h = x * 747796405u + 2891336453u;
  h = ((h >> ((h >> 28u) + 4u)) ^ h) * 277803737u;
  return (h >> 22u) ^ h;
}
fn hash01(k: u32) -> f32 { return f32(hashU(k) >> 8u) / 16777216.0; }
// Buffer 1 (NOBS × 2) : obstacles répartis sur le parcours aléatoire, départ et arrivée dégagés.
fn obstacles(pos: vec2f, frame: u32, time: f32) -> vec4f {
  let i = i32(pos.x);
  let key = obstacleSeed() * 131u + u32(i) * 16u;
  let L = trackLength(COURSE);
  let s = 1.0 + (L - 2.2) * (f32(i) + 0.5 + 0.6 * (hash01(key) - 0.5)) / f32(NOBS);
  let F = frameAt(COURSE, s);
  let isLog = hash01(key + 1u) < 0.45;
  let shift = F.r.xz * (hash01(key + 2u) - 0.5) * select(0.5, 0.3, isLog);
  if (isLog) {
    // tronc en travers du chemin, à ±0,5 rad de la perpendiculaire
    let a = atan2(F.r.z, F.r.x) + (hash01(key + 3u) - 0.5);
    if (pos.y < 1.0) { return vec4f(trackAt(COURSE, s) + shift, 2.0, a); }
    return vec4f(0.55 + 0.4 * hash01(key + 4u), 0.075 + 0.075 * hash01(key + 5u), 0.0, 0.0);
  }
  if (pos.y < 1.0) { return vec4f(trackAt(COURSE, s) + shift, 1.0, PI * hash01(key + 3u)); }
  return vec4f(0.22 + 0.18 * hash01(key + 4u), 0.2 + 0.16 * hash01(key + 5u), 0.15 + 0.15 * hash01(key + 6u), 0.0);
}

const LEG_ANGLE = ${wgslFloats(LEG_ANGLE)};
const HIP_ANGLE = ${wgslFloats(HIP_ANGLE)};
const LEG_SCALE = ${wgslFloats(LEG_SCALE)};

fn bodyBob(s: f32) -> f32 { return 0.008 * cos(4.0 * PI * s / STRIDE); }
// Hanche sur le bord du céphalothorax, dans le repère du corps (x à droite, y en haut, z en avant).
fn hipLocal(k: i32, side: f32) -> vec3f {
  let a = HIP_ANGLE[k];
  return vec3f(side * 0.085 * sin(a), 0.005, 0.07 + 0.105 * cos(a));
}
// Pied au repos, dans le repère du chemin : à 0,46 × longueur de la hanche.
fn footRest(k: i32, side: f32) -> vec3f {
  let a = LEG_ANGLE[k];
  let reach = 0.46 * LEG_SCALE[k];
  let hip = hipLocal(k, side);
  return vec3f(hip.x + side * reach * sin(a), 0.0, hip.z + reach * cos(a));
}
// Tétrapode alterné : L1, R2, L3, R4 en phase, les quatre autres en opposition.
fn phaseOffset(k: i32, side: f32) -> f32 {
  return 0.5 * f32((k + select(0, 1, side > 0.0)) % 2) + 0.08 * f32(k);
}
// Appui n de la patte : le pied se pose sur le relief, là où le corps sera au milieu de cet appui
// (au bout du chemin, tous les appuis reviennent à la pose de repos).
fn plant(k: i32, side: f32, offset: f32, n: f32) -> vec3f {
  let p = toWorld(frameAt(WALK, clamp((n + 0.5 * DUTY - offset) * STRIDE, 0.0, trackEnd())), footRest(k, side));
  return vec3f(p.x, obstacleHeight(p.xz) + FOOT_R, p.z);
}
// Relief sous le corps, moyenné sur ±0,39 le long du chemin : (hauteur, pente avant-arrière).
fn groundUnder(s: f32) -> vec2f {
  var sum = 0.0;
  var front = 0.0;
  var back = 0.0;
  var centre = 0.0;
  for (var k = -3; k <= 3; k++) {
    let h = obstacleHeight(trackAt(WALK, s + 0.13 * f32(k)));
    sum += h;
    if (k > 0) { front += h; }
    if (k < 0) { back += h; }
    if (k == 0) { centre = h; }
  }
  return vec2f(max(sum / 7.0, 0.85 * centre), (front - back) / 3.0 / 0.52);
}
// IK à deux segments : genou à l1 de la hanche et l2 de la cheville, plié du côté de pole.
fn solveKnee(hip: vec3f, ankle: vec3f, l1: f32, l2: f32, pole: vec3f) -> vec3f {
  let v = ankle - hip;
  let dir = normalize(v);
  let d = clamp(length(v), abs(l1 - l2) + 1e-3, l1 + l2 - 1e-3);
  let ca = clamp((l1 * l1 + d * d - l2 * l2) / (2.0 * l1 * d), -1.0, 1.0);
  let bend = normalize(pole - dot(pole, dir) * dir);
  return hip + l1 * (ca * dir + sqrt(1.0 - ca * ca) * bend);
}

// Buffer 2 (8 × 5) : colonne = patte (0..3 gauche, 4..7 droite) ; lignes 0 hanche, 1 genou,
// 2 cheville, 3 pied (w = levée) ; ligne 4 : centre du corps (w = distance parcourue), avant
// (incliné par la pente), droite.
fn pose(pos: vec2f, frame: u32, time: f32) -> vec4f {
  let cell = vec2i(pos);
  // le cycle de marche continue après l'arrêt (raw) : les pattes en l'air finissent leur pas ;
  // en mode Recherche, le script impose la distance parcourue
  let raw = select(travelled(max(time - startTime(), 0.0)), walkOverride(), walkOverride() >= 0.0);
  let s = min(raw, trackEnd());
  let F = frameAt(WALK, s);
  let ground = groundUnder(s);
  let fwd = normalize(F.f + UP * clamp(ground.y, -0.8, 0.8));
  let up = cross(F.r, fwd);
  let centre = F.o + UP * (0.2 + bodyBob(s) + ground.x);
  if (cell.y == 4) {
    if (cell.x == 0) { return vec4f(centre, s); }
    if (cell.x == 1) { return vec4f(fwd, 0.0); }
    return vec4f(F.r, 0.0);
  }
  let k = cell.x % 4;
  let side = select(-1.0, 1.0, cell.x >= 4);
  let scale = LEG_SCALE[k];
  let offset = phaseOffset(k, side);
  let c = raw / STRIDE + offset;
  let n = floor(c);
  let phase = c - n;
  var foot = plant(k, side, offset, n);
  var lift = 0.0;
  if (phase >= DUTY) {
    // vol : du dernier appui au suivant, en arc au-dessus du relief (sans levée sur place)
    let u = (phase - DUTY) / (1.0 - DUTY);
    let nextFoot = plant(k, side, offset, n + 1.0);
    lift = sin(PI * u) * smoothstep(0.0, 0.03, distance(foot.xz, nextFoot.xz));
    var m = mix(foot, nextFoot, u * u * (3.0 - 2.0 * u));
    m.y = max(m.y, obstacleHeight(m.xz) + FOOT_R);
    foot = m + UP * 0.085 * scale * lift;
  }
  let hl = hipLocal(k, side);
  let hip = centre + F.r * hl.x + up * hl.y + fwd * hl.z;
  let outward = normalize(vec3f(foot.x - hip.x, 0.0, foot.z - hip.z) + vec3f(1e-6, 0.0, 0.0));
  let ankle = foot + UP * 0.1 * scale - outward * 0.045 * scale;
  let knee = solveKnee(hip, ankle, 0.3 * scale, 0.33 * scale, normalize(up + 0.35 * outward));
  if (cell.y == 0) { return vec4f(hip, 0.0); }
  if (cell.y == 1) { return vec4f(knee, 0.0); }
  if (cell.y == 2) { return vec4f(ankle, 0.0); }
  return vec4f(foot, lift);
}
`;

// --- ImplicitSurface : araignée et sol ----------------------------------------------------------
const surfaceCode = /* wgsl */ `${common}
const SUN = ${wgslVec(SUN)};
const SUN_RAD = ${wgslVec(SUN_COLOR.map(c => c * SUN_INTENSITY / Math.PI))};
const HORIZON = ${wgslVec(HORIZON)};
const ZENITH = ${wgslVec(ZENITH)};
const UNDER = ${wgslVec(UNDER)};
const GLOW = ${wgslVec(GLOW)};
const EYES = array<vec4f, 4>(${eyeWgsl});

fn smin(a: f32, b: f32, k: f32) -> f32 { let h = max(k - abs(a - b), 0.0); return min(a, b) - h * h * 0.25 / k; }
fn ellipsoid(p: vec3f, r: vec3f) -> f32 { let k0 = length(p / r); let k1 = length(p / (r * r)); return k0 * (k0 - 1.0) / max(k1, 1e-6); }
// Segment effilé de a (rayon ra) à b (rayon rb) : (distance, position le long du segment).
fn stick(p: vec3f, a: vec3f, b: vec3f, ra: f32, rb: f32) -> vec2f {
  let pa = p - a; let ba = b - a;
  let h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-8), 0.0, 1.0);
  return vec2f(length(pa - ba * h) - mix(ra, rb, h), h);
}
fn joint(leg: i32, row: i32) -> vec3f { return gridLoad(2u, vec2i(leg, row)).xyz; }
// Repère du corps : centre, avant f (incliné par la pente), droite r, haut u ; s = distance parcourue.
struct Body { c: vec3f, f: vec3f, r: vec3f, u: vec3f, s: f32 };
fn body() -> Body {
  let b0 = gridLoad(2u, vec2i(0, 4));
  let f = gridLoad(2u, vec2i(1, 4)).xyz;
  let r = gridLoad(2u, vec2i(2, 4)).xyz;
  return Body(b0.xyz, f, r, cross(r, f), b0.w);
}
fn bodyLocal(B: Body, p: vec3f) -> vec3f { let w = p - B.c; return vec3f(dot(w, B.r), dot(w, B.u), dot(w, B.f)); }

// Os octaédrique de Blender, de la tête a à la queue b : section carrée, la plus large (0,1 × la
// longueur) à 10 % de la longueur. Champ non exact, réduit pour rester sous la vraie distance.
fn bone(p: vec3f, a: vec3f, b: vec3f) -> f32 {
  let ab = b - a;
  let L = max(length(ab), 1e-4);
  let u = ab / L;
  var e1 = cross(u, UP);
  if (dot(e1, e1) < 1e-4) { e1 = cross(u, vec3f(1.0, 0.0, 0.0)); }
  e1 = normalize(e1);
  let e2 = cross(e1, u);
  let w = p - a;
  let h = dot(w, u);
  let widest = 0.1 * L;
  let width = max(select(widest * (L - h) / (0.9 * L), widest * h / (0.1 * L), h < 0.1 * L), 0.0);
  return 0.6 * max(max(abs(dot(w, e1)), abs(dot(w, e2))) - width, max(-h, h - L));
}
// Armature : os du corps (de l'arrière de l'abdomen à l'avant du céphalothorax), os du centre à
// chaque hanche, puis fémur, tibia et tarse ; rotules aux têtes et queues des os.
// y : 6 os, 7 articulations.
fn skeleton(p: vec3f, B: Body) -> vec3f {
  let back = B.c - B.f * 0.38;
  let front = B.c + B.f * 0.2;
  var bones = bone(p, back, front);
  var joints = min(length(p - back), length(p - front)) - 0.02;
  joints = min(joints, length(p - B.c) - 0.022);
  for (var i = 0; i < 8; i++) {
    let hip = joint(i, 0);
    let knee = joint(i, 1);
    let ankle = joint(i, 2);
    let foot = joint(i, 3);
    bones = min(bones, min(bone(p, B.c, hip), bone(p, hip, knee)));
    bones = min(bones, min(bone(p, knee, ankle), bone(p, ankle, foot)));
    joints = min(joints, min(length(p - hip), length(p - knee)) - 0.016);
    joints = min(joints, min(length(p - ankle) - 0.013, length(p - foot) - 0.01));
  }
  return select(vec3f(bones, 6.0, 0.0), vec3f(joints, 7.0, 0.0), joints < bones);
}

// --- Robot : châssis, doubles tiges et charnières (y : 10 chrome, 11 acier sombre) -----------------
// Charnière d'axe a en c : axe traversant (la perle de verre l'entoure) et deux écrous.
fn hinge(p: vec3f, c: vec3f, a: vec3f, k: f32) -> f32 {
  let w = p - c;
  let along = dot(w, a);
  let radial = length(w - a * along);
  let axle = max(abs(along) - 0.046 * k, radial - 0.006 * k);
  let nut = max(abs(abs(along) - 0.04 * k) - 0.005 * k, radial - 0.013 * k);
  return min(axle, nut) - 0.001;
}
// Deux tiges parallèles de a à b, de part et d'autre du plan de la patte (normale n) : le point
// est replié du côté positif pour ne mesurer qu'une tige.
fn struts(p: vec3f, a: vec3f, b: vec3f, n: vec3f, gap: f32, r: f32) -> f32 {
  let s = dot(p - a, n);
  return stick(p + n * (abs(s) - s), a + n * gap, b + n * gap, r, r).x;
}
fn robot(p: vec3f, B: Body) -> vec3f {
  let q = bodyLocal(B, p);
  // moyeu aplati, dôme et anneau des hanches
  let h = q - vec3f(0.0, 0.0, 0.07);
  let disc = vec2f(length(h.xz) - 0.095, abs(h.y) - 0.02);
  var chrome = min(max(disc.x, disc.y), 0.0) + length(max(disc, vec2f(0.0))) - 0.008;
  chrome = min(chrome, length(vec2f(length(h.xz) - 0.112, h.y)) - 0.011);
  var steel = ellipsoid(h - vec3f(0.0, 0.025, 0.0), vec3f(0.07, 0.045, 0.08));
  // col et abdomen cannelé
  chrome = min(chrome, stick(q, vec3f(0.0, 0.01, -0.02), vec3f(0.0, 0.03, -0.09), 0.022, 0.026).x);
  let a = q - vec3f(0.0, 0.045, -0.23);
  let shell = ellipsoid(a, vec3f(0.115, 0.09, 0.165));
  let groove = max(abs(fract(a.z * 12.0) - 0.5) / 12.0 - 0.005, -(shell + 0.006));
  chrome = min(chrome, max(shell, -groove));
  steel = min(steel, max(shell + 0.004, abs(fract(a.z * 12.0) - 0.5) / 12.0 - 0.006));
  for (var i = 0; i < 8; i++) {
    let hip = joint(i, 0);
    let knee = joint(i, 1);
    let ankle = joint(i, 2);
    let foot = joint(i, 3);
    let out2 = normalize(foot.xz - hip.xz + vec2f(1e-6, 0.0));
    let n = vec3f(-out2.y, 0.0, out2.x);
    chrome = min(chrome, struts(p, hip, knee, n, 0.02, 0.0075));
    chrome = min(chrome, struts(p, knee, ankle, n, 0.017, 0.0065));
    chrome = min(chrome, stick(p, ankle, foot, 0.009, 0.0015).x);
    chrome = min(chrome, stick(p, B.c, hip, 0.01, 0.008).x);
    steel = min(steel, min(hinge(p, hip, n, 0.9), min(hinge(p, knee, n, 1.0), hinge(p, ankle, n, 0.8))));
  }
  return select(vec3f(chrome, 10.0, 0.0), vec3f(steel, 11.0, 0.0), steel < chrome);
}

// x : distance ; y : 1 céphalothorax, 2 abdomen, 3 pattes, 4 yeux, 5 chélicères et pédipalpes,
// 6 os, 7 articulations, -1 borne loin de l'araignée ; z (pattes) : segment (0 fémur, 1 tibia,
// 2 tarse) + position le long.
fn spider(p: vec3f) -> vec3f {
  let B = body();
  let bound = length(p - B.c) - 0.95;
  if (bound > 0.1) { return vec3f(bound, -1.0, 0.0); }
  if (skeletonMode()) { return skeleton(p, B); }
  if (robotMode()) { return robot(p, B); }
  let q = bodyLocal(B, p);
  let sway = sin(2.0 * PI * B.s / STRIDE);
  let ceph = ellipsoid(q - vec3f(0.0, 0.0, 0.07), vec3f(0.1, 0.06, 0.125));
  let abd = ellipsoid(q - vec3f(0.0, 0.05 + 0.006 * sway, -0.21), vec3f(0.13, 0.11, 0.18));
  var res = vec3f(smin(ceph, abd, 0.03), select(1.0, 2.0, abd < ceph), 0.0);
  let e = vec3f(abs(q.x), q.y, q.z);
  var eye = 1e3;
  for (var i = 0; i < 4; i++) { eye = min(eye, length(e - EYES[i].xyz) - EYES[i].w); }
  if (eye < res.x) { res = vec3f(eye, 4.0, 0.0); }
  let palpKnee = vec3f(0.075, 0.01 + 0.012 * sway, 0.25);
  var mouth = ellipsoid(e - vec3f(0.03, -0.03, 0.17), vec3f(0.026, 0.042, 0.03));
  mouth = min(mouth, stick(e, vec3f(0.045, -0.015, 0.16), palpKnee, 0.014, 0.012).x);
  mouth = min(mouth, stick(e, palpKnee, vec3f(0.085, -0.09, 0.3), 0.012, 0.009).x);
  if (mouth < res.x) { res = vec3f(mouth, 5.0, 0.0); }
  var legs = vec3f(1e3, 3.0, 0.0);
  for (var i = 0; i < 8; i++) {
    let hip = joint(i, 0);
    let knee = joint(i, 1);
    let ankle = joint(i, 2);
    let femur = stick(p, hip, knee, 0.022, 0.016);
    let tibia = stick(p, knee, ankle, 0.016, 0.011);
    let tarsus = stick(p, ankle, joint(i, 3), 0.01, FOOT_R);
    if (femur.x < legs.x) { legs = vec3f(femur.x, 3.0, femur.y); }
    if (tibia.x < legs.x) { legs = vec3f(tibia.x, 3.0, 1.0 + tibia.y); }
    if (tarsus.x < legs.x) { legs = vec3f(tarsus.x, 3.0, 2.0 + min(tarsus.y, 0.999)); }
  }
  let blended = smin(res.x, legs.x, 0.012);
  if (legs.x < res.x) { res = legs; }
  return vec3f(blended, res.yz);
}
// Obstacles : (distance, 8 rocher / 9 tronc, indice + 0,5 sur la tranche d'un tronc). Les rochers
// sont des demi-ellipsoïdes posés au sol, les troncs des cylindres couchés : leurs dessus sont
// exactement le relief obstacleHeight() où se posent les pieds.
fn obstacleField(p: vec3f) -> vec3f {
  var res = vec3f(1e3, 8.0, 0.0);
  for (var i = 0; i < NOBS; i++) {
    let o = gridLoad(1u, vec2i(i, 0));
    let g = gridLoad(1u, vec2i(i, 1));
    let l = obstacleLocal(o, p.xz);
    if (o.z < 1.5) {
      let d = ellipsoid(vec3f(l.x, p.y, l.y), max(vec3f(g.x, g.z, g.y), vec3f(1e-3)));
      if (d < res.x) { res = vec3f(d, 8.0, f32(i)); }
    } else {
      let q = vec2f(abs(l.x) - g.x, length(vec2f(p.y - g.y, l.y)) - g.y);
      let d = min(max(q.x, q.y), 0.0) + length(max(q, vec2f(0.0))) - 0.004;
      if (d < res.x) { res = vec3f(d, 9.0, f32(i) + select(0.0, 0.5, q.x > q.y)); }
    }
  }
  return res;
}
// Scène complète : y = 0 pour le sol, sinon l'identifiant de l'obstacle ou de l'araignée.
fn mapAll(p: vec3f) -> vec3f {
  let ob = obstacleField(p);
  var res = vec3f(smin(p.y, ob.x, 0.03), select(0.0, ob.y, ob.x < p.y), ob.z);
  let sp = spider(p);
  if (sp.x < res.x) { res = sp; }
  return res;
}
fn mapDist(p: vec3f) -> f32 { return mapAll(p).x; }
fn sdf(p: vec3f, time: f32) -> f32 { return mapDist(p); }

// --- Couleurs et rugosités (w) ---------------------------------------------------------------------
fn hash2(q: vec2f) -> f32 { return fract(sin(dot(q, vec2f(127.1, 311.7))) * 43758.5453); }
fn vnoise(x: vec2f) -> f32 {
  let i = floor(x); let f = fract(x); let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash2(i), hash2(i + vec2f(1.0, 0.0)), u.x), mix(hash2(i + vec2f(0.0, 1.0)), hash2(i + vec2f(1.0, 1.0)), u.x), u.y);
}
fn segmentTo(p: vec2f, i: i32) -> vec2f {
  let a = trackSample(WALK, i); let ba = trackSample(WALK, i + 1) - a;
  let h = clamp(dot(p - a, ba) / max(dot(ba, ba), 1e-8), 0.0, 1.0);
  return vec2f(length(p - a - ba * h), h);
}
// Point du chemin de marche le plus proche : (distance, indice d'échantillon fractionnaire).
fn trackNearest(p: vec2f) -> vec2f {
  var best = 1e9;
  var bi = 0;
  for (var i = 0; i < TRACK_N; i += 8) {
    let d = distance(trackSample(WALK, i), p);
    if (d < best) { best = d; bi = i; }
  }
  // au-delà de l'écart entre deux échantillons testés, le chemin est trop loin pour être dessiné
  if (best > 0.05 + 8.0 * trackLength(WALK) / f32(TRACK_N - 1)) { return vec2f(best, 0.0); }
  var nd = 1e9;
  var ns = 0.0;
  for (var i = max(bi - 8, 0); i < min(bi + 8, TRACK_N - 1); i++) {
    let r = segmentTo(p, i);
    if (r.x < nd) { nd = r.x; ns = f32(i) + r.y; }
  }
  return vec2f(nd, ns);
}
// Pointillés du chemin, plus marqués devant l'araignée, estompés derrière elle.
fn trackStripe(p: vec3f, B: Body) -> f32 {
  let tr = trackNearest(p.xz);
  if (tr.x > 0.03) { return 0.0; }
  let L = trackLength(WALK);
  let ahead = tr.y / f32(TRACK_N - 1) * L - B.s;
  let dash = step(fract(ahead / 0.12), 0.55);
  let fade = select(0.15, mix(0.85, 0.3, clamp(ahead / L, 0.0, 1.0)), ahead > 0.0);
  return (1.0 - smoothstep(0.007, 0.012, tr.x)) * dash * fade;
}
// Mode Recherche : anneau orange sur chaque point cliqué (les deux premiers points partent de
// l'araignée et ne sont pas marqués).
fn clickMarks(p: vec3f) -> f32 {
  if (!searchMode()) { return 0.0; }
  var d = 1e3;
  for (var i = 2; i < walkCount(); i++) { d = min(d, distance(p.xz, ctrl(WALK, i))); }
  return max(1.0 - smoothstep(0.008, 0.013, abs(d - 0.06)), 1.0 - smoothstep(0.012, 0.018, d));
}
fn obstacleColor(p: vec3f, hit: vec3f) -> vec4f {
  let i = i32(hit.z);
  let o = gridLoad(1u, vec2i(i, 0));
  let g = gridLoad(1u, vec2i(i, 1));
  let l = obstacleLocal(o, p.xz);
  if (hit.y < 8.5) {
    // rocher : gris tacheté, lichen sur le dessus
    let n = 0.55 * vnoise(l * 9.0 + vec2f(f32(i) * 3.1, p.y * 7.0)) + 0.45 * vnoise(l * 31.0 + p.y * 23.0);
    var col = mix(vec3f(0.09, 0.085, 0.075), vec3f(0.25, 0.22, 0.19), n);
    col = mix(col, vec3f(0.22, 0.25, 0.1), smoothstep(0.62, 0.75, vnoise(l * 14.0 + 5.0)) * smoothstep(0.4, 0.9, p.y / max(g.z, 1e-3)));
    if (skeletonMode()) { col = vec3f(0.42); }
    return vec4f(col, 0.8);
  }
  let r = length(vec2f(p.y - g.y, l.y));
  if (fract(hit.z) > 0.25) {
    // tranche : cernes autour du cœur
    let rings = 0.5 + 0.5 * sin(r / max(g.y, 1e-3) * 38.0 + 2.0 * vnoise(l * 40.0));
    var col = mix(vec3f(0.55, 0.4, 0.24), vec3f(0.7, 0.55, 0.36), rings);
    col = mix(col, vec3f(0.18, 0.11, 0.06), smoothstep(0.75, 0.85, r / max(g.y, 1e-3)));
    if (skeletonMode()) { col = vec3f(0.5); }
    return vec4f(col, 0.7);
  }
  // écorce : sillons le long du tronc
  let around = atan2(l.y, p.y - g.y);
  let bark = vnoise(vec2f(l.x * 6.0, around * 5.0)) * 0.6 + 0.4 * vnoise(vec2f(l.x * 20.0, around * 14.0));
  var col = mix(vec3f(0.09, 0.06, 0.04), vec3f(0.3, 0.21, 0.13), smoothstep(0.3, 0.7, bark));
  if (skeletonMode()) { col = vec3f(0.36); }
  return vec4f(col, 0.85);
}
fn groundColor(p: vec3f, B: Body) -> vec4f {
  var col: vec3f;
  if (skeletonMode()) {
    // quadrillage de 0,25 unité, axes X rouge et Z vert
    let grid = abs(fract(p.xz * 4.0 + 0.5) - 0.5) / 4.0;
    col = mix(vec3f(0.2), vec3f(0.3), 1.0 - smoothstep(0.003, 0.006, min(grid.x, grid.y)));
    col = mix(col, vec3f(0.6, 0.15, 0.15), 1.0 - smoothstep(0.006, 0.01, abs(p.z)));
    col = mix(col, vec3f(0.3, 0.55, 0.15), 1.0 - smoothstep(0.006, 0.01, abs(p.x)));
  } else {
    let n = 0.6 * vnoise(p.xz * 2.3) + 0.4 * vnoise(p.xz * 9.0);
    col = mix(vec3f(0.27, 0.21, 0.15), vec3f(0.46, 0.38, 0.28), n);
    let g = p.xz * 7.0;
    let cell = floor(g);
    let pebble = fract(g) - 0.5 - 0.5 * (vec2f(hash2(cell), hash2(cell + 5.7)) - 0.5);
    if (length(pebble) < 0.16 * hash2(cell + 2.3)) { col *= vec3f(0.72, 0.7, 0.68); }
  }
  col = mix(col, vec3f(0.95, 0.88, 0.62), trackStripe(p, B));
  col = mix(col, vec3f(1.0, 0.45, 0.08), clickMarks(p));
  return vec4f(col, 0.9);
}
fn spiderColor(p: vec3f, B: Body, sp: vec3f) -> vec4f {
  let q = bodyLocal(B, p);
  // robot : w > 1 désigne un métal de rugosité w - 1
  if (sp.y > 10.5) { return vec4f(0.3, 0.31, 0.34, 1.28); }
  if (sp.y > 9.5) { return vec4f(0.96, 0.96, 0.97, 1.04); }
  if (sp.y > 6.5) { return vec4f(0.95, 0.62, 0.18, 0.35); }
  if (sp.y > 5.5) { return vec4f(0.86, 0.83, 0.76, 0.45); }
  let fuzz = 0.9 + 0.2 * hash2(floor(p.xz * 300.0) + floor(p.y * 300.0));
  if (sp.y < 1.5) {
    // céphalothorax : bandes claires sur les bords et au milieu
    let x = abs(q.x);
    var col = mix(vec3f(0.1, 0.065, 0.045), vec3f(0.45, 0.32, 0.18), smoothstep(0.06, 0.075, x));
    col = mix(col, vec3f(0.4, 0.28, 0.16), 1.0 - smoothstep(0.012, 0.02, x));
    return vec4f(col * fuzz, 0.55);
  }
  if (sp.y < 2.5) {
    // abdomen : folium en chevrons sur le dos, deux rangées de points clairs
    let a = q - vec3f(0.0, 0.05, -0.21);
    let x = abs(a.x);
    var col = vec3f(0.14, 0.095, 0.06);
    let folium = 1.0 - smoothstep(0.0, 0.01, x - (0.065 - 0.2 * max(-a.z, 0.0)));
    let chevron = step(0.5, fract(a.z * 16.0 + x * 22.0));
    col = mix(col, vec3f(0.5, 0.37, 0.22), folium * chevron * step(0.03, a.y));
    let spot = vec2f(x - 0.075, fract(a.z * 10.0 + 0.5) - 0.5);
    if (a.y > 0.0 && a.z < 0.1 && length(spot) < 0.18) { col = vec3f(0.62, 0.55, 0.42); }
    return vec4f(col * fuzz, 0.5);
  }
  if (sp.y < 3.5) {
    // pattes : anneaux sombres aux articulations et au milieu du tibia, tarses sombres
    let seg = floor(sp.z);
    let h = fract(sp.z);
    var col = select(vec3f(0.34, 0.23, 0.14), vec3f(0.12, 0.08, 0.05), seg > 1.5);
    let ring = min(step(0.82, h) + step(abs(h - 0.45), 0.06) * step(0.5, seg), 1.0);
    col = mix(col, vec3f(0.06, 0.04, 0.03), ring * step(seg, 1.5));
    return vec4f(col * fuzz, 0.6);
  }
  if (sp.y < 4.5) { return vec4f(0.01, 0.01, 0.012, 0.06); }
  return vec4f(0.18, 0.07, 0.035, 0.45);
}
fn surfaceColor(p: vec3f) -> vec4f {
  let B = body();
  let hit = mapAll(p);
  if (hit.y < 0.5) { return groundColor(p, B); }
  if (hit.y > 7.5 && hit.y < 9.5) { return obstacleColor(p, hit); }
  return spiderColor(p, B, hit);
}
fn attributes(p: vec3f, time: f32) -> vec4f { return surfaceColor(p); }

// --- Raster : soleil, ombres douces, occlusion et ciel (le path tracer éclaire physiquement) --------
fn skyColor(rd: vec3f) -> vec3f {
  var col = mix(HORIZON, ZENITH, sqrt(clamp(rd.y, 0.0, 1.0)));
  col = mix(col, UNDER, 1.0 - smoothstep(-0.15, 0.0, rd.y));
  return col + GLOW * pow(max(dot(rd, SUN), 0.0), 48.0);
}
fn softShadow(ro: vec3f, rd: vec3f) -> f32 {
  var res = 1.0;
  var t = 0.01;
  for (var i = 0; i < 48; i++) {
    let q = ro + rd * t;
    let sp = spider(q);
    let h = min(sp.x, obstacleField(q).x);
    // loin de l'araignée (y = -1), sp.x n'est qu'une borne : elle n'assombrit pas la pénombre
    if (sp.y > -0.5 || h < sp.x) { res = min(res, 12.0 * h / t); }
    t += clamp(h, 0.006, 0.25);
    if (res < 0.003 || t > 3.0) { break; }
  }
  return clamp(res, 0.0, 1.0);
}
fn occlusion(p: vec3f, n: vec3f) -> f32 {
  var occ = 0.0;
  var sca = 1.0;
  for (var i = 0; i < 5; i++) {
    let h = 0.012 + 0.11 * f32(i) / 4.0;
    occ += (h - mapDist(p + n * h)) * sca;
    sca *= 0.8;
  }
  return clamp(1.0 - 2.5 * occ, 0.0, 1.0);
}
fn sky(rd: vec3f, time: f32, uv: vec2f) -> vec3f { return skyColor(rd); }
fn shade(p: vec3f, n: vec3f, rd: vec3f, t: f32, time: f32, uv: vec2f) -> vec3f {
  let m = surfaceColor(p);
  let rough = select(m.w, m.w - 1.0, m.w > 1.0);
  let sha = softShadow(p + n * 0.004, SUN);
  let occ = occlusion(p, n);
  let ndl = max(dot(n, SUN), 0.0);
  let ndv = max(dot(n, -rd), 0.05);
  let hv = normalize(SUN - rd);
  let ndh = max(dot(n, hv), 0.0);
  let a2 = max(rough * rough * rough * rough, 0.0005);
  let dd = ndh * ndh * (a2 - 1.0) + 1.0;
  let fresnel = 0.04 + 0.96 * pow(1.0 - max(dot(hv, -rd), 0.0), 5.0);
  let spec = a2 / (PI * dd * dd) * fresnel * ndl / (4.0 * max(ndl, ndv));
  let ambient = mix(vec3f(0.13, 0.11, 0.09), 0.45 * HORIZON + 0.55 * ZENITH, 0.5 + 0.5 * n.y);
  var col = m.xyz * (SUN_RAD * ndl * sha + ambient * occ) + SUN_RAD * spec * sha;
  col += skyColor(reflect(rd, n)) * (0.04 + 0.96 * pow(1.0 - ndv, 5.0)) * occ * (1.0 - rough);
  // brume : le sol lointain se fond dans l'horizon avant le bord de la boîte de marche
  let haze = 1.0 - exp(-pow(length((p - cameraEye()).xz) / 20.0, 4.0));
  return mix(col, skyColor(normalize(vec3f(rd.x, 0.01, rd.z))), haze);
}
`;

// --- Parcours aléatoire et chemin de marche (mêmes courbes qu'en WGSL) ----------------------------
// Les variables locales sont déclarées sans valeur (`let a, b;`) : le moteur de script garde alors
// leur portée, alors qu'une déclaration initialisée devient une variable du script.
// Marche aléatoire : pas de 1 à 1,6 ; virages doux, et un lacet serré (±1 à 1,6 rad) sur trois.
const makeTrajectory = seedValue => {
  let rand, heading, points, turn, step, last, mean;
  rngState = seedValue;
  rand = () => {
    rngState += 1;
    rngValue = Math.sin(rngState * 12.9898 + 4.1414) * 43758.5453;
    return rngValue - Math.floor(rngValue);
  };
  heading = rand() * 2 * Math.PI;
  points = [[0, 0]];
  for (let i = 1; i < N_POINTS; i++) {
    turn = rand() < 0.33 ? (rand() < 0.5 ? -1 : 1) * (1 + 0.6 * rand()) : (rand() - 0.5) * 1.1;
    heading += turn;
    step = 1 + 0.6 * rand();
    last = points[i - 1];
    points.push([last[0] + step * Math.cos(heading), last[1] + step * Math.sin(heading)]);
  }
  // centré sur l'origine
  mean = [0, 1].map(c => points.reduce((sum, pt) => sum + pt[c], 0) / N_POINTS);
  return points.map(pt => [pt[0] - mean[0], pt[1] - mean[1]]);
};
// Courbe de Catmull-Rom par les points (bornée aux extrémités), rééchantillonnée en TRACK_SAMPLES
// points à abscisse curviligne régulière, comme la passe « track » : { points, total }.
const buildTrack = pts => {
  let at, dense, seg, u, p0, p1, p2, p3, cumul, total, samples, j, want, segT;
  at = i => pts[Math.min(Math.max(i, 0), pts.length - 1)];
  dense = [];
  for (let i = 0; i <= (pts.length - 1) * 16; i++) {
    seg = Math.floor(i / 16);
    u = (i % 16) / 16;
    p0 = at(seg - 1);
    p1 = at(seg);
    p2 = at(seg + 1);
    p3 = at(seg + 2);
    dense.push([0, 1].map(c => 0.5 * (2 * p1[c] + (p2[c] - p0[c]) * u + (2 * p0[c] - 5 * p1[c] + 4 * p2[c] - p3[c]) * u * u
      + (3 * p1[c] - p0[c] - 3 * p2[c] + p3[c]) * u * u * u)));
  }
  cumul = [0];
  for (let i = 1; i < dense.length; i++) {
    cumul.push(cumul[i - 1] + Math.hypot(dense[i][0] - dense[i - 1][0], dense[i][1] - dense[i - 1][1]));
  }
  total = cumul[dense.length - 1];
  samples = [];
  j = 0;
  for (let k = 0; k < TRACK_SAMPLES; k++) {
    want = k / (TRACK_SAMPLES - 1) * total;
    while (j < dense.length - 2 && cumul[j + 1] < want) j += 1;
    segT = Math.min((want - cumul[j]) / Math.max(cumul[j + 1] - cumul[j], 1e-6), 1);
    samples.push([0, 1].map(c => dense[j][c] + (dense[j + 1][c] - dense[j][c]) * segT));
  }
  return { points: samples, total };
};
const trackAtJs = (track, s) => {
  let u, i, a, b;
  u = Math.min(Math.max(s / Math.max(track.total, 1e-3), 0), 1) * (TRACK_SAMPLES - 1);
  i = Math.min(Math.floor(u), TRACK_SAMPLES - 2);
  a = track.points[i];
  b = track.points[i + 1];
  return [a[0] + (b[0] - a[0]) * (u - i), a[1] + (b[1] - a[1]) * (u - i)];
};
// Abscisse du point de la courbe le plus proche de `point`, cherchée entre `from` et `to`.
const nearestS = (track, point, from, to) => {
  let best, bestS, s, p, d;
  best = Infinity;
  bestS = from;
  for (let k = 0; k < TRACK_SAMPLES; k++) {
    s = k / (TRACK_SAMPLES - 1) * track.total;
    if (s < from || s > to) continue;
    p = track.points[k];
    d = Math.hypot(p[0] - point[0], p[1] - point[1]);
    if (d < best) {
      best = d;
      bestS = s;
    }
  }
  return bestS;
};
// Distance parcourue sur le chemin de marche à l'instant t (s), qui continue au-delà du bout (les
// pattes finissent leur pas) : selon le temps, ou imposée par le script en mode Recherche.
const walkRaw = t => searchMode ? searchRaw : SPEED * (Math.max(t - startTime, 0) + 0.6 * Math.sin(0.9 * Math.max(t - startTime, 0)) / 0.9);
const walkEnd = () => Math.max(walkTrack.total - 0.05, 0);
// Caméra de poursuite : cap moyenné sur ±0,6 unité de chemin, pour un suivi sans à-coups.
const followCamera = t => {
  let s, at, ahead, behind, yaw, setting;
  s = Math.min(walkRaw(t), walkEnd());
  at = trackAtJs(walkTrack, s);
  ahead = trackAtJs(walkTrack, s + 0.6);
  behind = trackAtJs(walkTrack, s - 0.6);
  yaw = Math.atan2(ahead[0] - behind[0], ahead[1] - behind[1]) + CAM_ANGLE;
  setting = robotView ? CAM_ROBOT : CAM_WALK;
  return {
    eye: [at[0] + setting[0] * Math.cos(setting[1]) * Math.sin(yaw), 0.2 + setting[0] * Math.sin(setting[1]),
      at[1] + setting[0] * Math.cos(setting[1]) * Math.cos(yaw)],
    target: [at[0], 0.2, at[1]],
    fov: setting[2],
    projection: "perspective",
  };
};

// inputs de la Simulation (détail dans le code commun).
const viewIndex = () => robotView ? 2 : skeletonView ? 1 : 0;
const walkerInputs = () => [...coursePoints.flat(), ...walkPoints.flat(), ...Array(2 * (MAX_WALK - walkPoints.length)).fill(0),
  walkPoints.length, searchMode ? searchRaw : -1, searchMode ? 1 : 0, 0, 0, seed, startTime, viewIndex()];

// --- Pose en JavaScript, calquée sur les passes « obstacles » et « pose » ---------------------------
const add3 = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul3 = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm3 = a => mul3(a, 1 / Math.max(Math.hypot(a[0], a[1], a[2]), 1e-12));
const hash01Js = key => {
  let h;
  h = (Math.imul(key >>> 0, 747796405) + 2891336453) >>> 0;
  h = Math.imul(((h >>> ((h >>> 28) + 4)) ^ h) >>> 0, 277803737) >>> 0;
  return (((h >>> 22) ^ h) >>> 0 >>> 8) / 16777216;
};
const frameAtJs = (track, s) => {
  let c, a, b, f;
  c = trackAtJs(track, s);
  a = trackAtJs(track, s + 0.12);
  b = trackAtJs(track, s - 0.12);
  f = norm3([a[0] - b[0], 0, a[1] - b[1] + 1e-6]);
  return { o: [c[0], 0, c[1]], f, r: [-f[2], 0, f[0]] };
};
const buildObstacles = () => {
  let i, key, s, F, isLog, shift, c;
  obstacleList = [];
  for (i = 0; i < N_OBSTACLES; i++) {
    key = seed * 131 + i * 16;
    s = 1 + (courseTrack.total - 2.2) * (i + 0.5 + 0.6 * (hash01Js(key) - 0.5)) / N_OBSTACLES;
    F = frameAtJs(courseTrack, s);
    isLog = hash01Js(key + 1) < 0.45;
    shift = (hash01Js(key + 2) - 0.5) * (isLog ? 0.3 : 0.5);
    c = trackAtJs(courseTrack, s);
    obstacleList.push({
      x: c[0] + F.r[0] * shift,
      z: c[1] + F.r[2] * shift,
      log: isLog,
      angle: isLog ? Math.atan2(F.r[2], F.r[0]) + (hash01Js(key + 3) - 0.5) : Math.PI * hash01Js(key + 3),
      g: isLog ? [0.55 + 0.4 * hash01Js(key + 4), 0.075 + 0.075 * hash01Js(key + 5), 0]
        : [0.22 + 0.18 * hash01Js(key + 4), 0.2 + 0.16 * hash01Js(key + 5), 0.15 + 0.15 * hash01Js(key + 6)],
    });
  }
};
const obstacleHeightJs = (x, z) => {
  let h, o, ca, sa, lx, lz, e2;
  h = 0;
  for (o of obstacleList) {
    ca = Math.cos(o.angle);
    sa = Math.sin(o.angle);
    lx = ca * (x - o.x) + sa * (z - o.z);
    lz = -sa * (x - o.x) + ca * (z - o.z);
    if (!o.log) {
      e2 = (lx / o.g[0]) ** 2 + (lz / o.g[1]) ** 2;
      if (e2 < 1) h = Math.max(h, o.g[2] * Math.sqrt(1 - e2));
    } else if (Math.abs(lx) <= o.g[0] && Math.abs(lz) < o.g[1]) {
      h = Math.max(h, o.g[1] + Math.sqrt(o.g[1] ** 2 - lz ** 2));
    }
  }
  return h;
};
const groundUnderJs = s => {
  let k, c, h, sum, front, back, centre;
  sum = 0;
  front = 0;
  back = 0;
  centre = 0;
  for (k = -3; k <= 3; k++) {
    c = trackAtJs(walkTrack, s + 0.13 * k);
    h = obstacleHeightJs(c[0], c[1]);
    sum += h;
    if (k > 0) front += h;
    if (k < 0) back += h;
    if (k === 0) centre = h;
  }
  return [Math.max(sum / 7, 0.85 * centre), (front - back) / 3 / 0.52];
};
const hipLocalJs = (k, side) => [side * 0.085 * Math.sin(HIP_ANGLE[k]), 0.005, 0.07 + 0.105 * Math.cos(HIP_ANGLE[k])];
const plantJs = (k, side, offset, n) => {
  let F, hip, reach, p;
  F = frameAtJs(walkTrack, Math.min(Math.max((n + 0.5 * DUTY - offset) * STRIDE, 0), walkEnd()));
  hip = hipLocalJs(k, side);
  reach = 0.46 * LEG_SCALE[k];
  p = add3(F.o, add3(mul3(F.r, hip[0] + side * reach * Math.sin(LEG_ANGLE[k])), mul3(F.f, hip[2] + reach * Math.cos(LEG_ANGLE[k]))));
  return [p[0], obstacleHeightJs(p[0], p[2]) + FOOT_R, p[2]];
};
const solveKneeJs = (hip, ankle, l1, l2, pole) => {
  let v, dir, d, ca, bend;
  v = sub3(ankle, hip);
  dir = norm3(v);
  d = Math.min(Math.max(Math.hypot(v[0], v[1], v[2]), Math.abs(l1 - l2) + 1e-3), l1 + l2 - 1e-3);
  ca = Math.min(Math.max((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1), 1);
  bend = norm3(sub3(pole, mul3(dir, dot3(pole, dir))));
  return add3(hip, mul3(add3(mul3(dir, ca), mul3(bend, Math.sqrt(1 - ca * ca))), l1));
};
// Pose à l'instant t (s) : centre, repère du corps et, par patte, hanche, genou, cheville, pied.
const poseJs = t => {
  let raw, s, F, ground, fwd, up, centre, legs, leg, k, side, scale, offset, c, n, phase;
  let foot, nextFoot, u, gap, lift, m, hl, hip, outward, ankle, knee;
  raw = walkRaw(t);
  s = Math.min(raw, walkEnd());
  F = frameAtJs(walkTrack, s);
  ground = groundUnderJs(s);
  fwd = norm3(add3(F.f, [0, Math.min(Math.max(ground[1], -0.8), 0.8), 0]));
  up = cross3(F.r, fwd);
  centre = add3(F.o, [0, 0.2 + 0.008 * Math.cos(4 * Math.PI * s / STRIDE) + ground[0], 0]);
  legs = [];
  for (leg = 0; leg < 8; leg++) {
    k = leg % 4;
    side = leg >= 4 ? 1 : -1;
    scale = LEG_SCALE[k];
    offset = 0.5 * ((k + (side > 0 ? 1 : 0)) % 2) + 0.08 * k;
    c = raw / STRIDE + offset;
    n = Math.floor(c);
    phase = c - n;
    foot = plantJs(k, side, offset, n);
    if (phase >= DUTY) {
      u = (phase - DUTY) / (1 - DUTY);
      nextFoot = plantJs(k, side, offset, n + 1);
      gap = Math.min(Math.hypot(foot[0] - nextFoot[0], foot[2] - nextFoot[2]) / 0.03, 1);
      lift = Math.sin(Math.PI * u) * gap * gap * (3 - 2 * gap);
      m = add3(foot, mul3(sub3(nextFoot, foot), u * u * (3 - 2 * u)));
      m[1] = Math.max(m[1], obstacleHeightJs(m[0], m[2]) + FOOT_R);
      foot = add3(m, [0, 0.085 * scale * lift, 0]);
    }
    hl = hipLocalJs(k, side);
    hip = add3(centre, add3(mul3(F.r, hl[0]), add3(mul3(up, hl[1]), mul3(fwd, hl[2]))));
    outward = norm3([foot[0] - hip[0] + 1e-6, 0, foot[2] - hip[2]]);
    ankle = add3(foot, [-outward[0] * 0.045 * scale, 0.1 * scale, -outward[2] * 0.045 * scale]);
    knee = solveKneeJs(hip, ankle, 0.3 * scale, 0.33 * scale, norm3(add3(up, mul3(outward, 0.35))));
    legs.push({ hip, knee, ankle, foot });
  }
  return { centre, fwd, r: F.r, up, legs };
};

// Nouveau parcours aléatoire : le chemin de marche le reprend (fin du mode Recherche).
const newCourse = seedValue => {
  seed = seedValue;
  coursePoints = makeTrajectory(seed);
  courseTrack = buildTrack(coursePoints);
  buildObstacles();
  stopSearch();
  log(`Parcours : graine ${seed}, longueur ${courseTrack.total.toFixed(2)}, ${N_OBSTACLES} obstacles`);
};
// Mode Recherche : le chemin de marche part de l'araignée (un point derrière elle garde son cap)
// et passe par les points cliqués ; le script fait avancer l'araignée (searchRaw).
const startSearch = t => {
  let pose, f, c;
  pose = poseJs(t);
  f = norm3([pose.fwd[0], 0, pose.fwd[2]]);
  c = pose.centre;
  walkPoints = [[c[0] - 0.4 * f[0], c[2] - 0.4 * f[2]], [c[0] + 0.05 * f[0], c[2] + 0.05 * f[2]]];
  walkTrack = buildTrack(walkPoints);
  searchMode = true;
  searchRaw = walkEnd();
};
const stopSearch = () => {
  searchMode = false;
  walkPoints = coursePoints;
  walkTrack = courseTrack;
};
// Ajoute un point au bout du chemin ; l'araignée repart de l'endroit où elle se trouve. Au-delà de
// MAX_WALK points, le plus ancien est oublié.
const addSearchPoint = (x, z) => {
  let s, here, dropped;
  s = Math.min(searchRaw, walkEnd());
  here = trackAtJs(walkTrack, s);
  dropped = walkPoints.length >= MAX_WALK;
  walkPoints = [...walkPoints.slice(dropped ? 1 : 0), [x, z]];
  walkTrack = buildTrack(walkPoints);
  searchRaw = nearestS(walkTrack, here, dropped ? 0 : s - 0.5, dropped ? walkTrack.total : s + 0.5);
};

skeletonView = VIEW === "squelette";
robotView = VIEW === "robot";
startTime = 0;
searchRaw = -1;
newCourse(SEED ?? Math.floor(Math.random() * 1e6));
walker = new Simulation({
  code: common + simulationCode,
  passes: [
    { name: "track", width: TRACK_SAMPLES, height: 2 },
    { name: "obstacles", width: N_OBSTACLES, height: 2 },
    { name: "pose", width: 8, height: 5 },
  ],
  width: 8,
  height: 5,
  rate: RATE,
  stateless: true,
  inputs: walkerInputs(),
});

// --- Matériau (path tracing) : couleur et rugosité lues dans attributes() ; w > 1 désigne un métal --
attribute = new Geompropvalue("vector4");
attribute.geomprop = "sdf";
tint = new Convert("ND_convert_vector4_color3");
tint.in = attribute.out;
channels = new Separate4("ND_separate4_vector4");
channels.in = attribute.out;
metal = new Ifgreater("float");
metal.value1 = channels.outw;
metal.value2 = 1;
metal.in1 = 1;
metal.in2 = 0;
spiderMaterial = new StandardSurface();
spiderMaterial.base_color = tint.out;
spiderMaterial.metalness = metal.out;
spiderMaterial.specular_roughness = channels.outw - metal.out;

spider = new ImplicitSurface({
  simulation: walker,
  sdf: surfaceCode,
  // la boîte suit la caméra : sol sans bord, araignée toujours dedans
  bounds: { min: [-30, -0.05, -30], max: [30, 6, 30] },
  follow: true,
  maxSteps: 220,
  precision: 0.0004,
  stepScale: 0.9,
  normalEpsilon: 0.0004,
  material: spiderMaterial,
});

// --- Robot : perles de verre blanc bleuté aux hanches, genoux et chevilles, et deux yeux ------------
const BEAD_COLOR = [0.88, 0.94, 1];
const BEAD_RADII = [0.024, 0.03, 0.022];
beadMaterial = null;
beads = [];
// Pose les perles sur la pose affichée à l'instant t : celle du dernier pas de la Simulation.
const placeBeads = t => {
  let pose;
  if (beadMaterial === null) {
    beadMaterial = new StandardSurface();
    beadMaterial.base_color = [1, 1, 1];
    beadMaterial.specular_roughness = 0;
    beadMaterial.specular_IOR = 1.52;
    beadMaterial.transmission = 1;
    beadMaterial.transmission_color = BEAD_COLOR;
  }
  pose = poseJs(Math.floor(t * RATE + 1e-6) / RATE);
  pose.legs.forEach(legPose => {
    [legPose.hip, legPose.knee, legPose.ankle].forEach((point, j) => {
      beads.push(new Sphere({ radius: BEAD_RADII[j], translate: point, resolution: 48, material: beadMaterial }));
    });
  });
  for (const sx of [-1, 1]) {
    beads.push(new Sphere({
      radius: 0.016,
      resolution: 48,
      material: beadMaterial,
      translate: add3(pose.centre, add3(mul3(pose.r, 0.03 * sx), add3(mul3(pose.up, 0.035), mul3(pose.fwd, 0.145)))),
    }));
  }
};
const removeBeads = () => {
  beads.forEach(bead => bead.remove());
  beads = [];
};

// --- Ciel (carte latlong RGBE calculée comme skyColor) et soleil ----------------------------------
const skyRadiance = (dx, dy, dz) => {
  skyUp = Math.sqrt(Math.min(Math.max(dy, 0), 1));
  skyLow = Math.min(Math.max((dy + 0.15) / 0.15, 0), 1);
  skyLow = 1 - skyLow * skyLow * (3 - 2 * skyLow);
  skyGlow = Math.pow(Math.max(dx * SUN[0] + dy * SUN[1] + dz * SUN[2], 0), 48);
  return [0, 1, 2].map(c => (HORIZON[c] + (ZENITH[c] - HORIZON[c]) * skyUp) * (1 - skyLow) + UNDER[c] * skyLow + GLOW[c] * skyGlow);
};
const skyTexture = (width, height) => {
  header = `#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${height} +X ${width}\n`;
  bytes = new Uint8Array(header.length + width * height * 4);
  for (let i = 0; i < header.length; i++) bytes[i] = header.charCodeAt(i);
  offset = header.length;
  for (let row = 0; row < height; row++) {
    theta = Math.PI * (row + 0.5) / height;
    for (let column = 0; column < width; column++) {
      phi = 2 * Math.PI * (column + 0.5) / width;
      rgb = skyRadiance(-Math.sin(theta) * Math.cos(phi), Math.cos(theta), -Math.sin(theta) * Math.sin(phi));
      peak = Math.max(...rgb);
      exponent = Math.ceil(Math.log2(peak) + 1e-9);
      mantissa = 256 / 2 ** exponent;
      // une ligne ne doit pas commencer comme un marqueur RLE (2, 2)
      green = Math.min(255, Math.floor(rgb[1] * mantissa));
      bytes.set([Math.min(255, Math.floor(rgb[0] * mantissa)), column === 0 && green === 2 ? 3 : green,
        Math.min(255, Math.floor(rgb[2] * mantissa)), exponent + 128], offset);
      offset += 4;
    }
  }
  binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:image/vnd.radiance;base64,${btoa(binary)}`;
};
skyMap = skyTexture(256, 128);
new DomeLight({ texture: skyMap, intensity: 1 });
new DistantLight({
  rotate: [-Math.asin(SUN[1]) * 180 / Math.PI, Math.atan2(SUN[0], SUN[2]) * 180 / Math.PI, 0],
  color: SUN_COLOR,
  intensity: SUN_INTENSITY,
});

// Moteur de la vue courante : le robot est rendu en path tracing ; le verre demande plus de rebonds
// (entrée, sortie, reflets dans le chrome).
const applyView = () => {
  render.backend = robotView ? "pathtracing" : MODE;
  render.depth = robotView ? 10 : 4;
  render.denoise = robotView || MODE === "pathtracing";
};

// --- Horloge : la barre de temps couvre une marche complète du parcours, arrêt compris ----------
// Une sphère invisible porte deux clés de visibilité : la scène devient animée de 0 à la fin de la
// marche (+ 3 s). La barre de temps du viewer est alors l'horloge : Play lance la marche, Stop
// l'arrête, le curseur choisit l'instant, la lecture boucle sur le parcours.
const walkDuration = () => {
  let lo, hi, mid;
  lo = 0;
  hi = 10 + 4 * courseTrack.total / SPEED;
  for (let i = 0; i < 50; i++) {
    mid = (lo + hi) / 2;
    if (SPEED * (mid + 0.6 * Math.sin(0.9 * mid) / 0.9) < courseTrack.total - 0.05) lo = mid;
    else hi = mid;
  }
  return hi;
};
const clockKeys = () => [{ time: 0, visible: false }, { time: Math.ceil((walkDuration() + 3) * TC), visible: false }];
clockKeeper = new Sphere({ radius: 0.01, translate: [0, -1, 0], visible: false, visibilityKeyframes: clockKeys() });

// --- Son des pas : un léger bruit quand un pied se pose ------------------------------------------
// Un pied se pose quand raw / STRIDE + décalage de sa patte franchit un entier (fin du vol), s'il
// s'est déplacé : à l'arrêt, au bout du chemin, les pattes ne sonnent plus. Les instants viennent de
// la marche JavaScript sur le parcours aléatoire (celui de la barre de temps). Chaque pose est une
// note : début, durée, hauteur = 60 + indice de patte (0..3 gauche, 4..7 droite), vélocité, et
// position du pied posé.
const STEP_VOLUME = 0.5;
const STEP_RING = 0.3; // secondes : durée d'un pas sonore (assez pour l'extinction des deux timbres)
const travelledJs = t => SPEED * (t + 0.6 * Math.sin(0.9 * t) / 0.9);
const footfallNotes = () => {
  let notes, end, rawEnd, k, side, offset, from, to, landing, lo, hi, mid;
  notes = [];
  end = clockKeys()[1].time / TC;
  rawEnd = travelledJs(end);
  for (let leg = 0; leg < 8; leg++) {
    k = leg % 4;
    side = leg >= 4 ? 1 : -1;
    offset = 0.5 * ((k + (side > 0 ? 1 : 0)) % 2) + 0.08 * k;
    for (let n = Math.floor(offset) + 1; (n - offset) * STRIDE <= rawEnd; n++) {
      from = plantJs(k, side, offset, n - 1);
      to = plantJs(k, side, offset, n);
      if (Math.hypot(to[0] - from[0], to[2] - from[2]) < 0.02) continue;
      // instant où la distance parcourue atteint la pose (travelled est croissante)
      landing = (n - offset) * STRIDE;
      lo = 0;
      hi = end;
      for (let i = 0; i < 40; i++) {
        mid = (lo + hi) / 2;
        if (travelledJs(mid) < landing) lo = mid;
        else hi = mid;
      }
      if (hi + STEP_RING < end) notes.push({ time: hi, duration: STEP_RING, midi: 60 + leg, velocity: 0.7 + 0.3 * hash01Js(seed * 977 + leg * 131 + n), position: to });
    }
  }
  return notes;
};
// Synthèse : coup grave et frottement étouffé (corps), ou petits chocs métalliques sans hauteur
// (squelette, robot) ; chaque oreille entend le pied avec son gain et son retard (spatial()),
// depuis la caméra, à travers les échos de l'oreille externe qui le placent en contrebas.
const stepSoundCode = metallic => /* wgsl */ `
const TAU: f32 = 6.283185307;
const GAIN: f32 = ${STEP_VOLUME.toFixed(3)};
const METALLIC: bool = ${metallic};
// Bruit adouci : moyenne de 6 échantillons (passe-bas vers 3 kHz).
fn softNoise(samp: i32) -> f32 {
  var sum = 0.0;
  for (var j = 0; j < 6; j++) { sum += noiseAt(samp - j); }
  return sum / 6.0;
}
// Pas sourd : coup grave (150 à 235 Hz selon la patte) dont la hauteur retombe, et frottement étouffé.
fn thud(x: f32, samp: i32, leg: f32) -> f32 {
  let f = 150.0 + 12.0 * leg;
  let cycles = f * x + 0.6 * f * (1.0 - exp(-80.0 * x)) / 80.0;
  return 0.75 * sin(TAU * fract(cycles)) * exp(-38.0 * x) + 0.35 * softNoise(samp) * exp(-90.0 * x);
}
// Pas métallique : chocs de pièces de métal, sans hauteur reconnaissable. Six partiels aigus
// inharmoniques tirés au hasard pour chaque pose (2,6 à 9 kHz), très amortis, sur un éclat de bruit
// aigu ; un second choc plus faible suit de 12 à 32 ms (les pièces rebondissent l'une sur l'autre).
fn hitHash(k: u32) -> f32 {
  var h = k * 747796405u + 2891336453u;
  h = ((h >> ((h >> 28u) + 4u)) ^ h) * 277803737u;
  return f32((h >> 22u) ^ h) / 4294967295.0;
}
fn clinkAt(x: f32, samp: i32, key: u32) -> f32 {
  if (x < 0.0) { return 0.0; }
  var ring = 0.0;
  for (var m = 0u; m < 6u; m++) {
    let f = 2600.0 + 6500.0 * hitHash(key * 16u + m);
    let decay = 25.0 + 45.0 * hitHash(key * 16u + 8u + m);
    ring += sin(TAU * fract(f * x)) * exp(-decay * x) / (1.0 + 0.3 * f32(m));
  }
  let crack = (noiseAt(samp) - softNoise(samp)) * exp(-250.0 * x);
  return 0.12 * ring + 0.5 * crack;
}
fn clink(x: f32, samp: i32, key: u32) -> f32 {
  let rebound = 0.012 + 0.02 * hitHash(key + 977u);
  return clinkAt(x, samp, key) + 0.45 * clinkAt(x - rebound, samp, key + 1u);
}
fn mainSound(samp: i32, time: f32) -> vec2f {
  var mixed = vec2f(0.0);
  for (var i = firstActiveNote(time); i < noteCount(); i++) {
    let note = noteAt(i);
    if (note.x > time) { break; }
    let ears = spatial(notePosition(i).xyz, time);
    let direction = spatialDirection(notePosition(i).xyz, time);
    let leg = note.z - 60.0;
    // k = 2 × écho + oreille : un seul site d'appel du timbre (compilation rapide).
    for (var k = 0u; k < 2u * spatialEchoCount(); k++) {
      let echo = spatialEcho(direction, k / 2u);
      let ear = k % 2u;
      let heard = samp - i32(round((ears[2u + ear] + echo.x) * sampleRate()));
      let x = f32(heard - i32(round(note.x * sampleRate()))) / sampleRate();
      if (x < 0.0 || x > note.y) { continue; }
      var voice = 0.0;
      if (METALLIC) { voice = clink(x, heard, u32(note.x * 997.0) * 8u + u32(leg)); } else { voice = thud(x, heard, leg); }
      mixed[ear] += ears[ear] * echo.y * voice * note.w * clamp((note.y - x) / 0.05, 0.0, 1.0);
    }
  }
  return mixed * GAIN;
}`;
stepNotes = footfallNotes();
stepMetallic = null;
// Son de la vue courante : remplacé quand le timbre change (vue) ou que le parcours change.
const applyStepSound = force => {
  let metallic;
  metallic = skeletonView || robotView;
  if (!force && metallic === stepMetallic) return undefined;
  stepMetallic = metallic;
  footsteps = new SoundShader({ notes: stepNotes, duration: clockKeys()[1].time / TC, code: stepSoundCode(metallic), elevation: true });
  return soundtrack(footsteps);
};
await applyStepSound(true);

render.environment = true;
render.tonemap = "acesFilmic";
render.resolution = mobile ? 256 : "1280x720";
if (robotView) placeBeads(STILL);
applyView();
await setTime(STILL * TC);
setCamera(followCamera(STILL));
await render(robotView ? ROBOT_SAMPLES : MODE === "pathtracing" ? 128 : 1);
// Export (décommenter) :
// await save(`araignee-${VIEW}-${robotView ? "pathtracing" : MODE}.png`);
// Vidéo (corps, squelette) : la caméra suit l'araignée par clés (une par image), puis l'export.
// for (let frame = 0; frame <= timeline().end; frame++) { setCamera(followCamera(frame / TC)); await addCameraKeyframe(frame); }
// await video("araignee.mp4", { start: 0, end: timeline().end, fps: TC });

// --- Interface : vue, suivi caméra, mode Recherche, nouveau parcours, aide ----------------------
const VIEWS = ["corps", "squelette", "robot"];
const VIEW_LABELS = ["Corps", "Squelette", "Robot"];
following = true;
shownCode = STILL * TC; // instant affiché (codes temporels), suivi par la caméra et les perles
beadsCode = robotView ? shownCode : null; // robot : instant des perles posées
resync = false; // après une reconstruction de la scène, redemande l'instant affiché
movedAt = 0;
clock = 0;

const currentView = () => robotView ? "robot" : skeletonView ? "squelette" : "corps";
const setView = name => {
  let wasRobot;
  wasRobot = robotView;
  skeletonView = name === "squelette";
  robotView = name === "robot";
  viewChoice.value = VIEW_LABELS[VIEWS.indexOf(name)];
  walker.inputs = walkerInputs();
  applyStepSound(false);
  if (robotView === wasRobot) return;
  removeBeads();
  beadsCode = null;
  if (robotView) {
    placeBeads(shownCode / TC);
    beadsCode = shownCode;
  }
  applyView();
  resync = true;
  if (following) setCamera(followCamera(shownCode / TC));
};
const setFollowing = on => {
  following = on;
  followButton.active = on;
  if (on) setCamera(followCamera(shownCode / TC));
};
const toggleSearch = () => {
  if (robotView) return;
  if (searchMode) stopSearch();
  else startSearch(shownCode / TC);
  searchButton.active = searchMode;
  walker.inputs = walkerInputs();
  if (following) setCamera(followCamera(shownCode / TC));
};
const restartCourse = () => {
  if (robotView) return;
  newCourse(Math.floor(Math.random() * 1e6));
  searchButton.active = false;
  walker.inputs = walkerInputs();
  clockKeeper.visibilityKeyframes = clockKeys();
  stepNotes = footfallNotes();
  applyStepSound(true);
  shownCode = 0;
  resync = true;
  if (following) setCamera(followCamera(0));
};

viewChoice = addChoice("Vue", VIEW_LABELS, label => setView(VIEWS[VIEW_LABELS.indexOf(label)]));
viewChoice.value = VIEW_LABELS[VIEWS.indexOf(currentView())];
followButton = addButton("Suivi caméra", () => setFollowing(!following));
followButton.active = true;
searchButton = addButton("Recherche", () => toggleSearch());
addButton("Nouveau parcours", () => restartCourse());
addText(`Araignée à huit pattes : chaque patte est placée par cinématique inverse (IK).
Elle suit un chemin tiré au hasard et franchit rochers et troncs.

Play (barre de temps) : marche · Stop : pause · curseur : instant
Play with sound : un pas sourd (Corps) ou métallique (Squelette, Robot) à chaque pied posé
Vue : Corps, Squelette (articulations) ou Robot (chrome et perles de verre, path tracing)
Suivi caméra : désactivé, la souris tourne et zoome librement
Recherche : chaque clic au sol ajoute un point au chemin, l'araignée le rejoint
Nouveau parcours : autre chemin, autres obstacles
Touches : V vue · F suivi caméra · R nouveau parcours
(un clic sur ce panneau le replie)`);

onKey(event => {
  if (event.type !== "down" || event.repeat) return;
  if (event.code === "KeyV") setView(VIEWS[(VIEWS.indexOf(currentView()) + 1) % VIEWS.length]);
  else if (event.code === "KeyF") setFollowing(!following);
  else if (event.code === "KeyR") restartCourse();
  else return;
  event.preventDefault();
});
// Mode Recherche : le clic vise le sol (plan y = 0) ; un clic vers le ciel est ignoré.
onClick(({ ray }) => {
  let t;
  if (!searchMode || robotView || ray.direction[1] > -1e-4) return;
  t = -ray.origin[1] / ray.direction[1];
  addSearchPoint(ray.origin[0] + t * ray.direction[0], ray.origin[2] + t * ray.direction[2]);
  walker.inputs = walkerInputs();
});
onFrame(async ({ dt }) => {
  clock += dt;
  if (resync) {
    resync = false;
    await setTime(shownCode);
    return;
  }
  if (searchMode && !robotView) {
    // le script fait avancer l'araignée vers le dernier point, puis laisse ses pattes se reposer
    if (searchRaw < walkEnd() + 2 * STRIDE) {
      searchRaw += SPEED * dt;
      walker.inputs = walkerInputs();
      if (following) setCamera(followCamera(shownCode / TC));
    }
    return;
  }
  timeCode = time();
  if (Math.abs(timeCode - shownCode) > 1e-6) {
    shownCode = timeCode;
    movedAt = clock;
    if (following && !robotView) setCamera(followCamera(shownCode / TC));
  } else if (robotView && beadsCode !== shownCode && clock - movedAt > 0.3) {
    // robot : les perles rejoignent la pose quand le curseur ou la lecture s'est arrêté
    removeBeads();
    placeBeads(shownCode / TC);
    beadsCode = shownCode;
    resync = true;
  }
});
