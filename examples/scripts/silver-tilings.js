// "silver tilings" (florian berger / flockaroo, 2017, CC BY-NC-SA 3.0) ported to a GPU
// ImplicitSurface: his dist() is kept as is, minus the inner sphere. A truchet pattern of torus
// segments is laid on an icosahedron, subdivided three times on the unit sphere, and gets an
// emissive MaterialX material loaded from a .mtlx file. The core (his distSphere(pos, .88)) is a
// plain Sphere with its own material. The texture lookups become hashes: iChannel2 is a periodic
// 64x64 RGBA value noise (bilinear like the texture) and iChannel0 a per-triangle hash.
// GLSL inverse(mat3) becomes the cross-product cofactors, and the eye's orbit turns the field.
// npm run script -- examples/scripts/silver-tilings.js --out docs/images/silver-tilings

const FPS = 24;
const START = 0;
const END = 12;
const STILL = 3;
const RESOLUTION = [1280, 720];
const mobile = capabilities()?.mobile === true;

const wgsl = /* wgsl */ `
const PI2 = 6.28318531;
const ROT = mat2x2f(0.809016994374947, 0.587785252292473, -0.587785252292473, 0.809016994374947);

struct Tri { p1: vec3f, p2: vec3f, p3: vec3f };

fn pcg4d(seed: vec4u) -> vec4u {
  var v = seed * 1664525u + 1013904223u;
  v.x += v.y * v.w; v.y += v.z * v.x; v.z += v.x * v.y; v.w += v.y * v.z;
  v ^= v >> vec4u(16u);
  v.x += v.y * v.w; v.y += v.z * v.x; v.z += v.x * v.y; v.w += v.y * v.z;
  return v;
}

// iChannel2: a 64x64 RGBA noise texture with repeat wrapping and bilinear filtering.
fn texel(i: vec2i) -> vec4f {
  return vec4f(pcg4d(vec4u(vec2u(i & vec2i(63)), 2u, 0u))) * (1.0 / 4294967295.0);
}
fn noiseTexture(uv: vec2f) -> vec4f {
  let x = uv * 64.0 - 0.5;
  let i = vec2i(floor(x));
  let f = x - floor(x);
  return mix(mix(texel(i), texel(i + vec2i(1, 0)), f.x),
             mix(texel(i + vec2i(0, 1)), texel(i + vec2i(1, 1)), f.x), f.y);
}

// 3D random values: product of the 2D noise in the xy, xz and zy planes.
fn getRand(pos: vec3f) -> vec4f {
  var r = noiseTexture(pos.xy) * 2.0 - 1.0;
  r *= noiseTexture(pos.xz) * 2.0 - 1.0;
  r *= noiseTexture(pos.zy) * 2.0 - 1.0;
  return r;
}

// iChannel0 read at the triangle's vertex sum: one random value per triangle.
fn getRand01Sph(pos: vec3f) -> f32 {
  return f32(pcg4d(vec4u(bitcast<vec3u>(vec3i(round(pos * 4096.0))), 7u)).x) * (1.0 / 4294967295.0);
}

fn weight(p: vec3f) -> f32 { return p.x + p.y * 0.01 + p.z * 0.0001; }

// Always sort by X, then Y, then Z: a unique order of the edges.
fn sortXYZ(t: Tri) -> Tri {
  var a = t.p1;
  var b = t.p2;
  var c = t.p3;
  if (weight(c) > weight(b)) { let d = c; c = b; b = d; }
  if (weight(b) > weight(a)) { let d = b; b = a; a = d; }
  if (weight(c) > weight(b)) { let d = c; c = b; b = d; }
  if (weight(b) > weight(a)) { let d = b; b = a; a = d; }
  return Tri(a, b, c);
}

// Closest icosahedron triangle.
fn getIcosaTri(pos: vec3f) -> Tri {
  var ph = atan2(pos.y, pos.x);
  if (ph < 0.0) { ph += PI2; }
  let dang = PI2 / 5.0;
  let seg = ph / dang;
  let fseg = floor(seg);
  // 3 topmost points of the segment + lower point of the segment (p4t).
  var p1t = vec3f(0.0, 0.0, 1.0);
  var p2t = vec3f(cos(fseg * dang - vec2f(0.0, PI2 / 4.0)) * 0.894427190999916, 0.447213595499958);
  var p4t = vec3f(ROT * p2t.xy, -p2t.z);
  var p3t = vec3f(ROT * p4t.xy, p2t.z);
  if (dot(pos, cross(p2t, p4t)) < 0.0 || dot(pos, cross(p4t, p3t)) < 0.0) {
    // Exchange p2 and p3: the bottom is mirrored in z.
    p1t = vec3f(0.0, 0.0, -1.0);
    p3t = vec3f(select(ROT * p2t.xy, p2t.xy * ROT, seg - fseg < 0.5), -p2t.z);
    p4t = vec3f(ROT * p3t.xy, -p3t.z);
    p2t = vec3f(ROT * p4t.xy, p3t.z);
  }
  let top = dot(pos, cross(p2t, p3t)) > 0.0;
  return Tri(select(p4t, p1t, top), select(p3t, p2t, top), select(p2t, p3t, top));
}

// Subdivides a triangle into 4 and returns the one under pos. inverse(m) * pos is computed from
// the cofactors without the determinant, which q /= q.z cancels.
fn getTriSubDiv(pos: vec3f, t: Tri) -> Tri {
  let a = (t.p2 - t.p1) * 0.5;
  let b = (t.p3 - t.p1) * 0.5;
  let c = t.p1;
  let m = mat3x3f(a, b, c);
  var q = vec3f(dot(cross(b, c), pos), dot(cross(c, a), pos), dot(cross(a, b), pos));
  q /= q.z;
  let qf = floor(q);
  let f = step(1.0, q.x - qf.x + q.y - qf.y);
  return Tri(normalize(m * vec3f(qf.xy + f, 1.0)),
             normalize(m * vec3f(qf.xy + vec2f(1.0 - f, f), 1.0)),
             normalize(m * vec3f(qf.xy + vec2f(f, 1.0 - f), 1.0)));
}

// Torus around an arbitrary axis z.
fn distTorus(pos: vec3f, r1: f32, r2: f32, z: vec3f) -> f32 {
  let pz = dot(pos, normalize(z));
  return length(vec2f(length(pos - z * pz) - r1, pz)) - r2;
}

fn calcAngle(v1: vec3f, v2: vec3f) -> f32 {
  return acos(clamp(dot(v1, v2) / max(length(v1) * length(v2), 1e-20), -1.0, 1.0));
}

// Two torus segments in a triangle, each from the middle of one side to the middle of another;
// the radius fades from one side to the other since not all triangles are equilateral.
fn distTruchet(pos: vec3f, t: Tri) -> f32 {
  var p1 = t.p1;
  var p2 = t.p2;
  var p3 = t.p3;
  let rnd = getRand01Sph(p1 + p2 + p3);
  if (rnd > 0.75) { let d = p1; p1 = p2; p2 = d; }
  else if (rnd > 0.5) { let d = p1; p1 = p3; p3 = d; }
  else if (rnd > 0.25) { let d = p2; p2 = p3; p3 = d; }
  let n = normalize(cross(p2 - p1, p3 - p1));
  let pos2 = (pos - p1) - dot(pos - p1, n) * n + p1;
  var r = mix(0.5 * length(p2 - p1), 0.5 * length(p3 - p1),
    calcAngle(pos2 - p1, p2 - p1) / calcAngle(p3 - p1, p2 - p1));
  let d = distTorus(pos - p1 * sqrt(1.0 - r * r), r, 0.1 * r, p1);
  r = mix(0.5 * length(p3 - p2), 0.5 * length(p1 - p2),
    calcAngle(pos2 - p2, p3 - p2) / calcAngle(p1 - p2, p3 - p2));
  return min(d, distTorus(pos - p2 * sqrt(1.0 - r * r), r, 0.1 * r, p2));
}

// flockaroo's dist() without the inner sphere: three levels of subdivision, each slightly smaller.
fn tiling(p: vec3f) -> f32 {
  var pos = p + 0.00015 * getRand(p * 1.3).xyz * 4.0;
  pos += 0.00006 * getRand(pos * 3.0).xyz * 4.0;
  pos += 0.0004 * getRand(pos * 0.5).xyz * 4.0;
  var t = sortXYZ(getTriSubDiv(pos, getIcosaTri(pos)));
  var d = distTruchet(pos, t);
  t = sortXYZ(getTriSubDiv(pos, t));
  var sc = 1.0 / 0.978;
  d = min(d, distTruchet(pos * sc, t) / sc);
  t = sortXYZ(getTriSubDiv(pos, t));
  sc = 1.0 / 0.965;
  return min(d, distTruchet(pos * sc, t) / sc);
}

fn rotX(ang: f32) -> mat3x3f {
  let c = cos(ang);
  let s = sin(ang);
  return mat3x3f(1.0, 0.0, 0.0, 0.0, c, s, 0.0, -s, c);
}
fn rotZ(ang: f32) -> mat3x3f {
  let c = cos(ang);
  let s = sin(ang);
  return mat3x3f(c, s, 0.0, -s, c, 0.0, 0.0, 0.0, 1.0);
}

// Engine frame (Y up, eye on +Z) to flockaroo's (Z up, eye on -Y), turned like his orbiting eye.
fn sdf(p: vec3f, time: f32) -> f32 {
  return tiling(rotZ(0.5 * time) * (rotX(0.135 * time) * vec3f(p.x, -p.z, p.y)));
}
`;

