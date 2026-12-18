// Pieuvre posée sur un rocher : ses huit tentacules (vingt segments chacun) sont placées par
// cinématique inverse FABRIK avec collisions. Deux tentacules s'enroulent autour du rocher, les autres
// se tendent vers les poissons qui passent à leur portée, ou vers l'appât déposé d'un clic.
// Une Simulation GPU sans état calcule les cibles et les huit IK à chaque instant, une seule
// ImplicitSurface (SDF WGSL) dessine la pieuvre, les poissons, les rochers et le fond.
// npm run script -- examples/scripts/ik-pieuvre.js --out renders/ik-pieuvre
//
// - IK : chaîne de N_SEG segments de la base (anneau sous le manteau) à la pointe. Passe arrière
//   depuis la cible, puis passe avant depuis la base où chaque articulation est repoussée hors du
//   rocher et au-dessus du fond (rayon de la tentacule compris) : la chaîne glisse sur l'obstacle au
//   lieu de le traverser, ce qui l'enroule autour du rocher. ITERATIONS itérations depuis une pose de
//   repos (tentacule pendante), à chaque instant.
// - Cibles : tentacules d'ancrage (k = 2, 5) : points du bas du rocher, vers l'avant ; les autres :
//   balancement au repos, mêlé à la position du poisson (ou de l'appât) le plus attirant, selon sa
//   distance à la base et son côté (chaque tentacule ne chasse que devant elle).
// - Vues (liste Vue) : « pieuvre » (raster sous-marin : caustiques, brume, rayons), « squelette »
//   (chaînes d'articulations, cibles, lignes de visée, sphère de collision du rocher), « path
//   tracing » (rendu physique, eau claire).
// - Appât : chaque clic au fond y dépose une crevette lumineuse que les tentacules proches attrapent.
// Touches : V vue suivante, A retirer l'appât.
const mobile = capabilities()?.mobile === true;
const VIEW = "pieuvre"; // vue de départ : "pieuvre", "squelette" ou "path tracing"
const TC = 24;
const RATE = 60;
const DURATION = 30; // secondes de la barre de temps (lecture en boucle)
const STILL = 11.4; // instant de l'image fixe
const PT_SAMPLES = 128;
const N_SEG = 20;
const SEG = 0.05; // tentacules de 1 m
const ITERATIONS = 14;
const ROCK = [0, 0.28, 0];
const ROCK_R = 0.45;

// --- Lumière sous-marine : partagée par le raster, la DomeLight et la DistantLight -----------------
const SUN = [0.25, 1, 0.15].map((v, _, a) => v / Math.hypot(...a));
const SUN_COLOR = [0.75, 0.95, 1];
const SUN_INTENSITY = 2.2;
const DEEP = [0.01, 0.06, 0.1];
const SHALLOW = [0.1, 0.38, 0.5];
const wgslVec = v => `vec3f(${v.map(c => c.toFixed(5)).join(", ")})`;

// --- Code commun -----------------------------------------------------------------------------------
// inputs : [0..2] appât (x, y, z), [3] appât présent, [4] vue (0 pieuvre, 1 squelette, 2 path tracing).
const common = /* wgsl */ `
const PI: f32 = 3.14159265;
const UP = vec3f(0.0, 1.0, 0.0);
const N_SEG: i32 = ${N_SEG};
const SEG: f32 = ${SEG.toFixed(4)};
const ITERATIONS: i32 = ${ITERATIONS};
const ROCK = ${wgslVec(ROCK)};
const ROCK_R: f32 = ${ROCK_R.toFixed(4)};
fn lure() -> vec4f { return gridInput(0u); }
fn skeletonMode() -> bool { let m = gridInput(1u).x; return m > 0.5 && m < 1.5; }
fn rotY(v: vec3f, a: f32) -> vec3f { let c = cos(a); let s = sin(a); return vec3f(c * v.x + s * v.z, v.y, -s * v.x + c * v.z); }
fn safeNorm(v: vec3f) -> vec3f { let l = length(v); return select(UP, v / l, l > 1e-6); }
// Rayon de la tentacule au point s (0 base, 1 pointe).
fn tentacleRadius(s: f32) -> f32 { return mix(0.05, 0.005, pow(clamp(s, 0.0, 1.0), 0.75)); }
`;

