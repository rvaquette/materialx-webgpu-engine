// Forêt tropicale : une vallée fluviale au soleil couchant, survolée au ras de la rivière.
// Scène originale (relief en bruit fractal, rivière, canopée d'ellipsoïdes bruités, brume de
// vallée, ciel nuageux) en un seul ImplicitSurface animé. En raster, shade()/sky() donnent
// l'éclairage artistique de la scène (soleil, ombres douces, occlusion, brume) ; le path
// tracer l'éclaire physiquement avec les mêmes albédos (attributes()), le même ciel et le
// même soleil.
// npm run script -- examples/scripts/foret-tropicale.js --out docs/images/foret-tropicale

const FPS = 24;
const START = 0;
const END = 10;
const STILL = 6;
const SUN = [-0.55, 0.32, -0.77];

const wgsl = /* wgsl */ `
const SUN_DIR = vec3f(${SUN.join(', ')});
const ROT = mat2x2f(0.8, 0.6, -0.6, 0.8);
const CELL = 2.1;

fn hashU(x: u32) -> u32 {
  var v = x;
  v ^= v >> 16u; v *= 0x7feb352du;
  v ^= v >> 15u; v *= 0x846ca68bu;
  v ^= v >> 16u;
  return v;
}
fn hash2(i: vec2i) -> f32 {
  return f32(hashU((u32(i.x) * 1597334677u) ^ (u32(i.y) * 3812015801u))) * (1.0 / 4294967295.0);
}
// Quintic value noise in [-1, 1].
fn noise(x: vec2f) -> f32 {
  let i = vec2i(floor(x));
  let f = fract(x);
  let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  let a = hash2(i);
  let b = hash2(i + vec2i(1, 0));
  let c = hash2(i + vec2i(0, 1));
  let d = hash2(i + vec2i(1, 1));
  return -1.0 + 2.0 * mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
fn fbm(p: vec2f, octaves: i32) -> f32 {
  var x = p;
  var amplitude = 0.5;
  var sum = 0.0;
  for (var i = 0; i < octaves; i++) {
    sum += amplitude * noise(x);
    amplitude *= 0.5;
    x = ROT * x * 2.03 + vec2f(17.1, -3.7);
  }
  return sum;
}
fn riverOffset(z: f32) -> f32 { return 7.0 * sin(z * 0.045) + 3.0 * sin(z * 0.11 + 1.3); }

// Hills carved by the river valley; distant ridges rise to the sides.
fn terrainHeight(p: vec2f, octaves: i32) -> f32 {
  let river = abs(p.x - riverOffset(p.y));
  let valley = smoothstep(3.0, 26.0, river);
  let hills = 9.0 * (0.55 + fbm(p * 0.035, octaves));
  let ridges = 14.0 * smoothstep(30.0, 70.0, river) * (0.6 + 0.4 * noise(p * 0.02));
  return mix(-1.2, hills, valley) + ridges + 0.25 * noise(p * 0.7) * valley;
}

struct Forest { d: f32, kind: f32, shade: f32 };

// kind: 0 ground, 1 canopy, 2 water. shade carries a per-tree tint.
fn forest(p: vec3f, time: f32, octaves: i32) -> Forest {
  let h = terrainHeight(p.xz, octaves);
  var result = Forest((p.y - h) * 0.55, 0.0, 0.0);
  let water = p.y + 0.55 + 0.01 * sin(p.z * 3.0 + time * 2.0) * sin(p.x * 2.0 - time);
  if (water < result.d) { result = Forest(water, 2.0, 0.0); }
  // Canopy: one jittered tree per cell, the four nearest cells, standing on the local ground.
  let above = p.y - h;
  if (above < 4.5 && above > -1.0) {
    let river = abs(p.x - riverOffset(p.z));
    let density = smoothstep(4.0, 8.0, river) * smoothstep(-0.65, -0.25, noise(p.xz * 0.06));
    if (density > 0.0) {
      let base = vec2i(floor(p.xz / CELL - 0.5));
      var best = 1e9;
      var tint = 0.0;
      for (var k = 0; k < 4; k++) {
        let cell = base + vec2i(k & 1, k >> 1);
        let jitter = vec2f(hash2(cell * 3 + 1), hash2(cell * 5 + 7));
        let center = (vec2f(cell) + 0.15 + 0.7 * jitter) * CELL;
        let size = CELL * (0.32 + 0.2 * hash2(cell * 11 + 3)) * density;
        let r = vec3f(size, size * 1.3, size);
        let q = vec3f(p.x - center.x, above - size * 1.1, p.z - center.y);
        let k0 = length(q / r);
        let k1 = length(q / (r * r));
        let e = k0 * (k0 - 1.0) / max(k1, 1e-6);
        if (e < best) { best = e; tint = hash2(cell * 13 + 5); }
      }
      if (best < 0.6) {
        // Leafy clumps swaying slowly in the wind.
        let sway = 0.15 * sin(time * 0.8 + p.x * 0.3);
        best += 0.16 * noise(vec2f(p.x * 2.3 + p.y * 1.7 + sway, p.z * 2.3 - p.y * 1.1))
          + 0.06 * noise(vec2f(p.x * 6.1 - p.y * 2.9, p.z * 6.1 + p.y * 3.3 + sway));
      }
      if (best * 0.8 < result.d) { result = Forest(best * 0.8, 1.0, tint); }
    }
  }
  return result;
}

fn sdf(p: vec3f, time: f32) -> f32 { return forest(p, time, 6).d; }

fn albedo(p: vec3f, time: f32) -> vec4f {
  let f = forest(p, time, 6);
  if (f.kind > 1.5) { return vec4f(0.012, 0.03, 0.03, 2.0); }
  if (f.kind > 0.5) {
    let light = 0.6 + 0.4 * noise(p.xz * 1.7);
    let green = mix(vec3f(0.025, 0.07, 0.015), vec3f(0.07, 0.13, 0.02), f.shade) * light;
    let blossom = 0.6 * smoothstep(0.95, 0.985, f.shade) * smoothstep(0.35, 0.75, noise(p.xz * 3.1));
    return vec4f(mix(green, vec3f(0.35, 0.09, 0.05), blossom), 1.0);
  }
  let e = 0.08;
  let slope = length(vec2f(terrainHeight(p.xz + vec2f(e, 0.0), 6) - terrainHeight(p.xz - vec2f(e, 0.0), 6),
    terrainHeight(p.xz + vec2f(0.0, e), 6) - terrainHeight(p.xz - vec2f(0.0, e), 6))) / (2.0 * e);
  let grass = mix(vec3f(0.05, 0.09, 0.02), vec3f(0.11, 0.13, 0.04), 0.5 + 0.5 * noise(p.xz * 0.4));
  let mud = vec3f(0.09, 0.07, 0.05);
  let rock = vec3f(0.16, 0.14, 0.12);
  var col = mix(grass, rock, smoothstep(0.7, 1.2, slope));
  col = mix(mud, col, smoothstep(-0.5, -0.1, p.y));
  return vec4f(col, 0.0);
}

// Path tracer: albedo + material kind (0 ground, 1 canopy, 2 water).
fn attributes(p: vec3f, time: f32) -> vec4f { return albedo(p, time); }

fn skyColor(rd: vec3f, time: f32) -> vec3f {
  let up = max(rd.y, 0.0);
  var col = mix(vec3f(0.85, 0.55, 0.34), vec3f(0.12, 0.25, 0.48), pow(up, 0.45));
  let sunAmount = max(dot(rd, SUN_DIR), 0.0);
  col += vec3f(1.0, 0.55, 0.25) * (0.35 * pow(sunAmount, 6.0) + 0.8 * pow(sunAmount, 64.0));
  col += vec3f(4.0, 3.0, 1.8) * smoothstep(0.9993, 0.9997, sunAmount);
  if (rd.y > 0.0) {
    let uv = rd.xz / (rd.y + 0.12) * 1.4 + vec2f(time * 0.02, 0.0);
    let cover = smoothstep(-0.05, 0.45, fbm(uv, 5));
    let lit = vec3f(1.0, 0.72, 0.5) * (0.7 + 0.6 * pow(sunAmount, 3.0));
    col = mix(col, lit * mix(0.55, 1.0, up), cover * smoothstep(0.0, 0.15, rd.y) * 0.8);
  }
  return mix(col, vec3f(0.9, 0.7, 0.55), exp(-12.0 * abs(rd.y)));
}

fn softShadow(ro: vec3f, rd: vec3f, time: f32) -> f32 {
  var result = 1.0;
  var t = 0.05;
  for (var i = 0; i < 48; i++) {
    let p = ro + rd * t;
    if (p.y > 26.0) { break; }
    let h = forest(p, time, 6).d;
    result = min(result, 10.0 * h / t);
    t += clamp(h, 0.06, 1.2);
    if (result < 0.01 || t > 40.0) { break; }
  }
  return clamp(result, 0.0, 1.0);
}

fn occlusion(p: vec3f, n: vec3f, time: f32) -> f32 {
  var occ = 0.0;
  for (var i = 1; i <= 4; i++) {
    let h = 0.15 * f32(i);
    occ += (h - forest(p + n * h, time, 6).d) / h;
  }
  return clamp(1.0 - 0.3 * occ, 0.0, 1.0);
}

// Valley mist: exponential height fog integrated along the eye ray, tinted by the sun.
fn atmosphere(col: vec3f, ro: vec3f, rd: vec3f, t: f32) -> vec3f {
  let haze = 1.0 - exp(-0.004 * t);
  let falloff = 0.3;
  let k = falloff * rd.y;
  let column = select((1.0 - exp(-k * t)) / k, t, abs(k) < 1e-4);
  let mist = clamp(0.014 * exp(-falloff * (ro.y + 0.5)) * column, 0.0, 1.0);
  let glow = pow(max(dot(rd, SUN_DIR), 0.0), 8.0);
  let fogColor = mix(vec3f(0.5, 0.53, 0.58), vec3f(0.95, 0.62, 0.38), glow);
  return mix(col, fogColor, max(haze, mist));
}

fn sky(rd: vec3f, time: f32, uv: vec2f) -> vec3f { return skyColor(rd, time); }

// Mirror image in the river: a short march of the reflected ray, lit without shadows.
fn reflection(ro: vec3f, rd: vec3f, time: f32) -> vec3f {
  var t = 0.05;
  for (var i = 0; i < 96; i++) {
    let p = ro + rd * t;
    let f = forest(p, time, 6);
    if (f.d < 0.002 * t) {
      if (f.kind > 1.5) { break; }
      let e = vec2f(0.01, -0.01);
      let n = normalize(e.xyy * forest(p + e.xyy, time, 6).d + e.yyx * forest(p + e.yyx, time, 6).d
        + e.yxy * forest(p + e.yxy, time, 6).d + e.xxx * forest(p + e.xxx, time, 6).d);
      let a = albedo(p, time).xyz;
      let lit = a * (vec3f(6.6, 4.3, 2.8) * max(dot(n, SUN_DIR), 0.0) * 0.6 + vec3f(0.45, 0.55, 0.75) * (0.5 + 0.5 * n.y));
      return atmosphere(lit, ro, rd, t);
    }
    t += f.d;
    if (t > 120.0 || p.y > 26.0) { break; }
  }
  return skyColor(rd, time);
}

fn shade(p: vec3f, n: vec3f, rd: vec3f, t: f32, time: f32, uv: vec2f) -> vec3f {
  let material = albedo(p, time);
  let ro = p - rd * t;
  if (material.w > 1.5) {
    // River: Fresnel reflection of the sky plus a dark body.
    let r = reflect(rd, normalize(n + vec3f(0.0, 4.0, 0.0)));
    let fresnel = 0.02 + 0.98 * pow(1.0 - max(dot(-rd, vec3f(0.0, 1.0, 0.0)), 0.0), 5.0);
    let reflected = reflection(p + vec3f(0.0, 0.02, 0.0), vec3f(r.x, abs(r.y), r.z), time);
    return atmosphere(mix(material.xyz * 2.0, reflected, fresnel), ro, rd, t);
  }
  let sunLight = vec3f(6.6, 4.3, 2.8);
  let dif = max(dot(n, SUN_DIR), 0.0);
  let shadow = select(0.0, softShadow(p + n * 0.02, SUN_DIR, time), dif > 0.0);
  let occ = occlusion(p, n, time);
  let skyLight = vec3f(0.45, 0.55, 0.75) * (0.5 + 0.5 * n.y) * occ;
  let bounce = vec3f(0.10, 0.12, 0.05) * (0.5 - 0.5 * n.y) * occ;
  let back = vec3f(0.25, 0.18, 0.12) * max(dot(n, -SUN_DIR * vec3f(1.0, 0.0, 1.0)), 0.0) * occ;
  // Leaves let a little warm light through near the silhouette.
  let rim = select(0.0, pow(1.0 - max(dot(n, -rd), 0.0), 3.0) * 0.6, material.w > 0.5) * shadow;
  var col = material.xyz * (sunLight * dif * shadow + skyLight + bounce + back + vec3f(1.0, 0.6, 0.3) * rim);
  let h = normalize(SUN_DIR - rd);
  col += 0.08 * sunLight * pow(max(dot(n, h), 0.0), 24.0) * dif * shadow * select(0.25, 0.05, material.w > 0.5);
  return atmosphere(col, ro, rd, t);
}
`;

