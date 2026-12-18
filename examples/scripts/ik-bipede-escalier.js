// Mannequin de bois qui monte un escalier, traverse un palier et descend une rampe : IK du corps
// entier. Chaque jambe est une IK analytique à deux segments vers sa cheville, le bassin s'abaisse
// pour que les deux pieds restent atteignables, les pieds épousent les marches et la pente, la main
// droite glisse sur la main courante (IK du bras) et le regard suit une luciole (look-at limité).
// Une Simulation GPU sans état calcule la pose à chaque instant, une seule ImplicitSurface (SDF WGSL)
// dessine le mannequin, l'escalier, la rampe et le sol.
// npm run script -- examples/scripts/ik-bipede-escalier.js --out renders/ik-bipede-escalier
//
// - Pas : la liste des appuis (position, hauteur, inclinaison du pied, instant de pose) est calculée en
//   JavaScript au démarrage : pas de 0,35 m à plat, une marche par pied dans l'escalier, 0,33 m sur la
//   rampe ; elle est gravée dans le code WGSL. Entre deux appuis, le pied vole en arc au-dessus du
//   profil (nez de marche compris) ; il touche le sol talon d'abord.
// - Bassin : hauteur nominale au-dessus du sol moyen, abaissée tant qu'une hanche est plus loin de sa
//   cheville que 98 % de la jambe (sinon la jambe ne l'atteindrait pas) ; le buste penche vers l'avant
//   en montée.
// - Bras : la main gauche se balance (cible de poignet en avant quand le pied droit avance) ; la main
//   droite passe de ce balancement à la main courante quand le mannequin s'en approche ; les coudes
//   sont placés par IK analytique, pôle vers l'arrière.
// - Regard : la direction vers la luciole est décomposée en lacet et tangage, bornés (±80°, -35° à
//   +40°) ; le buste prend un quart du lacet, la tête le reste, les yeux rattrapent jusqu'à 30° de
//   plus. Hors des limites, la ligne de visée passe à l'orange (vue squelette).
// - Vues (liste Vue) : « mannequin » (raster), « squelette » (os, rotules, empreintes des appuis
//   prévus, cible de la main, ligne de visée, abaissement du bassin), « path tracing ».
// Touches : V vue suivante, F suivi caméra.
const mobile = capabilities()?.mobile === true;
const VIEW = "mannequin"; // vue de départ : "mannequin", "squelette" ou "path tracing"
const TC = 24;
const RATE = 60;
const PT_SAMPLES = 128;
const START = 0.6; // secondes immobile avant le premier pas
const THIGH = 0.43;
const SHIN = 0.42;
const ANKLE_H = 0.08; // de la semelle à la cheville
const PELVIS_H = 0.93; // centre du bassin au-dessus du sol, debout
const FOOT_Z = 0.1;
const RAIL_Z = 0.42; // main courante à droite (+z)
// Profil : sol, 6 marches (0,15 × 0,3) de x = 0 à 1,5, palier jusqu'à 3, rampe jusqu'à 5,6, sol.
const STAIRS = 6;
const RISE = 0.15;
const RUN = 0.3;
const LANDING_END = 3.0;
const RAMP_END = 5.6;
const TOP = STAIRS * RISE;
const RAMP_PITCH = -Math.atan(TOP / (RAMP_END - LANDING_END));
const groundJs = x => {
  if (x < 0) return 0;
  if (x < STAIRS * RUN) return RISE * (Math.floor(x / RUN) + 1);
  if (x < LANDING_END) return TOP;
  if (x < RAMP_END) return TOP * (1 - (x - LANDING_END) / (RAMP_END - LANDING_END));
  return 0;
};
// Main courante : ligne des nez de marche + 0,9, palier, rampe.
const RAIL = [[-0.4, 0.95], [0, RISE + 0.9], [(STAIRS - 1) * RUN, TOP + 0.9], [LANDING_END, TOP + 0.9], [RAMP_END, 0.9], [6.1, 0.9]];
const RAIL_POSTS = [-0.4, 0.75, (STAIRS - 1) * RUN, LANDING_END, 4.3, 6.1];

// --- Appuis : (x, hauteur, inclinaison, instant de pose) ; pied gauche aux indices pairs -------------
const makeSteps = () => {
  let steps, x, t, push;
  steps = [];
  t = START;
  push = (px, duration) => {
    t += duration;
    steps.push([px, groundJs(px), px >= LANDING_END && px < RAMP_END ? RAMP_PITCH : 0, t]);
  };
  x = -2.2;
  steps.push([x, 0, 0, 0], [x, 0, 0, 0]);
  while (x + 0.35 <= -0.22) {
    x += 0.35;
    push(x, 0.55);
  }
  // une marche par pied (cheville à 0,1 du bord : talon et pointe sur la marche)
  for (let i = 0; i < STAIRS; i++) push(i * RUN + 0.1, 0.8);
  x = (STAIRS - 1) * RUN + 0.1;
  while (x + 0.35 <= LANDING_END - 0.2) {
    x += 0.35;
    push(x, 0.55);
  }
  while (x + 0.33 <= RAMP_END + 0.3) {
    x += 0.33;
    push(x, 0.6);
  }
  while (x + 0.35 <= 7) {
    x += 0.35;
    push(x, 0.55);
  }
  // pieds joints pour finir
  push(x, 0.6);
  return steps;
};
const STEPS = makeSteps();
const DURATION = STEPS[STEPS.length - 1][3] + 1.5;
// Abscisse du bassin : entre les deux derniers appuis, interpolée d'une pose à la suivante.
const pelvisXJs = t => {
  let x, c0, c1;
  x = (STEPS[0][0] + STEPS[1][0]) / 2;
  for (let n = 2; n < STEPS.length; n++) {
    c0 = (STEPS[n - 2][0] + STEPS[n - 1][0]) / 2;
    c1 = (STEPS[n - 1][0] + STEPS[n][0]) / 2;
    if (t >= STEPS[n - 1][3] && t < STEPS[n][3]) x = c0 + (c1 - c0) * (t - STEPS[n - 1][3]) / (STEPS[n][3] - STEPS[n - 1][3]);
    if (t >= STEPS[n][3]) x = c1;
  }
  return x;
};
// Instant de l'image fixe : bassin au milieu de l'escalier, main sur la main courante.
STILL = 0;
while (pelvisXJs(STILL) < 0.95 && STILL < DURATION) STILL += 0.05;

