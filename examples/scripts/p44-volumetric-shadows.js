// Priorité 44, démonstration 4 : ombres volumétriques en deux passes, sur un bruit animé.
// Portage de « 2-pass volumetric shadows » de FabriceNeyret2 (2026, https://www.shadertoy.com/view/7XKXWh,
// CC BY-NC-SA 4.0) : une boule de fumée et un sol de brouillard éclairés par une lampe qui tourne.
// Volume A précalcule, à chaque image, la transmittance de la lumière jusqu'à chaque voxel (128³) ;
// le passage Image marche le rayon de l'œil et lit ces ombres au lieu de relancer un rayon vers la
// lampe à chaque pas.
// Écart voulu : la texture de bruit 3D de Shadertoy (fichier statique 32³) est remplacée par une
// « texture » dynamique : une passe 3D de la Simulation la régénère à chaque pas, chaque cellule passant
// en douceur d'une valeur aléatoire à la suivante (contraste constant), lue en répétition comme l'original.
// La Simulation est `stateless` : chaque pas ne dépend que de son instant, seul le dernier est calculé.
// PRECISE = true améliore la précision du rendu (voir la documentation) : pas deux fois plus fin, départ
// des rayons décalé par pixel (plus de franges), intégration exacte par segment, halo de la lampe intégré
// exactement, ombres du sol calculées dans un second volume, espace vide sauté.
// npm run script -- examples/scripts/p44-volumetric-shadows.js --out docs/images/p44

const PRECISE = true;       // false : les pas et l'intégration de l'original
const NOISE_SPEED = 0.5;    // renouvellements du bruit par seconde (0 : bruit figé)
const RES = [1280, 720];
const TC = 24;              // codes temporels USD par seconde
const STILL = 3;            // instant du rendu, en secondes
const mobile = capabilities()?.mobile === true;

// Original: 128 voxels over [-1, 1], march step 4 voxels. PRECISE: 2 voxels, and a floor volume.
const DL = PRECISE ? 2 / 128 : 4 / 128;
const FLOOR = { min: [-4, -1.8, -4], max: [4, -0.8, 4], size: [128, 32, 128] };

const common = /* wgsl */ `
const NOISE = 0u;
const SHADOW = 1u;
const FLOOR_SHADOW = 2u;
const PRECISE = ${PRECISE};
const DL = ${DL};
const MAX_STEPS = ${PRECISE ? 600 : 299};
const FLOOR_MIN = vec3f(${FLOOR.min.join(", ")});
const FLOOR_MAX = vec3f(${FLOOR.max.join(", ")});

fn lightAt(time: f32) -> vec3f { return vec3f(cos(time), 0.8, sin(time)); }

// The noise "texture": 32³ cells read with repeat wrapping and trilinear filtering (texture(iChannel0, q / 6.)).
fn noiseTexture(uvw: vec3f) -> f32 {
  let x = uvw * 32.0 - 0.5;
  let i = vec3i(floor(x));
  let f = x - floor(x);
  var sum = 0.0;
  for (var k = 0u; k < 8u; k++) {
    let corner = vec3u(k & 1u, (k >> 1u) & 1u, k >> 2u) == vec3u(1u);
    let w = select(1.0 - f, f, corner);
    let c = ((i + select(vec3i(0), vec3i(1), corner)) % 32 + 32) % 32;
    sum += w.x * w.y * w.z * gridLoad3(NOISE, c).x;
  }
  return sum;
}
// The original's density: a noisy ball and, below y = -0.8, a fog floor.
fn dens(q: vec3f) -> f32 {
  var ball = 0.0;
  let q2 = dot(q, q);
  if (q2 < 1.0) { ball = smoothstep(0.0, 1.0, 1.0 - q2) * abs(noiseTexture(q / 6.0) * 2.0 - 1.0); }
  return max(ball, max(0.0, -q.y - 0.8));
}
// PRECISE: the next ray parameter >= l where the density may be non-zero (the ball or the floor), 1e9 if none.
fn nextDensity(p0: vec3f, D: vec3f, l: f32) -> f32 {
  let p = p0 + D * l;
  if (dot(p, p) < 1.0 || p.y < -0.8) { return l; }
  var next = 1e9;
  let b = dot(p0, D);
  let disc = b * b - (dot(p0, p0) - 1.0);
  if (disc > 0.0) {
    let s0 = -b - sqrt(disc);
    if (s0 > l) { next = s0; }
  }
  if (D.y < 0.0) {
    let s = (p0.y + 0.8) / -D.y;
    if (s > l) { next = min(next, s); }
  }
  return next;
}
// PRECISE: integral of the fog density max(0, -y - 0.8) along y0 + Dy s, s in [a, b] (exact, it is linear).
fn fogIntegral(y0: f32, Dy: f32, a: f32, b: f32) -> f32 {
  let c = -y0 - 0.8;
  if (abs(Dy) < 1e-6) { return max(c, 0.0) * max(b - a, 0.0); }
  // c - Dy s > 0 below the root
  let root = c / Dy;
  let lo = select(max(a, root), a, Dy > 0.0);
  let hi = select(b, min(b, root), Dy > 0.0);
  if (hi <= lo) { return 0.0; }
  return c * (hi - lo) - 0.5 * Dy * (hi * hi - lo * lo);
}
// Transmittance along p0 + D l, l in [0, lmax] (Volume A's trace with col = false).
// PRECISE: the fog is integrated exactly; only the chord through the ball is marched (density at
// the middle of each step), and the march stops once the light is gone.
fn transmittance(p0: vec3f, D: vec3f, lmax: f32) -> f32 {
  if (PRECISE) {
    var tau = fogIntegral(p0.y, D.y, 0.0, lmax);
    let b = dot(p0, D);
    let disc = b * b - (dot(p0, p0) - 1.0);
    if (disc > 0.0) {
      let a0 = max(-b - sqrt(disc), 0.0);
      let a1 = min(-b + sqrt(disc), lmax);
      if (a1 > a0) {
        // inside the ball the density is max(ball, fog): march it instead of the fog alone
        tau -= fogIntegral(p0.y, D.y, a0, a1);
        let n = min(i32(ceil((a1 - a0) / DL)), MAX_STEPS);
        let step = (a1 - a0) / f32(max(n, 1));
        for (var i = 0; i < n && tau < 1.2; i++) {
          tau += dens(p0 + D * (a0 + (f32(i) + 0.5) * step)) * step;
        }
      }
    }
    return exp(-8.0 * tau);
  }
  var T = 1.0;
  var l = 0.0;
  for (var i = 0; i < MAX_STEPS && l < lmax; i++) {
    T *= exp(-8.0 * dens(p0 + D * l) * DL);
    l += DL;
  }
  return T;
}
`;

