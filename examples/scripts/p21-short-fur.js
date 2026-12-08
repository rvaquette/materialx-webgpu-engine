// Priorité 21 : pelage court déterministe en un seul maillage compact.
// npm run script -- examples/scripts/p21-short-fur.js --out renders/p21-fur
furColor = new StandardSurface();
furColor.base_color = [0.42, 0.19, 0.055];
furColor.specular_roughness = 0.72;

skin = new StandardSurface();
skin.base_color = [0.12, 0.075, 0.045];

groundMaterial = new StandardSurface();
groundMaterial.base_color = [0.18, 0.2, 0.22];

animal = new Sphere({ radius: 0.8, resolution: 32, material: skin });
coat = new HairSystem({
  emitter: animal,
  density: 550,
  length: 0.09,
  thickness: 0.006,
  seed: 21021,
  curvature: 0.25,
  waviness: 0.06,
  clumping: 0.32,
  segments: 4,
  material: furColor,
});
coat.comb = [0.08, 0.12, 0];
animal.translate = [0, 0.9, 0];

new Plane({ width: 5, length: 5, material: groundMaterial });
new PointLight({ translate: [-2.5, 4, 3], radius: 0.4, intensity: 95, color: [1, 0.83, 0.67] });
new DistantLight({ rotate: [-45, 0, 0], intensity: 1.5, color: [1, 0.93, 0.84] });
sky = new EnvironmentShader();
sky.model = "gradient";
sky.zenithColor = [0.12, 0.17, 0.25];
sky.horizonColor = [0.5, 0.54, 0.58];
await environment(sky.out);

render.resolution = capabilities()?.mobile ? 192 : 512;
setCamera({ eye: [2.4, 2.2, 4.1], target: [0, 0.9, 0], fov: 42 });
render.backend = "raster";
await render(1);
// await save("p21-short-fur-raster.png");
render.backend = "pathtracing";
render.depth = 7;
await render(capabilities()?.mobile ? 24 : 128);
// await save("p21-short-fur-pathtracing.png");
