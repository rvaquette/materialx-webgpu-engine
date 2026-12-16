// "Clouds" (Inigo Quilez, 2013, https://www.shadertoy.com/view/XslGRr, CC BY-NC-SA 3.0)
// ported to an ImplicitSurface whose field never hits: in raster the whole screen goes through
// sky(), which is iq's render() (sky, volumetric raymarch with the 5/4/3/2-octave LODs, sun
// lighting by directional derivative, fog, sun glare). iq's noise texture lookups become an
// equivalent hashed 3D value noise and the blue-noise dither a per-pixel hash. The path tracer
// ignores sky(): it renders a physical stratus layer (Clouds) under the same sky and sun.
// npm run script -- examples/scripts/iq-clouds.js --out docs/images/iq-clouds

// iq's #defines: LOOK 0 = sunset, 1 = bright; TURBULENCE 0 = no, 1 = yes.
const LOOK = 1;
const TURBULENCE = 0;
// Shadertoy iMouse.xy / iResolution.xy (0, 0 before any click) orbits the camera.
const MOUSE = [0, 0];

const FPS = 24;
const START = 0;
const END = 10;
const STILL = 5;
const RESOLUTION = [1280, 720];
const mobile = capabilities()?.mobile === true;

const normalize = v => v.map((c, _, a) => c / Math.hypot(...a));
const ro = normalize([Math.sin(3 * MOUSE[0]), 0.8 * MOUSE[1], Math.cos(3 * MOUSE[0])]).map((c, i) => 4 * c - (i === 1 ? 0.1 : 0));
const sunDir = LOOK === 0 ? normalize([1, 0, -1]) : [-0.7071, 0, -0.7071];
const fmt = v => v.map(c => c.toFixed(6)).join(", ");

const lookWgsl = LOOK === 0 ? /* wgsl */ `
fn map(p: vec3f, time: f32, oct: i32) -> f32 {
  var q = p - vec3f(0.0, 0.1, 1.0) * time;
  let g = 0.5 + 0.5 * noise(q * 0.3);
  var f = 0.5 * noise(q); q = q * 2.02;
  if (oct >= 2) { f += 0.25 * noise(q); } q = q * 2.23;
  if (oct >= 3) { f += 0.125 * noise(q); } q = q * 2.41;
  if (oct >= 4) { f += 0.0625 * noise(q); } q = q * 2.62;
  if (oct >= 5) { f += 0.03125 * noise(q); }
  f = mix(f * 0.1 - 0.5, f, g * g);
  return 1.5 * f - 0.5 - p.y;
}

fn raymarch(ro: vec3f, rd: vec3f, bgcol: vec3f, px: vec2u, time: f32) -> vec4f {
  // Bounding planes: tightest raymarching segment.
  let yb = -3.0;
  let yt = 0.6;
  let tb = (yb - ro.y) / rd.y;
  let tt = (yt - ro.y) / rd.y;
  var tmin = 0.0;
  var tmax = 60.0;
  if (ro.y > yt) {
    if (tt < 0.0) { return vec4f(0.0); }
    tmin = tt;
    tmax = tb;
  } else {
    if (tt > 0.0) { tmax = min(tmax, tt); }
    if (tb > 0.0) { tmax = min(tmax, tb); }
  }
  var t = tmin + 0.1 * dither(px);
  var sum = vec4f(0.0);
  for (var i = 0; i < 190; i++) {
    let dt = max(0.05, 0.02 * t);
    let oct = 5 - i32(log2(1.0 + t * 0.5));
    let pos = ro + t * rd;
    let den = map(pos, time, oct);
    if (den > 0.01) {
      let dif = clamp((den - map(pos + 0.3 * SUNDIR, time, oct)) / 0.25, 0.0, 1.0);
      let lin = vec3f(0.65, 0.65, 0.75) * 1.1 + 0.8 * vec3f(1.0, 0.6, 0.3) * dif;
      var col = vec4f(mix(vec3f(1.0, 0.93, 0.84), vec3f(0.25, 0.3, 0.4), den), den);
      col = vec4f(col.xyz * lin, col.w);
      col = vec4f(mix(col.xyz, bgcol, 1.0 - exp2(-0.1 * t)), min(col.w * 8.0 * dt, 1.0));
      col = vec4f(col.rgb * col.a, col.a);
      sum += col * (1.0 - sum.a);
    }
    t += dt;
    if (t > tmax || sum.a > 0.99) { break; }
  }
  return clamp(sum, vec4f(0.0), vec4f(1.0));
}

fn render(ro: vec3f, rd: vec3f, px: vec2u, time: f32) -> vec3f {
  let sun = clamp(dot(SUNDIR, rd), 0.0, 1.0);
  var col = vec3f(0.76, 0.75, 0.95);
  col -= 0.6 * vec3f(0.90, 0.75, 0.95) * rd.y;
  col += 0.2 * vec3f(1.0, 0.6, 0.1) * pow(sun, 8.0);
  let res = raymarch(ro, rd, col, px, time);
  col = col * (1.0 - res.w) + res.xyz;
  col += 0.2 * vec3f(1.0, 0.4, 0.2) * pow(sun, 3.0);
  return smoothstep(vec3f(0.15), vec3f(1.1), col);
}
` : /* wgsl */ `
// iq's map5/map4/map3/map2: the same fBm truncated to oct octaves.
fn map(p: vec3f, time: f32, oct: i32) -> f32 {
  var q = p - vec3f(0.0, 0.1, 1.0) * time;
  let lacunarity = array<f32, 4>(2.02, 2.03, 2.01, 2.02);
  var a = 0.5;
  var f = 0.0;
  for (var i = 0; i < oct; i++) {
    f += a * noise(q);
    if (i < 4) { q = q * lacunarity[i]; }
    a *= 0.5;
  }
  return clamp(1.5 - p.y - 2.0 + 1.75 * f, 0.0, 1.0);
}

// iq's four MARCH() blocks (40, 40, 30, 30 steps) share t and sum: once one breaks, the
// following ones break at once, so a single loop with a per-step LOD is equivalent.
fn raymarch(ro: vec3f, rd: vec3f, bgcol: vec3f, px: vec2u, time: f32) -> vec4f {
  var sum = vec4f(0.0);
  var t = 0.05 * dither(px);
  for (var i = 0; i < 140; i++) {
    let oct = select(select(select(2, 3, i < 110), 4, i < 80), 5, i < 40);
    let pos = ro + t * rd;
    if (pos.y < -3.0 || pos.y > 2.0 || sum.a > 0.99) { break; }
    let den = map(pos, time, oct);
    if (den > 0.01) {
      let dif = clamp((den - map(pos + 0.3 * SUNDIR, time, oct)) / 0.6, 0.0, 1.0);
      let lin = vec3f(1.0, 0.6, 0.3) * dif + vec3f(0.91, 0.98, 1.05);
      var col = vec4f(mix(vec3f(1.0, 0.95, 0.8), vec3f(0.25, 0.3, 0.35), den), den);
      col = vec4f(mix(col.xyz * lin, bgcol, 1.0 - exp(-0.003 * t * t)), col.w * 0.4);
      col = vec4f(col.rgb * col.a, col.a);
      sum += col * (1.0 - sum.a);
    }
    t += max(0.06, 0.05 * t);
  }
  return clamp(sum, vec4f(0.0), vec4f(1.0));
}

fn render(ro: vec3f, rd: vec3f, px: vec2u, time: f32) -> vec3f {
  let sun = clamp(dot(SUNDIR, rd), 0.0, 1.0);
  var col = vec3f(0.6, 0.71, 0.75) - rd.y * 0.2 * vec3f(1.0, 0.5, 1.0) + 0.15 * 0.5;
  col += 0.2 * vec3f(1.0, 0.6, 0.1) * pow(sun, 8.0);
  let res = raymarch(ro, rd, col, px, time);
  col = col * (1.0 - res.w) + res.xyz;
  col += vec3f(0.2, 0.08, 0.04) * pow(sun, 3.0);
  return col;
}
`;

