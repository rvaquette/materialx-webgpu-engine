// "Snail" (Inigo Quilez, 2015, https://www.shadertoy.com/view/ld3Gz2, CC BY-NC-SA 3.0)
// ported to a GPU ImplicitSurface, raster only: the field is iq's mapOpaque() (leaf, stem,
// snail body with animated antennae, logarithmic-spiral shell), and shade()/sky() are his
// render(): materials, ambient occlusion, subsurface term, soft shadows, the transparent water
// drops (marched along the eye ray as in his intersectTransparent), the blurred "bokeh"
// background, sun glare, grading and vignetting. His texture lookups become periodic value
// noise (iChannel2/iChannel3) and text1() his own USE_TEXTURES 0 voronoi fallback.
// npm run script -- examples/scripts/iq-snail.js --out docs/images/iq-snail

const FPS = 24;
const START = 0;
const END = 10;
const STILL = 5;
const RESOLUTION = [1280, 720];
const mobile = capabilities()?.mobile === true;

const normalize = v => v.map((c, _, a) => c / Math.hypot(...a));
const fmt = v => v.map(c => c.toFixed(6)).join(", ");
const sunDir = normalize([0.2, 0.1, 0.02]);

const wgsl = /* wgsl */ `
const PI = 3.1415927;
const SUN_DIR = vec3f(${fmt(sunDir)});
// iq's ray range: mindist and maxdist of render().
const MINDIST = 1.0;
const MAXDIST = 4.0;

// pow() of a non-positive base is undefined in WGSL; GLSL drivers return 0 for 0.
fn pw(x: f32, y: f32) -> f32 { return select(pow(x, y), 0.0, x <= 0.0); }
fn pw3(x: vec3f, y: vec3f) -> vec3f { return select(pow(x, y), vec3f(0.0), x <= vec3f(0.0)); }

fn hashU(x: u32) -> u32 {
  var v = x;
  v ^= v >> 16u; v *= 0x7feb352du;
  v ^= v >> 15u; v *= 0x846ca68bu;
  v ^= v >> 16u;
  return v;
}
fn hash2u(i: vec2u, c: u32) -> f32 {
  return f32(hashU(i.x + hashU(i.y + hashU(c)))) * (1.0 / 4294967295.0);
}
// Smooth value noise in [0, 1], periodic over 'period' cells (a power of two) like a
// wrapping Shadertoy texture.
fn vnoise(x: vec2f, period: u32, c: u32) -> f32 {
  let i = vec2u(vec2i(floor(x)));
  var f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  let m = vec2u(period - 1u);
  let i0 = i & m;
  let i1 = (i + 1u) & m;
  return mix(mix(hash2u(i0, c), hash2u(vec2u(i1.x, i0.y), c), f.x),
    mix(hash2u(vec2u(i0.x, i1.y), c), hash2u(i1, c), f.x), f.y);
}
fn fbm(uv: vec2f, octaves: i32, c: u32) -> f32 {
  var a = 0.5;
  var w = 0.0;
  var f = 0.0;
  var period = 32u;
  for (var i = 0; i < octaves; i++) {
    f += a * vnoise(uv * f32(period), period, c + u32(i));
    w += a;
    a *= 0.5;
    period *= 2u;
  }
  return f / w;
}
// Stands for iq's iChannel2 colour texture; tex2Blur for its lookup with a mip bias of 4
// (fewer octaves and the lower contrast of an averaged mip level). iq's 200-tap smax blur
// settles about 0.5 above the local maximum: a darker texture keeps his green bokeh.
fn tint(v: f32, uv: vec2f) -> vec3f {
  let hue = vnoise(uv * 8.0, 8u, 17u);
  return clamp(v * (vec3f(0.85) + 0.3 * vec3f(hue, 1.0 - hue, 0.5)), vec3f(0.0), vec3f(1.0));
}
fn tex2(uv: vec2f) -> vec3f { return tint(smoothstep(0.15, 0.85, fbm(uv, 4, 0u)), uv); }
fn tex2Blur(uv: vec2f) -> vec3f { return tint(0.6 * fbm(uv, 2, 0u), uv); }
// Stands for iq's iChannel3 noise texture (leaf normal perturbation).
fn tex3(uv: vec2f) -> vec2f {
  return vec2f(vnoise(uv * 64.0, 64u, 31u), vnoise(uv * 64.0, 64u, 37u));
}

fn sdSphere(p: vec3f, s: vec4f) -> f32 { return length(p - s.xyz) - s.w; }
fn sdEllipsoid(p: vec3f, c: vec3f, r: vec3f) -> f32 {
  return (length((p - c) / r) - 1.0) * min(min(r.x, r.y), r.z);
}
fn sdCircle(p: vec2f, c: vec2f, r: f32) -> f32 { return length(p - c) - r; }
fn sdTorus(p: vec3f, t: vec2f) -> f32 { return length(vec2f(length(p.xz) - t.x, p.y)) - t.y; }
fn sdCapsule(p: vec3f, a: vec3f, b: vec3f, r: f32) -> f32 {
  let pa = p - a;
  let ba = b - a;
  let h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * h) - r;
}
fn udSegment(p: vec3f, a: vec3f, b: vec3f) -> vec2f {
  let pa = p - a;
  let ba = b - a;
  let h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return vec2f(length(pa - ba * h), h);
}

// http://research.microsoft.com/en-us/um/people/hoppe/ravg.pdf
fn det2(a: vec2f, b: vec2f) -> f32 { return a.x * b.y - b.x * a.y; }
fn getClosest(b0: vec2f, b1: vec2f, b2: vec2f) -> vec3f {
  let a = det2(b0, b2);
  let b = 2.0 * det2(b1, b0);
  let d = 2.0 * det2(b2, b1);
  let f = b * d - a * a;
  let d21 = b2 - b1;
  let d10 = b1 - b0;
  let d20 = b2 - b0;
  var gf = 2.0 * (b * d21 + d * d10 + a * d20);
  gf = vec2f(gf.y, -gf.x);
  let pp = -f * gf / dot(gf, gf);
  let d0p = b0 - pp;
  let ap = det2(d0p, d20);
  let bp = 2.0 * det2(d10, d0p);
  let t = clamp((ap + bp) / (2.0 * a + b + d), 0.0, 1.0);
  return vec3f(mix(mix(b0, b1, t), mix(b1, b2, t), t), t);
}
fn sdBezier(a: vec3f, b: vec3f, c: vec3f, p: vec3f) -> vec4f {
  let w = normalize(cross(c - b, a - b));
  let u = normalize(c - b);
  let v = cross(w, u);
  let a2 = vec2f(dot(a - b, u), dot(a - b, v));
  let c2 = vec2f(dot(c - b, u), dot(c - b, v));
  let p3 = vec3f(dot(p - b, u), dot(p - b, v), dot(p - b, w));
  let cp = getClosest(a2 - p3.xy, -p3.xy, c2 - p3.xy);
  return vec4f(sqrt(dot(cp.xy, cp.xy) + p3.z * p3.z), cp.z, length(cp.xy), p3.z);
}

fn smin(a: f32, b: f32, k: f32) -> f32 {
  let h = max(k - abs(a - b), 0.0);
  return min(a, b) - h * h * 0.25 / k;
}
fn smax(a: f32, b: f32, k: f32) -> f32 {
  let h = max(k - abs(a - b), 0.0);
  return max(a, b) + h * h * 0.25 / k;
}
fn smax3(a: vec3f, b: vec3f, k: f32) -> vec3f {
  let h = max(k - abs(a - b), vec3f(0.0));
  return max(a, b) + h * h * 0.25 / k;
}

fn hash1(n: f32) -> f32 { return fract(sin(n) * 43758.5453123); }
fn forwardSF(i: f32, n: f32) -> vec3f {
  let PHI = 1.618033988749894848;
  let phi = 2.0 * PI * fract(i / PHI);
  let zi = 1.0 - (2.0 * i + 1.0) / n;
  let sinTheta = sqrt(1.0 - zi * zi);
  return vec3f(cos(phi) * sinTheta, sin(phi) * sinTheta, zi);
}

// GLSL "out vec4 matInfo" becomes a returned struct.
struct Sd { d: f32, info: vec4f };

fn mapShell(pIn: vec3f) -> Sd {
  let p = pIn - vec3f(0.05, 0.12, -0.09);
  var q = mat3x3f(-0.6333234236, -0.7332753384, 0.2474039592,
                   0.7738444477, -0.6034162289, 0.1924931824,
                   0.0081370606,  0.3133626215, 0.9495986813) * p;
  let b = 0.1759;
  let r = length(q.xy);
  let t = atan2(q.y, q.x);
  // https://swiftcoder.wordpress.com/2010/06/21/logarithmic-spiral-distance-field/
  let np = (log(r) / b - t) / (2.0 * PI);
  let nm = (log(0.11) / b - t) / (2.0 * PI);
  let ni = floor(min(np, nm));
  let r1 = exp(b * (t + 2.0 * PI * ni));
  let r2 = r1 * 3.019863;
  let h1 = q.z + 1.5 * r1 - 0.5;
  let d1 = sqrt((r1 - r) * (r1 - r) + h1 * h1) - r1;
  let h2 = q.z + 1.5 * r2 - 0.5;
  let d2 = sqrt((r2 - r) * (r2 - r) + h2 * h2) - r2;
  var d = d2;
  var dx = r2 - r;
  var dy = h2;
  if (d1 < d2) { d = d1; dx = r1 - r; dy = h1; }
  d += 0.002 * tex2(vec2f(t + r, 0.5)).x;
  let info = vec4f(dx, dy, r / 0.4, t / PI);

  let s = q;
  q = q - vec3f(0.34, -0.1, 0.03);
  q = vec3f(mat2x2f(0.8, 0.6, -0.6, 0.8) * q.xy, q.z);
  d = smin(d, sdTorus(q, vec2f(0.28, 0.05)), 0.06);
  d = smax(d, -sdEllipsoid(q, vec3f(0.0), vec3f(0.24, 0.36, 0.24)), 0.03);
  d = smax(d, -sdEllipsoid(s, vec3f(0.52, 0.0, 0.0), vec3f(0.42, 0.23, 0.5)), 0.05);
  return Sd(d, info);
}

// iq's USE_TEXTURES 0 path (hash3 is an integer hash of the cell).
fn hash3(n: vec2f) -> vec3f {
  let i = vec2u(vec2i(n));
  return vec3f(hash2u(i, 101u), hash2u(i, 102u), hash2u(i, 103u));
}
fn voronoi(x: vec2f, w: f32, s: f32) -> f32 {
  let n = floor(x);
  let f = fract(x);
  var m = vec2f(8.0, 0.0);
  for (var j = -1; j <= 1; j++) {
    for (var i = -1; i <= 1; i++) {
      let g = vec2f(f32(i), f32(j));
      let r = hash3(n + g);
      var d = length(g - f + r.xy);
      let c = s * (0.1 + 0.9 * r.z);
      d = min(d * 1.25, 1.0);
      // smooth min for distances and colour
      let h = smoothstep(-1.0, 1.0, (m.x - d) / w);
      m = mix(m, vec2f(d, c), h) - h * (1.0 - h) * w / (1.0 + 3.0 * w);
    }
  }
  return m.y * (1.0 - m.x);
}
fn text1(p: vec2f) -> f32 {
  let f = max(voronoi(7.5 * p, 0.3, 1.0), voronoi(13.0 * p, 0.3, 0.75));
  return 0.5 * smoothstep(0.0, 1.0, f);
}

fn mapSnail(p: vec3f, time: f32) -> Sd {
  let head = vec3f(-0.76, 0.6, -0.3);
  var q = p - head;

  // body
  var b1 = sdBezier(vec3f(-0.13, -0.65, 0.0), vec3f(0.24, 1.0, 0.0), head + vec3f(0.04, 0.01, 0.0), p);
  var d1 = b1.x;
  d1 -= smoothstep(0.0, 0.2, b1.y) * (0.16 - 0.07 * smoothstep(0.5, 1.0, b1.y));
  b1 = sdBezier(vec3f(-0.085, 0.0, 0.0), vec3f(-0.1, 0.85, 0.0), head + vec3f(0.06, -0.08, 0.0), p);
  var d2 = b1.x;
  d2 -= 0.1 - 0.06 * b1.y;
  d1 = smin(d1, d2, 0.03);
  let info = vec4f(b1.yzw, 0.0);

  d2 = sdSphere(q, vec4f(0.0, -0.06, 0.0, 0.085));
  d1 = smin(d1, d2, 0.03);
  d1 = smin(d1, sdSphere(p, vec4f(0.05, 0.52, 0.0, 0.13)), 0.07);

  let qxz = mat2x2f(0.8, 0.6, -0.6, 0.8) * q.xz;
  q = vec3f(qxz.x, q.y, qxz.y);
  let sq = vec3f(q.xy, abs(q.z));

  // top antennae
  let af = 0.05 * sin(0.5 * time + vec3f(0.0, 1.0, 3.0) + vec3f(2.0, 1.0, 0.0) * sign(q.z));
  let b2 = sdBezier(vec3f(0.0), vec3f(-0.1, 0.2, 0.2), vec3f(-0.3, 0.2, 0.3) + af, sq);
  var d3 = b2.x - (0.03 - 0.025 * b2.y);
  d1 = smin(d1, d3, 0.04);
  d3 = sdSphere(sq, vec4f(-0.3, 0.2, 0.3, 0.016) + vec4f(af, 0.0));
  d1 = smin(d1, d3, 0.01);

  // bottom antennae
  let bf = 0.02 * sin(0.3 * time + vec3f(4.0, 1.0, 2.0) + vec3f(3.0, 0.0, 1.0) * sign(q.z));
  let b3 = udSegment(sq, vec3f(0.06, -0.05, 0.0), vec3f(-0.04, -0.2, 0.18) + bf);
  d3 = b3.x - (0.025 - 0.02 * b3.y);
  d1 = smin(d1, d3, 0.06);
  d3 = sdSphere(sq, vec4f(-0.04, -0.2, 0.18, 0.008) + vec4f(bf, 0.0));
  d1 = smin(d1, d3, 0.02);

  // bottom
  var pp = p - vec3f(-0.17, 0.15, 0.0);
  let co = 0.988771078;
  let si = 0.149438132;
  pp = vec3f(mat2x2f(co, -si, si, co) * pp.xy, pp.z);
  d1 = smin(d1, sdEllipsoid(pp, vec3f(0.0), vec3f(0.084, 0.3, 0.15)), 0.05);
  d1 = smax(d1, -sdEllipsoid(pp, vec3f(-0.08, 0.0, 0.0), vec3f(0.06, 0.55, 0.1)), 0.02);

  // displacement
  let dis = text1(5.0 * p.xy);
  let dx = 0.5 + 0.5 * (1.0 - smoothstep(0.5, 1.0, b1.y));
  d1 -= 0.005 * dis * dx * 0.5;
  return Sd(d1, info);
}

fn mapDrop(pIn: vec3f) -> f32 {
  var p = pIn - vec3f(-0.26, 0.25, -0.02);
  p.x -= 2.5 * p.y * p.y;
  return sdCapsule(p, vec3f(0.0, -0.06, 0.0), vec3f(0.014, 0.06, 0.0), 0.037);
}

const LEAF = mat3x3f(0.671212, 0.366685, -0.644218,
                    -0.479426, 0.877583,  0.000000,
                     0.565354, 0.308854,  0.764842);

fn mapLeaf(pIn: vec3f) -> f32 {
  var p = LEAF * (pIn - vec3f(-1.8, 0.6, -0.75));
  p.y += 0.2 * exp2(-abs(2.9 * p.z));
  let ph = 0.25 * 50.0 * p.x - 0.25 * 75.0 * abs(p.z);
  var rr = sin(ph);
  rr = rr * rr;
  rr = rr * rr;
  p.y += 0.005 * rr;
  var r = clamp((p.x + 2.0) / 4.0, 0.0, 1.0);
  r = 0.0001 + r * (1.0 - r) * (1.0 - r) * 6.0;
  rr = sin(ph * 2.0);
  rr = rr * rr;
  rr *= 0.5 + 0.5 * sin(p.x * 12.0);
  let ri = 0.035 * rr;
  let d = sdEllipsoid(p, vec3f(0.0), vec3f(2.0, 0.25 * r, r + ri));
  let d2 = p.y - 0.02;
  return smax(d, -d2, 0.02);
}

struct Opaque { res: vec2f, info: vec4f };

fn mapOpaque(p: vec3f, time: f32) -> Opaque {
  var info = vec4f(0.0);
  // leaf
  var res = vec2f(mapLeaf(p), 4.0);
  // stem
  let b3 = sdBezier(vec3f(-0.15, -1.5, 0.0), vec3f(-0.1, 0.5, 0.0), vec3f(-0.6, 1.5, 0.0), p);
  let d3 = b3.x - 0.04 + 0.02 * b3.y;
  if (d3 < res.x) { res = vec2f(d3, 3.0); }
  // snail (as in iq's code, its matInfo is kept even when the leaf or the stem is closer)
  let boundingVolume = sdCapsule(p, vec3f(0.0), vec3f(-0.6, 0.7, 0.0), 0.55);
  if (boundingVolume < res.x) {
    let snail = mapSnail(p, time);
    info = snail.info;
    if (snail.d < res.x) { res = vec2f(snail.d, 1.0); }
    // shell
    let bb = length(p - vec3f(0.25, 0.3, -0.1)) - 0.6;
    if (bb < res.x) {
      let shell = mapShell(p);
      if (shell.d < res.x) { res = vec2f(shell.d, 2.0); info = shell.info; }
    }
  }
  return Opaque(res, info);
}

fn sdf(p: vec3f, time: f32) -> f32 { return mapOpaque(p, time).res.x; }

// ---- Raster only: iq's render(), shading and post-processing ----

fn calcNormalOpaque(pos: vec3f, eps: f32, time: f32) -> vec3f {
  var n = vec3f(0.0);
  for (var i = 0; i < 4; i++) {
    let e = 0.5773 * (2.0 * vec3f(f32(((i + 3) >> 1u) & 1), f32((i >> 1u) & 1), f32(i & 1)) - 1.0);
    n += e * mapOpaque(pos + eps * e, time).res.x;
  }
  return normalize(n);
}

fn mapLeafWaterDrops(pIn: vec3f) -> f32 {
  let s = pIn - vec3f(-1.8, 0.6, -0.75);
  var p = LEAF * s;
  let q = p;
  p.y += 0.2 * exp(-abs(2.0 * p.z));
  let d1 = sdEllipsoid(q, vec3f(0.5, 0.0, 0.2), vec3f(0.15, 0.13, 0.15));
  let d2 = sdEllipsoid(q, vec3f(0.8, -0.07, -0.15), 0.5 * vec3f(0.15, 0.13, 0.15));
  var d3 = sdEllipsoid(s, vec3f(0.76, -0.8, 0.6), 0.5 * vec3f(0.15, 0.2, 0.15));
  let d4 = sdEllipsoid(q, vec3f(-0.5, 0.09, -0.2), vec3f(0.04, 0.03, 0.04));
  d3 = max(d3, p.y - 0.01);
  return min(min(d1, d4), min(d2, d3));
}
fn mapTransparent(p: vec3f) -> f32 { return min(mapDrop(p), mapLeafWaterDrops(p)); }

fn calcNormalTransparent(pos: vec3f, eps: f32) -> vec3f {
  let e = vec2f(1.0, -1.0) * 0.5773 * eps;
  return normalize(e.xyy * mapTransparent(pos + e.xyy) + e.yyx * mapTransparent(pos + e.yyx) +
    e.yxy * mapTransparent(pos + e.yxy) + e.xxx * mapTransparent(pos + e.xxx));
}

fn calcAO(pos: vec3f, nor: vec3f, time: f32) -> f32 {
  var ao = 0.0;
  for (var i = 0; i < 32; i++) {
    var ap = forwardSF(f32(i), 32.0);
    let h = hash1(f32(i));
    ap *= sign(dot(ap, nor)) * h * 0.1;
    ao += clamp(mapOpaque(pos + nor * 0.01 + ap, time).res.x * 3.0, 0.0, 1.0);
  }
  ao /= 32.0;
  return clamp(ao * 6.0, 0.0, 1.0);
}

fn calcSSS(pos: vec3f, nor: vec3f, time: f32) -> f32 {
  var occ = 0.0;
  for (var i = 0; i < 8; i++) {
    let h = 0.002 + 0.11 * f32(i) / 7.0;
    var dir = normalize(sin(f32(i) * 13.0 + vec3f(0.0, 2.1, 4.2)));
    dir *= sign(dot(dir, nor));
    occ += h - mapOpaque(pos - h * dir, time).res.x;
  }
  occ = clamp(1.0 - 11.0 * occ / 8.0, 0.0, 1.0);
  return occ * occ;
}

fn calcSoftShadow(ro: vec3f, rd: vec3f, k: f32, time: f32) -> f32 {
  var res = 1.0;
  var t = 0.01;
  for (var i = 0; i < 32; i++) {
    let h = mapOpaque(ro + rd * t, time).res.x;
    res = min(res, smoothstep(0.0, 1.0, k * h / t));
    t += clamp(h, 0.04, 0.1);
    if (res < 0.01) { break; }
  }
  return clamp(res, 0.0, 1.0);
}

fn shadeOpaque(ro: vec3f, rd: vec3f, t: f32, time: f32) -> vec3f {
  let pos = ro + t * rd;
  let hit = mapOpaque(pos, time);
  let m = hit.res.y;
  let matInfo = hit.info;
  var nor = calcNormalOpaque(pos, 0.002, time);

  var mateD = vec3f(0.0);
  var mateS = vec3f(0.0);
  var mateK = vec2f(0.0);
  var mateE = vec3f(0.0);
  var focc = 1.0;
  var fsha = 1.0;

  if (m < 1.5) { // snail body
    let dis = text1(5.0 * pos.xy);
    var be = sdEllipsoid(pos, vec3f(-0.3, -0.5, -0.1), vec3f(0.2, 1.0, 0.5));
    be = 1.0 - smoothstep(-0.01, 0.01, be);
    let ff = abs(matInfo.x - 0.20);
    mateS = 6.0 * mix(0.7 * vec3f(2.0, 1.2, 0.2), vec3f(2.5, 1.8, 0.9), ff);
    mateS += 2.0 * dis;
    mateS *= 1.5;
    mateS *= 1.0 + 0.5 * ff * ff;
    mateS *= 1.0 - 0.5 * be;
    mateD = vec3f(1.0, 0.8, 0.4) * dis * 0.015 + vec3f(0.8, 0.4, 0.3) * 0.15 * be;
    mateK = vec2f(60.0, 0.7 + 2.0 * dis);
    var f = clamp(dot(-rd, nor), 0.0, 1.0);
    f = 1.0 - pw(f, 8.0);
    f = 1.0 - (1.0 - f) * (1.0 - tex2(0.3 * pos.xy).x);
    mateS *= vec3f(0.5, 0.1, 0.0) + f * vec3f(0.5, 0.9, 1.0);
    focc = 0.2 + 0.8 * smoothstep(0.0, 0.15, sdSphere(pos, vec4f(0.05, 0.52, 0.0, 0.13)));
  } else if (m < 2.5) { // shell
    let tip = 1.0 - smoothstep(0.05, 0.4, length(pos - vec3f(0.17, 0.2, 0.35)));
    mateD = mix(0.7 * vec3f(0.2, 0.21, 0.22), 0.2 * vec3f(0.15, 0.1, 0.0), tip);
    let uv = vec2f(0.5 * atan2(matInfo.x, matInfo.y) / 3.1416, 1.5 * matInfo.w);
    let ff = 2.0 * matInfo.w + matInfo.z;
    let ral = 0.4 + 0.4 * (0.26 * sin(ff * 6.283185 * 1.0 + 0.0) +
                           0.23 * sin(ff * 6.283185 * 3.0 + 2.0) +
                           0.20 * sin(ff * 6.283185 * 8.0 + 1.0) +
                           0.17 * sin(ff * 6.283185 * 17.0 + 3.0) +
                           0.14 * sin(ff * 6.283185 * 25.0 + 2.0));
    mateD *= 0.25 + 0.75 * ral;
    let pa = smoothstep(-0.2, 0.2, 0.3 + sin(2.0 + 40.0 * uv.x + 3.0 * sin(11.0 * uv.x)));
    var bar = mix(pa, 1.0, smoothstep(0.7, 1.0, tip));
    bar *= select(smoothstep(0.17, 0.21, abs(matInfo.w)), 1.0, matInfo.z < 0.6);
    mateD *= vec3f(0.06, 0.03, 0.0) + vec3f(0.94, 0.97, 1.0) * bar;
    mateK = vec2f(64.0, 0.2);
    mateS = 1.5 * vec3f(1.0, 0.65, 0.6) * (1.0 - tip);
  } else if (m < 3.5) { // plant
    mateD = vec3f(0.05, 0.1, 0.0) * 0.2;
    mateS = vec3f(0.1, 0.2, 0.02) * 25.0;
    mateK = vec2f(5.0, 1.0);
    let fre = clamp(1.0 + dot(nor, rd), 0.0, 1.0);
    mateD += 0.2 * fre * vec3f(1.0, 0.5, 0.1);
    let te = tex2(pos.xy * 0.2);
    mateS *= 0.5 + 1.5 * te;
    mateE = 0.5 * vec3f(0.1, 0.1, 0.03) * (0.2 + 0.8 * te.x);
  } else { // leaf
    var p = LEAF * (pos - vec3f(-1.8, 0.6, -0.75));
    let q = p;
    p.y += 0.2 * exp(-abs(2.0 * p.z));
    let v = smoothstep(0.01, 0.02, abs(p.z));
    let rr = sin(4.0 * 0.25 * 50.0 * p.x - 4.0 * 0.25 * 75.0 * abs(p.z));
    let te = tex2(p.xz * 0.35);
    var r = clamp((p.x + 2.0) / 4.0, 0.0, 1.0);
    r = r * (1.0 - r) * (1.0 - r) * 6.0;
    let ff = length(p.xz / vec2f(2.0, r));
    mateD = mix(vec3f(0.07, 0.1, 0.0), vec3f(0.05, 0.2, 0.01) * 0.25, v);
    mateD = mix(mateD, vec3f(0.16, 0.2, 0.01) * 0.25, ff);
    mateD *= 1.0 + 0.25 * te;
    mateD *= 0.8;
    mateS = vec3f(0.15, 0.2, 0.02) * 0.8;
    mateS *= 1.0 + 0.2 * rr;
    mateS *= 0.8;
    mateK = vec2f(64.0, 0.25);

    let bump = v * 0.15 * (-1.0 + 2.0 * tex3(p.xz));
    nor = normalize(vec3f(nor.x + bump.x, nor.y, nor.z + bump.y));

    // shadows and contact rings of the water drops
    var d1 = sdEllipsoid(q, vec3f(0.5 - 0.07, 0.0, 0.20), vec3f(1.4 * 0.15, 0.13, 0.15));
    var d2 = sdEllipsoid(q, vec3f(0.8 - 0.05, -0.07, -0.15), 0.5 * vec3f(1.3 * 0.15, 0.13, 0.15));
    var d4 = sdEllipsoid(q, vec3f(-0.5 - 0.07, 0.09, -0.20), vec3f(1.4 * 0.04, 0.03, 0.04));
    var dd = min(d1, min(d2, d4));
    fsha = 0.05 + 0.95 * smoothstep(0.0, 0.05, dd);
    d1 = abs(sdCircle(q.xz, vec2f(0.5, 0.20), 0.15));
    d2 = abs(sdCircle(q.xz, vec2f(0.8, -0.15), 0.5 * 0.15));
    d4 = abs(sdCircle(q.xz, vec2f(-0.5, -0.20), 0.04));
    dd = min(d1, min(d2, d4));
    focc *= 0.55 + 0.45 * smoothstep(0.0, 0.08, dd);
    d1 = distance(q.xz, vec2f(0.5 - 0.07, 0.20));
    d2 = distance(q.xz, vec2f(0.8 - 0.03, -0.15));
    fsha += (1.0 - smoothstep(0.0, 0.10, d1)) * 1.5;
    fsha += (1.0 - smoothstep(0.0, 0.05, d2)) * 1.5;
  }

  let hal = normalize(SUN_DIR - rd);
  let fre = clamp(1.0 + dot(nor, rd), 0.0, 1.0);
  let occ = calcAO(pos, nor, time) * focc;
  var sss = calcSSS(pos, nor, time);
  sss = sss * occ + fre * occ + (0.5 + 0.5 * fre) * abs(matInfo.x - 0.2) * occ;

  var dif1 = clamp(dot(nor, SUN_DIR), 0.0, 1.0);
  dif1 *= fsha;
  var sha = 1.0;
  if (dif1 > 0.0001) { sha = calcSoftShadow(pos, SUN_DIR, 20.0, time); }
  dif1 *= sha;
  let spe1 = clamp(dot(nor, hal), 0.0, 1.0);
  let bou = clamp(0.3 - 0.7 * nor.y, 0.0, 1.0);

  // illumination
  var col = vec3f(0.0);
  col += 7.0 * vec3f(1.7, 1.2, 0.6) * dif1 * 2.0;            // sun
  col += 4.0 * vec3f(0.2, 1.2, 1.6) * occ * (0.5 + 0.5 * nor.y); // sky
  col += 1.8 * vec3f(0.1, 2.0, 0.1) * bou * occ;             // bounce
  col *= mateD;
  col += 0.4 * sss * (vec3f(0.15, 0.1, 0.05) + vec3f(0.85, 0.9, 0.95) * dif1) * (0.05 + 0.95 * occ) * mateS; // sss
  col = pw3(col, vec3f(0.6, 0.8, 1.0));
  let k = mateK.x * mateK.y;
  col += vec3f(0.2 * pw(spe1, 1.0 + mateK.x) * dif1 * (0.04 + 0.96 * pw(fre, 4.0)) * k);       // sun lobe 1
  col += vec3f(0.1 * pw(spe1, 1.0 + mateK.x / 3.0) * dif1 * (0.1 + 0.9 * pw(fre, 4.0)) * k);  // sun lobe 2
  col += 0.1 * vec3f(1.0, max(1.5 - 0.7 * col.y, 0.0), 2.0) * occ * occ *
    smoothstep(0.0, 0.3, reflect(rd, nor).y) * k * (0.04 + 0.96 * pw(fre, 5.0));              // sky
  col += mateE;
  return col;
}

fn shadeTransparent(ro: vec3f, rd: vec3f, t: f32, colIn: vec3f, depth: f32) -> vec3f {
  let dz = depth - t;
  let ao = clamp(dz * 50.0, 0.0, 1.0);
  let pos = ro + t * rd;
  let nor = calcNormalTransparent(pos, 0.002);
  let fre = clamp(1.0 + dot(rd, nor), 0.0, 1.0);
  let hal = normalize(SUN_DIR - rd);
  let rfl = reflect(-rd, nor);
  let spe1 = clamp(dot(nor, hal), 0.0, 1.0);
  let spe2 = clamp(dot(rfl, SUN_DIR), 0.0, 1.0);
  let ds = 1.6 - colIn.y;
  var col = colIn * mix(vec3f(0.0), vec3f(0.4, 0.6, 0.4), ao);
  col += ds * 1.5 * vec3f(1.0, 0.9, 0.8) * pw(spe1, 80.0);
  col += ds * 0.2 * vec3f(0.9, 1.0, 1.0) * smoothstep(0.4, 0.8, fre);
  col += ds * 0.9 * vec3f(0.6, 0.7, 1.0) * smoothstep(-0.5, 0.5, -reflect(rd, nor).y) * smoothstep(0.2, 0.4, fre);
  col += ds * 0.5 * vec3f(1.0, 0.9, 0.8) * pw(spe2, 80.0);
  col += ds * 0.5 * vec3f(1.0, 0.9, 0.8) * pw(spe2, 16.0);
  col += vec3f(0.8, 1.0, 0.8) * 0.65 * smoothstep(0.3, 0.6, text1(0.7 * nor.xy)) * (0.1 + 0.9 * fre * fre);
  // hide aliasing a bit
  return mix(col, colIn, smoothstep(0.6, 1.0, fre));
}

// iq's intersectTransparent: like his, the last t counts as a hit even without convergence.
fn intersectTransparent(ro: vec3f, rd: vec3f, mindist: f32, maxdist: f32) -> f32 {
  var t = mindist;
  for (var i = 0; i < 64; i++) {
    let h = mapTransparent(ro + t * rd);
    if (h < 0.001 * t || t > maxdist) { break; }
    t += h;
  }
  return t;
}

fn background(d: vec3f) -> vec3f {
  // cheap cubemap
  let n = abs(d);
  var uv = d.xy / d.z;
  if (n.x > n.y && n.x > n.z) { uv = d.yz / d.x; } else if (n.y > n.x && n.y > n.z) { uv = d.zx / d.y; }
  // fancy blur
  var col = vec3f(0.0);
  for (var i = 0; i < 200; i++) {
    let h = f32(i) / 200.0;
    let an = 31.0 * 6.2831 * h;
    let ofs = vec2f(cos(an), sin(an)) * h;
    col = smax3(col, tex2Blur(uv * 0.25 + 0.0075 * ofs).yxz, 0.5);
  }
  return pw3(col, vec3f(3.5, 3.0, 6.0)) * 0.2;
}

// iq's render() past the opaque intersection: tOpaque is the eye distance of the opaque hit
// (beyond MAXDIST: background), then the transparent drops, sun glare and grading.
fn iqRender(ro: vec3f, rd: vec3f, tOpaque: f32, q: vec2f, time: f32) -> vec3f {
  var col: vec3f;
  var maxdist = MAXDIST;
  if (tOpaque < maxdist) {
    col = shadeOpaque(ro, rd, tOpaque, time);
    maxdist = tOpaque;
  } else {
    col = background(rd);
  }
  let tt = intersectTransparent(ro, rd, MINDIST, maxdist);
  if (tt < maxdist) { col = shadeTransparent(ro, rd, tt, col, maxdist); }

  let sun = clamp(dot(rd, SUN_DIR), 0.0, 1.0);
  col += vec3f(1.5, 0.8, 0.7) * pw(sun, 4.0);
  col = pw3(col, vec3f(0.45));
  col = vec3f(1.05, 1.0, 1.0) * col * (0.7 + 0.3 * col * max(3.0 - 2.0 * col, vec3f(0.0))) + vec3f(0.0, 0.0, 0.04);
  col *= 0.3 + 0.7 * pw(16.0 * q.x * q.y * (1.0 - q.x) * (1.0 - q.y), 0.1);
  col = clamp(col, vec3f(0.0), vec3f(1.0));
  // iq writes display values: undo the engine's sRGB encoding (render.tonemap = "none").
  return select(pow((col + 0.055) / 1.055, vec3f(2.4)), col / 12.92, col <= vec3f(0.04045));
}

// iq's eye: it swings slowly around the snail.
fn eye(time: f32) -> vec3f {
  let an = 1.87 - 0.04 * (1.0 - cos(0.5 * time));
  return vec3f(-0.4, 0.2, 0.0) + 2.2 * vec3f(cos(an), 0.0, sin(an));
}

fn sky(rd: vec3f, time: f32, uv: vec2f) -> vec3f { return iqRender(eye(time), rd, 1e9, uv, time); }
fn shade(p: vec3f, n: vec3f, rd: vec3f, t: f32, time: f32, uv: vec2f) -> vec3f {
  return iqRender(p - t * rd, rd, t, uv, time);
}
`;

