// Mer de nuages : des sommets enneigés émergent d'une mer de nuages au lever du soleil.
// Scène originale : massifs en bruit multifractal « ridged » (ImplicitSurface sphere-tracé sur
// GPU), couche de stratus volumétrique native (Clouds, diffusion multiple en path tracing) qui
// dérive et se transforme avec le temps, soleil rasant à contre-jour et survol lent.
// npm run script -- examples/scripts/mer-de-nuages.js --out docs/images/mer-de-nuages

const FPS = 24;
const START = 0;
const END = 10;
const STILL = 5;
const mobile = capabilities()?.mobile === true;

// Low morning sun raking the peaks from the side, 14 degrees above the horizon.
const elevation = 14 * Math.PI / 180;
const azimuth = 115 * Math.PI / 180;
const sunDir = [Math.cos(elevation) * Math.sin(azimuth), Math.sin(elevation), Math.cos(elevation) * Math.cos(azimuth)];

const mountainsWgsl = /* wgsl */ `
const ROT = mat2x2f(0.8, 0.6, -0.6, 0.8);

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
  let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return -1.0 + 2.0 * mix(mix(hash2(i), hash2(i + vec2i(1, 0)), u.x),
    mix(hash2(i + vec2i(0, 1)), hash2(i + vec2i(1, 1)), u.x), u.y);
}
// Ridged multifractal: sharp crests, each octave weighted by the previous ridge.
fn ridged(p: vec2f) -> f32 {
  var x = p;
  var amplitude = 0.55;
  var weight = 1.0;
  var height = 0.0;
  for (var i = 0; i < 7; i++) {
    let ridge = 1.0 - abs(noise(x));
    let crest = ridge * ridge * weight;
    height += amplitude * crest;
    weight = clamp(crest * 1.8, 0.0, 1.0);
    amplitude *= 0.5;
    x = ROT * x * 2.07 + vec2f(5.3, -11.9);
  }
  return height;
}
// Three massifs rising from the valley floor.
fn massif(p: vec2f) -> f32 {
  let a = p - vec2f(3.0, -6.0);
  let b = p - vec2f(-6.5, -2.0);
  let c = p - vec2f(8.0, 4.5);
  return exp(-dot(a, a) / 30.0) + 0.75 * exp(-dot(b, b) / 22.0) + 0.6 * exp(-dot(c, c) / 18.0);
}
fn height(p: vec2f) -> f32 {
  return -0.6 + 1.2 * ridged(p * 0.11) + 9.5 * massif(p) * (0.35 + ridged(p * 0.16 + vec2f(2.0, 7.0)));
}

// Cheap upper bound of height(): each ridged() stays below 0.55 * 2 = 1.1. Above it the
// terrain noise is skipped, which keeps sun shadow rays crossing the cloud layer cheap.
fn sdf(p: vec3f, time: f32) -> f32 {
  let ceiling = -0.6 + 1.2 * 1.1 + 9.5 * massif(p.xz) * (0.35 + 1.1);
  // The margin keeps the bound far from 0, so the march never stops on the ceiling itself.
  if (p.y > ceiling + 0.5) { return (p.y - ceiling) * 0.4; }
  return (p.y - height(p.xz)) * 0.4;
}

// rgb = albedo, a = specular roughness (snow, rock, scree).
fn attributes(p: vec3f, time: f32) -> vec4f {
  let e = 0.05;
  let slope = length(vec2f(height(p.xz + vec2f(e, 0.0)) - height(p.xz - vec2f(e, 0.0)),
    height(p.xz + vec2f(0.0, e)) - height(p.xz - vec2f(0.0, e)))) / (2.0 * e);
  let strata = 0.5 + 0.5 * noise(vec2f(p.y * 3.0, p.x * 0.4 + p.z * 0.4));
  let rock = mix(vec3f(0.11, 0.10, 0.10), vec3f(0.22, 0.19, 0.16), strata);
  let snowLine = 4.2 + 0.8 * noise(p.xz * 0.7);
  let snow = smoothstep(snowLine - 0.3, snowLine + 0.3, p.y) * (1.0 - smoothstep(1.1, 1.7, slope));
  return vec4f(mix(rock, vec3f(0.86, 0.88, 0.92), snow), mix(0.8, 0.45, snow));
}
`;

const attributes = new Geompropvalue("vector4");
attributes.geomprop = "sdf";
const albedo = new Convert("ND_convert_vector4_color3");
albedo.in = attributes.out;
const channels = new Separate4("ND_separate4_vector4");
channels.in = attributes.out;
const rock = new StandardSurface();
rock.base_color = albedo.out;
rock.specular = 0.3;
rock.specular_roughness = channels.outw;

new ImplicitSurface({
  sdf: mountainsWgsl,
  bounds: { min: [-22, -0.8, -22], max: [22, 11, 22] },
  maxSteps: 300,
  precision: 0.0006,
  material: rock,
});

// A single sea of stratus wrapping the flanks: one wide Clouds disc covers the whole valley
// (one volume domain instead of overlapping tiles). Low coverage thresholds keep the layer dense.
const cloudBase = 0.9;
const clouds = new Clouds();
clouds.profile = 1;
clouds.coverage = 0.46;
clouds.density = 2.1;
clouds.scale = 0.55;
clouds.speed = 0.05;
clouds.wind = [0.8, 0, -0.35];
clouds.color = [1, 0.97, 0.94];
clouds.anisotropy = 0.6;
clouds.center = [1.5, 0, 1.5];
clouds.radius = 26;
clouds.baseHeight = cloudBase;
new Volume({ width: 52, height: 1.8, length: 52, translate: [1.5, cloudBase + 0.9, 1.5], material: clouds });

const sky = new EnvironmentShader();
sky.model = "sky";
sky.zenithColor = [0.1, 0.2, 0.42];
sky.horizonColor = [1, 0.66, 0.42];
sky.groundColor = [0.35, 0.3, 0.32];
sky.sunColor = [1, 0.7, 0.45];
sky.sunDirection = sunDir;
sky.sunIntensity = 6;
sky.sunAngularDiameter = 1.2;
await environment(sky.out);

new DistantLight({
  rotate: [-elevation * 180 / Math.PI, azimuth * 180 / Math.PI, 0],
  color: [1, 0.72, 0.5],
  intensity: 5,
});

// A slow glide over the cloud tops, towards the main massif.
const cameraAt = t => {
  const s = t / END;
  return {
    eye: [-15 + 7 * s, 7.2 - 0.5 * s, 16 - 8 * s],
    target: [3 - 1.5 * s, 3.4, -6 + s],
    fov: 42,
    projection: "perspective",
  };
};
for (let frame = START * FPS; frame <= END * FPS; frame += 6) {
  setCamera(cameraAt(frame / FPS));
  await addCameraKeyframe(frame);
}

render.resolution = mobile ? 256 : "1280x720";
render.environment = true;
render.tonemap = "acesFilmic";
await setTime(STILL * FPS);
await setCameraTime(STILL * FPS);

render.backend = "raster";
await render(1);
// await save("mer-de-nuages-raster.png");
// await video("mer-de-nuages-raster.mp4", { start: START * FPS, end: END * FPS, fps: FPS });

render.backend = "pathtracing";
render.depth = 5;
await render(mobile ? 16 : 32);
// await capture("mer-de-nuages-pathtracing.png", { samples: 32, denoise: true });
