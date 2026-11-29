// Metaballs, smooth CSG and a Mandelbulb extracted from signed distance fields.
// The bounded marching-tetrahedra mesh is shared by raster and path tracing.
// npm run script -- examples/scripts/sdf-studio.js --out docs/images/sdf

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
  translate: [-1.65, 0.8, 0],
  material: blobMaterial,
  field: {
    type: "metaballs",
    smoothness: 0.28,
    balls: [
      { center: [-0.38, 0, 0], radius: 0.5 },
      { center: [0.38, 0, 0], radius: 0.5 },
      { center: [0, 0.38, 0], radius: 0.42 }
    ]
  }
});

const smoothCut = new Sdf({
  resolution: 64,
  translate: [0, 0.8, 0],
  material: csgMaterial,
  field: {
    type: "smoothDifference",
    smoothness: 0.1,
    a: { type: "sphere", radius: 0.78 },
    b: { type: "sphere", center: [0.5, 0.1, 0], radius: 0.48 }
  }
});

const bulb = new Sdf({
  resolution: 64,
  translate: [1.65, 0.8, 0],
  material: fractalMaterial,
  field: {
    type: "mandelbulb",
    power: 8,
    iterations: 8,
    bailout: 4,
    boundRadius: 1.15
  }
});

new Plane({ width: 7, length: 5, translate: [0, -0.02, 0], material: floorMaterial });
new DistantLight({ rotate: [-42, -28, 0], intensity: 3 });
await environment(sky.out);

render.resolution = 256;
render.environment = true;
setCamera({ eye: [4.1, 3.2, 6.5], target: [0, 0.8, 0], fov: 40 });

render.backend = "raster";
await render(1);
await save("sdf-studio-raster.png");

render.backend = "pathtracing";
render.depth = 6;
await render(128);
await save("sdf-studio-pathtracing.png");
