// Priorité 35 : état initial fixe, sans analyse de l'image de référence.
surface = new StandardSurface();
surface.base_color = [0.5, 0.5, 0.5];
surface.specular_roughness = 0.5;
sol = new StandardSurface();
sol.base_color = [0.18, 0.2, 0.24];
objet = new Sphere({ radius: 0.7, translate: [0, 0.7, 0], material: surface });
new Plane({ width: 5, length: 5, material: sol });
new PointLight({ translate: [-2, 4, 3], radius: 0.4, intensity: 30 });
setCamera({ eye: [3.4, 2.2, 4.5], target: [0, 0.6, 0], fov: 42 });
render.backend = "raster";
render.resolution = 256;
await render();
// await save("p35-reference-aveugle.png");
