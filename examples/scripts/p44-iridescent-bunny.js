// Priorité 44, démonstration 2 : lapin de verre iridescent et ses étoiles prisonnières.
// Portage de « iridescent bunny trapped star » d'aladin (2026, https://www.shadertoy.com/view/7flcW2,
// CC BY-NC-SA 4.0), d'après « Neural Stanford Bunny » de blackle (wtVyWK) et « volume Neural
// Stanford Bunny » de FabriceNeyret2 (NcXcWj), CC BY-NC-SA 3.0. Le lapin de Stanford en verre, aux
// couleurs d'interférence de Michel-Lévy, devant la basilique Saint-Pierre ; des étoiles volent dans
// le verre et rebondissent sur sa paroi intérieure comme des billes de billard.
// Les buffers deviennent les passes d'une Simulation :
// - Volume A (128³, le champ de distance appris par le réseau de blackle) : passe 3D calculée une
//   seule fois (once: true) ;
// - Buffer A : les étoiles (position et direction, rebonds sur la normale tricubique du volume) et
//   les tables de palettes, dont la répartition des luminosités de la basilique (envSample) ;
// - Image : sky() d'une ImplicitSurface qui ne touche jamais, avec la caméra du viewer (cameraEye()).
// La cubemap de Saint-Pierre (Emil Persson « Humus », CC BY 3.0) est la DomeLight de la scène,
// convertie en carte latlong. La souris de l'original est remplacée par la caméra du viewer (glisser
// pour tourner autour du lapin) et par le clavier, qui règle les entrées de la simulation :
//   1 à 6 : l'aspect (barre du bas) ; + / - : nombre d'étoiles (0 à 8) ; [ / ] : leur vitesse.
// npm run script -- examples/scripts/p44-iridescent-bunny.js --out docs/images/p44

const RES = [1280, 720];    // render.resolution : l'interface et l'empreinte des pixels en dépendent
const TC = 24;              // codes temporels USD par seconde
const RATE = 60;            // pas de simulation par seconde (iTimeDelta = 1 / RATE)
const STILL = 6;            // instant du rendu, en secondes
const START = { look: 1, stars: 3, speed: 0.35 };   // PAL_VARIANT 2, STARS 3, STAR_SPEED 0.35
const mobile = capabilities()?.mobile === true;

// ---- Common : les six aspects, les palettes de Buffer A, la mise en page de Buffer A et de la barre.
const common = /* wgsl */ `
const VOL = 0u;               // Volume A
const STATE = 1u;             // Buffer A
const RES = vec2f(${RES[0]}.0, ${RES[1]}.0);
const NVAR = 6;
struct Variant { vFrom: f32, vTo: f32, lod: f32, volume: f32, ior: f32, see: f32 };
// FROM TO LOD VOLUME IOR SEE
fn variant(k: i32) -> Variant {
  switch k {
    case 0: { return Variant(0.33, 0.90, 0.5, 0.7, 1.50, 0.0); }
    case 1: { return Variant(0.33, 0.90, 0.5, 0.7, 1.15, 0.0); }
    case 2: { return Variant(0.00, 0.50, 1.0, 0.7, 1.50, 0.0); }
    case 3: { return Variant(0.00, 0.50, 1.0, 0.7, 1.15, 0.0); }
    case 4: { return Variant(0.33, 0.90, 0.5, 0.0, 1.50, 0.75); }
    default: { return Variant(0.00, 0.50, 1.0, 0.0, 1.50, 0.75); }
  }
}
fn luma(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
fn palPos(L: f32, r: vec2f) -> f32 { return clamp((L - r.x) / max(r.y - r.x, 1e-4), 0.0, 1.0); }
const LUT_N = 64;
const PLUT_N = 256;
const PLUT_W = 128;
fn plutTexel(k: i32, i: i32) -> vec2i { return vec2i(i % PLUT_W, NVAR + 1 + 2 * k + i / PLUT_W); }
const TX_STAR0 = 4;
const STARS_MAX = 8;
const SPEED_MIN = 0.05;
const SPEED_MAX = 1.5;
fn posFromSpeed(v: f32) -> f32 { return log(v / SPEED_MIN) / log(SPEED_MAX / SPEED_MIN); }

// The volume's tricubic B-spline gradient, folded into 8 trilinear reads per component (Sigg & Hadwiger).
struct Axis { V: vec4f, G: vec4f };
fn bsAxis(c: f32) -> Axis {
  let x = c * 128.0 - 0.5;
  let i = floor(x);
  let f = x - i;
  let f2 = f * f;
  let m = 1.0 - f;
  let w0 = m * m * m / 6.0;
  let w1 = (3.0 * f2 * f - 6.0 * f2 + 4.0) / 6.0;
  let w3 = f2 * f / 6.0;
  let w2 = 1.0 - w0 - w1 - w3;
  let d0 = -0.5 * m * m;
  let d1 = 1.5 * f2 - 2.0 * f;
  let d3 = 0.5 * f2;
  let d2 = -d0 - d1 - d3;
  return Axis(vec4f(w0 + w1, w2 + w3, (i - 0.5 + w1 / (w0 + w1)) / 128.0, (i + 1.5 + w3 / (w2 + w3)) / 128.0),
    vec4f(d0 + d1, d2 + d3, (i - 0.5 + d1 / (d0 + d1)) / 128.0, (i + 1.5 + d3 / (d2 + d3)) / 128.0));
}
fn TV(a: f32, b: f32, c: f32) -> f32 { return gridSample3(VOL, vec3f(a, b, c)).x; }
// One read call site per function: drivers that inline every call keep the shader small.
fn tc8(X: vec4f, Y: vec4f, Z: vec4f) -> f32 {
  var sum = 0.0;
  for (var k = 0u; k < 8u; k++) {
    let c = vec3u(k & 1u, (k >> 1u) & 1u, k >> 2u) == vec3u(1u);
    let w = select(vec3f(X.x, Y.x, Z.x), vec3f(X.y, Y.y, Z.y), c);
    sum += w.x * w.y * w.z * TV(select(X.z, X.w, c.x), select(Y.z, Y.w, c.y), select(Z.z, Z.w, c.z));
  }
  return sum;
}
fn volGradient(c: vec3f) -> vec3f {           // c = volume coordinates in [0, 1]
  let X = bsAxis(c.x);
  let Y = bsAxis(c.y);
  let Z = bsAxis(c.z);
  var g = vec3f(0.0);
  for (var a = 0; a < 3; a++) {
    g[a] = tc8(select(X.V, X.G, a == 0), select(Y.V, Y.G, a == 1), select(Z.V, Z.G, a == 2));
  }
  return g;
}

// The bar: one row flush with the bottom edge, six cells; two sliders above it on the left.
fn uiScale(res: vec2f) -> f32 { return max(1.0, floor(res.y / 240.0)); }
fn barRampHeight(res: vec2f) -> f32 { return 13.0 * uiScale(res); }
fn barHeight(res: vec2f) -> f32 { return 24.0 * uiScale(res); }
fn barCell(p: vec2f, res: vec2f) -> i32 {
  if (p.y < 0.0 || p.y >= barHeight(res) || p.x < 0.0 || p.x >= res.x) { return -1; }
  return min(i32(p.x / res.x * f32(NVAR)), NVAR - 1);
}
fn sliderBox(k: i32, res: vec2f) -> vec4f {    // xa, xb, y0, y1
  let s = uiScale(res);
  let y0 = barHeight(res) + 4.0 * s + f32(k) * 14.0 * s;
  let xa = 3.0 * s + 42.0 * s + 4.0 * s;
  return vec4f(xa, xa + max(60.0 * s, 0.22 * res.x), y0, y0 + 11.0 * s);
}
fn sliderDrawHit(p: vec2f, res: vec2f) -> i32 {
  for (var k = 0; k < 2; k++) {
    let b = sliderBox(k, res);
    if (p.x >= 0.0 && p.x < b.y + 6.0 * uiScale(res) && p.y >= b.z - 1.5 * uiScale(res) && p.y < b.w + 1.5 * uiScale(res)) { return k; }
  }
  return -1;
}
`;

