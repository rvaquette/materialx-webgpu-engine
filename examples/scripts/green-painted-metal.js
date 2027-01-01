// Metal peint vert ONELVXE : textures locales non redistribuables.
// Voir scenes/disney-studio/README.md pour relier GreenPaintedMetal.

render.backend = "pathtracing";
await scene("./scenes/disney-studio/studio.usda");
const mobile = capabilities()?.mobile === true;
const shellPath = "/World/Geometry/SolidModel";
check(objects().includes(shellPath), "Disney Studio : SolidModel disponible");

// Choisir "1k", "2k" ou "4k" selon la memoire GPU disponible.
const textureQuality = mobile ? "2k" : "4k";
const textureRoot = "./.cache/local-textures/GreenPaintedMetal/" + textureQuality + "/GreenPaintedMetal_";
for (const suffix of ["DIF", "AO", "MTL", "RGH", "NRM", "DSP"]) {
  const response = await fetch(textureRoot + suffix + ".png", { method: "HEAD" });
  check(response.ok && (response.headers.get("content-type") || "").startsWith("image/"),
    "Texture locale disponible : " + textureQuality + "/" + suffix);
}

const albedoMap = new Image("color3");
albedoMap.file = textureRoot + "DIF.png";
albedoMap.colorspace = "srgb_texture";
const aoMap = new Image("float");
aoMap.file = textureRoot + "AO.png";
aoMap.colorspace = "data";
const metallicMap = new Image("float");
metallicMap.file = textureRoot + "MTL.png";
metallicMap.colorspace = "data";
const roughnessMap = new Image("float");
roughnessMap.file = textureRoot + "RGH.png";
roughnessMap.colorspace = "data";
const normalImage = new Image("vector3");
normalImage.file = textureRoot + "NRM.png";
normalImage.colorspace = "data";
const normalMap = new Normalmap();
normalMap.in = normalImage.out;
normalMap.scale = 0.136;
const heightMap = new Image("float");
heightMap.file = textureRoot + "DSP.png";
heightMap.colorspace = "data";
const surfaceBump = new Bump();
surfaceBump.height = heightMap.out;
surfaceBump.scale = 0.0136;
surfaceBump.normal = normalMap.out;

const greenPaintedMetal = new StandardSurface();
greenPaintedMetal.base = 1;
// Les UV du modele remplacent la projection objet du shader Blender.
greenPaintedMetal.base_color = albedoMap.out * aoMap.out * 0.875;
greenPaintedMetal.metalness = metallicMap.out;
greenPaintedMetal.specular_roughness = roughnessMap.out;
greenPaintedMetal.normal = surfaceBump.out;
const surfaceDisplacement = new Displacement("ND_displacement_float");
surfaceDisplacement.displacement = heightMap.out * 0.01;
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
