// Chrome poli sous le ciel et les lumieres du studio Disney.
// Scene locale requise : scenes/disney-studio/studio.usda et studio.glb.

render.backend = "pathtracing";
await scene("./scenes/disney-studio/studio.usda");
const mobile = capabilities()?.mobile === true;
const shellPath = "/World/Geometry/SolidModel";
check(objects().includes(shellPath), "Disney Studio : SolidModel disponible");

const chrome = new StandardSurface();
chrome.base = 1;
chrome.base_color = [0.92, 0.92, 0.92];
chrome.metalness = 1;
chrome.specular = 1;
chrome.specular_roughness = 0.035;
await assign(shellPath, chrome);

const studioFloor = new StandardSurface();
studioFloor.base_color = [0.68, 0.68, 0.68];
studioFloor.specular_roughness = 0.7;
await assign("/World/Geometry/Studio_L", studioFloor);

// Le paysage apporte les reflets chauds et le ciel bleu au metal neutre.
new DomeLight({ texture: "./scenes/pathtracer/HDR/goegap.hdr", intensity: 0.5 });

render.resolution = mobile ? 256 : 1024;
render.depth = 12;
render.environment = true;
render.tonemap = "acesFilmic";
render.exposure = 0;
render.denoise = true;
render.stopOnConvergence = false;
render.timeBudget = 0;
await render(mobile ? 32 : 128);

// await save("chrome.png");
// await save("chrome.mtlx", chrome);
