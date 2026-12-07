// Hardware GPU smoke scene for the Windows render service.
surface = new StandardSurface();
surface.base_color = [0.08, 0.4, 0.75];
surface.specular_roughness = 0.25;
ball = new Sphere({ material: surface });
render.backend = "raster";
render.resolution = 128;
setCamera({ eye: [3, 2, 4], target: [0, 0, 0] });
await render(1);
