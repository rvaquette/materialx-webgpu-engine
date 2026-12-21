// Arbre de Noël : un sapin entièrement procédural (tronc, étages de branches, rameaux, ramilles et
// épines) décrit par un seul champ de distance WGSL (ImplicitSurface), orné de petites ampoules
// rondes et brillantes cachées dans le feuillage. Elles éclairent le sapin de l'intérieur.
// - Raster : shade() calcule l'éclairage de nuit (lune, ciel) et celui des ampoules, qui éclairent
//   les épines proches ; sky() donne le ciel nocturne.
// - Path tracing : le matériau lit attributes() (albédo + nature de la surface) ; les ampoules sont
//   émissives et le sapin est éclairé par leur lumière.
// Réglages du sapin : densité des branches 10, longueur des épines 0,085, amplitude des branches 1.
// npm run script -- examples/scripts/arbre_de_noel.js --out docs/images/arbre-de-noel
const N_BULBS = 24;
const DENSITY = 10;
const NEEDLE = 0.085;
const SPREAD = 1.0;

// Branch frames and bulb positions never depend on the marched point: they are computed once here
// and baked into WGSL tables, so sdf() does no hash/sin/pow for them.
const hs = x => { const hv = Math.sin(x * 127.1 + 13.7) * 43758.5453; return hv - Math.floor(hv); };
const treeBranch = (lv, kk) => {
  const id = lv * 17 + kk * 101;
  const tt = Math.min(1, Math.max(0, (lv + 0.32 * (hs(id + 3) - 0.5)) / 12));
  const ang = kk * 6.2831853 / Math.max(DENSITY, 1) + lv * 2.3999632 + (hs(id + 11) - 0.5) * 1.15;
  const rad = [Math.cos(ang), 0, Math.sin(ang)];
  const hh = 0.43 + tt * 3.47 + (hs(id + 17) - 0.5) * 0.23;
  const ln = 1.65 * Math.pow(Math.max(0, 1 - tt), 0.82) * SPREAD * (0.67 + 0.66 * hs(id + 29));
  const pa = [0.055 * (hs(id + 41) - 0.5), hh, 0.055 * (hs(id + 43) - 0.5)];
  const pb = [pa[0] + rad[0] * ln, pa[1] + ln * (0.08 + 0.42 * tt) + 0.12 * (hs(id + 47) - 0.5), pa[2] + rad[2] * ln];
  return { a: pa, b: pb, r: rad, seed: id };
};
const treePoint = (br, tq) => {
  const bow = Math.sin(tq * 3.14159265);
  const span = Math.hypot(br.b[0] - br.a[0], br.b[1] - br.a[1], br.b[2] - br.a[2]);
  const side = [-br.r[2], 0, br.r[0]];
  const sh = bow * (hs(br.seed + 53) - 0.5) * 0.34 * span;
  return [0, 1, 2].map(c => br.a[c] + (br.b[c] - br.a[c]) * tq + side[c] * sh
    + (c === 1 ? bow * (hs(br.seed + 59) - 0.85) * 0.36 * span : 0));
};
const vec3Lit = v => `vec3f(${v.map(c => c.toFixed(5)).join(", ")})`;
const branchRows = [];
for (let lv = 0; lv < 13; lv++) {
  for (let kk = 0; kk < 10; kk++) {
    const br = treeBranch(lv, kk);
    branchRows.push(br.a, br.b, br.r, treePoint(br, 0.33), treePoint(br, 0.68));
  }
}
const bulbRows = [];
for (let bi = 0; bi < N_BULBS; bi++) {
  const bp = treePoint(treeBranch(1 + (bi * 7) % 11, (bi * 3 + Math.floor(bi / 11)) % 10), 0.42 + 0.34 * hs(bi * 7.3));
  bulbRows.push([bp[0], bp[1] - 0.015, bp[2]]);
}