// ---- Simulation: the dynamic noise texture, then the light's transmittance (Volume A).
const simulationCode = /* wgsl */ `${common}
const NOISE_SPEED = ${NOISE_SPEED};
fn hash4(c: vec3u, k: u32) -> f32 {
  var h = (c.x * 73856093u) ^ (c.y * 19349663u) ^ (c.z * 83492791u) ^ (k * 2654435761u);
  h = (h ^ (h >> 16u)) * 0x7feb352du;
  h = (h ^ (h >> 15u)) * 0x846ca68bu;
  h ^= h >> 16u;
  return f32(h) / 4294967295.0;
}
// Each cell moves smoothly from one random value to the next; the blend is rescaled so the
// contrast stays that of a single uniform value (no pulsing).
fn noise(pos: vec3f, frame: u32, time: f32) -> vec4f {
  let c = vec3u(pos);
  let s = time * NOISE_SPEED;
  let k = u32(floor(s));
  let w = smoothstep(0.0, 1.0, s - floor(s));
  let v = mix(hash4(c, k), hash4(c, k + 1u), w);
  return vec4f(clamp(0.5 + (v - 0.5) / sqrt(w * w + (1.0 - w) * (1.0 - w)), 0.0, 1.0));
}
// The voxel's centre in world space for shadow buffer b.
fn voxelWorld(b: u32, pos: vec3f) -> vec3f {
  let uvw = pos / bufferSize(b);
  return select(mix(vec3f(-1.0), vec3f(1.0), uvw), mix(FLOOR_MIN, FLOOR_MAX, uvw), b == FLOOR_SHADOW);
}
fn lightTo(b: u32, pos: vec3f, time: f32) -> vec4f {
  let light = lightAt(time);
  let D = voxelWorld(b, pos) - light;
  let l = length(D);
  return vec4f(transmittance(light, D / l, l), 0.0, 0.0, 0.0);
}
fn shadow(pos: vec3f, frame: u32, time: f32) -> vec4f { return lightTo(SHADOW, pos, time); }
fn floorShadow(pos: vec3f, frame: u32, time: f32) -> vec4f { return lightTo(FLOOR_SHADOW, pos, time); }
`;

const volumetric = new Simulation({
  code: simulationCode,
  passes: [
    { name: "noise", width: 32, height: 32, depth: 32 },
    { name: "shadow", width: 128, height: 128, depth: 128 },
    ...(PRECISE ? [{ name: "floorShadow", width: FLOOR.size[0], height: FLOOR.size[1], depth: FLOOR.size[2] }] : []),
  ],
  width: 128,
  height: 128,
  rate: 60,
  stateless: true,
});

