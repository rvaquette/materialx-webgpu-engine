// "Raymarching - Primitives" (Inigo Quilez, 2013, https://www.shadertoy.com/view/Xds3zN, MIT)
// with one GPU ImplicitSurface per primitive and a different MaterialX document on each,
// loaded from the official MaterialX examples (StandardSurface, OpenPBR, glTF PBR and
// UsdPreviewSurface, copied in public/examples/materials/materialx). The distance functions are
// his, in WGSL: GLSL overloads get distinct names (sdCylinderV / sdCylinderSeg...) and swizzle
// assignments are rebuilt. Each primitive is placed by its translation, so its field stays in
// object space; his floor plane is a checkerboard Plane. The camera follows his orbit.
// npm run script -- examples/scripts/iq-primitives.js --out docs/images/iq-primitives

const FPS = 24;
const START = 0;
const END = 20;
const STILL = 0;
const RESOLUTION = [1280, 720];
const mobile = capabilities()?.mobile === true;

const LIBRARY = {
  dot2v2: `fn dot2v2(v: vec2f) -> f32 { return dot(v, v); }`,
  dot2v3: `fn dot2v3(v: vec3f) -> f32 { return dot(v, v); }`,
  ndot: `fn ndot(a: vec2f, b: vec2f) -> f32 { return a.x * b.x - a.y * b.y; }`,
  sdSphere: `fn sdSphere(p: vec3f, s: f32) -> f32 { return length(p) - s; }`,
  sdBox: `fn sdBox(p: vec3f, b: vec3f) -> f32 {
  let d = abs(p) - b;
  return min(max(d.x, max(d.y, d.z)), 0.0) + length(max(d, vec3f(0.0)));
}`,
  sdBoxFrame: `fn sdBoxFrame(p0: vec3f, b: vec3f, e: f32) -> f32 {
  let p = abs(p0) - b;
  let q = abs(p + e) - e;
  return min(min(
    length(max(vec3f(p.x, q.y, q.z), vec3f(0.0))) + min(max(p.x, max(q.y, q.z)), 0.0),
    length(max(vec3f(q.x, p.y, q.z), vec3f(0.0))) + min(max(q.x, max(p.y, q.z)), 0.0)),
    length(max(vec3f(q.x, q.y, p.z), vec3f(0.0))) + min(max(q.x, max(q.y, p.z)), 0.0));
}`,
  // Approximated.
  sdEllipsoid: `fn sdEllipsoid(p: vec3f, r: vec3f) -> f32 {
  let k0 = length(p / r);
  let k1 = length(p / (r * r));
  return k0 * (k0 - 1.0) / max(k1, 1e-12);
}`,
  sdTorus: `fn sdTorus(p: vec3f, t: vec2f) -> f32 { return length(vec2f(length(p.xz) - t.x, p.y)) - t.y; }`,
  sdCappedTorus: `fn sdCappedTorus(p0: vec3f, sc: vec2f, ra: f32, rb: f32) -> f32 {
  let p = vec3f(abs(p0.x), p0.yz);
  let k = select(length(p.xy), dot(p.xy, sc), sc.y * p.x > sc.x * p.y);
  return sqrt(dot(p, p) + ra * ra - 2.0 * ra * k) - rb;
}`,
  sdHexPrism: `fn sdHexPrism(p0: vec3f, h: vec2f) -> f32 {
  let k = vec3f(-0.8660254, 0.5, 0.57735);
  let a = abs(p0);
  let xy = a.xy - 2.0 * min(dot(k.xy, a.xy), 0.0) * k.xy;
  let d = vec2f(length(xy - vec2f(clamp(xy.x, -k.z * h.x, k.z * h.x), h.x)) * sign(xy.y - h.x), a.z - h.y);
  return min(max(d.x, d.y), 0.0) + length(max(d, vec2f(0.0)));
}`,
  sdOctogonPrism: `fn sdOctogonPrism(p0: vec3f, r: f32, h: f32) -> f32 {
  let k = vec3f(-0.9238795325, 0.3826834323, 0.4142135623);
  let a = abs(p0);
  var xy = a.xy - 2.0 * min(dot(vec2f(k.x, k.y), a.xy), 0.0) * vec2f(k.x, k.y);
  xy -= 2.0 * min(dot(vec2f(-k.x, k.y), xy), 0.0) * vec2f(-k.x, k.y);
  xy -= vec2f(clamp(xy.x, -k.z * r, k.z * r), r);
  let d = vec2f(length(xy) * sign(xy.y), a.z - h);
  return min(max(d.x, d.y), 0.0) + length(max(d, vec2f(0.0)));
}`,
  sdCapsule: `fn sdCapsule(p: vec3f, a: vec3f, b: vec3f, r: f32) -> f32 {
  let pa = p - a;
  let ba = b - a;
  let h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * h) - r;
}`,
  sdRoundConeV: `fn sdRoundConeV(p: vec3f, r1: f32, r2: f32, h: f32) -> f32 {
  let q = vec2f(length(p.xz), p.y);
  let b = (r1 - r2) / h;
  let a = sqrt(1.0 - b * b);
  let k = dot(q, vec2f(-b, a));
  if (k < 0.0) { return length(q) - r1; }
  if (k > a * h) { return length(q - vec2f(0.0, h)) - r2; }
  return dot(q, vec2f(a, b)) - r1;
}`,
  sdRoundConeSeg: `fn sdRoundConeSeg(p: vec3f, a: vec3f, b: vec3f, r1: f32, r2: f32) -> f32 {
  let ba = b - a;
  let l2 = dot(ba, ba);
  let rr = r1 - r2;
  let a2 = l2 - rr * rr;
  let il2 = 1.0 / l2;
  let pa = p - a;
  let y = dot(pa, ba);
  let z = y - l2;
  let x2 = dot2v3(pa * l2 - ba * y);
  let y2 = y * y * l2;
  let z2 = z * z * l2;
  // Single square root.
  let k = sign(rr) * rr * rr * x2;
  if (sign(z) * a2 * z2 > k) { return sqrt(x2 + z2) * il2 - r2; }
  if (sign(y) * a2 * y2 < k) { return sqrt(x2 + y2) * il2 - r1; }
  return (sqrt(x2 * a2 * il2) + y * rr) * il2 - r1;
}`,
  sdTriPrism: `fn sdTriPrism(p0: vec3f, h0: vec2f) -> f32 {
  let k = sqrt(3.0);
  let hx = h0.x * 0.5 * k;
  var xy = p0.xy / hx;
  xy = vec2f(abs(xy.x) - 1.0, xy.y + 1.0 / k);
  if (xy.x + k * xy.y > 0.0) { xy = vec2f(xy.x - k * xy.y, -k * xy.x - xy.y) / 2.0; }
  xy.x -= clamp(xy.x, -2.0, 0.0);
  let d1 = length(xy) * sign(-xy.y) * hx;
  let d2 = abs(p0.z) - h0.y;
  return length(max(vec2f(d1, d2), vec2f(0.0))) + min(max(d1, d2), 0.0);
}`,
  // Vertical.
  sdCylinderV: `fn sdCylinderV(p: vec3f, h: vec2f) -> f32 {
  let d = abs(vec2f(length(p.xz), p.y)) - h;
  return min(max(d.x, d.y), 0.0) + length(max(d, vec2f(0.0)));
}`,
  // Arbitrary orientation.
  sdCylinderSeg: `fn sdCylinderSeg(p: vec3f, a: vec3f, b: vec3f, r: f32) -> f32 {
  let pa = p - a;
  let ba = b - a;
  let baba = dot(ba, ba);
  let paba = dot(pa, ba);
  let x = length(pa * baba - ba * paba) - r * baba;
  let y = abs(paba - baba * 0.5) - baba * 0.5;
  let x2 = x * x;
  let y2 = y * y * baba;
  let d = select(select(0.0, x2, x > 0.0) + select(0.0, y2, y > 0.0), -min(x2, y2), max(x, y) < 0.0);
  return sign(d) * sqrt(abs(d)) / baba;
}`,
  // Vertical.
  sdCone: `fn sdCone(p: vec3f, c: vec2f, h: f32) -> f32 {
  let q = h * vec2f(c.x, -c.y) / c.y;
  let w = vec2f(length(p.xz), p.y);
  let a = w - q * clamp(dot(w, q) / dot(q, q), 0.0, 1.0);
  let b = w - q * vec2f(clamp(w.x / q.x, 0.0, 1.0), 1.0);
  let k = sign(q.y);
  let d = min(dot(a, a), dot(b, b));
  let s = max(k * (w.x * q.y - w.y * q.x), k * (w.y - q.y));
  return sqrt(d) * sign(s);
}`,
  sdCappedConeV: `fn sdCappedConeV(p: vec3f, h: f32, r1: f32, r2: f32) -> f32 {
  let q = vec2f(length(p.xz), p.y);
  let k1 = vec2f(r2, h);
  let k2 = vec2f(r2 - r1, 2.0 * h);
  let ca = vec2f(q.x - min(q.x, select(r2, r1, q.y < 0.0)), abs(q.y) - h);
  let cb = q - k1 + k2 * clamp(dot(k1 - q, k2) / dot2v2(k2), 0.0, 1.0);
  let s = select(1.0, -1.0, cb.x < 0.0 && ca.y < 0.0);
  return s * sqrt(min(dot2v2(ca), dot2v2(cb)));
}`,
  sdCappedConeSeg: `fn sdCappedConeSeg(p: vec3f, a: vec3f, b: vec3f, ra: f32, rb: f32) -> f32 {
  let rba = rb - ra;
  let baba = dot(b - a, b - a);
  let papa = dot(p - a, p - a);
  let paba = dot(p - a, b - a) / baba;
  let x = sqrt(max(papa - paba * paba * baba, 0.0));
  let cax = max(0.0, x - select(rb, ra, paba < 0.5));
  let cay = abs(paba - 0.5) - 0.5;
  let k = rba * rba + baba;
  let f = clamp((rba * (x - ra) + paba * baba) / k, 0.0, 1.0);
  let cbx = x - ra - f * rba;
  let cby = paba - f;
  let s = select(1.0, -1.0, cbx < 0.0 && cay < 0.0);
  return s * sqrt(min(cax * cax + cay * cay * baba, cbx * cbx + cby * cby * baba));
}`,
  // c is the sin/cos of the desired cone angle.
  sdSolidAngle: `fn sdSolidAngle(pos: vec3f, c: vec2f, ra: f32) -> f32 {
  let p = vec2f(length(pos.xz), pos.y);
  let l = length(p) - ra;
  let m = length(p - c * clamp(dot(p, c), 0.0, ra));
  return max(l, m * sign(c.y * p.x - c.x * p.y));
}`,
  // Exact distance.
  sdOctahedron: `fn sdOctahedron(p0: vec3f, s: f32) -> f32 {
  let p = abs(p0);
  let m = p.x + p.y + p.z - s;
  var q: vec3f;
  if (3.0 * p.x < m) { q = p.xyz; }
  else if (3.0 * p.y < m) { q = p.yzx; }
  else if (3.0 * p.z < m) { q = p.zxy; }
  else { return m * 0.57735027; }
  let k = clamp(0.5 * (q.z - q.y + s), 0.0, s);
  return length(vec3f(q.x, q.y - s + k, q.z - k));
}`,
  sdPyramid: `fn sdPyramid(p0: vec3f, h: f32) -> f32 {
  let m2 = h * h + 0.25;
  // Symmetry.
  var xz = abs(p0.xz);
  if (xz.y > xz.x) { xz = xz.yx; }
  xz -= vec2f(0.5);
  let p = vec3f(xz.x, p0.y, xz.y);
  // Project into the face plane (2D).
  let q = vec3f(p.z, h * p.y - 0.5 * p.x, h * p.x + 0.5 * p.y);
  let s = max(-q.x, 0.0);
  let t = clamp((q.y - 0.5 * p.z) / (m2 + 0.25), 0.0, 1.0);
  let a = m2 * (q.x + s) * (q.x + s) + q.y * q.y;
  let b = m2 * (q.x + 0.5 * t) * (q.x + 0.5 * t) + (q.y - m2 * t) * (q.y - m2 * t);
  let d2 = select(min(a, b), 0.0, min(q.y, -q.x * m2 - q.y * 0.5) > 0.0);
  // Recover 3D and scale, and add sign.
  return sqrt((d2 + q.z * q.z) / m2) * sign(max(q.z, -p.y));
}`,
  // la, lb = semi axis, h = height, ra = corner.
  sdRhombus: `fn sdRhombus(p0: vec3f, la: f32, lb: f32, h: f32, ra: f32) -> f32 {
  let p = abs(p0);
  let b = vec2f(la, lb);
  let f = clamp(ndot(b, b - 2.0 * p.xz) / dot(b, b), -1.0, 1.0);
  let q = vec2f(length(p.xz - 0.5 * b * vec2f(1.0 - f, 1.0 + f)) * sign(p.x * b.y + p.z * b.x - b.x * b.y) - ra, p.y - h);
  return min(max(q.x, q.y), 0.0) + length(max(q, vec2f(0.0)));
}`,
  sdHorseshoe: `fn sdHorseshoe(p0: vec3f, c: vec2f, r: f32, le: f32, w: vec2f) -> f32 {
  let p = vec3f(abs(p0.x), p0.yz);
  let l = length(p.xy);
  var xy = mat2x2f(-c.x, c.y, c.y, c.x) * p.xy;
  xy = vec2f(select(l * sign(-c.x), xy.x, xy.y > 0.0 || xy.x > 0.0), select(l, xy.y, xy.x > 0.0));
  xy = vec2f(xy.x, abs(xy.y - r)) - vec2f(le, 0.0);
  let q = vec2f(length(max(xy, vec2f(0.0))) + min(0.0, max(xy.x, xy.y)), p.z);
  let d = abs(q) - w;
  return min(max(d.x, d.y), 0.0) + length(max(d, vec2f(0.0)));
}`,
};

