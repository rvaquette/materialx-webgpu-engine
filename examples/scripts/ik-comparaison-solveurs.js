// Trois solveurs d'IK côte à côte : trois bras de même longueur (1 m) poursuivent la même cible, qui
// décrit une courbe de Lissajous et sort parfois de leur portée.
// Une Simulation GPU sans état résout les trois IK à chaque instant, une seule ImplicitSurface (SDF
// WGSL) dessine les bras, les cibles, les étapes des solveurs et des jauges d'erreur.
// npm run script -- examples/scripts/ik-comparaison-solveurs.js --out renders/ik-comparaison-solveurs
//
// - À gauche (bleu) : IK analytique à deux segments. Le coude est sur un cercle (intersection des
//   sphères de rayons l1 autour de l'épaule et l2 autour de la cible, dessiné en violet) ; le vecteur
//   pôle (flèche) choisit le point du cercle. Solution exacte en une étape, deux segments seulement.
// - Au centre (orange) : CCD (Cyclic Coordinate Descent), cinq segments. De la dernière articulation
//   à la première, chaque articulation tourne le reste de la chaîne pour aligner l'extrémité sur la
//   cible. Les dernières articulations font l'essentiel du travail : la chaîne s'enroule vers le bout.
// - À droite (vert) : FABRIK, cinq segments. Passe arrière depuis la cible, passe avant depuis la
//   base, segments remis à leur longueur ; la courbure se répartit sur toute la chaîne.
// - Les deux solveurs itératifs repartent de la même pose de repos à chaque instant, avec le même
//   nombre d'itérations (liste Itérations) ; leurs fantômes montrent la chaîne après la première, la
//   deuxième et la troisième itération (du plus pâle au plus vif). Quand la cible est hors de portée,
//   un trait rouge relie l'extrémité à la cible.
// - Jauge à droite de chaque socle : erreur de l'extrémité (échelle logarithmique ; verte sous 1 mm,
//   jaune sous 1 cm, rouge au-delà). Le panneau de texte affiche les erreurs, recalculées en JavaScript
//   avec les mêmes solveurs.
// Touches : I itérations suivantes, G fantômes.
const mobile = capabilities()?.mobile === true;
const ITERATIONS = 3; // itérations de départ des solveurs CCD et FABRIK (1, 2, 3, 4, 8 ou 16)
const TC = 24;
const RATE = 60;
const PERIOD = 20; // secondes : la cible boucle sur sa courbe
const STILL = 14.2; // instant de l'image fixe
const BASES = [-1.5, 0, 1.5];
const BASE_Y = 0.15;
const SEG = 0.2; // cinq segments (CCD, FABRIK)
const BONES = [0.5, 0.5]; // deux segments (analytique)
const POLE = [0, 0.29, 0.96]; // pôle du coude analytique : vers la caméra, un peu vers le haut
const REST_BEND = 0.12; // pose de repos : chaque articulation penche de 0,12 rad vers la caméra
const ARM_COLORS = [[0.15, 0.45, 1.0], [1.0, 0.3, 0.04], [0.2, 0.85, 0.35]];
const SOLVER_NAMES = ["Analytique", "CCD", "FABRIK"];
const ITERATION_CHOICES = [1, 2, 3, 4, 8, 16];
const KEY = [-0.45, 0.75, 0.5].map((v, _, a) => v / Math.hypot(...a)); // lumière principale du studio
const wgslVec = v => `vec3f(${v.map(c => c.toFixed(5)).join(", ")})`;

// Cible relative à la base : Lissajous de fréquences 3, 4 et 5 sur la période (boucle fermée).
const goalOffsetJs = t => {
  let w;
  w = 2 * Math.PI / PERIOD;
  return [0.72 * Math.sin(3 * w * t), 0.55 + 0.42 * Math.sin(4 * w * t + 0.6), 0.5 * Math.sin(5 * w * t + 1.1)];
};

