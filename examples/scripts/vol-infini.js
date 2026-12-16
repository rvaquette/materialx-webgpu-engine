// Vol infini : un relief procédural sans bord, survolé au clavier en raster.
// - Navigation du viewer : cliquer dans la vue, puis ZQSD/WASD ou flèches (avancer, glisser),
//   E/A (QWERTY : E/Q) ou Espace/C pour monter/descendre, Maj pour accélérer ; souris pour orienter.
// - ImplicitSurface.follow : la boîte de marche suit la caméra, le champ reste fixe dans le monde.
// - onFrame/onKey : le script garde la caméra au-dessus du sol (même relief évalué en JS),
//   P active le pilote automatique, R ramène au départ. Arrêter le script pour terminer.

const elevation = 18 * Math.PI / 180;
const azimuth = 140 * Math.PI / 180;
const sunDir = [Math.cos(elevation) * Math.sin(azimuth), Math.sin(elevation), Math.cos(elevation) * Math.cos(azimuth)];
const fmt = v => v.map(c => c.toFixed(5)).join(", ");

// The same hash, value noise and fBm in WGSL (GPU field) and JavaScript (camera altitude).
const terrainWgsl = /* wgsl */ `
const SUN = vec3f(${fmt(sunDir)});
const SKY = vec3f(0.55, 0.68, 0.86);
const HAZE = vec3f(0.78, 0.80, 0.84);

fn hashU(x: u32) -> u32 {
  var v = x;
  v ^= v >> 16u; v *= 0x7feb352du;
  v ^= v >> 15u; v *= 0x846ca68bu;
  v ^= v >> 16u;
  return v;
}
fn hash2(i: vec2i) -> f32 {
  return f32(hashU((u32(i.x) * 2654435761u) ^ (u32(i.y) * 2246822519u))) * (1.0 / 4294967295.0);
}
fn noise(x: vec2f) -> f32 {
  let i = vec2i(floor(x));
  let f = fract(x);
  let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash2(i), hash2(i + vec2i(1, 0)), u.x), mix(hash2(i + vec2i(0, 1)), hash2(i + vec2i(1, 1)), u.x), u.y);
}
fn height(p: vec2f) -> f32 {
  var x = p * 0.035;
  var amplitude = 1.0;
  var h = 0.0;
  for (var i = 0; i < 6; i++) {
    h += amplitude * noise(x);
    amplitude *= 0.47;
    x = mat2x2f(0.8, 0.6, -0.6, 0.8) * x * 2.03 + vec2f(1.7, 9.2);
  }
  return 9.0 * h * h - 4.0;
}

fn sdf(p: vec3f, time: f32) -> f32 { return (p.y - height(p.xz)) * 0.35; }

fn sky(rd: vec3f, time: f32, uv: vec2f) -> vec3f {
  let sun = max(dot(rd, SUN), 0.0);
  return mix(HAZE, SKY, smoothstep(0.0, 0.35, rd.y)) + vec3f(1.0, 0.8, 0.55) * (0.25 * pow(sun, 8.0) + 2.0 * pow(sun, 600.0));
}

fn shade(p: vec3f, n: vec3f, rd: vec3f, t: f32, time: f32, uv: vec2f) -> vec3f {
  let slope = 1.0 - n.y;
  let grass = mix(vec3f(0.10, 0.16, 0.05), vec3f(0.20, 0.22, 0.08), noise(p.xz * 0.4));
  let rock = mix(vec3f(0.22, 0.19, 0.16), vec3f(0.35, 0.32, 0.28), noise(p.xz * 1.3));
  var albedo = mix(grass, rock, smoothstep(0.12, 0.3, slope));
  albedo = mix(albedo, vec3f(0.85, 0.87, 0.9), smoothstep(10.0, 13.0, p.y + 3.0 * noise(p.xz * 0.2)) * (1.0 - smoothstep(0.25, 0.45, slope)));
  let diffuse = max(dot(n, SUN), 0.0);
  let light = vec3f(1.0, 0.9, 0.75) * 1.5 * diffuse + SKY * (0.2 + 0.15 * n.y);
  let fog = 1.0 - exp(-0.00012 * t * t);
  return mix(albedo * light, sky(rd, time, uv), fog);
}
`;

function hashU(x) {
  x ^= x >>> 16; x = Math.imul(x, 0x7feb352d);
  x ^= x >>> 15; x = Math.imul(x, 0x846ca68b);
  x ^= x >>> 16;
  return x >>> 0;
}
const hash2 = (i, j) => hashU((Math.imul(i, 2654435761) ^ Math.imul(j, 2246822519)) >>> 0) / 4294967295;
function noise2(x, y) {
  const i = Math.floor(x), j = Math.floor(y);
  const fx = x - i, fy = y - j;
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
  const a = hash2(i, j) + (hash2(i + 1, j) - hash2(i, j)) * ux;
  const b = hash2(i, j + 1) + (hash2(i + 1, j + 1) - hash2(i, j + 1)) * ux;
  return a + (b - a) * uy;
}
function heightAt(px, pz) {
  let x = px * 0.035, y = pz * 0.035, amplitude = 1, h = 0;
  for (let octave = 0; octave < 6; octave++) {
    h += amplitude * noise2(x, y);
    amplitude *= 0.47;
    // mat2x2f(0.8, 0.6, -0.6, 0.8) is column-major.
    const nx = (0.8 * x - 0.6 * y) * 2.03 + 1.7;
    const ny = (0.6 * x + 0.8 * y) * 2.03 + 9.2;
    x = nx; y = ny;
  }
  return 9 * h * h - 4;
}

new ImplicitSurface({
  sdf: terrainWgsl,
  bounds: { min: [-140, -5, -140], max: [140, 32, 140] },
  follow: true,
  maxSteps: 220,
  precision: 0.0015,
  material: new StandardSurface(),
});

const sky = new EnvironmentShader();
sky.model = "sky";
sky.sunDirection = sunDir;
await environment(sky.out);

render.backend = "raster";
render.environment = true;
render.tonemap = "acesFilmic";

const start = () => {
  const ground = heightAt(0, 0);
  return { eye: [0, ground + 6, 0], target: [0, ground + 4.5, -10], fov: 55, projection: "perspective" };
};
await setCamera(start());
await render(1);
// await save("vol-infini.png");

// --- Interaction: keep above ground, autopilot (P), reset (R) ----------------
let autopilot = false;
let reset = false;
onKey(event => {
  if (event.type !== "down" || event.repeat) return;
  if (event.code === "KeyP") { autopilot = !autopilot; event.preventDefault(); log(autopilot ? "Pilote automatique" : "Pilote manuel"); }
  if (event.code === "KeyR") { reset = true; event.preventDefault(); }
});
onFrame(async ({ dt }) => {
  if (reset) {
    reset = false;
    await setCamera(start());
    return;
  }
  const pose = cameraPose();
  if (!pose) return;
  const eye = [...pose.eye], target = [...pose.target];
  if (autopilot) {
    const dx = target[0] - eye[0], dz = target[2] - eye[2];
    const length = Math.hypot(dx, dz) || 1;
    const step = 9 * dt / length;
    for (const v of [eye, target]) { v[0] += dx * step; v[2] += dz * step; }
  }
  const lift = Math.max(0, heightAt(eye[0], eye[2]) + 1.5 - eye[1]);
  if (!autopilot && lift === 0) return;
  eye[1] += lift;
  target[1] += lift;
  await setCamera({ eye, target, fov: pose.fov, distance: pose.distance, projection: "perspective" });
});
