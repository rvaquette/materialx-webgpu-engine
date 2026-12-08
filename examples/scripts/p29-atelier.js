// Priorité 29 : rendu interactif progressif en pause, prêt à reprendre ou à relancer.
surface = new StandardSurface();
surface.base_color = [0.08, 0.42, 0.72];
surface.specular_roughness = 0.25;

floor = new StandardSurface();
floor.base_color = [0.18, 0.2, 0.24];

ball = new Sphere({ radius: 0.7, translate: [0, 0.7, 0], material: surface });
new Plane({ width: 5, length: 5, material: floor });
new PointLight({ translate: [-2, 4, 3], radius: 0.4, intensity: 30, color: [1, 0.86, 0.72] });
setCamera({ eye: [3.4, 2.2, 4.5], target: [0, 0.7, 0], fov: 42, near: 0.1, far: 100, projection: "perspective" });

render.backend = "pathtracing";
render.resolution = 256;
await render(16);
render.paused = true;
// await save("p29-atelier.png");