// --- Code commun -----------------------------------------------------------------------------------
// inputs : [0] itérations, [1] fantômes.
const common = /* wgsl */ `
const PI: f32 = 3.14159265;
const UP = vec3f(0.0, 1.0, 0.0);
const PERIOD: f32 = ${PERIOD.toFixed(3)};
const BASE_Y: f32 = ${BASE_Y.toFixed(4)};
const BASES = array<f32, 3>(${BASES.map(x => x.toFixed(4)).join(", ")});
const SEG: f32 = ${SEG.toFixed(4)};
const L1: f32 = ${BONES[0].toFixed(4)};
const L2: f32 = ${BONES[1].toFixed(4)};
const POLE = ${wgslVec(POLE)};
const REST_BEND: f32 = ${REST_BEND.toFixed(4)};
const GHOSTS: i32 = 3;
const ARM_COLOR = array<vec3f, 3>(${ARM_COLORS.map(wgslVec).join(", ")});
fn iterations() -> i32 { return i32(gridInput(0u).x + 0.5); }
fn ghostsOn() -> bool { return gridInput(0u).y > 0.5; }
fn basePos(a: i32) -> vec3f { return vec3f(BASES[a], BASE_Y, 0.0); }
`;

// --- Simulation : les trois solveurs ---------------------------------------------------------------
const simulationCode = /* wgsl */ `
fn goalOffset(t: f32) -> vec3f {
  let w = 2.0 * PI / PERIOD;
  return vec3f(0.72 * sin(3.0 * w * t), 0.55 + 0.42 * sin(4.0 * w * t + 0.6), 0.5 * sin(5.0 * w * t + 1.1));
}
fn safeNorm(v: vec3f) -> vec3f { let l = length(v); return select(UP, v / l, l > 1e-6); }
// Pose de repos : chaîne dressée, chaque articulation penchée de REST_BEND vers la caméra (+z).
fn restChain(root: vec3f) -> array<vec3f, 6> {
  var p: array<vec3f, 6>;
  p[0] = root;
  var a = 0.0;
  for (var i = 0; i < 5; i++) {
    a += REST_BEND;
    p[i + 1] = p[i] + vec3f(0.0, cos(a), sin(a)) * SEG;
  }
  return p;
}
// Analytique : coude sur le cercle des positions possibles, du côté du pôle.
fn solveTwoBone(root: vec3f, goal: vec3f) -> array<vec3f, 6> {
  let v = goal - root;
  let dir = safeNorm(v);
  let d = clamp(length(v), abs(L1 - L2) + 1e-3, L1 + L2 - 1e-4);
  let along = (L1 * L1 - L2 * L2 + d * d) / (2.0 * d);
  let bend = safeNorm(POLE - dir * dot(POLE, dir));
  let elbow = root + dir * along + bend * sqrt(max(L1 * L1 - along * along, 0.0));
  let end = root + dir * d;
  return array<vec3f, 6>(root, elbow, end, end, end, end);
}
// Rotation de v autour de l'axe unitaire k (cosinus c, sinus s) : formule de Rodrigues.
fn rotateAxis(v: vec3f, k: vec3f, c: f32, s: f32) -> vec3f { return v * c + cross(k, v) * s + k * dot(k, v) * (1.0 - c); }
// CCD : de la dernière articulation à la première, chacune tourne la suite de la chaîne pour que
// l'extrémité pointe vers la cible.
fn solveCcd(root: vec3f, goal: vec3f, iters: i32) -> array<vec3f, 6> {
  var p = restChain(root);
  for (var it = 0; it < iters; it++) {
    for (var i = 4; i >= 0; i--) {
      let a = p[5] - p[i];
      let b = goal - p[i];
      if (length(a) < 1e-5 || length(b) < 1e-5) { continue; }
      let ua = normalize(a);
      let ub = normalize(b);
      let axis = cross(ua, ub);
      let s = length(axis);
      if (s < 1e-6) { continue; }
      let k = axis / s;
      let c = clamp(dot(ua, ub), -1.0, 1.0);
      for (var j = i + 1; j < 6; j++) { p[j] = p[i] + rotateAxis(p[j] - p[i], k, c, s); }
    }
  }
  return p;
}
// FABRIK : passe arrière (extrémité posée sur la cible), passe avant (base remise en place). Hors de
// portée, la chaîne se tend vers la cible.
fn solveFabrik(root: vec3f, goal: vec3f, iters: i32) -> array<vec3f, 6> {
  var p = restChain(root);
  if (distance(goal, root) >= 5.0 * SEG) {
    let d = safeNorm(goal - root);
    for (var j = 1; j < 6; j++) { p[j] = root + d * SEG * f32(j); }
    return p;
  }
  for (var it = 0; it < iters; it++) {
    p[5] = goal;
    for (var i = 4; i >= 0; i--) { p[i] = p[i + 1] + safeNorm(p[i] - p[i + 1]) * SEG; }
    p[0] = root;
    for (var i = 0; i < 5; i++) { p[i + 1] = p[i] + safeNorm(p[i + 1] - p[i]) * SEG; }
  }
  return p;
}
// Buffer 0 (7 × 12) : ligne 4a + r pour le bras a (0 analytique, 1 CCD, 2 FABRIK), r = 0 solution,
// 1..3 fantômes après r itérations ; colonnes 0..5 articulations, 6 cible (w : erreur).
fn solve(pos: vec2f, frame: u32, time: f32) -> vec4f {
  let cell = vec2i(pos);
  let a = cell.y / 4;
  let r = cell.y % 4;
  let root = basePos(a);
  let goal = root + goalOffset(time);
  let iters = select(r, iterations(), r == 0);
  var p: array<vec3f, 6>;
  if (a == 0) {
    p = solveTwoBone(root, goal);
  } else if (a == 1) {
    p = solveCcd(root, goal, iters);
  } else {
    p = solveFabrik(root, goal, iters);
  }
  if (cell.x == 6) { return vec4f(goal, distance(p[5], goal)); }
  return vec4f(p[min(cell.x, 5)], 0.0);
}
`;

