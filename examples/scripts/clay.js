// Argile terre cuite mate, avec un leger relief faconne.
// Scene locale requise : scenes/disney-studio/studio.usda et studio.glb.

render.backend = "pathtracing";
await scene("./scenes/disney-studio/studio.usda");
const mobile = capabilities()?.mobile === true;
const shellPath = "/World/Geometry/SolidModel";
check(objects().includes(shellPath), "Disney Studio : SolidModel disponible");

const clayUv = new Texcoord("vector2");
const fineGrain = new Noise2d("float");
fineGrain.texcoord = clayUv.out * 260;
const softGrain = new Noise2d("float");
softGrain.texcoord = clayUv.out * 110;
const clayBump = new Bump();
clayBump.height = fineGrain.out * 0.7 + softGrain.out * 0.3;
clayBump.scale = 0.012;

const clay = new StandardSurface();
clay.base = 1;
clay.base_color = [0.48, 0.16, 0.075];
clay.metalness = 0;
clay.specular = 0.65;
clay.specular_IOR = 1.45;
clay.specular_roughness = 0.42;
clay.normal = clayBump.out;

const clayPosition = new Position("vector3");
clayPosition.space = "object";
const clayUnevenness = new Noise3d("float");
clayUnevenness.position = clayPosition.out * 12;
const clayRelief = new Displacement("ND_displacement_float");
clayRelief.displacement = clayUnevenness.out * 0.0025;
const clayMaterial = new Surfacematerial();
clayMaterial.surfaceshader = clay.out;
clayMaterial.displacementshader = clayRelief.out;
await assign(shellPath, clayMaterial);

// L'inscription est projetee sur la face avant et deplace le maillage vers l'interieur.
const stampSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="256" viewBox="0 0 1024 256">'
  + '<rect width="1024" height="256" fill="black"/>'
  + '<text x="35" y="185" fill="white" font-family="Arial,sans-serif" font-size="154" font-weight="700">'
  + '&#9825; MaterialX</text></svg>';
const stampPosition = new Position("vector3");
stampPosition.space = "world";
const stampAxes = new Separate3("ND_separate3_vector3");
stampAxes.in = stampPosition.out;
const stampCoord = new Combine2("ND_combine2_vector2");
stampCoord.in1 = (stampAxes.outx + 0.88) / 1.6;
stampCoord.in2 = (stampAxes.outy - 0.8) / 0.4;
const stampImage = new Image("float");
stampImage.file = "data:image/svg+xml;base64," + btoa(stampSvg);
stampImage.texcoord = stampCoord.out;
stampImage.uaddressmode = "clamp";
stampImage.vaddressmode = "clamp";
const stampFront = new Smoothstep("float");
stampFront.in = stampAxes.outz;
stampFront.low = 0.2;
stampFront.high = 0.35;
const stampMask = stampImage.out * stampFront.out;
const stampedColor = new Mix("color3");
stampedColor.bg = [0.48, 0.16, 0.075];
stampedColor.fg = [0.25, 0.075, 0.035];
stampedColor.mix = stampMask * 0.7;

const stampedClay = new StandardSurface();
stampedClay.base = 1;
stampedClay.base_color = stampedColor.out;
stampedClay.metalness = 0;
stampedClay.specular = 0.65;
stampedClay.specular_IOR = 1.45;
stampedClay.specular_roughness = 0.42;
stampedClay.normal = clayBump.out;
const stampRelief = new Displacement("ND_displacement_float");
stampRelief.displacement = clayUnevenness.out * 0.0025 - stampMask * 0.016;
const stampedMaterial = new Surfacematerial();
stampedMaterial.surfaceshader = stampedClay.out;
stampedMaterial.displacementshader = stampRelief.out;

let stampBusy = false;
addButton("Imprimer ♡ MaterialX", async button => {
  if (stampBusy) return;
  stampBusy = true;
  try {
    await assign(shellPath, button.active ? clayMaterial : stampedMaterial);
    button.active = !button.active;
  } finally {
    stampBusy = false;
  }
});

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

// await save("clay.png");
// await save("clay.mtlx", clayMaterial);
