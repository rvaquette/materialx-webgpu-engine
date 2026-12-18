// Bras robotique qui trie des cubes et des palets : chaque pose du bras est calculée par cinématique
// inverse (IK) FABRIK, avec des limites angulaires à chaque articulation.
// Une Simulation GPU sans état calcule la tâche et l'IK à chaque instant, une seule ImplicitSurface
// (SDF WGSL) dessine le bras, les objets et le sol.
// npm run script -- examples/scripts/ik-bras-robot.js --out renders/ik-bras-robot
//
// - Tâche : les objets posés devant le bras sont pris un par un (cycle de CYCLE secondes) : approche
//   au-dessus de l'objet, descente, fermeture de la pince, levée, transfert, dépose au sommet de la
//   tour de sa sorte (cubes rouges à gauche, palets bleus à droite), ouverture, remontée. La pince
//   tourne (axe de poignet) pour s'aligner sur les faces du cube, puis sur la tour.
// - IK : la pince reste verticale ; la cible de l'IK est donc l'articulation du poignet, au-dessus de
//   la pointe de la pince. Le pivot de la base oriente le plan du bras vers la cible ; dans ce plan,
//   FABRIK place une chaîne redondante de trois segments (bras, avant-bras, poignet) : passe arrière
//   depuis la cible, puis passe avant depuis l'épaule où chaque angle relatif est borné (LIMITS).
//   Le solveur repart de la pose de repos à chaque instant.
// - Vues (liste Vue) : « atelier » (robot industriel, raster), « squelette » (os, articulations, arcs
//   des limites angulaires, enveloppe d'atteignabilité, cible et, en option, les étapes du solveur :
//   pose de repos, chaîne détachée de l'épaule après la passe arrière, première itération, passe
//   arrière, deuxième itération), « path tracing » (atelier en rendu physique).
// - Mode Commande : la barre de temps n'est plus l'horloge ; chaque clic au sol pose un objet (cube et
//   palet en alternance) que le bras va trier. Un clic hors d'atteinte est ramené dans la zone
//   de travail (cercle jaune au sol).
// Touches : V vue suivante, G fantômes du solveur, C mode Commande, N nouveau tri.
const mobile = capabilities()?.mobile === true;
const VIEW = "atelier"; // vue de départ : "atelier", "squelette" ou "path tracing"
const SEED = null; // null : nouveau tri à chaque exécution ; un entier le reproduit
const TC = 24; // codes temporels par seconde
const RATE = 60; // pas par seconde de la Simulation
const N_OBJECTS = 8; // objets du tri (au plus 8 : ils occupent inputs[0..31])
const CYCLE = 4; // secondes par objet trié
const START_DELAY = 0.5; // secondes au repos avant le premier objet
const STILL = START_DELAY + 2.62 * CYCLE; // instant de l'image fixe : transfert du troisième objet
const PT_SAMPLES = 128; // échantillons de la vue path tracing (débruitée)

// Géométrie du bras (unités : mètres) : hauteur de l'épaule, segments, pince verticale.
const SHOULDER_Y = 0.32;
const LENGTHS = [0.42, 0.36, 0.12];
// Limites des angles relatifs (rad) : épaule depuis la verticale, coude et poignet depuis le segment
// précédent ; un angle positif penche vers la cible.
const LIMITS = [[-0.35, 1.9], [0.15, 2.6], [-0.5, 2.3]];
const REST = [0.05, 0.35, 0.35]; // pose de repos dressée (angles relatifs), point de départ du solveur
const TOOL = 0.16; // du poignet à la pointe de la pince
const CUBE_H = 0.035; // demi-côté d'un cube
const PUCK_R = 0.04;
const PUCK_H = 0.025; // demi-hauteur d'un palet
const TOWERS = [[-0.46, -0.3], [0.46, -0.3]]; // tours des cubes et des palets (x, z)
const WORK_MIN = 0.36; // zone de travail au sol (rayons)
const WORK_MAX = 0.74;
const REACH = LENGTHS.reduce((sum, l) => sum + l, 0);
// Portée horizontale maximale de la pointe à hauteur de cube (cercle jaune au sol).
const FLOOR_REACH = Math.sqrt(REACH ** 2 - (SHOULDER_Y - TOOL - CUBE_H) ** 2);

// --- Ciel et soleil, partagés par le raster (shade/sky), la DomeLight et la DistantLight ------------
const SUN = [0.45, 0.7, 0.55].map((v, _, a) => v / Math.hypot(...a));
const SUN_COLOR = [1, 0.95, 0.88];
const SUN_INTENSITY = 2.4;
const HORIZON = [0.5, 0.52, 0.55];
const ZENITH = [0.2, 0.28, 0.42];
const UNDER = [0.18, 0.17, 0.16];
const GLOW = [0.35, 0.3, 0.22];
const wgslVec = v => `vec3f(${v.map(c => c.toFixed(5)).join(", ")})`;
const wgslFloats = v => `array<f32, ${v.length}>(${v.map(c => c.toFixed(5)).join(", ")})`;

