// Enregistrer via Projet, puis ouvrir le .mxproject sur un autre appareil.
texture = new Image();
texture.file = "./scenes/mtlx-library/nodes/image/textures/grid.png";
texture.colorspace = "srgb_texture";
surface = new StandardSurface();
surface.base_color = texture.out;
surface.specular_roughness = 0.35;
sol = new StandardSurface();
sol.base_color = [0.12, 0.16, 0.22];
new Sphere({ radius: 0.75, translate: [0, 0.75, 0], material: surface });
new Plane({ width: 5, length: 5, material: sol });
new PointLight({ translate: [-2, 4, 3], radius: 0.4, intensity: 30 });
setCamera({ eye: [3.2, 2.2, 4.5], target: [0, 0.65, 0], fov: 40 });
render.backend = "raster";
render.resolution = 256;
await render();
// await save("p33-projet-portable.png");
