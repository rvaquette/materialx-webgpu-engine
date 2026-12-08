// Priorité 20 : gerbe d'étincelles avec traînées.
// npm run script -- examples/scripts/p20-sparks.js --out docs/images/p20
emitter = new StandardSurface();
emitter.base = 0;
emitter.specular = 0;
emitter.emission = 4;
emitter.emission_color = [1, 0.35, 0.04];

sky = new EnvironmentShader();
sky.model = "gradient";
sky.zenithColor = [0.01, 0.015, 0.025];
sky.horizonColor = [0.008, 0.01, 0.018];
sky.groundColor = [0.004, 0.004, 0.006];

groundMaterial = new StandardSurface();
groundMaterial.base_color = [0.035, 0.025, 0.02];
ground = new Plane({ width: 6, length: 6, material: groundMaterial });

streak = new Cylinder({ radius: 0.5, height: 1, axis: "Y", resolution: 6, material: emitter });
sparks = new ParticleSystem({ prototype: streak, preset: "sparks", count: 96, rate: 48, seed: 42, duration: 48 });
sparks.ground = 0.02;

await environment(sky.out);
render.resolution = 256;
render.backend = "raster";
setCamera({ eye: [3.5, 2.8, 6], target: [0, 1.4, 0], fov: 38 });
await render(1);
check(stats()?.drawnBy === "raster", "étincelles : rendu raster");
await setTime(30);
// await save("p20-sparks.png");
// await video("p20-sparks-raster.mp4", { start: 0, end: 48, fps: 4 });

render.resolution = 128;
render.backend = "pathtracing";
render.depth = 3;
await render(1);
check(stats()?.drawnBy === "pathtracing", "étincelles : rendu path tracing");
// await video("p20-sparks-pathtracing.mp4", { start: 0, end: 48, fps: 4, samples: 4, shutter: [-1, 1], steps: 2 });
