// Rainbow Spektrum : portage de « Rainbow Spektrum » de Wolle60 (https://www.shadertoy.com/view/ffScDd,
// WTFPL), exporté de MeloMorph. Des barres néon aux couleurs du spectre suivent chacune une bande de
// fréquences (les basses au centre, les aigus aux bords) au-dessus d'un sol de dalles de verre qui les
// reflète et dont les joints s'allument.
// Le son est un vrai générateur par code : l'onglet Sound de l'original (groove électronique en fa
// mineur à 124 BPM : kick, clap, charleston, basse, nappe qui pompe, arpège) devient le mainSound d'un
// SoundShader, calculé sur GPU échantillon par échantillon, sans fin. L'image ne lit pas le son : comme
// l'original, elle calcule le même spectre à partir du même plan de morceau (songSpectrum), un code
// « Common » partagé tel quel par le son et l'image, si bien qu'ils restent synchrones à l'échantillon près.
// MODE "2d" reprend l'image de l'original dans le sky() d'une ImplicitSurface qui ne touche jamais
// (raster, même rendu) ; MODE "3d" en fait une vraie scène : trois rangées de barres néon émissives à des
// profondeurs différentes sur un sol de verre, ombrées en raster par shade()/sky() et éclairées
// physiquement en path tracing (PATH_TRACED), où le sol reflète réellement les barres.
// npm run script -- examples/scripts/rainbow-spektrum.js --out docs/images/rainbow-spektrum
const MODE = "3d";            // "2d" : image de l'original ; "3d" : barres néon et sol de verre en 3D
const PATH_TRACED = false;    // MODE "3d" : path tracing au lieu du raster
const STILL = 30;             // instant de l'image fixe, en secondes (mesure 16 : tous les instruments jouent)
const TC = 24;                // codes temporels USD par seconde
const FPS = 30;
const RESOLUTION = [1280, 720];
const mobile = capabilities()?.mobile === true;

// --- Common : plan du morceau, partagé par le son et l'image -------------------------------------
// Les fonctions de l'original prennent l'instant t ; celles en (bar, x) reçoivent la mesure et le temps
// écoulé depuis son début, que le son calcule exactement à partir de l'indice d'échantillon.
const common = /* wgsl */ `
const BPM = 124.0;
const TAU = 6.28318530718;
// mod() de GLSL (résultat du signe du diviseur) : le % de WGSL tronque vers zéro.
fn gmod(x: f32, y: f32) -> f32 { return x - y * floor(x / y); }
fn beatSec() -> f32 { return 60.0 / BPM; }
fn barSec() -> f32 { return 4.0 * beatSec(); }
fn barOf(t: f32) -> f32 { return floor(t / barSec()); }
// Kick à partir de la mesure 4, pause dans les 4 dernières de chaque cycle de 32 mesures.
fn drumsOn(bar: f32) -> f32 { return select(0.0, 1.0, bar >= 4.0 && gmod(bar, 32.0) < 28.0); }
fn bassOn(bar: f32) -> f32 { return select(0.0, 1.0, bar >= 8.0 && gmod(bar, 32.0) < 28.0); }
fn arpOn(bar: f32) -> f32 { return select(0.0, 1.0, bar >= 12.0); }
// Pompage des nappes contre le kick.
fn pumpAt(bar: f32, x: f32) -> f32 {
  let b = beatSec();
  return select(1.0, 1.0 - 0.65 * exp(-gmod(x, b) / 0.12), drumsOn(bar) > 0.5);
}
// Spectre affiché (0 basses à 1 aigus) : enveloppes des instruments, comme le Common de l'original.
fn songSpectrum(x: f32, t: f32) -> f32 {
  let b = beatSec();
  let bar = barOf(t);
  let xb = t - bar * barSec();
  let dr = drumsOn(bar);
  let kick = dr * exp(-gmod(xb, b) / 0.14);
  let clap = dr * exp(-gmod(xb + b, 2.0 * b) / 0.12);
  let hat = select(0.0, 1.0, bar >= 2.0) * exp(-gmod(xb + 0.5 * b, b) / 0.06);
  let bass = bassOn(bar) * exp(-gmod(xb + 0.5 * b, b) / 0.16);
  let arp = arpOn(bar) * exp(-gmod(xb, 0.25 * b) / 0.08);
  let pad = pumpAt(bar, xb);
  var v = kick * 1.00 * exp(-pow((x - 0.05) / 0.07, 2.0));
  v += bass * 0.85 * exp(-pow((x - 0.18) / 0.09, 2.0));
  v += pad * 0.45 * exp(-pow((x - 0.40) / 0.18, 2.0));
  v += arp * 0.55 * exp(-pow((x - 0.62) / 0.08, 2.0));
  v += clap * 0.70 * exp(-pow((x - 0.55) / 0.15, 2.0));
  v += hat * 0.55 * smoothstep(0.72, 0.92, x);
  return clamp(v * smoothstep(0.0, 2.0, t), 0.0, 1.0);
}
`;