// His map(): centre, distance call in object space, object bounds and MaterialX document.
const SHAPES = [
  { at: [-2, 0.25, 0], call: "sdSphere(p, 0.25)", box: [0.26, 0.26, 0.26], mtlx: "standard_surface_gold" },
  { at: [-2, 0.25, 1], call: "sdRhombus(p.xzy, 0.15, 0.25, 0.04, 0.08)", box: [0.24, 0.34, 0.05], mtlx: "standard_surface_jade" },
  { at: [0, 0.3, 1], call: "sdCappedTorus(p * vec3f(1.0, -1.0, 1.0), vec2f(0.866025, -0.5), 0.25, 0.05)", box: [0.31, 0.31, 0.06], mtlx: "open_pbr_pearl" },
  { at: [0, 0.25, 0], call: "sdBoxFrame(p, vec3f(0.3, 0.25, 0.2), 0.025)", box: [0.31, 0.26, 0.21], mtlx: "standard_surface_chrome" },
  { at: [0, 0.45, -1], call: "sdCone(p, vec2f(0.6, 0.8), 0.45)", min: [-0.35, -0.46, -0.35], max: [0.35, 0.01, 0.35], mtlx: "open_pbr_ketchup" },
  { at: [0, 0.25, -2], call: "sdCappedConeV(p, 0.25, 0.25, 0.1)", box: [0.26, 0.26, 0.26], mtlx: "standard_surface_copper" },
  { at: [0, 0, -3], call: "sdSolidAngle(p, vec2f(3.0, 4.0) / 5.0, 0.4)", min: [-0.25, -0.01, -0.25], max: [0.25, 0.41, 0.25], mtlx: "open_pbr_honey" },
  { at: [1, 0.3, 1], call: "sdTorus(p.xzy, vec2f(0.25, 0.05))", box: [0.31, 0.31, 0.06], mtlx: "standard_surface_carpaint" },
  { at: [1, 0.25, 0], call: "sdBox(p, vec3f(0.3, 0.25, 0.1))", box: [0.31, 0.26, 0.11], mtlx: "standard_surface_marble_solid" },
  { at: [1, 0, -1], call: "sdCapsule(p, vec3f(-0.1, 0.1, -0.1), vec3f(0.2, 0.4, 0.2), 0.1)", min: [-0.21, -0.01, -0.21], max: [0.31, 0.51, 0.31], mtlx: "open_pbr_carpaint" },
  { at: [1, 0.25, -2], call: "sdCylinderV(p, vec2f(0.15, 0.25))", box: [0.16, 0.26, 0.16], mtlx: "standard_surface_velvet" },
  { at: [1, 0.2, -3], call: "sdHexPrism(p, vec2f(0.2, 0.05))", box: [0.24, 0.24, 0.06], mtlx: "standard_surface_thin_film" },
  { at: [-1, -0.6, -3], call: "sdPyramid(p, 1.0)", min: [-0.51, -0.01, -0.51], max: [0.51, 1.01, 0.51], mtlx: "open_pbr_aluminum_brushed" },
  { at: [-1, 0.15, -2], call: "sdOctahedron(p, 0.35)", box: [0.36, 0.36, 0.36], mtlx: "standard_surface_glass_tinted" },
  { at: [-1, 0.15, -1], call: "sdTriPrism(p, vec2f(0.3, 0.05))", box: [0.36, 0.36, 0.06], mtlx: "gltf_pbr_carpaint" },
  { at: [-1, 0.25, 0], call: "sdEllipsoid(p, vec3f(0.2, 0.25, 0.05))", box: [0.21, 0.26, 0.06], stepScale: 0.9, mtlx: "open_pbr_soapbubble" },
  { at: [-1, 0.25, 1], call: "sdHorseshoe(p, vec2f(cos(1.3), sin(1.3)), 0.2, 0.3, vec2f(0.03, 0.08))", min: [-0.3, -0.6, -0.09], max: [0.3, 0.3, 0.09], mtlx: "standard_surface_metal_brushed" },
  { at: [2, 0.2, -3], call: "sdOctogonPrism(p, 0.2, 0.05)", box: [0.23, 0.23, 0.06], mtlx: "usd_preview_surface_plastic" },
  { at: [2, 0.14, -2], call: "sdCylinderSeg(p, vec3f(0.1, -0.1, 0.0), vec3f(-0.2, 0.35, 0.1), 0.08)", min: [-0.29, -0.19, -0.09], max: [0.19, 0.44, 0.19], mtlx: "open_pbr_velvet" },
  { at: [2, 0.09, -1], call: "sdCappedConeSeg(p, vec3f(0.1, 0.0, 0.0), vec3f(-0.2, 0.4, 0.1), 0.15, 0.05)", min: [-0.26, -0.16, -0.16], max: [0.26, 0.46, 0.17], mtlx: "gltf_pbr_gold" },
  { at: [2, 0.15, 0], call: "sdRoundConeSeg(p, vec3f(0.1, 0.0, 0.0), vec3f(-0.1, 0.35, 0.1), 0.15, 0.05)", min: [-0.16, -0.16, -0.16], max: [0.26, 0.41, 0.17], mtlx: "standard_surface_plastic" },
  { at: [2, 0.2, 1], call: "sdRoundConeV(p, 0.2, 0.1, 0.3)", min: [-0.21, -0.21, -0.21], max: [0.21, 0.41, 0.21], mtlx: "usd_preview_surface_carpaint" },
];