// iq's eye and his setCamera(), a plain look-at of ta = (-0.6, 0.2, 0) since ro.y = ta.y;
// rd = ca * vec3(p, -2.8) gives the vertical field of view.
const cameraAt = time => {
  const an = 1.87 - 0.04 * (1 - Math.cos(0.5 * time));
  return {
    eye: [-0.4 + 2.2 * Math.cos(an), 0.2, 2.2 * Math.sin(an)],
    target: [-0.6, 0.2, 0],
    fov: 2 * Math.atan(1 / 2.8) * 180 / Math.PI,
    projection: "perspective",
  };
};

// The eye sits inside the bounds, which hold everything within iq's maxdist of 4: the whole
// screen goes through shade()/sky().
new ImplicitSurface({
  sdf: wgsl,
  bounds: { min: [-5.2, -4, -2.2], max: [3.2, 4.4, 6.4] },
  maxSteps: 160,
  precision: 0.001,
  stepScale: 0.9,
});

for (let frame = START * FPS; frame <= END * FPS; frame++) {
  setCamera(cameraAt(frame / FPS));
  await addCameraKeyframe(frame);
}

render.backend = "raster";
render.resolution = mobile ? 256 : RESOLUTION.join("x");
render.environment = true;
render.tonemap = "none";
await setTime(STILL * FPS);
await setCameraTime(STILL * FPS);
await render(1);
// await save("iq-snail-raster.png");
// await video("iq-snail-raster.mp4", { start: START * FPS, end: END * FPS, fps: FPS });
