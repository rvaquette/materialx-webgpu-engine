// User-defined SDF shapes and operations extracted to meshes.
// The bounded marching-tetrahedra mesh is shared by raster and path tracing.
// npm run script -- examples/scripts/sdf-studio.js --out docs/images/sdf

const sphere = (center, radius) => point =>
  Math.hypot(point[0] - center[0], point[1] - center[1], point[2] - center[2]) - radius;

const smoothMin = (a, b, k) => point => {
  const da = a(point), db = b(point);
  const h = Math.max(0, Math.min(1, 0.5 + 0.5 * (db - da) / k));
  return db * (1 - h) + da * h - k * h * (1 - h);
};

const smoothMax = (a, b, k) => point => -smoothMin(p => -a(p), p => -b(p), k)(point);
const smoothDifference = (a, b, k) => smoothMax(a, p => -b(p), k);

const mandelbulb = (power, iterations, bailout) => point => {
  let z = [point[0], point[1], point[2]];
  let derivative = 1;
  let radius = 0;
  for (let i = 0; i < iterations; i++) {
    radius = Math.hypot(z[0], z[1], z[2]);
    if (radius > bailout) break;
    if (radius < 1e-8) return -1e-4;
    const safeRadius = Math.max(radius, 1e-8);
    const theta = Math.acos(Math.max(-1, Math.min(1, z[1] / safeRadius))) * power;
    const phi = Math.atan2(z[2], z[0]) * power;
    derivative = Math.pow(safeRadius, power - 1) * power * derivative + 1;
    const magnitude = Math.pow(safeRadius, power);
    z = [
      magnitude * Math.sin(theta) * Math.cos(phi) + point[0],
      magnitude * Math.cos(theta) + point[1],
      magnitude * Math.sin(theta) * Math.sin(phi) + point[2]
    ];
  }
  return 0.5 * Math.log(Math.max(radius, 1e-8)) * radius / derivative;
};

const sky = new EnvironmentShader();
sky.model = "studio";
sky.sunIntensity = 2.2;
sky.horizonColor = [0.62, 0.72, 0.84];
sky.groundColor = [0.14, 0.17, 0.22];

const blobMaterial = new StandardSurface();
blobMaterial.base_color = [0.12, 0.48, 0.8];
blobMaterial.specular_roughness = 0.38;

const csgMaterial = new StandardSurface();
csgMaterial.base_color = [0.85, 0.34, 0.12];
csgMaterial.specular_roughness = 0.42;

const fractalMaterial = new StandardSurface();
fractalMaterial.base_color = [0.72, 0.48, 0.12];
fractalMaterial.metalness = 0.35;
fractalMaterial.specular_roughness = 0.3;

const floorMaterial = new StandardSurface();
floorMaterial.base_color = [0.36, 0.4, 0.46];
floorMaterial.specular = 0;

const blobs = new Sdf({
  resolution: 40,
  translate: [-1.85, 0.8, 0],
  material: blobMaterial,
  field: smoothMin(
    smoothMin(sphere([-0.38, 0, 0], 0.5), sphere([0.38, 0, 0], 0.5), 0.28),
    sphere([0, 0.38, 0], 0.42),
    0.28
  ),
  bounds: { min: [-1.05, -0.75, -0.75], max: [1.05, 0.95, 0.75] }
});

const smoothCut = new Sdf({
  resolution: 64,
  translate: [0, 0.8, 0],
  material: csgMaterial,
  field: smoothDifference(sphere([0, 0, 0], 0.78), sphere([0.5, 0.1, 0], 0.48), 0.1),
  bounds: { min: [-0.85, -0.85, -0.85], max: [0.85, 0.85, 0.85] }
});

const bulb = new Sdf({
  resolution: 64,
  translate: [2, 0.8, 0],
  material: fractalMaterial,
  field: mandelbulb(8, 8, 4),
  bounds: { min: [-1.15, -1.15, -1.15], max: [1.15, 1.15, 1.15] }
});

new Plane({ width: 8, length: 5, translate: [0, -0.02, 0], material: floorMaterial });
new DistantLight({ rotate: [-42, -28, 0], intensity: 3 });
await environment(sky.out);

render.resolution = 256;
render.environment = true;
setCamera({ eye: [4.5, 3.4, 7.3], target: [0, 0.8, 0], fov: 42 });

render.backend = "raster";
await render(1);
// await save("sdf-studio-raster.png");

render.backend = "pathtracing";
render.depth = 6;
await render(128);
// await save("sdf-studio-pathtracing.png");
