// Notre-Dame de Fátima : statue reconstituée d'après une photo, en un seul ImplicitSurface (SDF WGSL).
// npm run script -- examples/scripts/notre-dame-de-fatima.js --out renders/fatima
// Silhouette relevée sur la photo (1 unité = 600 px, visage à y = 2,2) : voile et manteau en cloche
// ouverts sur le devant, bordures brodées d'or, visage aux paupières baissées, mains jointes, chapelet
// de perles, cordon à gland d'or, couronne à huit arceaux surmontée d'un globe bleu et d'une croix,
// le tout posé sur une nuée. attributes() porte couleur et matière (roughness, +1 pour les métaux).
const mobile = capabilities()?.mobile === true;
const MODE = "raster"; // "raster" ou "pathtracing"
const VIEW = "pied"; // "pied" (statue entière) ou "buste"

const wgsl = /* wgsl */ `
const TAU: f32 = 6.2831853;
const CROWN_Z: f32 = -0.01;
const CROWN_Y: f32 = 0.07;
const HEAD_SCALE: f32 = 1.5;

fn smin(a: f32, b: f32, k: f32) -> f32 { let h = max(k - abs(a - b), 0.0); return min(a, b) - h * h * 0.25 / k; }
fn smax(a: f32, b: f32, k: f32) -> f32 { return -smin(-a, -b, k); }
fn softplus(x: f32, k: f32) -> f32 { return max(x, 0.0) + k * log(1.0 + exp(-abs(x) / k)); }
fn ellipsoid(p: vec3f, r: vec3f) -> f32 { let k0 = length(p / r); let k1 = length(p / (r * r)); return k0 * (k0 - 1.0) / max(k1, 1e-6); }
fn ellipse(q: vec2f, r: vec2f) -> f32 { let k0 = length(q / r); let k1 = length(q / (r * r)); return k0 * (k0 - 1.0) / max(k1, 1e-6); }
fn capsule(p: vec3f, a: vec3f, b: vec3f, r: f32) -> f32 {
  let pa = p - a; let ba = b - a; let h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * h) - r;
}
fn cone(p: vec3f, a: vec3f, b: vec3f, ra: f32, rb: f32) -> f32 {
  let pa = p - a; let ba = b - a; let h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * h) - mix(ra, rb, h);
}
fn box2(q: vec2f, b: vec2f) -> f32 { let d = abs(q) - b; return length(max(d, vec2f(0.0))) + min(max(d.x, d.y), 0.0); }
fn box3(p: vec3f, b: vec3f, r: f32) -> f32 {
  let q = abs(p) - b + vec3f(r);
  return length(max(q, vec3f(0.0))) + min(max(q.x, max(q.y, q.z)), 0.0) - r;
}
fn boxBound(p: vec3f, lo: vec3f, hi: vec3f) -> f32 {
  let q = abs(p - 0.5 * (lo + hi)) - 0.5 * (hi - lo);
  return length(max(q, vec3f(0.0))) + min(max(q.x, max(q.y, q.z)), 0.0);
}
fn rotX(p: vec3f, a: f32) -> vec3f { let c = cos(a); let s = sin(a); return vec3f(p.x, c * p.y - s * p.z, s * p.y + c * p.z); }
fn rotZ(p: vec3f, a: f32) -> vec3f { let c = cos(a); let s = sin(a); return vec3f(c * p.x - s * p.y, s * p.x + c * p.y, p.z); }
fn pick(a: vec2f, b: vec2f) -> vec2f { return select(a, b, b.x < a.x); }
fn hash(q: vec2f) -> f32 { return fract(sin(dot(q, vec2f(127.1, 311.7))) * 43758.5453); }

// --- Silhouette relevée sur la photo -----------------------------------------------------------
// Demi-largeur du voile et du manteau : épaules à y = 1,93, cou à 2,1, ourlet à 0.
fn mantleRadius(y: f32) -> f32 {
  return 0.44 - 0.0804 * y - 0.0996 * softplus(y - 1.43, 0.08) - 0.261 * softplus(y - 1.93, 0.06);
}
fn depthRatio(y: f32) -> f32 { return mix(0.72, 0.86, smoothstep(0.8, 2.0, y)); }
// Demi-largeur de l'ouverture du manteau : arc autour du visage, puis évasement jusqu'à l'ourlet.
fn opening(y: f32) -> f32 {
  let lower = 0.06 + 0.2 * (1.0 - exp(-max(1.95 - y, 0.0) * 1.6));
  let face = 0.13 * sqrt(clamp((2.37 - y) / 0.16, 0.0, 1.0)) - 0.012;
  return mix(lower, face, smoothstep(2.03, 2.12, y));
}
fn tunicFront(y: f32) -> f32 { return (mantleRadius(y) - 0.05) * depthRatio(y) - 0.02; }
// Repère de la tête, mis à l'échelle : head() modèle une tête unité puis multiplie la distance.
fn headLocal(p: vec3f) -> vec3f { return rotZ(rotX(p - vec3f(0.0, 2.22, 0.03), -0.22), 0.05) / HEAD_SCALE; }
fn handLocal(p: vec3f) -> vec3f { return rotX(p - vec3f(0.0, 1.79, 0.25), -0.35); }

// --- Vêtements --------------------------------------------------------------------------------
fn mantleOuter(p: vec3f) -> f32 {
  let zr = depthRatio(p.y);
  let q = vec2f(p.x, (p.z + 0.02) / zr);
  let theta = atan2(p.x, p.z + 0.02);
  let folds = 0.011 * smoothstep(2.0, 0.3, p.y) * sin(theta * 9.0 + 1.4 * sin(p.y * 2.3));
  let bell = smax((length(q) - mantleRadius(p.y) - folds) * zr * 0.9, p.y - 2.16, 0.08);
  let hood = ellipsoid(p - vec3f(0.0, 2.23, -0.015), vec3f(0.19, 0.23, 0.2));
  return smin(bell, hood, 0.07);
}
fn mantle(p: vec3f) -> f32 {
  let outer = mantleOuter(p);
  var d = max(outer, -(outer + 0.022));
  let slit = max(abs(p.x) - opening(p.y), -p.z);
  d = smax(d, -slit, 0.006);
  return smax(d, 0.03 - p.y, 0.01);
}
fn tunic(p: vec3f) -> f32 {
  let zr = depthRatio(p.y);
  let q = vec2f(p.x, (p.z + 0.02) / zr);
  let theta = atan2(p.x, p.z + 0.02);
  let folds = 0.006 * smoothstep(1.6, 0.3, p.y) * sin(theta * 15.0 + 2.0 * sin(p.y * 3.1 + 1.0));
  var d = smax((length(q) - (mantleRadius(p.y) - 0.05) - folds) * zr * 0.9, p.y - 1.98, 0.1);
  d = smin(d, capsule(p, vec3f(0.0, 1.9, 0.0), vec3f(0.0, 2.11, 0.035), 0.055), 0.08);
  return max(d, -0.02 - p.y);
}
fn sleeves(p: vec3f) -> f32 {
  let q = vec3f(abs(p.x), p.y, p.z);
  let wrist = vec3f(0.03, 1.70, 0.205);
  let arm = cone(q, vec3f(0.19, 1.57, 0.05), wrist, 0.058, 0.036);
  let cuff = smin(arm, cone(q, vec3f(0.06, 1.676, 0.18), wrist, 0.036, 0.042), 0.01);
  return max(cuff, dot(q - wrist, normalize(wrist - vec3f(0.19, 1.57, 0.05))));
}

// --- Visage et mains ---------------------------------------------------------------------------
fn head(p: vec3f) -> f32 {
  let h = headLocal(p);
  var d = ellipsoid(h, vec3f(0.066, 0.09, 0.08));
  d = smin(d, ellipsoid(h - vec3f(0.0, -0.045, 0.022), vec3f(0.042, 0.05, 0.05)), 0.03);
  d = smin(d, capsule(h, vec3f(0.0, 0.012, 0.072), vec3f(0.0, -0.024, 0.087), 0.008), 0.012);
  let e = vec3f(abs(h.x), h.y, h.z);
  d = smax(d, -ellipsoid(e - vec3f(0.027, 0.012, 0.075), vec3f(0.017, 0.009, 0.012)), 0.008);
  d = smin(d, ellipsoid(e - vec3f(0.027, 0.009, 0.068), vec3f(0.015, 0.0075, 0.009)), 0.004);
  return smin(d, ellipsoid(h - vec3f(0.0, -0.047, 0.071), vec3f(0.015, 0.0055, 0.008)), 0.004) * HEAD_SCALE;
}
fn hands(p: vec3f) -> f32 {
  let h = handLocal(p);
  let q = vec3f(abs(h.x) - 0.0125, h.y, h.z);
  let palm = ellipsoid(q - vec3f(0.0, -0.005, 0.0), vec3f(0.0135, 0.092, 0.033));
  return smin(palm, capsule(q, vec3f(0.006, -0.06, 0.02), vec3f(0.004, -0.015, 0.033), 0.008), 0.008);
}

// --- Chapelet, cordon et broche ------------------------------------------------------------------
fn strandX(y: f32) -> f32 { return 0.012 + 0.045 * sin(3.14159265 * clamp((y - 0.98) / 0.71, 0.0, 1.0)); }
fn beadZ(y: f32) -> f32 { return tunicFront(y) + 0.011 + 0.04 * smoothstep(1.5, 1.69, y); }
fn rosary(p: vec3f) -> vec2f {
  let bound = boxBound(p, vec3f(-0.09, 0.58, 0.05), vec3f(0.09, 1.72, 0.32));
  if (bound > 0.03) { return vec2f(bound, 5.0); }
  let ax = vec3f(abs(p.x), p.y, p.z);
  var d = 1e3;
  let k = round((p.y - 0.98) / 0.022);
  for (var i = -1; i <= 1; i++) {
    let y = clamp(0.98 + (k + f32(i)) * 0.022, 1.002, 1.69);
    d = min(d, length(ax - vec3f(strandX(y), y, beadZ(y))) - 0.0065);
  }
  let kp = round((0.98 - p.y) / 0.024);
  for (var i = -1; i <= 1; i++) {
    let y = 0.98 - clamp(kp + f32(i), 1.0, 12.0) * 0.024;
    d = min(d, length(p - vec3f(0.0, y, beadZ(y))) - 0.0065);
  }
  var g = ellipsoid(p - vec3f(0.0, 0.98, beadZ(0.98)), vec3f(0.014, 0.017, 0.006));
  let cp = p - vec3f(0.0, 0.66, beadZ(0.66));
  g = min(g, box3(cp, vec3f(0.005, 0.045, 0.004), 0.002));
  g = min(g, box3(cp - vec3f(0.0, 0.018, 0.0), vec3f(0.027, 0.005, 0.004), 0.002));
  return select(vec2f(d, 5.0), vec2f(g, 4.0), g < d);
}
fn ornaments(p: vec3f, tunicD: f32) -> f32 {
  var d = length(vec2f(tunicD, p.y - 1.55)) - 0.006;
  let bound = boxBound(p, vec3f(-0.05, 1.08, 0.05), vec3f(0.05, 1.97, 0.26));
  if (bound > 0.03) { return min(d, bound); }
  let yc = clamp(p.y, 1.24, 1.55);
  d = min(d, length(p - vec3f(0.0, yc, tunicFront(yc) + 0.006)) - 0.0055);
  d = min(d, ellipsoid(p - vec3f(0.0, 1.17, tunicFront(1.17) + 0.016), vec3f(0.022, 0.07, 0.015)));
  d = min(d, length(p - vec3f(0.0, 1.55, tunicFront(1.55) + 0.006)) - 0.013);
  return min(d, length(p - vec3f(0.0, 1.935, tunicFront(1.935) + 0.002)) - 0.013);
}

// --- Couronne : bandeau à gemmes, huit arceaux, globe et croix ------------------------------------
fn crown(p0: vec3f) -> vec2f {
  let p = p0 - vec3f(0.0, CROWN_Y, CROWN_Z);
  let bound = boxBound(p, vec3f(-0.22, 2.32, -0.22), vec3f(0.22, 2.95, 0.22));
  if (bound > 0.03) { return vec2f(bound, 4.0); }
  let r = length(p.xz);
  let a = atan2(p.z, p.x);
  var res = vec2f(box2(vec2f(r - 0.16, p.y - 2.372), vec2f(0.007, 0.022)) - 0.003, 4.0);
  res = pick(res, vec2f(length(vec2f(r - 0.172, p.y - 2.405)) - 0.011, 4.0));
  let sector = TAU / 8.0;
  let al = a - sector * round(a / sector);
  let ed = ellipse(vec2f(r * cos(al), p.y - 2.47), vec2f(0.19, 0.21));
  let arch = max(max(abs(ed) - 0.005, abs(r * sin(al)) - 0.014 * (1.0 - 0.6 * smoothstep(2.5, 2.68, p.y))), 2.40 - p.y);
  res = pick(res, vec2f(arch - 0.002, 4.0));
  let gs = TAU / 12.0;
  let ag = a - gs * round(a / gs);
  res = pick(res, vec2f(length(vec3f(r * cos(ag) - 0.168, p.y - 2.372, r * sin(ag))) - 0.009, 6.0));
  let ps = TAU / 24.0;
  let ap = a - ps * round(a / ps);
  res = pick(res, vec2f(length(vec3f(r * cos(ap) - 0.176, p.y - 2.424, r * sin(ap))) - 0.007, 5.0));
  res = pick(res, vec2f(length(vec3f(r * cos(al) - 0.186, p.y - 2.53, r * sin(al))) - 0.011, 6.0));
  res = pick(res, vec2f(ellipsoid(p - vec3f(0.0, 2.39, 0.0), vec3f(0.14, 0.12, 0.14)), 12.0));
  res = pick(res, vec2f(length(vec2f(r - 0.02, p.y - 2.693)) - 0.009, 4.0));
  res = pick(res, vec2f(length(p - vec3f(0.0, 2.745, 0.0)) - 0.045, 11.0));
  var cross = capsule(p, vec3f(0.0, 2.785, 0.0), vec3f(0.0, 2.925, 0.0), 0.0075);
  cross = min(cross, capsule(p, vec3f(-0.032, 2.875, 0.0), vec3f(0.032, 2.875, 0.0), 0.0065));
  cross = min(cross, length(vec3f(abs(p.x) - 0.035, p.y - 2.875, p.z)) - 0.01);
  cross = min(cross, length(p - vec3f(0.0, 2.93, 0.0)) - 0.01);
  return pick(res, vec2f(cross, 4.0));
}

// --- Nuée et socle -------------------------------------------------------------------------------
fn base(p: vec3f) -> vec2f {
  let bound = boxBound(p, vec3f(-0.6, -0.46, -0.6), vec3f(0.6, 0.22, 0.6));
  if (bound > 0.03) { return vec2f(bound, 7.0); }
  var c = ellipsoid(p - vec3f(0.0, -0.09, 0.0), vec3f(0.5, 0.13, 0.42));
  for (var i = 0; i < 9; i++) {
    let a = f32(i) * TAU / 9.0 + 0.3;
    let center = vec3f(0.38 * cos(a), -0.06 + 0.035 * sin(3.0 * a), 0.31 * sin(a));
    c = smin(c, length(p - center) - (0.13 + 0.025 * sin(5.0 * a)), 0.08);
  }
  let r = length(p.xz);
  var res = vec2f(c, 7.0);
  res = pick(res, vec2f(box2(vec2f(r, p.y + 0.32), vec2f(0.5, 0.12)) - 0.015, 8.0));
  return pick(res, vec2f(length(vec2f(r - 0.5, p.y + 0.2)) - 0.022, 4.0));
}

// Distance et identifiant : 1 manteau, 2 robe, 3 visage, 4 or, 5 perles, 6 gemmes, 7 nuée, 8 socle,
// 9 mains, 10 manches, 11 globe, 12 calotte de la couronne.
fn mapAll(p: vec3f) -> vec2f {
  let tun = tunic(p);
  var res = pick(vec2f(mantle(p), 1.0), vec2f(tun, 2.0));
  let sb = boxBound(p, vec3f(-0.26, 1.48, -0.02), vec3f(0.26, 1.76, 0.26));
  res = pick(res, vec2f(select(sb, sleeves(p), sb < 0.03), 10.0));
  let hb = boxBound(p, vec3f(-0.14, 1.98, -0.13), vec3f(0.14, 2.4, 0.22));
  res = pick(res, vec2f(select(hb, head(p), hb < 0.03), 3.0));
  let nb = boxBound(p, vec3f(-0.06, 1.66, 0.16), vec3f(0.06, 1.93, 0.33));
  res = pick(res, vec2f(select(nb, hands(p), nb < 0.03), 9.0));
  res = pick(res, rosary(p));
  res = pick(res, vec2f(ornaments(p, tun), 4.0));
  res = pick(res, crown(p));
  return pick(res, base(p));
}

fn sdf(p: vec3f, time: f32) -> f32 { return mapAll(p).x; }

// --- Couleurs et matières -----------------------------------------------------------------------
// Rinceaux brodés : tige ondulée, volutes alternées et feuilles ; u suit la bordure, v la traverse.
fn embroidery(u: f32, v: f32) -> f32 {
  let period = 0.1;
  let cell = floor(u / period);
  let s = select(-1.0, 1.0, fract(cell * 0.5) < 0.25);
  let lu = (fract(u / period) - 0.5) * period;
  let stem = abs(v - 0.016 * sin(u * TAU / (2.0 * period))) - 0.003;
  let curl = abs(length(vec2f(lu + 0.008, v - s * 0.017)) - 0.013) - 0.0028;
  let leafA = ellipse(vec2f(lu - 0.024, v + s * 0.02), vec2f(0.011, 0.005));
  let leafB = ellipse(vec2f(lu + 0.03, v + s * 0.008), vec2f(0.004, 0.009));
  let petal = vec2f(lu - 0.012, v - s * 0.022);
  let flower = length(petal) * (1.0 - 0.35 * cos(5.0 * atan2(petal.y, petal.x))) - 0.006;
  return min(min(min(stem, curl), min(leafA, leafB)), flower);
}
fn sprinkled(p: vec3f, rarity: f32) -> bool {
  let g = vec2f(atan2(p.x, p.z + 0.02) * 0.32 / 0.07, p.y / 0.07);
  let cell = floor(g);
  let s = fract(g) - 0.5 - 0.5 * (vec2f(hash(cell), hash(cell + 7.3)) - 0.5);
  let star = length(s) * (1.0 + 0.4 * cos(5.0 * atan2(s.y, s.x)));
  return hash(cell + 3.1) > rarity && star < 0.12;
}
fn attributes(p: vec3f, time: f32) -> vec4f {
  let id = mapAll(p).y;
  let gold = vec4f(1.0, 0.76, 0.33, 1.25);
  let thread = vec4f(0.95, 0.7, 0.28, 1.38);
  if (id < 1.5) {
    let w = opening(p.y);
    let slope = (opening(p.y + 0.002) - opening(p.y - 0.002)) / 0.004;
    let e = (abs(p.x) - w) / sqrt(1.0 + min(slope * slope, 400.0));
    if (p.z > -0.02 && e < 0.1) {
      if (e < 0.008) { return thread; }
      if (p.y < 2.22 && e > 0.014 && embroidery(p.y, e - 0.054) < 0.0) { return thread; }
    }
    if (p.y > 0.05 && p.y < 0.07) { return thread; }
    if (p.y < 1.3 && sprinkled(p, 0.72)) { return thread; }
    return vec4f(0.85, 0.875, 0.91, 0.72);
  }
  if (id < 2.5) {
    if (p.y > 0.02 && p.y < 0.04) { return thread; }
    if (sprinkled(p * 1.3, 0.9)) { return thread; }
    return vec4f(0.9, 0.9, 0.905, 0.7);
  }
  if (id < 3.5) {
    let h = headLocal(p);
    let ex = abs(h.x);
    var col = vec3f(0.93, 0.75, 0.63);
    let cx = ex - 0.036; let cy = h.y + 0.022;
    col = mix(col, vec3f(0.94, 0.58, 0.54), 0.55 * exp(-(cx * cx + cy * cy) / 0.00035));
    if (h.z > 0.06 && ellipsoid(h - vec3f(0.0, -0.047, 0.071), vec3f(0.017, 0.007, 0.01)) < 0.002) {
      col = vec3f(0.72, 0.33, 0.32);
    }
    let lx = (ex - 0.027) / 0.015;
    if (h.z > 0.05 && abs(lx) < 1.0 && abs(h.y - (0.009 - 0.0075 * sqrt(1.0 - lx * lx))) < 0.0018) {
      col = vec3f(0.2, 0.11, 0.08);
    }
    let bx = ex - 0.03;
    if (h.z > 0.05 && ex > 0.01 && ex < 0.05 && abs(h.y - (0.032 - 25.0 * bx * bx)) < 0.002) {
      col = vec3f(0.45, 0.3, 0.21);
    }
    return vec4f(col, 0.5);
  }
  if (id < 4.5) { return gold; }
  if (id < 5.5) { return vec4f(0.94, 0.91, 0.85, 0.18); }
  if (id < 6.5) {
    let k = u32(round(atan2(p.z - CROWN_Z, p.x) / (TAU / 12.0)) + 12.0) % 3u;
    if (k == 0u) { return vec4f(0.08, 0.55, 0.28, 0.05); }
    if (k == 1u) { return vec4f(0.5, 0.12, 0.55, 0.05); }
    return vec4f(0.92, 0.92, 0.96, 0.03);
  }
  if (id < 7.5) { return vec4f(0.86, 0.87, 0.9, 0.85); }
  if (id < 8.5) { return vec4f(0.22, 0.12, 0.06, 0.45); }
  if (id < 9.5) { return vec4f(0.93, 0.76, 0.65, 0.5); }
  if (id < 10.5) {
    let q = vec3f(abs(p.x), p.y, p.z);
    let wrist = vec3f(0.03, 1.70, 0.205);
    let axis = normalize(wrist - vec3f(0.19, 1.57, 0.05));
    let along = dot(q - wrist, axis);
    if (along > -0.014 && along < -0.003) { return thread; }
    return vec4f(0.9, 0.9, 0.905, 0.7);
  }
  if (id < 11.5) {
    let o = p - vec3f(0.0, 2.745 + CROWN_Y, CROWN_Z);
    if (abs(o.y) < 0.006 || abs(o.x) < 0.006) { return gold; }
    return vec4f(0.3, 0.55, 0.9, 0.1);
  }
  return vec4f(0.62, 0.45, 0.22, 1.5);
}
`;