// --- ImplicitSurface : studio, socles, bras et aides -------------------------------------------
const surfaceCode = /* wgsl */ `${common}
const KEY = ${wgslVec(KEY)};

fn J(a: i32, r: i32, j: i32) -> vec3f { return gridLoad(0u, vec2i(j, 4 * a + r)).xyz; }
fn goalOf(a: i32) -> vec4f { return gridLoad(0u, vec2i(6, 4 * a)); }
fn stick(p: vec3f, a: vec3f, b: vec3f, ra: f32, rb: f32) -> f32 {
  let pa = p - a; let ba = b - a;
  let h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-8), 0.0, 1.0);
  return length(pa - ba * h) - mix(ra, rb, h);
}
fn safeNorm(v: vec3f) -> vec3f { let l = length(v); return select(UP, v / l, l > 1e-6); }
// Hauteur de la jauge : échelle logarithmique de l'erreur (1 mm, 1 cm, 10 cm…).
fn gaugeHeight(err: f32) -> f32 { return 0.03 + 0.5 * clamp(log2(1.0 + err * 1000.0) / log2(1001.0), 0.0, 1.0); }
fn errorColor(err: f32) -> vec3f {
  if (err < 0.001) { return vec3f(0.2, 0.95, 0.35); }
  if (err < 0.01) { return vec3f(1.0, 0.8, 0.1); }
  return vec3f(1.0, 0.15, 0.1);
}

// y : 1 socle, 2 bras (z : bras), 3 articulations, 4 fantôme (z : 4 bras + itération), 5 cercle et
// pôle de l'analytique, 6 cible (z : bras), 7 trait d'erreur, 8 jauge (z : bras), 9 rail de jauge.
fn arms(p: vec3f, helpers: bool) -> vec3f {
  var res = vec3f(1e3, 1.0, 0.0);
  for (var a = 0; a < 3; a++) {
    let root = basePos(a);
    let n = select(5, 2, a == 0);
    let q = p - vec3f(root.x, 0.0, 0.0);
    // socle et jauge
    let ped = vec2f(length(q.xz) - 0.16, abs(q.y - 0.07) - 0.07);
    let pedestal = min(max(ped.x, ped.y), 0.0) + length(max(ped, vec2f(0.0))) - 0.01;
    if (pedestal < res.x) { res = vec3f(pedestal, 1.0, f32(a)); }
    let goal = goalOf(a);
    let gx = q - vec3f(0.3, 0.0, 0.0);
    let rail = stick(gx, vec3f(0.0, 0.0, 0.0), vec3f(0.0, 0.56, 0.0), 0.012, 0.012);
    if (rail < res.x) { res = vec3f(rail, 9.0, f32(a)); }
    let gauge = stick(gx, vec3f(0.0, 0.025, 0.0), vec3f(0.0, gaugeHeight(goal.w), 0.0), 0.024, 0.024);
    if (gauge < res.x) { res = vec3f(gauge, 8.0, f32(a)); }
    // chaîne solution
    var limb = 1e3;
    var joints = length(p - root) - 0.034;
    for (var i = 0; i < n; i++) {
      let b = J(a, 0, i + 1);
      limb = min(limb, stick(p, J(a, 0, i), b, 0.022, 0.018));
      joints = min(joints, length(p - b) - select(0.03, 0.022, i == n - 1));
    }
    if (limb < res.x) { res = vec3f(limb, 2.0, f32(a)); }
    if (joints < res.x) { res = vec3f(joints, 3.0, f32(a)); }
    if (!helpers) { continue; }
    let ball = length(p - goal.xyz) - 0.035;
    if (ball < res.x) { res = vec3f(ball, 6.0, f32(a)); }
    if (goal.w > 0.001) {
      let miss = stick(p, J(a, 0, n), goal.xyz, 0.005, 0.005);
      if (miss < res.x) { res = vec3f(miss, 7.0, f32(a)); }
    }
    if (a == 0) {
      // cercle des coudes possibles et pôle
      let v = goal.xyz - root;
      let dir = safeNorm(v);
      let d = clamp(length(v), 1e-3, L1 + L2 - 1e-4);
      let along = (L1 * L1 - L2 * L2 + d * d) / (2.0 * d);
      let radius = sqrt(max(L1 * L1 - along * along, 0.0));
      let centre = root + dir * along;
      let w = p - centre;
      let h = dot(w, dir);
      var aid = length(vec2f(length(w - dir * h) - radius, h)) - 0.004;
      let bend = safeNorm(POLE - dir * dot(POLE, dir));
      aid = min(aid, stick(p, centre, centre + bend * (radius + 0.12), 0.005, 0.005));
      aid = min(aid, stick(p, centre + bend * (radius + 0.12), centre + bend * (radius + 0.06), 0.022, 0.0));
      if (aid < res.x) { res = vec3f(aid, 5.0, 0.0); }
    } else if (ghostsOn()) {
      for (var r = 1; r <= GHOSTS; r++) {
        var g = length(p - J(a, r, 5)) - 0.016;
        for (var i = 0; i < 5; i++) { g = min(g, stick(p, J(a, r, i), J(a, r, i + 1), 0.007, 0.007)); }
        if (g < res.x) { res = vec3f(g, 4.0, f32(4 * a + r)); }
      }
    }
  }
  return res;
}
// Scène : sol (y 0) et bras ; y = -1 : borne loin des bras.
fn things(p: vec3f, helpers: bool) -> vec3f {
  let box = max(max(abs(p.x) - 3.0, abs(p.z) - 1.6), p.y - 2.0);
  if (box > 0.1) { return vec3f(box, -1.0, 0.0); }
  return arms(p, helpers);
}
fn mapAll(p: vec3f) -> vec3f {
  let t = things(p, true);
  return select(vec3f(p.y, 0.0, 0.0), t, t.x < p.y);
}
fn mapDist(p: vec3f) -> f32 { return mapAll(p).x; }
fn sdf(p: vec3f, time: f32) -> f32 { return mapDist(p); }

// (couleur, rugosité) ; w < 0 : sans éclairage.
fn surfaceColor(p: vec3f) -> vec4f {
  let hit = mapAll(p);
  let id = hit.y;
  let a = clamp(i32(hit.z + 0.5), 0, 2);
  if (id < 0.5) {
    // sol de studio : dalles sombres, cercle de couleur sous chaque bras
    let grid = abs(fract(p.xz * 2.0 + 0.5) - 0.5) / 2.0;
    var col = mix(vec3f(0.025), vec3f(0.05), 1.0 - smoothstep(0.003, 0.006, min(grid.x, grid.y)));
    for (var i = 0; i < 3; i++) {
      let ring = abs(length(p.xz - vec2f(BASES[i], 0.0)) - 1.0);
      col = mix(col, ARM_COLOR[i] * 0.35, 1.0 - smoothstep(0.004, 0.008, ring));
    }
    return vec4f(col, 0.6);
  }
  if (id < 1.5) {
    let band = step(0.11, p.y) * step(p.y, 0.13);
    return vec4f(mix(vec3f(0.13), ARM_COLOR[a], band), 0.4);
  }
  if (id < 2.5) { return vec4f(ARM_COLOR[a] * 0.85, 0.3); }
  if (id < 3.5) { return vec4f(0.9, 0.9, 0.88, 0.25); }
  if (id < 4.5) {
    let g = i32(hit.z + 0.5);
    let r = f32(g % 4);
    return vec4f(mix(vec3f(0.6), ARM_COLOR[g / 4], 0.4 + 0.2 * r) * (0.45 + 0.2 * r), -1.0);
  }
  if (id < 5.5) { return vec4f(0.75, 0.35, 1.0, -1.0); }
  if (id < 6.5) { return vec4f(1.0, 0.95, 0.85, -1.0); }
  if (id < 7.5) { return vec4f(1.0, 0.12, 0.08, -1.0); }
  if (id < 8.5) { return vec4f(errorColor(goalOf(a).w), -1.0); }
  return vec4f(0.18, 0.18, 0.2, 0.5);
}

fn skyColor(rd: vec3f) -> vec3f { return mix(vec3f(0.02, 0.022, 0.03), vec3f(0.09, 0.1, 0.12), clamp(rd.y * 1.5 + 0.3, 0.0, 1.0)); }
fn softShadow(ro: vec3f, rd: vec3f) -> f32 {
  var res = 1.0;
  var t = 0.01;
  for (var i = 0; i < 40; i++) {
    let h = things(ro + rd * t, false);
    if (h.y > -0.5) { res = min(res, 10.0 * h.x / t); }
    t += clamp(h.x, 0.005, 0.25);
    if (res < 0.003 || t > 4.0) { break; }
  }
  return clamp(res, 0.0, 1.0);
}
fn sky(rd: vec3f, time: f32, uv: vec2f) -> vec3f { return skyColor(rd); }
fn shade(p: vec3f, n: vec3f, rd: vec3f, t: f32, time: f32, uv: vec2f) -> vec3f {
  let m = surfaceColor(p);
  let ndl = max(dot(n, KEY), 0.0);
  if (m.w < 0.0) { return m.xyz * (0.7 + 0.3 * ndl); }
  let sha = softShadow(p + n * 0.003, KEY);
  let hv = normalize(KEY - rd);
  let spec = pow(max(dot(n, hv), 0.0), 2.0 / max(m.w * m.w * m.w * m.w, 0.002)) * (1.0 - m.w) * 0.6;
  let fill = 0.18 + 0.12 * n.y;
  var col = m.xyz * (2.2 * ndl * sha + fill) + vec3f(spec * ndl * sha);
  // lueur des cibles sur le sol
  if (p.y < 0.001) {
    for (var a = 0; a < 3; a++) {
      let g = goalOf(a).xyz;
      col += ARM_COLOR[a] * 0.05 / (1.0 + 30.0 * dot(p - g, p - g));
    }
  }
  let fog = 1.0 - exp(-max(t - 4.0, 0.0) * 0.15);
  return mix(col, skyColor(rd), fog);
}
`;