// --- Code commun : constantes et lecture des inputs --------------------------------------------------
// inputs : objet k (x, z, lacet, sorte 0 cube / 1 palet) en 4k..4k+3 ; inputs[32] nombre d'objets,
// [33] horloge de tâche imposée (mode Commande, -1 : selon le temps), [34] vue (0 atelier,
// 1 squelette, 2 path tracing), [35] fantômes du solveur.
const common = /* wgsl */ `
const PI: f32 = 3.14159265;
const UP = vec3f(0.0, 1.0, 0.0);
const CYCLE: f32 = ${CYCLE.toFixed(3)};
const START_DELAY: f32 = ${START_DELAY.toFixed(3)};
const HOVER: f32 = 0.15;
const SHOULDER = vec2f(0.0, ${SHOULDER_Y.toFixed(4)});
const LEN = ${wgslFloats(LENGTHS)};
const LIM_LO = ${wgslFloats(LIMITS.map(l => l[0]))};
const LIM_HI = ${wgslFloats(LIMITS.map(l => l[1]))};
const REST = ${wgslFloats(REST)};
const REACH: f32 = ${REACH.toFixed(4)};
const FLOOR_REACH: f32 = ${FLOOR_REACH.toFixed(4)};
const TOOL: f32 = ${TOOL.toFixed(4)};
const CUBE_H: f32 = ${CUBE_H.toFixed(4)};
const PUCK_R: f32 = ${PUCK_R.toFixed(4)};
const PUCK_H: f32 = ${PUCK_H.toFixed(4)};
const TOWER = array<vec2f, 2>(vec2f(${TOWERS[0].join(", ")}), vec2f(${TOWERS[1].join(", ")}));
const HOME = vec3f(0.0, 0.45, 0.4);
const GHOSTS: i32 = 5;
const FINAL_PASSES: i32 = 64;
// Fin de chaque phase d'un cycle (fraction) : approche, descente, prise, levée, transfert, descente,
// lâcher, remontée.
const PHASE = array<f32, 8>(0.28, 0.38, 0.46, 0.56, 0.8, 0.88, 0.95, 1.0);

fn objIn(k: i32) -> vec4f { return gridInput(u32(k)); }
fn objCount() -> i32 { return i32(gridInput(8u).x + 0.5); }
fn clockOverride() -> f32 { return gridInput(8u).y; }
fn skeletonMode() -> bool { let m = gridInput(8u).z; return m > 0.5 && m < 1.5; }
fn ghostsOn() -> bool { return gridInput(8u).w > 0.5; }

fn wrapPi(a: f32) -> f32 { return a - 2.0 * PI * floor((a + PI) / (2.0 * PI)); }
// Ramène un angle dans [-PI/4, PI/4] (symétrie d'un quart de tour du cube).
fn wrapQuarter(a: f32) -> f32 { return a - 0.5 * PI * round(a / (0.5 * PI)); }
fn smooth01(x: f32) -> f32 { let s = clamp(x, 0.0, 1.0); return s * s * (3.0 - 2.0 * s); }
// Direction d'angle a depuis la verticale, vers la cible pour a > 0 : (horizontal, vertical).
fn dirOf(a: f32) -> vec2f { return vec2f(sin(a), cos(a)); }
fn yawOf(p: vec3f) -> f32 { return atan2(p.x, p.z); }
// Rotation d'angle a autour de Y : rotY(X, a) = (cos a, 0, -sin a), rotY(Z, a) = (sin a, 0, cos a).
fn rotY(v: vec3f, a: f32) -> vec3f { let c = cos(a); let s = sin(a); return vec3f(c * v.x + s * v.z, v.y, -s * v.x + c * v.z); }
fn halfHeight(kind: f32) -> f32 { return select(CUBE_H, PUCK_H, kind > 0.5); }
fn halfWidth(kind: f32) -> f32 { return select(CUBE_H, PUCK_R, kind > 0.5); }
`;

