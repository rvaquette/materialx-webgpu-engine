// Fumée et flammes simulées sur GPU (grille 3D), contournant des obstacles posés sur un sol à y = 0.
// lib = await loadScriptModule("./script-modules/smoke-sim.js");
// smoke = lib.smokeSim({ source: { position: [0, 0.3, 0] }, obstacles: [{ center: [0, 1.6, 0], radius: 0.5 }] });
// smoke.set({ wind: [1, 0, 0] });   // sans reconstruire la scène
//
// Passes : forces (advection, poussée, vent, tourbillons), divergence, 3 itérations de pression
// (reprises d'un pas à l'autre), projection, densité et température, ombres (demi-résolution).

const MAX_OBSTACLES = 4;

const common = /* wgsl */ `
const FORCES = 0u;
const DIVERGENCE = 1u;
const PRESSURE1 = 2u;
const PRESSURE2 = 3u;
const PRESSURE3 = 4u;
const VELOCITY = 5u;
const DENSITY = 6u;
const SHADOW = 7u;
const SUN = vec3f(0.4851, 0.7276, 0.4851);

fn uvwOf(p: vec3f) -> vec3f { return (p - BOX_MIN) / (DIMS * CELL); }
fn obstacle(p: vec3f) -> f32 {
  var d = 1e4;
  let count = u32(gridInput(3u).x);
  for (var i = 0u; i < count; i++) {
    let a = gridInput(4u + 2u * i);
    let b = gridInput(5u + 2u * i);
    let q = p - a.xyz;
    let e = abs(q) - b.xyz;
    let box = length(max(e, vec3f(0.0))) + min(max(e.x, max(e.y, e.z)), 0.0);
    d = min(d, select(length(q) - b.x, box, a.w > 0.5));
  }
  return d;
}
`;

