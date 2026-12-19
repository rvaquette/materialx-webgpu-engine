// Lierre en SDF qui s'enroule autour de la théière sans la toucher : une tige en hélice conique
// fait plusieurs tours, chacun un peu plus large que le précédent, et porte des feuilles de lierre
// en volume (fines plaques à cinq lobes, bombées, avec pétiole). Un seul ImplicitSurface, non ancré :
// la théière RenderMan (maillages et matériaux Lama) reste intacte au centre de la spirale.
// npm run script -- examples/scripts/theiere-lierre-spirale.js --out docs/images/lierre-spirale

const PATH_TRACED = true;
const SAMPLES = 64;

const metal = "./scenes/lama/conductor/materials.mtlx#conductor_tint";
const groundLook = "./scenes/lama/layer/lama_layer_gold_modes.mtlx#ground";

teapot = await importMesh("./scenes/pathtracer/renderman/teapot.obj", "/World/Mesh");
teapot.material = metal;
stand = await importMesh("./scenes/pathtracer/renderman/teapot_base.obj", "/World/Mesh");
stand.material = metal;
backdrop = await importMesh("./scenes/pathtracer/renderman/background.obj", "/World/Mesh");
backdrop.material = groundLook;

// Matériau du lierre : x de l'attribut "sdf" = feuille (1) ou tige (0), y = teinte.
vineAttributes = new Geompropvalue("vector4");
vineAttributes.geomprop = "sdf";
vineChannels = new Separate4("ND_separate4_vector4");
vineChannels.in = vineAttributes.out;
leafGreen = new Mix();
leafGreen.fg = [0.17, 0.36, 0.05];
leafGreen.bg = [0.02, 0.1, 0.015];
leafGreen.mix = vineChannels.outy;
vineColor = new Mix();
vineColor.fg = leafGreen.out;
vineColor.bg = [0.16, 0.1, 0.05];
vineColor.mix = vineChannels.outx;
vineLook = new StandardSurface();
vineLook.base_color = vineColor.out;
vineLook.specular_roughness = 0.42 - vineChannels.outx * 0.12;
vineLook.coat = vineChannels.outx * 0.5;
vineLook.coat_roughness = 0.3;
vineLook.subsurface = vineChannels.outx * 0.15;
vineLook.subsurface_color = leafGreen.out;

