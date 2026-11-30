// Priorité 36 : hypothèse éditable depuis le rendu public Fabric022 d'ambientCG.
material_tissu_sphere = new StandardSurface();
material_tissu_sphere.base_color = [0.015, 0.08, 0.16];
material_tissu_sphere.specular_roughness = 0.85;
material_tissu_sphere.metalness = 0;
object_tissu_sphere = new Sphere();
object_tissu_sphere.translate = [0, 0, 0];
object_tissu_sphere.rotate = [0, 0, 0];
object_tissu_sphere.scale = [1.8, 1.8, 1.8];
object_tissu_sphere.material = material_tissu_sphere;
light = new PointLight({ translate: [-2, 4, 3], color: [1, 1, 1], intensity: 30, radius: 0.4 });
setCamera({ eye: [0, 0, 4], target: [0, 0, 0], fov: 42, projection: "perspective" });
render.backend = "raster";
render.resolution = 256;
await render();
await save("p36-reconstruction.png");