// Only the functions a field calls, its helpers first.
const fieldCode = call => {
  const names = Object.keys(LIBRARY).filter(name => call.includes(`${name}(`));
  for (const name of [...names]) {
    for (const helper of ["dot2v2", "dot2v3", "ndot"]) {
      if (!names.includes(helper) && LIBRARY[name].includes(`${helper}(`)) names.unshift(helper);
    }
  }
  return `${names.map(name => LIBRARY[name]).join("\n")}
fn sdf(p: vec3f, time: f32) -> f32 { return ${call}; }`;
};

for (const shape of SHAPES) {
  const primitive = new ImplicitSurface({
    sdf: fieldCode(shape.call),
    bounds: { min: shape.min ?? shape.box.map(v => -v), max: shape.max ?? shape.box },
    translate: shape.at,
    maxSteps: 128,
    precision: 0.0001,
    stepScale: shape.stepScale ?? 1,
  });
  primitive.material = await load(`./examples/materials/materialx/${shape.mtlx}.mtlx`);
}

// His floor: 0.15 + 0.05 checkers of 1/3 unit.
const tiles = new Checkerboard();
tiles.color1 = [0.15, 0.15, 0.15];
tiles.color2 = [0.2, 0.2, 0.2];
tiles.uvtiling = [36, 36];
const floorSurface = new StandardSurface();
floorSurface.base_color = tiles.out;
floorSurface.specular_roughness = 0.45;
new Plane({ width: 12, length: 12, translate: [0, 0, -0.5], material: floorSurface });

