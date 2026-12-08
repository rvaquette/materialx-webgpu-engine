// Priorité 30 : matériau réglable depuis la vue Paramètres de l'éditeur tactile.
surface = new StandardSurface();
surface.base_color = [0.08, 0.4, 0.75];
surface.specular_roughness = 0.28;
expose(surface, "base_color", "Couleur de la sphère");
expose(surface, "specular_roughness", "Rugosité");

floor = new StandardSurface();
floor.base_color = [0.16, 0.18, 0.22];
new Sphere({ radius: 0.7, translate: [0, 0.7, 0], material: surface });
new Plane({ width: 5, length: 5, material: floor });
new PointLight({ translate: [-2, 4, 3], radius: 0.4, intensity: 30, color: [1, 0.86, 0.72] });
setCamera({ eye: [3.4, 2.2, 4.5], target: [0, 0.7, 0], fov: 42, near: 0.1, far: 100, projection: "perspective" });
render.backend = "pathtracing";
render.resolution = 256;
await render(16);
// await save("p30-atelier-tactile.png");