// ---- Volume A : le réseau de blackle, valeur seule, jeton pour jeton.
const volumeCode = /* wgsl */ `
const W1Y0 = vec4f(-3.02,1.95,-3.42,-.60);
const W1Z0 = vec4f(3.08,.85,-2.25,-.24);
const W1X0 = vec4f(-.29,1.16,-3.74,2.89);
const W1B0 = vec4f(-.71,4.50,-3.24,-3.50);
const W1Y1 = vec4f(-.40,-3.61,3.23,-.14);
const W1Z1 = vec4f(-.36,3.64,-3.91,2.66);
const W1X1 = vec4f(2.90,-.54,-2.75,2.71);
const W1B1 = vec4f(7.02,-5.41,-1.12,-7.41);
const W1Y2 = vec4f(-1.77,-1.28,-4.29,-3.20);
const W1Z2 = vec4f(-3.49,-2.81,-.64,2.79);
const W1X2 = vec4f(3.15,2.14,-3.85,1.83);
const W1B2 = vec4f(-2.07,4.49,5.33,-2.17);
const W1Y3 = vec4f(-.49,.68,3.05,.42);
const W1Z3 = vec4f(-2.87,.78,3.78,-3.41);
const W1X3 = vec4f(-2.65,.33,.07,-.64);
const W1B3 = vec4f(-3.24,-5.90,1.14,-4.71);
const W2M00 = mat4x4f(-.34,.06,-.59,-.76,.10,-.19,-.12,.44,.64,-.02,-.26,.15,-.16,.21,.91,.15);
const W2M01 = mat4x4f(.01,.54,-.77,.11,.06,-.14,.43,.51,-.18,.08,.39,.20,.33,-.49,-.10,.19);
const W2M02 = mat4x4f(.27,.22,.43,.53,.18,-.17,.23,-.64,-.14,.02,-.10,.16,-.13,-.06,-.04,-.36);
const W2M03 = mat4x4f(-.13,.29,-.29,.08,1.13,.02,-.83,.32,-.32,.04,-.31,-.16,.14,-.03,-.20,.39);
const W2B0 = vec4f(.73,-4.28,-1.56,-1.80);
const W2M10 = mat4x4f(-1.11,.55,-.12,-1.00,.16,.15,-.30,.31,-.01,.01,.31,-.42,-.29,.38,-.04,.71);
const W2M11 = mat4x4f(.96,-.02,.86,.52,-.14,.60,.44,.43,.02,-.15,-.49,-.05,-.06,-.25,-.03,-.22);
const W2M12 = mat4x4f(.52,.44,-.05,-.11,-.56,-.10,-.61,-.40,-.04,.55,.32,-.07,-.02,.28,.26,-.49);
const W2M13 = mat4x4f(.02,-.32,.06,-.17,-.59,.00,-.24,.60,-.06,.13,-.21,-.27,-.12,-.14,.58,-.55);
const W2B1 = vec4f(-2.24,-3.48,-.80,1.41);
const W2M20 = mat4x4f(.44,-.06,-.79,-.46,.05,-.60,.30,.36,.35,.12,.02,.12,.40,-.26,.63,-.21);
const W2M21 = mat4x4f(-.48,.43,-.73,-.40,.11,-.01,.71,.05,-.25,.25,-.28,-.20,.32,-.02,-.84,.16);
const W2M22 = mat4x4f(.39,-.07,.90,.36,-.38,-.27,-1.86,-.39,.48,-.20,-.05,.10,-.00,-.21,.29,.63);
const W2M23 = mat4x4f(.46,-.32,.06,.09,.72,-.47,.81,.78,.90,.02,-.21,.08,-.16,.22,.32,-.13);
const W2B2 = vec4f(3.38,1.20,.84,1.41);
const W2M30 = mat4x4f(-.41,-.24,-.71,-.25,-.24,-.75,-.09,.02,-.27,-.42,.02,.03,-.01,.51,-.12,-1.24);
const W2M31 = mat4x4f(.64,.31,-1.36,.61,-.34,.11,.14,.79,.22,-.16,-.29,-.70,.02,-.37,.49,.39);
const W2M32 = mat4x4f(.79,.47,.54,-.47,-1.13,-.35,-1.03,-.22,-.67,-.26,.10,.21,-.07,-.73,-.11,.72);
const W2M33 = mat4x4f(.43,-.23,.13,.09,1.38,-.63,1.57,-.20,.39,-.14,.42,.13,-.57,-.08,-.21,.21);
const W2B3 = vec4f(-.34,-3.28,.43,-.52);
const W3M00 = mat4x4f(-.72,.23,-.89,.52,.38,.19,-.16,-.88,.26,-.37,.09,.63,.29,-.72,.30,-.95);
const W3M01 = mat4x4f(-.22,-.51,-.42,-.73,-.32,.00,-1.03,1.17,-.20,-.03,-.13,-.16,-.41,.09,.36,-.84);
const W3M02 = mat4x4f(-.21,.01,.33,.47,.05,.20,-.44,-1.04,.13,.12,-.13,.31,.01,-.34,.41,-.34);
const W3M03 = mat4x4f(-.13,-.06,-.39,-.22,.48,.25,.24,-.97,-.34,.14,.42,-.00,-.44,.05,.09,-.95);
const W3B0 = vec4f(.48,.87,-.87,-2.06);
const W3M10 = mat4x4f(-.27,.29,-.21,.15,.34,-.23,.85,-.09,-1.15,-.24,-.05,-.25,-.12,-.73,-.17,-.37);
const W3M11 = mat4x4f(-1.11,.35,-.93,-.06,-.79,-.03,-.46,-.37,.60,-.37,-.14,.45,-.03,-.21,.02,.59);
const W3M12 = mat4x4f(-.92,-.17,-.58,-.18,.58,.60,.83,-1.04,-.80,-.16,.23,-.11,.08,.16,.76,.61);
const W3M13 = mat4x4f(.29,.45,.30,.39,-.91,.66,-.35,-.35,.21,.16,-.54,-.63,1.10,-.38,.20,.15);
const W3B1 = vec4f(-1.72,-.14,1.92,2.08);
const W3M20 = mat4x4f(1.00,.66,1.30,-.51,.88,.25,-.67,.03,-.68,-.08,-.12,-.14,.46,1.15,.38,-.10);
const W3M21 = mat4x4f(.51,-.57,.41,-.09,.68,-.50,-.04,-1.01,.20,.44,-.60,.46,-.09,-.37,-1.30,.04);
const W3M22 = mat4x4f(.14,.29,-.45,-.06,-.65,.33,-.37,-.95,.71,-.07,1.00,-.60,-1.68,-.20,-.00,-.70);
const W3M23 = mat4x4f(-.31,.69,.56,.13,.95,.36,.56,.59,-.63,.52,-.30,.17,1.23,.72,.95,.75);
const W3B2 = vec4f(-.90,-3.26,-.44,-3.11);
const W3M30 = mat4x4f(.51,-.98,-.28,.16,-.22,-.17,-1.03,.22,.70,-.15,.12,.43,.78,.67,-.85,-.25);
const W3M31 = mat4x4f(.81,.60,-.89,.61,-1.03,-.33,.60,-.11,-.06,.01,-.02,-.44,.73,.69,1.02,.62);
const W3M32 = mat4x4f(-.10,.52,.80,-.65,.40,-.75,.47,1.56,.03,.05,.08,.31,-.03,.22,-1.63,.07);
const W3M33 = mat4x4f(-.18,-.07,-1.22,.48,-.01,.56,.07,.15,.24,.25,-.09,-.54,.23,-.08,.20,.36);
const W3B3 = vec4f(-1.11,-4.28,1.02,-.23);
const WO0 = vec4f(.09,.12,-.07,-.03);
const WO1 = vec4f(-.04,.07,-.08,.05);
const WO2 = vec4f(-.01,.06,-.02,.07);
const WO3 = vec4f(-.05,.07,.03,.04);
fn bunny(p: vec3f) -> f32 {
  // sdf is undefined outside the unit sphere
  if (length(p) > 1.0) { return length(p) - 0.8; }
  let f00 = sin(p.y * W1Y0 + p.z * W1Z0 - p.x * W1X0 + W1B0);
  let f01 = sin(p.y * W1Y1 + p.z * W1Z1 - p.x * W1X1 + W1B1);
  let f02 = sin(p.y * W1Y2 + p.z * W1Z2 - p.x * W1X2 + W1B2);
  let f03 = sin(p.y * W1Y3 + p.z * W1Z3 - p.x * W1X3 + W1B3);
  let f10 = sin(W2M00 * f00 + W2M01 * f01 + W2M02 * f02 + W2M03 * f03 + W2B0) / 1.0 + f00;
  let f11 = sin(W2M10 * f00 + W2M11 * f01 + W2M12 * f02 + W2M13 * f03 + W2B1) / 1.0 + f01;
  let f12 = sin(W2M20 * f00 + W2M21 * f01 + W2M22 * f02 + W2M23 * f03 + W2B2) / 1.0 + f02;
  let f13 = sin(W2M30 * f00 + W2M31 * f01 + W2M32 * f02 + W2M33 * f03 + W2B3) / 1.0 + f03;
  let g00 = sin(W3M00 * f10 + W3M01 * f11 + W3M02 * f12 + W3M03 * f13 + W3B0) / 1.4 + f10;
  let g01 = sin(W3M10 * f10 + W3M11 * f11 + W3M12 * f12 + W3M13 * f13 + W3B1) / 1.4 + f11;
  let g02 = sin(W3M20 * f10 + W3M21 * f11 + W3M22 * f12 + W3M23 * f13 + W3B2) / 1.4 + f12;
  let g03 = sin(W3M30 * f10 + W3M31 * f11 + W3M32 * f12 + W3M33 * f13 + W3B3) / 1.4 + f13;
  return dot(g00, WO0) + dot(g01, WO1) + dot(g02, WO2) + dot(g03, WO3) - 0.16;
}
// The bunny stands still: every voxel is the network's value, computed once.
fn bakeVolume(u: vec3f, frame: u32, time: f32) -> vec4f { return vec4f(bunny(u / 64.0 - 1.0), 0.0, 0.0, 1.0); }
`;