// The pattern: the emissive MaterialX material is loaded from its .mtlx document.
tiles = new ImplicitSurface({
  sdf: wgsl,
  bounds: { min: [-1.06, -1.06, -1.06], max: [1.06, 1.06, 1.06] },
  maxSteps: 128,
  precision: 0.0004,
  stepScale: 0.9,
  normalEpsilon: 0.001,
});
tiles.material = await load("./examples/materials/filaments-emissifs.mtlx");

// The core sphere, dark polished silver: in path tracing it is lit by the glowing filaments.
coreSurface = new StandardSurface();
coreSurface.base_color = [0.32, 0.33, 0.36];
coreSurface.metalness = 1;
coreSurface.specular_roughness = 0.28;
core = new Sphere();
core.radius = 0.88;
core.resolution = 128;
core.material = coreSurface;

// His background colour, (.5, .6, .75) - .17, as a dim dome, and a soft key light.
new DomeLight({ color: [0.33, 0.43, 0.58], intensity: 0.6 });
new DistantLight({ rotate: [-35, 30, 0], color: [1, 0.95, 0.9], intensity: 1.2 });

// His eye: 3.5 from the centre, horizontal field of tan = 1/2.
const aspect = RESOLUTION[1] / RESOLUTION[0];
setCamera({
  eye: [0, 0, 3.5], target: [0, 0, 0],
  fov: 2 * Math.atan(0.5 * aspect) * 180 / Math.PI, projection: "perspective",
});

const glow = new ImageShader();
glow.bloomStrength = 0.35;
glow.bloomThreshold = 1.5;
glow.vignette = 0.3;
await postprocess(glow.out);

render.resolution = mobile ? 256 : RESOLUTION.join("x");
render.environment = true;
render.tonemap = "acesFilmic";
await setTime(STILL * FPS);

render.backend = "raster";
await render(1);
// await save("silver-tilings-raster.png");
// await video("silver-tilings-raster.mp4", { start: START * FPS, end: END * FPS, fps: FPS });

render.backend = "pathtracing";
render.depth = 4;
await render(mobile ? 16 : 64);
// await capture("silver-tilings-pathtracing.png", { samples: 64, denoise: true });
