// Priorité 44, démonstration 3 : attracteur d'Aizawa stocké dans un volume.
// Portage de « VOLUME ATTRACTOR » d'alro (https://www.shadertoy.com/view/fXKSDw, CC BY-NC-SA 4.0),
// d'après https://www.shadertoy.com/view/cdScWW et
// https://www.dynamicmath.xyz/strange-attractors/. La trajectoire de l'attracteur d'Aizawa (6 000
// pas de Runge-Kutta 4) devient un tube dont la distance est précalculée dans un volume 128³, puis
// marchée et éclairée : ombres douces, bruit de gradient, palette d'iq, reflets de la galerie des
// Offices (Uffizi).
// - Volume A : passe 3D de la Simulation ; comme l'original, elle calcule une tranche de 4 voxels
//   d'épaisseur par pas pendant les 32 premiers pas (le volume se remplit en 0,55 s), puis se garde ;
// - Buffer A (la caméra à la souris) disparaît : la caméra du viewer tourne autour de l'origine
//   (cameraEye()) ;
// - Image : sky() d'une ImplicitSurface qui ne touche jamais ; la cubemap de la galerie des Offices
//   (Emil Persson « Humus », CC BY 3.0), convertie en carte latlong, est la DomeLight (envSample()).
// npm run script -- examples/scripts/p44-volume-attractor.js --out docs/images/p44

const RES = [1280, 720];    // render.resolution
const TC = 24;              // codes temporels USD par seconde
const STILL = 2;            // instant du rendu, en secondes (le volume est complet après 33 pas)
const mobile = capabilities()?.mobile === true;

const volumeCode = /* wgsl */ `
const VOL = 0u;
fn AizawaAttractor(pos: vec3f) -> vec3f {
  let a = 0.95;
  let b = 0.7;
  let c = 0.6;
  let d = 3.5;
  let e = 0.25;
  let f = 0.1;
  return vec3f(
    (pos.z - b) * pos.x - d * pos.y,
    d * pos.x + (pos.z - b) * pos.y,
    c + a * pos.z - (pos.z * pos.z * pos.z) / 3.0 - (pos.x * pos.x + pos.y * pos.y) * (1.0 + e * pos.z) + f * pos.z * pos.x * pos.x * pos.x);
}
fn sdCapsule(p: vec3f, a: vec3f, b: vec3f, r: f32) -> f32 {
  let pa = p - a;
  let ba = b - a;
  let h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * h) - r;
}
fn rungeKutta4(P: vec3f, dt: f32) -> vec3f {
  let k0 = AizawaAttractor(P);
  let k1 = AizawaAttractor(P + k0 * dt * 0.5);
  let k2 = AizawaAttractor(P + k1 * dt * 0.5);
  let k3 = AizawaAttractor(P + k2 * dt);
  return P + (k0 + 2.0 * (k1 + k2) + k3) * dt / 6.0;
}
fn getDistanceToAttractor(pos: vec3f) -> f32 {
  var dist = 1e5;
  var samplePos = vec3f(0.1, 0.55, 0.0);
  var prevPos = samplePos;
  for (var i = 0; i < 6000; i++) {
    dist = min(dist, sdCapsule(pos, prevPos, samplePos, 0.035));
    prevPos = samplePos;
    samplePos = rungeKutta4(samplePos, 0.035);
  }
  return dist;
}
// Volume A: 1e5 at step 0, then one slab of 128 / 32 voxels a step from the top down.
fn volume(fragCoord: vec3f, frame: u32, time: f32) -> vec4f {
  let frames = 32u;
  if (frame == 0u) { return vec4f(1e5, 0.0, 0.0, 0.0); }
  let prev = gridLoad3(VOL, vec3i(floor(fragCoord)));
  if (frame <= frames) {
    let slabWidth = 1.0 / f32(frames);
    let slabEnd = 0.5 - f32(frame - 1u) * slabWidth;
    let slabStart = slabEnd - slabWidth;
    let pos = fragCoord / 128.0 - 0.5;
    if (pos.z > slabStart && pos.z < slabEnd) {
      return vec4f(min(prev.x, getDistanceToAttractor(3.25 * pos + vec3f(0.0, 0.0, 0.65))), 0.0, 0.0, 0.0);
    }
  }
  return prev;
}
`;

const attractor = new Simulation({
  code: volumeCode,
  passes: [{ name: "volume", depth: 128 }],
  width: 128,
  height: 128,
});