// ---- Buffer A : palettes, analyse de la basilique, étoiles.
const stateCode = /* wgsl */ `
const PALETTE = 3;            // 0 titanium, 1 steel, 2 / 3 Michel-Levy crossed / parallel
const ANALYSE_N = 96;
const QUANT_N = 192;
const STAR_RADIUS = 0.025;
const STAR_SUB = 8;
const DT = ${1 / RATE};

fn palTemperSteel(nm: f32) -> vec3f {
  let d = clamp(nm, 0.0, 150.0);
  let c = vec3f(0.38766399, 0.40015299, 0.33354619)
    + vec3f(-0.0011326468, -0.0014265370, -0.00031795588) * d
    + vec3f(0.35622352, 0.34442031, 0.26960419) * exp(-vec3f(0.0040779287, 0.0037527418, 0.00059283949) * d)
      * cos(vec3f(0.041099872, 0.047644785, 0.064954697) * d + vec3f(0.000011557158, 0.000021661235, 0.000013523994) * d * d + vec3f(0.99498622, 1.0885264, 1.0661919))
    + vec3f(0.081510225, -0.092571982, 0.078111808) * exp(-vec3f(0.0099688741, 0.013504760, 0.0096915752) * d)
      * cos(vec3f(0.10313882, 0.11927949, 0.13344158) * d + vec3f(-2.2675498, 0.96246613, -1.2229744));
  return max(c, vec3f(0.0));
}
fn palTemperTitanium(nm: f32) -> vec3f {
  let d = clamp(nm, 0.0, 250.0);
  let c = vec3f(0.43949795, 0.39549494, 0.39606568)
    + vec3f(-0.000059917792, 0.000055274225, -0.000028514470) * d
    + vec3f(0.27215217, 0.29556321, 0.32024817) * exp(-vec3f(-0.0018809474, 0.00044393217, 0.0012004295) * d)
      * cos(vec3f(0.045130645, 0.057891531, 0.071516233) * d + vec3f(0.000018030413, -0.0000031144481, -0.0000080026344) * d * d + vec3f(0.92699783, 0.96269280, 1.2189037))
    + vec3f(0.099537561, 0.086066682, 0.095682337) * exp(-vec3f(0.0010216565, 0.0036464709, 0.0050593602) * d)
      * cos(vec3f(0.10300215, 0.11342283, 0.14587095) * d + vec3f(-1.7358034, -1.3870863, -1.2411869));
  return max(c, vec3f(0.0));
}
fn palSq(x: vec3f) -> vec3f { return x * x; }
fn palMichelLevyTerms(G: f32) -> vec3f {
  var s = vec3f(0.0);
  s += vec3f(1.3422106, 1.0327015, 0.9839079)
    * exp(-palSq(vec3f(0.00032968296, 0.00046530846, 0.00044420435) * G))
    * cos(vec3f(0.010350838, 0.011566456, 0.013638826) * G + vec3f(0.0085625776, -0.030608755, -0.053441567));
  s += vec3f(-0.23045873, 0.23005589, -0.11602458)
    * exp(-palSq(vec3f(0.00026096898, 0.00086735882, 0.00028046249) * G))
    * cos(vec3f(0.011823295, 0.012047861, 0.013076458) * G + vec3f(0.33229346, -0.12030187, -0.10952623));
  s += vec3f(0.14368709, -0.14827981, 0.28716649)
    * exp(-palSq(vec3f(0.00091766688, 0.0002354578, 0.00028712465) * G))
    * cos(vec3f(0.013836791, 0.010212785, 0.014471888) * G + vec3f(-0.93214957, -0.24214471, 0.13864633));
  s += vec3f(-0.28652024, -0.11870041, -0.15074448)
    * exp(-palSq(vec3f(0.0004614467, 0.00040564723, 0.00047191365) * G))
    * cos(vec3f(0.012973603, 0.01422106, 0.011341871) * G + vec3f(-0.76154333, -0.1551831, -0.05073151));
  return s;
}
fn palGamutMap(c: vec3f) -> vec3f {
  let Y = dot(c, vec3f(0.2126, 0.7152, 0.0722));
  let m = min(c.r, min(c.g, c.b));
  if (m >= 0.0 || Y <= 0.0) { return max(c, vec3f(0.0)); }
  return max(Y + (c - Y) * (Y / (Y - m)), vec3f(0.0));
}
fn paletteOf(s: f32, p: i32) -> vec3f {
  if (p == 0) { return palTemperTitanium(250.0 * s); }
  if (p == 1) { return palTemperSteel(150.0 * s); }
  let ml = palMichelLevyTerms(max(1800.0 * s, 0.0));
  return palGamutMap(0.5 + select(0.5, -0.5, p == 2) * ml);
}

// The basilica's brightness: darkest and brightest over ANALYSE_N directions, and the palette
// position below which a share q of the room lies (bisection over QUANT_N directions).
fn fibDir(i: i32, n: i32) -> vec3f {
  let z = 1.0 - (2.0 * f32(i) + 1.0) / f32(n);
  let rr = sqrt(max(1.0 - z * z, 0.0));
  let a = 2.39996323 * f32(i);
  return vec3f(rr * cos(a), rr * sin(a), z);
}
fn cubeRangeAt(lod: f32) -> vec2f {
  var r = vec2f(1e9, -1e9);
  for (var i = 0; i < ANALYSE_N; i++) {
    let L = luma(envSample(fibDir(i, ANALYSE_N), lod));
    r = vec2f(min(r.x, L), max(r.y, L));
  }
  return r;
}
fn cubeQuantile(r: vec2f, q: f32) -> f32 {
  var lo = 0.0;
  var hi = 1.0;
  for (var it = 0; it < 10; it++) {
    let mid = 0.5 * (lo + hi);
    var n = 0.0;
    for (var j = 0; j < QUANT_N; j++) {
      n += select(0.0, 1.0, palPos(luma(envSample(fibDir(j, QUANT_N), 0.0)), r) <= mid);
    }
    if (n >= q * f32(QUANT_N)) { hi = mid; } else { lo = mid; }
  }
  return 0.5 * (lo + hi);
}

// The stars: a billiard inside the bunny. Each flies straight; where the next sub-step would come
// closer than STAR_RADIUS to the wall it goes to the contact, is mirrored about the wall's normal
// and flies the rest of the sub-step on.
fn starField(b: vec3f) -> f32 { return gridSample3(VOL, 0.5 + 0.5 * b).x; }
fn starNormal(b: vec3f) -> vec3f {
  let g = volGradient(0.5 + 0.5 * b);
  return g / max(length(g), 1e-9);
}
fn starHash(n: u32) -> vec3f {
  var x = vec3u(n * 1664525u + 1013904223u, n * 22695477u + 1u, n * 134775813u + 7u);
  x = ((x >> vec3u(8u)) ^ x.yzx) * 1103515245u;
  x = ((x >> vec3u(8u)) ^ x.yzx) * 1103515245u;
  x = ((x >> vec3u(8u)) ^ x.yzx) * 1103515245u;
  return vec3f(x) / 4294967295.0;
}
fn starTexel(k: i32, fresh: bool, count: i32, speed: f32) -> vec4f {
  let i = k / 2;
  let P = gridLoad(STATE, vec2i(TX_STAR0 + 2 * i, 0));
  let V = gridLoad(STATE, vec2i(TX_STAR0 + 2 * i + 1, 0));
  if (i >= count) { return vec4f(0.0); }
  var p = P.xyz;
  var v = V.xyz;
  if (fresh || P.w < 0.5) {
    // seed: the first of 32 hashed points in the box that lies well inside (else the deepest)
    var best = 1e9;
    for (var j = 0; j < 32; j++) {
      let q = mix(vec3f(-0.5, -0.55, -0.5), vec3f(0.5, 0.62, 0.68), starHash(u32(64 * i + j)));
      let f = starField(q);
      if (f < best) { best = f; p = q; }
      if (f < -0.15) { break; }
    }
    v = starHash(u32(977 + 31 * i)) * 2.0 - 1.0;
    v = select(vec3f(0.0, 0.0, 1.0), normalize(v), dot(v, v) > 1e-4);
  } else {
    v = normalize(v);
    let h = speed * clamp(DT, 0.0, 0.1) / f32(STAR_SUB);
    for (var s = 0; s < STAR_SUB; s++) {
      let f0 = starField(p) + STAR_RADIUS;
      if (f0 > 0.0) { p -= starNormal(p) * (f0 + 1e-3); continue; }
      var q = p + v * h;
      let f1 = starField(q) + STAR_RADIUS;
      if (f1 > 0.0) {
        let a = f0 / (f0 - f1);
        let c = p + v * (h * a);
        let n = starNormal(c);
        if (dot(v, n) > 0.0) { v = reflect(v, n); }
        q = c + v * (h * (1.0 - a));
        if (starField(q) + STAR_RADIUS > 0.0) { q = c; }
      }
      p = q;
    }
  }
  return select(vec4f(v, 0.0), vec4f(p, 1.0), (k & 1) == 0);
}

// Buffer A's texels: row 0 the stars; rows 1..6 each look's range and sorted palette positions
// (one row a step after the first); rows 7..18 each look's palette over its stretch.
fn bufferA(pos: vec2f, frame: u32, time: f32) -> vec4f {
  let px = vec2i(floor(pos));
  let fresh = frame == 0u;
  let sel = gridInput(0u);                      // look, stars' count, speed (the keyboard)
  if (px.y > NVAR && px.y <= 3 * NVAR && px.x < PLUT_W) {
    let k = (px.y - NVAR - 1) / 2;
    let i = px.x + PLUT_W * ((px.y - NVAR - 1) % 2);
    let v = variant(k);
    return vec4f(paletteOf(mix(v.vFrom, v.vTo, f32(i) / f32(PLUT_N - 1)), PALETTE), 1.0);
  }
  if (px.y >= 1 && px.y <= NVAR && px.x <= LUT_N) {
    if (!fresh && u32(px.y - 1) != frame % u32(NVAR)) { return gridLoad(STATE, px); }
    let r = cubeRangeAt(variant(px.y - 1).lod);
    if (px.x == LUT_N) { return vec4f(r, 0.0, 0.0); }
    return vec4f(cubeQuantile(r, (f32(px.x) + 0.5) / f32(LUT_N)), 0.0, 0.0, 0.0);
  }
  if (px.y == 0 && px.x >= TX_STAR0 && px.x < TX_STAR0 + 2 * STARS_MAX) {
    return starTexel(px.x - TX_STAR0, fresh, clamp(i32(sel.y + 0.5), 0, STARS_MAX), sel.z);
  }
  return vec4f(0.0);
}
`;