// --- Matériau : couleur et rugosité lues dans attributes() ; w > 1 désigne un métal ---------------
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
statueMaterial = new StandardSurface();
statueMaterial.base_color = tint.out;
statueMaterial.metalness = metal.out;
statueMaterial.specular_roughness = channels.outw - metal.out;

statue = new ImplicitSurface({
  sdf: wgsl,
  bounds: { min: [-0.62, -0.46, -0.62], max: [0.62, 3.03, 0.62] },
  maxSteps: 256,
  precision: 0.0003,
  stepScale: 0.7,
  normalEpsilon: 0.0004,
  material: statueMaterial,
});

new DomeLight({ texture: "./examples/environments/st-peters-basilica-blur.hdr", intensity: 1 });
new DistantLight({ rotate: [-35, -25, 0], color: [1, 0.94, 0.86], intensity: 2.5 });

setCamera(VIEW === "buste"
  ? { eye: [0.35, 2.15, 2.2], target: [0, 2.0, 0.05], fov: 30, projection: "perspective" }
  : { eye: [0.9, 1.7, 5.4], target: [0, 1.25, 0], fov: 38, projection: "perspective" });

render.environment = true;
render.tonemap = "acesFilmic";
render.resolution = mobile ? 256 : 1024;
render.backend = MODE;
if (MODE === "pathtracing") {
  render.depth = 5;
  render.denoise = true;
}
await render(MODE === "pathtracing" ? 128 : 1);
// Export (décommenter) :
// await save(`notre-dame-de-fatima-${VIEW}-${MODE}.png`);