const wgsl = /* wgsl */ `
const DENSITY: f32 = ${DENSITY.toFixed(1)};
const NEEDLE: f32 = ${NEEDLE.toFixed(3)};
const SPREAD: f32 = ${SPREAD.toFixed(1)};
const N_BULBS: i32 = ${N_BULBS};
const BULB_R: f32 = 0.05;

fn hash(x: f32) -> f32 { return fract(sin(x * 127.1 + 13.7) * 43758.5453); }
fn capsule(p: vec3f, a: vec3f, b: vec3f, r0: f32, r1: f32) -> f32 {
  let ba = b - a;
  let t = clamp(dot(p - a, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
  return length(p - a - ba * t) - mix(r0, r1, t);
}
// Per branch (level * 10 + k): start, end, radial direction, bowed points at 0.33 and 0.68.
var<private> BRANCH: array<vec3f, ${branchRows.length}> = array<vec3f, ${branchRows.length}>(
${branchRows.map(vec3Lit).join(",\n")});
var<private> BULBS: array<vec3f, ${N_BULBS}> = array<vec3f, ${N_BULBS}>(
${bulbRows.map(vec3Lit).join(",\n")});
fn branchGeom(level: i32, k: i32) -> mat3x3f {
  let i = (level * 10 + k) * 5;
  return mat3x3f(BRANCH[i], BRANCH[i + 1], BRANCH[i + 2]);
}
fn branchPoint(a: vec3f, b: vec3f, radial: vec3f, t: f32, seed: f32) -> vec3f {
  let sideways = vec3f(-radial.z, 0.0, radial.x);
  let bow = sin(t * 3.14159265);
  return mix(a, b, t) + sideways * bow * (hash(seed + 53.0) - 0.5) * 0.34 * length(b - a)
    + vec3f(0.0, bow * (hash(seed + 59.0) - 0.85) * 0.36 * length(b - a), 0.0);
}

// Bulbs sit on the branches, half buried in the needles.
fn bulbPos(i: i32) -> vec3f { return BULBS[i]; }
fn bulbColor(i: i32) -> vec3f {
  let c = i % 4;
  if (c == 0) { return vec3f(1.0, 0.72, 0.36); }
  if (c == 1) { return vec3f(1.0, 0.16, 0.1); }
  if (c == 2) { return vec3f(0.35, 0.55, 1.0); }
  return vec3f(0.55, 1.0, 0.45);
}
fn nearestBulb(p: vec3f) -> i32 {
  var best = 0;
  var bestD = 1e9;
  for (var i = 0; i < N_BULBS; i++) {
    let d = distance(p, bulbPos(i));
    if (d < bestD) { bestD = d; best = i; }
  }
  return best;
}

// x: distance, y: kind (0 ground, 1 wood, 2 twig, 3 needle, 4 bulb).
fn scene(p: vec3f) -> vec2f {
  var d = capsule(p, vec3f(0.0), vec3f(0.0, 4.18, 0.0), 0.095, 0.009);
  var mat = 1.0;
  let ground = p.y + 0.04;
  if (ground < d) { d = ground; mat = 0.0; }
  for (var l = 0; l < 13; l++) {
    let t = f32(l) / 12.0;
    let h = 0.45 + t * 3.45;
    let reach = 1.65 * pow(max(0.0, 1.0 - t), 0.82) * SPREAD * 1.2;
    if (abs(p.y - h) > reach * 1.1 + 0.45 || length(p.xz) > reach * 1.1 + 0.5) { continue; }
    for (var k = 0; k < 10; k++) {
      if (f32(k) >= DENSITY) { break; }
      let g = branchGeom(l, k);
      let a = g[0]; let b = g[1]; let radial = g[2];
      // Branch bounding sphere (twigs reach 0.43 around the axis): skip when it cannot beat d.
      if (distance(p, 0.5 * (a + b)) - 0.5 * distance(a, b) - 0.45 > d) { continue; }
      let seed = f32(l * 17 + k * 101);
      let c1 = BRANCH[(l * 10 + k) * 5 + 3];
      let c2 = BRANCH[(l * 10 + k) * 5 + 4];
      let db = min(min(capsule(p, a, c1, 0.028 * (1.0 - t) + 0.007, 0.019 * (1.0 - t) + 0.005),
        capsule(p, c1, c2, 0.019 * (1.0 - t) + 0.005, 0.009)), capsule(p, c2, b, 0.009, 0.002));
      if (db < d) { d = db; mat = 1.0; }
      if (db > 0.43) { continue; }
      let axis = normalize(b - a);
      let side = normalize(cross(axis, vec3f(0.0, 1.0, 0.0)));
      let up = normalize(cross(side, axis));
      for (var j = 0; j < 6; j++) {
        let q = clamp((f32(j) + 0.7 + 0.55 * (hash(seed + f32(j) * 9.0) - 0.5)) / 6.8, 0.06, 0.95);
        let root = branchPoint(a, b, radial, q, seed);
        let sgn = select(-1.0, 1.0, j % 2 == 0);
        let lengthTwig = length(b - a) * (0.22 + 0.2 * hash(seed + f32(j) * 13.0)) * (1.0 - 0.35 * q);
        let dir = normalize(axis * (0.12 + 0.38 * hash(seed + f32(j) * 17.0)) + side * sgn * (0.75 + 0.5 * hash(seed + f32(j) * 19.0))
          + up * (hash(seed + f32(j) * 23.0) - 0.45));
        let tip = root + dir * lengthTwig;
        let mid = mix(root, tip, 0.52) + up * (hash(seed + f32(j) * 31.0) - 0.65) * lengthTwig * 0.3;
        let dt = min(capsule(p, root, mid, 0.009, 0.005), capsule(p, mid, tip, 0.005, 0.001));
        if (dt < d) { d = dt; mat = 2.0; }
        for (var m = 0; m < 2; m++) {
          let fq = (f32(m) + 1.0) / 3.0;
          let subRoot = mix(root, mid, fq);
          let subLen = lengthTwig * (0.28 + 0.22 * hash(seed + f32(j * 11 + m * 41)));
          let subDir = normalize(dir * 0.3 + side * select(-1.0, 1.0, m == 0) * (0.6 + 0.4 * hash(seed + f32(m * 17 + j))) + up * 0.24);
          let subTip = subRoot + subDir * subLen;
          let subD = capsule(p, subRoot, subTip, 0.0035, 0.0005);
          if (subD < d) { d = subD; mat = 2.0; }
          if (subD < 0.085) {
            let subAxis = normalize(subTip - subRoot);
            let along = clamp(dot(p - subRoot, subAxis), 0.0, subLen);
            let local = p - subRoot - subAxis * along;
            let radialDist = length(local);
            let phase = atan2(dot(local, up), dot(local, side));
            let ring = fract(along / 0.025 + hash(seed + f32(j * 23 + m * 67))) - 0.5;
            let spike = NEEDLE * 0.72 * pow(max(0.0, cos(phase * 6.0 + along * 57.0)), 10.0) * exp(-abs(ring) * 9.0);
            let nd2 = max(radialDist - (0.004 + spike), abs(ring) * 0.012 - 0.005);
            if (nd2 < d) { d = nd2; mat = 3.0; }
          }
        }
        if (dt < 0.115) {
          let v = tip - root;
          let axis2 = normalize(v);
          let s = clamp(dot(p - root, axis2), 0.0, length(v));
          let local = p - root - axis2 * s;
          let radialDist = length(local);
          let phase = atan2(dot(local, up), dot(local, side));
          let rings = fract(s / 0.032 + hash(f32(l * 211 + k * 37 + j * 19))) - 0.5;
          let rays = cos(phase * 7.0 + s * 65.0);
          let needleLength = NEEDLE * (0.75 + 0.25 * hash(f32(l * 13 + k * 29 + j)));
          let spike = needleLength * pow(max(0.0, rays), 10.0) * exp(-abs(rings) * 8.0);
          let dn = max(radialDist - (0.006 + spike), abs(rings) * 0.015 - 0.006);
          if (dn < d) { d = dn; mat = 3.0; }
        }
      }
    }
  }
  if (p.y > 0.3 && p.y < 4.0 && length(p.xz) < 2.4) {
    for (var i = 0; i < N_BULBS; i++) {
      let db = distance(p, bulbPos(i)) - BULB_R;
      if (db < d) { d = db; mat = 4.0; }
    }
  }
  return vec2f(d, mat);
}

fn albedoOf(p: vec3f, kind: f32) -> vec3f {
  if (kind < 0.5) { return vec3f(0.7, 0.75, 0.85); }
  if (kind < 1.5) { return vec3f(0.23, 0.13, 0.07); }
  if (kind < 2.5) { return vec3f(0.085, 0.19, 0.055); }
  if (kind < 3.5) {
    let n = 0.5 + 0.5 * hash(floor(p.y * 39.0) + floor(p.x * 21.0) * 11.0 + floor(p.z * 23.0) * 7.0);
    return mix(vec3f(0.035, 0.12, 0.045), vec3f(0.15, 0.36, 0.105), n);
  }
  return bulbColor(nearestBulb(p));
}

fn sdf(p: vec3f, time: f32) -> f32 { return scene(p).x; }
fn attributes(p: vec3f, time: f32) -> vec4f {
  let r = scene(p);
  return vec4f(albedoOf(p, r.y), r.y);
}

fn sky(rd: vec3f, time: f32, uv: vec2f) -> vec3f {
  return mix(vec3f(0.012, 0.018, 0.045), vec3f(0.05, 0.075, 0.16), clamp(rd.y * 0.5 + 0.5, 0.0, 1.0));
}

fn shade(p: vec3f, n: vec3f, rd: vec3f, t: f32, time: f32, uv: vec2f) -> vec3f {
  let r = scene(p);
  let base = albedoOf(p, r.y);
  if (r.y > 3.5) { return base * 1.6; }
  let moon = normalize(vec3f(-0.4, 0.8, 0.5));
  let ao = 0.45 + 0.55 * clamp(scene(p + n * 0.08).x / 0.08, 0.0, 1.0);
  var light = vec3f(0.03, 0.045, 0.08) + vec3f(0.22, 0.3, 0.5) * max(dot(n, moon), 0.0) * 0.8;
  // Bulbs light the nearby needles from inside: wrapped diffuse, soft falloff.
  for (var i = 0; i < N_BULBS; i++) {
    let lv = bulbPos(i) - p;
    let d2 = dot(lv, lv);
    let wrap = 0.4 + 0.6 * max(dot(n, lv * inverseSqrt(max(d2, 1e-6))), 0.0);
    light += bulbColor(i) * wrap * 2.2 / (1.0 + 55.0 * d2);
  }
  let spec = pow(max(dot(reflect(-moon, n), -rd), 0.0), 14.0) * 0.05;
  return base * light * ao + vec3f(spec);
}
`;