// --- Ciel et soleil, partagés par le raster (shade/sky), la DomeLight et la DistantLight ------------
const SUN = [-0.35, 0.7, -0.6].map((v, _, a) => v / Math.hypot(...a));
const SUN_COLOR = [1, 0.94, 0.84];
const SUN_INTENSITY = 2.3;
const HORIZON = [0.62, 0.66, 0.7];
const ZENITH = [0.25, 0.4, 0.66];
const UNDER = [0.22, 0.2, 0.18];
const GLOW = [0.4, 0.34, 0.25];
const wgslVec = v => `vec3f(${v.map(c => c.toFixed(5)).join(", ")})`;
const wgslFloats = v => `array<f32, ${v.length}>(${v.map(c => c.toFixed(5)).join(", ")})`;

// --- Code commun : appuis, profil, main courante -------------------------------------------------
// inputs : [0] vue (0 mannequin, 1 squelette, 2 path tracing).
const common = /* wgsl */ `
const PI: f32 = 3.14159265;
const UP = vec3f(0.0, 1.0, 0.0);
const N_STEPS: i32 = ${STEPS.length};
const STEP_X = ${wgslFloats(STEPS.map(s => s[0]))};
const STEP_Y = ${wgslFloats(STEPS.map(s => s[1]))};
const STEP_P = ${wgslFloats(STEPS.map(s => s[2]))};
const STEP_T = ${wgslFloats(STEPS.map(s => s[3]))};
const RAIL_X = ${wgslFloats(RAIL.map(r => r[0]))};
const RAIL_Y = ${wgslFloats(RAIL.map(r => r[1]))};
const RAIL_POSTS = ${wgslFloats(RAIL_POSTS)};
const RAIL_Z: f32 = ${RAIL_Z.toFixed(4)};
const FOOT_Z: f32 = ${FOOT_Z.toFixed(4)};
const ANKLE_H: f32 = ${ANKLE_H.toFixed(4)};
const STAIRS: i32 = ${STAIRS};
const RISE: f32 = ${RISE.toFixed(4)};
const RUN: f32 = ${RUN.toFixed(4)};
const TOP: f32 = ${TOP.toFixed(4)};
const LANDING_END: f32 = ${LANDING_END.toFixed(4)};
const RAMP_END: f32 = ${RAMP_END.toFixed(4)};
fn skeletonMode() -> bool { let m = gridInput(0u).x; return m > 0.5 && m < 1.5; }
fn smooth01(x: f32) -> f32 { let s = clamp(x, 0.0, 1.0); return s * s * (3.0 - 2.0 * s); }
fn ground(x: f32) -> f32 {
  if (x < 0.0) { return 0.0; }
  if (x < f32(STAIRS) * RUN) { return RISE * (floor(x / RUN) + 1.0); }
  if (x < LANDING_END) { return TOP; }
  if (x < RAMP_END) { return TOP * (1.0 - (x - LANDING_END) / (RAMP_END - LANDING_END)); }
  return 0.0;
}
fn railY(x: f32) -> f32 {
  var y = RAIL_Y[0];
  for (var i = 0; i < 5; i++) {
    if (x >= RAIL_X[i]) { y = mix(RAIL_Y[i], RAIL_Y[i + 1], clamp((x - RAIL_X[i]) / (RAIL_X[i + 1] - RAIL_X[i]), 0.0, 1.0)); }
  }
  return y;
}
// Repère d'un pied incliné de pitch (rad, pointe vers le haut si positif) : avant et haut.
fn footFwd(pitch: f32) -> vec3f { return vec3f(cos(pitch), sin(pitch), 0.0); }
fn footUp(pitch: f32) -> vec3f { return vec3f(-sin(pitch), cos(pitch), 0.0); }
`;

