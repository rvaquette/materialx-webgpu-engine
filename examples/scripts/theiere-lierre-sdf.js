// Lierre en relief tout autour de la théière : un champ SDF ancré au maillage (ImplicitSurface.base)
// remplace la panse ; surfaceDistance(p).x, distance signée au maillage d'origine, est diminuée de
// la hauteur des feuilles et des tiges. Six tiges sinueuses grimpent autour de la panse et portent
// des feuilles de lierre à cinq lobes, alternées, de tailles et d'angles variés, avec leur nervure.
// attributes() transmet au matériau le masque des feuilles et leur teinte : la théière (maillage
// et champ) partage un même matériau, cuivre hors du lierre, vert sur les feuilles.
// npm run script -- examples/scripts/theiere-lierre-sdf.js --out docs/images/lierre-sdf

const PATH_TRACED = true;
const SAMPLES = 256;

const metal = "./scenes/lama/conductor/materials.mtlx#conductor_tint";
const groundLook = "./scenes/lama/layer/lama_layer_gold_modes.mtlx#ground";

// Matériau de la théière : x de l'attribut "sdf" = feuille (0 sur le maillage), y = teinte.
leafAttributes = new Geompropvalue("vector4");
leafAttributes.geomprop = "sdf";
leafChannels = new Separate4("ND_separate4_vector4");
leafChannels.in = leafAttributes.out;
leafGreen = new Mix();
leafGreen.fg = [0.16, 0.34, 0.05];
leafGreen.bg = [0.025, 0.11, 0.02];
leafGreen.mix = leafChannels.outy;
teapotColor = new Mix();
teapotColor.fg = leafGreen.out;
teapotColor.bg = [0.95, 0.62, 0.5];
teapotColor.mix = leafChannels.outx;
teapotLook = new StandardSurface();
teapotLook.base_color = teapotColor.out;
teapotLook.metalness = 1 - leafChannels.outx;
teapotLook.specular_roughness = leafChannels.outx * 0.22 + 0.2;
teapotLook.coat = leafChannels.outx * 0.6;
teapotLook.coat_roughness = 0.25;

teapot = await importMesh("./scenes/pathtracer/renderman/teapot.obj", "/World/Mesh");
teapot.material = teapotLook;
stand = await importMesh("./scenes/pathtracer/renderman/teapot_base.obj", "/World/Mesh");
stand.material = metal;
backdrop = await importMesh("./scenes/pathtracer/renderman/background.obj", "/World/Mesh");
backdrop.material = groundLook;