// --- Sound : l'onglet Sound de l'original ---------------------------------------------------------
// Ses phases utilisent le temps écoulé dans la mesure (et non l'instant absolu en f32) : le morceau
// reste juste après des heures de lecture. Son bruit (clap, charleston) vient de noiseAt(samp).
sound = new SoundShader();
sound.code = common + /* wgsl */ `
const KICK_VOL = 0.60;
const CLAP_VOL = 0.20;
const HAT_VOL = 0.05;
const BASS_VOL = 0.30;
const PAD_VOL = 0.10;
const ARP_VOL = 0.07;
const MASTER = 1.3;
// Fa mineur : Fm, Db, Ab, Eb (accords de trois notes et fondamentales de la basse).
const CHORD = array<f32, 12>(65.0, 68.0, 72.0, 61.0, 65.0, 68.0, 68.0, 72.0, 75.0, 63.0, 67.0, 70.0);
const ROOT = array<f32, 4>(41.0, 37.0, 44.0, 39.0);
fn mtof(m: f32) -> f32 { return 440.0 * exp2((m - 69.0) / 12.0); }
fn saw(f: f32, x: f32, n: i32) -> f32 {
  var s = 0.0;
  for (var k = 1; k <= 8; k++) {
    if (k > n) { break; }
    s += sin(TAU * fract(f * f32(k) * x)) / f32(k);
  }
  return s;
}
fn kickAt(bar: f32, x: f32) -> f32 {
  if (drumsOn(bar) < 0.5) { return 0.0; }
  let y = gmod(x, beatSec());
  let ph = 45.0 * y + (140.0 / 35.0) * (1.0 - exp(-35.0 * y));
  return sin(TAU * fract(ph)) * exp(-y * 7.0) * smoothstep(0.0, 0.002, y);
}
fn clapAt(bar: f32, x: f32, samp: i32) -> f32 {
  if (drumsOn(bar) < 0.5) { return 0.0; }
  let y = gmod(x + beatSec(), 2.0 * beatSec());
  let burst = exp(-y * 60.0) + 0.7 * exp(-max(y - 0.012, 0.0) * 60.0) * step(0.012, y)
    + 0.5 * exp(-max(y - 0.024, 0.0) * 18.0) * step(0.024, y);
  return noiseAt(samp) * burst;
}
fn hatAt(bar: f32, x: f32, samp: i32) -> f32 {
  if (bar < 2.0) { return 0.0; }
  let b = beatSec();
  let y = gmod(x + 0.5 * b, b);
  let open = x / b >= 3.5;
  let n = 0.5 * (noiseAt(samp) - noiseAt(samp - 1));
  return n * exp(-y * select(50.0, 12.0, open)) * select(1.0, 1.4, open);
}
fn bassAt(bar: f32, x: f32) -> f32 {
  if (bassOn(bar) < 0.5) { return 0.0; }
  let y = gmod(x + 0.5 * beatSec(), beatSec());
  let f = mtof(ROOT[i32(gmod(bar, 4.0))]);
  let e = smoothstep(0.0, 0.005, y) * exp(-y * 6.0);
  return saw(f, y, 2 + i32(4.0 * exp(-y * 10.0))) * e;
}
fn padAt(bar: f32, x: f32) -> f32 {
  let c = i32(gmod(bar, 4.0));
  var s = 0.0;
  for (var i = 0; i < 3; i++) {
    let f = mtof(CHORD[c * 3 + i]);
    s += saw(f * 0.997, x, 5) + saw(f * 1.003, x, 5);
  }
  return s * 0.25 * smoothstep(0.0, 0.4, x) * pumpAt(bar, x);
}
fn arpAt(bar: f32, x: f32) -> f32 {
  if (arpOn(bar) < 0.5) { return 0.0; }
  let b = beatSec();
  let c = i32(gmod(bar, 4.0));
  let i = i32(gmod(floor(x / b * 4.0), 4.0));
  let m = CHORD[c * 3 + select(0, i, i < 3)] + select(24.0, 12.0, i < 3);
  let y = gmod(x, 0.25 * b);
  let f = mtof(m);
  return sin(TAU * fract(f * y) + 0.8 * sin(TAU * fract(2.0 * f * y)) * exp(-y * 20.0)) * exp(-y * 14.0);
}
fn mainSound(samp: i32, time: f32) -> vec2f {
  // Mesure et temps écoulé depuis son début, à partir de l'indice d'échantillon.
  let barSamples = barSec() * sampleRate();
  let bar = floor(f32(samp) / barSamples);
  let x = max(f32(samp - i32(round(bar * barSamples))) / sampleRate(), 0.0);
  // Écho de l'arpège trois croches plus tôt, dans la mesure précédente au besoin.
  var echoBar = bar;
  var echoX = x - 0.75 * beatSec();
  if (echoX < 0.0) { echoBar -= 1.0; echoX += barSec(); }
  let ar = arpAt(bar, x);
  let arE = arpAt(echoBar, echoX) * 0.4;
  var s = vec2f(KICK_VOL * kickAt(bar, x));
  s += vec2f(0.95, 1.0) * CLAP_VOL * clapAt(bar, x, samp);
  s += vec2f(0.55, 1.0) * HAT_VOL * hatAt(bar, x, samp);
  s += vec2f(BASS_VOL * bassAt(bar, x));
  s += vec2f(1.0, 0.9) * PAD_VOL * padAt(bar, x);
  s += vec2f(1.0, 0.5) * ARP_VOL * ar + vec2f(0.4, 1.0) * ARP_VOL * arE;
  s *= MASTER * smoothstep(0.0, 0.05, time);
  return s / (1.0 + abs(s));
}
`;
await soundtrack(sound);

