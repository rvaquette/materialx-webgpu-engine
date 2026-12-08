// Priorité 31 : image, scène et vidéo d'une caméra animée.
surface = new StandardSurface();
surface.base_color = [0.08, 0.34, 0.75];
surface.specular_roughness = 0.25;
floor = new StandardSurface();
floor.base_color = [0.18, 0.2, 0.24];
new Sphere({ radius: 0.7, translate: [0, 0.7, 0], material: surface });
new Cube({ size: 0.65, translate: [1.1, 0.325, 0], material: surface });
new Plane({ width: 5, length: 5, material: floor });
new PointLight({ translate: [-2, 4, 3], radius: 0.4, intensity: 30 });

setCamera({ eye: [3.4, 2.2, 4.5], target: [0.3, 0.6, 0], fov: 42 });
await addCameraKeyframe(0);
setCamera({ eye: [-4, 2, 3], target: [0.3, 0.6, 0], fov: 42 });
await addCameraKeyframe(12);
await setCameraTime(0);

render.backend = "raster";
render.resolution = 256;
render.quality = "interactive";
await render();
// await save("p31-rendu-export.png");
// await save("p31-scene.usda");
// await video("p31-rendu-export.mp4", { start: 0, end: 12, fps: 12 });