// --- Solveurs en JavaScript (mêmes calculs qu'en WGSL), pour le panneau des erreurs ----------------
const add3 = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul3 = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len3 = a => Math.hypot(a[0], a[1], a[2]);
const norm3 = a => len3(a) > 1e-6 ? mul3(a, 1 / len3(a)) : [0, 1, 0];
const restChainJs = root => {
  let chain, angle;
  chain = [root];
  angle = 0;
  for (let i = 0; i < 5; i++) {
    angle += REST_BEND;
    chain.push(add3(chain[i], [0, Math.cos(angle) * SEG, Math.sin(angle) * SEG]));
  }
  return chain;
};
const twoBoneEndJs = (root, goal) => {
  let v, d;
  v = sub3(goal, root);
  d = Math.min(Math.max(len3(v), Math.abs(BONES[0] - BONES[1]) + 1e-3), BONES[0] + BONES[1] - 1e-4);
  return add3(root, mul3(norm3(v), d));
};
const ccdEndJs = (root, goal, iters) => {
  let chain, a, b, ua, ub, axis, s, k, c, v;
  chain = restChainJs(root);
  for (let it = 0; it < iters; it++) {
    for (let i = 4; i >= 0; i--) {
      a = sub3(chain[5], chain[i]);
      b = sub3(goal, chain[i]);
      if (len3(a) < 1e-5 || len3(b) < 1e-5) continue;
      ua = norm3(a);
      ub = norm3(b);
      axis = cross3(ua, ub);
      s = len3(axis);
      if (s < 1e-6) continue;
      k = mul3(axis, 1 / s);
      c = Math.min(Math.max(dot3(ua, ub), -1), 1);
      for (let j = i + 1; j < 6; j++) {
        v = sub3(chain[j], chain[i]);
        chain[j] = add3(chain[i], add3(add3(mul3(v, c), mul3(cross3(k, v), s)), mul3(k, dot3(k, v) * (1 - c))));
      }
    }
  }
  return chain[5];
};
const fabrikEndJs = (root, goal, iters) => {
  let chain;
  if (len3(sub3(goal, root)) >= 5 * SEG) return add3(root, mul3(norm3(sub3(goal, root)), 5 * SEG));
  chain = restChainJs(root);
  for (let it = 0; it < iters; it++) {
    chain[5] = goal;
    for (let i = 4; i >= 0; i--) chain[i] = add3(chain[i + 1], mul3(norm3(sub3(chain[i], chain[i + 1])), SEG));
    chain[0] = root;
    for (let i = 0; i < 5; i++) chain[i + 1] = add3(chain[i], mul3(norm3(sub3(chain[i + 1], chain[i])), SEG));
  }
  return chain[5];
};
// Erreurs des trois bras à l'instant t (s), au pas de la Simulation, et distance de la cible.
const errorsAt = t => {
  let step, offset, ends;
  step = Math.floor(t * RATE + 1e-6) / RATE;
  offset = goalOffsetJs(step);
  ends = BASES.map((x, a) => {
    let root, goal;
    root = [x, BASE_Y, 0];
    goal = add3(root, offset);
    if (a === 0) return len3(sub3(twoBoneEndJs(root, goal), goal));
    if (a === 1) return len3(sub3(ccdEndJs(root, goal, iterations), goal));
    return len3(sub3(fabrikEndJs(root, goal, iterations), goal));
  });
  return { errors: ends, distance: len3(offset) };
};

