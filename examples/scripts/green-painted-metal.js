// Metal peint vert ONELVXE : textures locales non redistribuables.
// Voir scenes/disney-studio/README.md pour relier les textures ONELVXE.

render.backend = "pathtracing";
await scene("./scenes/disney-studio/studio.usda");
const mobile = capabilities()?.mobile === true;
const shellPath = "/World/Geometry/SolidModel";
check(objects().includes(shellPath), "Disney Studio : SolidModel disponible");

// Choisir "1k", "2k" ou "4k" selon la memoire GPU disponible.
const textureQuality = mobile ? "2k" : "4k";
const textureLibrary = await loadScriptModule("./script-modules/onelvxe-textures.js");
const maps = await textureLibrary.loadOnelvxeTextures(
  "./.cache/local-textures/ONELVXE/Metal/GreenPaintedMetal", "GreenPaintedMetal", textureQuality);
const normalMap = new Normalmap();
normalMap.in = maps.normal.out;
normalMap.scale = 0.136;
const surfaceBump = new Bump();
surfaceBump.height = maps.height.out;
surfaceBump.scale = 0.0136;
surfaceBump.normal = normalMap.out;

const greenPaintedMetal = new StandardSurface();
greenPaintedMetal.base = 1;
// Les UV du modele remplacent la projection objet du shader Blender.
greenPaintedMetal.base_color = maps.albedo.out * maps.ao.out * 0.875;
greenPaintedMetal.metalness = maps.metallic.out;
greenPaintedMetal.specular_roughness = maps.roughness.out;
greenPaintedMetal.normal = surfaceBump.out;
const surfaceDisplacement = new Displacement("ND_displacement_float");
surfaceDisplacement.displacement = maps.height.out * 0.01;
const paintedMaterial = new Surfacematerial();
paintedMaterial.surfaceshader = greenPaintedMetal.out;
paintedMaterial.displacementshader = surfaceDisplacement.out;
await assign(shellPath, paintedMaterial);

const studioFloor = new StandardSurface();
studioFloor.base_color = [0.68, 0.68, 0.68];
studioFloor.specular_roughness = 0.7;
await assign("/World/Geometry/Studio_L", studioFloor);

render.resolution = mobile ? 256 : 1024;
render.depth = 12;
render.environment = false;
render.tonemap = "acesFilmic";
render.exposure = 0;
render.denoise = true;
render.stopOnConvergence = false;
render.timeBudget = 0;
await render(mobile ? 32 : 128);
log("Textures", textureQuality, "- limite GPU", capabilities().maxTextureSize,
  "px ; limite courante", stats().gpuMemory.textureLimit, "px");

// await save("green-painted-metal.png");
// await save("green-painted-metal.mtlx", paintedMaterial);