// --- Simulation : appuis, bassin, IK des jambes et des bras, regard --------------------------------
const simulationCode = /* wgsl */ `
const THIGH: f32 = ${THIGH.toFixed(4)};
const SHIN: f32 = ${SHIN.toFixed(4)};
const PELVIS_H: f32 = ${PELVIS_H.toFixed(4)};
const LEG_MAX: f32 = ${(0.98 * (THIGH + SHIN)).toFixed(4)};
const UPPER_ARM: f32 = 0.3;
const FOREARM: f32 = 0.27;
const YAW_LIMIT: f32 = 1.4;
const PITCH_DOWN: f32 = -0.6;
const PITCH_UP: f32 = 0.7;
const EYE_LIMIT: f32 = 0.5;

// Pied du côté side (0 gauche, 1 droit) à l'instant t : semelle sous la cheville et inclinaison.
struct FootPose { sole: vec3f, pitch: f32 };
fn footAt(side: i32, t: f32) -> FootPose {
  var m = side;
  for (var n = side; n < N_STEPS; n += 2) { if (STEP_T[n] <= t) { m = n; } }
  let z = select(-FOOT_Z, FOOT_Z, side == 1);
  let a = vec3f(STEP_X[m], STEP_Y[m], z);
  let next = m + 2;
  if (next >= N_STEPS) { return FootPose(a, STEP_P[m]); }
  // vol pendant les 80 % finaux du pas suivant ; les deux pieds sont posés avant
  let swing = 0.8 * (STEP_T[next] - STEP_T[next - 1]);
  let u = clamp((t - (STEP_T[next] - swing)) / max(swing, 1e-3), 0.0, 1.0);
  if (u <= 0.0) { return FootPose(a, STEP_P[m]); }
  let b = vec3f(STEP_X[next], STEP_Y[next], z);
  let sx = smooth01(u);
  // en montée le pied s'élève tôt, en descente il avance avant de descendre
  var sy = sx;
  if (b.y > a.y + 0.01) { sy = smooth01(u * 1.6); }
  if (b.y < a.y - 0.01) { sy = smooth01((u - 0.35) / 0.65); }
  var p = vec3f(mix(a.x, b.x, sx), mix(a.y, b.y, sy) + 0.06 * sin(PI * u), z);
  // au-dessus du profil sous le talon, le milieu et la pointe
  let clear = max(max(ground(p.x - 0.07), ground(p.x + 0.2)), ground(p.x + 0.06)) + 0.035 * sin(PI * u);
  p.y = max(p.y, clear);
  // talon d'abord : la pointe se relève avant la pose
  let pitch = mix(STEP_P[m], STEP_P[next], sx) + 0.25 * sin(PI * clamp((u - 0.5) / 0.5, 0.0, 1.0));
  return FootPose(p, pitch);
}
fn pelvisX(t: f32) -> f32 {
  var x = 0.5 * (STEP_X[0] + STEP_X[1]);
  for (var n = 2; n < N_STEPS; n++) {
    let c0 = 0.5 * (STEP_X[n - 2] + STEP_X[n - 1]);
    let c1 = 0.5 * (STEP_X[n - 1] + STEP_X[n]);
    if (t >= STEP_T[n - 1] && t < STEP_T[n]) { x = mix(c0, c1, (t - STEP_T[n - 1]) / (STEP_T[n] - STEP_T[n - 1])); }
    if (t >= STEP_T[n]) { x = c1; }
  }
  return x;
}
fn safeNorm(v: vec3f) -> vec3f { let l = length(v); return select(UP, v / l, l > 1e-6); }
// IK analytique à deux segments : (articulation du milieu, extrémité atteinte), pliée vers pole.
fn twoBone(root: vec3f, goal: vec3f, l1: f32, l2: f32, pole: vec3f) -> array<vec3f, 2> {
  let v = goal - root;
  let dir = safeNorm(v);
  let d = clamp(length(v), abs(l1 - l2) + 1e-3, l1 + l2 - 1e-4);
  let along = (l1 * l1 - l2 * l2 + d * d) / (2.0 * d);
  let bend = safeNorm(pole - dir * dot(pole, dir));
  return array<vec3f, 2>(root + dir * along + bend * sqrt(max(l1 * l1 - along * along, 0.0)), root + dir * d);
}
// Bras pendant qui se balance de l'angle a autour de l'axe latéral : cible du poignet.
fn swingWrist(shoulder: vec3f, a: f32, side: f32) -> vec3f {
  let elbow = shoulder + normalize(vec3f(sin(a), -cos(a), 0.12 * side)) * UPPER_ARM;
  return elbow + normalize(vec3f(sin(a + 0.45), -cos(a + 0.45), 0.05 * side)) * FOREARM;
}
fn firefly(t: f32, pelvis: vec3f) -> vec3f {
  return vec3f(pelvis.x + 0.5 + 0.75 * cos(0.45 * t), pelvis.y + 0.6 + 0.22 * sin(1.1 * t), -0.25 + 0.7 * sin(0.45 * t));
}

// Pose complète (24 valeurs) : 0 bassin (w : inclinaison du buste), 1 poitrine (w : lacet du buste),
// 2 cou, 3 tête, 4 avant de la tête, 5 direction des yeux (w : regard borné), 6 luciole, 7 (hauteur
// nominale du bassin, abaissement), 8..11 hanche, genou, cheville, semelle gauches (w : inclinaison),
// 12..15 droites, 16..18 épaule, coude, poignet gauches, 19..21 droits, 22 cible de la main droite
// (w : poids de la main courante), 23 (temps).
fn bodyPose(t: f32) -> array<vec4f, 24> {
  var o: array<vec4f, 24>;
  let fl = footAt(0, t);
  let fr = footAt(1, t);
  let ankleL = fl.sole + footUp(fl.pitch) * ANKLE_H;
  let ankleR = fr.sole + footUp(fr.pitch) * ANKLE_H;
  let px = pelvisX(t);
  let nominal = 0.5 * (ground(px - 0.15) + ground(px + 0.15)) + PELVIS_H;
  // bassin abaissé tant qu'une cheville est hors de portée de sa hanche (0,05 sous le bassin)
  var py = nominal;
  for (var s = 0; s < 2; s++) {
    let ankle = select(ankleL, ankleR, s == 1);
    let dx = ankle.x - px;
    let dz = ankle.z - select(-0.09, 0.09, s == 1);
    py = min(py, ankle.y + sqrt(max(LEG_MAX * LEG_MAX - dx * dx - dz * dz, 0.0)) + 0.05);
  }
  let pelvis = vec3f(px, py, 0.0);
  let lean = 0.05 + 0.3 * clamp((ground(px + 0.45) - ground(px - 0.15)) / 0.6, -0.4, 0.8);
  let up = vec3f(sin(lean), cos(lean), 0.0);
  let fwd = vec3f(cos(lean), -sin(lean), 0.0);
  // jambes : genoux vers l'avant
  let hipL = pelvis + vec3f(0.0, -0.05, -0.09);
  let hipR = pelvis + vec3f(0.0, -0.05, 0.09);
  let legL = twoBone(hipL, ankleL, THIGH, SHIN, vec3f(1.0, 0.0, -0.1));
  let legR = twoBone(hipR, ankleR, THIGH, SHIN, vec3f(1.0, 0.0, 0.1));
  // regard : lacet et tangage bornés, partagés entre buste et tête ; les yeux rattrapent
  let chest = pelvis + up * 0.3;
  let neck = pelvis + up * 0.5;
  let head = neck + normalize(up + UP) * 0.13;
  let fly = firefly(t, pelvis);
  let d = safeNorm(fly - head);
  let yaw = atan2(d.z, d.x);
  let pitch = asin(clamp(d.y, -1.0, 1.0));
  let cy = clamp(yaw, -YAW_LIMIT, YAW_LIMIT);
  let cp = clamp(pitch, PITCH_DOWN, PITCH_UP);
  let bounded = abs(yaw) > YAW_LIMIT || pitch < PITCH_DOWN || pitch > PITCH_UP;
  let headFwd = vec3f(cos(cp) * cos(cy), sin(cp), cos(cp) * sin(cy));
  let gap = acos(clamp(dot(headFwd, d), -1.0, 1.0));
  let eyes = safeNorm(mix(headFwd, d, min(1.0, EYE_LIMIT / max(gap, 1e-4))));
  let chestYaw = 0.25 * cy;
  // bras : épaules tournées avec le buste ; balancement opposé aux jambes
  let right = vec3f(-sin(chestYaw), 0.0, cos(chestYaw));
  let shoulderL = chest + up * 0.13 - right * 0.19;
  let shoulderR = chest + up * 0.13 + right * 0.19;
  let swing = clamp(1.1 * (fr.sole.x - fl.sole.x), -0.55, 0.55);
  let railX = shoulderR.x + 0.22;
  let railTarget = vec3f(railX, railY(railX) + 0.035, RAIL_Z);
  let weight = smooth01((px + 0.7) / 0.5) * (1.0 - smooth01((px - 5.5) / 0.5));
  let wristR = mix(swingWrist(shoulderR, -swing, 1.0), railTarget, weight);
  let armL = twoBone(shoulderL, swingWrist(shoulderL, swing, -1.0), 0.3, 0.27, vec3f(-1.0, -0.3, -0.4));
  let armR = twoBone(shoulderR, wristR, 0.3, 0.27, vec3f(-1.0, -0.3, 0.4));
  o[0] = vec4f(pelvis, lean);
  o[1] = vec4f(chest, chestYaw);
  o[2] = vec4f(neck, 0.0);
  o[3] = vec4f(head, 0.0);
  o[4] = vec4f(headFwd, 0.0);
  o[5] = vec4f(eyes, select(0.0, 1.0, bounded));
  o[6] = vec4f(fly, 0.0);
  o[7] = vec4f(nominal, nominal - py, 0.0, 0.0);
  o[8] = vec4f(hipL, 0.0);
  o[9] = vec4f(legL[0], 0.0);
  o[10] = vec4f(legL[1], 0.0);
  o[11] = vec4f(fl.sole, fl.pitch);
  o[12] = vec4f(hipR, 0.0);
  o[13] = vec4f(legR[0], 0.0);
  o[14] = vec4f(legR[1], 0.0);
  o[15] = vec4f(fr.sole, fr.pitch);
  o[16] = vec4f(shoulderL, 0.0);
  o[17] = vec4f(armL[0], 0.0);
  o[18] = vec4f(armL[1], 0.0);
  o[19] = vec4f(shoulderR, 0.0);
  o[20] = vec4f(armR[0], 0.0);
  o[21] = vec4f(armR[1], 0.0);
  o[22] = vec4f(railTarget, weight);
  o[23] = vec4f(t, 0.0, 0.0, 0.0);
  return o;
}
// Buffer 0 (8 × 3) : valeur 8 y + x de bodyPose.
fn pose(pos: vec2f, frame: u32, time: f32) -> vec4f {
  var o = bodyPose(time);
  let cell = vec2i(pos);
  return o[cell.y * 8 + cell.x];
}
`;