const solverCode = /* wgsl */ `
fn centre(pos: vec3f) -> vec3f { return BOX_MIN + pos * CELL; }
fn solid(c: vec3i) -> bool { return c.y < 0 || obstacle(centre(vec3f(c) + 0.5)) < 0.0; }
fn axisOf(k: i32) -> vec3i {
  var a = vec3i(0);
  a[k / 2] = 1 - 2 * (k % 2);
  return a;
}
fn curlAt(c: vec3i) -> vec3f {
  let dx = gridLoad3(VELOCITY, c + vec3i(1, 0, 0)).xyz - gridLoad3(VELOCITY, c - vec3i(1, 0, 0)).xyz;
  let dy = gridLoad3(VELOCITY, c + vec3i(0, 1, 0)).xyz - gridLoad3(VELOCITY, c - vec3i(0, 1, 0)).xyz;
  let dz = gridLoad3(VELOCITY, c + vec3i(0, 0, 1)).xyz - gridLoad3(VELOCITY, c - vec3i(0, 0, 1)).xyz;
  return vec3f(dy.z - dz.y, dz.x - dx.z, dx.y - dy.x) * (0.5 / CELL);
}
fn sourceWeight(p: vec3f) -> f32 {
  let s = gridInput(0u);
  return 1.0 - smoothstep(0.6 * s.w, s.w, length(p - s.xyz));
}
fn hash3(c: vec3u, k: u32) -> vec3f {
  var h = vec3u((c.x * 73856093u) ^ k, (c.y * 19349663u) ^ k, (c.z * 83492791u) ^ k);
  h = h * 1664525u + 1013904223u;
  h.x += h.y * h.z; h.y += h.z * h.x; h.z += h.x * h.y;
  h ^= h >> vec3u(16u);
  h.x += h.y * h.z; h.y += h.z * h.x; h.z += h.x * h.y;
  return vec3f(h >> vec3u(8u)) / 16777215.0;
}

fn forces(pos: vec3f, frame: u32, time: f32) -> vec4f {
  let c = vec3i(pos);
  let p = centre(pos);
  if (solid(c)) { return vec4f(0.0); }
  let back = p - gridLoad3(VELOCITY, c).xyz * DT;
  var v = gridSample3(VELOCITY, uvwOf(back)).xyz;
  let d = gridLoad3(DENSITY, c).xy;
  let wind = gridInput(1u);
  let params = gridInput(2u);
  v.y += DT * (wind.w * d.y - 0.15 * d.x + wind.y);
  v.x += (wind.x - v.x) * min(1.0, 0.8 * DT);
  v.z += (wind.z - v.z) * min(1.0, 0.8 * DT);
  // Vorticity confinement puts back the small swirls that the grid smooths out.
  var w = vec3f(0.0);
  var gradient = vec3f(0.0);
  for (var k = 0; k < 7; k++) {
    var offset = vec3i(0);
    if (k < 6) { offset = axisOf(k); }
    let curl = curlAt(c + offset);
    if (k < 6) { gradient += vec3f(offset) * length(curl); } else { w = curl; }
  }
  if (length(gradient) > 1e-5) { v += DT * params.w * CELL * cross(normalize(gradient), w); }
  let s = sourceWeight(p);
  if (s > 0.0) {
    let jitter = hash3(vec3u(pos) / 3u, frame / 4u) - 0.5;
    v = mix(v, vec3f(0.0, gridInput(3u).y, 0.0) + jitter * 1.2, s);
  }
  return vec4f(v, 0.0);
}
fn divergence(pos: vec3f, frame: u32, time: f32) -> vec4f {
  let c = vec3i(pos);
  var sum = 0.0;
  for (var k = 0; k < 6; k++) {
    let o = axisOf(k);
    var v = vec3f(0.0);
    if (!solid(c + o)) {
      // open sides and top: the velocity continues outside
      let n = clamp(c + o, vec3i(0), vec3i(DIMS) - 1);
      v = gridLoad3(FORCES, n).xyz;
    }
    sum += dot(v, vec3f(o));
  }
  return vec4f(sum * 0.5 / CELL);
}
fn jacobi(from_: u32, c: vec3i) -> vec4f {
  if (solid(c)) { return vec4f(0.0); }
  let here = gridLoad3(from_, c).x;
  var sum = 0.0;
  for (var k = 0; k < 6; k++) {
    let n = c + axisOf(k);
    // zero pressure outside the open box; no flux through the floor and obstacles
    sum += select(gridLoad3(from_, n).x, here, solid(n));
  }
  return vec4f((sum - gridLoad3(DIVERGENCE, c).x * CELL * CELL) / 6.0);
}
fn pressure1(pos: vec3f, frame: u32, time: f32) -> vec4f { return jacobi(PRESSURE3, vec3i(pos)); }
fn pressure2(pos: vec3f, frame: u32, time: f32) -> vec4f { return jacobi(PRESSURE1, vec3i(pos)); }
fn pressure3(pos: vec3f, frame: u32, time: f32) -> vec4f { return jacobi(PRESSURE2, vec3i(pos)); }
fn velocity(pos: vec3f, frame: u32, time: f32) -> vec4f {
  let c = vec3i(pos);
  if (solid(c)) { return vec4f(0.0); }
  let here = gridLoad3(PRESSURE3, c).x;
  var v = gridLoad3(FORCES, c).xyz;
  for (var k = 0; k < 6; k++) {
    let o = axisOf(k);
    let n = c + o;
    v -= vec3f(o) * select(gridLoad3(PRESSURE3, n).x, here, solid(n)) * (0.5 / CELL);
  }
  // slide along the obstacles
  let p = centre(pos);
  if (obstacle(p) < 1.5 * CELL) {
    let h = vec2f(0.5 * CELL, 0.0);
    let n = normalize(vec3f(obstacle(p + h.xyy) - obstacle(p - h.xyy), obstacle(p + h.yxy) - obstacle(p - h.yxy),
      obstacle(p + h.yyx) - obstacle(p - h.yyx)) + vec3f(1e-6));
    v -= n * min(dot(v, n), 0.0);
  }
  return vec4f(v, 0.0);
}
fn density(pos: vec3f, frame: u32, time: f32) -> vec4f {
  let c = vec3i(pos);
  let p = centre(pos);
  if (solid(c)) { return vec4f(0.0); }
  let back = p - gridLoad3(VELOCITY, c).xyz * DT;
  var d = gridSample3(DENSITY, uvwOf(back)).xy;
  let params = gridInput(2u);
  d *= exp(-DT * vec2f(params.z, 1.4));
  // absorb what reaches the open faces, so that it does not pile up there
  let uvw = uvwOf(p);
  let margin = min(min(uvw.x, 1.0 - uvw.x), min(min(uvw.z, 1.0 - uvw.z), 1.0 - uvw.y));
  d *= exp(-DT * 12.0 * (1.0 - smoothstep(0.0, 0.18, margin)));
  let s = sourceWeight(p) * (0.4 + 1.2 * hash3(vec3u(pos) / 2u, frame / 3u).x);
  d.x += s * params.x * DT;
  d.y = max(d.y, s * params.y);
  return vec4f(d, 0.0, 0.0);
}
// Sunlight left at each voxel of a half resolution grid, through the smoke and obstacles.
fn shadow(pos: vec3f, frame: u32, time: f32) -> vec4f {
  var p = BOX_MIN + pos / bufferSize(SHADOW) * (DIMS * CELL);
  let step = 2.0 * CELL;
  var tau = 0.0;
  for (var i = 0; i < 48; i++) {
    p += SUN * step;
    let uvw = uvwOf(p);
    if (any(uvw > vec3f(1.0)) || any(uvw < vec3f(0.0))) { break; }
    if (obstacle(p) < 0.0) { tau = 100.0; break; }
    tau += gridSample3(DENSITY, uvw).x * step;
  }
  return vec4f(exp(-gridInput(3u).z * tau));
}
`;

