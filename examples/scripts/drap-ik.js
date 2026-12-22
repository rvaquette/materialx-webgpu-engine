// Drap soulevé par le centre, dirigé par une chaîne IK FABRIK.
// Un mât de 4 segments de 1 m part du sol au centre du drap ; sa pointe suit une cible qui monte puis
// se balance. Les positions de la pointe et de l'avant-dernière articulation pilotent les décalages d'un
// treillis de Bézier (déformeur Lattice) appliqué au maillage du drap, animé par `keyframes`.
//   npm run script -- examples/scripts/drap-ik.js --out renders/drap-ik
// Géométrie : old_dirty_sheetrug_floor_prop (Sketchfab), matériau ambientCG Fabric068 (CC0).

const IK_FPS = 24;
const IK_DURATION = 6;                 // secondes
const IK_KEY_STEP = 8;                 // une clé toutes les 6 images (limite de 4 M d'échantillons de sommets)
const IK_SEGMENTS = 4;
const IK_LENGTH = 1.0;                 // longueur d'un segment (m)
const IK_BASE = [-0.33, 0, 0.58];      // centre du drap, au sol

// Treillis : 6 x 2 x 6 points de contrôle couvrant le drap (X le plus rapide, puis Y, puis Z).
const LAT_DIMS = [6, 2, 6];
const LAT_MIN = [-6.9, -0.1, -3.7];
const LAT_MAX = [6.3, 0.6, 4.9];

// --- FABRIK ---------------------------------------------------------------------------------------
function ikLen(va, vb) {
  return Math.hypot(va[0] - vb[0], va[1] - vb[1], va[2] - vb[2]);
}
function ikPlace(from, to, dist) {
  let ikD = ikLen(from, to) || 1e-9;
  return [0, 1, 2].map(ik => from[ik] + (to[ik] - from[ik]) * dist / ikD);
}
function fabrik(chain, goal, iterations) {
  let ikReach = ikLen(IK_BASE, goal);
  let ikTarget = goal;
  if (ikReach > IK_SEGMENTS * IK_LENGTH) ikTarget = ikPlace(IK_BASE, goal, IK_SEGMENTS * IK_LENGTH);
  for (let ikIter = 0; ikIter < iterations; ikIter++) {
    chain[IK_SEGMENTS] = [...ikTarget];
    for (let ikJ = IK_SEGMENTS - 1; ikJ >= 0; ikJ--) chain[ikJ] = ikPlace(chain[ikJ + 1], chain[ikJ], IK_LENGTH);
    chain[0] = [...IK_BASE];
    for (let ikK = 1; ikK <= IK_SEGMENTS; ikK++) chain[ikK] = ikPlace(chain[ikK - 1], chain[ikK], IK_LENGTH);
    chain[0][1] = Math.max(0, chain[0][1]);
  }
  return chain;
}

// --- Cible : montée en douceur, puis balancement --------------------------------------------------
function ikGoalAt(seconds) {
  let ikRise = Math.min(1, seconds / 3.5);
  let ikEase = ikRise * ikRise * (3 - 2 * ikRise);
  let ikSway = Math.max(0, (seconds - 2.5) / 2);
  ikSway = Math.min(1, ikSway);
  return [
    IK_BASE[0] + 1.1 * ikSway * Math.sin(seconds * 1.1),
    0.5 + 3.0 * ikEase + 0.35 * ikSway * Math.sin(seconds * 2.0),
    IK_BASE[2] + 0.9 * ikSway * Math.cos(seconds * 0.9),
  ];
}

// --- Treillis piloté par l'IK ---------------------------------------------------------------------
function bernsteinAt(count, t) {
  let ikN = count - 1, ikOut = [];
  for (let ikI = 0; ikI <= ikN; ikI++) {
    let ikBinom = 1;
    for (let ikM = 1; ikM <= ikI; ikM++) ikBinom = ikBinom * (ikN - ikM + 1) / ikM;
    ikOut.push(ikBinom * Math.pow(t, ikI) * Math.pow(1 - t, ikN - ikI));
  }
  return ikOut;
}
// Gain tel que le centre du drap monte de la hauteur de la pointe.
let ikBx = bernsteinAt(LAT_DIMS[0], 0.5), ikBz = bernsteinAt(LAT_DIMS[2], 0.5), ikSum = 0;
for (let ikKz = 0; ikKz < 6; ikKz++) for (let ikKx = 0; ikKx < 6; ikKx++) {
  let ikCentre = (ikKx === 2 || ikKx === 3) && (ikKz === 2 || ikKz === 3);
  let ikRing = !ikCentre && ikKx >= 1 && ikKx <= 4 && ikKz >= 1 && ikKz <= 4;
  ikSum += ikBx[ikKx] * ikBz[ikKz] * (ikCentre ? 1 : ikRing ? 0.7 : 0);
}
const LAT_GAIN = 1 / ikSum;