const wgsl = /* wgsl */ `
const SUNDIR = vec3f(${fmt(sunDir)});
const RO = vec3f(${fmt(ro)});
const TA = vec3f(0.0, -1.0, 0.0);
const RESOLUTION = vec2f(${RESOLUTION.join(", ")});

fn hashU(x: u32) -> u32 {
  var v = x;
  v ^= v >> 16u; v *= 0x7feb352du;
  v ^= v >> 15u; v *= 0x846ca68bu;
  v ^= v >> 16u;
  return v;
}
fn hash3(i: vec3i) -> f32 {
  return f32(hashU(u32(i.x) + hashU(u32(i.y) + hashU(u32(i.z))))) * (1.0 / 4294967295.0);
}
// Stands for iq's 256x256 RGBA noise texture lookups: smooth value noise in [-1, 1].
fn noise(xIn: vec3f) -> f32 {
  let x = xIn * ${TURBULENCE ? "0.5" : "1.0"};
  let i = vec3i(floor(x));
  var f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  let n = mix(
    mix(mix(hash3(i), hash3(i + vec3i(1, 0, 0)), f.x),
      mix(hash3(i + vec3i(0, 1, 0)), hash3(i + vec3i(1, 1, 0)), f.x), f.y),
    mix(mix(hash3(i + vec3i(0, 0, 1)), hash3(i + vec3i(1, 0, 1)), f.x),
      mix(hash3(i + vec3i(0, 1, 1)), hash3(i + vec3i(1, 1, 1)), f.x), f.y), f.z) * 2.0 - 1.0;
  return ${TURBULENCE ? "2.0 * abs(n) - 1.0" : "n"};
}
// Stands for iq's blue-noise texelFetch(iChannel1, px, 0).x.
fn dither(px: vec2u) -> f32 {
  return f32(hashU(px.x + hashU(px.y))) * (1.0 / 4294967295.0);
}

fn setCamera(ro: vec3f, ta: vec3f, cr: f32) -> mat3x3f {
  let cw = normalize(ta - ro);
  let cp = vec3f(sin(cr), cos(cr), 0.0);
  let cu = normalize(cross(cw, cp));
  let cv = normalize(cross(cu, cw));
  return mat3x3f(cu, cv, cw);
}
${lookWgsl}
// The field never hits: every eye ray leaves through sky().
fn sdf(p: vec3f, time: f32) -> f32 { return 1e4; }

fn sky(rdIn: vec3f, time: f32, uv: vec2f) -> vec3f {
  // The viewer camera is iq's without roll: re-express the ray in iq's rolling camera.
  let still = setCamera(RO, TA, 0.0);
  let ca = setCamera(RO, TA, 0.07 * cos(0.25 * time));
  let rd = normalize(ca * (transpose(still) * rdIn));
  let col = clamp(render(RO, rd, vec2u(uv * RESOLUTION), time), vec3f(0.0), vec3f(1.0));
  // iq writes display values: undo the engine's sRGB encoding (render.tonemap = "none").
  return select(pow((col + 0.055) / 1.055, vec3f(2.4)), col / 12.92, col <= vec3f(0.04045));
}
fn shade(p: vec3f, n: vec3f, rd: vec3f, t: f32, time: f32, uv: vec2f) -> vec3f { return sky(rd, time, uv); }
`;

