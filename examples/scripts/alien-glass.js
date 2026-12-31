// Alien glass : verre laiteux lavande, inclusions indigo et surface polie.
// Scene locale requise : scenes/disney-studio/studio.usda et studio.glb.

render.backend = "pathtracing";
await scene("./scenes/disney-studio/studio.usda");
const mobile = capabilities()?.mobile === true;
const shellPath = "/World/Geometry/SolidModel";
check(objects().includes(shellPath), "Disney Studio : SolidModel disponible");

const glassPosition = new Position("vector3");
glassPosition.space = "object";

const glassWarp = new Fractal3d("vector3");
glassWarp.position = glassPosition.out * 7;
glassWarp.octaves = 3;
glassWarp.amplitude = [0.35, 0.35, 0.35];

const glassClouds = new Fractal3d("float");
glassClouds.position = glassPosition.out * 24 + glassWarp.out * 2;
glassClouds.octaves = 5;

const glassFlecks = new Fractal3d("float");
glassFlecks.position = glassPosition.out * 150 + glassWarp.out * 3;
glassFlecks.octaves = 4;
glassFlecks.lacunarity = 2.1;

// La densite abaisse aussi le seuil dans les amas, au lieu de seulement effacer des taches.
const stainRegionScale = 1.8;
const stainDensityContrast = 1.1;
const stainClusterStrength = 1.35;
const stainGrainStrength = 1.35;
const glassDensityNoise = new Noise3d("float");
glassDensityNoise.position = glassPosition.out * stainRegionScale;

const glassDensity = new Smoothstep("float");
glassDensity.in = glassDensityNoise.out;
glassDensity.low = -0.25;
glassDensity.high = 0.25;

const inclusionMask = new Smoothstep("float");
inclusionMask.in = glassFlecks.out * stainGrainStrength + glassClouds.out * stainClusterStrength
  + (glassDensity.out - 0.5) * stainDensityContrast;
inclusionMask.low = 0.12;
inclusionMask.high = 0.24;

const glassTint = new Mix("color3");
glassTint.bg = [0.24, 0.34, 0.78];
glassTint.fg = [0.035, 0.065, 0.15];
glassTint.mix = inclusionMask.out;

const alienGlass = new StandardSurface();
alienGlass.base = 0.82;
alienGlass.base_color = glassTint.out;
alienGlass.metalness = 0;
alienGlass.specular = 1;
alienGlass.specular_IOR = 1.48;
alienGlass.specular_roughness = 0.075 + inclusionMask.out * 0.055;
alienGlass.transmission = (1 - inclusionMask.out) * 0.28;
alienGlass.transmission_color = [0.4, 0.55, 1];
alienGlass.subsurface = (1 - inclusionMask.out) * 0.12;
alienGlass.subsurface_color = [0.3, 0.43, 0.9];
alienGlass.subsurface_radius = [0.35, 0.55, 1];
alienGlass.subsurface_scale = 0.025;
alienGlass.coat = 0.65;
alienGlass.coat_roughness = 0.035;
alienGlass.thin_walled = false;
await assign(shellPath, alienGlass);
//await assign("/World/Geometry/CoreSolidMaterial", alienGlass);
//await assign("/World/Geometry/SubSurfaceBar", alienGlass);

// Les frontieres irregulieres des cellules dessinent des fissures dans le verre.
const crackCells = new Worleynoise3d("vector2");
crackCells.position = glassPosition.out * 3.5 + glassWarp.out * 0.2;
const crackDistances = new Separate2("ND_separate2_vector2");
crackDistances.in = crackCells.out;
const crackEdge = new Smoothstep("float");
crackEdge.in = crackDistances.outy - crackDistances.outx;
crackEdge.low = 0.0015;
crackEdge.high = 0.012;
const crackMask = 1 - crackEdge.out;
const crackedTint = new Mix("color3");
crackedTint.bg = glassTint.out;
crackedTint.fg = [0.8, 0.88, 1];
crackedTint.mix = crackMask * 0.85;

const crackedGlass = new StandardSurface();
crackedGlass.base = 0.82;
crackedGlass.base_color = crackedTint.out;
crackedGlass.metalness = 0;
crackedGlass.specular = 1;
crackedGlass.specular_IOR = 1.48;
crackedGlass.specular_roughness = 0.075 + inclusionMask.out * 0.055 + crackMask * 0.2;
crackedGlass.transmission = (1 - inclusionMask.out) * 0.28 * (1 - crackMask * 0.7);
crackedGlass.transmission_color = [0.4, 0.55, 1];
crackedGlass.subsurface = (1 - inclusionMask.out) * 0.12;
crackedGlass.subsurface_color = [0.3, 0.43, 0.9];
crackedGlass.subsurface_radius = [0.35, 0.55, 1];
crackedGlass.subsurface_scale = 0.025;
crackedGlass.coat = 0.65 * (1 - crackMask);
crackedGlass.coat_roughness = 0.035;
crackedGlass.thin_walled = false;

// Un profil plus large que le trait colore permet au maillage d'epouser le creux.
const crackReliefEdge = new Smoothstep("float");
crackReliefEdge.in = crackDistances.outy - crackDistances.outx;
crackReliefEdge.low = 0.005;
crackReliefEdge.high = 0.12;
const crackDepthNoise = new Noise3d("float");
crackDepthNoise.position = glassPosition.out * 8;
const crackDepth = Math.min(Math.max(0.65 + crackDepthNoise.out * 0.4, 0.25), 1);
const crackDisplacement = new Displacement("ND_displacement_float");
crackDisplacement.displacement = -(1 - crackReliefEdge.out) * crackDepth * 0.003;
const crackedMaterial = new Surfacematerial();
crackedMaterial.surfaceshader = crackedGlass.out;
crackedMaterial.displacementshader = crackDisplacement.out;

let crackBusy = false;
addButton("Craquelures", async button => {
  if (crackBusy) return;
  crackBusy = true;
  try {
    await assign(shellPath, button.active ? alienGlass : crackedMaterial);
    button.active = !button.active;
  } finally {
    crackBusy = false;
  }
});

const studioPorcelain = new StandardSurface();
studioPorcelain.base_color = [0.68, 0.72, 0.67];
studioPorcelain.specular_roughness = 0.65;
await assign("/World/Geometry/Studio_L", studioPorcelain);

render.resolution = mobile ? 256 : 1024;
render.depth = 12;
render.environment = false;
render.tonemap = "acesFilmic";
render.exposure = 0;
render.denoise = true;
render.stopOnConvergence = false;
render.timeBudget = 0;
await render(mobile ? 32 : 128);

// await save("alien-glass.png");
// await save("alien-glass.mtlx", alienGlass);