// One shader for the path tracer: albedo from attributes(); the kind picks the specular.
const attributes = new Geompropvalue("vector4");
attributes.geomprop = "sdf";
const albedo = new Convert("ND_convert_vector4_color3");
albedo.in = attributes.out;
const channels = new Separate4("ND_separate4_vector4");
channels.in = attributes.out;
const surface = new StandardSurface();
surface.base_color = albedo.out;
surface.specular = channels.outw > 1.5 ? 1 : 0.25;
surface.specular_roughness = channels.outw > 1.5 ? 0.04 : 0.6;
surface.specular_IOR = 1.33;

// The camera glides along the river: the marching box covers its run, the hills and the ridges.
const speed = 3.2;
const cameraZ = t => 24 - speed * t;
new ImplicitSurface({
  sdf: wgsl,
  bounds: { min: [-80, -1.5, cameraZ(END) - 110], max: [80, 28, cameraZ(START) + 20] },
  maxSteps: 320,
  precision: 0.0008,
  stepScale: 0.75,
  material: surface,
});

// The same sky, baked per direction into an RGBE latlong environment for the path tracer.
const hashU = x => {
  let v = x >>> 0;
  v ^= v >>> 16; v = Math.imul(v, 0x7feb352d) >>> 0;
  v ^= v >>> 15; v = Math.imul(v, 0x846ca68b) >>> 0;
  v ^= v >>> 16;
  return v >>> 0;
};
const hash2 = (x, y) => hashU((Math.imul(x | 0, 1597334677) ^ Math.imul(y | 0, 3812015801 | 0)) >>> 0) / 4294967295;
const noise = (x, y) => {
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10), uy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const a = hash2(ix, iy), b = hash2(ix + 1, iy), c = hash2(ix, iy + 1), d = hash2(ix + 1, iy + 1);
  return -1 + 2 * ((a + (b - a) * ux) * (1 - uy) + (c + (d - c) * ux) * uy);
};
const fbm = (x, y, octaves) => {
  let sum = 0, amplitude = 0.5;
  for (let i = 0; i < octaves; i++) {
    sum += amplitude * noise(x, y);
    amplitude *= 0.5;
    [x, y] = [(0.8 * x - 0.6 * y) * 2.03 + 17.1, (0.6 * x + 0.8 * y) * 2.03 - 3.7];
  }
  return sum;
};
const smooth = (a, b, x) => { const s = Math.min(1, Math.max(0, (x - a) / (b - a))); return s * s * (3 - 2 * s); };
const mix3 = (a, b, s) => a.map((v, i) => v + (b[i] - v) * s);
const sunDir = SUN.map((v, _, a) => v / Math.hypot(...a));
const skyRadiance = (x, y, z) => {
  const up = Math.max(y, 0);
  let col = mix3([0.85, 0.55, 0.34], [0.12, 0.25, 0.48], Math.pow(up, 0.45));
  const sunAmount = Math.max(x * sunDir[0] + y * sunDir[1] + z * sunDir[2], 0);
  col = col.map((c, i) => c + [1, 0.55, 0.25][i] * (0.35 * Math.pow(sunAmount, 6) + 0.8 * Math.pow(sunAmount, 64)));
  if (y > 0) {
    const cover = smooth(-0.05, 0.45, fbm(x / (y + 0.12) * 1.4, z / (y + 0.12) * 1.4, 5));
    const lit = [1, 0.72, 0.5].map(c => c * (0.7 + 0.6 * Math.pow(sunAmount, 3)) * (0.55 + 0.45 * up));
    col = mix3(col, lit, cover * smooth(0, 0.15, y) * 0.8);
  }
  return mix3(col, [0.9, 0.7, 0.55], Math.exp(-12 * Math.abs(y)));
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

// The low sun of shade(): radiance 6.6 x (1, 0.65, 0.42) on Lambertian albedos is an irradiance of 6.6 pi.
new DistantLight({
  rotate: [-Math.asin(sunDir[1]) * 180 / Math.PI, Math.atan2(sunDir[0], sunDir[2]) * 180 / Math.PI, 0],
  color: [1, 0.65, 0.42],
  intensity: 6.6 * Math.PI,
});

// A slow glide down the valley, banking with the river's bends.
const riverOffset = z => 7 * Math.sin(z * 0.045) + 3 * Math.sin(z * 0.11 + 1.3);
const cameraAt = t => {
  const z = cameraZ(t);
  const eye = [riverOffset(z) + 1.5, 4.2 + 0.5 * Math.sin(t * 0.7), z];
  const ahead = z - 14;
  const target = [riverOffset(ahead) + 0.5, 2.2, ahead];
  return { eye, target, fov: 50, projection: "perspective" };
};
for (let frame = START * FPS; frame <= END * FPS; frame++) {
  setCamera(cameraAt(frame / FPS));
  await addCameraKeyframe(frame);
}

render.resolution = "1280x720";
render.environment = true;
render.tonemap = "acesFilmic";
await setTime(STILL * FPS);
await setCameraTime(STILL * FPS);

// Raster: the scene's own shading through shade()/sky().
render.backend = "raster";
await render(1);
// await save("foret-tropicale-raster.png");
// await video("foret-tropicale-raster.mp4", { start: START * FPS, end: END * FPS, fps: FPS });

// Path tracing: physical light transport with the same albedos, sky and sun.
render.backend = "pathtracing";
render.depth = 3;
await render(256);
// await save("foret-tropicale-pathtracing.png");
