// Araignee a huit pattes : trajectoire aleatoire et IK analytique en WGSL.
// Animation de 20 secondes, boucle de marche en deux groupes diagonaux.
const FPS = 24;
const DURATION = 20 * FPS;
const SEED = 14721;
const WAYPOINTS = 13;
const PATH_RADIUS = 3.0;

// Generateur pseudo-aleatoire reproductible au demarrage.
let rngState = SEED >>> 0;
function randomUnit() {
  rngState = (Math.imul(1664525, rngState) + 1013904223) >>> 0;
  return rngState / 4294967296;
}

// Marche aleatoire bornee, avec changements de direction progressifs.
let pathPoints = [[0, 0]];
let headingAngle = 0.35;
for (let pathIndex = 1; pathIndex < WAYPOINTS; pathIndex++) {
  let previousPoint = pathPoints[pathPoints.length - 1];
  headingAngle += (randomUnit() - 0.5) * 1.55;
  let nextX = previousPoint[0] + Math.sin(headingAngle) * 1.05;
  let nextZ = previousPoint[1] + Math.cos(headingAngle) * 1.05;
  if (Math.hypot(nextX, nextZ) > PATH_RADIUS) {
    headingAngle = Math.atan2(-previousPoint[0], -previousPoint[1]) + (randomUnit() - 0.5) * 0.7;
    nextX = previousPoint[0] + Math.sin(headingAngle) * 1.05;
    nextZ = previousPoint[1] + Math.cos(headingAngle) * 1.05;
  }
  pathPoints.push([nextX, nextZ]);
}

// La trajectoire est integree comme donnees constantes dans le shader.
let pathWGSL = pathPoints.map(point => `vec2f(${point[0].toFixed(6)}, ${point[1].toFixed(6)})`).join(',\n      ');
let spiderWGSL = `
const PATH_COUNT: i32 = ${WAYPOINTS};
const PATH: array<vec2f, ${WAYPOINTS}> = array<vec2f, ${WAYPOINTS}>(
      ${pathWGSL}
);
const TOTAL_TIME: f32 = 20.0;

fn pathPosition(t: f32) -> vec2f {
  let v = clamp(t / TOTAL_TIME, 0.0, 1.0) * f32(PATH_COUNT - 1);
  let i = min(i32(floor(v)), PATH_COUNT - 2);
  let u = smoothstep(0.0, 1.0, clamp(v - f32(i), 0.0, 1.0));
  return mix(PATH[i], PATH[i + 1], u);
}
fn bodyAngle(t: f32) -> f32 {
  let before = pathPosition(max(t - 0.08, 0.0));
  let after = pathPosition(min(t + 0.08, TOTAL_TIME));
  let dir = after - before;
  return atan2(dir.x, dir.y);
}
fn turnXZ(v: vec3f, a: f32) -> vec3f {
  let c = cos(a); let s = sin(a);
  return vec3f(c * v.x + s * v.z, v.y, -s * v.x + c * v.z);
}
fn capsuleDistance(p: vec3f, a: vec3f, b: vec3f, r: f32) -> f32 {
  let ab = b - a;
  let h = clamp(dot(p - a, ab) / max(dot(ab, ab), 0.00001), 0.0, 1.0);
  return length(p - a - ab * h) - r;
}
fn sphereDistance(p: vec3f, c: vec3f, r: f32) -> f32 {
  return length(p - c) - r;
}
fn smoothUnion(a: f32, b: f32, k: f32) -> f32 {
  let h = max(k - abs(a - b), 0.0) / k;
  return min(a, b) - h * h * k * 0.25;
}

// IK analytique a deux os : la distance hanche-pied est bornee,
// le genou est sur le cercle d'intersection des deux spheres.
fn solveKnee(hip: vec3f, foot: vec3f, bendHint: vec3f, upper: f32, lower: f32) -> vec3f {
  let delta = foot - hip;
  let rawDist = length(delta);
  let dist = clamp(rawDist, abs(upper - lower) + 0.001, upper + lower - 0.001);
  let direction = delta / max(rawDist, 0.00001);
  let along = (upper * upper - lower * lower + dist * dist) / (2.0 * dist);
  let height = sqrt(max(upper * upper - along * along, 0.0));
  let perpendicular = normalize(bendHint - direction * dot(bendHint, direction) + vec3f(0.00001, 0.00001, 0.00001));
  return hip + direction * along + perpendicular * height;
}

fn spiderMap(p: vec3f, time: f32) -> vec2f {
  let t = clamp(time, 0.0, TOTAL_TIME);
  let center2 = pathPosition(t);
  let angle = bodyAngle(t);
  let walking = smoothstep(0.0, 0.8, t) * (1.0 - smoothstep(TOTAL_TIME - 0.8, TOTAL_TIME, t));
  let bob = 0.025 * sin(t * 20.0) * walking;
  let bodyCenter = vec3f(center2.x, 0.67 + bob, center2.y);
  let q = turnXZ(p - bodyCenter, -angle);

  var d = sphereDistance(q, vec3f(0.0, 0.0, 0.29), 0.34);
  d = smoothUnion(d, sphereDistance(q / vec3f(1.0, 0.82, 1.25), vec3f(0.0, 0.01, -0.27), 0.43), 0.07);
  d = min(d, capsuleDistance(q, vec3f(0.0, -0.04, 0.10), vec3f(0.0, -0.02, -0.10), 0.19));

  for (var leg: i32 = 0; leg < 8; leg = leg + 1) {
    let side = select(-1.0, 1.0, leg >= 4);
    let index = leg % 4;
    let longitudinal = 0.40 - f32(index) * 0.27;
    let spread = 0.85 + 0.11 * abs(f32(index) - 1.5);
    let hipLocal = vec3f(side * 0.22, -0.10, longitudinal);
    let footOffset = vec3f(side * spread, -0.65, longitudinal * 1.65);

    // Tripod/tetrapod alterne : quatre pattes en appui, quatre en transfert.
    let group = f32((index + select(0, 1, leg >= 4)) % 2);
    let phase = fract(t * 2.0 + group * 0.5);
    let swing = phase >= 0.5;
    let swingU = (phase - 0.5) * 2.0;
    let stanceU = phase * 2.0;
    let stride = 0.23 * walking;
    let stepZ = select(stride * (1.0 - 2.0 * stanceU), stride * (-1.0 + 2.0 * swingU), swing);
    let lift = select(0.0, 0.20 * sin(3.14159265 * swingU) * walking, swing);

    let hip = bodyCenter + turnXZ(hipLocal, angle);
    let footLocal = hipLocal + footOffset + vec3f(0.0, lift - bob, stepZ);
    let foot = bodyCenter + turnXZ(footLocal, angle);
    let kneeHint = turnXZ(vec3f(side * 1.0, 0.8, longitudinal * 0.35), angle);
    let knee = solveKnee(hip, foot, kneeHint, 0.78, 0.78);
    d = min(d, capsuleDistance(p, hip, knee, 0.047));
    d = min(d, capsuleDistance(p, knee, foot, 0.033));
    d = min(d, sphereDistance(p, knee, 0.055));
  }
  // Yeux orientes vers l'avant (+Z local).
  let eyeA = sphereDistance(q, vec3f(-0.145, 0.115, 0.575), 0.075);
  let eyeB = sphereDistance(q, vec3f( 0.145, 0.115, 0.575), 0.075);
  let eyeDistance = min(eyeA, eyeB);
  if (eyeDistance < d) { return vec2f(eyeDistance, 1.0); }
  return vec2f(d, 0.0);
}
fn sdf(p: vec3f, time: f32) -> f32 {
  return spiderMap(p, time).x;
}
fn attributes(p: vec3f, time: f32) -> vec4f {
  let region = spiderMap(p, time).y;
  if (region > 0.5) { return vec4f(0.025, 0.012, 0.009, 0.12); }
  let grain = 0.035 * sin(p.x * 43.0) * sin(p.z * 37.0);
  return vec4f(0.19 + grain, 0.085 + grain * 0.4, 0.055, 0.66);
}
`;

