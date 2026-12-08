// Screen-space cel shading and color-contrast outlines on both render backends.
// npm run script -- examples/scripts/npr-toon.js --out docs/images/npr

const sky = new EnvironmentShader();
sky.model = "studio";
sky.sunIntensity = 2.5;
sky.horizonColor = [0.65, 0.72, 0.82];
sky.groundColor = [0.16, 0.18, 0.22];

const red = new StandardSurface();
red.base_color = [0.8, 0.12, 0.08];
red.specular_roughness = 0.55;

const blue = new StandardSurface();
blue.base_color = [0.08, 0.28, 0.8];
blue.specular_roughness = 0.4;

const gold = new StandardSurface();
gold.base_color = [0.85, 0.55, 0.12];
gold.specular_roughness = 0.35;

const floor = new StandardSurface();
floor.base_color = [0.42, 0.44, 0.48];
floor.specular = 0;

new Sphere({ radius: 0.8, translate: [-1.25, 0.8, 0], material: red });
new Cube({ size: 1.25, translate: [0.15, 0.65, 0], rotate: [0, 25, 0], material: blue });
new Torus({ radius: 0.48, minorRadius: 0.16, translate: [1.55, 0.75, 0], rotate: [70, 0, 0], material: gold });
new Plane({ width: 7, length: 5, translate: [0, -0.02, 0], material: floor });
new DistantLight({ rotate: [-42, -28, 0], intensity: 3 });
await environment(sky.out);

const image = new ImageShader();
image.toon = true;
image.toonLevels = 4;
image.outlineStrength = 0.8;
image.outlineThreshold = 0.2;
await postprocess(image.out);

render.resolution = 256;
render.environment = true;
setCamera({ eye: [3.8, 2.8, 5.2], target: [0, 0.65, 0], fov: 40 });

render.backend = "raster";
await render(1);
// await save("npr-toon-raster.png");

render.backend = "pathtracing";
render.depth = 5;
await render(256);
// await save("npr-toon-pathtracing.png");
