// Priorité 21 : pelage dans le sous-ensemble importable par le graphe Scène.
// Dans l'éditeur, utiliser « Script → scène » pour afficher et éditer HairSystem.
const coatMaterial = new StandardSurface();
coatMaterial.base_color = [0.42, 0.19, 0.055];
coatMaterial.specular_roughness = 0.72;
const material = new Surfacematerial();
material.surfaceshader = coatMaterial;

const sphereA = new Sphere({ radius: 0.6, resolution: 32 });
sphereA.material = material;
sphereA.translate = [-0.75, 0, 0];
const sphereB = new Sphere({ radius: 0.6, resolution: 32 });
sphereB.material = material;
sphereB.translate = [0.75, 0, 0];
const fur = new HairSystem({
  emitter: sphereA, density: 900, length: 0.075, thickness: 0.005, seed: 21021,
  orientation: [0, 0, 0], comb: [0.1, 0.1, 0], curvature: 0.3,
  waviness: 0.04, clumping: 0.3, segments: 4, material,
});
setCamera({ eye: [3.4, 2.4, 4.6], target: [0, 0, 0], fov: 42 });
render.backend = "pathtracing";
render.resolution = 256;
render.depth = 4;
await render(16);
// await save("p21-fur-graph.png");