iterations = ITERATIONS;
ghosts = true;
const solverInputs = () => [iterations, ghosts ? 1 : 0];
solvers = new Simulation({
  code: common + simulationCode,
  passes: [{ name: "solve", width: 7, height: 12 }],
  width: 7,
  height: 12,
  rate: RATE,
  stateless: true,
  inputs: solverInputs(),
});
studio = new ImplicitSurface({
  simulation: solvers,
  sdf: surfaceCode,
  bounds: { min: [-12, -0.05, -12], max: [12, 4, 12] },
  follow: true,
  maxSteps: 200,
  precision: 0.0004,
  stepScale: 0.9,
  normalEpsilon: 0.0004,
});

// Trajectoire de la cible au-dessus de chaque bras : tube lumineux discret.
const trailPoints = x => Array.from({ length: 401 }, (_, i) => add3([x, BASE_Y, 0], goalOffsetJs(i / 400 * PERIOD)));
BASES.forEach((x, a) => {
  let glow;
  glow = new StandardSurface();
  glow.base_color = [0, 0, 0];
  glow.specular = 0;
  glow.emission = 1;
  glow.emission_color = ARM_COLORS[a].map(c => 0.12 + 0.18 * c);
  new Tube({ points: trailPoints(x), radius: 0.003, resolution: 6, material: glow });
});
new DomeLight({ color: [0.1, 0.1, 0.12], intensity: 1 });

