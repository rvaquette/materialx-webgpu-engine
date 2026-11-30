// P32: recorded vision proposal, then pixel-only local refinement, not ground truth.
material_sphere_cyan = new StandardSurface();
material_sphere_cyan.base_color = [0.16, 0.42, 0.72];
material_sphere_cyan.specular_roughness = 0.23;
material_sphere_cyan.metalness = 0.4;
expose(material_sphere_cyan, "base_color", "Sphere - couleur");
expose(material_sphere_cyan, "specular_roughness", "Sphere - rugosite");
sphere = new Sphere();
sphere.translate = [-0.4278, 0.38, -0.2368];
sphere.scale = [0.6688, 0.6688, 0.6688];
sphere.material = material_sphere_cyan;

material_cube = new StandardSurface();
material_cube.base_color = [1, 0.33, 0.01];
material_cube.specular_roughness = 0.3;
material_cube.metalness = 0;
expose(material_cube, "base_color", "Cube - couleur");
expose(material_cube, "specular_roughness", "Cube - rugosite");
cube = new Cube();
cube.translate = [0.35, 0.29, 0.27];
cube.rotate = [0, -9, 0];
cube.scale = [0.58, 0.58, 0.57];
cube.material = material_cube;

material_sol = new StandardSurface();
material_sol.base_color = [0.28, 0.33, 0.4];
material_sol.specular_roughness = 1;
material_sol.metalness = 0.2;
sol = new Plane();
sol.translate = [0.05, 0, 0];
sol.rotate = [0, -35, 0];
sol.scale = [2.77, 1, 2.77];
sol.material = material_sol;

light = new PointLight({ translate: [-2.1, 2.8, 3.2], color: [1, 0.98, 0.94], intensity: 26, radius: 0.4 });
setCamera({ eye: [0, 5.052, 15.29], target: [0, 0.332, 0], fov: 10, projection: "perspective" });
render.backend = "raster";
render.resolution = 256;
await render();
await save("p36-reconstruction-editable.png");