// --- Simulation : manteau, poissons, cibles, puis FABRIK avec collisions --------------------------
const simulationCode = /* wgsl */ `
// Manteau : centre de l'anneau des tentacules sur le rocher (xyz) et lacet (w).
fn hub(t: f32) -> vec4f {
  let c = ROCK + vec3f(0.03 * sin(0.4 * t), ROCK_R + 0.1 + 0.02 * sin(1.3 * t), 0.02 * cos(0.33 * t));
  return vec4f(c, 0.35 * sin(0.21 * t));
}
fn tentacleAngle(k: i32, H: vec4f) -> f32 { return H.w + 2.0 * PI * (f32(k) + 0.5) / 8.0; }
fn baseOf(k: i32, H: vec4f) -> vec3f {
  let a = tentacleAngle(k, H);
  return H.xyz + vec3f(0.11 * sin(a), -0.06, 0.11 * cos(a));
}
// Poisson f : tourne autour du rocher en s'approchant et s'éloignant ; (position, cap).
fn fish(f: i32, t: f32) -> vec4f {
  let ph = f32(f) * 2.1;
  let dir = select(1.0, -1.0, f == 1);
  let w = (0.22 + 0.05 * f32(f)) * dir;
  let ang = w * t + ph;
  let radius = 1.1 + 0.42 * sin(0.37 * t + 1.7 * ph);
  let pos = vec3f(ROCK.x + radius * cos(ang), 0.5 + 0.3 * sin(0.5 * t + ph), ROCK.z + radius * sin(ang));
  // cap : tangente au cercle dans le sens de la nage
  let tangent = vec2f(-sin(ang), cos(ang)) * dir;
  return vec4f(pos, atan2(tangent.x, tangent.y));
}
// Cible de la tentacule k : (point, attrait d'une proie entre 0 et 1).
fn targetOf(k: i32, H: vec4f, t: f32) -> vec4f {
  let a = tentacleAngle(k, H);
  let out = vec3f(sin(a), 0.0, cos(a));
  let base = baseOf(k, H);
  if (k == 2 || k == 5) {
    // ancrage : bas du rocher, contourné par le côté vers l'avant
    let side = select(-1.0, 1.0, k == 5);
    let theta = a + side * (1.5 + 0.12 * sin(0.3 * t + f32(k)));
    return vec4f(ROCK + normalize(vec3f(sin(theta), -0.45, cos(theta))) * (ROCK_R + 0.03), 0.0);
  }
  let sway = cross(out, UP) * 0.18 * sin(0.8 * t + 1.7 * f32(k));
  let idle = base + out * (0.62 + 0.12 * sin(0.6 * t + f32(k))) + vec3f(0.0, -0.45 + 0.1 * sin(0.9 * t + 2.3 * f32(k)), 0.0) + sway;
  var best = 0.0;
  var prey = idle;
  for (var f = 0; f < 4; f++) {
    var q = fish(min(f, 2), t).xyz;
    var on = 1.0;
    if (f == 3) { q = lure().xyz; on = lure().w; }
    let toward = q - base;
    let facing = smoothstep(-0.1, 0.5, dot(normalize(toward.xz + vec2f(1e-5, 0.0)), out.xz));
    let w = on * facing * smoothstep(1.25, 0.8, length(toward));
    if (w > best) { best = w; prey = q; }
  }
  return vec4f(mix(idle, prey, best), best);
}
// Repousse une articulation de rayon r hors du rocher et au-dessus du fond.
fn pushOut(q: vec3f, r: f32) -> vec3f {
  var p = q;
  let d = p - ROCK;
  let l = length(d);
  if (l < ROCK_R + r) { p = ROCK + d / max(l, 1e-5) * (ROCK_R + r); }
  p.y = max(p.y, r);
  return p;
}
// FABRIK de la base vers la cible ; la passe avant applique les collisions.
fn solveTentacle(base: vec3f, out: vec3f, goal: vec3f) -> array<vec3f, ${N_SEG + 1}> {
  var p: array<vec3f, ${N_SEG + 1}>;
  let hang = normalize(out * 0.55 - UP * 0.85);
  for (var i = 0; i <= N_SEG; i++) { p[i] = pushOut(base + hang * SEG * f32(i), tentacleRadius(f32(i) / f32(N_SEG))); }
  let tip = pushOut(goal, 0.005);
  for (var it = 0; it < ITERATIONS; it++) {
    p[N_SEG] = tip;
    for (var i = N_SEG - 1; i >= 0; i--) { p[i] = p[i + 1] + safeNorm(p[i] - p[i + 1]) * SEG; }
    p[0] = base;
    for (var i = 0; i < N_SEG; i++) {
      p[i + 1] = pushOut(p[i] + safeNorm(p[i + 1] - p[i]) * SEG, tentacleRadius(f32(i + 1) / f32(N_SEG)));
    }
  }
  return p;
}
// Buffer 0 (${N_SEG + 2} × 9) : ligne k = tentacule k, colonnes 0..${N_SEG} articulations, ${N_SEG + 1} sphère
// englobante (centre, rayon). Ligne 8 : colonne 0 manteau (centre, lacet), 1..3 poissons (position,
// cap), 4..11 cibles des tentacules (point, attrait), 12 (respiration, temps).
fn pose(pos: vec2f, frame: u32, time: f32) -> vec4f {
  let cell = vec2i(pos);
  let H = hub(time);
  if (cell.y == 8) {
    if (cell.x == 0) { return H; }
    if (cell.x <= 3) { return fish(cell.x - 1, time); }
    if (cell.x <= 11) { return targetOf(cell.x - 4, H, time); }
    return vec4f(1.0 + 0.04 * sin(2.2 * time), time, 0.0, 0.0);
  }
  let k = cell.y;
  let a = tentacleAngle(k, H);
  var p = solveTentacle(baseOf(k, H), vec3f(sin(a), 0.0, cos(a)), targetOf(k, H, time).xyz);
  if (cell.x <= N_SEG) { return vec4f(p[cell.x], 0.0); }
  var lo = p[0];
  var hi = p[0];
  for (var i = 1; i <= N_SEG; i++) { lo = min(lo, p[i]); hi = max(hi, p[i]); }
  return vec4f(0.5 * (lo + hi), 0.5 * length(hi - lo) + 0.06);
}
`;