function latticeOffsets(tipPoint, neckPoint) {
  let ikOffsets = [];
  for (let ikKz = 0; ikKz < LAT_DIMS[2]; ikKz++) for (let ikLy = 0; ikLy < LAT_DIMS[1]; ikLy++) for (let ikKx = 0; ikKx < LAT_DIMS[0]; ikKx++) {
    let ikCentre = (ikKx === 2 || ikKx === 3) && (ikKz === 2 || ikKz === 3);
    let ikRing = !ikCentre && ikKx >= 1 && ikKx <= 4 && ikKz >= 1 && ikKz <= 4;
    let ikSource = ikCentre ? tipPoint : ikRing ? neckPoint : null;
    if (!ikSource) { ikOffsets.push(0, 0, 0); continue; }
    ikOffsets.push(
      LAT_GAIN * (ikSource[0] - IK_BASE[0]) * 0.5,
      LAT_GAIN * ikSource[1] * (ikCentre ? 1 : 0.7),
      LAT_GAIN * (ikSource[2] - IK_BASE[2]) * 0.5,
    );
  }
  return ikOffsets;
}

let ikChain = Array.from({ length: IK_SEGMENTS + 1 }, (ikV, ikI) => [IK_BASE[0] + 0.05 * ikI, ikI * IK_LENGTH * 0.2, IK_BASE[2]]);
let ikKeys = [], ikPath = [];
for (let ikFrame = 0; ikFrame <= IK_DURATION * IK_FPS; ikFrame += IK_KEY_STEP) {
  ikChain = fabrik(ikChain, ikGoalAt(ikFrame / IK_FPS), 12);
  ikKeys.push({ time: ikFrame, offsets: latticeOffsets(ikChain[IK_SEGMENTS], ikChain[IK_SEGMENTS - 1]) });
  ikPath.push(ikChain[IK_SEGMENTS][1]);
}
log(`IK : pointe de ${Math.min(...ikPath).toFixed(2)} à ${Math.max(...ikPath).toFixed(2)} m, ${ikKeys.length} clés de treillis.`);

// --- Scène ----------------------------------------------------------------------------------------
sheet = await importMesh("./scenes/sheet-rug/sheet-rug.obj", "/World/Sheet");
sheet.material = "./scenes/sheet-rug/sheet-rug.mtlx#Fabric068";

sheetLattice = new Lattice();
sheetLattice.boundsMin = LAT_MIN;
sheetLattice.boundsMax = LAT_MAX;
sheetLattice.dimensions = LAT_DIMS;
sheetLattice.axis = "Y";
sheetLattice.min = -1;
sheetLattice.max = 2;
sheetLattice.offsets = ikKeys[0].offsets;
sheetLattice.keyframes = ikKeys;
sheet.deformers = [sheetLattice];

floorSurface = new StandardSurface();
floorSurface.base_color = [0.32, 0.3, 0.28];
floorSurface.specular_roughness = 0.8;
ground = new Plane({ width: 80, length: 80, axis: "Y", material: floorSurface });

new DomeLight({ color: [0.55, 0.62, 0.75], intensity: 1 });
new DistantLight({ rotate: [-45, 30, 0], color: [1, 0.95, 0.85], intensity: 3 });

render.resolution = "1280x720";
render.tonemap = "acesFilmic";
setCamera({ eye: [-0.3, 6, 16], target: [-0.3, 1.2, 0.6], fov: 40, projection: "perspective" });
render.backend = "raster";
await setTime(IK_DURATION * 0.6 * IK_FPS);
await render(1);
// await save("drap-ik-raster.png");
render.backend = "pathtracing";
render.depth = 4;
await render(16);
// await save("drap-ik-pathtracing.png");
// await video("drap-ik.mp4", { start: 0, end: IK_DURATION * IK_FPS, fps: IK_FPS });