// ---- Image: the eye ray, lit through the precomputed shadows.
const image = /* wgsl */ `${common}
const COLOR = vec3f(0.5, 0.7, 1.0);
const RES = vec2f(${RES[0]}.0, ${RES[1]}.0);
fn shadowAt(p: vec3f) -> f32 {
  // the ball's volume, or (PRECISE) the floor's volume outside it; clamped to the edge like the original
  let inBall = !PRECISE || all(abs(p) <= vec3f(1.0));
  let uvw = select((p - FLOOR_MIN) / (FLOOR_MAX - FLOOR_MIN), 0.5 + 0.5 * p, inBall);
  return gridSample3(select(FLOOR_SHADOW, SHADOW, inBall), uvw).x;
}
// PRECISE: the lamp's halo smoothstep(.15, 0, distance) integrated over the ray's chord through it.
fn glowIntegral(h2: f32, tc: f32, lmax: f32) -> f32 {
  let w = sqrt(max(0.0225 - h2, 0.0));
  let a = max(tc - w, 0.0);
  let b = min(tc + w, lmax);
  if (b <= a) { return 0.0; }
  var sum = 0.0;
  for (var i = 0; i < 24; i++) {
    let u = a + (f32(i) + 0.5) / 24.0 * (b - a) - tc;
    sum += smoothstep(0.15, 0.0, sqrt(h2 + u * u));
  }
  return sum * (b - a) / 24.0;
}
fn render(p0: vec3f, D: vec3f, lmax: f32, jitter: f32, time: f32) -> vec3f {
  let light = lightAt(time);
  var O = vec3f(0.0);
  var T = 1.0;
  let e = light - p0;
  let tc = dot(e, D);
  let h2 = max(dot(e, e) - tc * tc, 0.0);
  var glow = PRECISE && h2 < 0.0225;
  // PRECISE: the samples start a random fraction of a step in (no banding).
  var l = DL * jitter;
  for (var i = 0; i < MAX_STEPS && l < lmax; i++) {
    if (PRECISE) {
      let next = nextDensity(p0, D, l);
      // the halo is outside the ball and the floor: T there is the one reached before it
      if (glow && tc < min(next, lmax)) { O += T * glowIntegral(h2, tc, lmax) / 0.1; glow = false; }
      if (next >= lmax) { break; }
      if (next > l) { l = next + DL * jitter; continue; }
    }
    let p = p0 + D * l;
    let r = dens(p);
    if (r > 0.0) {
      let S = r * COLOR * shadowAt(p) / 0.1;
      let sigma = 8.0 * r;
      // PRECISE: in-scattering integrated exactly over the step with its own extinction
      O += T * select(S * DL, S * (1.0 - exp(-sigma * DL)) / sigma, PRECISE && sigma > 1e-4);
      T *= exp(-sigma * DL);
      // PRECISE: nothing visible is left behind
      if (PRECISE && T < 1e-3) { break; }
    }
    if (!PRECISE) { O += T * DL / 0.1 * vec3f(smoothstep(0.15, 0.0, length(p - light))); }
    l += DL;
  }
  if (glow && tc < lmax) { O += T * glowIntegral(h2, tc, lmax) / 0.1; }
  return O;
}
fn hashPixel(p: vec2f) -> f32 {
  var h = (u32(p.x) * 1597334677u) ^ (u32(p.y) * 3812015801u);
  h = (h ^ (h >> 16u)) * 0x7feb352du;
  h ^= h >> 15u;
  return f32(h) / 4294967295.0;
}

// The field never hits: the camera is inside the bounds and the whole frame goes through sky().
// The viewer's camera replaces the original's mouse orbit (cameraEye()).
fn sdf(p: vec3f, time: f32) -> f32 { return 1e4; }
fn sky(rd: vec3f, time: f32, uv: vec2f) -> vec3f {
  let col = clamp(render(cameraEye(), normalize(rd), 9.0, select(0.0, hashPixel(uv * RES), PRECISE), time), vec3f(0.0), vec3f(1.0));
  // display values: undo the engine's sRGB encoding (render.tonemap = "none")
  return select(pow((col + 0.055) / 1.055, vec3f(2.4)), col / 12.92, col <= vec3f(0.04045));
}
fn shade(p: vec3f, n: vec3f, rd: vec3f, t: f32, time: f32, uv: vec2f) -> vec3f { return sky(rd, time, uv); }
`;

new ImplicitSurface({
  simulation: volumetric,
  sdf: image,
  bounds: { min: [-50, -50, -50], max: [50, 50, 50] },
  maxSteps: 4,
  material: new StandardSurface(),
});

// The original's camera: (0, 0, 5) turned by its rot() of 6 M.y about x then 6 M.x about y,
// M = (.6, .05); field of view from D = (2U - R, -3.5 R.y).
const rot = ([x, y], a) => [x * Math.cos(a) + y * Math.cos(a + 11), x * Math.cos(a + 33) + y * Math.cos(a)];
const eye = [0, 0, 5];
[eye[1], eye[2]] = rot([eye[1], eye[2]], 6 * 0.05);
[eye[0], eye[2]] = rot([eye[0], eye[2]], 6 * 0.6);
setCamera({ eye, target: [0, 0, 0], fov: 2 * Math.atan(1 / 3.5) * 180 / Math.PI, projection: "perspective" });

render.backend = "raster";
render.resolution = mobile ? 256 : RES.join("x");
render.environment = false;
render.tonemap = "none";
await setTime(STILL * TC);
await render(1);
// await save("p44-volumetric-shadows.png");
// await video("p44-volumetric-shadows.mp4", { start: 0, end: 8 * TC, fps: 30 });

// Interactif : la lampe tourne et le bruit évolue en temps réel.
onFrame(async ({ elapsed }) => { await setTime((STILL + elapsed) * TC); });