// --- Barres du spectre (Image de l'original), en unités de l'image d'origine (pixels de 1050 × 592) --
const spectrum = /* wgsl */ `
const XC = 543.0;      // milieu
const YH = 335.0;      // horizon
const PEAK = 228.0;    // plus grande hauteur de barre
const SPAN = 470.0;    // demi-largeur du champ de barres
// Réglages MeloMorph : réaction à la musique 1,3, hauteur, lueur et reflet 1, sol fixe, taille 1.
const GAUDIO = 1.3;
const GH = 1.0;
const GGLOW = 1.0;
const GREFL = 1.0;

fn mmBand(i: f32, time: f32) -> f32 { return songSpectrum((clamp(i, 0.0, 47.0) * 511.0 / 47.0 + 0.5) / 512.0, time); }
fn spec(f: f32, time: f32) -> f32 {
  let x = clamp(f, 0.0, 46.999);
  let i0 = floor(x);
  return mix(mmBand(i0, time), mmBand(i0 + 1.0, time), x - i0);
}
fn h11(n: f32) -> f32 { return fract(sin(n * 12.9898 + 4.1414) * 43758.5453); }
const HUE = array<vec4f, 13>(
  vec4f(80.0, 1.0, 0.16, 0.10), vec4f(190.0, 1.0, 0.42, 0.08), vec4f(300.0, 1.0, 0.70, 0.10), vec4f(400.0, 1.0, 0.88, 0.16),
  vec4f(465.0, 0.60, 1.0, 0.18), vec4f(515.0, 0.18, 1.0, 0.40), vec4f(545.0, 0.18, 0.95, 0.90), vec4f(595.0, 0.28, 0.62, 1.0),
  vec4f(660.0, 0.38, 0.42, 1.0), vec4f(720.0, 0.70, 0.40, 1.0), vec4f(795.0, 0.95, 0.34, 0.95), vec4f(880.0, 1.0, 0.30, 0.70),
  vec4f(990.0, 1.0, 0.28, 0.48));
fn tint(x: f32) -> vec3f {
  var c = HUE[0].yzw;
  for (var i = 0; i < 12; i++) { c = mix(c, HUE[i + 1].yzw, smoothstep(HUE[i].x, HUE[i + 1].x, x)); }
  return c;
}
// Profil des hauteurs : pyramide à épaulements.
fn terr(x: f32) -> f32 { return 12.0 + (PEAK - 12.0) * exp(-pow(max(abs(x - XC) / SPAN * 2.6, 1e-6), 1.25)); }
fn bandOf(xc: f32, hs: f32) -> f32 { return clamp(clamp(abs(xc - XC) / SPAN, 0.0, 1.0) * 44.0 + (hs - 0.5) * 3.0, 0.0, 47.0); }
fn barLevel(xc: f32, hs: f32, time: f32) -> f32 {
  let u = clamp(abs(xc - XC) / SPAN, 0.0, 1.0);
  let v = spec(bandOf(xc, hs), time) * (1.0 + 3.0 * pow(max(u, 1e-6), 1.2));   // aigus relevés
  return clamp(pow(clamp(v * GAUDIO * 1.35, 0.0, 1.3), 0.75), 0.0, 1.15);
}
fn bassLevel(time: f32) -> f32 {
  let b = (mmBand(0.0, time) + mmBand(2.0, time) + mmBand(4.0, time)) / 3.0;
  return clamp(pow(clamp(b * GAUDIO * 1.5, 0.0, 1.2), 0.85), 0.0, 1.0);
}
// Trois rangées de barres décalées (pas, décalage, largeur, intensité).
fn layerSpacing(l: i32) -> vec2f { return select(select(vec2f(8.3, 1.9), vec2f(6.9, 3.1), l == 1), vec2f(5.8, 0.0), l == 0); }
fn layerWidth(l: i32) -> f32 { return select(select(1.1, 1.25, l == 1), 1.45, l == 0); }
fn layerDim(l: i32) -> f32 { return select(select(0.58, 0.78, l == 1), 1.0, l == 0); }
// Barre de la cellule cell d'une rangée : (centre, graine, hauteur).
fn barInfo(l: i32, cell: f32, time: f32) -> vec3f {
  let so = layerSpacing(l);
  let id = cell + f32(l) * 977.0;
  let xc = (cell + 0.5) * so.x + so.y + (h11(id * 1.7) - 0.5) * 1.6;
  let hs = h11(id);
  let lv = barLevel(xc, hs, time);
  let wgt = select(select(0.40 + 0.40 * hs, 0.50 + 0.45 * hs, l == 1), 0.45 + 0.55 * hs, l == 0);
  var H = 3.0 + terr(xc) * wgt * (0.18 + 0.82 * lv * GH);
  if (hs > 0.93) { H *= 1.0 + 0.35 * lv; }
  return vec3f(xc, hs, min(H, PEAK * 1.12));
}
struct BarGlow { core: vec3f, halo: vec3f }
// Couleur d'une rangée en (x, hauteur au-dessus de l'horizon), pxw : largeur d'un pixel.
fn barLayer(l: i32, x: f32, hgt: f32, pxw: f32, time: f32) -> BarGlow {
  var g = BarGlow(vec3f(0.0), vec3f(0.0));
  if (hgt < -1.0) { return g; }
  let so = layerSpacing(l);
  let wd = layerWidth(l);
  let xi = floor((x - so.y) / so.x);
  for (var k = -1; k <= 1; k++) {
    let bar = barInfo(l, xi + f32(k), time);
    let H = bar.z;
    let dx = abs(x - bar.x);
    let prof = 1.0 - smoothstep(wd * 0.70, wd * 1.15 + pxw * 0.5, dx);
    let vert = smoothstep(-0.5, 1.0, hgt) * (1.0 - smoothstep(H - 1.5, H + 0.5, hgt));
    let halo = exp(-dx * dx / (2.0 * 2.2 * 2.2)) * smoothstep(-2.0, 2.0, hgt) * (1.0 - smoothstep(H * 0.6, H + 6.0, hgt)) * 0.10;
    let tc = tint(bar.x);
    let tip = smoothstep(H - 18.0, H, hgt);
    g.core += mix(tc, vec3f(1.0), 0.14 + 0.30 * tip) * prof * vert * (1.15 + 0.35 * tip);
    g.halo += tc * halo;
  }
  g.core *= layerDim(l);
  g.halo *= layerDim(l);
  return g;
}
fn barField(x: f32, hgt: f32, pxw: f32, time: f32) -> vec3f {
  if (hgt < -1.0) { return vec3f(0.0); }
  var acc = vec3f(0.0);
  for (var l = 0; l < 3; l++) {
    let g = barLayer(l, x, hgt, pxw, time);
    acc += g.core + g.halo * GGLOW;
  }
  return acc;
}
`;