spiderShape = new ImplicitSurface({
  bounds: { min: [-5.0, -0.1, -5.0], max: [5.0, 1.7, 5.0] },
  maxSteps: 180,
  precision: 0.002,
  stepScale: 0.85,
  sdf: spiderWGSL
});
spiderAttributes = new Geompropvalue('vector4');
spiderAttributes.geomprop = 'sdf';
spiderTint = new Convert('ND_convert_vector4_color3');
spiderTint.in = spiderAttributes.out;
spiderChannels = new Separate4('ND_separate4_vector4');
spiderChannels.in = spiderAttributes.out;
spiderMaterial = new StandardSurface();
spiderMaterial.base_color = spiderTint.out;
spiderMaterial.specular_roughness = spiderChannels.outw;
spiderShape.material = spiderMaterial;

floorMaterial = new StandardSurface();
floorMaterial.base_color = [0.25, 0.29, 0.23];
floorMaterial.specular_roughness = 0.94;
groundPlane = new Plane({ width: 12, length: 12, material: floorMaterial });

new DomeLight({ intensity: 0.8 });
new DistantLight({ rotate: [-48, 30, 0], color: [1.0, 0.92, 0.82], intensity: 2.5 });
setCamera({ eye: [5.2, 4.5, 7.5], target: [0, 0.45, 0], fov: 43, projection: 'perspective' });
render.backend = 'raster';
render.resolution = capabilities()?.mobile === true ? 256 : 1024;
render.environment = true;
render.tonemap = 'acesFilmic';
await setTime(0);
await render(1);
// await video('araignee_ik.mp4', { start: 0, end: DURATION, fps: FPS });