// --- ImplicitSurface : mannequin, escalier, main courante, sol -----------------------------------
const surfaceCode = /* wgsl */ `${common}
const SUN = ${wgslVec(SUN)};
const SUN_RAD = ${wgslVec(SUN_COLOR.map(c => c * SUN_INTENSITY / Math.PI))};
const HORIZON = ${wgslVec(HORIZON)};
const ZENITH = ${wgslVec(ZENITH)};
const UNDER = ${wgslVec(UNDER)};
const GLOW = ${wgslVec(GLOW)};

fn S(i: i32) -> vec4f { return gridLoad(0u, vec2i(i % 8, i / 8)); }
fn P(i: i32) -> vec3f { return S(i).xyz; }
fn smin(a: f32, b: f32, k: f32) -> f32 { let h = max(k - abs(a - b), 0.0); return min(a, b) - h * h * 0.25 / k; }
fn ellipsoid(p: vec3f, r: vec3f) -> f32 { let k0 = length(p / r); let k1 = length(p / (r * r)); return k0 * (k0 - 1.0) / max(k1, 1e-6); }
fn stick(p: vec3f, a: vec3f, b: vec3f, ra: f32, rb: f32) -> f32 {
  let pa = p - a; let ba = b - a;
  let h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-8), 0.0, 1.0);
  return length(pa - ba * h) - mix(ra, rb, h);
}
fn roundBox(q: vec3f, b: vec3f, r: f32) -> f32 {
  let d = abs(q) - b + r;
  return length(max(d, vec3f(0.0))) + min(max(d.x, max(d.y, d.z)), 0.0) - r;
}
fn safeNorm(v: vec3f) -> vec3f { let l = length(v); return select(UP, v / l, l > 1e-6); }
// Os octaédrique de Blender, de a à b (champ réduit pour rester sous la vraie distance).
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
// Pied : bloc arrondi dans le repère du pied (talon 0,07 derrière la cheville, pointe 0,19 devant).
fn foot(p: vec3f, sole: vec3f, pitch: f32) -> f32 {
  let f = footFwd(pitch);
  let u = footUp(pitch);
  let w = p - sole;
  let q = vec3f(dot(w, f) - 0.06, dot(w, u) - 0.035, w.z);
  return roundBox(q, vec3f(0.13, 0.035, 0.045), 0.025);
}
// Repère de la tête : avant, haut, droite.
struct HeadFrame { c: vec3f, f: vec3f, u: vec3f, r: vec3f };
fn headFrame() -> HeadFrame {
  let f = P(4);
  let r = safeNorm(cross(f, UP));
  return HeadFrame(P(3), f, cross(r, f), r);
}

// Mannequin. y : 1 bois clair (membres, buste), 2 bois foncé (rotules), 3 yeux.
fn mannequin(p: vec3f) -> vec3f {
  let pelvis = S(0);
  let lean = pelvis.w;
  let up = vec3f(sin(lean), cos(lean), 0.0);
  let fwd = vec3f(cos(lean), -sin(lean), 0.0);
  let chest = S(1);
  let cy = chest.w;
  let w0 = p - pelvis.xyz;
  var wood = ellipsoid(vec3f(dot(w0, fwd), dot(w0, up), w0.z), vec3f(0.11, 0.09, 0.16));
  // buste tourné du lacet de la poitrine
  let cf = vec3f(cos(cy) * fwd.x, fwd.y, sin(cy));
  let cr = vec3f(-sin(cy), 0.0, cos(cy));
  let wc = p - chest.xyz - up * 0.04;
  wood = min(wood, ellipsoid(vec3f(dot(wc, cf), dot(wc, up), dot(wc, cr)), vec3f(0.11, 0.17, 0.18)));
  var joints = length(p - (pelvis.xyz + up * 0.15)) - 0.075;
  wood = min(wood, stick(p, P(2), P(3), 0.035, 0.035));
  let H = headFrame();
  let wh = p - H.c;
  let hq = vec3f(dot(wh, H.f), dot(wh, H.u), dot(wh, H.r));
  wood = min(wood, ellipsoid(hq - vec3f(0.01, 0.02, 0.0), vec3f(0.1, 0.125, 0.085)));
  // membres : rotules sombres aux articulations
  for (var s = 0; s < 2; s++) {
    let b = 8 + 4 * s;
    let a = 16 + 3 * s;
    wood = min(wood, min(stick(p, P(b), P(b + 1), 0.062, 0.046), stick(p, P(b + 1), P(b + 2), 0.046, 0.034)));
    wood = min(wood, foot(p, S(b + 3).xyz, S(b + 3).w));
    wood = min(wood, min(stick(p, P(a), P(a + 1), 0.042, 0.033), stick(p, P(a + 1), P(a + 2), 0.032, 0.025)));
    // main : palette dans le prolongement de l'avant-bras
    let hand = safeNorm(P(a + 2) - P(a + 1));
    wood = min(wood, stick(p, P(a + 2) + hand * 0.03, P(a + 2) + hand * 0.1, 0.03, 0.022));
    joints = min(joints, min(length(p - P(b)) - 0.064, length(p - P(b + 1)) - 0.05));
    joints = min(joints, min(length(p - P(b + 2)) - 0.038, length(p - P(a)) - 0.048));
    joints = min(joints, min(length(p - P(a + 1)) - 0.036, length(p - P(a + 2)) - 0.028));
  }
  // yeux : sphères sombres, pupilles dans la direction du regard (couleur)
  var eyes = 1e3;
  for (var s = -1; s <= 1; s += 2) { eyes = min(eyes, length(p - (H.c + H.f * 0.088 + H.u * 0.03 + H.r * (0.036 * f32(s)))) - 0.02); }
  var res = vec3f(smin(wood, joints, 0.01), select(1.0, 2.0, joints < wood), 0.0);
  if (eyes < res.x) { res = vec3f(eyes, 3.0, 0.0); }
  return res;
}
// Armature et aides (vue squelette). y : 6 os, 7 rotules, 8 empreinte d'appui (z : 0 à venir,
// 1 passé ; signe : côté), 9 ligne de visée (z : 1 bornée), 10 cible de la main (z : poids),
// 11 abaissement du bassin.
fn skeleton(p: vec3f, withHelpers: bool) -> vec3f {
  var bones = min(bone(p, P(0), P(1)), bone(p, P(1), P(2)));
  bones = min(bones, bone(p, P(2), P(3)));
  var joints = min(length(p - P(0)) - 0.03, min(length(p - P(2)) - 0.022, length(p - P(3)) - 0.03));
  for (var s = 0; s < 2; s++) {
    let b = 8 + 4 * s;
    let a = 16 + 3 * s;
    bones = min(bones, min(bone(p, P(0), P(b)), bone(p, P(b), P(b + 1))));
    bones = min(bones, min(bone(p, P(b + 1), P(b + 2)), bone(p, P(b + 2), P(b + 3) + footFwd(S(b + 3).w) * 0.18)));
    bones = min(bones, min(bone(p, P(1), P(a)), bone(p, P(a), P(a + 1))));
    bones = min(bones, bone(p, P(a + 1), P(a + 2)));
    for (var j = 0; j < 4; j++) { joints = min(joints, length(p - P(b + j)) - select(0.02, 0.012, j == 3)); }
    for (var j = 0; j < 3; j++) { joints = min(joints, length(p - P(a + j)) - 0.018); }
  }
  var res = select(vec3f(bones, 6.0, 0.0), vec3f(joints, 7.0, 0.0), joints < bones);
  if (!withHelpers) { return res; }
  // empreintes des appuis voisins
  let now = S(23).x;
  for (var n = 0; n < N_STEPS; n++) {
    if (abs(p.x - STEP_X[n]) > 0.45) { continue; }
    let pitch = STEP_P[n];
    let side = select(-1.0, 1.0, (n & 1) == 1);
    let w = p - vec3f(STEP_X[n], STEP_Y[n], side * FOOT_Z);
    let q = vec3f(dot(w, footFwd(pitch)) - 0.06, dot(w, footUp(pitch)), w.z);
    let outline = max(abs(roundBox(vec3f(q.x, 0.0, q.z), vec3f(0.13, 1.0, 0.045), 0.04)) - 0.006, abs(q.y) - 0.004);
    if (outline < res.x) { res = vec3f(outline, 8.0, side * select(1.0, 2.0, STEP_T[n] <= now)); }
  }
  let fly = S(6).xyz;
  let look = stick(p, P(3), fly, 0.004, 0.004);
  if (look < res.x) { res = vec3f(look, 9.0, S(5).w); }
  let rail = S(22);
  if (rail.w > 0.01) {
    let w = p - rail.xyz;
    let ring = length(vec2f(length(w.yz) - 0.045, w.x)) - 0.005;
    if (ring < res.x) { res = vec3f(ring, 10.0, rail.w); }
  }
  let low = S(7).y;
  if (low > 0.005) {
    let drop = stick(p, P(0), vec3f(P(0).x, S(7).x, 0.0), 0.006, 0.006);
    let mark = length(p - vec3f(P(0).x, S(7).x, 0.0)) - 0.018;
    if (min(drop, mark) < res.x) { res = vec3f(min(drop, mark), 11.0, 0.0); }
  }
  return res;
}
// Escalier, palier et rampe : profil extrudé sur la largeur ; main courante et poteaux. y : 4 pierre,
// 5 bois de la main courante, 12 métal des poteaux.
fn stairs(p: vec3f) -> vec3f {
  var d2 = 1e3;
  for (var i = 0; i < STAIRS; i++) {
    let lo = vec2f(f32(i) * RUN, -0.5);
    let hi = vec2f(LANDING_END, RISE * f32(i + 1));
    let c = 0.5 * (lo + hi);
    let e = abs(p.xy - c) - 0.5 * (hi - lo);
    d2 = min(d2, length(max(e, vec2f(0.0))) + min(max(e.x, e.y), 0.0));
  }
  // rampe : coin entre le palier et le sol
  let ramp = vec2f(RAMP_END - LANDING_END, TOP);
  let n = normalize(vec2f(ramp.y, ramp.x));
  let wedge = max(max(dot(p.xy - vec2f(LANDING_END, TOP), n), LANDING_END - p.x), -0.5 - p.y);
  d2 = min(d2, wedge);
  let side = abs(p.z) - 0.6;
  var stone = length(max(vec2f(d2, side), vec2f(0.0))) + min(max(d2, side), 0.0);
  var res = vec3f(stone, 4.0, 0.0);
  // main courante (segments) et poteaux
  var railDist = 1e3;
  for (var i = 0; i < 5; i++) {
    railDist = min(railDist, stick(p, vec3f(RAIL_X[i], RAIL_Y[i], RAIL_Z), vec3f(RAIL_X[i + 1], RAIL_Y[i + 1], RAIL_Z), 0.025, 0.025));
  }
  if (railDist < res.x) { res = vec3f(railDist, 5.0, 0.0); }
  var posts = 1e3;
  for (var i = 0; i < 6; i++) {
    let x = RAIL_POSTS[i];
    posts = min(posts, stick(p, vec3f(x, ground(x + 0.001), RAIL_Z), vec3f(x, railY(x), RAIL_Z), 0.016, 0.016));
  }
  if (posts < res.x) { res = vec3f(posts, 12.0, 0.0); }
  return res;
}
fn firefly(p: vec3f) -> f32 { return length(p - S(6).xyz) - 0.018; }
// Tout sauf le sol ; y = -1 : borne loin de la scène.
fn things(p: vec3f, withHelpers: bool) -> vec3f {
  let box = max(max(p.x - 8.5, -3.5 - p.x), max(abs(p.z) - 1.6, p.y - 3.5));
  if (box > 0.1) { return vec3f(box, -1.0, 0.0); }
  var res = stairs(p);
  if (withHelpers) {
    let fly = firefly(p);
    if (fly < res.x) { res = vec3f(fly, 13.0, 0.0); }
  }
  // borne du mannequin (et des empreintes voisines) autour du bassin
  let near = length(p - P(0) - vec3f(0.0, 0.2, 0.0)) - 1.4;
  if (near > res.x) { return res; }
  var body: vec3f;
  if (skeletonMode()) { body = skeleton(p, withHelpers); } else { body = mannequin(p); }
  if (body.x < res.x) { res = body; }
  return res;
}
fn mapAll(p: vec3f) -> vec3f {
  let t = things(p, true);
  return select(vec3f(p.y, 0.0, 0.0), t, t.x < p.y);
}
fn mapDist(p: vec3f) -> f32 { return mapAll(p).x; }
fn sdf(p: vec3f, time: f32) -> f32 { return mapDist(p); }

// --- Couleurs : (couleur, rugosité) ; w > 1 : métal ; w < 0 : sans éclairage ----------------------
fn hash2(q: vec2f) -> f32 { return fract(sin(dot(q, vec2f(127.1, 311.7))) * 43758.5453); }
fn vnoise(x: vec2f) -> f32 {
  let i = floor(x); let f = fract(x); let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash2(i), hash2(i + vec2f(1.0, 0.0)), u.x), mix(hash2(i + vec2f(0.0, 1.0)), hash2(i + vec2f(1.0, 1.0)), u.x), u.y);
}
fn surfaceColor(p: vec3f) -> vec4f {
  let hit = mapAll(p);
  let id = hit.y;
  let skel = skeletonMode();
  if (id < 0.5) {
    // pavés
    let g = abs(fract(p.xz * vec2f(2.5, 2.5) + vec2f(0.5, 0.25 * floor(p.x * 2.5))) - 0.5);
    var col = mix(vec3f(0.24, 0.23, 0.21), vec3f(0.34, 0.32, 0.29), vnoise(p.xz * 6.0));
    col *= mix(0.7, 1.0, smoothstep(0.0, 0.04, 0.5 - max(g.x, g.y)));
    if (skel) { col = vec3f(0.32); }
    return vec4f(col, 0.85);
  }
  if (id < 1.5) {
    let grain = 0.5 + 0.5 * sin(p.y * 90.0 + 6.0 * vnoise(p.xz * 14.0));
    return vec4f(mix(vec3f(0.72, 0.5, 0.29), vec3f(0.82, 0.62, 0.38), grain), 0.45);
  }
  if (id < 2.5) { return vec4f(0.36, 0.22, 0.12, 0.35); }
  if (id < 3.5) {
    // yeux : blanc, iris et pupille dans la direction du regard
    let H = headFrame();
    let eyeDir = S(5).xyz;
    var side = 1.0;
    if (dot(p - H.c, H.r) < 0.0) { side = -1.0; }
    let centre = H.c + H.f * 0.088 + H.u * 0.03 + H.r * (0.036 * side);
    let c = dot(normalize(p - centre), eyeDir);
    var col = vec3f(0.92, 0.9, 0.86);
    if (c > 0.82) { col = vec3f(0.15, 0.32, 0.55); }
    if (c > 0.93) { col = vec3f(0.01); }
    return vec4f(col, 0.1);
  }
  if (id < 4.5) {
    let n = 0.6 * vnoise(vec2f(p.x * 7.0 + p.z * 3.0, p.y * 9.0 + p.z * 5.0)) + 0.4 * vnoise(p.xz * 23.0 + p.y * 11.0);
    var col = mix(vec3f(0.27, 0.26, 0.25), vec3f(0.38, 0.37, 0.35), n);
    // nez de marche plus clairs
    if (p.x >= 0.0 && p.x < f32(STAIRS) * RUN && abs(p.y - ground(p.x)) < 0.012 && fract(p.x / RUN) < 0.12) { col *= 1.15; }
    if (skel) { col = vec3f(0.48); }
    return vec4f(col, 0.8);
  }
  if (id < 5.5) { return vec4f(0.35, 0.18, 0.08, 0.3); }
  if (id < 6.5) { return vec4f(0.85, 0.82, 0.75, 0.45); }
  if (id < 7.5) { return vec4f(0.95, 0.62, 0.18, 0.35); }
  if (id < 8.5) {
    // empreintes : bleu à gauche, rouge à droite ; grisées une fois passées
    let col = select(vec3f(0.95, 0.2, 0.15), vec3f(0.15, 0.45, 1.0), hit.z < 0.0);
    return vec4f(mix(col, vec3f(0.5), select(0.0, 0.75, abs(hit.z) > 1.5)), -1.0);
  }
  if (id < 9.5) { return vec4f(select(vec3f(0.3, 1.0, 0.4), vec3f(1.0, 0.55, 0.1), hit.z > 0.5), -1.0); }
  if (id < 10.5) { return vec4f(mix(vec3f(0.4), vec3f(0.2, 0.95, 0.9), hit.z), -1.0); }
  if (id < 11.5) { return vec4f(1.0, 0.45, 0.1, -1.0); }
  if (id < 12.5) { return vec4f(0.7, 0.72, 0.75, 1.3); }
  return vec4f(0.9, 1.0, 0.45, -1.0);
}
fn attributes(p: vec3f, time: f32) -> vec4f {
  let m = surfaceColor(p);
  return vec4f(m.xyz, select(m.w, 0.5, m.w < 0.0));
}

// --- Raster : soleil, ombres douces, occlusion, ciel et halo de la luciole -------------------------
fn skyColor(rd: vec3f) -> vec3f {
  var col = mix(HORIZON, ZENITH, sqrt(clamp(rd.y, 0.0, 1.0)));
  col = mix(col, UNDER, 1.0 - smoothstep(-0.15, 0.0, rd.y));
  return col + GLOW * pow(max(dot(rd, SUN), 0.0), 48.0);
}
// Halo de la luciole le long du rayon de l'œil jusqu'à la distance t.
fn halo(rd: vec3f, t: f32) -> vec3f {
  let ro = cameraEye();
  let c = S(6).xyz - ro;
  let h = clamp(dot(c, rd), 0.0, t);
  let d = length(c - rd * h);
  return vec3f(0.85, 1.0, 0.35) * 0.0004 / (d * d + 0.00015);
}
fn softShadow(ro: vec3f, rd: vec3f) -> f32 {
  var res = 1.0;
  var t = 0.01;
  for (var i = 0; i < 48; i++) {
    let h = things(ro + rd * t, false);
    if (h.y > -0.5) { res = min(res, 10.0 * h.x / t); }
    t += clamp(h.x, 0.006, 0.25);
    if (res < 0.003 || t > 4.0) { break; }
  }
  return clamp(res, 0.0, 1.0);
}
fn occlusion(p: vec3f, n: vec3f) -> f32 {
  var occ = 0.0;
  var sca = 1.0;
  for (var i = 0; i < 5; i++) {
    let h = 0.01 + 0.1 * f32(i) / 4.0;
    occ += (h - mapDist(p + n * h)) * sca;
    sca *= 0.8;
  }
  return clamp(1.0 - 2.5 * occ, 0.0, 1.0);
}
fn sky(rd: vec3f, time: f32, uv: vec2f) -> vec3f { return skyColor(rd) + halo(rd, 1e3); }
fn shade(p: vec3f, n: vec3f, rd: vec3f, t: f32, time: f32, uv: vec2f) -> vec3f {
  let m = surfaceColor(p);
  let ndl = max(dot(n, SUN), 0.0);
  var col: vec3f;
  if (m.w < 0.0) {
    col = m.xyz * (0.6 + 0.4 * ndl);
  } else {
    let metal = m.w > 1.0;
    let rough = select(m.w, m.w - 1.0, metal);
    let sha = softShadow(p + n * 0.003, SUN);
    let occ = occlusion(p, n);
    let ndv = max(dot(n, -rd), 0.05);
    let hv = normalize(SUN - rd);
    let ndh = max(dot(n, hv), 0.0);
    let a2 = max(rough * rough * rough * rough, 0.0005);
    let dd = ndh * ndh * (a2 - 1.0) + 1.0;
    let f0 = select(vec3f(0.04), m.xyz, metal);
    let fresnel = f0 + (1.0 - f0) * pow(1.0 - max(dot(hv, -rd), 0.0), 5.0);
    let spec = a2 / (PI * dd * dd) * fresnel * ndl / (4.0 * max(ndl, ndv));
    let ambient = mix(vec3f(0.15, 0.14, 0.12), 0.45 * HORIZON + 0.55 * ZENITH, 0.5 + 0.5 * n.y);
    let diffuse = select(m.xyz, vec3f(0.0), metal);
    col = diffuse * (SUN_RAD * ndl * sha + ambient * occ) + SUN_RAD * spec * sha;
    col += skyColor(reflect(rd, n)) * (f0 + (1.0 - f0) * pow(1.0 - ndv, 5.0)) * occ * (1.0 - 0.7 * rough);
    // lueur de la luciole sur les surfaces proches
    let toFly = S(6).xyz - p;
    col += diffuse * vec3f(1.0, 0.9, 0.35) * 0.04 * max(dot(n, normalize(toFly)), 0.0) / (0.02 + dot(toFly, toFly));
  }
  let haze = 1.0 - exp(-pow(length((p - cameraEye()).xz) / 16.0, 4.0));
  return mix(col, skyColor(normalize(vec3f(rd.x, 0.01, rd.z))), haze) + halo(rd, t);
}
`;