const renderCode = /* wgsl */ `
fn flame(t: f32) -> vec3f {
  let x = clamp(t, 0.0, 1.5);
  return vec3f(1.2, 0.16, 0.01) * smoothstep(0.15, 0.6, x) + vec3f(0.7, 0.4, 0.02) * smoothstep(0.65, 1.05, x)
    + vec3f(0.3, 0.3, 0.2) * smoothstep(1.05, 1.5, x);
}
fn background(rd: vec3f) -> vec3f { return mix(vec3f(0.03, 0.04, 0.06), vec3f(0.004, 0.007, 0.016), clamp(rd.y * 2.0, 0.0, 1.0)); }
// Marches the smoke between the eye and distance tmax, over the colour behind it.
fn through(ro: vec3f, rd: vec3f, tmax: f32, behind: vec3f, uv: vec2f) -> vec3f {
  let inv = 1.0 / (rd + vec3f(1e-6));
  let a = (BOX_MIN - ro) * inv;
  let b = (BOX_MIN + DIMS * CELL - ro) * inv;
  let near = min(a, b);
  let far = max(a, b);
  let t0 = max(max(near.x, near.y), max(near.z, 0.0));
  let t1 = min(min(far.x, far.y), min(far.z, tmax));
  var colour = vec3f(0.0);
  var T = 1.0;
  let step = 0.8 * CELL;
  var t = t0 + step * fract(sin(dot(uv, vec2f(12.9898, 78.233))) * 43758.5453);
  let absorption = gridInput(3u).z;
  let albedo = gridInput(12u).xyz;
  let glow = gridInput(12u).w;
  for (var i = 0; i < 600 && t < t1 && T > 0.01; i++) {
    let uvw = uvwOf(ro + rd * t);
    // fade out at the open faces, so that smoke leaving the grid is not cut sharply
    let margin = min(min(uvw.x, 1.0 - uvw.x), min(min(uvw.z, 1.0 - uvw.z), 1.0 - uvw.y));
    let d = gridSample3(DENSITY, uvw).xy * smoothstep(0.0, 0.1, margin);
    if (d.x > 0.002 || d.y > 0.15) {
      let light = albedo * (vec3f(1.1, 1.0, 0.9) * gridSample3(SHADOW, uvw).x + vec3f(0.05, 0.065, 0.1));
      let opacity = 1.0 - exp(-absorption * d.x * step);
      colour += T * (opacity * light + glow * flame(d.y) * step);
      T *= 1.0 - opacity;
    }
    t += step;
  }
  return colour + T * behind;
}
fn sdf(p: vec3f, time: f32) -> f32 { return min(p.y, obstacle(p)); }
fn sky(rd: vec3f, time: f32, uv: vec2f) -> vec3f { return through(cameraEye(), rd, 1e4, background(rd), uv); }
fn shade(p: vec3f, n: vec3f, rd: vec3f, t: f32, time: f32, uv: vec2f) -> vec3f {
  let onFloor = p.y < obstacle(p);
  let albedo = select(vec3f(0.35, 0.09, 0.03), vec3f(0.06, 0.065, 0.075), onFloor);
  var sun = max(dot(n, SUN), 0.0);
  var s = p + n * CELL * 1.5;
  for (var i = 0; i < 32; i++) {
    let d = obstacle(s);
    if (d < 0.005) { sun = 0.0; break; }
    s += SUN * max(d, 0.02);
  }
  // smoke shadow: read where the ray to the sun enters the grid (SUN has no zero component)
  let above = p + n * CELL * 1.5;
  let a = (BOX_MIN - above) / SUN;
  let b = (BOX_MIN + DIMS * CELL - above) / SUN;
  let near = min(a, b);
  let far = max(a, b);
  let enter = max(max(near.x, near.y), max(near.z, 0.0));
  if (enter < min(far.x, min(far.y, far.z))) {
    sun *= max(gridSample3(SHADOW, uvwOf(above + SUN * enter)).x, 0.05);
  }
  var colour = albedo * (vec3f(2.2, 2.0, 1.75) * sun + vec3f(0.12, 0.15, 0.22));
  // light of the flames on the surroundings
  let source = gridInput(0u).xyz + vec3f(0.0, 0.3, 0.0);
  let toFire = source - p;
  let fall = 1.0 / (0.3 + dot(toFire, toFire));
  colour += albedo * gridInput(12u).w * vec3f(1.2, 0.5, 0.15) * max(dot(n, normalize(toFire)), 0.0) * fall * 0.5;
  colour = mix(background(rd), colour, exp(-0.002 * t * t));
  return through(cameraEye(), rd, t, colour, uv);
}
`;