const ivyCode = /* wgsl */ `
const AXIS = vec2f(-0.037, -0.002);   // axe vertical de la panse (x, z)
const Y0 = 0.046;                     // bas et haut du lierre
const Y1 = 0.097;
const VINES = 6u;
const SPACING = 0.0105;               // écart des feuilles le long d'une tige
const LEAF = 0.0068;                  // rayon moyen d'une feuille
const STEM = 0.0007;                  // demi-largeur d'une tige
const EDGE = 0.0007;                  // pente des bords (m)
const HEIGHT = 0.0009;                // épaisseur du relief

fn hash(n: f32) -> f32 { return fract(sin(n * 127.1) * 43758.5453); }
fn wrapAngle(a: f32) -> f32 { return a - 6.2831853 * round(a / 6.2831853); }
// Angle de la tige i à la hauteur y : spirale lente et ondulation.
fn vineAngle(i: f32, y: f32) -> f32 {
  return i * 6.2831853 / f32(VINES) + 0.45 * sin(y * 75.0 + hash(i + 1.0) * 6.2831853) + y * 7.0;
}
// Feuille de lierre (pointe vers +y, échancrure en -y) : cinq lobes pointus, celui de la pointe
// plus long ; < 0 à l'intérieur, en mètres.
fn leafShape(q: vec2f, size: f32) -> f32 {
  let a = atan2(q.x, q.y);
  let lobes = 0.64 + 0.36 * (1.0 - pow(abs(sin(a * 2.5)), 0.55));
  let tip = 1.0 + 0.3 * pow(max(cos(a), 0.0), 6.0);
  return length(q) - lobes * tip * size;
}

// x : hauteur du relief (0 à 1), y : feuille (0 à 1), z : teinte.
fn ivy(p: vec3f) -> vec3f {
  let d = p.xz - AXIS;
  let radius = max(length(d), 0.001);
  let theta = atan2(d.y, d.x);
  // Les tiges s'effacent aux limites ; les feuilles, elles, ne poussent qu'entières entre Y0 et Y1.
  let side = clamp((0.053 - radius) / 0.002, 0.0, 1.0);
  let ends = clamp((p.y - Y0) / 0.004, 0.0, 1.0) * clamp((Y1 - p.y) / 0.004, 0.0, 1.0);
  if (side <= 0.0 || p.y < Y0 || p.y > Y1) { return vec3f(0.0); }
  var height = 0.0;
  var leaf = 0.0;
  var tone = 0.0;
  for (var i = 0u; i < VINES; i++) {
    let fi = f32(i);
    // Tige : distance d'arc à son axe.
    let along = abs(wrapAngle(theta - vineAngle(fi, p.y))) * radius;
    let stem = clamp((STEM - along) / EDGE + 0.5, 0.0, 1.0) * 0.55 * ends;
    height = max(height, stem);
    // Une feuille s'étend jusqu'à ~2,5 rayons au-dessus de son attache et ~1,1 en dessous :
    // les attaches de k0 - 2 à k0 + 1 couvrent le point.
    let k0 = floor((p.y - Y0) / SPACING);
    for (var j = 0; j < 4; j++) {
      let k = k0 + f32(j) - 2.0;
      let yk = Y0 + (k + 0.5) * SPACING;
      let h = hash(k * 7.31 + fi * 13.17);
      let size = LEAF * (0.7 + 0.55 * h);
      let way = select(-1.0, 1.0, (i32(k) & 1) == 0);
      let tilt = way * (0.75 + 0.6 * hash(k * 3.7 + fi));
      let dir = vec2f(sin(tilt), cos(tilt));
      let middle = yk + dir.y * size * 1.15;
      if (yk < Y0 || middle + 1.35 * size > Y1 || middle - 1.35 * size < Y0) { continue; }
      // Position dans le plan déroulé (arc, hauteur) relative au point d'attache sur la tige.
      let attach = vec2f(wrapAngle(theta - vineAngle(fi, yk)) * radius, p.y - yk);
      // Pétiole : segment de la tige à l'échancrure de la feuille.
      let reach = dot(attach, dir);
      let petiole = length(attach - dir * clamp(reach, 0.0, size * 0.6));
      height = max(height, clamp((STEM * 0.7 - petiole) / EDGE + 0.5, 0.0, 1.0) * 0.45);
      let rel = attach - dir * size * 1.15;
      let q = vec2f(dot(rel, vec2f(dir.y, -dir.x)), dot(rel, dir));
      let s = leafShape(q, size);
      let mask = clamp(-s / EDGE, 0.0, 1.0);
      if (mask <= 0.0) { continue; }
      // Bombé léger et nervure centrale en creux.
      let dome = 0.75 + 0.25 * clamp(1.0 - dot(q, q) / (size * size), 0.0, 1.0);
      let vein = 0.25 * clamp(1.0 - abs(q.x) / 0.00035, 0.0, 1.0) * clamp(q.y / size + 0.6, 0.0, 1.0);
      let top = mask * (dome - vein);
      if (top > height) {
        height = top;
        tone = h;
      }
      leaf = max(leaf, mask);
    }
  }
  return vec3f(height * side, max(leaf, clamp(height * 2.0, 0.0, 1.0)) * side, tone);
}

fn sdf(p: vec3f, time: f32) -> f32 {
  let base = surfaceDistance(p).x;
  // Loin de la panse, le relief (au plus HEIGHT) n'est pas évalué.
  if (base > 3.0 * HEIGHT) { return base - HEIGHT; }
  return base - HEIGHT * ivy(p).x;
}

fn attributes(p: vec3f, time: f32) -> vec4f {
  let v = ivy(p);
  return vec4f(clamp(v.y * 1.5, 0.0, 1.0), v.z, 0.0, 0.0);
}
`;

// La boîte couvre la panse (feuilles comprises) : ses triangles quittent le maillage.
ivy = new ImplicitSurface({
  base: teapot,
  bounds: { min: [-0.092, 0.041, -0.057], max: [0.018, 0.101, 0.053] },
  precision: 0.00005,
  normalEpsilon: 0.00005,
  stepScale: 0.4,
  maxSteps: 400,
  sdf: ivyCode,
});
ivy.material = teapotLook;

new DomeLight({ texture: "./scenes/pathtracer/HDR/photo_studio_01_1k.hdr", intensity: 0.06 });
new RectLight({ translate: [0.4, 0.22, 0.3], rotate: [0, 53.13, 0], width: 0.18, height: 0.35, intensity: 10 });
new RectLight({ translate: [0.4048555, 0.3710285, -0.4083235], rotate: [-132.15, 17.22, -71.88], width: 0.2, height: 0.204,
  intensity: 2.5, color: [0.975609756098, 1, 1] });

setCamera({ eye: [0.62, 0.3, 0.28], target: [-0.03, 0.07, 0], fov: 12.5, projection: "perspective" });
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
// await save("theiere-lierre-sdf.png");
// Gros plan sur les feuilles.
// setCamera({ eye: [0.26, 0.12, 0.13], target: [-0.03, 0.07, 0], fov: 14, projection: "perspective" });
// await render(PATH_TRACED ? SAMPLES : 1);
// await save("theiere-lierre-sdf-detail.png");