// --- ImplicitSurface : pieuvre, poissons, rochers et fond ------------------------------------------
const surfaceCode = /* wgsl */ `${common}
const SUN = ${wgslVec(SUN)};
const SUN_RAD = ${wgslVec(SUN_COLOR.map(c => c * SUN_INTENSITY / Math.PI))};
const DEEP = ${wgslVec(DEEP)};
const SHALLOW = ${wgslVec(SHALLOW)};

fn J(k: i32, i: i32) -> vec3f { return gridLoad(0u, vec2i(i, k)).xyz; }
fn hubPose() -> vec4f { return gridLoad(0u, vec2i(0, 8)); }
fn clockInfo() -> vec4f { return gridLoad(0u, vec2i(12, 8)); }
fn smin(a: f32, b: f32, k: f32) -> f32 { let h = max(k - abs(a - b), 0.0); return min(a, b) - h * h * 0.25 / k; }
fn ellipsoid(p: vec3f, r: vec3f) -> f32 { let k0 = length(p / r); let k1 = length(p / (r * r)); return k0 * (k0 - 1.0) / max(k1, 1e-6); }
// Segment effilé de a (rayon ra) à b (rayon rb) : (distance, position le long du segment).
fn stick(p: vec3f, a: vec3f, b: vec3f, ra: f32, rb: f32) -> vec2f {
  let pa = p - a; let ba = b - a;
  let h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-8), 0.0, 1.0);
  return vec2f(length(pa - ba * h) - mix(ra, rb, h), h);
}

// Manteau et yeux dans le repère du manteau (z vers les yeux). y : 1 peau, 3 œil.
fn mantle(p: vec3f) -> vec3f {
  let H = hubPose();
  let breath = clockInfo().x;
  let q = rotY(p - H.xyz, -H.w);
  let head = ellipsoid(q - vec3f(0.0, 0.2, -0.13), vec3f(0.17, 0.2, 0.22) * vec3f(breath, 1.0, breath));
  let skirt = ellipsoid(q - vec3f(0.0, 0.01, 0.0), vec3f(0.16, 0.1, 0.16));
  var body = smin(head, skirt, 0.1);
  let e = vec3f(abs(q.x), q.y, q.z) - vec3f(0.11, 0.1, 0.07);
  let eye = length(e) - 0.04;
  body = smin(body, eye + 0.012, 0.03);
  return select(vec3f(body, 1.0, 0.0), vec3f(eye, 3.0, 0.0), eye < body);
}
// Tentacules : (distance, 2, k + position le long), raccordées en douceur au manteau.
fn tentacles(p: vec3f, limit: f32, thin: bool) -> vec3f {
  var res = vec3f(limit, 2.0, 0.0);
  for (var k = 0; k < 8; k++) {
    let b = gridLoad(0u, vec2i(N_SEG + 1, k));
    if (length(p - b.xyz) - b.w > res.x) { continue; }
    for (var i = 0; i < N_SEG; i++) {
      let s0 = f32(i) / f32(N_SEG);
      let s1 = f32(i + 1) / f32(N_SEG);
      var d = stick(p, J(k, i), J(k, i + 1), tentacleRadius(s0), tentacleRadius(s1));
      if (thin) { d = stick(p, J(k, i), J(k, i + 1), 0.006, 0.006); }
      if (d.x < res.x) { res = vec3f(d.x, 2.0, f32(k) + min(mix(s0, s1, d.y), 0.999)); }
    }
  }
  return res;
}
// Poissons : corps haut et plat, queue qui bat. y 4, z : indice.
fn fishes(p: vec3f) -> vec3f {
  var res = vec3f(1e3, 4.0, 0.0);
  let t = clockInfo().y;
  for (var f = 0; f < 3; f++) {
    let F = gridLoad(0u, vec2i(1 + f, 8));
    let q = rotY(p - F.xyz, -F.w);
    // loin du poisson : borne (y = -1), qui n'assombrit pas la pénombre des ombres
    if (length(q) > 0.25) {
      if (length(q) - 0.2 < res.x) { res = vec3f(length(q) - 0.2, -1.0, 0.0); }
      continue;
    }
    let wag = 0.03 * sin(9.0 * t + f32(f)) * smoothstep(0.0, -0.1, q.z);
    let body = ellipsoid(q - vec3f(wag * 0.4, 0.0, 0.0), vec3f(0.028, 0.06, 0.1));
    let tail = ellipsoid(q - vec3f(wag, 0.0, -0.12), vec3f(0.007, 0.05, 0.035));
    let d = smin(body, tail, 0.02);
    if (d < res.x) { res = vec3f(d, 4.0, f32(f)); }
  }
  return res;
}
// Rochers bosselés : le grand (collisions des tentacules) et deux petits. y 5.
fn rocks(p: vec3f) -> f32 {
  let bumps = 0.022 * sin(7.0 * p.x + 1.3) * sin(6.0 * p.y + 0.4) * sin(8.0 * p.z + 2.1)
    + 0.01 * sin(17.0 * p.x + 13.0 * p.z) * sin(15.0 * p.y + 3.0);
  var d = length(p - ROCK) - ROCK_R;
  d = min(d, ellipsoid(p - vec3f(1.35, 0.0, -0.9), vec3f(0.32, 0.22, 0.26)));
  d = min(d, ellipsoid(p - vec3f(-1.5, 0.0, -0.45), vec3f(0.2, 0.15, 0.24)));
  return 0.8 * (d + bumps);
}
// Aides de l'IK (vue squelette) : y 7 cible (z : attrait), 8 ligne de visée, 9 sphère de collision,
// 10 appât.
fn helpers(p: vec3f) -> vec3f {
  var res = vec3f(1e3, 7.0, 0.0);
  for (var k = 0; k < 8; k++) {
    let T = gridLoad(0u, vec2i(4 + k, 8));
    let w = p - T.xyz;
    let ring = length(vec2f(length(w.xz) - 0.03, w.y)) - 0.005;
    if (ring < res.x) { res = vec3f(ring, 7.0, T.w); }
    let aim = stick(p, J(k, N_SEG), T.xyz, 0.003, 0.003).x;
    if (aim < res.x) { res = vec3f(aim, 8.0, T.w); }
  }
  let r = p - ROCK;
  let R = ROCK_R + 0.03;
  var shell = length(vec2f(length(r.xz) - R, r.y)) - 0.004;
  shell = min(shell, length(vec2f(length(r.xy) - R, r.z)) - 0.004);
  shell = min(shell, length(vec2f(length(r.yz) - R, r.x)) - 0.004);
  if (shell < res.x) { res = vec3f(shell, 9.0, 0.0); }
  return res;
}
fn bait(p: vec3f) -> f32 {
  let L = lure();
  if (L.w < 0.5) { return 1e3; }
  let q = p - L.xyz;
  return smin(ellipsoid(q, vec3f(0.025, 0.025, 0.05)), stick(q, vec3f(0.0, 0.0, -0.04), vec3f(0.0, 0.03, -0.08), 0.012, 0.004).x, 0.02);
}
// Tout sauf le fond ; y = -1 : borne loin de la scène. Sans aides : pas d'ombre des aides.
fn things(p: vec3f, withHelpers: bool) -> vec3f {
  let box = max(max(abs(p.x) - 2.6, abs(p.z) - 2.6), p.y - 2.2);
  if (box > 0.1) { return vec3f(box, -1.0, 0.0); }
  var res = vec3f(rocks(p), 5.0, 0.0);
  let lu = bait(p);
  if (lu < res.x) { res = vec3f(lu, 10.0, 0.0); }
  let fi = fishes(p);
  if (fi.x < res.x) { res = fi; }
  let skel = skeletonMode();
  let m = mantle(p);
  let te = tentacles(p, min(res.x, m.x) + 0.1, skel);
  if (skel) {
    if (m.x < res.x) { res = vec3f(m.x, 6.0, 0.0); }
    if (te.x < res.x) { res = vec3f(te.x, 11.0, te.z); }
    if (withHelpers) {
      // rotules des articulations
      for (var k = 0; k < 8; k++) {
        let b = gridLoad(0u, vec2i(N_SEG + 1, k));
        if (length(p - b.xyz) - b.w > res.x) { continue; }
        for (var i = 1; i <= N_SEG; i++) {
          let d = length(p - J(k, i)) - 0.013;
          if (d < res.x) { res = vec3f(d, 12.0, f32(k) + f32(i) / f32(N_SEG + 1)); }
        }
      }
      let h = helpers(p);
      if (h.x < res.x) { res = h; }
    }
    return res;
  }
  let body = smin(m.x, te.x, 0.05);
  if (body < res.x) { res = vec3f(body, select(m.y, 2.0, te.x < m.x), select(0.0, te.z, te.x < m.x)); }
  return res;
}
fn ground(p: vec3f) -> f32 { return p.y - 0.008 * sin(9.0 * p.x + 2.0 * sin(4.0 * p.z)) - 0.004 * sin(23.0 * p.z + 5.0 * p.x); }
fn mapAll(p: vec3f) -> vec3f {
  let t = things(p, true);
  let g = ground(p);
  let rk = select(1e3, t.x, t.y > 4.5 && t.y < 5.5);
  // les rochers se fondent dans le sable
  let blend = smin(g, rk, 0.08);
  if (t.x < g && !(t.y > 4.5 && t.y < 5.5)) { return t; }
  return select(vec3f(blend, 0.0, 0.0), vec3f(blend, 5.0, 0.0), rk < g);
}
fn mapDist(p: vec3f) -> f32 { return mapAll(p).x; }
fn sdf(p: vec3f, time: f32) -> f32 { return mapDist(p); }

// --- Couleurs : (couleur, rugosité) ; w < 0 : sans éclairage --------------------------------------
fn hash2(q: vec2f) -> f32 { return fract(sin(dot(q, vec2f(127.1, 311.7))) * 43758.5453); }
fn vnoise(x: vec2f) -> f32 {
  let i = floor(x); let f = fract(x); let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash2(i), hash2(i + vec2f(1.0, 0.0)), u.x), mix(hash2(i + vec2f(0.0, 1.0)), hash2(i + vec2f(1.0, 1.0)), u.x), u.y);
}
// Caustiques : trois familles de lignes ondulées qui se croisent en réseau et dérivent.
fn caustics(xz: vec2f, t: f32) -> f32 {
  var c = 0.0;
  for (var i = 0; i < 3; i++) {
    let a = f32(i) * 2.094 + 0.3;
    let d = vec2f(cos(a), sin(a));
    let w = dot(xz, d) * 7.0 + 1.6 * sin(dot(xz, vec2f(-d.y, d.x)) * 4.0 + 0.8 * t + f32(i)) + 0.6 * t;
    c += pow(1.0 - abs(sin(w)), 8.0);
  }
  return 0.55 * c;
}
fn surfaceColor(p: vec3f) -> vec4f {
  let hit = mapAll(p);
  let id = hit.y;
  if (id < 0.5) {
    let n = 0.6 * vnoise(p.xz * 5.0) + 0.4 * vnoise(p.xz * 31.0);
    var col = mix(vec3f(0.55, 0.48, 0.36), vec3f(0.78, 0.7, 0.55), n);
    if (skeletonMode()) {
      let grid = abs(fract(p.xz * 4.0 + 0.5) - 0.5) / 4.0;
      col = mix(vec3f(0.3, 0.32, 0.34), vec3f(0.45), 1.0 - smoothstep(0.003, 0.006, min(grid.x, grid.y)));
    }
    return vec4f(col, 0.9);
  }
  if (id < 2.5) {
    // peau : rouge brique tachetée ; dessous des tentacules pâle, ventouses en rangée
    let H = hubPose();
    let n = vnoise(p.xz * 18.0 + p.y * 11.0) * 0.6 + 0.4 * vnoise(p.xy * 41.0);
    var col = mix(vec3f(0.45, 0.07, 0.04), vec3f(0.72, 0.22, 0.1), n);
    if (id > 1.5) {
      let s = fract(hit.z);
      let k = i32(hit.z);
      let a = J(k, min(i32(s * f32(N_SEG)), N_SEG - 1));
      let b = J(k, min(i32(s * f32(N_SEG)) + 1, N_SEG));
      let axis = safeNorm(b - a);
      let centre = a + axis * clamp(dot(p - a, axis), 0.0, length(b - a));
      let toHub = safeNorm((H.xyz - vec3f(0.0, 0.4, 0.0)) - centre);
      let under = dot(safeNorm(p - centre), toHub);
      let sucker = 1.0 - smoothstep(0.25, 0.35, length(vec2f(fract(s * 60.0) - 0.5, (under - 0.75) * 3.0)));
      col = mix(col, vec3f(0.9, 0.72, 0.62), smoothstep(0.1, 0.5, under));
      col = mix(col, vec3f(0.98, 0.88, 0.8), sucker * step(0.4, under) * step(s, 0.95));
    }
    return vec4f(col, 0.4);
  }
  if (id < 3.5) {
    // œil doré, pupille en fente horizontale
    let H = hubPose();
    let q = rotY(p - H.xyz, -H.w);
    let e = vec3f(abs(q.x), q.y, q.z) - vec3f(0.11, 0.1, 0.07);
    let slit = abs(e.y) < 0.008 && e.x > 0.022;
    return vec4f(select(vec3f(0.85, 0.65, 0.15), vec3f(0.01), slit), 0.15);
  }
  if (id < 4.5) {
    // poissons : jaune à bandes bleues
    let f = i32(hit.z + 0.5);
    let F = gridLoad(0u, vec2i(1 + f, 8));
    let q = rotY(p - F.xyz, -F.w);
    let stripe = step(0.5, fract(q.z * 14.0 + 0.3 * f32(f)));
    var col = mix(vec3f(0.95, 0.75, 0.05), vec3f(0.1, 0.3, 0.85), stripe * step(-0.08, q.z));
    if (length(vec2f(q.y - 0.012, q.z - 0.065)) < 0.012) { col = vec3f(0.02); }
    return vec4f(col, 0.3);
  }
  if (id < 5.5) {
    let n = 0.55 * vnoise(p.xz * 9.0 + p.y * 7.0) + 0.45 * vnoise(p.xy * 25.0 + p.z * 13.0);
    var col = mix(vec3f(0.12, 0.13, 0.12), vec3f(0.34, 0.33, 0.3), n);
    col = mix(col, vec3f(0.18, 0.32, 0.12), smoothstep(0.55, 0.75, vnoise(p.xz * 6.0 + 3.0)) * smoothstep(0.1, 0.5, p.y));
    if (skeletonMode()) { col = vec3f(0.42); }
    return vec4f(col, 0.8);
  }
  if (id < 6.5) { return vec4f(0.85, 0.82, 0.75, 0.45); }
  if (id < 7.5) { return vec4f(mix(vec3f(0.2, 0.9, 1.0), vec3f(1.0, 0.45, 0.1), hit.z), -1.0); }
  if (id < 8.5) { return vec4f(mix(vec3f(0.15, 0.6, 0.7), vec3f(1.0, 0.6, 0.2), hit.z), -1.0); }
  if (id < 9.5) { return vec4f(0.95, 0.85, 0.2, -1.0); }
  if (id < 10.5) { return vec4f(1.0, 0.45, 0.35, -1.0); }
  if (id < 11.5) { return vec4f(0.85, 0.82, 0.75, 0.45); }
  // rotules : de l'orange de la base au cyan de la pointe
  return vec4f(mix(vec3f(0.95, 0.55, 0.15), vec3f(0.2, 0.85, 0.95), fract(hit.z)), 0.35);
}
fn attributes(p: vec3f, time: f32) -> vec4f {
  let m = surfaceColor(p);
  return vec4f(m.xyz, select(m.w, 0.5, m.w < 0.0));
}

// --- Raster : lumière filtrée par l'eau, caustiques, ombres, brume bleue ---------------------------
fn water(rd: vec3f) -> vec3f {
  var col = mix(DEEP, SHALLOW, smoothstep(-0.3, 0.9, rd.y));
  // fenêtre de Snell et rayons de lumière vers la surface
  col += vec3f(0.5, 0.75, 0.8) * pow(max(dot(rd, SUN), 0.0), 24.0);
  let ray = vnoise(vec2f(atan2(rd.x, rd.z) * 9.0, 0.0)) * smoothstep(0.1, 0.9, rd.y);
  return col + vec3f(0.08, 0.14, 0.16) * ray;
}
fn softShadow(ro: vec3f, rd: vec3f) -> f32 {
  var res = 1.0;
  var t = 0.01;
  for (var i = 0; i < 40; i++) {
    let h = things(ro + rd * t, false);
    if (h.y > -0.5) { res = min(res, 9.0 * h.x / t); }
    t += clamp(h.x, 0.006, 0.25);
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
fn sky(rd: vec3f, time: f32, uv: vec2f) -> vec3f { return water(rd); }
fn shade(p: vec3f, n: vec3f, rd: vec3f, t: f32, time: f32, uv: vec2f) -> vec3f {
  let m = surfaceColor(p);
  let ndl = max(dot(n, SUN), 0.0);
  var col: vec3f;
  if (m.w < 0.0) {
    col = m.xyz * (0.6 + 0.4 * ndl);
  } else {
    let sha = softShadow(p + n * 0.004, SUN);
    let occ = occlusion(p, n);
    let caust = select(0.0, caustics(p.xz + 0.3 * p.y, time) * smoothstep(0.0, 0.6, n.y), !skeletonMode());
    let hv = normalize(SUN - rd);
    let spec = pow(max(dot(n, hv), 0.0), 2.0 / max(pow(m.w, 4.0), 0.002)) * (1.0 - m.w) * 0.5;
    let ambient = mix(DEEP * 2.0, SHALLOW * 0.9, 0.5 + 0.5 * n.y);
    col = m.xyz * (SUN_RAD * ndl * sha * (1.0 + caust) + ambient * occ) + SUN_RAD * spec * sha;
    // diffusion sous-cutanée légère de la peau
    if (m.w > 0.39 && m.w < 0.41) { col += m.xyz * vec3f(0.6, 0.15, 0.08) * 0.25 * (1.0 - ndl) * occ; }
  }
  let fog = 1.0 - exp(-t * select(0.22, 0.04, skeletonMode()));
  return mix(col, water(rd), fog);
}
`;

