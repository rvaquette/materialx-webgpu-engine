// Metal bleu-gris couvert de traces grasses irregulieres.
// Scene locale requise : scenes/disney-studio/studio.usda et studio.glb.

render.backend = "pathtracing";
await scene("./scenes/disney-studio/studio.usda");
const mobile = capabilities()?.mobile === true;
const shellPath = "/World/Geometry/SolidModel";
check(objects().includes(shellPath), "Disney Studio : SolidModel disponible");

const metalPosition = new Position("vector3");
metalPosition.space = "object";
const greaseWarp = new Fractal3d("vector3");
greaseWarp.position = metalPosition.out * 5;
greaseWarp.octaves = 3;
greaseWarp.amplitude = [0.35, 0.35, 0.35];
const greaseNoise = new Fractal3d("float");
greaseNoise.position = metalPosition.out * 24 + greaseWarp.out * 2;
greaseNoise.octaves = 5;
const greaseClusters = new Noise3d("float");
greaseClusters.position = metalPosition.out * 2.5;
const greaseMask = new Smoothstep("float");
greaseMask.in = greaseNoise.out + greaseClusters.out * 0.65;
greaseMask.low = -0.3;
greaseMask.high = 0.3;

const metalColor = new Mix("color3");
metalColor.bg = [0.12, 0.14, 0.19];
metalColor.fg = [0.58, 0.62, 0.68];
metalColor.mix = greaseMask.out;

const metalUv = new Texcoord("vector2");
const fineGrain = new Noise2d("float");
fineGrain.texcoord = metalUv.out * 120;
const surfaceBump = new Bump();
surfaceBump.height = fineGrain.out;
surfaceBump.scale = 0.002;

const greasyMetal = new StandardSurface();
greasyMetal.base = 1;
greasyMetal.base_color = metalColor.out;
greasyMetal.metalness = 1;
greasyMetal.specular_roughness = 0.2 + greaseMask.out * 0.13;
greasyMetal.coat = 0.2;
greasyMetal.coat_roughness = 0.16 + greaseMask.out * 0.12;
greasyMetal.normal = surfaceBump.out;
await assign(shellPath, greasyMetal);

const rustRegion = new Noise3d("float");
rustRegion.position = metalPosition.out * 2.2;
const rustDetail = new Fractal3d("float");
rustDetail.position = metalPosition.out * 18 + greaseWarp.out;
rustDetail.octaves = 4;
const rustMask = new Smoothstep("float");
rustMask.in = rustRegion.out + rustDetail.out * 0.4;
rustMask.low = 0.04;
rustMask.high = 0.24;

const rustTone = new Smoothstep("float");
rustTone.in = rustDetail.out;
rustTone.low = -0.3;
rustTone.high = 0.3;
const rustColor = new Mix("color3");
rustColor.bg = [0.035, 0.01, 0.004];
rustColor.fg = [0.16, 0.045, 0.012];
rustColor.mix = rustTone.out;
const corrodedColor = new Mix("color3");
corrodedColor.bg = metalColor.out;
corrodedColor.fg = rustColor.out;
corrodedColor.mix = rustMask.out;

const rustGrain = new Noise2d("float");
rustGrain.texcoord = metalUv.out * 210;
const rustBump = new Bump();
rustBump.height = fineGrain.out * 0.17 + rustGrain.out * rustMask.out * 0.83;
rustBump.scale = 0.012;
const blisterNoise = new Noise3d("float");
blisterNoise.position = metalPosition.out * 36;

const rustedMetal = new StandardSurface();
rustedMetal.base = 1;
rustedMetal.base_color = corrodedColor.out;
rustedMetal.metalness = 1 - rustMask.out;
rustedMetal.specular_roughness = 0.2 + greaseMask.out * 0.13 + rustMask.out * 0.5;
rustedMetal.coat = 0.2 * (1 - rustMask.out);
rustedMetal.coat_roughness = 0.16 + greaseMask.out * 0.12;
rustedMetal.normal = rustBump.out;
const blisterDisplacement = new Displacement("ND_displacement_float");
blisterDisplacement.displacement = rustMask.out * (0.025 + blisterNoise.out * 0.018);
const rustedMaterial = new Surfacematerial();
rustedMaterial.surfaceshader = rustedMetal.out;
rustedMaterial.displacementshader = blisterDisplacement.out;

let rustBusy = false;
addButton("Rouille", async button => {
  if (rustBusy) return;
  rustBusy = true;
  try {
    await assign(shellPath, button.active ? greasyMetal : rustedMaterial);
    button.active = !button.active;
  } finally {
    rustBusy = false;
  }
});

const studioFloor = new StandardSurface();
studioFloor.base_color = [0.68, 0.68, 0.68];
studioFloor.specular_roughness = 0.7;
await assign("/World/Geometry/Studio_L", studioFloor);
new DomeLight({ texture: "./scenes/pathtracer/HDR/goegap.hdr", intensity: 0.3 });

render.resolution = mobile ? 256 : 1024;
render.depth = 12;
render.environment = true;
render.tonemap = "acesFilmic";
render.exposure = 0;
render.denoise = true;
render.stopOnConvergence = false;
render.timeBudget = 0;
await render(mobile ? 32 : 128);

// await save("greasy-metal.png");
// await save("greasy-metal.mtlx", greasyMetal);
