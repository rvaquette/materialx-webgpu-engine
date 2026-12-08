// Priorité 20 : cascade et embruns déterministes.
// npm run script -- examples/scripts/p20-waterfall.js --out docs/images/p20
water = new StandardSurface();
water.base = 0.25;
water.base_color = [0.12, 0.55, 0.8];
water.specular_roughness = 0.08;
water.transmission = 0.65;
water.transmission_color = [0.7, 0.9, 1];
water.emission = 0.15;
water.emission_color = [0.15, 0.5, 0.8];

sky = new EnvironmentShader();
sky.model = "gradient";
sky.zenithColor = [0.04, 0.08, 0.14];
sky.horizonColor = [0.03, 0.05, 0.08];
sky.groundColor = [0.01, 0.015, 0.02];

mistMaterial = new StandardSurface();
mistMaterial.base_color = [0.7, 0.9, 1];
mistMaterial.specular_roughness = 0.35;

groundMaterial = new StandardSurface();
groundMaterial.base_color = [0.08, 0.12, 0.16];
ground = new Plane({ width: 6, length: 5, material: groundMaterial });

drop = new Sphere({ radius: 1, resolution: 6, material: water });
falls = new ParticleSystem({ prototype: drop, preset: "waterfall", count: 96, rate: 48, seed: 20, duration: 48 });
falls.size = 0.08;
falls.ground = 0.05;

sprayDrop = new Sphere({ radius: 1, resolution: 6, material: mistMaterial });
spray = new ParticleSystem({ prototype: sprayDrop, preset: "mist", count: 32, rate: 16, seed: 21, duration: 48 });
spray.ground = 0.05;

await environment(sky.out);
render.resolution = 256;
render.backend = "raster";
setCamera({ eye: [3, 2.8, 5], target: [0, 1, 0], fov: 36 });
await render(1);
check(stats()?.drawnBy === "raster", "cascade : rendu raster");
await setTime(30);
// await save("p20-waterfall.png");
// await video("p20-waterfall-raster.mp4", { start: 0, end: 48, fps: 4 });

render.resolution = 128;
render.backend = "pathtracing";
render.depth = 3;
await render(1);
check(stats()?.drawnBy === "pathtracing", "cascade : rendu path tracing");
// await video("p20-waterfall-pathtracing.mp4", { start: 0, end: 48, fps: 4, samples: 4, shutter: [-1, 1], steps: 2 });