skeletonView = VIEW === "squelette";
ptView = VIEW === "path tracing";
lurePosition = [0, 0, 0];
lureOn = false;
const viewIndex = () => ptView ? 2 : skeletonView ? 1 : 0;
const octopusInputs = () => [...lurePosition, lureOn ? 1 : 0, viewIndex()];
octopusSim = new Simulation({
  code: common + simulationCode,
  passes: [{ name: "pose", width: N_SEG + 2, height: 9 }],
  width: N_SEG + 2,
  height: 9,
  rate: RATE,
  stateless: true,
  inputs: octopusInputs(),
});

// --- Matériau (path tracing) : couleur et rugosité lues dans attributes() --------------------------
attribute = new Geompropvalue("vector4");
attribute.geomprop = "sdf";
tint = new Convert("ND_convert_vector4_color3");
tint.in = attribute.out;
channels = new Separate4("ND_separate4_vector4");
channels.in = attribute.out;
seaMaterial = new StandardSurface();
seaMaterial.base_color = tint.out;
seaMaterial.specular_roughness = channels.outw;

seabed = new ImplicitSurface({
  simulation: octopusSim,
  sdf: surfaceCode,
  bounds: { min: [-12, -0.05, -12], max: [12, 4, 12] },
  follow: true,
  maxSteps: 220,
  precision: 0.0004,
  stepScale: 0.8,
  normalEpsilon: 0.0005,
  material: seaMaterial,
});

