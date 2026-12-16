// "Happy Jumping" (Inigo Quilez, 2019, https://www.shadertoy.com/view/3lsSzf, CC BY-NC-SA 3.0)
// ported to a GPU ImplicitSurface: iq's map() runs unchanged in WGSL and is sphere-traced
// every frame by the raster and the path tracer, so the creature, the ground ripples, the
// rising bubbles and the candies animate exactly as in the original. In raster, shade() and
// sky() are iq's render() and post-processing verbatim (real time, matching the original);
// the path tracer ignores them and lights the scene physically (sun + iq's sky).
// npm run script -- examples/scripts/happy-jumping.js --out docs/images/happy-jumping

// Shadertoy iTime in seconds = timeline code / 24 (the default 0-240 timeline covers 10 s).
const FPS = 24;
const START = 0;
const END = 10;
const STILL = 9.5;

const wgsl = /* wgsl */ `
fn smin1(a: f32, b: f32, k: f32) -> f32 {
  let h = max(k - abs(a - b), 0.0);
  return min(a, b) - h * h * 0.25 / k;
}
fn smin2(a: vec2f, b: vec2f, k: f32) -> vec2f {
  let h = clamp(0.5 + 0.5 * (b.x - a.x) / k, 0.0, 1.0);
  return mix(b, a, h) - k * h * (1.0 - h);
}
fn smax1(a: f32, b: f32, k: f32) -> f32 {
  let h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
  return mix(a, b, h) + k * h * (1.0 - h);
}
fn sdSphere(p: vec3f, s: f32) -> f32 { return length(p) - s; }
fn sdEllipsoid(p: vec3f, r: vec3f) -> f32 {
  let k0 = length(p / r);
  let k1 = length(p / (r * r));
  return k0 * (k0 - 1.0) / k1;
}
fn sdStick(p: vec3f, a: vec3f, b: vec3f, r1: f32, r2: f32) -> vec2f {
  let pa = p - a;
  let ba = b - a;
  let h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return vec2f(length(pa - ba * h) - mix(r1, r2, h * h * (3.0 - 2.0 * h)), h);
}
fn opU(d1: vec4f, d2: vec4f) -> vec4f { return select(d2, d1, d1.x < d2.x); }
// GLSL mat2(c, s, -s, c) * v and GLSL mod (floored).
fn rot2(c: f32, s: f32, v: vec2f) -> vec2f { return vec2f(c * v.x - s * v.y, s * v.x + c * v.y); }
fn gmod(x: f32, y: f32) -> f32 { return x - y * floor(x / y); }

struct HappyJumping { res: vec4f, href: f32 };

// iq's map(): res = (distance, material id, limb/candy parameter, occlusion).
fn happyMap(pos: vec3f, atime: f32, itime: f32) -> HappyJumping {
  var href = 0.0;
  let t1 = fract(atime);
  let t4 = abs(fract(atime * 0.5) - 0.5) / 0.5;
  let p = 4.0 * t1 * (1.0 - t1);
  let pp = 4.0 * (1.0 - 2.0 * t1);
  let cen = vec3f(0.5 * (-1.0 + 2.0 * t4), pow(p, 2.0 - smoothstep(0.0, 0.25, p)) + 0.1,
    floor(atime) + pow(t1, 0.7) - 1.0);

  // body
  let uu = normalize(vec2f(1.0, -pp));
  let vv = vec2f(-uu.y, uu.x);
  var sy = 0.5 + 0.5 * p;
  let compress = 1.0 - smoothstep(0.0, 0.4, p);
  sy = sy * (1.0 - compress) + compress;
  let sz = 1.0 / sy;
  var q = pos - cen;
  let rot = -0.25 * (-1.0 + 2.0 * t4);
  q = vec3f(rot2(cos(rot), sin(rot), q.xy), q.z);
  var r = q;
  href = q.y;
  q = vec3f(q.x, dot(uu, q.yz), dot(vv, q.yz));
  var res = vec4f(sdEllipsoid(q, vec3f(0.25, 0.25 * sy, 0.25 * sz)), 2.0, 0.0, 1.0);

  if (res.x < 1.0) {
    let t2 = fract(atime + 0.8);
    let p2 = 0.5 - 0.5 * cos(6.2831 * t2);
    r.z += 0.05 - 0.2 * p2;
    r.y += 0.2 * sy - 0.2;
    let sq = vec3f(abs(r.x), r.yz);

    // head
    var h = r;
    var hr = sin(0.791 * atime);
    hr = 0.7 * sign(hr) * smoothstep(0.5, 0.7, abs(hr));
    let hxz = rot2(cos(hr), sin(hr), h.xz);
    h = vec3f(hxz.x, h.y, hxz.y);
    let hq = vec3f(abs(h.x), h.yz);
    var d = sdEllipsoid(h - vec3f(0.0, 0.20, 0.02), vec3f(0.08, 0.2, 0.15));
    let d2 = sdEllipsoid(h - vec3f(0.0, 0.21, -0.1), vec3f(0.20, 0.2, 0.20));
    d = smin1(d, d2, 0.1);
    res.x = smin1(res.x, d, 0.1);

    // belly wrinkles
    let yy = r.y - 0.02 - 2.5 * r.x * r.x;
    res.x += 0.001 * sin(yy * 120.0) * (1.0 - smoothstep(0.0, 0.1, abs(yy)));

    // arms
    let arms = sdStick(sq, vec3f(0.18 - 0.06 * hr * sign(r.x), 0.2, -0.05),
      vec3f(0.3 + 0.1 * p2, -0.2 + 0.3 * p2, -0.15), 0.03, 0.06);
    let armBlend = smin2(res.xz, arms, 0.01 + 0.04 * (1.0 - arms.y) * (1.0 - arms.y) * (1.0 - arms.y));
    res.x = armBlend.x;
    res.z = armBlend.y;

    // ears
    let t3 = fract(atime + 0.9);
    let p3 = 4.0 * t3 * (1.0 - t3);
    let ear = sdStick(hq, vec3f(0.15, 0.32, -0.05), vec3f(0.2 + 0.05 * p3, 0.2 + 0.2 * p3, -0.07), 0.01, 0.04);
    let earBlend = smin2(res.xz, ear, 0.01);
    res.x = earBlend.x;
    res.z = earBlend.y;

    // mouth
    d = sdEllipsoid(h - vec3f(0.0, 0.15 + 4.0 * hq.x * hq.x, 0.15), vec3f(0.1, 0.04, 0.2));
    res.w = 0.3 + 0.7 * clamp(d * 150.0, 0.0, 1.0);
    res.x = smax1(res.x, -d, 0.03);

    // legs
    let t6 = cos(6.2831 * (atime * 0.5 + 0.25));
    let ccc = cos(1.57 * t6 * sign(r.x));
    let sss = sin(1.57 * t6 * sign(r.x));
    var base = vec3f(0.12, -0.07, -0.1);
    base.y -= 0.1 / sy;
    let legs = sdStick(sq, base, base + vec3f(0.2, -ccc, sss) * 0.2, 0.04, 0.07);
    let legBlend = smin2(res.xz, legs, 0.07);
    res.x = legBlend.x;
    res.z = legBlend.y;

    // eye (the blink follows the unshifted Shadertoy clock)
    let blink = pow(0.5 + 0.5 * sin(2.1 * itime), 20.0);
    let eyeball = sdSphere(hq - vec3f(0.08, 0.27, 0.06), 0.065 + 0.02 * blink);
    res.x = smin1(res.x, eyeball, 0.03);
    var cq = hq - vec3f(0.1, 0.34, 0.08);
    cq = vec3f(rot2(0.8, 0.6, cq.xy), cq.z);
    d = sdEllipsoid(cq, vec3f(0.06, 0.03, 0.03));
    res.x = smin1(res.x, d, 0.03);
    let eo = 1.0 - 0.5 * smoothstep(0.01, 0.04, length((hq.xy - vec2f(0.095, 0.285)) * vec2f(1.0, 1.1)));
    res = opU(res, vec4f(sdSphere(hq - vec3f(0.08, 0.28, 0.08), 0.060), 3.0, 0.0, eo));
    res = opU(res, vec4f(sdSphere(hq - vec3f(0.075, 0.28, 0.102), 0.0395), 4.0, 0.0, 1.0));
  }

  // ground
  var fh = -0.1 - 0.05 * (sin(pos.x * 2.0) + sin(pos.z * 2.0));
  let t5 = fract(atime + 0.05);
  let k = length(pos.xz - cen.xz);
  let tt = t5 * 15.0 - 6.2831 - k * 3.0;
  fh -= 0.1 * exp(-k * k) * sin(tt) * exp(-max(tt, 0.0) / 2.0) * smoothstep(0.0, 0.01, t5);
  var d = pos.y - fh;

  // bubbles
  {
    let vp = vec3f(gmod(abs(pos.x), 3.0), pos.y, gmod(pos.z + 1.5, 3.0) - 1.5);
    let id = vec2f(floor(pos.x / 3.0), floor((pos.z + 1.5) / 3.0));
    let fid = id.x * 11.1 + id.y * 31.7;
    let fy = fract(fid * 1.312 + atime * 0.1);
    let y = -1.0 + 4.0 * fy;
    var rad = vec3f(0.7, 1.0 + 0.5 * sin(fid), 0.7);
    rad -= 0.1 * (sin(pos.x * 3.0) + sin(pos.y * 4.0) + sin(pos.z * 5.0));
    let siz = 4.0 * fy * (1.0 - fy);
    var d2 = sdEllipsoid(vp - vec3f(2.0, y, 0.0), siz * rad);
    d2 -= 0.03 * smoothstep(-1.0, 1.0, sin(18.0 * pos.x) + sin(18.0 * pos.y) + sin(18.0 * pos.z));
    d2 *= 0.6;
    d2 = min(d2, 2.0);
    d = smin1(d, d2, 0.32);
    if (d < res.x) { res = vec4f(d, 1.0, 0.0, 1.0); }
  }

  // candy
  {
    let fs = 5.0;
    let qos = fs * vec3f(pos.x, pos.y - fh, pos.z);
    let id = vec2f(floor(qos.x + 0.5), floor(qos.z + 0.5));
    var vp = vec3f(fract(qos.x + 0.5) - 0.5, qos.y, fract(qos.z + 0.5) - 0.5);
    let jitter = 0.1 * cos(id.x * 130.143 + id.y * 120.372 + vec2f(0.0, 2.0));
    vp = vec3f(vp.x + jitter.x, vp.y, vp.z + jitter.y);
    let den = sin(id.x * 0.1 + sin(id.y * 0.091)) + sin(id.y * 0.1);
    let fid = id.x * 0.143 + id.y * 0.372;
    let ra = smoothstep(0.0, 0.1, den * 0.1 + fract(fid) - 0.95);
    d = sdSphere(vp, 0.35 * ra) / fs;
    if (d < res.x) { res = vec4f(d, 5.0, qos.y, 1.0); }
  }
  return HappyJumping(res, href);
}

// mainImage(): time += -2.6; time *= 0.9.
fn sdf(p: vec3f, time: f32) -> f32 {
  return happyMap(p, (time - 2.6) * 0.9, time).res.x;
}

// iq's material block: rgb = albedo, a = specular weight ks.
fn attributes(p: vec3f, time: f32) -> vec4f {
  let atime = (time - 2.6) * 0.9;
  let m = happyMap(p, atime, time);
  let res = m.res;
  var col = vec3f(0.2);
  var ks = 1.0;
  if (res.y > 4.5) {
    col = vec3f(0.07, 0.024, 0.0);
    let id = floor(5.0 * p.xz + 0.5);
    col += 0.018 * cos((id.x * 11.1 + id.y * 37.341) + vec3f(0.0, 1.0, 2.0));
    col = max(col, vec3f(0.0));
  } else if (res.y > 3.5) {
    col = vec3f(0.0);
  } else if (res.y > 2.5) {
    // The iris ring is iq's occlusion term eo: kept as a color pattern.
    col = vec3f(0.2) * res.w;
  } else if (res.y > 1.5) {
    col = mix(vec3f(0.08, 0.05, 0.002) * 0.9, vec3f(0.18, 0.05, 0.02), res.z * res.z);
    col = mix(col, vec3f(0.14, 0.09, 0.06), (1.0 - res.z) * smoothstep(-0.15, 0.15, -m.href));
  } else {
    col = vec3f(0.023, 0.040, 0.009) * 1.08;
    let f = 0.2 * (-1.0 + 2.0 * smoothstep(-0.2, 0.2, sin(18.0 * p.x) + sin(18.0 * p.y) + sin(18.0 * p.z)));
    col += f * vec3f(0.03, 0.03, 0.01);
    ks = 0.5 + p.y * 0.15;
    // footprints
    let mp = vec2f(p.x - 0.5 * (gmod(floor(p.z + 0.5), 2.0) * 2.0 - 1.0), fract(p.z + 0.5) - 0.5);
    var mark = 1.0 - smoothstep(0.1, 0.5, length(mp));
    mark *= smoothstep(0.0, 0.1, floor(atime) - floor(p.z + 0.5));
    col *= mix(vec3f(1.0), vec3f(0.5, 0.5, 0.4), mark);
    ks *= 1.0 - 0.5 * mark;
  }
  return vec4f(col, ks);
}

// ---- Raster only: iq's render() and post-processing, verbatim (the path tracer ignores them) ----
fn iqMap(p: vec3f, time: f32) -> f32 { return happyMap(p, (time - 2.6) * 0.9, time).res.x; }
fn calcSoftshadow(ro: vec3f, rd: vec3f, time: f32) -> f32 {
  var res = 1.0;
  var tmax = 12.0;
  let tp = (3.5 - ro.y) / rd.y;
  if (tp > 0.0) { tmax = min(tmax, tp); }
  var t = 0.02;
  for (var i = 0; i < 50; i++) {
    let h = iqMap(ro + rd * t, time);
    res = min(res, 16.0 * h / t);
    t += clamp(h, 0.05, 0.40);
    if (res < 0.005 || t > tmax) { break; }
  }
  return clamp(res, 0.0, 1.0);
}
fn calcOcclusion(pos: vec3f, nor: vec3f, time: f32) -> f32 {
  var occ = 0.0;
  var sca = 1.0;
  for (var i = 0; i < 5; i++) {
    let h = 0.01 + 0.11 * f32(i) / 4.0;
    occ += (h - iqMap(pos + h * nor, time)) * sca;
    sca *= 0.95;
  }
  return clamp(1.0 - 2.0 * occ, 0.0, 1.0);
}
fn skyColor(rd: vec3f) -> vec3f {
  var col = vec3f(0.5, 0.8, 0.9) - max(rd.y, 0.0) * 0.5;
  var uv = 1.5 * rd.xz / rd.y;
  var cl = 1.0 * (sin(uv.x) + sin(uv.y));
  uv = 2.1 * vec2f(0.8 * uv.x + 0.6 * uv.y, -0.6 * uv.x + 0.8 * uv.y);
  cl += 0.5 * (sin(uv.x) + sin(uv.y));
  col += 0.1 * (-1.0 + 2.0 * smoothstep(-0.1, 0.1, cl - 0.4));
  return mix(col, vec3f(0.5, 0.7, 0.9), exp(-10.0 * max(rd.y, 0.0)));
}
// Gamma, grading and vignetting of mainImage(), returned as the linear value the
// engine's sRGB encoder turns back into iq's display value (render.tonemap = "none").
fn iqDisplay(col: vec3f, q: vec2f) -> vec3f {
  var tot = pow(max(col, vec3f(0.0)), vec3f(0.4545));
  tot = clamp(tot * vec3f(1.05, 0.95, 0.9), vec3f(0.0), vec3f(1.0));
  tot = tot * 0.5 + 0.5 * tot * tot * (3.0 - 2.0 * tot);
  tot *= 0.5 + 0.5 * pow(16.0 * q.x * q.y * (1.0 - q.x) * (1.0 - q.y), 0.25);
  return select(pow((tot + 0.055) / 1.055, vec3f(2.4)), tot / 12.92, tot <= vec3f(0.04045));
}
fn sky(rd: vec3f, time: f32, uv: vec2f) -> vec3f { return iqDisplay(skyColor(rd), uv); }
fn shade(pos: vec3f, nor: vec3f, rd: vec3f, t: f32, time: f32, uv: vec2f) -> vec3f {
  // castRay() stops at tmax = 20: farther hits are sky.
  if (t > 20.0) { return sky(rd, time, uv); }
  let atime = (time - 2.6) * 0.9;
  let m = happyMap(pos, atime, time);
  let res = m.res;
  let refl = reflect(rd, nor);
  var focc = res.w;
  var col = vec3f(0.2);
  var ks = 1.0;
  if (res.y > 4.5) {
    col = vec3f(0.07, 0.024, 0.0);
    let id = floor(5.0 * pos.xz + 0.5);
    col += 0.018 * cos((id.x * 11.1 + id.y * 37.341) + vec3f(0.0, 1.0, 2.0));
    col = max(col, vec3f(0.0));
    focc = clamp(4.0 * res.z, 0.0, 1.0);
  } else if (res.y > 3.5) {
    col = vec3f(0.0);
  } else if (res.y > 2.5) {
    col = vec3f(0.2);
  } else if (res.y > 1.5) {
    col = mix(vec3f(0.08, 0.05, 0.002) * 0.9, vec3f(0.18, 0.05, 0.02), res.z * res.z);
    col = mix(col, vec3f(0.14, 0.09, 0.06), (1.0 - res.z) * smoothstep(-0.15, 0.15, -m.href));
  } else {
    col = vec3f(0.023, 0.040, 0.009) * 1.08;
    let f = 0.2 * (-1.0 + 2.0 * smoothstep(-0.2, 0.2, sin(18.0 * pos.x) + sin(18.0 * pos.y) + sin(18.0 * pos.z)));
    col += f * vec3f(0.03, 0.03, 0.01);
    ks = 0.5 + pos.y * 0.15;
    let mp = vec2f(pos.x - 0.5 * (gmod(floor(pos.z + 0.5), 2.0) * 2.0 - 1.0), fract(pos.z + 0.5) - 0.5);
    var mark = 1.0 - smoothstep(0.1, 0.5, length(mp));
    mark *= smoothstep(0.0, 0.1, floor(atime) - floor(pos.z + 0.5));
    col *= mix(vec3f(1.0), vec3f(0.5, 0.5, 0.4), mark);
    ks *= 1.0 - 0.5 * mark;
  }

  // lighting (sun, sky, bounce, back, sss)
  let occ = calcOcclusion(pos, nor, time) * focc;
  let fre = clamp(1.0 + dot(nor, rd), 0.0, 1.0);
  let sun_lig = normalize(vec3f(0.6, 0.35, 0.5));
  let sun_dif = clamp(dot(nor, sun_lig), 0.0, 1.0);
  let sun_hal = normalize(sun_lig - rd);
  let sun_sha = calcSoftshadow(pos, sun_lig, time);
  let sun_spe = ks * pow(clamp(dot(nor, sun_hal), 0.0, 1.0), 8.0) * sun_dif
    * (0.04 + 0.96 * pow(clamp(1.0 + dot(sun_hal, rd), 0.0, 1.0), 5.0));
  let sky_dif = sqrt(clamp(0.5 + 0.5 * nor.y, 0.0, 1.0));
  let sky_spe = ks * smoothstep(0.0, 0.5, refl.y) * (0.04 + 0.96 * pow(fre, 4.0));
  let bou_dif = sqrt(clamp(0.1 - 0.9 * nor.y, 0.0, 1.0)) * clamp(1.0 - 0.1 * pos.y, 0.0, 1.0);
  let bac_dif = clamp(0.1 + 0.9 * dot(nor, normalize(vec3f(-sun_lig.x, 0.0, -sun_lig.z))), 0.0, 1.0);
  let sss_dif = fre * sky_dif * (0.25 + 0.75 * sun_dif * sun_sha);
  var lin = vec3f(0.0);
  lin += 12.00 * sun_dif * vec3f(1.35, 1.00, 0.70) * vec3f(sun_sha, sun_sha * sun_sha * 0.5 + 0.5 * sun_sha, sun_sha * sun_sha);
  lin += 2.00 * sky_dif * vec3f(0.50, 0.70, 1.00) * occ;
  lin += 2.00 * bou_dif * vec3f(0.20, 0.70, 0.10) * occ;
  lin += 2.00 * bac_dif * vec3f(0.45, 0.35, 0.25) * occ;
  lin += 4.50 * sss_dif * vec3f(1.30, 1.10, 1.00) * occ;
  col = col * lin;
  col += 9.00 * sun_spe * vec3f(1.10, 0.90, 0.70) * sun_sha;
  col += 0.50 * sky_spe * vec3f(0.40, 0.60, 1.30) * occ * occ;
  col = pow(col, vec3f(0.8, 0.9, 1.0));
  // fog
  col = mix(col, vec3f(0.5, 0.7, 0.9), 1.0 - exp(-0.0001 * t * t * t));
  return iqDisplay(col, uv);
}
`;

