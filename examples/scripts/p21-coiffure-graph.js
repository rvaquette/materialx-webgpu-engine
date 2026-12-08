// Priorité 21 : mèches ondulées dans le sous-ensemble importable par le graphe Scène.
// Dans l'éditeur, utiliser « Script → scène » pour afficher et éditer HairSystem.
const hairSurface = new StandardSurface();
hairSurface.base_color = [0.055, 0.018, 0.008];
hairSurface.specular_roughness = 0.24;
const material = new Surfacematerial();
material.surfaceshader = hairSurface;

const sphereA = new Sphere({ radius: 0.58, resolution: 32 });
sphereA.material = material;
sphereA.translate = [-0.75, 0, 0];
const sphereB = new Sphere({ radius: 0.58, resolution: 32 });
sphereB.material = material;
sphereB.translate = [0.75, 0, 0];
const coiffure = new HairSystem({
  emitter: sphereA, density: 720, length: 0.32, thickness: 0.004, seed: 21022,
  orientation: [0, 0.15, 0], comb: [0.9, 0.2, -0.15], curvature: 0.9,
  waviness: 0.12, clumping: 0.62, segments: 7, material,
});
setCamera({ eye: [3.4, 2.4, 4.6], target: [0, 0, 0], fov: 42 });
render.backend = "pathtracing";
render.resolution = 256;
render.depth = 4;
await render(16);
// await save("p21-coiffure-graph.png");