// --- Simulation : tâche (cible de la pince) puis IK FABRIK contrainte ------------------------------
const simulationCode = /* wgsl */ `
// Hauteur empilée sous l'objet k dans sa tour : objets de même sorte triés avant lui.
fn stackBelow(k: i32) -> f32 {
  let kind = objIn(k).w;
  var below = 0.0;
  for (var j = 0; j < k; j++) {
    let other = objIn(j).w;
    if (abs(other - kind) < 0.5) { below += 2.0 * halfHeight(other); }
  }
  return below;
}
fn pickAt(k: i32) -> vec3f { let o = objIn(k); return vec3f(o.x, halfHeight(o.w), o.y); }
fn dropAt(k: i32) -> vec3f {
  let o = objIn(k);
  let tower = TOWER[i32(o.w + 0.5)];
  return vec3f(tower.x, stackBelow(k) + halfHeight(o.w), tower.y);
}
// Rotation du poignet (relative au plan du bras) qui aligne les doigts sur les faces de l'objet, puis
// sur les axes de la tour.
fn rollPick(k: i32) -> f32 { return wrapQuarter(objIn(k).z - yawOf(pickAt(k))); }
fn rollDrop(k: i32) -> f32 { return wrapQuarter(-yawOf(dropAt(k))); }
// Transfert en coordonnées cylindriques autour de la base (le bras tourne au lieu de couper droit),
// avec un arc de hauteur lift.
fn travel(a: vec3f, b: vec3f, u: f32, lift: f32) -> vec3f {
  let s = smooth01(u);
  let ya = yawOf(a);
  let yaw = ya + wrapPi(yawOf(b) - ya) * s;
  let r = mix(length(a.xz), length(b.xz), s);
  return vec3f(r * sin(yaw), mix(a.y, b.y, s) + lift * sin(PI * clamp(u, 0.0, 1.0)), r * cos(yaw));
}

// Tâche à l'instant t : pointe de la pince, rotation du poignet, ouverture (1 ouverte), objet tenu.
struct Task { tip: vec3f, roll: f32, grip: f32, held: f32, heldYaw: f32, c: f32, open: f32 };
fn task(time: f32) -> Task {
  let n = objCount();
  let clock = max(select(time - START_DELAY, clockOverride(), clockOverride() >= 0.0), 0.0);
  let c = clock / CYCLE;
  let k = i32(floor(c));
  let u = c - floor(c);
  var start = HOME;
  var rollStart = 0.0;
  if (k > 0 && k <= n) { start = dropAt(k - 1) + UP * HOVER; rollStart = rollDrop(k - 1); }
  var T: Task;
  T.c = c;
  T.held = -1.0;
  T.heldYaw = 0.0;
  T.grip = 1.0;
  T.open = 0.07;
  if (k >= n) {
    // plus d'objet : retour au repos
    let s = select(1.0, clamp(u * CYCLE / 1.6, 0.0, 1.0), k == n);
    T.tip = travel(start, HOME, s, 0.05);
    T.roll = mix(rollStart, 0.0, smooth01(s));
    return T;
  }
  let o = objIn(k);
  let P = pickAt(k);
  let D = dropAt(k);
  let Ph = P + UP * HOVER;
  let Dh = D + UP * HOVER;
  let rg = rollPick(k);
  let rd = rollDrop(k);
  var tip = P;
  var roll = rg;
  var grip = 0.0;
  var held = true;
  if (u < PHASE[0]) {
    let s = u / PHASE[0];
    tip = travel(start, Ph, s, 0.06);
    roll = mix(rollStart, rg, smooth01(s));
    grip = 1.0;
    held = false;
  } else if (u < PHASE[1]) {
    tip = mix(Ph, P, smooth01((u - PHASE[0]) / (PHASE[1] - PHASE[0])));
    grip = 1.0;
    held = false;
  } else if (u < PHASE[2]) {
    let s = (u - PHASE[1]) / (PHASE[2] - PHASE[1]);
    grip = 1.0 - smooth01(s);
    held = s > 0.6;
  } else if (u < PHASE[3]) {
    tip = mix(P, Ph, smooth01((u - PHASE[2]) / (PHASE[3] - PHASE[2])));
  } else if (u < PHASE[4]) {
    let s = (u - PHASE[3]) / (PHASE[4] - PHASE[3]);
    tip = travel(Ph, Dh, s, 0.1);
    roll = mix(rg, rd, smooth01(s));
  } else if (u < PHASE[5]) {
    tip = mix(Dh, D, smooth01((u - PHASE[4]) / (PHASE[5] - PHASE[4])));
    roll = rd;
  } else if (u < PHASE[6]) {
    let s = (u - PHASE[5]) / (PHASE[6] - PHASE[5]);
    tip = D;
    roll = rd;
    grip = smooth01(s);
    held = s < 0.4;
  } else {
    tip = mix(D, Dh, smooth01((u - PHASE[6]) / (PHASE[7] - PHASE[6])));
    roll = rd;
    grip = 1.0;
    held = false;
  }
  T.tip = tip;
  T.roll = roll;
  T.grip = grip;
  T.open = mix(halfWidth(o.w), 0.07, grip);
  if (held) {
    // l'objet tourne avec la pince : lacet + (angle des doigts - angle des doigts à la prise)
    T.held = f32(k);
    T.heldYaw = o.z + (yawOf(tip) + roll) - (yawOf(P) + rg);
  }
  return T;
}

// Objet j : sur la table, tenu par la pince ou dans sa tour ; (centre, lacet), y = -10 : absent.
fn objectPose(j: i32, T: Task) -> vec4f {
  if (j >= objCount()) { return vec4f(0.0, -10.0, 0.0, 0.0); }
  let o = objIn(j);
  if (abs(T.held - f32(j)) < 0.5) { return vec4f(T.tip, T.heldYaw); }
  let k = i32(floor(T.c));
  if (j < k || (j == k && T.c - floor(T.c) >= PHASE[5])) {
    let P = pickAt(j);
    let D = dropAt(j);
    return vec4f(D, o.z + (yawOf(D) + rollDrop(j)) - (yawOf(P) + rollPick(j)));
  }
  return vec4f(pickAt(j), o.z);
}

fn safeDir(v: vec2f) -> vec2f { let l = length(v); return select(vec2f(0.0, 1.0), v / l, l > 1e-6); }
// FABRIK plan à trois segments depuis la pose de repos, en demi-itérations (passes). Passe arrière :
// la chaîne part de la cible et se tire vers l'épaule ; passe avant : l'épaule est remise en place et
// chaque segment repart vers sa nouvelle position, son angle relatif borné par les limites.
fn solveChain(goal: vec2f, passes: i32) -> array<vec2f, 4> {
  var p: array<vec2f, 4>;
  p[0] = SHOULDER;
  var a = 0.0;
  for (var i = 0; i < 3; i++) {
    a += REST[i];
    p[i + 1] = p[i] + dirOf(a) * LEN[i];
  }
  for (var step = 0; step < passes; step++) {
    if ((step & 1) == 0) {
      p[3] = goal;
      for (var i = 2; i >= 0; i--) { p[i] = p[i + 1] + safeDir(p[i] - p[i + 1]) * LEN[i]; }
      continue;
    }
    p[0] = SHOULDER;
    var parent = 0.0;
    for (var i = 0; i < 3; i++) {
      let d = p[i + 1] - p[i];
      let angle = parent + clamp(wrapPi(atan2(d.x, d.y) - parent), LIM_LO[i], LIM_HI[i]);
      p[i + 1] = p[i] + dirOf(angle) * LEN[i];
      parent = angle;
    }
  }
  return p;
}

// Buffer 0 (8 × 7) : lignes 0 (solution) et 1..5 (fantômes : repos, passe arrière, première
// itération, passe arrière, deuxième itération), colonnes 0 épaule, 1 coude, 2 poignet,
// 3 articulation du poignet (cible de l'IK) ; ligne 0 : colonne 4 pointe atteinte (w : angle des
// doigts), 5 (lacet du bras, demi-ouverture, objet tenu, erreur de l'IK), 6 pointe visée.
// Ligne 6 : objets (centre, lacet).
fn pose(pos: vec2f, frame: u32, time: f32) -> vec4f {
  let cell = vec2i(pos);
  let T = task(time);
  if (cell.y == 6) { return objectPose(cell.x, T); }
  let yaw = yawOf(T.tip);
  let er = vec3f(sin(yaw), 0.0, cos(yaw));
  let goalW = T.tip + UP * TOOL;
  let goal = vec2f(length(goalW.xz), goalW.y);
  var p = solveChain(goal, select(cell.y - 1, FINAL_PASSES, cell.y == 0));
  if (cell.y == 0) {
    if (cell.x == 4) { return vec4f(er * p[3].x + UP * (p[3].y - TOOL), yaw + T.roll); }
    if (cell.x == 5) { return vec4f(yaw, T.open, T.held, distance(p[3], goal)); }
    if (cell.x == 6) { return vec4f(T.tip, 0.0); }
  }
  let j = min(cell.x, 3);
  return vec4f(er * p[j].x + UP * p[j].y, 0.0);
}
`;

