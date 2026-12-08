// Priorité 32 : suivre le rendu, l'image et la vidéo dans Tâches.
bleu = new StandardSurface();
bleu.base_color = [0.06, 0.3, 0.68];
bleu.specular_roughness = 0.24;
orange = new StandardSurface();
orange.base_color = [0.9, 0.3, 0.06];
orange.specular_roughness = 0.32;
sol = new StandardSurface();
sol.base_color = [0.16, 0.19, 0.23];
new Sphere({ radius: 0.65, translate: [-0.75, 0.65, 0], material: bleu });
new Cube({ size: 1, translate: [0.75, 0.5, 0], rotate: [0, 25, 0], material: orange });
new Plane({ width: 5, length: 5, material: sol });
new PointLight({ translate: [-2, 4, 3], radius: 0.4, intensity: 30 });
setCamera({ eye: [3.4, 2.4, 5], target: [0, 0.6, 0], fov: 42 });
render.backend = "raster";
render.resolution = 256;
await render();
// await save("p32-suivi-taches.png");
// await video("p32-suivi-taches.mp4", { start: 0, end: 4, fps: 12 });