const image = /* wgsl */ `
const VOL = 0u;
const RES_Y = ${RES[1]}.0;              // iResolution.y: the pixel footprint for the reflections' mip
const PI = 3.14159;
const TWO_PI = 2.0 * PI;
const SHADOW_SHARPNESS = 4.0;
const EPSILON = 1e-2;
const MIN_DIST = 0.01;
const MAX_STEPS = 128;
const MAX_DIST = 5.0;

fn gamma(col: vec3f) -> vec3f { return pow(col, vec3f(1.0 / 2.2)); }
fn invGamma(col: vec3f) -> vec3f { return pow(col, vec3f(2.2)); }

//-------------------------- AABB -------------------------
fn intersectAABB(rayOrigin: vec3f, rayDir: vec3f, boxMin: vec3f, boxMax: vec3f) -> vec2f {
  let tMin = (boxMin - rayOrigin) / rayDir;
  let tMax = (boxMax - rayOrigin) / rayDir;
  let t1 = min(tMin, tMax);
  let t2 = max(tMin, tMax);
  return vec2f(max(max(t1.x, t1.y), t1.z), min(min(t2.x, t2.y), t2.z));
}
fn insideAABB(p: vec3f, boxMin: vec3f, boxMax: vec3f) -> bool {
  let eps = 1e-4;
  return all(p > boxMin - eps) && all(p < boxMax + eps);
}

//---------------------------- Scene ----------------------------
fn getSDF(pos: vec3f) -> f32 { return gridSample3(VOL, 0.5 + 0.5 * pos).x; }
fn distanceToScene(cameraPos: vec3f, rayDir: vec3f, start: f32, end: f32) -> f32 {
  var depth = start;
  for (var i = 0; i < MAX_STEPS; i++) {
    let dist = getSDF(cameraPos + depth * rayDir);
    if (dist < EPSILON) { return depth; }
    depth += 0.25 * dist;
    if (depth >= end) { return end; }
    if (!insideAABB(cameraPos + depth * rayDir, vec3f(-1.1), vec3f(1.1))) { return end; }
  }
  return depth;
}
// https://iquilezles.org/articles/normalsSDF
fn getNormal(p: vec3f) -> vec3f {
  var n = vec3f(0.0);
  for (var i = 0; i < 4; i++) {
    let e = 0.5773 * (2.0 * vec3f(f32(((i + 3) >> 1u) & 1), f32((i >> 1u) & 1), f32(i & 1)) - 1.0);
    n += e * getSDF(p + e * EPSILON);
  }
  return normalize(n);
}

//---------------------------- Noise ----------------------------
fn glslMod(x: vec3f, y: f32) -> vec3f { return x - y * floor(x / y); }
fn modulo(m: vec3f, n: f32) -> vec3f { return glslMod(glslMod(m, n) + n, n); }
fn fade(t: vec3f) -> vec3f { return (t * t * t) * (t * (t * 6.0 - 15.0) + 10.0); }
// https://www.shadertoy.com/view/4djSRW
fn hash(p: vec3f) -> vec3f {
  var p3 = modulo(p, 8.0);
  p3 = fract(p3 * vec3f(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yxz + 33.33);
  return 2.0 * fract((p3.xxy + p3.yxx) * p3.zyx) - 1.0;
}
fn gradientNoise(p: vec3f) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = fade(f);
  // The eight corners' gradients, blended trilinearly by u (one hash call site).
  var sum = 0.0;
  for (var k = 0u; k < 8u; k++) {
    let corner = vec3f(f32(k & 1u), f32((k >> 1u) & 1u), f32(k >> 2u));
    let w = mix(1.0 - u, u, corner);
    sum += w.x * w.y * w.z * dot(hash(i + corner), f - corner);
  }
  return sum;
}

//---------------------------- Shadows ----------------------------
// https://iquilezles.org/articles/rmshadows
fn softShadow(pos: vec3f, rayDir: vec3f, start: f32, end: f32, k: f32) -> f32 {
  var res = 1.0;
  var depth = start;
  for (var counter = 0; counter < 84; counter++) {
    let dist = getSDF(pos + rayDir * depth);
    if (abs(dist) < EPSILON) { return 0.0; }
    if (depth > end) { break; }
    res = min(res, k * dist / depth);
    depth += 0.5 * dist;
    if (!insideAABB(pos + depth * rayDir, vec3f(-1.1), vec3f(1.1))) { return res; }
  }
  return res;
}

//---------------------------- Lighting ----------------------------
// https://iquilezles.org/articles/palettes/
fn getColour(t: f32) -> vec3f {
  let a = vec3f(0.65);
  let b = 1.0 - a;
  let c = vec3f(1.0, 1.0, 1.0);
  let d = vec3f(0.15, 0.5, 0.75);
  return invGamma(a + b * cos(TWO_PI * (c * t + d)));
}
// The original's cubemap lookup texture(iChannel2, dir.zyx), on the Uffizi latlong map, at the mip
// its screen derivatives pick (see sky()).
fn getEnvironment(dir: vec3f, lod: f32) -> vec3f { return 2.0 * invGamma(envSample(dir.zyx, lod)); }
fn shadePoint(p: vec3f, rayDir: vec3f, normal: vec3f, lod: f32) -> vec3f {
  let lightPos = vec3f(-10.0, 5.0, 5.0);
  let lightDir = normalize(lightPos - p);
  let shadow = softShadow(p + normal * EPSILON * 2.0, lightDir, MIN_DIST, MAX_DIST, SHADOW_SHARPNESS);
  let align = dot(rayDir, normal);
  let noise = gradientNoise(align + 4.0 * p);
  return max(0.15, shadow) * mix(vec3f(1.022, 0.782, 0.344), getColour(noise), smoothstep(-1.0, 0.75, align))
    * getEnvironment(reflect(rayDir, normal), lod);
}
fn getBackground(uv: vec2f) -> vec3f {
  return mix(vec3f(0.25, 0.275, 0.3), vec3f(0.75, 0.65, 0.6), smoothstep(-0.5, 1.5, uv.y));
}

//-------------------------- Tonemap and render -------------------------
// https://knarkowicz.wordpress.com/2016/01/06/aces-filmic-tone-mapping-curve/
fn ACESFilm(x: vec3f) -> vec3f {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), vec3f(0.0), vec3f(1.0));
}

// The field never hits: the camera is inside the bounds and the whole frame goes through sky().
// The viewer's camera replaces the original's (Buffer A, orbiting the origin with the mouse).
fn sdf(p: vec3f, time: f32) -> f32 { return 1e4; }
fn sky(rd: vec3f, time: f32, uv: vec2f) -> vec3f {
  let cameraPos = cameraEye();
  let rayDir = normalize(rd);
  var col = getBackground(uv);
  let intersections = intersectAABB(cameraPos, rayDir, vec3f(-1.0), vec3f(1.0));
  if (intersections.x < intersections.y) {
    let t = distanceToScene(cameraPos, rayDir, intersections.x, MAX_DIST);
    if (t < MAX_DIST) {
      let p = cameraPos + rayDir * t;
      // The normal, and again one pixel footprint away: how far the mirrored direction turns across
      // a pixel, i.e. the mip texture() picks from its screen derivatives on Shadertoy (cube faces of
      // 512 texels; the latlong map's texels are twice as wide).
      let pixA = 2.0 * tan(radians(30.0)) / RES_Y;
      var normal = vec3f(0.0);
      var tangent = vec3f(0.0);
      var turn = 0.0;
      for (var j = 0; j < 2; j++) {
        let nn = getNormal(p + select(0.0, t * pixA, j == 1) * tangent);
        if (j == 0) {
          normal = nn;
          tangent = normalize(cross(normal, select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(normal.y) < 0.9)));
        } else {
          turn = length(nn - normal);
        }
      }
      let lod = max(log2(max((2.0 * turn + pixA) / (1.5708 / 512.0), 1.0)) - 1.0, 0.0);
      col = mix(shadePoint(p, rayDir, normal, lod), col, smoothstep(1.5, 10.0, t));
    }
  }
  col = gamma(ACESFilm(col));
  // display values: undo the engine's sRGB encoding (render.tonemap = "none")
  return select(pow((col + 0.055) / 1.055, vec3f(2.4)), col / 12.92, col <= vec3f(0.04045));
}
fn shade(p: vec3f, n: vec3f, rd: vec3f, t: f32, time: f32, uv: vec2f) -> vec3f { return sky(rd, time, uv); }
`;