// --- ImplicitSurface : bras, objets et sol --------------------------------------------------------
const surfaceCode = /* wgsl */ `${common}
const SUN = ${wgslVec(SUN)};
const SUN_RAD = ${wgslVec(SUN_COLOR.map(c => c * SUN_INTENSITY / Math.PI))};
const HORIZON = ${wgslVec(HORIZON)};
const ZENITH = ${wgslVec(ZENITH)};
const UNDER = ${wgslVec(UNDER)};
const GLOW = ${wgslVec(GLOW)};
const GHOST_COLOR = array<vec3f, 5>(vec3f(0.5, 0.5, 0.55), vec3f(0.7, 0.2, 0.95), vec3f(0.35, 0.35, 1.0), vec3f(0.15, 0.65, 1.0), vec3f(0.2, 0.95, 0.85));

fn J(row: i32, j: i32) -> vec3f { return gridLoad(0u, vec2i(j, row)).xyz; }
// Pose du bras : épaule s, coude e, poignet w, articulation du poignet W, pointe, angle des doigts,
// repère du plan du bras (er vers la cible, n normale), demi-ouverture, erreur, pointe visée.
struct Arm { s: vec3f, e: vec3f, w: vec3f, W: vec3f, tip: vec3f, phi: f32, yaw: f32, open: f32, err: f32, er: vec3f, n: vec3f, aim: vec3f };
fn arm() -> Arm {
  let info = gridLoad(0u, vec2i(5, 0));
  let tip = gridLoad(0u, vec2i(4, 0));
  let yaw = info.x;
  return Arm(J(0, 0), J(0, 1), J(0, 2), J(0, 3), tip.xyz, tip.w, yaw, info.y, info.w,
    vec3f(sin(yaw), 0.0, cos(yaw)), vec3f(cos(yaw), 0.0, -sin(yaw)), J(0, 6));
}
// Coordonnées dans le plan du bras : (horizontal vers la cible, hauteur).
fn inPlane(A: Arm, v: vec3f) -> vec2f { return vec2f(dot(v, A.er), v.y); }

fn stick(p: vec3f, a: vec3f, b: vec3f, ra: f32, rb: f32) -> f32 {
  let pa = p - a; let ba = b - a;
  let h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-8), 0.0, 1.0);
  return length(pa - ba * h) - mix(ra, rb, h);
}
// Cylindre d'axe unitaire axis centré en c, rayon r, demi-longueur h.
fn cylinder(p: vec3f, c: vec3f, axis: vec3f, r: f32, h: f32) -> f32 {
  let w = p - c;
  let a = dot(w, axis);
  let d = vec2f(length(w - axis * a) - r, abs(a) - h);
  return min(max(d.x, d.y), 0.0) + length(max(d, vec2f(0.0)));
}
fn roundBox(q: vec3f, b: vec3f, r: f32) -> f32 {
  let d = abs(q) - b + r;
  return length(max(d, vec3f(0.0))) + min(max(d.x, max(d.y, d.z)), 0.0) - r;
}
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
// Arc de rayon R autour de c dans le plan du bras, des angles a0 à a1 (depuis la verticale).
fn arc(p: vec3f, c: vec3f, A: Arm, R: f32, a0: f32, a1: f32, th: f32) -> f32 {
  let w = p - c;
  let q = inPlane(A, w);
  let off = dot(w, A.n);
  if (abs(wrapPi(atan2(q.x, q.y) - 0.5 * (a0 + a1))) <= 0.5 * (a1 - a0)) {
    return length(vec2f(length(q) - R, off)) - th;
  }
  return min(length(vec3f(q - dirOf(a0) * R, off)), length(vec3f(q - dirOf(a1) * R, off))) - th;
}

// Robot industriel. y : 1 orange, 2 gris foncé, 3 aluminium.
fn robot(p: vec3f, A: Arm) -> vec3f {
  var dark = cylinder(p, vec3f(0.0, 0.03, 0.0), UP, 0.15, 0.03) - 0.005;
  var orange = cylinder(p, vec3f(0.0, 0.135, 0.0), UP, 0.105, 0.065) - 0.01;
  // colonne de l'épaule, tournée avec la base (z local vers la cible)
  let qt = rotY(p, -A.yaw);
  orange = min(orange, roundBox(qt - vec3f(0.0, 0.255, -0.01), vec3f(0.07, 0.075, 0.085), 0.02));
  dark = min(dark, cylinder(p, A.s, A.n, 0.075, 0.1) - 0.005);
  dark = min(dark, cylinder(p, A.e, A.n, 0.058, 0.08) - 0.004);
  dark = min(dark, cylinder(p, A.w, A.n, 0.042, 0.06) - 0.003);
  dark = min(dark, cylinder(p, A.W, A.n, 0.032, 0.045) - 0.003);
  orange = min(orange, stick(p, A.s, A.e, 0.062, 0.05));
  orange = min(orange, stick(p, A.e, A.w, 0.046, 0.036));
  orange = min(orange, stick(p, A.w, A.W, 0.032, 0.03));
  // poignet tournant, paume et doigts dans le repère des doigts (x : axe de fermeture)
  var alu = cylinder(p, A.W - UP * 0.045, UP, 0.028, 0.035) - 0.002;
  let g = rotY(p - A.tip, -A.phi);
  alu = min(alu, roundBox(g - vec3f(0.0, 0.066, 0.0), vec3f(0.085, 0.014, 0.022), 0.004));
  alu = min(alu, roundBox(vec3f(abs(g.x) - A.open - 0.007, g.y - 0.016, g.z), vec3f(0.007, 0.036, 0.018), 0.002));
  var res = vec3f(orange, 1.0, 0.0);
  if (dark < res.x) { res = vec3f(dark, 2.0, 0.0); }
  if (alu < res.x) { res = vec3f(alu, 3.0, 0.0); }
  return res;
}
// Armature : os de la base à l'épaule, du bras, de l'avant-bras, du poignet et de la pince, rotules
// (y : 6 os, 7 articulations).
fn skeleton(p: vec3f, A: Arm) -> vec3f {
  var bones = min(bone(p, vec3f(0.0), A.s), bone(p, A.s, A.e));
  bones = min(bones, min(bone(p, A.e, A.w), bone(p, A.w, A.W)));
  bones = min(bones, bone(p, A.W, A.tip));
  var joints = min(length(p - A.s) - 0.024, length(p - A.e) - 0.021);
  joints = min(joints, min(length(p - A.w) - 0.018, length(p - A.W) - 0.016));
  joints = min(joints, length(p - A.tip) - 0.011);
  return select(vec3f(bones, 6.0, 0.0), vec3f(joints, 7.0, 0.0), joints < bones);
}
// Aides de l'IK (vue squelette) : y 8 fantôme (z : itération), 9 limites, 10 atteignabilité, 11 cible.
fn ikHelpers(p: vec3f, A: Arm) -> vec3f {
  var res = vec3f(1e3, 8.0, 0.0);
  if (ghostsOn()) {
    for (var row = 1; row <= GHOSTS; row++) {
      let a = J(row, 0);
      let b = J(row, 1);
      let c = J(row, 2);
      let d = J(row, 3);
      var g = min(stick(p, a, b, 0.008, 0.008), min(stick(p, b, c, 0.008, 0.008), stick(p, c, d, 0.008, 0.008)));
      g = min(g, min(min(length(p - a), length(p - b)), min(length(p - c), length(p - d))) - 0.015);
      if (g < res.x) { res = vec3f(g, 8.0, f32(row)); }
    }
  }
  // arcs des limites : épaule depuis la verticale, coude et poignet depuis le segment précédent
  let d0 = inPlane(A, A.e - A.s);
  let d1 = inPlane(A, A.w - A.e);
  let a0 = atan2(d0.x, d0.y);
  let a1 = atan2(d1.x, d1.y);
  var lim = arc(p, A.s, A, 0.11, LIM_LO[0], LIM_HI[0], 0.004);
  lim = min(lim, arc(p, A.e, A, 0.085, a0 + LIM_LO[1], a0 + LIM_HI[1], 0.0035));
  lim = min(lim, arc(p, A.w, A, 0.065, a1 + LIM_LO[2], a1 + LIM_HI[2], 0.003));
  if (lim < res.x) { res = vec3f(lim, 9.0, 0.0); }
  // enveloppe : arc de portée maximale dans le plan du bras et cercle horizontal à l'épaule
  let sh = vec3f(0.0, SHOULDER.y, 0.0);
  var reach = arc(p, sh, A, REACH, LIM_LO[0], LIM_HI[0], 0.003);
  reach = min(reach, length(vec2f(length(p.xz) - REACH, p.y - SHOULDER.y)) - 0.003);
  if (reach < res.x) { res = vec3f(reach, 10.0, 0.0); }
  // cible : croix sur la pointe visée, anneau sur l'articulation du poignet visée
  let t = A.aim;
  var aim = min(stick(p, t - vec3f(0.05, 0.0, 0.0), t + vec3f(0.05, 0.0, 0.0), 0.004, 0.004),
    stick(p, t - vec3f(0.0, 0.0, 0.05), t + vec3f(0.0, 0.0, 0.05), 0.004, 0.004));
  let wt = p - t - UP * TOOL;
  aim = min(aim, length(vec2f(length(wt.xz) - 0.035, wt.y)) - 0.004);
  if (aim < res.x) { res = vec3f(aim, 11.0, 0.0); }
  return res;
}
// Objets : cubes (y 4) et palets (y 5), z : indice.
fn objects(p: vec3f) -> vec3f {
  var res = vec3f(1e3, 4.0, 0.0);
  for (var j = 0; j < 8; j++) {
    let o = gridLoad(0u, vec2i(j, 6));
    if (o.y < -1.0) { continue; }
    let q = rotY(p - o.xyz, -o.w);
    let isPuck = gridInput(u32(j)).w > 0.5;
    var d = roundBox(q, vec3f(CUBE_H), 0.005);
    if (isPuck) { d = cylinder(q, vec3f(0.0), UP, PUCK_R - 0.004, PUCK_H - 0.004) - 0.004; }
    if (d < res.x) { res = vec3f(d, select(4.0, 5.0, isPuck), f32(j)); }
  }
  return res;
}
// Tout sauf le sol ; y = -1 : borne loin du bras. Sans helpers, les aides de l'IK sont omises (elles
// ne portent pas d'ombre).
fn things(p: vec3f, helpers: bool) -> vec3f {
  let bound = length(p - vec3f(0.0, 0.4, 0.0)) - 1.45;
  if (bound > 0.1) { return vec3f(bound, -1.0, 0.0); }
  let A = arm();
  var res = objects(p);
  var body: vec3f;
  if (skeletonMode()) {
    body = skeleton(p, A);
    if (helpers) {
      let h = ikHelpers(p, A);
      if (h.x < body.x) { body = h; }
    }
  } else {
    body = robot(p, A);
  }
  if (body.x < res.x) { res = body; }
  return res;
}
// Scène complète : y = 0 pour le sol.
fn mapAll(p: vec3f) -> vec3f {
  let t = things(p, true);
  return select(vec3f(p.y, 0.0, 0.0), t, t.x < p.y);
}
fn mapDist(p: vec3f) -> f32 { return mapAll(p).x; }
fn sdf(p: vec3f, time: f32) -> f32 { return mapDist(p); }

// --- Couleurs : (couleur, rugosité) ; w > 1 : métal de rugosité w - 1 ; w < 0 : sans éclairage ----
fn hash2(q: vec2f) -> f32 { return fract(sin(dot(q, vec2f(127.1, 311.7))) * 43758.5453); }
fn vnoise(x: vec2f) -> f32 {
  let i = floor(x); let f = fract(x); let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash2(i), hash2(i + vec2f(1.0, 0.0)), u.x), mix(hash2(i + vec2f(0.0, 1.0)), hash2(i + vec2f(1.0, 1.0)), u.x), u.y);
}
fn line(d: f32, w: f32) -> f32 { return 1.0 - smoothstep(w, w * 1.6, abs(d)); }
fn floorColor(p: vec3f) -> vec4f {
  let grid = abs(fract(p.xz * 4.0 + 0.5) - 0.5) / 4.0;
  var col: vec3f;
  if (skeletonMode()) {
    col = mix(vec3f(0.2), vec3f(0.3), line(min(grid.x, grid.y), 0.003));
  } else {
    let n = 0.6 * vnoise(p.xz * 3.0) + 0.4 * vnoise(p.xz * 17.0);
    col = mix(vec3f(0.33, 0.33, 0.32), vec3f(0.46, 0.45, 0.43), n);
    col = mix(col, vec3f(0.24), line(min(grid.x, grid.y), 0.002));
  }
  // zone de travail : cercle jaune pointillé de la portée de la pince
  let r = length(p.xz);
  let dash = step(0.5, fract(atan2(p.x, p.z) * 18.0 / PI));
  col = mix(col, vec3f(0.95, 0.75, 0.05), line(r - FLOOR_REACH, 0.006) * dash);
  // emplacements des tours : carré rouge (cubes) et bleu (palets)
  for (var i = 0; i < 2; i++) {
    let q = abs(p.xz - TOWER[i]);
    let edge = max(q.x, q.y) - 0.075;
    col = mix(col, select(vec3f(0.75, 0.12, 0.08), vec3f(0.1, 0.3, 0.8), i == 1), line(edge, 0.006));
  }
  return vec4f(col, 0.85);
}
fn surfaceColor(p: vec3f) -> vec4f {
  let hit = mapAll(p);
  let id = hit.y;
  if (id < 0.5) { return floorColor(p); }
  if (id < 1.5) { return vec4f(0.95, 0.3, 0.025, 0.35); }
  if (id < 2.5) { return vec4f(0.05, 0.05, 0.06, 0.5); }
  if (id < 3.5) { return vec4f(0.86, 0.87, 0.9, 1.22); }
  if (id < 4.5) { return vec4f(0.75, 0.07, 0.05, 0.4); }
  if (id < 5.5) { return vec4f(0.06, 0.22, 0.78, 0.3); }
  if (id < 6.5) { return vec4f(0.85, 0.82, 0.75, 0.45); }
  if (id < 7.5) { return vec4f(0.95, 0.62, 0.18, 0.35); }
  if (id < 8.5) { return vec4f(GHOST_COLOR[clamp(i32(hit.z) - 1, 0, 4)], -1.0); }
  if (id < 9.5) { return vec4f(0.2, 0.95, 0.4, -1.0); }
  if (id < 10.5) { return vec4f(0.95, 0.78, 0.15, -1.0); }
  // cible : verte atteinte, rouge hors d'atteinte
  return vec4f(select(vec3f(0.2, 1.0, 0.3), vec3f(1.0, 0.15, 0.1), arm().err > 0.002), -1.0);
}
fn attributes(p: vec3f, time: f32) -> vec4f {
  let m = surfaceColor(p);
  return vec4f(m.xyz, select(m.w, 0.5, m.w < 0.0));
}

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
    let h = things(ro + rd * t, false);
    // loin du bras (y = -1), la distance n'est qu'une borne : elle n'assombrit pas la pénombre
    if (h.y > -0.5) { res = min(res, 10.0 * h.x / t); }
    t += clamp(h.x, 0.005, 0.2);
    if (res < 0.003 || t > 3.0) { break; }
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
fn sky(rd: vec3f, time: f32, uv: vec2f) -> vec3f { return skyColor(rd); }
fn shade(p: vec3f, n: vec3f, rd: vec3f, t: f32, time: f32, uv: vec2f) -> vec3f {
  let m = surfaceColor(p);
  let ndl = max(dot(n, SUN), 0.0);
  if (m.w < 0.0) { return m.xyz * (0.55 + 0.45 * ndl); }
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
  let ambient = mix(vec3f(0.14, 0.13, 0.12), 0.45 * HORIZON + 0.55 * ZENITH, 0.5 + 0.5 * n.y);
  let diffuse = select(m.xyz, vec3f(0.0), metal);
  var col = diffuse * (SUN_RAD * ndl * sha + ambient * occ) + SUN_RAD * spec * sha;
  let env = f0 + (1.0 - f0) * pow(1.0 - ndv, 5.0);
  col += skyColor(reflect(rd, n)) * env * occ * (1.0 - 0.7 * rough);
  let haze = 1.0 - exp(-pow(length((p - cameraEye()).xz) / 14.0, 4.0));
  return mix(col, skyColor(normalize(vec3f(rd.x, 0.01, rd.z))), haze);
}
`;