// Path tracer: albedo from attributes(); bulbs (kind 4) are emissive.
const attributes = new Geompropvalue("vector4");
attributes.geomprop = "sdf";
const albedo = new Convert("ND_convert_vector4_color3");
albedo.in = attributes.out;
const channels = new Separate4("ND_separate4_vector4");
channels.in = attributes.out;
const surface = new StandardSurface();
surface.base_color = albedo.out;
surface.specular = channels.outw > 3.5 ? 1 : 0.2;
surface.specular_roughness = channels.outw > 3.5 ? 0.05 : 0.6;
surface.emission = channels.outw > 3.5 ? 14 : 0;
surface.emission_color = albedo.out;

new ImplicitSurface({
  sdf: wgsl,
  bounds: { min: [-2.5, -0.1, -2.5], max: [2.5, 4.4, 2.5] },
  maxSteps: 140,
  precision: 0.0015,
  stepScale: 0.65,
  normalEpsilon: 0.003,
  material: surface,
});

new DomeLight({ color: [0.04, 0.06, 0.12], intensity: 0.5 });
new DistantLight({ rotate: [-50, 25, 0], color: [0.5, 0.62, 1], intensity: 1.2 });

setCamera({ eye: [0, 2.3, 7.4], target: [0, 2.05, 0], fov: 40, projection: "perspective" });

render.resolution = "1280x720";
render.environment = true;
render.tonemap = "acesFilmic";

// Raster: shade()/sky() with the bulbs lighting the tree from inside.
render.backend = "raster";
await render(1);
// await save("arbre-de-noel-raster.png");

// Path tracing: emissive bulbs lighting the needles physically.
render.backend = "pathtracing";
render.depth = 3;
await render(16);
// await save("arbre-de-noel-pathtracing.png");