const vineCode = /* wgsl */ `
const AXIS = vec2f(-0.037, -0.002);   // axe de la théière (x, z)
const Y0 = 0.03;                      // départ de la tige, en bas
const TURNS = 3.25;                   // nombre de tours
const PITCH = 0.036;                  // montée par tour
const R0 = 0.082;                     // rayon du premier tour (bec et anse : < 0,07)
const GROW = 0.0055;                  // élargissement par tour
const STEM = 0.0013;                  // rayon de la tige
const STEP = 0.16;                    // écart angulaire des feuilles le long de la tige
const LEAF = 0.0082;                  // rayon moyen d'une feuille
const THICK = 0.00035;                // demi-épaisseur d'une feuille
const REACH = 0.03;                   // portée maximale d'une feuille depuis la tige
const TAU = 6.2831853;

fn hash(n: f32) -> f32 { return fract(sin(n * 127.1) * 43758.5453); }
fn helixRadius(t: f32) -> f32 { return R0 + GROW * t / TAU; }
fn helixPoint(t: f32) -> vec3f {
  let r = helixRadius(t);
  return vec3f(AXIS.x + r * cos(t), Y0 + PITCH * t / TAU, AXIS.y + r * sin(t));
}
// Contour de feuille de lierre dans son plan (pointe vers +y) : < 0 à l'intérieur.
fn leafShape(q: vec2f, size: f32) -> f32 {
  let a = atan2(q.x, q.y);
  let lobes = 0.64 + 0.36 * (1.0 - pow(abs(sin(a * 2.5)), 0.55));
  let tip = 1.0 + 0.3 * pow(max(cos(a), 0.0), 6.0);
  return length(q) - lobes * tip * size;
}
fn segment(p: vec3f, a: vec3f, b: vec3f) -> f32 {
  let pa = p - a;
  let ba = b - a;
  return length(pa - ba * clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0));
}

// x : distance, y : feuille (1) ou tige (0), z : teinte.
fn vine(p: vec3f) -> vec3f {
  let d = p.xz - AXIS;
  let theta = atan2(d.y, d.x);
  let rho = length(d);
  let tMax = TURNS * TAU;
  // Tours candidats : ceux dont la hauteur au même angle encadre p.
  let n0 = round((p.y - Y0) / PITCH - theta / TAU);
  var best = vec3f(1e9, 0.0, 0.0);
  var stemNear = 1e9;
  for (var j = -1; j <= 1; j++) {
    let t = theta + TAU * (n0 + f32(j));
    let tc = clamp(t, 0.0, tMax);
    let r = helixRadius(tc);
    // Distance à la tige : coupe perpendiculaire à l'hélice (pente PITCH / (2 pi r)).
    let slope = PITCH / (TAU * r);
    var stem = length(vec2f(rho - r, (p.y - (Y0 + PITCH * tc / TAU)) / sqrt(1.0 + slope * slope)));
    if (t != tc) { stem = length(p - helixPoint(tc)); }
    stemNear = min(stemNear, stem);
    if (stem - STEM < best.x) { best = vec3f(stem - STEM, 0.0, 0.0); }
  }
  // Loin de la tige, les feuilles ne peuvent pas atteindre p : minorant renvoyé seulement s'il reste
  // au-dessus d'une marge (sinon les rayons s'arrêteraient sur ce tube invisible).
  if (stemNear > REACH + 0.01) { return vec3f(stemNear - REACH, 0.0, 0.0); }
  for (var j = -1; j <= 1; j++) {
    let t = theta + TAU * (n0 + f32(j));
    let k0 = round(t / STEP);
    for (var i = -2; i <= 2; i++) {
      let k = k0 + f32(i);
      let tk = k * STEP;
      if (tk < 0.15 || tk > tMax - 0.1) { continue; }
      let h = hash(k * 7.31);
      if (h < 0.12) { continue; }                       // quelques feuilles manquantes
      let size = LEAF * (0.7 + 0.5 * hash(k * 3.17));
      let anchor = helixPoint(tk);
      let radial = normalize(vec3f(cos(tk), 0.0, sin(tk)));
      let tangent = normalize(helixPoint(tk + 0.01) - anchor);
      let up = cross(tangent, radial);
      // Feuilles alternées vers le haut et le bas, couchées sur le cylindre, un peu tournées vers l'extérieur.
      let side = select(-1.0, 1.0, (i32(k) & 1) == 0);
      let tilt = 0.5 * (hash(k * 5.3) - 0.5);
      let along = normalize(up * side * cos(tilt) + tangent * sin(tilt) + radial * 0.25);
      let across = normalize(cross(radial, along));
      let normal = cross(along, across);
      let base = anchor + along * size * 0.55;
      let center = anchor + along * size * 1.15;
      let q = p - center;
      let u = dot(q, across);
      let v = dot(q, along);
      // Feuille bombée : le plan se courbe le long de sa largeur.
      let w = dot(q, normal) - 0.25 * u * u / size;
      let outline = leafShape(vec2f(u, v), size);
      let plate = vec2f(outline, abs(w) - THICK);
      let leaf = min(max(plate.x, plate.y), 0.0) + length(max(plate, vec2f(0.0)));
      let petiole = segment(p, anchor, base) - STEM * 0.45;
      if (petiole < best.x) { best = vec3f(petiole, 0.0, 0.0); }
      // Le contour n'est pas une distance exacte : la feuille est un peu ralentie (stepScale).
      if (leaf < best.x) { best = vec3f(leaf, 1.0, hash(k * 11.7)); }
    }
  }
  return best;
}

fn sdf(p: vec3f, time: f32) -> f32 { return vine(p).x; }
fn attributes(p: vec3f, time: f32) -> vec4f {
  let v = vine(p);
  return vec4f(v.y, v.z, 0.0, 0.0);
}
`;

ivy = new ImplicitSurface({
  bounds: { min: [-0.17, 0.0, -0.135], max: [0.096, 0.17, 0.131] },
  precision: 0.0001,
  normalEpsilon: 0.0001,
  stepScale: 0.6,
  maxSteps: 320,
  sdf: vineCode,
});
ivy.material = vineLook;

new DomeLight({ texture: "./scenes/pathtracer/HDR/photo_studio_01_1k.hdr", intensity: 0.06 });
new RectLight({ translate: [0.4, 0.22, 0.3], rotate: [0, 53.13, 0], width: 0.18, height: 0.35, intensity: 10 });
new RectLight({ translate: [0.4048555, 0.3710285, -0.4083235], rotate: [-132.15, 17.22, -71.88], width: 0.2, height: 0.204,
  intensity: 2.5, color: [0.975609756098, 1, 1] });

setCamera({ eye: [0.74, 0.36, 0.3], target: [-0.037, 0.075, 0], fov: 21, projection: "perspective" });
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
// await save("theiere-lierre-spirale.png");
