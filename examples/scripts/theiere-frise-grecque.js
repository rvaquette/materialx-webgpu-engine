// Théière gravée d'une frise grecque en creux. Les objets d'un script s'ajoutent à une scène chargée
// par scene(), mais ne déforment pas ses maillages : ce script reconstruit donc « LamaConductor - Conductor Tint » (mêmes OBJ,
// mêmes matériaux Lama, même éclairage et caméra), puis grave la théière avec un déformeur Field.
// Le champ MaterialX (évalué sur CPU, en espace objet) enfonce les sommets vers l'axe de la panse,
// là où le motif de la grecque est actif : un vrai creux, visible dans l'ombrage et la silhouette.
// npm run script -- examples/scripts/theiere-frise-grecque.js --out docs/images/frise

const PATH_TRACED = true;
const SAMPLES = 256;

// Panse de la théière (teapot.obj, mètres) : axe vertical en (x, z), bande de la frise en y.
const AXIS = [-0.037, -0.002];
const BAND_LOW = 0.057;
const BAND_HEIGHT = 0.016;
const MODULES = 18;            // motifs sur le tour (≈ 1,6 cm chacun)
const DEPTH = 0.0007;          // profondeur de la gravure : 0,7 mm
const OUTER = [0.038, 0.049];  // rayons de la paroi extérieure gravée (pas le bec, l'anse, l'intérieur)

// Matériaux d'origine, référencés dans leurs documents MaterialX (« fichier.mtlx#matériau »).
const metal = "./scenes/lama/conductor/materials.mtlx#conductor_tint";
const groundLook = "./scenes/lama/layer/lama_layer_gold_modes.mtlx#ground";

// Géométrie d'origine.
// La panse n'a qu'environ 2,8 mm entre sommets : la bande gravée est raffinée à 0,6 mm.
teapot = await importMesh("./scenes/pathtracer/renderman/teapot.obj", "/World/Mesh", {
  maxEdgeLength: 0.0006,
  within: { min: [AXIS[0] - 0.06, BAND_LOW - 0.001, AXIS[1] - 0.07], max: [AXIS[0] + 0.06, BAND_LOW + BAND_HEIGHT + 0.001, AXIS[1] + 0.07] },
});
teapot.material = metal;
stand = await importMesh("./scenes/pathtracer/renderman/teapot_base.obj", "/World/Mesh");
stand.material = metal;
backdrop = await importMesh("./scenes/pathtracer/renderman/background.obj", "/World/Mesh");
backdrop.material = groundLook;

// --- La grecque ----------------------------------------------------------------------------------
position = new Position();
position.space = "object";
coords = new Separate3("ND_separate3_vector3");
coords.in = position.out;
dx = coords.outx - AXIS[0];
dz = coords.outz - AXIS[1];
radius = Math.max(Math.sqrt(dx * dx + dz * dz), 0.001);
// u : position dans le module (0 à 1, MODULES fois sur le tour) ; v : hauteur dans la bande (0 à 1).
turn = (Math.atan2(dz, dx) / (2 * Math.PI) + 0.5) * MODULES;
u = turn % 1;
v = (coords.outy - BAND_LOW) / BAND_HEIGHT;

const SOFT = 0.05;             // pente des bords (fraction du module ≈ 0,8 mm)
function ramp(x) {
  let clipped;
  clipped = Math.min(Math.max(x / SOFT, 0), 1);
  return clipped;
}
// Trait rectangulaire du module : centre (uc, vc), demi-largeurs (hu, hv), bords adoucis.
function bar(uc, vc, hu, hv) {
  let across, along;
  across = ramp(hu - Math.abs(u - uc));
  along = ramp(hv - Math.abs(v - vc));
  return across * along;
}
const W = 0.05;
// Deux filets qui bordent la frise, puis la clé en spirale de chaque module, sur une grille
// u = 0,1 / 0,35 / 0,6 / 0,85 et v = 0,25 / 0,5 / 0,75 (traits de 1,4 mm, écarts d'au moins 1,2 mm).
strokes = [
  bar(0.5, 0.06, 0.6, W), bar(0.5, 0.94, 0.6, W),
  bar(0.1, 0.405, W, 0.345 + W),    // montant gauche, depuis le filet du bas
  bar(0.475, 0.75, 0.375 + W, W),   // traverse haute
  bar(0.85, 0.5, W, 0.25 + W),      // montant droit, qui redescend
  bar(0.6, 0.25, 0.25 + W, W),      // traverse basse, vers l'intérieur
  bar(0.35, 0.375, W, 0.125 + W),   // remontée intérieure
  bar(0.475, 0.5, 0.125 + W, W),    // crochet final
];
pattern = Math.max(...strokes);
// Seulement sur la paroi extérieure de la panse.
wall = ramp((radius - OUTER[0]) * SOFT / 0.002) * ramp((OUTER[1] - radius) * SOFT / 0.002);
push = pattern * wall * -DEPTH;
inward = new Combine3("vector3");
inward.in1 = dx / radius * push;
inward.in2 = 0;
inward.in3 = dz / radius * push;
engraving = new Field({ steps: 1 });
engraving.field = inward.out;
teapot.deformers = [engraving];

// --- Éclairage et caméra d'origine --------------------------------------------------------------
new DomeLight({ texture: "./scenes/pathtracer/HDR/photo_studio_01_1k.hdr", intensity: 0.06 });
new RectLight({ translate: [0.4, 0.22, 0.3], rotate: [0, 53.13, 0], width: 0.18, height: 0.35, intensity: 10 });
// Lumière d'appoint : rotations X, Y, Z tirées de sa matrice USD.
new RectLight({ translate: [0.4048555, 0.3710285, -0.4083235], rotate: [-132.15, 17.22, -71.88], width: 0.2, height: 0.204,
  intensity: 2.5, color: [0.975609756098, 1, 1] });

setCamera({ eye: [0.69, 0.33, 0], target: [0, 0.07, 0], fov: 12.5 });
render.resolution = "1280x720";
render.environment = true;
render.tonemap = "acesFilmic";
if (PATH_TRACED) {
  render.backend = "pathtracing";
  render.depth = 8;
  render.denoise = true;
  await render(SAMPLES);
} else {
  render.backend = "raster";
  await render(1);
}
// await save("theiere-frise-grecque.png");
// Gros plan sur la frise.
// setCamera({ eye: [0.3, 0.11, 0.05], target: [-0.01, 0.065, 0], fov: 12 });
// await render(SAMPLES);
// await save("theiere-frise-grecque-detail.png");
