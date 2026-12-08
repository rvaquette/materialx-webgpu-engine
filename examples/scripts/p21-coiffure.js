// Priorité 21 : mèches longues peignées et ondulées, avec graine stable.
// npm run script -- examples/scripts/p21-coiffure.js --out renders/p21-coiffure
headMaterial = new StandardSurface();
headMaterial.base_color = [0.64, 0.39, 0.27];

hairMaterial = new StandardSurface();
hairMaterial.base_color = [0.055, 0.018, 0.008];
hairMaterial.specular_roughness = 0.24;

floorMaterial = new StandardSurface();
floorMaterial.base_color = [0.17, 0.18, 0.2];

head = new Sphere({ radius: 0.72, resolution: 32, material: headMaterial });
head.translate = [0, 0.95, 0];
style = new HairSystem({
  emitter: head,
  density: 720,
  length: 0.38,
  thickness: 0.004,
  seed: 21022,
  orientation: [0, 0.15, 0],
  comb: [0.9, 0.2, -0.15],
  curvature: 0.9,
  waviness: 0.12,
  clumping: 0.62,
  segments: 7,
  material: hairMaterial,
});

new Plane({ width: 5, length: 5, material: floorMaterial });
new PointLight({ translate: [-2.5, 4, 3], radius: 0.35, intensity: 80, color: [1, 0.78, 0.58] });
new DistantLight({ rotate: [-45, 0, 0], intensity: 1.5, color: [1, 0.93, 0.84] });
sky = new EnvironmentShader();
sky.model = "gradient";
sky.zenithColor = [0.1, 0.13, 0.2];
sky.horizonColor = [0.45, 0.48, 0.52];
await environment(sky.out);

render.resolution = capabilities()?.mobile ? 192 : 512;
setCamera({ eye: [2.4, 2.1, 4.2], target: [0, 1, 0], fov: 40 });
render.backend = "raster";
await render(1);
// await save("p21-coiffure-raster.png");
render.backend = "pathtracing";
render.depth = 8;
await render(capabilities()?.mobile ? 24 : 128);
// await save("p21-coiffure-pathtracing.png");