const defaults = {
  source: { position: [0, 0.3, 0], radius: 0.35 },
  obstacles: [],
  wind: [0, 0, 0],
  buoyancy: 5,
  speed: 1.5,
  smoke: 4,
  heat: 1.2,
  dissipation: 0.25,
  vorticity: 10,
  absorption: 4,
  color: [0.75, 0.76, 0.8],
  fire: 0,
};

function smokeInputs(settings) {
  if (settings.obstacles.length > MAX_OBSTACLES) { throw new Error(`smokeSim : ${MAX_OBSTACLES} obstacles au plus.`); }
  let values;
  values = [
    ...settings.source.position, settings.source.radius ?? 0.35,
    ...settings.wind, settings.buoyancy,
    settings.smoke, settings.heat, settings.dissipation, settings.vorticity,
    settings.obstacles.length, settings.speed, settings.absorption, 0,
  ];
  for (let slot = 0; slot < MAX_OBSTACLES; slot++) {
    let solid;
    solid = settings.obstacles[slot] ?? { center: [0, 0, 0], radius: 0 };
    values.push(...solid.center, solid.size ? 1 : 0);
    values.push(...(solid.size ? [solid.size[0] / 2, solid.size[1] / 2, solid.size[2] / 2] : [solid.radius, 0, 0]), 0);
  }
  values.push(...settings.color, settings.fire);
  return values;
}

// options : box { min, max } de la grille (posée sur le sol), resolution (cellules sur le plus grand côté),
// rate (pas par seconde), et les réglages de `defaults`, que set() peut changer ensuite.
function smokeSim(options) {
  let settings, box, resolution, rate;
  settings = { ...defaults, ...(options ?? {}) };
  box = settings.box ?? { min: [-2, 0, -2], max: [2, 6, 2] };
  resolution = settings.resolution ?? 96;
  rate = settings.rate ?? 30;
  let cell, dims, half, header;
  cell = Math.max(box.max[0] - box.min[0], box.max[1], box.max[2] - box.min[2]) / resolution;
  dims = [box.max[0] - box.min[0], box.max[1], box.max[2] - box.min[2]].map(side => Math.ceil(side / cell - 1e-6));
  half = dims.map(side => Math.ceil(side / 2));
  header = `
const BOX_MIN = vec3f(${box.min[0].toFixed(5)}, 0.0, ${box.min[2].toFixed(5)});
const DIMS = vec3f(${dims[0]}.0, ${dims[1]}.0, ${dims[2]}.0);
const CELL = ${cell.toFixed(6)};
const DT = ${(1 / rate).toFixed(6)};
`;
  let simulation, surface;
  simulation = new Simulation({
    code: header + common + solverCode,
    passes: [
      ...["forces", "divergence", "pressure1", "pressure2", "pressure3", "velocity", "density"]
        .map(pass => ({ name: pass, width: dims[0], height: dims[1], depth: dims[2] })),
      { name: "shadow", width: half[0], height: half[1], depth: half[2] },
    ],
    width: dims[0],
    height: dims[1],
    rate,
    inputs: smokeInputs(settings),
  });
  surface = new ImplicitSurface({
    simulation,
    sdf: header + common + renderCode,
    bounds: { min: [-50, -1, -50], max: [50, 50, 50] },
    material: new StandardSurface(),
  });
  return {
    simulation,
    surface,
    dims,
    set(changes) {
      settings = { ...settings, ...changes };
      simulation.inputs = smokeInputs(settings);
    },
  };
}

return { smokeSim };