// --- Objets à trier ----------------------------------------------------------------------------
// Les variables locales sont déclarées sans valeur (`let a, b;`) : le moteur de script garde alors
// leur portée, alors qu'une déclaration initialisée devient une variable du script.
const makeObjects = seedValue => {
  let rand, list, kinds, swap, kept, tries, angle, radius, x, z;
  rngState = seedValue;
  rand = () => {
    rngState += 1;
    rngValue = Math.sin(rngState * 12.9898 + 4.1414) * 43758.5453;
    return rngValue - Math.floor(rngValue);
  };
  // autant de cubes que de palets, dans un ordre mélangé
  kinds = Array.from({ length: N_OBJECTS }, (_, i) => i % 2);
  for (let i = kinds.length - 1; i > 0; i--) {
    swap = Math.floor(rand() * (i + 1));
    kept = kinds[i];
    kinds[i] = kinds[swap];
    kinds[swap] = kept;
  }
  list = [];
  tries = 0;
  while (list.length < N_OBJECTS && tries < 2000) {
    tries += 1;
    angle = (rand() - 0.5) * 2.9;
    radius = WORK_MIN + (WORK_MAX - WORK_MIN) * rand();
    x = radius * Math.sin(angle);
    z = radius * Math.cos(angle);
    if (list.every(o => Math.hypot(o.x - x, o.z - z) > 0.15)) {
      list.push({ x, z, yaw: rand() * Math.PI, kind: kinds[list.length] });
    }
  }
  return list;
};

