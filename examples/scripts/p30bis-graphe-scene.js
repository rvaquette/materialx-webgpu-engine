// Priorité 30bis : objets et matériaux partagés dans une scène construite par script.
blue = new StandardSurface();
blue.base_color = [0.06, 0.3, 0.72];
blue.specular_roughness = 0.25;
gold = new StandardSurface();
gold.base_color = [0.8, 0.42, 0.08];
gold.metalness = 0.8;
gold.specular_roughness = 0.22;
floorMaterial = new StandardSurface();
floorMaterial.base_color = [0.16, 0.18, 0.22];

ball = new Sphere({ radius: 0.55, translate: [-1, 0.55, 0], material: blue });
box = new Cube({ size: 0.9, translate: [0.15, 0.45, 0], material: blue });
ring = new Torus({ radius: 0.5, minorRadius: 0.16, translate: [1.35, 0.7, 0], rotate: [65, 0, 0], material: gold });
ground = new Plane({ width: 7, length: 5, material: floorMaterial });
light = new PointLight({ translate: [-2, 4, 3], radius: 0.4, intensity: 30, color: [1, 0.86, 0.72] });
setCamera({ eye: [3.7, 2.8, 5.5], target: [0.15, 0.55, 0], fov: 42 });
render.backend = "pathtracing";
render.resolution = 256;
await render(16);
// await save("p30bis-graphe-scene.png");
