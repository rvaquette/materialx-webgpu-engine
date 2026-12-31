// Peinture automobile bleu profond, inspiree de CarPaint.jpg.
// Scene locale requise : scenes/disney-studio/studio.usda et studio.glb.

render.backend = "pathtracing";
await scene("./scenes/disney-studio/studio.usda");
const mobile = capabilities()?.mobile === true;
const shellPath = "/World/Geometry/SolidModel";
check(objects().includes(shellPath), "Disney Studio : SolidModel disponible");

// Des inclusions claires et fines dans la peinture bleu fonce, sous le vernis.
const paintPosition = new Position("vector3");
paintPosition.space = "object";
const metallicGrain = new Noise3d("float");
metallicGrain.position = paintPosition.out * 260;
const grainMask = new Smoothstep("float");
grainMask.in = metallicGrain.out;
grainMask.low = 0.14;
grainMask.high = 0.26;
const paintColor = new Mix("color3");
paintColor.bg = [0.004, 0.009, 0.045];
paintColor.fg = [0.065, 0.13, 0.32];
paintColor.mix = grainMask.out * 0.9;

const carPaint = new StandardSurface();
carPaint.base = 1;
carPaint.base_color = paintColor.out;
// La couleur des grains ne teinte pas le reflet speculaire dielectrique.
carPaint.metalness = 0;
carPaint.specular = 1;
carPaint.specular_roughness = 0.08;
carPaint.coat = 1;
carPaint.coat_roughness = 0.035;
await assign(shellPath, carPaint);

// Plusieurs traits effiles exposent une sous-couche claire et mate.
const scratchPosition = new Position("vector3");
scratchPosition.space = "world";
const scratchAxes = new Separate3("ND_separate3_vector3");
scratchAxes.in = scratchPosition.out;
const scratchNoise = new Noise3d("float");
scratchNoise.position = scratchPosition.out * 45;
const scratchX = scratchAxes.outx;
const scratchY = scratchAxes.outy;
const scratchWobble = scratchNoise.out * 0.003;
let scratchMask = 0;
const scratchLines = [
  [-0.78, -0.02, 0.93, 0.0045],
  [-0.72, 0.12, 0.91, 0.006],
  [-0.6, 0.18, 0.89, 0.003],
  [-0.55, -0.08, 0.865, 0.004],
  [-0.42, 0.2, 0.84, 0.0025],
];
for (const stroke of scratchLines) {
  const across = Math.max(0, 1 - Math.abs(scratchY - stroke[2] - scratchX * 0.05 + scratchWobble) / stroke[3]);
  const along = Math.max(0, Math.min(1, Math.min((scratchX - stroke[0]) * 25, (stroke[1] - scratchX) * 25)));
  scratchMask = Math.max(scratchMask, across * along);
}
const frontMask = new Smoothstep("float");
frontMask.in = scratchAxes.outz;
frontMask.low = 0.2;
frontMask.high = 0.35;
scratchMask = scratchMask * frontMask.out;
const scratchedColor = new Mix("color3");
scratchedColor.bg = paintColor.out;
scratchedColor.fg = [0.55, 0.58, 0.62];
scratchedColor.mix = scratchMask;
const scratchedPaint = new StandardSurface();
scratchedPaint.base = 1;
scratchedPaint.base_color = scratchedColor.out;
scratchedPaint.metalness = 0;
scratchedPaint.specular = 1;
scratchedPaint.specular_roughness = 0.08 + scratchMask * 0.5;
scratchedPaint.coat = 1 - scratchMask;
scratchedPaint.coat_roughness = 0.035;

let scratchBusy = false;
addButton("Griffure", async button => {
  if (scratchBusy) return;
  scratchBusy = true;
  try {
    await assign(shellPath, button.active ? carPaint : scratchedPaint);
    button.active = !button.active;
  } finally {
    scratchBusy = false;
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

// await save("car-paint.png");
// await save("car-paint.mtlx", carPaint);