// His sun, normalize(-0.5, 0.4, -0.6), and blue sky.
new DistantLight({ rotate: [-27.1, -140.2, 0], color: [1, 0.77, 0.54], intensity: 3 });
new DomeLight({ color: [0.62, 0.68, 0.9], intensity: 0.8 });

// His camera: an orbit around ta, focal length 2.5 over the half height.
const cameraAt = seconds => {
  const time = 32 + seconds * 1.5;
  const target = [0.25, -0.75, -0.75];
  return {
    eye: [target[0] + 4.5 * Math.cos(0.1 * time), target[1] + 2.2, target[2] + 4.5 * Math.sin(0.1 * time)],
    target, fov: 2 * Math.atan(1 / 2.5) * 180 / Math.PI, projection: "perspective",
  };
};
for (let frame = START * FPS; frame <= END * FPS; frame++) {
  setCamera(cameraAt(frame / FPS));
  await addCameraKeyframe(frame);
}

render.resolution = mobile ? 256 : RESOLUTION.join("x");
render.environment = true;
render.tonemap = "acesFilmic";
await setTime(STILL * FPS);
await setCameraTime(STILL * FPS);

render.backend = "raster";
await render(1);
// await save("iq-primitives-raster.png");
// await video("iq-primitives-raster.mp4", { start: START * FPS, end: END * FPS, fps: FPS });

render.backend = "pathtracing";
render.depth = 6;
await render(mobile ? 16 : 64);
// await capture("iq-primitives-pathtracing.png", { samples: 64, denoise: true });