// --- Horloge : la barre de temps couvre une période de la cible (lecture en boucle) ----------------
clockKeeper = new Sphere({ radius: 0.01, translate: [0, -1, 0], visible: false,
  visibilityKeyframes: [{ time: 0, visible: false }, { time: PERIOD * TC, visible: false }] });

render.backend = "raster";
render.environment = true;
render.tonemap = "acesFilmic";
render.resolution = mobile ? 256 : "1280x720";
await setTime(STILL * TC);
setCamera({ eye: [0, 1.3, 4.15], target: [0, 0.52, 0], fov: 38, projection: "perspective" });
await render(1);
// Export (décommenter) :
// await save("ik-comparaison-solveurs.png");
// await video("ik-comparaison-solveurs.mp4", { start: 0, end: PERIOD * TC, fps: TC });

// --- Interface : itérations, fantômes, panneau des erreurs -----------------------------------------
const mm = e => e < 1e-4 ? "< 0,1 mm" : `${(e * 1000).toFixed(1).replace(".", ",")} mm`;
const report = t => {
  let result, lines;
  result = errorsAt(t);
  lines = SOLVER_NAMES.map((solverName, a) => `${solverName}${a === 0 ? " (2 segments)" : ` (5 segments, ${iterations} it.)`} : ${mm(result.errors[a])}`);
  return `Trois solveurs d'IK pour la même cible (bras de 1 m).
${lines.join("\n")}
Cible à ${result.distance.toFixed(2).replace(".", ",")} m de la base${result.distance > 1 ? " : hors de portée" : ""}

Bleu : analytique, coude sur le cercle violet, choisi par le pôle (flèche)
Orange : CCD, chaque articulation vise la cible à tour de rôle (enroulement vers le bout)
Vert : FABRIK, passes arrière et avant (courbure répartie)
Fantômes : chaîne après 1, 2 et 3 itérations ; jauges : erreur (log)
Itérations : budget des solveurs CCD et FABRIK
Touches : I itérations suivantes · G fantômes
(un clic sur ce panneau le replie)`;
};
const setIterations = count => {
  iterations = count;
  iterationChoice.value = String(count);
  solvers.inputs = solverInputs();
  shownCode = -1;
};
const toggleGhosts = () => {
  ghosts = !ghosts;
  ghostButton.active = ghosts;
  solvers.inputs = solverInputs();
};
iterationChoice = addChoice("Itérations", ITERATION_CHOICES.map(String), value => setIterations(Number(value)));
iterationChoice.value = String(iterations);
ghostButton = addButton("Fantômes", () => toggleGhosts());
ghostButton.active = ghosts;
panel = addText(report(STILL));
shownCode = STILL * TC;

onKey(event => {
  if (event.type !== "down" || event.repeat) return;
  if (event.code === "KeyI") setIterations(ITERATION_CHOICES[(ITERATION_CHOICES.indexOf(iterations) + 1) % ITERATION_CHOICES.length]);
  else if (event.code === "KeyG") toggleGhosts();
  else return;
  event.preventDefault();
});
onFrame(() => {
  let now;
  now = time();
  if (now === shownCode) return;
  shownCode = now;
  panel.text = report(now / TC);
});