// The camera sits inside the bounds, so the whole screen is shaded by sky().
new ImplicitSurface({
  sdf: wgsl,
  bounds: { min: [-50, -50, -50], max: [50, 50, 50] },
  maxSteps: 4,
  material: new StandardSurface(),
});

// iq's vertical field of view: rd = ca * normalize(vec3(p, 1.5)) with p.y in [-1, 1].
setCamera({ eye: ro, target: [0, -1, 0], fov: 2 * Math.atan(1 / 1.5) * 180 / Math.PI, projection: "perspective" });

render.resolution = mobile ? 256 : RESOLUTION.join("x");
render.environment = true;
render.tonemap = "none";
await setTime(STILL * FPS);

// Raster: iq's render() verbatim, animated in real time (iTime = scene time in seconds).
render.backend = "raster";
await render(1);
// await save("iq-clouds-raster.png");
// await video("iq-clouds-raster.mp4", { start: START * FPS, end: END * FPS, fps: FPS });

// Path tracing: a physical stratus layer below the eye, drifting with iq's wind
// (0, 0.1, 1) units per second, lit by his sky gradient and grazing sun.
// iq's sky colours are display values: linearize them, and keep tonemap "none" like the raster.
// The zenith takes his gradient at rd.y = 0.5, about the top of his frame.
const linear = v => v.map(c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
const skyTop = linear(LOOK === 0 ? [0.49, 0.525, 0.665] : [0.575, 0.735, 0.725]);
const skyHorizon = linear(LOOK === 0 ? [0.76, 0.75, 0.95] : [0.675, 0.785, 0.825]);
const skyGround = linear(LOOK === 0 ? [1, 1, 1] : [0.875, 0.885, 1]);
const environmentSky = new EnvironmentShader();
environmentSky.model = "sky";
environmentSky.zenithColor = skyTop;
environmentSky.horizonColor = skyHorizon;
environmentSky.groundColor = skyGround;
environmentSky.sunDirection = sunDir;
environmentSky.sunIntensity = 0;
await environment(environmentSky.out);

const clouds = new Clouds();
// The layer stays compact in front of the eye: iq's fog hides everything past ~20 units, and a
// small domain keeps the volume grid fine enough for puffy tops.
clouds.profile = 0;
clouds.coverage = 0.62;
clouds.density = 4;
clouds.scale = 0.45;
clouds.speed = 1;
clouds.wind = [0, 0.1, 1];
clouds.color = LOOK === 0 ? [1, 0.93, 0.84] : [1, 0.95, 0.8];
clouds.anisotropy = 0.5;
clouds.center = [0, 0, -6];
clouds.radius = 14;
// Cumulus tops fade 3.4 to 4.5 units above the base: the box holds whole domes below the eye.
clouds.baseHeight = -4.6;
new Volume({ width: 28, height: 4.4, length: 28, translate: [0, -2.4, -6], material: clouds });

// iq's sun grazes the horizon; 8 degrees of elevation give the physical tops some relief.
new DistantLight({
  rotate: [-8, Math.atan2(sunDir[0], sunDir[2]) * 180 / Math.PI, 0],
  color: [1, 0.6, 0.3],
  intensity: 3,
});

render.backend = "pathtracing";
render.depth = 8;
await setTime(STILL * FPS);
await render(mobile ? 16 : 64);
// await capture("iq-clouds-pathtracing.png", { samples: 128, denoise: true });
