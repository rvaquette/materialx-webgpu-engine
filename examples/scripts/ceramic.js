// Ceramique ivoire emaillee, inspiree de Ceramic.jpg.
// Scene locale requise : scenes/disney-studio/studio.usda et studio.glb.

render.backend = "pathtracing";
await scene("./scenes/disney-studio/studio.usda");
const mobile = capabilities()?.mobile === true;
const shellPath = "/World/Geometry/SolidModel";
check(objects().includes(shellPath), "Disney Studio : SolidModel disponible");

const ceramic = new StandardSurface();
ceramic.base = 1;
ceramic.base_color = [0.48, 0.4, 0.28];
ceramic.metalness = 0;
ceramic.specular = 1;
ceramic.specular_IOR = 1.5;
ceramic.specular_roughness = 0.12;
ceramic.subsurface = 0.06;
ceramic.subsurface_color = [0.65, 0.54, 0.37];
ceramic.subsurface_radius = [1, 0.7, 0.45];
ceramic.subsurface_scale = 0.01;
ceramic.coat = 0.7;
ceramic.coat_roughness = 0.055;
await assign(shellPath, ceramic);

// Une fissure fine part vers la gauche du bord ebreche.
const damagePosition = new Position("vector3");
damagePosition.space = "world";
const damageAxes = new Separate3("ND_separate3_vector3");
damageAxes.in = damagePosition.out;
const damageNoise = new Noise3d("float");
damageNoise.position = damagePosition.out * 32;
const damageX = damageAxes.outx;
const damageY = damageAxes.outy;
const chipShape = Math.sqrt(((damageX + 0.07) / 0.1) ** 2 + ((damageY - 1.63) / 0.06) ** 2)
  + damageNoise.out * 0.5;
const chipEdge = new Smoothstep("float");
chipEdge.in = chipShape;
chipEdge.low = 0.96;
chipEdge.high = 1;
const chipRim = new Smoothstep("float");
chipRim.in = chipShape;
chipRim.low = 0.78;
chipRim.high = 0.96;
const damageFront = new Smoothstep("float");
damageFront.in = damageAxes.outz;
damageFront.low = 0.7;
damageFront.high = 0.8;
const chipMask = (1 - chipEdge.out) * damageFront.out;

const fissureEdge = new Smoothstep("float");
fissureEdge.in = Math.abs(damageY - 1.63 - (damageX + 0.07) * 0.12 + damageNoise.out * 0.004);
fissureEdge.low = 0.001;
fissureEdge.high = 0.004;
const fissureStart = new Smoothstep("float");
fissureStart.in = damageX;
fissureStart.low = -0.78;
fissureStart.high = -0.72;
const fissureEnd = new Smoothstep("float");
fissureEnd.in = damageX;
fissureEnd.low = -0.08;
fissureEnd.high = -0.05;
const fissureFront = new Smoothstep("float");
fissureFront.in = damageAxes.outz;
fissureFront.low = 0.3;
fissureFront.high = 0.5;
const fissureMask = (1 - fissureEdge.out) * fissureStart.out * (1 - fissureEnd.out) * fissureFront.out;

const chippedColor = new Mix("color3");
chippedColor.bg = [0.48, 0.4, 0.28];
chippedColor.fg = [0.4, 0.3, 0.16];
chippedColor.mix = chipMask;
const rimColor = new Mix("color3");
rimColor.bg = chippedColor.out;
rimColor.fg = [0.22, 0.15, 0.075];
rimColor.mix = chipMask * chipRim.out * 0.7;
const damagedColor = new Mix("color3");
damagedColor.bg = rimColor.out;
damagedColor.fg = [0.12, 0.09, 0.065];
damagedColor.mix = fissureMask * 0.7;

const damagedCeramic = new StandardSurface();
damagedCeramic.base = 1;
damagedCeramic.base_color = damagedColor.out;
damagedCeramic.metalness = 0;
damagedCeramic.specular = 1 - fissureMask;
damagedCeramic.specular_IOR = 1.5;
damagedCeramic.specular_roughness = 0.12 + chipMask * 0.55;
damagedCeramic.subsurface = 0.06;
damagedCeramic.subsurface_color = [0.65, 0.54, 0.37];
damagedCeramic.subsurface_radius = [1, 0.7, 0.45];
damagedCeramic.subsurface_scale = 0.01;
damagedCeramic.coat = 0.7 * (1 - Math.max(chipMask, fissureMask));
damagedCeramic.coat_roughness = 0.055;
const cavity = new StandardSurface();
cavity.base_color = [0.16, 0.115, 0.075];
cavity.specular_roughness = 0.8;

let damageBusy = false;
let damageOpening, cavityInterior;
addButton("Cassures", async button => {
  if (damageBusy) return;
  damageBusy = true;
  try {
    if (button.active) {
      damageOpening.remove();
      cavityInterior.remove();
    } else {
      // Le champ retire localement les triangles du bord et y decoupe une ouverture.
      damageOpening = new ImplicitSurface({
        base: shellPath,
        bounds: { min: [-0.4, 1.32, 0.55], max: [0.2, 1.92, 1.15] },
        precision: 0.00005,
        normalEpsilon: 0.0001,
        stepScale: 0.3,
        maxSteps: 400,
        material: damagedCeramic,
        sdf: `
          fn sdf(p: vec3f, time: f32) -> f32 {
            let base = surfaceDistance(p).x;
            let uneven = 0.01 * sin(p.x * 37.0 + p.y * 19.0) * sin(p.y * 49.0 + p.z * 31.0)
              + 0.004 * sin(p.x * 95.0 + p.z * 15.0) * sin(p.y * 86.0 - p.z * 12.0);
            let hole = length(p - vec3f(-0.07, 1.63, 0.9)) - 0.075 + uneven;
            let h = max(0.006 - abs(base + hole), 0.0);
            return max(base, -hole) + h * h * 0.25 / 0.006;
          }`,
      });
      cavityInterior = new Disk({ radius: 0.055, axis: "Z", translate: [-0.07, 1.63, 0.88], material: cavity });
    }
    await assign(shellPath, button.active ? ceramic : damagedCeramic);
    button.active = !button.active;
  } finally {
    damageBusy = false;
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

// await save("ceramic.png");
// await save("ceramic.mtlx", ceramic);