new ImplicitSurface({
  simulation: attractor,
  sdf: image,
  bounds: { min: [-50, -50, -50], max: [50, 50, 50] },
  maxSteps: 4,
  material: new StandardSurface(),
});
new DomeLight({ texture: "./examples/environments/uffizi-gallery.hdr" });

// The original's start view: spherical angles (-0.8, 1.25) (the first, wrapped by its mod), 2 units away.
const yaw = -0.8 + (2 * Math.PI - 0.01);
const pitch = 1.25;
const eye = [-Math.cos(yaw) * Math.sin(pitch), Math.cos(pitch), -Math.sin(yaw) * Math.sin(pitch)].map(c => 2 * c);
setCamera({ eye, target: [0, 0, 0], fov: 60, projection: "perspective" });

render.backend = "raster";
render.resolution = mobile ? 256 : RES.join("x");
render.environment = true;
render.tonemap = "none";
await setTime(STILL * TC);
await render(1);
// await save("p44-volume-attractor.png");
// await video("p44-volume-attractor.mp4", { start: 0, end: 4 * TC, fps: 30 });

// Interactif : le volume se remplit tranche par tranche comme sur Shadertoy, puis la caméra du
// viewer tourne autour de l'attracteur.
onFrame(async ({ elapsed }) => { await setTime(elapsed * TC); });