const bunny = new Simulation({
  code: common + volumeCode + stateCode,
  passes: [{ name: "bakeVolume", width: 128, height: 128, depth: 128, once: true }, "bufferA"],
  width: 129,
  height: 19,
  rate: RATE,
  inputs: [START.look, START.stars, START.speed, 0],
});

// ---- Image : le verre (Fresnel, réfraction, réflexion totale, Beer-Lambert), la lampe, les étoiles,
// le damier et la barre, repris de l'original. iResolution = RES ; la caméra est celle du viewer.
const image = /* wgsl */ `${common}
const BUNNY_SIZE = 1.0;
const BUNNY_YAW = 1.22;
const BUNNY_TURN = 0.0;
const BUNNY_C = vec3f(-0.008, 0.039, 0.078);
const BUNNY_LO = vec3f(-0.56, -0.62, -0.59);
const BUNNY_HI = vec3f(0.54, 0.70, 0.74);
const CHECKER_A = vec3f(0.16, 0.16, 0.18) * 2.0;
const CHECKER_B = vec3f(0.08, 0.08, 0.09) * 2.0;
const CHECKER_N = 10.0;
const LAMP_DIR = vec3f(0.58, 0.60, 0.55);
const STAR_SIZE = 0.012;
const STAR_GLOW = 15.0;
const STAR_COLOR = vec3f(1.0, 0.65, 0.30);
const STAR_VOLUME = 0.02;
const STAR_CORE = 0.3;
const STAR_SPEC_LEVEL = 1.0;
const GLASS_BOUNCES = 2;
const GLASS_ABSORB = vec3f(0.60, 0.30, 0.15);
const GLASS_EPS = 2e-3;
const VOL_PATH = 3.0;
const VOL_LIGHT = 0.3;
const LAMP_R = 0.005;
const LAMP_L = 2000.0;
const GLARE_CORE_PX = 3.3;
const GLARE_LEVEL = 1.5;
const GLARE_POW = 1.5;
const BG_CARD = 3.0;
const STAR_POW = 2.0;
const STAR_LIGHT_LEVEL = 0.012;
const STAR_LIGHT_REACH = 0.12;
const STAR_SPEC_ROUGH = 0.15;

var<private> gVar: i32;
var<private> gStarN: i32;
var<private> gVolume: f32;
var<private> gIor: f32;
var<private> gSee: f32;
var<private> gYawC: f32;
var<private> gYawS: f32;
var<private> gCamPos: vec3f;
var<private> gCamF: vec3f;
var<private> gCamR: vec3f;
var<private> gCamU: vec3f;

// Bunny space = the network's own: z up, the side view from -x. World: y up.
fn toBunnyDir(q: vec3f) -> vec3f {
  let r = vec3f(gYawC * q.x - gYawS * q.z, q.y, gYawS * q.x + gYawC * q.z);
  return vec3f(-r.z, r.x, r.y);
}
fn toBunny(q: vec3f) -> vec3f { return toBunnyDir(q) / BUNNY_SIZE + BUNNY_C; }
fn fromBunnyDir(n: vec3f) -> vec3f {
  let r = vec3f(n.y, n.z, -n.x);
  return vec3f(gYawC * r.x + gYawS * r.z, r.y, -gYawS * r.x + gYawC * r.z);
}
fn bunnySdf(pos: vec3f) -> f32 { return BUNNY_SIZE * gridSample3(VOL, 0.5 + 0.5 * toBunny(pos)).x; }
fn bunnyNormal(pos: vec3f) -> vec3f { return normalize(fromBunnyDir(volGradient(0.5 + 0.5 * toBunny(pos)))); }
fn pow5(x: f32) -> f32 { let x2 = x * x; return x2 * x2 * x; }

// ---- the stars (Buffer A flies them, bunny space), seen through the glass
fn starAt(i: i32) -> vec3f {
  let P = gridLoad(STATE, vec2i(TX_STAR0 + 2 * i, 0));
  return select(vec3f(1e4), fromBunnyDir((P.xyz - BUNNY_C) * BUNNY_SIZE), P.w > 0.5);
}
fn starsAlong(p: vec3f, rd: vec3f, t: f32) -> vec3f {
  let w = STAR_SIZE * BUNNY_SIZE;
  let r2 = 0.25 * w * w;
  var g = vec3f(0.0);
  for (var i = 0; i < gStarN; i++) {
    let st = starAt(i);
    let e = st - p;
    let tc = dot(e, rd);
    let s = clamp(tc, 0.0, t);
    let d = length(p + s * rd - st);
    let h = sqrt(max(dot(e, e) - tc * tc, 0.0) + r2);
    let sc = w / h * (atan((t - tc) / h) + atan(tc / h));
    g += exp(-GLASS_ABSORB * s) * (STAR_CORE * pow(max(w / (d + w), 0.0), STAR_POW) + STAR_VOLUME * sc);
  }
  return STAR_GLOW * STAR_COLOR * g;
}
fn starsLight(p: vec3f, m: vec3f, rd: vec3f) -> vec3f {
  let c2 = STAR_LIGHT_REACH * STAR_LIGHT_REACH * BUNNY_SIZE * BUNNY_SIZE;
  let f0 = ((1.0 - gIor) / (1.0 + gIor)) * ((1.0 - gIor) / (1.0 + gIor));
  let a2 = STAR_SPEC_ROUGH * STAR_SPEC_ROUGH;
  var e = vec3f(0.0);
  for (var i = 0; i < gStarN; i++) {
    let l = starAt(i) - p;
    let L2 = dot(l, l);
    let L = sqrt(L2) + 1e-6;
    let E = c2 / (L2 + c2);
    let ld = l / L;
    let nl = dot(-m, ld);
    var k = STAR_LIGHT_LEVEL * max(nl, 0.0);
    let hv = normalize(ld - rd);
    let nh = max(dot(-m, hv), 0.0);
    let nv = max(dot(m, rd), 0.05);
    let c = dot(ld, hv);
    let q = nh * nh * (a2 - 1.0) + 1.0;
    let ct2 = 1.0 - gIor * gIor * (1.0 - c * c);
    let F = select(f0 + (1.0 - f0) * pow5(clamp(1.0 - sqrt(max(ct2, 0.0)), 0.0, 1.0)), 1.0, ct2 <= 0.0);
    if (nl > 0.0) { k += STAR_SPEC_LEVEL * F * a2 / (3.14159265 * q * q) / (4.0 * nv); }
    e += exp(-GLASS_ABSORB * L) * (k * E);
  }
  return STAR_GLOW * STAR_COLOR * e;
}

// ---- from Buffer A
fn varRange(k: i32) -> vec2f { return gridLoad(STATE, vec2i(LUT_N, k + 1)).xy; }
fn varQuantile(k: i32, f: f32) -> f32 {
  let u = clamp(f, 0.0, 1.0) * f32(LUT_N) - 0.5;
  let i = clamp(i32(floor(u)), 0, LUT_N - 1);
  return mix(gridLoad(STATE, vec2i(i, k + 1)).x, gridLoad(STATE, vec2i(min(i + 1, LUT_N - 1), k + 1)).x, clamp(u - f32(i), 0.0, 1.0));
}
fn palLut(k: i32, s: f32) -> vec3f {
  let u = clamp(s, 0.0, 1.0) * f32(PLUT_N - 1);
  let i = min(i32(u), PLUT_N - 2);
  return mix(gridLoad(STATE, plutTexel(k, i)).rgb, gridLoad(STATE, plutTexel(k, i + 1)).rgb, u - f32(i));
}

// ---- the room in the palette's colours
fn envPos(dir: vec3f, lod: f32) -> f32 { return palPos(luma(envSample(dir, lod)), varRange(gVar)); }
fn specEnv(dir: vec3f, lod: f32) -> vec3f { return palLut(gVar, envPos(dir, lod)); }

// ---- the checkerboard: a card facing the camera, BG_CARD behind the bunny
fn checkerAt(uv: vec2f, w: f32) -> vec3f {
  let g = 0.5 * uv * CHECKER_N;
  let t = fract(g) - 0.5;
  let e = min(abs(t), 0.5 - abs(t));
  let sg = sign(t) * clamp(e / max(0.25 * w * CHECKER_N, 1e-6), vec2f(0.0), vec2f(1.0));
  return mix(CHECKER_A, CHECKER_B, 0.5 + 0.5 * sg.x * sg.y);
}
struct Card { hit: bool, uv: vec2f, t: f32 };
fn cardHit(p: vec3f, dir: vec3f) -> Card {
  let Lc = length(gCamPos) + BG_CARD;
  let den = dot(dir, gCamF);
  if (den < 0.05) { return Card(false, vec2f(0.0), 0.0); }
  let t = (Lc - dot(p - gCamPos, gCamF)) / den;
  if (t <= 0.0) { return Card(false, vec2f(0.0), 0.0); }
  let h = p + t * dir - gCamPos;
  return Card(true, vec2f(dot(h, gCamR), dot(h, gCamU)) * 18.0 / Lc, t);
}
fn glassEnv(dir: vec3f, lod: f32, path: f32, p: vec3f, cone: f32) -> vec3f {
  let s = envPos(dir, lod);
  var u = path / VOL_PATH;
  u = 1.0 - abs(1.0 - (u - 2.0 * floor(u / 2.0)));
  let volCol = palLut(gVar, u);
  var room = mix(palLut(gVar, s), volCol * mix(1.0, s, VOL_LIGHT), gVolume);
  if (gSee > 0.0) {
    let card = cardHit(p, dir);
    if (card.hit) {
      let base = pow(max(checkerAt(card.uv, max(2.0 / RES.y, cone * card.t * 18.0 / (length(gCamPos) + BG_CARD))), vec3f(0.0)), vec3f(2.2));
      room = mix(room, mix(base, base * volCol, gVolume), gSee);
    }
  }
  return room;
}

// ---- the lamp: an energy-kept disc, glare in 720-line pixels
fn pbrLampDisc(rd: vec3f, c: vec3f, angR: f32, soft: f32) -> f32 {
  let cosT = dot(rd, c);
  if (cosT <= 0.0) { return 0.0; }
  let th = 2.0 * asin(min(0.5 * length(rd - c), 1.0));
  let e = max(soft, 1e-5);
  let t0 = max(0.0, 0.5 - angR / e);
  let h = max(angR - 0.5 * e, 0.0);
  let P = t0 - t0 * t0 * t0 + 0.5 * t0 * t0 * t0 * t0;
  let Q = 0.5 * t0 * t0 - 0.75 * t0 * t0 * t0 * t0 + 0.4 * t0 * t0 * t0 * t0 * t0;
  let area = h * h + 2.0 * e * ((angR - 0.5 * e) * (0.5 - P) + e * (0.15 - Q));
  return (angR * angR / max(area, 1e-12)) * (1.0 - smoothstep(angR - 0.5 * e, angR + 0.5 * e, th));
}
fn pbrGlareHalo(th: f32, cone: f32, coreOnScreen: f32, corePx: f32, knee: f32, level: f32) -> f32 {
  let px = th / max(cone, 1e-9);
  return level * (1.0 - exp(-coreOnScreen / knee)) * pow(max(corePx / (px + corePx), 0.0), GLARE_POW);
}
fn lampSeen(dir: vec3f, cone: f32, w: f32) -> f32 {
  let c = normalize(LAMP_DIR);
  var L = w * LAMP_L * pbrLampDisc(dir, c, LAMP_R, cone);
  L += pbrGlareHalo(max(2.0 * asin(min(0.5 * length(dir - c), 1.0)) - LAMP_R, 0.0),
    cone * RES.y / 720.0, w * LAMP_L, GLARE_CORE_PX, 2.0, GLARE_LEVEL);
  return L;
}

// ---- glass: Fresnel split at the entry, then GLASS_BOUNCES passes inside; every lookup reads the
// mip the pixel's cone covers
fn glassColour(q: vec3f, rdIn: vec3f, n: vec3f, F: f32, spec: vec3f, footIn: f32, turn: f32, pixA: f32) -> vec3f {
  let f0 = ((1.0 - gIor) / (1.0 + gIor)) * ((1.0 - gIor) / (1.0 + gIor));
  let texel = 6.28318531 / envSize().x;
  var col = F * spec;
  var thr = vec3f(1.0 - F);
  var rd = normalize(refract(rdIn, n, 1.0 / gIor));
  var cone = (pixA + (gIor - 1.0) * turn) / gIor;
  var path = 0.0;
  var p = q - n * GLASS_EPS;
  var foot = footIn;
  for (var b = 0; b <= GLASS_BOUNCES; b++) {
    var dir = rd;
    var pl = p;
    var w = thr;
    var co = gIor * cone;
    if (b < GLASS_BOUNCES) {
      var t = 0.0;
      for (var i = 0; i < 64; i++) {
        let d = -bunnySdf(p + t * rd);
        if (d < 1e-4 || t > 2.2 * BUNNY_SIZE) { break; }
        t += d;
      }
      col += thr * starsAlong(p, rd, t);
      thr *= exp(-GLASS_ABSORB * t);
      path += t;
      p += t * rd;
      foot += t * cone;
      let side = normalize(cross(rd, select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(rd.y) < 0.9)));
      // the wall's normal, and again one footprint across the ray: how much it turns there
      var m = vec3f(0.0);
      var m2 = vec3f(0.0);
      for (var j = 0; j < 2; j++) {
        let nn = bunnyNormal(p + select(0.0, foot, j == 1) * side);
        if (j == 0) { m = nn; } else { m2 = nn; }
      }
      let tw = length(m2 - m);
      col += thr * starsLight(p, m, rd);
      let o = refract(rd, -m, gIor);
      w = vec3f(0.0);
      if (dot(o, o) > 0.5) {
        let Fo = f0 + (1.0 - f0) * pow5(clamp(1.0 - dot(o, m), 0.0, 1.0));
        dir = o;
        pl = p;
        co = gIor * cone + (gIor - 1.0) * tw;
        w = thr * (1.0 - Fo);
        thr *= Fo;
      }
      rd = reflect(rd, m);
      cone += 2.0 * tw;
      p -= m * GLASS_EPS;
    }
    if (w.r + w.g + w.b > 0.0) { col += w * glassEnv(dir, log2(max(co / texel, 1.0)), path, pl, co); }
  }
  return col;
}

// ---- one sample
fn background(D: vec3f) -> vec3f {
  // the card, straight on: the frame's own coordinates (2U - R) / R.y from the ray
  let sc = 18.0 * vec2f(dot(D, gCamR), dot(D, gCamU)) / dot(D, gCamF);
  return checkerAt(sc, 2.0 / RES.y);
}
fn renderPixel(D: vec3f) -> vec3f {
  let ro = gCamPos;
  let ob = toBunny(ro);
  var db = toBunnyDir(D) / BUNNY_SIZE;
  db = select(db, vec3f(1e-7), abs(db) < vec3f(1e-7));
  let ta = (BUNNY_LO - ob) / db;
  let tb = (BUNNY_HI - ob) / db;
  let tn = min(ta, tb);
  let tf = max(ta, tb);
  let t0 = max(max(tn.x, tn.y), tn.z);
  let t1 = min(min(tf.x, tf.y), tf.z);
  if (t1 <= max(t0, 0.0)) { return background(D); }
  var tt = max(t0, 0.0);
  var d0 = 1.0;
  var q = ro;
  for (var i = 0; i < 160; i++) {
    q = ro + tt * D;
    d0 = bunnySdf(q);
    if (d0 < 1e-4 || tt > t1) { break; }
    tt += d0;
  }
  if (d0 > 1e-3) { return background(D); }
  // the normal, and again one pixel footprint away along two tangents: the mip to read
  let pixA = 1.0 / (9.0 * RES.y);
  let foot = tt * pixA;
  var N = vec3f(0.0);
  var t1v = vec3f(0.0);
  var t2v = vec3f(0.0);
  var turn = 0.0;
  for (var j = 0; j < 3; j++) {
    let nn = bunnyNormal(q + select(vec3f(0.0), foot * select(t2v, t1v, j == 1), j > 0));
    if (j == 0) {
      N = nn;
      t1v = normalize(cross(N, select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(N.y) < 0.9)));
      t2v = cross(N, t1v);
    } else {
      turn = max(turn, length(nn - N));
    }
  }
  let texel = 6.28318531 / envSize().x;
  let lod = log2(max((2.0 * turn + pixA) / texel, 1.0));
  let r = reflect(D, N);
  let spec = specEnv(r, lod);
  let f0 = ((1.0 - gIor) / (1.0 + gIor)) * ((1.0 - gIor) / (1.0 + gIor));
  let F = f0 + (1.0 - f0) * pow5(clamp(1.0 - dot(N, -D), 0.0, 1.0));
  let lin = glassColour(q, D, N, F, spec, foot, turn, pixA);
  let lamp = lampSeen(r, 2.0 * turn + pixA, F);
  return pow(max(lin + lamp, vec3f(0.0)), vec3f(0.4545));
}

// ---- the bar: a 5x7 pixel font, one int per row (top first), bit 4 the leftmost column.
// Codes: 0-9 the digits, 10 T, 11 R, 12 '.', 13 ' ', 14 S, 15 A, 16 P, 17 E, 18 D
var<private> GLYPHS: array<i32, 133> = array<i32, 133>(
  14, 17, 19, 21, 25, 17, 14,   4, 12, 4, 4, 4, 4, 14,   14, 17, 1, 2, 4, 8, 31,   31, 2, 4, 2, 1, 17, 14,
  2, 6, 10, 18, 31, 2, 2,   31, 16, 30, 1, 1, 17, 14,   6, 8, 16, 30, 17, 17, 14,   31, 1, 2, 4, 8, 8, 8,
  14, 17, 17, 14, 17, 17, 14,   14, 17, 17, 15, 1, 2, 12,   31, 4, 4, 4, 4, 4, 4,   30, 17, 17, 30, 20, 18, 17,
  0, 0, 0, 0, 0, 12, 12,   0, 0, 0, 0, 0, 0, 0,   15, 16, 16, 14, 1, 1, 30,   14, 17, 17, 31, 17, 17, 17,
  30, 17, 17, 30, 16, 16, 16,   31, 16, 16, 30, 16, 16, 31,   28, 18, 17, 17, 17, 18, 28);
// character i of a label: a cell's "TR 1.50" ("TR1.50" when narrow), or the sliders' "STARS n" / "SPEED"
fn labelChar(va: Variant, sp: bool, iIn: i32, lab: i32, num: i32) -> i32 {
  var i = iIn;
  if (lab == 1) {
    switch i { case 0: { return 14; } case 1: { return 10; } case 2: { return 15; } case 3: { return 11; }
      case 4: { return 14; } case 5: { return 13; } default: { return num; } }
  }
  if (lab == 2) {
    switch i { case 0: { return 14; } case 1: { return 16; } case 2: { return 17; } case 3: { return 17; }
      case 4: { return 18; } default: { return 13; } }
  }
  let t = i32(va.ior * 100.0 + 0.5);
  if (!sp && i >= 2) { i++; }
  switch i { case 0: { return 10; } case 1: { return 11; } case 2: { return 13; } case 3: { return (t / 100) % 10; }
    case 4: { return 12; } case 5: { return (t / 10) % 10; } default: { return t % 10; } }
}
fn uiText(q: vec2f, s: f32, n: i32, va: Variant, sp: bool, num: i32, lab: i32) -> f32 {
  if (q.x < 0.0 || q.y < 0.0) { return 0.0; }
  let ci = i32(floor(q.x / s)) / 6;
  if (ci >= n) { return 0.0; }
  var code = 0;
  if (lab < 0) { code = select(num % 10, num / 10, n == 2 && ci == 0); } else { code = labelChar(va, sp, ci, lab, num); }
  let g = floor((q - vec2f(f32(ci) * 6.0 * s, 0.0)) / s);
  if (g.x > 4.0 || g.y > 6.0) { return 0.0; }
  return f32((GLYPHS[code * 7 + 6 - i32(g.y)] >> u32(4 - i32(g.x))) & 1);
}
fn sliderLayer(p: vec2f) -> vec4f {
  let res = RES;
  let k = sliderDrawHit(p, res);
  if (k < 0) { return vec4f(0.0); }
  let s = uiScale(res);
  let b = sliderBox(k, res);
  let sel = gridInput(0u);
  let u = select(posFromSpeed(sel.z), sel.y / f32(STARS_MAX), k == 0);
  let cy = 0.5 * (b.z + b.w);
  let kx = mix(b.x, b.y, clamp(u, 0.0, 1.0));
  let txt = uiText(vec2f(p.x - 3.0 * s, p.y - b.z - 2.0 * s), s, select(5, 7, k == 0), variant(0), true, i32(sel.y + 0.5), k + 1);
  let plate = select(0.0, 0.6, p.x < b.x - 2.0 * s && p.y >= b.z && p.y < b.w);
  let dLine = max(abs(p.y - cy) - s, max(b.x - p.x, p.x - b.y));
  let line = clamp(0.5 - dLine, 0.0, 1.0);
  let knob = clamp(4.0 * s + 0.5 - length(p - vec2f(kx, cy)), 0.0, 1.0);
  var c = mix(vec3f(0.0), vec3f(1.0), txt);
  c = mix(c, select(vec3f(0.45), vec3f(1.0), p.x < kx), line);
  c = mix(c, vec3f(1.0), knob);
  return vec4f(c, max(max(plate, txt), max(line, knob)));
}
fn uiLayer(p: vec2f) -> vec4f {
  let res = RES;
  let k = barCell(p, res);
  if (k < 0) { return sliderLayer(p); }
  let s = uiScale(res);
  let pad = 3.0 * s;
  let h = barHeight(res);
  let hR = barRampHeight(res);
  let cw = res.x / f32(NVAR);
  let lx = p.x - f32(k) * cw;
  let bw = max(1.0, res.y / 270.0);
  let dx = min(select(lx, 1e4, k == 0), select(cw - lx, 1e4, k == NVAR - 1));
  let dy = min(p.y, h - p.y);
  let va = variant(k);
  let ink = select(vec3f(0.42), vec3f(1.0), k == gVar);
  let num = k + 1;
  let nd = select(1, 2, num >= 10);
  let wL = (6.0 * f32(nd) - 1.0) * s + 2.0 * pad;
  var c: vec3f;
  if (p.y >= hR || lx < wL) {
    // above: TR and the IOR, centred; below on the left: the number
    let top = p.y >= hR;
    let sp = cw >= 43.0 * s;
    let n = select(nd, select(6, 7, sp), top);
    let q = select(vec2f(lx, p.y) - pad, vec2f(lx - floor(0.5 * (cw - (6.0 * f32(n) - 1.0) * s)), p.y - hR - 2.0 * s), top);
    c = ink * uiText(q, s, n, va, sp, num, select(-1, 0, top));
  } else {
    // above, the palette over this look's stretch; below, the colours the bunny takes from it
    var f = (lx - wL) / max(cw - wL, 1.0);
    if (p.y < floor(hR * 2.0 / 3.0)) { f = mix(varQuantile(k, f), f, clamp(va.volume, 0.0, 1.0)); }
    c = clamp(pow(max(palLut(k, f), vec3f(0.0)), vec3f(0.4545)), vec3f(0.0), vec3f(1.0));
  }
  if (k == gVar) { c = mix(vec3f(1.0), c, smoothstep(0.0, 1.0, min(dx - 0.5 * bw, dy) - bw)); }
  return vec4f(c, clamp(dx - 0.5 * bw + 0.5, 0.0, 1.0));
}

// The field never hits: the camera is inside the bounds and the whole frame goes through sky().
fn sdf(p: vec3f, time: f32) -> f32 { return 1e4; }
fn sky(rd: vec3f, time: f32, uv: vec2f) -> vec3f {
  let yaw = BUNNY_YAW + BUNNY_TURN * time;
  gYawC = cos(yaw);
  gYawS = sin(yaw);
  let sel = gridInput(0u);
  gVar = clamp(i32(sel.x + 0.5), 0, NVAR - 1);
  let v = variant(gVar);
  gStarN = clamp(i32(sel.y + 0.5), 0, STARS_MAX);
  gVolume = clamp(v.volume, 0.0, 1.0);
  gIor = v.ior;
  gSee = clamp(v.see, 0.0, 1.0);
  // The viewer's orbit replaces the original's mouse drag: it turns round the bunny at the origin.
  gCamPos = cameraEye();
  gCamF = normalize(-gCamPos);
  gCamR = normalize(cross(gCamF, vec3f(0.0, 1.0, 0.0)));
  gCamU = cross(gCamR, gCamF);
  let ui = uiLayer(uv * RES);
  var col = ui.rgb;
  if (ui.a < 1.0) { col = mix(renderPixel(normalize(rd)), ui.rgb, ui.a); }
  col = clamp(col, vec3f(0.0), vec3f(1.0));
  // display values: undo the engine's sRGB encoding (render.tonemap = "none")
  return select(pow((col + 0.055) / 1.055, vec3f(2.4)), col / 12.92, col <= vec3f(0.04045));
}
fn shade(p: vec3f, n: vec3f, rd: vec3f, t: f32, time: f32, uv: vec2f) -> vec3f { return sky(rd, time, uv); }
`;