// --- MODE "2d" : l'Image de l'original, pixel par pixel ------------------------------------------
const image2d = /* wgsl */ `
const VIEW0 = vec2f(12.0, 10.0);
const VIEW1 = vec2f(1062.0, 602.0);
const RES = vec2f(${RESOLUTION[0].toFixed(1)}, ${RESOLUTION[1].toFixed(1)});

fn image(fragCoord: vec2f, time: f32) -> vec3f {
  let vsz = VIEW1 - VIEW0;
  let s = max(RES.x / vsz.x, RES.y / vsz.y);
  let p = vec2f(fragCoord.x, RES.y - fragCoord.y);
  let w = (p - 0.5 * RES) / s + 0.5 * (VIEW0 + VIEW1);
  if (w.x < VIEW0.x || w.x >= VIEW1.x || w.y < VIEW0.y || w.y >= VIEW1.y) { return vec3f(0.0); }
  let pxw = max(0.5, 0.9 / s);
  let bass = bassLevel(time);
  let dy = w.y - YH;                                  // > 0 : sol
  var col = vec3f(0.006, 0.005, 0.010);
  // Lueur de fond au-dessus de l'horizon : couleur et force suivent le niveau local.
  let lvx = barLevel(w.x, 0.5, time);
  let loc = terr(w.x) / PEAK * (0.30 + 0.70 * lvx * GH);
  let up = max(-dy, 0.0);
  col += tint(w.x) * GGLOW * loc * (0.16 * exp(-up / 70.0) + 0.05 * exp(-up / 190.0)) * step(dy, 2.0);
  if (dy <= 1.0) { col += barField(w.x, -dy, pxw, time); }
  else {
    // Sol : dalles en perspective.
    let cellx = 262.0 * dy / 265.0;
    let fu = fract((w.x - XC) / cellx + 0.5);
    let fv = fract(416.0 / max(dy, 1.0));
    let cellpy = dy * dy / 416.0;
    let ed = min(min(fu, 1.0 - fu) * cellx, min(fv, 1.0 - fv) * cellpy);
    let lw = 1.4 + dy * 0.012;
    let lineMask = 1.0 - smoothstep(lw * 0.5, lw + 0.6 * pxw, ed);
    let bevel = 1.0 - smoothstep(0.0, 10.0, ed);    // chanfrein sombre au bord des dalles
    let tcx = tint(w.x);
    let lvxS = lvx * GH;
    // Reflet des barres, légèrement flou, qui s'estompe vers l'avant.
    let ym = 0.62 * dy;
    let bl = 0.8 + dy * 0.010;
    var rf = vec3f(0.0);
    for (var i = -2; i <= 2; i++) { rf += barField(w.x + f32(i) * bl, ym, pxw + bl, time); }
    rf /= 5.0;
    let gloss = 0.50 + 0.50 * (1.0 - bevel);
    let tile = vec3f(0.012, 0.012, 0.018) + tcx * 0.020 * exp(-dy / 140.0);
    let sheen = smoothstep(0.0, 1.0, fv) * (1.0 - bevel);
    col += tile * (1.0 - 0.5 * bevel) + tcx * 0.03 * sheen * exp(-dy / 170.0) * (0.4 + 0.6 * lvxS);
    col += rf * GREFL * exp(-dy / 110.0) * gloss * 0.95;
    // Large lueur colorée sous les hautes barres.
    col += tcx * GGLOW * (0.12 + 0.5 * lvx * GH) * terr(w.x) / PEAK * 0.55 * exp(-dy / 95.0) * (0.5 + 0.5 * gloss);
    // Joints lumineux, de la couleur du spectre.
    let edgeI = lineMask * (0.42 + 0.60 * bass) * exp(-dy / 380.0) * (0.35 + 0.65 * smoothstep(0.0, 40.0, dy));
    col += tcx * edgeI * GGLOW * 0.45;
    col += tcx * exp(-ed * 0.22) * (1.0 - lineMask) * exp(-dy / 260.0) * GGLOW * (0.07 + 0.16 * bass);
    // Scintillement de l'horizon.
    let sparkle = 0.5 + 0.5 * h11(floor(w.x * 0.55) * 3.1);
    col += tcx * exp(-dy * dy / 3.0) * (0.55 * sparkle + 0.15 * bass) * GGLOW;
  }
  // Débordement doux qui garde la teinte.
  let mx = max(col.r, max(col.g, col.b));
  if (mx > 0.9) { col *= (0.9 + 0.1 * tanh((mx - 0.9) / 0.1)) / mx; }
  return clamp(col, vec3f(0.0), vec3f(1.0));
}

fn sdf(p: vec3f, time: f32) -> f32 { return 1e4; }
fn sky(rd: vec3f, time: f32, uv: vec2f) -> vec3f {
  let col = image(uv * RES, time);
  // Valeurs d'affichage : on annule l'encodage sRGB du moteur (render.tonemap = "none").
  return select(pow((col + 0.055) / 1.055, vec3f(2.4)), col / 12.92, col <= vec3f(0.04045));
}
fn shade(p: vec3f, n: vec3f, rd: vec3f, t: f32, time: f32, uv: vec2f) -> vec3f { return sky(rd, time, uv); }
`;