// One shader for every iq material: albedo and specular weight come from attributes().
const attributes = new Geompropvalue("vector4");
attributes.geomprop = "sdf";
const albedo = new Convert("ND_convert_vector4_color3");
albedo.in = attributes.out;
const channels = new Separate4("ND_separate4_vector4");
channels.in = attributes.out;
const surface = new StandardSurface();
surface.base_color = albedo.out;
surface.specular = channels.outw;
surface.specular_roughness = 0.65;
surface.specular_IOR = 1.5;

// The creature advances by one unit per jump: the marching box covers its whole run, and
// its top at y = 3.5 is iq's bounding plane.
const atime = t => (t - 2.6) * 0.9;
const world = new ImplicitSurface({
  sdf: wgsl,
  bounds: { min: [-12, -1.6, atime(START) - 21], max: [12, 3.5, atime(END) + 3] },
  maxSteps: 256,
  precision: 0.0005,
  material: surface,
});

// iq's sky dome, baked exactly per direction into an RGBE latlong environment.
const skyRadiance = (x, y, z) => {
  const up = Math.max(y, 0);
  const col = [0.5 - up * 0.5, 0.8 - up * 0.5, 0.9 - up * 0.5];
  let u = 1.5 * x / y, v = 1.5 * z / y;
  let cloud = Math.sin(u) + Math.sin(v);
  [u, v] = [2.1 * (0.8 * u + 0.6 * v), 2.1 * (-0.6 * u + 0.8 * v)];
  cloud += 0.5 * (Math.sin(u) + Math.sin(v));
  const s = Math.min(1, Math.max(0, (cloud - 0.4 + 0.1) / 0.2));
  const clouds = 0.1 * (-1 + 2 * s * s * (3 - 2 * s));
  const horizon = Math.exp(-10 * up);
  return col.map((c, i) => (c + (Number.isFinite(clouds) ? clouds : 0)) * (1 - horizon) + [0.5, 0.7, 0.9][i] * horizon);
};
const skyTexture = (width, height) => {
  const header = `#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${height} +X ${width}\n`;
  const bytes = new Uint8Array(header.length + width * height * 4);
  for (let i = 0; i < header.length; i++) bytes[i] = header.charCodeAt(i);
  let offset = header.length;
  for (let row = 0; row < height; row++) {
    const theta = Math.PI * (row + 0.5) / height;
    for (let column = 0; column < width; column++) {
      const phi = 2 * Math.PI * (column + 0.5) / width;
      const rgb = skyRadiance(-Math.sin(theta) * Math.cos(phi), Math.cos(theta), -Math.sin(theta) * Math.sin(phi));
      const peak = Math.max(...rgb);
      const exponent = peak > 1e-32 ? Math.ceil(Math.log2(peak) + 1e-9) : -128;
      const scale = 256 / 2 ** exponent;
      // Flat scanlines must not start like an RLE marker (2, 2): nudge that green byte.
      const g = Math.min(255, Math.floor(rgb[1] * scale));
      bytes.set([Math.min(255, Math.floor(rgb[0] * scale)), column === 0 && g === 2 ? 3 : g,
        Math.min(255, Math.floor(rgb[2] * scale)), peak > 1e-32 ? exponent + 128 : 0], offset);
      offset += 4;
    }
  }
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:image/vnd.radiance;base64,${btoa(binary)}`;
};
new DomeLight({ texture: skyTexture(512, 256), intensity: 1 });

// iq's sun: direction normalize(0.6, 0.35, 0.5), radiance 12 * (1.35, 1, 0.7) on his albedos,
// i.e. an irradiance of 12 pi for a Lambertian surface.
const sun = [0.6, 0.35, 0.5].map((v, _, a) => v / Math.hypot(...a));
new DistantLight({
  rotate: [-Math.asin(sun[1]) * 180 / Math.PI, Math.atan2(sun[0], sun[2]) * 180 / Math.PI, 0],
  color: [1.35, 1, 0.7],
  intensity: 12 * Math.PI,
});

// iq's camera, keyed on every frame (it bounces at 12 rad/s on landings).
const cameraAt = t => {
  const time = atime(t);
  const cl = Math.sin(0.5 * time);
  const an = 1.57 + 0.7 * Math.sin(0.15 * time);
  const target = [0, 0.65, -0.6 + time - 0.4 * cl];
  const eye = [target[0] + 1.3 * Math.cos(an), target[1] - 0.25, target[2] + 1.3 * Math.sin(an)];
  let ti = time - 0.15 - Math.floor(time - 0.15);
  ti = 4 * ti * (1 - ti);
  const ramp = Math.min(1, Math.max(0, (cl - 0.4) / 0.5));
  target[1] += 0.15 * ti * ti * (3 - 2 * ti) * ramp * ramp * (3 - 2 * ramp);
  const bounce = -1 + 2 * Math.abs(time * 0.5 - Math.floor(time * 0.5) - 0.5) / 0.5;
  const edge = Math.min(1, Math.max(0, (Math.abs(bounce) - 0.85) / 0.15));
  const shake = 0.06 * edge * edge * (3 - 2 * edge);
  [0, 2, 4].forEach((phase, axis) => { eye[axis] += shake * Math.sin(time * 12 + phase); });
  return { eye, target, fov: 2 * Math.atan(1 / 1.8) * 180 / Math.PI, projection: "perspective" };
};
for (let frame = START * FPS; frame <= END * FPS; frame++) {
  setCamera(cameraAt(frame / FPS));
  await addCameraKeyframe(frame);
}

render.resolution = "1280x720";
render.environment = true;
render.tonemap = "none";
await setTime(STILL * FPS);
await setCameraTime(STILL * FPS);

// Raster: iq's own shading and post-processing through shade()/sky(), no engine grading.
render.backend = "raster";
await render(1);
// await save("happy-jumping-raster.png");
// await video("happy-jumping-raster.mp4", { start: START * FPS, end: END * FPS, fps: FPS });

// Path tracing: physical lighting, with an approximation of iq's grading
// (warm saturation, S-curve contrast and vignetting).
const grade = new ImageShader();
grade.contrast = 1.1;
grade.saturation = 1.25;
grade.vignette = 0.2;
await postprocess(grade.out);
render.backend = "pathtracing";
render.depth = 4;
await render(256);
// await save("happy-jumping-pathtracing.png");
// await video("happy-jumping-pathtracing.mp4", { start: START * FPS, end: END * FPS, fps: FPS, samples: 64, denoise: true });