skeletonView = VIEW === "squelette";
ptView = VIEW === "path tracing";
const viewIndex = () => ptView ? 2 : skeletonView ? 1 : 0;
walkerSim = new Simulation({
  code: common + simulationCode,
  passes: [{ name: "pose", width: 8, height: 3 }],
  width: 8,
  height: 3,
  rate: RATE,
  stateless: true,
  inputs: [viewIndex()],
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
woodMaterial = new StandardSurface();
woodMaterial.base_color = tint.out;
woodMaterial.metalness = metal.out;
woodMaterial.specular_roughness = channels.outw - metal.out;

stairway = new ImplicitSurface({
  simulation: walkerSim,
  sdf: surfaceCode,
  bounds: { min: [-12, -0.05, -12], max: [12, 4, 12] },
  follow: true,
  maxSteps: 220,
  precision: 0.0004,
  stepScale: 0.9,
  normalEpsilon: 0.0004,
  material: woodMaterial,
});

// --- Ciel (carte latlong RGBE calculée comme skyColor) et soleil ----------------------------------
const skyRadiance = (dx, dy, dz) => {
  let up, low, glow;
  up = Math.sqrt(Math.min(Math.max(dy, 0), 1));
  low = Math.min(Math.max((dy + 0.15) / 0.15, 0), 1);
  low = 1 - low * low * (3 - 2 * low);
  glow = Math.pow(Math.max(dx * SUN[0] + dy * SUN[1] + dz * SUN[2], 0), 48);
  return [0, 1, 2].map(c => (HORIZON[c] + (ZENITH[c] - HORIZON[c]) * up) * (1 - low) + UNDER[c] * low + GLOW[c] * glow);
};
const skyTexture = (width, height) => {
  let header, bytes, offset, theta, phi, rgb, peak, exponent, mantissa, green, binary;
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
new DomeLight({ texture: skyTexture(256, 128), intensity: 1 });
new DistantLight({
  rotate: [-Math.asin(SUN[1]) * 180 / Math.PI, Math.atan2(SUN[0], SUN[2]) * 180 / Math.PI, 0],
  color: SUN_COLOR,
  intensity: SUN_INTENSITY,
});

// --- Horloge : la barre de temps couvre le parcours ------------------------------------------------
clockKeeper = new Sphere({ radius: 0.01, translate: [0, -1, 0], visible: false,
  visibilityKeyframes: [{ time: 0, visible: false }, { time: Math.ceil(DURATION * TC), visible: false }] });

// Caméra de suivi : de trois quarts avant gauche, un peu au-dessus (+x, la marche, va vers la gauche).
const followCamera = t => {
  let x, y;
  x = pelvisXJs(t);
  y = 0.5 * (groundJs(x - 0.15) + groundJs(x + 0.15));
  return { eye: [x + 2.3, y + 1.3, -1.9], target: [x + 0.05, y + 0.75, 0.1], fov: 42, projection: "perspective" };
};
const applyView = () => {
  render.backend = ptView ? "pathtracing" : "raster";
  render.depth = 6;
  render.denoise = ptView;
};
render.environment = true;
render.tonemap = "acesFilmic";
render.resolution = mobile ? 256 : "1280x720";
applyView();
await setTime(STILL * TC);
setCamera(followCamera(STILL));
await render(ptView ? PT_SAMPLES : 1);
// Export (décommenter) :
// await save(`ik-bipede-escalier-${VIEW.replace(" ", "-")}.png`);
// Vidéo : la caméra suit le mannequin par clés (une par image), puis l'export.
// for (let frame = 0; frame <= timeline().end; frame++) { setCamera(followCamera(frame / TC)); await addCameraKeyframe(frame); }
// await video("ik-bipede-escalier.mp4", { start: 0, end: timeline().end, fps: TC });

// --- Interface : vue, suivi caméra, aide -----------------------------------------------------------
const VIEWS = ["mannequin", "squelette", "path tracing"];
const VIEW_LABELS = ["Mannequin", "Squelette", "Path tracing"];
following = true;
shownCode = STILL * TC;
const currentView = () => ptView ? "path tracing" : skeletonView ? "squelette" : "mannequin";
const setView = viewName => {
  skeletonView = viewName === "squelette";
  ptView = viewName === "path tracing";
  viewChoice.value = VIEW_LABELS[VIEWS.indexOf(viewName)];
  walkerSim.inputs = [viewIndex()];
  applyView();
};
const setFollowing = on => {
  following = on;
  followButton.active = on;
  if (on) setCamera(followCamera(shownCode / TC));
};
viewChoice = addChoice("Vue", VIEW_LABELS, label => setView(VIEWS[VIEW_LABELS.indexOf(label)]));
viewChoice.value = VIEW_LABELS[VIEWS.indexOf(currentView())];
followButton = addButton("Suivi caméra", () => setFollowing(!following));
followButton.active = true;
addText(`Mannequin : IK du corps entier dans un escalier, un palier et une rampe.
Jambes : IK à deux segments vers chaque cheville ; pieds à plat sur les marches et la pente
Bassin : abaissé quand une cheville sortirait de la portée de sa hanche
Main droite : glisse sur la main courante (IK du bras) ; main gauche : balancement
Regard : suit la luciole, lacet et tangage bornés, partagés entre buste, tête et yeux

Play (barre de temps) : marche · curseur : instant
Vue Squelette : empreintes des appuis (bleu gauche, rouge droit, grisés une fois passés),
  ligne de visée (verte, orange quand le regard est borné), cible de la main (anneau),
  abaissement du bassin (trait orange)
Touches : V vue · F suivi caméra
(un clic sur ce panneau le replie)`);
onKey(event => {
  if (event.type !== "down" || event.repeat) return;
  if (event.code === "KeyV") setView(VIEWS[(VIEWS.indexOf(currentView()) + 1) % VIEWS.length]);
  else if (event.code === "KeyF") setFollowing(!following);
  else return;
  event.preventDefault();
});
onFrame(() => {
  let now;
  now = time();
  if (now === shownCode) return;
  shownCode = now;
  if (following) setCamera(followCamera(now / TC));
});