skeletonView = VIEW === "squelette";
ptView = VIEW === "path tracing";
ghosts = true;
commandMode = false;
commandClock = 0;
nextKind = 0;
seed = SEED ?? Math.floor(Math.random() * 1e6);
sortedObjects = makeObjects(seed);
objectList = sortedObjects;

const viewIndex = () => ptView ? 2 : skeletonView ? 1 : 0;
const armInputs = () => {
  let values, item;
  values = [];
  for (let k = 0; k < 8; k++) {
    item = objectList[k];
    values.push(...(item ? [item.x, item.z, item.yaw, item.kind] : [0, 0, 0, 0]));
  }
  return [...values, objectList.length, commandMode ? commandClock : -1, viewIndex(), ghosts ? 1 : 0];
};

robotSim = new Simulation({
  code: common + simulationCode,
  passes: [{ name: "pose", width: 8, height: 7 }],
  width: 8,
  height: 7,
  rate: RATE,
  stateless: true,
  inputs: armInputs(),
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
robotMaterial = new StandardSurface();
robotMaterial.base_color = tint.out;
robotMaterial.metalness = metal.out;
robotMaterial.specular_roughness = channels.outw - metal.out;

workcell = new ImplicitSurface({
  simulation: robotSim,
  sdf: surfaceCode,
  // la boîte suit la caméra : sol sans bord
  bounds: { min: [-12, -0.05, -12], max: [12, 3, 12] },
  follow: true,
  maxSteps: 200,
  precision: 0.0004,
  stepScale: 0.9,
  normalEpsilon: 0.0004,
  material: robotMaterial,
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

// --- Horloge : la barre de temps couvre le tri complet, retour au repos compris --------------------
const clockKeys = () => [{ time: 0, visible: false }, { time: Math.ceil((START_DELAY + N_OBJECTS * CYCLE + 2) * TC), visible: false }];
clockKeeper = new Sphere({ radius: 0.01, translate: [0, -1, 0], visible: false, visibilityKeyframes: clockKeys() });

const applyView = () => {
  render.backend = ptView ? "pathtracing" : "raster";
  render.depth = 6;
  render.denoise = ptView;
};
const CAMERA = { eye: [1.45, 1.05, 1.8], target: [0, 0.28, 0], fov: 38, projection: "perspective" };

render.environment = true;
render.tonemap = "acesFilmic";
render.resolution = mobile ? 256 : "1280x720";
applyView();
await setTime(STILL * TC);
setCamera(CAMERA);
await render(ptView ? PT_SAMPLES : 1);
// Export (décommenter) :
// await save(`ik-bras-robot-${VIEW.replace(" ", "-")}.png`);
// await video("ik-bras-robot.mp4", { start: 0, end: timeline().end, fps: TC });

// --- Interface : vue, fantômes, mode Commande, nouveau tri, aide -----------------------------------
const VIEWS = ["atelier", "squelette", "path tracing"];
const VIEW_LABELS = ["Atelier", "Squelette", "Path tracing"];
const currentView = () => ptView ? "path tracing" : skeletonView ? "squelette" : "atelier";
const setView = viewName => {
  skeletonView = viewName === "squelette";
  ptView = viewName === "path tracing";
  viewChoice.value = VIEW_LABELS[VIEWS.indexOf(viewName)];
  robotSim.inputs = armInputs();
  applyView();
};
const toggleGhosts = () => {
  ghosts = !ghosts;
  ghostButton.active = ghosts;
  robotSim.inputs = armInputs();
};
const toggleCommand = () => {
  commandMode = !commandMode;
  commandButton.active = commandMode;
  objectList = commandMode ? [] : sortedObjects;
  commandClock = 0;
  nextKind = 0;
  robotSim.inputs = armInputs();
};
const newSort = () => {
  seed = Math.floor(Math.random() * 1e6);
  sortedObjects = makeObjects(seed);
  if (commandMode) toggleCommand();
  else {
    objectList = sortedObjects;
    robotSim.inputs = armInputs();
  }
  log(`Tri : graine ${seed}`);
};

viewChoice = addChoice("Vue", VIEW_LABELS, label => setView(VIEWS[VIEW_LABELS.indexOf(label)]));
viewChoice.value = VIEW_LABELS[VIEWS.indexOf(currentView())];
ghostButton = addButton("Fantômes", () => toggleGhosts());
ghostButton.active = ghosts;
commandButton = addButton("Commande", () => toggleCommand());
addButton("Nouveau tri", () => newSort());
addText(`Bras robotique : chaque pose est calculée par cinématique inverse (FABRIK).
La pince reste verticale ; l'IK place le poignet au-dessus d'elle avec trois segments
(bras, avant-bras, poignet), chaque angle borné par sa limite.

Play (barre de temps) : tri des cubes (tour rouge) et des palets (tour bleue)
Vue Squelette : os, arcs verts des limites angulaires, enveloppe jaune de portée,
  cible (verte atteinte, rouge hors d'atteinte)
Fantômes : étapes du solveur depuis la pose de repos (gris) : passe arrière depuis
  la cible (violet), première itération (bleu), passe arrière, deuxième itération (cyan)
Commande : chaque clic au sol pose un objet que le bras va trier
Nouveau tri : autres objets
Touches : V vue · G fantômes · C commande · N nouveau tri
(un clic sur ce panneau le replie)`);

onKey(event => {
  if (event.type !== "down" || event.repeat) return;
  if (event.code === "KeyV") setView(VIEWS[(VIEWS.indexOf(currentView()) + 1) % VIEWS.length]);
  else if (event.code === "KeyG") toggleGhosts();
  else if (event.code === "KeyC") toggleCommand();
  else if (event.code === "KeyN") newSort();
  else return;
  event.preventDefault();
});
// Mode Commande : le clic vise le sol ; le point est ramené dans la zone de travail, loin des tours
// et des objets qui attendent.
onClick(({ ray }) => {
  let t, x, z, r, waiting;
  if (!commandMode || ray.direction[1] > -1e-4 || objectList.length >= 8) return;
  t = -ray.origin[1] / ray.direction[1];
  x = ray.origin[0] + t * ray.direction[0];
  z = ray.origin[2] + t * ray.direction[2];
  r = Math.hypot(x, z);
  if (r < 1e-3) return;
  r = Math.min(Math.max(r, WORK_MIN), WORK_MAX) / r;
  x *= r;
  z *= r;
  waiting = objectList.slice(Math.floor(commandClock / CYCLE));
  if (TOWERS.some(tw => Math.hypot(tw[0] - x, tw[1] - z) < 0.15)) return;
  if (waiting.some(o => Math.hypot(o.x - x, o.z - z) < 0.11)) return;
  objectList = [...objectList, { x, z, yaw: Math.random() * Math.PI, kind: nextKind }];
  nextKind = 1 - nextKind;
  robotSim.inputs = armInputs();
});
onFrame(({ dt }) => {
  // mode Commande : l'horloge de tâche avance jusqu'à la fin du dernier objet, puis attend
  if (!commandMode || commandClock >= objectList.length * CYCLE) return;
  commandClock = Math.min(commandClock + dt, objectList.length * CYCLE);
  robotSim.inputs = armInputs();
});