// --- MODE "3d" : barres néon et sol de verre -----------------------------------------------------
// Un pixel de l'image d'origine vaut K unité : le champ fait 9,4 unités de large et 2,3 de haut. Les
// trois rangées de barres reculent de ROW, la plus sombre au fond ; les dalles mesurent TILE.
const K = 0.01;
const ROW = 0.18;
const FOV = 36;
const EYE = [0, 0.42, 8.4];
const TARGET = [0, 0.78, 0];
const field3d = /* wgsl */ `
const K = ${K};
const FIELD = 540.0;                  // demi-largeur dessinée (pixels de l'original)
const ROW = ${ROW};
const BAR_DEPTH = 0.012;
const TILE = vec2f(0.62, 0.8);
const PIX = ${(2 * Math.tan(FOV * Math.PI / 360) / RESOLUTION[1]).toFixed(7)};   // taille d'un pixel à distance 1
const BAR_GAIN = 0.6;                 // émission des barres (HDR, avant tone mapping)

fn rowZ(l: i32) -> f32 { return -ROW * f32(l); }
fn sdBox(p: vec3f, b: vec3f) -> f32 {
  let d = abs(p) - b;
  return length(max(d, vec3f(0.0))) + min(max(d.x, max(d.y, d.z)), 0.0);
}
// (distance, rangée) des barres ; -1 : sol.
fn scene(p: vec3f, time: f32) -> vec2f {
  var res = vec2f(p.y, -1.0);
  let region = sdBox(p - vec3f(0.0, 1.4, -ROW), vec3f(FIELD * K + 0.03, 1.45, ROW + 0.05));
  if (region > 0.05) { return vec2f(min(res.x, region), -1.0); }
  let x = p.x / K + XC;
  for (var l = 0; l < 3; l++) {
    let slab = abs(p.z - rowZ(l)) - BAR_DEPTH;
    if (slab > 0.03) { if (slab < res.x) { res = vec2f(slab, -1.0); } continue; }
    let so = layerSpacing(l);
    let halfW = layerWidth(l) * 0.9 * K;
    let rel = (x - so.y) / so.x;
    let xi = floor(rel);
    var d = 1e5;
    for (var k = -1; k <= 1; k++) {
      let bar = barInfo(l, xi + f32(k), time);
      if (abs(bar.x - XC) > FIELD) { continue; }
      let h = 0.5 * bar.z * K;
      d = min(d, sdBox(p - vec3f((bar.x - XC) * K, h, rowZ(l)), vec3f(halfW - 0.003, h - 0.003, BAR_DEPTH - 0.003)) - 0.003);
    }
    // Les barres des autres cellules sont au moins une cellule plus loin (moins leur décalage).
    let edge = min(rel - xi, xi + 1.0 - rel) * so.x;
    d = min(d, max((edge + so.x - 0.8 - layerWidth(l)) * K, slab));
    if (d < res.x) { res = vec2f(d, f32(l)); }
  }
  return res;
}
fn sdf(p: vec3f, time: f32) -> f32 { return scene(p, time).x; }

// Barres vues dans les plans des rangées le long d'un rayon (jusqu'à tmax) : halo et liseré
// antialiasé autour des barres que le rayon frôle sans les toucher.
fn rowGlow(ro: vec3f, rd: vec3f, tmax: f32, time: f32) -> vec3f {
  var col = vec3f(0.0);
  if (rd.z > -1e-4) { return col; }
  for (var l = 0; l < 3; l++) {
    let t = (rowZ(l) - ro.z) / rd.z;
    if (t <= 0.0 || t >= tmax) { continue; }
    let q = ro + rd * t;
    let g = barLayer(l, q.x / K + XC, q.y / K, t * PIX / K, time);
    col += g.core * BAR_GAIN + g.halo * GGLOW;
  }
  return col;
}

fn floorColor(p: vec3f, rd: vec3f, t: f32, time: f32) -> vec3f {
  let x = p.x / K + XC;
  let fw = t * PIX;
  let dist = max(p.z, 0.0);                  // devant les barres
  let tcx = tint(x);
  let bass = bassLevel(time);
  let lvx = barLevel(x, 0.5, time);
  let fu = fract(p.x / TILE.x + 0.5);
  let fv = fract(p.z / TILE.y);
  let ed = min(min(fu, 1.0 - fu) * TILE.x, min(fv, 1.0 - fv) * TILE.y);
  let lw = 0.006 + 0.6 * fw;
  let lineMask = 1.0 - smoothstep(lw * 0.5, lw + 0.6 * fw, ed);
  let bevel = 1.0 - smoothstep(0.0, 0.05, ed);
  let gloss = 0.5 + 0.5 * (1.0 - bevel);
  // Reflet des rangées dans le verre, flou qui croît avec la distance parcourue après le sol.
  let r = vec3f(rd.x, -rd.y, rd.z);
  var rf = vec3f(0.0);
  if (r.z < -1e-4) {
    for (var l = 0; l < 3; l++) {
      let tl = (rowZ(l) - p.z) / r.z;
      if (tl <= 0.0) { continue; }
      let q = p + r * tl;
      let g = barLayer(l, q.x / K + XC, q.y / K, ((t + tl) * PIX + 0.02 * tl) / K, time);
      rf += g.core * BAR_GAIN + g.halo * GGLOW;
    }
  }
  let fresnel = 0.04 + 0.96 * pow(1.0 - clamp(-rd.y, 0.0, 1.0), 5.0);
  var col = vec3f(0.012, 0.012, 0.018) * (1.0 - 0.5 * bevel) + tcx * 0.02 * exp(-dist / 1.4);
  col += tcx * 0.03 * smoothstep(0.0, 1.0, fv) * (1.0 - bevel) * exp(-dist / 1.7) * (0.4 + 0.6 * lvx * GH);
  col += rf * GREFL * gloss * (0.25 + 0.5 * fresnel) * exp(-dist / 2.2);
  col += tcx * GGLOW * (0.12 + 0.5 * lvx * GH) * terr(x) / PEAK * 0.55 * exp(-dist / 0.95) * (0.5 + 0.5 * gloss);
  col += tcx * lineMask * (0.42 + 0.60 * bass) * exp(-dist / 6.0) * GGLOW * 0.9;
  col += tcx * exp(-ed / 0.045) * (1.0 - lineMask) * exp(-dist / 2.6) * GGLOW * (0.07 + 0.16 * bass);
  // Scintillement au pied des barres.
  col += tcx * exp(-p.z * p.z / 0.0009) * (0.55 * (0.5 + 0.5 * h11(floor(x * 0.55) * 3.1)) + 0.15 * bass) * GGLOW;
  // Le sol derrière les barres s'éteint vers l'horizon.
  if (p.z < rowZ(2)) { col *= exp((p.z - rowZ(2)) / 2.0); }
  return col + rowGlow(cameraEye(), rd, t, time);
}

// Fond : lueur des barres au-dessus de l'horizon, dans le plan de la première rangée.
fn sky(rd: vec3f, time: f32, uv: vec2f) -> vec3f {
  let ro = cameraEye();
  var col = vec3f(0.006, 0.005, 0.010);
  if (rd.z < -1e-4) {
    let q = ro + rd * (-ro.z / rd.z);
    let x = q.x / K + XC;
    let up = max(q.y / K, 0.0);
    let loc = terr(x) / PEAK * (0.30 + 0.70 * barLevel(x, 0.5, time) * GH);
    col += tint(x) * GGLOW * loc * (0.16 * exp(-up / 70.0) + 0.05 * exp(-up / 190.0));
  }
  return col + rowGlow(ro, rd, 1e9, time);
}

fn shade(p: vec3f, n: vec3f, rd: vec3f, t: f32, time: f32, uv: vec2f) -> vec3f {
  let hit = scene(p, time);
  if (hit.y < 0.0) { return floorColor(p, rd, t, time); }
  let l = i32(hit.y);
  let g = barLayer(l, p.x / K + XC, p.y / K, t * PIX / K, time);
  // Les faces ne s'éteignent pas sur les bords du profil : la barre est un tube de néon.
  return max(g.core, tint(p.x / K + XC) * 0.4 * layerDim(l)) * BAR_GAIN + g.halo * GGLOW;
}

// Path tracer : émission (xyz) et matière (w : 1 barre, 0 sol de verre aux joints lumineux).
fn attributes(p: vec3f, time: f32) -> vec4f {
  let hit = scene(p, time);
  let x = p.x / K + XC;
  if (hit.y >= 0.0) {
    let g = barLayer(i32(hit.y), x, p.y / K, 1.0, time);
    return vec4f(max(g.core, tint(x) * 0.4 * layerDim(i32(hit.y))) * BAR_GAIN * 1.5, 1.0);
  }
  let fu = fract(p.x / TILE.x + 0.5);
  let fv = fract(p.z / TILE.y);
  let ed = min(min(fu, 1.0 - fu) * TILE.x, min(fv, 1.0 - fv) * TILE.y);
  let joint = 1.0 - smoothstep(0.004, 0.009, ed);
  return vec4f(tint(x) * joint * (0.42 + 0.60 * bassLevel(time)) * exp(-max(p.z, 0.0) / 3.8) * 0.45, 0.0);
}
`;