// --- Eau (carte latlong RGBE calculée comme water(), sans rayons) et soleil filtré ----------------
const waterRadiance = (dx, dy, dz) => {
  let up, glow;
  up = Math.min(Math.max((dy + 0.3) / 1.2, 0), 1);
  up = up * up * (3 - 2 * up);
  glow = Math.pow(Math.max(dx * SUN[0] + dy * SUN[1] + dz * SUN[2], 0), 24);
  return [0, 1, 2].map(c => DEEP[c] + (SHALLOW[c] - DEEP[c]) * up + [0.5, 0.75, 0.8][c] * glow);
};
const waterTexture = (width, height) => {
  let header, bytes, offset, theta, phi, rgb, peak, exponent, mantissa, green, binary;
  header = `#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${height} +X ${width}\n`;
  bytes = new Uint8Array(header.length + width * height * 4);
  for (let i = 0; i < header.length; i++) bytes[i] = header.charCodeAt(i);
  offset = header.length;
  for (let row = 0; row < height; row++) {
    theta = Math.PI * (row + 0.5) / height;
    for (let column = 0; column < width; column++) {
      phi = 2 * Math.PI * (column + 0.5) / width;
      rgb = waterRadiance(-Math.sin(theta) * Math.cos(phi), Math.cos(theta), -Math.sin(theta) * Math.sin(phi));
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
new DomeLight({ texture: waterTexture(256, 128), intensity: 1.5 });
new DistantLight({
  rotate: [-Math.asin(SUN[1]) * 180 / Math.PI, Math.atan2(SUN[0], SUN[2]) * 180 / Math.PI, 0],
  color: SUN_COLOR,
  intensity: SUN_INTENSITY,
});

// --- Horloge : la barre de temps (lecture en boucle) ----------------------------------------------
clockKeeper = new Sphere({ radius: 0.01, translate: [0, -1, 0], visible: false,
  visibilityKeyframes: [{ time: 0, visible: false }, { time: DURATION * TC, visible: false }] });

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
setCamera({ eye: [1.2, 1.25, 2.3], target: [0, 0.55, 0], fov: 42, projection: "perspective" });
await render(ptView ? PT_SAMPLES : 1);
// Export (décommenter) :
// await save(`ik-pieuvre-${VIEW.replace(" ", "-")}.png`);
// await video("ik-pieuvre.mp4", { start: 0, end: DURATION * TC, fps: TC });

// --- Interface : vue, appât, aide -----------------------------------------------------------------
const VIEWS = ["pieuvre", "squelette", "path tracing"];
const VIEW_LABELS = ["Pieuvre", "Squelette", "Path tracing"];
const currentView = () => ptView ? "path tracing" : skeletonView ? "squelette" : "pieuvre";
const setView = viewName => {
  skeletonView = viewName === "squelette";
  ptView = viewName === "path tracing";
  viewChoice.value = VIEW_LABELS[VIEWS.indexOf(viewName)];
  octopusSim.inputs = octopusInputs();
  applyView();
};
const removeLure = () => {
  lureOn = false;
  octopusSim.inputs = octopusInputs();
};
viewChoice = addChoice("Vue", VIEW_LABELS, label => setView(VIEWS[VIEW_LABELS.indexOf(label)]));
viewChoice.value = VIEW_LABELS[VIEWS.indexOf(currentView())];
addButton("Retirer l'appât", () => removeLure());
addText(`Pieuvre : huit tentacules de ${N_SEG} segments placées par IK FABRIK avec collisions.
Les articulations sont repoussées hors du rocher et au-dessus du sable :
deux tentacules s'enroulent autour du rocher, les autres chassent les poissons.

Play (barre de temps) : animation · curseur : instant
Clic au fond : dépose un appât (crevette) que les tentacules proches attrapent
Vue Squelette : articulations, cibles (anneaux cyan au repos, orange sur une proie),
  lignes de visée de chaque pointe, sphère de collision du rocher (jaune)
Touches : V vue · A retirer l'appât
(un clic sur ce panneau le replie)`);

onKey(event => {
  if (event.type !== "down" || event.repeat) return;
  if (event.code === "KeyV") setView(VIEWS[(VIEWS.indexOf(currentView()) + 1) % VIEWS.length]);
  else if (event.code === "KeyA") removeLure();
  else return;
  event.preventDefault();
});
// Appât : point visé au fond, posé 0,3 au-dessus du sable (ou de la sphère du rocher).
onClick(({ ray }) => {
  let t, x, z, rx, ry, rz;
  if (ray.direction[1] > -1e-4) return;
  t = -ray.origin[1] / ray.direction[1];
  x = ray.origin[0] + t * ray.direction[0];
  z = ray.origin[2] + t * ray.direction[2];
  lurePosition = [x, 0.3, z];
  rx = x - ROCK[0];
  ry = 0.3 - ROCK[1];
  rz = z - ROCK[2];
  if (Math.hypot(rx, ry, rz) < ROCK_R + 0.08) lurePosition = [x, ROCK[1] + Math.sqrt(Math.max((ROCK_R + 0.08) ** 2 - rx * rx - rz * rz, 0)), z];
  lureOn = true;
  octopusSim.inputs = octopusInputs();
});
