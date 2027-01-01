// Verre depoli translucide, avec une surface finement grumeleuse.
// Scene locale requise : scenes/disney-studio/studio.usda et studio.glb.

render.backend = "pathtracing";
await scene("./scenes/disney-studio/studio.usda");
const mobile = capabilities()?.mobile === true;
const shellPath = "/World/Geometry/SolidModel";
check(objects().includes(shellPath), "Disney Studio : SolidModel disponible");

const glassUv = new Texcoord("vector2");
const coarseGrain = new Noise2d("float");
coarseGrain.texcoord = glassUv.out * 80;
const fineGrain = new Noise2d("float");
fineGrain.texcoord = glassUv.out * 200;
const frostBump = new Bump();
frostBump.height = coarseGrain.out * 0.7 + fineGrain.out * 0.3;
frostBump.scale = 0.008;
const grainMask = new Smoothstep("float");
grainMask.in = coarseGrain.out;
grainMask.low = -0.5;
grainMask.high = 0.5;

const frostedGlass = new StandardSurface();
frostedGlass.base = 0;
frostedGlass.metalness = 0;
frostedGlass.specular = 1;
frostedGlass.specular_IOR = 1.48;
frostedGlass.specular_roughness = 0.14 + grainMask.out * 0.12;
frostedGlass.transmission = 1;
frostedGlass.transmission_color = [0.83, 0.92, 0.98];
frostedGlass.transmission_depth = 1.5;
frostedGlass.thin_walled = false;
frostedGlass.normal = frostBump.out;
await assign(shellPath, frostedGlass);

const studioFloor = new StandardSurface();
studioFloor.base_color = [0.68, 0.68, 0.68];
studioFloor.specular_roughness = 0.7;
await assign("/World/Geometry/Studio_L", studioFloor);

render.resolution = mobile ? 256 : 1024;
render.depth = 16;
render.environment = false;
render.tonemap = "acesFilmic";
render.exposure = 0;
render.denoise = true;
render.stopOnConvergence = false;
render.timeBudget = 0;
await render(mobile ? 32 : 128);

// await save("frosted-glass.png");
// await save("frosted-glass.mtlx", frostedGlass);