new ImplicitSurface({
  simulation: bunny,
  sdf: image,
  bounds: { min: [-50, -50, -50], max: [50, 50, 50] },
  maxSteps: 4,
  material: new StandardSurface(),
});
// La basilique Saint-Pierre de la cubemap de Shadertoy, en carte latlong : envSample() la lit.
new DomeLight({ texture: "./examples/environments/st-peters-basilica-blur.hdr" });

// The original's camera: 15 units from the bunny, yaw 3.0 and pitch 0.0133 (its rot2), a long lens
// (1/9 rad over the frame's height).
const rot2 = ([x, y], a) => [x * Math.cos(a) + y * Math.cos(a + 11), x * Math.cos(a + 33) + y * Math.cos(a)];
const eye = [0, 0, 15];
[eye[1], eye[2]] = rot2([eye[1], eye[2]], -0.0133);
[eye[0], eye[2]] = rot2([eye[0], eye[2]], -3.0 - 1.57);
setCamera({ eye, target: [0, 0, 0], fov: 2 * Math.atan(1 / 18) * 180 / Math.PI, projection: "perspective" });

render.backend = "raster";
render.resolution = mobile ? 256 : RES.join("x");
render.environment = true;
render.tonemap = "none";
await setTime(STILL * TC);
await render(1);
// await save("p44-iridescent-bunny.png");
// await video("p44-iridescent-bunny.mp4", { start: 0, end: 12 * TC, fps: 30 });

// Interactif : les étoiles volent en temps réel ; le clavier remplace la barre et les curseurs.
const state = { ...START };
const apply = () => { bunny.inputs = [state.look, state.stars, state.speed, 0]; };
onKey(event => {
  if (event.type !== "down") return;
  const digit = /^(?:Digit|Numpad)([1-6])$/.exec(event.code);
  if (digit) state.look = Number(digit[1]) - 1;
  else if (event.code === "Equal" || event.code === "NumpadAdd") state.stars = Math.min(8, state.stars + 1);
  else if (event.code === "Minus" || event.code === "NumpadSubtract") state.stars = Math.max(0, state.stars - 1);
  else if (event.code === "BracketRight") state.speed = Math.min(1.5, state.speed * 1.5);
  else if (event.code === "BracketLeft") state.speed = Math.max(0.05, state.speed / 1.5);
  else return;
  event.preventDefault();
  apply();
});
onFrame(async ({ elapsed }) => { await setTime((STILL + elapsed) * TC); });