const flat = MODE === "2d";
const pathTraced = !flat && PATH_TRACED;
// Path tracer : verre sombre et poli pour le sol, néons émissifs pour les barres.
attribute = new Geompropvalue("vector4");
attribute.geomprop = "sdf";
glowColor = new Convert("ND_convert_vector4_color3");
glowColor.in = attribute.out;
channels = new Separate4("ND_separate4_vector4");
channels.in = attribute.out;
roughness = new Ifgreater("float");
roughness.value1 = channels.outw;
roughness.value2 = 0.5;
roughness.in1 = 0.5;
roughness.in2 = 0.14;
glass = new StandardSurface();
glass.base_color = [0.01, 0.01, 0.015];
glass.specular = 0.6;
glass.specular_roughness = roughness.out;
glass.emission = 1;
glass.emission_color = glowColor.out;

// La caméra reste dans les bornes : tout l'écran passe par shade() et sky().
spectrumField = new ImplicitSurface({
  sdf: common + spectrum + (flat ? image2d : field3d),
  bounds: flat ? { min: [-50, -50, -50], max: [50, 50, 50] } : { min: [-30, -0.5, -40], max: [30, 6, 15] },
  maxSteps: flat ? 4 : 200,
  precision: 0.0004,
  material: glass,
});

if (flat) {
  setCamera({ eye: [0, 0, 0], target: [0, 0, -1], fov: 60, projection: "perspective" });
} else {
  // Lent balancement de la caméra sur un cycle du morceau (32 mesures), répété pendant 10 minutes.
  const cycle = 32 * 4 * 60 / 124;
  for (let t = 0; t <= 600 + 1e-9; t += 2) {
    const a = 2 * Math.PI * t / cycle;
    setCamera({
      eye: [EYE[0] + 1.4 * Math.sin(a), EYE[1] + 0.12 * Math.sin(2 * a), EYE[2] - 0.6 * Math.sin(a) ** 2],
      target: TARGET, fov: FOV, near: 0.05, far: 200, projection: "perspective",
    });
    await addCameraKeyframe(t * TC);
  }
  if (pathTraced) render.environment = false;
  grade = pathTraced ? new LensShader() : new ImageShader();
  grade.bloomStrength = 0.8;
  grade.bloomThreshold = 1.2;
  grade.vignette = 0.3;
  await postprocess(grade.out);
}
render.backend = pathTraced ? "pathtracing" : "raster";
render.resolution = mobile ? 256 : RESOLUTION.join("x");
render.tonemap = flat ? "none" : "acesFilmic";
render.denoise = pathTraced;
if (pathTraced) render.depth = 4;
await setTime(STILL * TC);
if (!flat) await setCameraTime(STILL * TC);
await render(pathTraced ? 128 : 1);
// Exports (décommenter) : image de l'instant courant, puis 32 mesures (un cycle du morceau) en vidéo, avec le son.
// await save(`rainbow-spektrum-${MODE}${pathTraced ? "-pt" : ""}.png`);
// await video(`rainbow-spektrum-${MODE}.mp4`, { start: 0, end: 32 * 4 * 60 / 124 * TC, fps: FPS });
