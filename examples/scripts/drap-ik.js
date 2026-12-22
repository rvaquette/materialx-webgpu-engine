// Drap soulevé par le centre, dirigé par une chaîne IK FABRIK.
// Un mât de 4 segments de 1 m part du sol au centre d'une surface plane (Plane) ; sa pointe suit une cible qui monte puis
// se balance. La pointe pilote le déformeur Drape (tissu inextensible en cône, plis radiaux), animé par `keyframes`.
//   npm run script -- examples/scripts/drap-ik.js --out renders/drap-ik
// Géométrie : old_dirty_sheetrug_floor_prop (Sketchfab), matériau ambientCG Fabric068 (CC0).

const IK_FPS = 24;
const IK_DURATION = 6;                 // secondes
const IK_KEY_STEP = 8;                 // une clé toutes les 8 images (limite de 4 M d'échantillons de sommets)
const IK_SEGMENTS = 4;
const IK_LENGTH = 1.0;                 // longueur d'un segment (m)
const IK_BASE = [-0.33, 0, 0.58];      // centre du drap, au sol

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

// --- Drapé piloté par l'IK ------------------------------------------------------------------------
// Le déformeur Drape conserve la longueur du tissu : la pointe fixe la hauteur et le centre du soulèvement,
// le tissu libéré par la montée se regroupe en plis radiaux dont la profondeur suit la hauteur.
const DRAPE_RADIUS = 6;                 // longueur de tissu soulevée (m)

function drapeAt(tipPoint, seconds) {
  let ikH = Math.min(tipPoint[1], DRAPE_RADIUS * 0.95);
  return {
    center: [tipPoint[0], tipPoint[2]],
    height: ikH,
    foldDepth: 0.3 * Math.min(1, ikH / 3),
    foldPhase: 0.6 * Math.sin(seconds * 1.3),
  };
}

let ikChain = Array.from({ length: IK_SEGMENTS + 1 }, (ikV, ikI) => [IK_BASE[0] + 0.05 * ikI, ikI * IK_LENGTH * 0.2, IK_BASE[2]]);
let ikKeys = [], ikPath = [];
for (let ikFrame = 0; ikFrame <= IK_DURATION * IK_FPS; ikFrame += IK_KEY_STEP) {
  ikChain = fabrik(ikChain, ikGoalAt(ikFrame / IK_FPS), 12);
  ikKeys.push({ time: ikFrame, ...drapeAt(ikChain[IK_SEGMENTS], ikFrame / IK_FPS) });
  ikPath.push(ikChain[IK_SEGMENTS][1]);
}
log(`IK : pointe de ${Math.min(...ikPath).toFixed(2)} à ${Math.max(...ikPath).toFixed(2)} m, ${ikKeys.length} clés de drapé.`);
// --- Scène ----------------------------------------------------------------------------------------
// Surface plane de la taille du drap, tessellée pour les plis, avec les mêmes UV que le maillage de drap.js
// (u de 0 à 1 sur X, v de 0,2645 à 1 sur Z) : le matériau Fabric068 se projette donc à l'identique.
function planeObj(x0, x1, z0, z1, nx, nz) {
  let ikLines = [];
  for (let ikJ = 0; ikJ <= nz; ikJ++) for (let ikI = 0; ikI <= nx; ikI++) {
    let ikS = ikI / nx, ikT = ikJ / nz;
    ikLines.push(`v ${(x0 + (x1 - x0) * ikS).toFixed(4)} 0.01 ${(z0 + (z1 - z0) * ikT).toFixed(4)}`);
    ikLines.push(`vt ${ikS.toFixed(5)} ${(0.2645 + 0.7355 * ikT).toFixed(5)}`);
  }
  ikLines.push("vn 0 1 0");
  const ikN = nx + 1;
  for (let ikJ = 0; ikJ < nz; ikJ++) for (let ikI = 0; ikI < nx; ikI++) {
    let ikA = ikJ * ikN + ikI + 1, ikB = ikA + 1, ikC = ikA + ikN, ikD = ikC + 1;
    ikLines.push(`f ${ikA}/${ikA}/1 ${ikC}/${ikC}/1 ${ikB}/${ikB}/1`, `f ${ikB}/${ikB}/1 ${ikC}/${ikC}/1 ${ikD}/${ikD}/1`);
  }
  return ikLines.join("\n");
}
sheet = await importMesh("data:model/obj;base64," + btoa(planeObj(-6.9, 6.3, -3.7, 4.9, 320, 210)), "/World/Sheet");sheet.material = "./scenes/sheet-rug/sheet-rug.mtlx#Fabric068";

sheetDrape = new Drape();
sheetDrape.axis = "Y";
sheetDrape.min = -1;
sheetDrape.max = 2;
sheetDrape.radius = DRAPE_RADIUS;
sheetDrape.curve = 1.3;
sheetDrape.spread = 0.6;
sheetDrape.foldCount = 11;
sheetDrape.center = ikKeys[0].center;
sheetDrape.height = ikKeys[0].height;
sheetDrape.foldDepth = ikKeys[0].foldDepth;
sheetDrape.foldPhase = ikKeys[0].foldPhase;
sheetDrape.keyframes = ikKeys;
sheet.deformers = [sheetDrape];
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
