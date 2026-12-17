// Saxophone de lumière : scène originale d'après « BODVEIZR.mod(tracker) » d'objreader
// (https://www.shadertoy.com/view/fclfW8, CC BY-NC-SA 4.0) : un saxophone doré flotte devant un fond
// « bokeh » bleu nuit et pourpre, traversé de faisceaux et de poussières lumineuses, et une portée
// ondulante sort de son pavillon en émettant une lumière chaude.
// Le saxophone joue la mélodie de Korobeiniki (examples/music/korobeiniki.musicxml) : la portée défile
// à vitesse constante depuis le pavillon, et chaque note y naît à l'instant exact où elle est jouée,
// posée à sa hauteur (clé de sol, lignes supplémentaires, dièses) et dessinée selon sa figure (double
// croche, croche, noire, blanche, ronde, pointée ou non, hampe montante ou descendante) ; les barres de
// mesure défilent avec elle. La portée ondule et roule sur elle-même, les notes en suivent les vagues.
// Le pavillon s'illumine à chaque attaque, et un shader de son joue la mélodie au saxophone alto de
// la bibliothèque du moteur (anche conique synthétisée), élargi par une première réflexion.
// Tout est un seul ImplicitSurface WGSL : le champ (saxophone + portée), un ombrage propre en raster
// (shade/sky, à la manière d'un shader Shadertoy) et des attributs de matériau pour le path tracer,
// où la portée lumineuse éclaire physiquement le saxophone.
// npm run script -- examples/scripts/saxophone-notes.js --out docs/images/saxophone-notes
const MODE = "raster";        // "raster" : temps réel (ombrage du shader) ; "still" : image en path tracing
const SPEED = 0.8;            // défilement de la portée, en unités par seconde
const LIFE = 6;               // secondes de musique visibles sur la portée
const SPACE = 0.045;          // interligne de la portée (une noire mesure environ 0,16 unité)
const FPS = 30;
const TC = 24;                // codes temporels USD par seconde
const STILL = 9.6;            // instant de l'image fixe, en secondes
const RESOLUTION = [1280, 720];
const mobile = capabilities()?.mobile === true;

// --- Partition : figure de chaque note d'après sa durée en temps -----------------------------------
const score = await scoreImage("./examples/music/korobeiniki.musicxml", { animation: true });
const music = score.animation;
const notes = [...music.notes].sort((a, b) => a.time - b.time || a.midi - b.midi);
const beat = 60 / music.tempo;
const FIGURES = ["double croche", "croche", "noire", "blanche", "ronde"];
// Figure 0 à 4 (double croche à ronde), pointée quand la durée vaut une fois et demie la figure.
const figureOf = note => {
  const beats = note.duration / beat;
  let best = { figure: 2, dotted: false, error: Infinity };
  for (let figure = 0; figure < FIGURES.length; figure++) {
    for (const dotted of [false, true]) {
      const error = Math.abs(Math.log(beats / (0.25 * 2 ** figure * (dotted ? 1.5 : 1))));
      if (error < best.error) best = { figure, dotted, error };
    }
  }
  return best;
};
// Position en clé de sol, en demi-interlignes au-dessus de la ligne du milieu (si 4) ; une hauteur
// sans nom naturel s'écrit sur le degré inférieur avec un dièse, comme le sol♯ de la partition.
const DEGREES = [0, 0, 1, 1, 2, 3, 3, 4, 4, 5, 5, 6];
const SHARP = [0, 1, 0, 1, 0, 0, 1, 0, 1, 0, 1, 0];
const stepOf = midi => 7 * (Math.floor(midi / 12) - 1) + DEGREES[midi % 12] - (7 * 4 + 6);
const counts = new Map();
const figures = notes.map(figureOf);
const steps = notes.map(note => stepOf(note.midi));
// Deux croches qui se partagent un temps sont liées par une barre, avec une seule direction de hampe
// (vers le bas si la paire est en moyenne sur la ligne du milieu ou au-dessus).
const plain = k => figures[k].figure === 1 && !figures[k].dotted;
const pairs = new Set(notes.flatMap((note, k) => {
  const onBeat = Math.abs(note.time / beat - Math.round(note.time / beat)) < 0.01;
  return k + 1 < notes.length && plain(k) && plain(k + 1) && onBeat
    && Math.abs(notes[k + 1].time - note.time - beat / 2) < 0.01 ? [k] : [];
}));
const table = notes.map((note, k) => {
  const { figure, dotted } = figures[k];
  const label = `${FIGURES[figure]}${dotted ? " pointée" : ""}`;
  counts.set(label, (counts.get(label) ?? 0) + 1);
  const first = pairs.has(k), second = pairs.has(k - 1);
  const stemDown = (first ? (steps[k] + steps[k + 1]) / 2 : second ? (steps[k - 1] + steps[k]) / 2 : steps[k]) >= 0;
  // Bits : 1 dièse, 2 hampe descendante, 4 première croche d'une paire liée, 8 seconde.
  const bits = SHARP[note.midi % 12] + (stemDown ? 2 : 0) + (first ? 4 : 0) + (second ? 8 : 0);
  return `vec4f(${note.time.toFixed(4)}, ${figure + (dotted ? 0.5 : 0)}, ${steps[k]}, ${bits})`;
});
const end = Math.max(...notes.map(note => note.time + note.duration));
log(`Korobeiniki au saxophone : ${notes.length} notes en ${end.toFixed(1)} s à ${music.tempo} à la noire, ${pairs.size} paires de croches liées ; ` +
  [...counts].map(([label, count]) => `${count} ${count > 1 ? label.split(" ").map(word => `${word}s`).join(" ") : label}`).join(", ") + ".");

// --- Pose du saxophone : repère local (corps vertical, clés vers +z) incliné puis tourné ------------
const ROLL = 0.3;                // inclinaison : le bec part vers la gauche
const YAW = -0.55;               // rotation : le pavillon se tourne vers la caméra
const ORIGIN = [-1.3, -0.05, 0];
const pose = ([x, y, z]) => {
  const x1 = Math.cos(ROLL) * x - Math.sin(ROLL) * y, y1 = Math.sin(ROLL) * x + Math.cos(ROLL) * y;
  return [Math.cos(YAW) * x1 + Math.sin(YAW) * z, y1, -Math.sin(YAW) * x1 + Math.cos(YAW) * z];
};
const vec = v => `vec3f(${v.map(x => x.toFixed(5)).join(", ")})`;
// Culasse recourbée : arc de rayon 0,6 qui part du bas de la culasse (angle π) et tourne vers la
// droite jusqu'à CURVE_END, où commence le pavillon dans le prolongement de la courbe.
const CURVE_END = Math.PI - 0.9;
const BELL_C = [0.94 + 0.6 * Math.cos(CURVE_END), -0.72 + 0.6 * Math.sin(CURVE_END), 0];
const BELL_D = [Math.sin(CURVE_END), -Math.cos(CURVE_END), 0];
const BELL_L = 0.45;
const mouthLocal = BELL_C.map((c, i) => c + BELL_D[i] * (BELL_L - 0.12));
const MOUTH = pose(mouthLocal).map((v, i) => v + ORIGIN[i]);
const BLOW = pose(BELL_D);
const columns = [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map(pose);
// Inverse de la rotation (transposée) : ses colonnes sont les lignes de la pose.
const inverse = [0, 1, 2].map(row => columns.map(column => column[row]));

// Portée : sort du pavillon selon son axe (BLOW) et s'incurve vers FLOW sur une longueur BEND ;
// ses ondulations s'ajoutent dans le shader. La boîte englobe le chemin et ses écarts possibles
// (vagues, roulis, notes et hampes).
const unit = v => v.map(x => x / Math.hypot(...v));
const FLOW = unit([1, 0.42, 0.08]);
const BEND = 0.35;
const S_MAX = SPEED * LIFE;
const staffPath = s => {
  const e = 1 - Math.exp(-s / BEND);
  return MOUTH.map((m, i) => m + BLOW[i] * BEND * e + FLOW[i] * (s - BEND * e));
};
const staffPoints = Array.from({ length: 41 }, (_, i) => staffPath(S_MAX * i / 40));
const staffMin = [0, 1, 2].map(i => Math.min(...staffPoints.map(point => point[i])) - 0.45);
const staffMax = [0, 1, 2].map(i => Math.max(...staffPoints.map(point => point[i])) + 0.45);

const wgsl = /* wgsl */ `
const PI = 3.14159265;
const COUNT = ${notes.length}u;
const SEARCH = ${Math.ceil(Math.log2(notes.length + 1))};
// Une note par ligne : instant (s), figure (0 double croche … 4 ronde, +0,5 pointée), position sur
// la portée en demi-interlignes au-dessus de la ligne du milieu, bits (1 dièse, 2 hampe descendante,
// 4 première croche d'une paire liée, 8 seconde).
const NOTES = array<vec4f, ${notes.length}>(${table.join(",\n  ")});
const SAX_T = ${vec(ORIGIN)};
const SAX_INV = mat3x3f(${inverse.map(vec).join(", ")});
const MOUTH = ${vec(MOUTH)};     // départ de la portée, un peu en retrait dans le pavillon
const BLOW = ${vec(BLOW)};       // axe du pavillon
// Portée.
const FLOW = ${vec(FLOW)};
const BEND = ${BEND.toFixed(3)};
const SPEED = ${SPEED.toFixed(3)};
const S_MAX = ${S_MAX.toFixed(3)};
const SPACE = ${SPACE.toFixed(4)};
const LINE = ${(SPACE * 0.05).toFixed(5)};            // rayon des lignes
const NOTE_SCALE = ${(SPACE / 0.1).toFixed(4)};       // glyphes dessinés pour un interligne de 0,1
const REACH = ${(0.25 * SPACE / 0.1 + 0.02).toFixed(4)}; // portée horizontale d'un glyphe autour de sa tête
const BEAM = ${(SPEED * beat / 2 + 0.01).toFixed(4)};      // longueur d'une barre de croches
const STAFF_C = ${vec(staffMin.map((v, i) => (v + staffMax[i]) / 2))};
const STAFF_H = ${vec(staffMin.map((v, i) => (staffMax[i] - v) / 2))};

// Saxophone, repère local.
const BODY_A = vec3f(0.0, 0.95, 0.0);    // haut du corps (départ du bocal)
const BODY_B = vec3f(0.0, -0.72, 0.0);   // bas du corps (départ de la culasse)
const BOW_C = vec3f(0.17, -0.72, 0.0);
const CURVE_C = vec3f(0.94, -0.72, 0.0);
const CURVE_END = ${CURVE_END.toFixed(5)};
const BELL_C = ${vec(BELL_C)};
const BELL_D = ${vec(BELL_D)};
const BELL_L = ${BELL_L.toFixed(3)};
const BELL_RIM = 0.27;
const NECK_C = vec3f(-0.3, 0.95, 0.0);
const NECK_END = vec3f(${(-0.3 + 0.3 * Math.cos(1.4)).toFixed(5)}, ${(0.95 + 0.3 * Math.sin(1.4)).toFixed(5)}, 0.0);
const LIP_DIR = vec3f(${(-Math.sin(1.4)).toFixed(5)}, ${Math.cos(1.4).toFixed(5)}, 0.0);
const BOX_C = vec3f(0.3, 0.17, 0.0);
const BOX_H = vec3f(0.9, 1.25, 0.34);

fn rot2(a: f32) -> mat2x2f { let c = cos(a); let s = sin(a); return mat2x2f(c, s, -s, c); }
fn hash1(n: f32) -> f32 { return fract(sin(n * 127.1 + 11.7) * 43758.5453); }
fn hash2(p: vec2f) -> vec2f {
  return fract(sin(vec2f(dot(p, vec2f(127.1, 311.7)), dot(p, vec2f(269.5, 183.3)))) * 43758.5453);
}
fn smin(a: f32, b: f32, k: f32) -> f32 { let h = max(k - abs(a - b), 0.0); return min(a, b) - h * h * 0.25 / k; }
fn sdBox(p: vec3f, b: vec3f) -> f32 {
  let d = abs(p) - b;
  return length(max(d, vec3f(0.0))) + min(max(d.x, max(d.y, d.z)), 0.0);
}
fn sdBox2(p: vec2f, b: vec2f) -> f32 { let d = abs(p) - b; return length(max(d, vec2f(0.0))) + min(max(d.x, d.y), 0.0); }
fn sdSeg(p: vec2f, a: vec2f, b: vec2f) -> vec2f {
  let pa = p - a;
  let ba = b - a;
  let h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return vec2f(length(pa - ba * h), h);
}
fn sdEllipse(p: vec2f, r: vec2f) -> f32 { let k0 = length(p / r); let k1 = length(p / (r * r)); return k0 * (k0 - 1.0) / k1; }
// Cône arrondi d'Inigo Quilez, de a (rayon r1) à b (rayon r2).
fn sdRoundCone(p: vec3f, a: vec3f, b: vec3f, r1: f32, r2: f32) -> f32 {
  let ba = b - a;
  let l2 = dot(ba, ba);
  let rr = r1 - r2;
  let a2 = l2 - rr * rr;
  let il2 = 1.0 / l2;
  let pa = p - a;
  let y = dot(pa, ba);
  let z = y - l2;
  let xv = pa * l2 - ba * y;
  let x2 = dot(xv, xv);
  let y2 = y * y * l2;
  let z2 = z * z * l2;
  let k = sign(rr) * rr * rr * x2;
  if (sign(z) * a2 * z2 > k) { return sqrt(x2 + z2) * il2 - r2; }
  if (sign(y) * a2 * y2 < k) { return sqrt(x2 + y2) * il2 - r1; }
  return (sqrt(x2 * a2 * il2) + y * rr) * il2 - r1;
}
// Tube courbe dans le plan XY : arc de centre c et de rayon R entre les angles a0 et a1, de rayon
// de section r0 à r1.
fn arcTube(q: vec3f, c: vec3f, R: f32, a0: f32, a1: f32, r0: f32, r1: f32) -> f32 {
  let w = q.xy - c.xy;
  let ang = atan2(w.y, w.x);
  if (ang >= a0 && ang <= a1) {
    return length(vec2f(length(w) - R, q.z - c.z)) - mix(r0, r1, (ang - a0) / (a1 - a0));
  }
  let e0 = c + vec3f(cos(a0), sin(a0), 0.0) * R;
  let e1 = c + vec3f(cos(a1), sin(a1), 0.0) * R;
  return min(length(q - e0) - r0, length(q - e1) - r1);
}
// Coupelle de clé : disque d'axe dir centré en c.
fn sdCup(q: vec3f, c: vec3f, dir: vec3f, radius: f32) -> f32 {
  let w = q - c;
  let h = dot(w, dir);
  let d = vec2f(length(w - dir * h) - radius, abs(h) - 0.011);
  return min(max(d.x, d.y), 0.0) + length(max(d, vec2f(0.0))) - 0.004;
}
fn bodyRadius(y: f32) -> f32 { return mix(0.115, 0.05, clamp((y - BODY_B.y) / (BODY_A.y - BODY_B.y), 0.0, 1.0)); }
fn bellRadius(s: f32) -> f32 { return 0.14 + 0.02 * s + (BELL_RIM - 0.16) * s * s * s * sqrt(s); }

// Pavillon : coque mince de révolution autour de BELL_D, ouverte, bordée d'un jonc.
fn sdBell(q: vec3f) -> f32 {
  let w = q - BELL_C;
  let h = dot(w, BELL_D);
  let radial = length(w - BELL_D * h);
  let s = clamp(h / BELL_L, 0.0, 1.0);
  let slope = (0.02 + (BELL_RIM - 0.16) * 3.5 * s * s * sqrt(s)) / BELL_L;
  var d = abs(radial - bellRadius(s)) / sqrt(1.0 + slope * slope) - 0.008;
  d = max(d, max(-h, h - BELL_L));
  return min(d, length(vec2f(radial - BELL_RIM, h - BELL_L)) - 0.014);
}

// (distance, matière) : 0 laiton, 1 nacre des touches, 2 bec en ébonite.
fn saxLocal(q: vec3f) -> vec2f {
  var gold = sdRoundCone(q, BODY_B, BODY_A, 0.115, 0.05);
  gold = smin(gold, arcTube(q, BOW_C, 0.17, -PI, 0.0, 0.115, 0.13), 0.03);
  gold = smin(gold, arcTube(q, CURVE_C, 0.6, CURVE_END, PI, 0.14, 0.13), 0.03);
  gold = smin(gold, sdBell(q), 0.04);
  gold = smin(gold, arcTube(q, NECK_C, 0.3, 0.0, 1.4, 0.05, 0.032), 0.02);
  // Ligature du bec.
  gold = min(gold, sdRoundCone(q, NECK_END + LIP_DIR * 0.07, NECK_END + LIP_DIR * 0.1, 0.037, 0.035));
  // Tringles le long du corps.
  let yc = clamp(q.y, -0.6, 0.78);
  for (var k = 0; k < 2; k++) {
    let phi = select(-0.6, 0.65, k == 0);
    let rod = vec3f(sin(phi), 0.0, cos(phi)) * (bodyRadius(yc) + 0.03) + vec3f(0.0, yc, 0.0);
    gold = min(gold, length(q - rod) - 0.0075);
  }
  // Clés du corps : huit coupelles, alternativement de face (touche nacrée) et de flanc.
  let index = clamp(round((q.y + 0.52) / 0.17), 0.0, 7.0);
  let yk = -0.52 + index * 0.17;
  let front = fract(index * 0.5) < 0.25;
  let phi = select(1.25, 0.0, front);
  let dir = vec3f(sin(phi), 0.0, cos(phi));
  let cupC = vec3f(0.0, yk, 0.0) + dir * (bodyRadius(yk) + 0.012);
  gold = min(gold, sdCup(q, cupC, dir, 0.042));
  var pearl = 1e5;
  if (front) { pearl = length(q - cupC - dir * 0.006) - 0.03; }
  // Grandes clés de la culasse.
  for (var k = 0; k < 2; k++) {
    let a = select(2.95, 2.55, k == 0);
    let c = CURVE_C + vec3f(cos(a), sin(a), 0.0) * 0.6 + vec3f(0.0, 0.0, 0.145);
    gold = min(gold, sdCup(q, c, vec3f(0.0, 0.0, 1.0), 0.052));
  }
  let mouthpiece = sdRoundCone(q, NECK_END, NECK_END + LIP_DIR * 0.2, 0.033, 0.021);
  var res = vec2f(gold, 0.0);
  if (pearl < res.x) { res = vec2f(pearl, 1.0); }
  if (mouthpiece < res.x) { res = vec2f(mouthpiece, 2.0); }
  return res;
}

fn sax(p: vec3f) -> vec2f {
  let q = SAX_INV * (p - SAX_T);
  let b = sdBox(q - BOX_C, BOX_H);
  if (b > 0.1) { return vec2f(b, 0.0); }
  return saxLocal(q);
}

// --- Portée ondulante et notes ------------------------------------------------------------------
// Crochet de croche, attaché en haut de la hampe : s'écarte puis retombe en s'affinant.
fn sdFlag(q: vec2f) -> f32 {
  let s1 = sdSeg(q, vec2f(0.0, 0.0), vec2f(0.03, -0.055));
  let s2 = sdSeg(q, vec2f(0.03, -0.055), vec2f(0.072, -0.115));
  let s3 = sdSeg(q, vec2f(0.072, -0.115), vec2f(0.06, -0.205));
  return min(min(s1.x - mix(0.017, 0.014, s1.y), s2.x - mix(0.014, 0.011, s2.y)), s3.x - mix(0.011, 0.004, s3.y));
}
// Dièse : deux traits verticaux et deux barres épaisses obliques.
fn sdSharp(q: vec2f) -> f32 {
  let bars = sdBox2(vec2f(abs(q.x) - 0.022, q.y + 0.004), vec2f(0.006, 0.115));
  let slant = vec2f(q.x, q.y - 0.3 * q.x);
  return min(bars, sdBox2(vec2f(slant.x, abs(slant.y) - 0.035), vec2f(0.05, 0.011)));
}
// Glyphe plan d'une figure, tête centrée à l'origine, pour un interligne de 0,1. La hampe monte à
// droite de la tête, ou descend à sa gauche ; flag : crochet (croche qui n'est pas liée à sa voisine).
fn sdGlyph(q: vec2f, figure: f32, down: bool, sharp: bool, dotLift: f32, flag: bool) -> f32 {
  var d: f32;
  if (figure > 3.5) {
    // Ronde : tête large, jour oblique.
    d = max(sdEllipse(q, vec2f(0.078, 0.052)), -sdEllipse(rot2(0.55) * q, vec2f(0.026, 0.04)));
  } else {
    let head = rot2(-0.38) * q;
    d = sdEllipse(head, vec2f(0.062, 0.043));
    // Blanche : tête évidée.
    if (figure > 2.5) { d = max(d, -sdEllipse(rot2(-0.25) * head, vec2f(0.047, 0.017))); }
    let r = select(q, vec2f(q.x + 0.117, -q.y), down);
    d = min(d, sdBox2(r - vec2f(0.0585, 0.17), vec2f(0.0065, 0.17)));
    if (figure < 1.5 && flag) { d = min(d, sdFlag(r - vec2f(0.0585, 0.34))); }
    if (figure < 0.5) { d = min(d, sdFlag(r - vec2f(0.0585, 0.265))); }
  }
  // Point de prolongation, dans l'interligne au-dessus quand la tête est sur une ligne.
  if (fract(figure) > 0.25) { d = min(d, length(q - vec2f(select(0.115, 0.13, figure > 3.5), dotLift)) - 0.019); }
  if (sharp) { d = min(d, sdSharp(q + vec2f(0.17, 0.0))); }
  return d;
}

// Centre de la portée à l'abscisse s : elle sort du pavillon selon son axe, s'incurve vers FLOW et
// ondule, de plus en plus loin du pavillon, en vagues qui s'éloignent de lui.
fn staffCenter(s: f32, time: f32) -> vec3f {
  let e = 1.0 - exp(-s / BEND);
  let wave = smoothstep(0.0, 1.2, s);
  return MOUTH + BLOW * (BEND * e) + FLOW * (s - BEND * e)
    + vec3f(0.0, 0.12 * sin(2.3 * s - 2.1 * time), 0.1 * sin(1.4 * s - 1.5 * time + 1.0)) * wave;
}
// Échelle locale : la portée naît étroite dans le pavillon et s'amenuise au bout de sa course.
fn staffScale(s: f32) -> f32 { return (0.3 + 0.7 * smoothstep(0.0, 0.8, s)) * (1.0 - smoothstep(S_MAX - 1.2, S_MAX, s)); }

// Coordonnées dans le repère de la portée : abscisse x (0 au pavillon), hauteur v sur la portée et
// profondeur w. Trois pas de Newton trouvent le point le plus proche du centre ; le plan de la
// portée fait face à la caméra puis roule autour de la courbe.
fn staffCoords(p: vec3f, time: f32) -> vec3f {
  var s = max(dot(p - MOUTH, FLOW), 0.0);
  for (var k = 0; k < 3; k++) {
    let c = staffCenter(s, time);
    let chord = staffCenter(s + 0.01, time) - staffCenter(s - 0.01, time);
    s = clamp(s + 0.02 * dot(p - c, chord) / dot(chord, chord), 0.0, S_MAX);
  }
  let c = staffCenter(s, time);
  let t = normalize(staffCenter(s + 0.01, time) - staffCenter(s - 0.01, time));
  let n0 = normalize(cross(vec3f(0.0, 0.0, 1.0), t));
  let b0 = cross(t, n0);
  let roll = 0.25 * sin(1.1 * s - 1.3 * time) * smoothstep(0.0, 1.2, s);
  let n = n0 * cos(roll) + b0 * sin(roll);
  let b = b0 * cos(roll) - n0 * sin(roll);
  let d = p - c;
  return vec3f(s + dot(d, t), dot(d, n), dot(d, b));
}

// Première note émise à l'instant t0 ou après (recherche dichotomique, notes triées par instant).
fn firstNote(t0: f32) -> u32 {
  var lo = 0u;
  var hi = COUNT;
  for (var k = 0; k < SEARCH; k++) {
    if (lo < hi) {
      let mid = (lo + hi) / 2u;
      if (NOTES[mid].x < t0) { lo = mid + 1u; } else { hi = mid; }
    }
  }
  return lo;
}

// (distance, matière, âge) : 3 note, 4 ligne de portée. Une note jouée à l'instant t0 est à
// l'abscisse SPEED × (time − t0) : seules les notes proches de x sont mesurées (avec la barre qui
// lie une croche à la suivante, plus près du pavillon).
fn staffField(p: vec3f, time: f32) -> vec3f {
  let box = sdBox(p - STAFF_C, STAFF_H);
  if (box > 0.2) { return vec3f(box, 4.0, 0.0); }
  let l = staffCoords(p, time);
  let x = l.x;
  let v = l.y;
  let w = l.z;
  let gap = SPACE * staffScale(clamp(x, 0.0, S_MAX));
  let outside = max(-x, x - S_MAX);
  let k = clamp(round(v / gap), -2.0, 2.0);
  var res = vec3f(max(length(vec2f(v - k * gap, w)) - LINE * gap / SPACE, outside), 4.0, 0.0);
  var i = firstNote(time - (x + REACH + BEAM) / SPEED);
  for (var m = 0; m < 10; m++) {
    if (i >= COUNT) { break; }
    let note = NOTES[i];
    if (note.x > time || note.x > time - (x - REACH) / SPEED) { break; }
    let age = time - note.x;
    let xi = SPEED * age;
    let scale = staffScale(xi);
    if (scale > 0.002) {
      let size = NOTE_SCALE * scale;
      let q = vec3f(x - xi, v - 0.5 * note.z * SPACE * scale, w) / size;
      let onLine = fract(abs(note.z) * 0.5) < 0.25;
      let bits = u32(note.w);
      let down = (bits & 2u) != 0u;
      // La barre n'apparaît qu'une fois la seconde croche jouée ; jusque-là, la première a son crochet.
      let next = NOTES[min(i + 1u, COUNT - 1u)];
      let beamed = (bits & 4u) != 0u && next.x <= time;
      var glyph = sdGlyph(q.xy, note.y, down, (bits & 1u) != 0u, select(0.0, 0.05, onLine), (bits & 8u) == 0u && !beamed);
      if (beamed) {
        let stem = vec2f(select(0.0585, -0.0585, down), select(0.33, -0.33, down));
        let other = stem + vec2f(-SPEED * (next.x - note.x) / size, 0.05 * (next.z - note.z));
        glyph = min(glyph, sdSeg(q.xy, stem, other).x - 0.024);
      }
      let e = vec2f(glyph, abs(q.z) - 0.016);
      var d = min(max(e.x, e.y), 0.0) + length(max(e, vec2f(0.0))) - 0.006;
      // Lignes supplémentaires au-delà de la portée (tous les deux demi-interlignes).
      let side = sign(note.z);
      for (var ledger = 6.0; ledger <= abs(note.z) + 0.1; ledger += 2.0) {
        let a = abs(vec3f(q.x, q.y - (side * ledger - note.z) * 0.05, q.z)) - vec3f(0.11, 0.004, 0.01);
        d = min(d, length(max(a, vec3f(0.0))) - 0.004);
      }
      d *= size;
      if (d < res.x) { res = vec3f(d, 3.0, age); }
    }
    i++;
  }
  return res;
}

// (distance, matière, -, âge de la note) ; matières 0 à 2 : saxophone, 3 note, 4 portée.
fn scene(p: vec3f, time: f32) -> vec4f {
  let s = sax(p);
  var res = vec4f(s.x, s.y, 0.0, 0.0);
  let n = staffField(p, time);
  if (n.x < res.x) { res = vec4f(n.x, n.y, 0.0, n.z); }
  return res;
}

fn sdf(p: vec3f, time: f32) -> f32 { return scene(p, time).x; }

const WARM = vec3f(1.0, 0.6, 0.25);
const GOLD = vec3f(1.0, 0.74, 0.36);    // cœur des lignes et des notes
const GLOW = vec3f(1.0, 0.5, 0.15);     // auréole

// Éclat du pavillon : chaque attaque l'illumine, puis s'éteint en quelques dixièmes de seconde.
fn bellFlash(time: f32) -> f32 {
  var g = 0.0;
  var i = firstNote(time - 1.0);
  for (var k = 0; k < 16; k++) {
    if (i >= COUNT || NOTES[i].x > time) { break; }
    g += exp(-6.0 * (time - NOTES[i].x));
    i++;
  }
  return g;
}
// --- Fond : dégradé bleu nuit / pourpre, halo chaud, faisceaux, bokeh et poussières --------------
fn beams(uv: vec2f, source: vec2f, color: vec3f, time: f32, seed: f32) -> vec3f {
  let d = uv - source;
  let r = length(d);
  let ang = atan2(d.y, d.x);
  let rays = 0.6 * pow(0.5 + 0.5 * sin(ang * 9.0 + seed + 0.2 * sin(0.3 * time + seed)), 6.0)
    + 0.4 * pow(0.5 + 0.5 * sin(ang * 23.0 - 1.7 * seed + 0.1 * time), 10.0);
  let cone = smoothstep(0.5, 1.0, dot(d / max(r, 1e-4), normalize(-source)));
  return color * (rays * cone * exp(-1.8 * r) * 0.45 + 0.12 * exp(-6.0 * r * r));
}

// Traînée de lumière rectiligne, striée de fibres qui ondulent, née en origin et qui s'estompe en
// avançant selon dir.
fn streak(uv: vec2f, origin: vec2f, dir: vec2f, width: f32, color: vec3f, time: f32, seed: f32) -> vec3f {
  let d = uv - origin;
  let along = dot(d, dir);
  let across = dot(d, vec2f(-dir.y, dir.x));
  let fibers = pow(0.5 + 0.5 * sin(across * 500.0 + seed + 3.0 * sin(along * 3.0 + 0.4 * time + seed)), 3.0);
  let fall = smoothstep(-0.2, 0.4, along) * exp(-0.6 * max(along, 0.0));
  return color * exp(-across * across / (width * width)) * (0.6 + 0.4 * fibers) * fall;
}

fn bokeh(uv: vec2f, layer: i32, time: f32) -> vec3f {
  let l = f32(layer);
  let scale = select(select(4.2, 8.0, layer == 1), 15.0, layer == 2);
  let g = (uv + vec2f(0.004, 0.012) * time * (1.0 + l)) * scale + l * 13.7;
  let cell = floor(g);
  let h = hash2(cell + 7.0 * l);
  if (h.x > select(0.3, 0.2, layer == 0)) { return vec3f(0.0); }
  let radius = mix(0.14, 0.32, hash1(h.y * 91.0 + l));
  let center = vec2f(radius) + (1.0 - 2.0 * radius) * hash2(cell + 31.0 + l);
  let dist = length(fract(g) - center) / radius;
  let disc = smoothstep(1.0, 0.85, dist) * (0.35 + 0.65 * smoothstep(0.5, 1.0, dist));
  let warm = smoothstep(-0.6, 0.8, uv.x + 0.8 * (h.y - 0.5));
  let color = mix(vec3f(0.25, 0.5, 1.0), vec3f(1.0, 0.62, 0.28), warm);
  let twinkle = 0.65 + 0.35 * sin(time * (0.4 + h.y) + 6.28 * h.x);
  return color * disc * twinkle * select(select(0.025, 0.05, layer == 1), 0.1, layer == 2);
}

fn background(rd: vec3f, time: f32) -> vec3f {
  let uv = vec2f(atan2(rd.x, -rd.z), asin(clamp(rd.y, -1.0, 1.0)));
  var col = mix(vec3f(0.003, 0.011, 0.035), vec3f(0.035, 0.003, 0.016), smoothstep(-0.7, 0.9, uv.x));
  col *= 0.6 + 0.4 * smoothstep(-0.8, 0.5, uv.y);
  let halo = uv - vec2f(-0.2, 0.05);
  col += vec3f(0.07, 0.028, 0.008) * exp(-7.0 * dot(halo, halo));
  col += beams(uv, vec2f(-1.05, 0.78), vec3f(0.08, 0.4, 0.75), time, 0.0);
  col += beams(uv, vec2f(1.1, 0.72), vec3f(1.0, 0.42, 0.1), time, 2.0);
  // Grand faisceau orange qui descend du coin supérieur droit le long de la portée, traînées cyan
  // qui traversent depuis la gauche.
  col += streak(uv, vec2f(0.8, 0.45), normalize(vec2f(-0.86, -0.42)), 0.07, vec3f(1.0, 0.4, 0.1) * 0.12, time, 0.0);
  col += streak(uv, vec2f(-0.8, 0.12), normalize(vec2f(1.0, -0.3)), 0.035, vec3f(0.12, 0.5, 1.0) * 0.1, time, 1.3);
  col += streak(uv, vec2f(-0.8, -0.03), normalize(vec2f(1.0, -0.17)), 0.018, vec3f(0.2, 0.6, 1.0) * 0.08, time, 2.6);
  col += streak(uv, vec2f(-0.8, -0.2), normalize(vec2f(1.0, 0.04)), 0.03, vec3f(1.0, 0.45, 0.15) * 0.05, time, 3.9);
  for (var layer = 0; layer < 3; layer++) { col += bokeh(uv, layer, time); }
  // Poussières : points fins et brillants.
  let g = (uv + vec2f(0.0, 0.006 * time)) * 60.0;
  let h = hash2(floor(g));
  if (h.x < 0.12) {
    let spark = smoothstep(0.09, 0.0, length(fract(g) - 0.25 - 0.5 * hash2(floor(g) + 5.0)));
    col += mix(vec3f(0.5, 0.7, 1.0), vec3f(1.0, 0.8, 0.5), h.y) * spark * (0.5 + 0.5 * sin(3.0 * time + 40.0 * h.y)) * 0.6;
  }
  return col;
}

// Boîtes de lumière vues en reflet par le laiton : clé chaude en haut à gauche, contre-jour
// froid à gauche, liseré pourpre à droite.
fn studio(r: vec3f) -> vec3f {
  return vec3f(1.0, 0.8, 0.55) * 2.6 * smoothstep(0.82, 0.97, dot(r, normalize(vec3f(-0.6, 0.75, 0.55))))
    + vec3f(0.35, 0.55, 1.0) * 1.2 * smoothstep(0.88, 0.97, dot(r, normalize(vec3f(-0.9, 0.2, -0.4))))
    + vec3f(1.0, 0.3, 0.35) * 1.4 * smoothstep(0.75, 0.96, dot(r, normalize(vec3f(0.95, 0.25, -0.2))))
    + vec3f(1.0, 0.75, 0.45) * 0.5 * smoothstep(0.3, 1.0, r.y);
}

// Halo de la portée sur le fond : le rayon de l'œil coupe la surface de la portée (plan z du centre
// de la portée à cette abscisse, deux itérations) et sa distance aux lignes et aux notes donne un
// cœur net et lissé, puis une auréole chaude.
fn staffGlow(rd: vec3f, time: f32) -> vec3f {
  let ro = cameraEye();
  if (abs(rd.z) < 1e-4) { return vec3f(0.0); }
  var t = (STAFF_C.z - ro.z) / rd.z;
  for (var k = 0; k < 2; k++) {
    if (t <= 0.0) { return vec3f(0.0); }
    let l = staffCoords(ro + rd * t, time);
    t = (staffCenter(clamp(l.x, 0.0, S_MAX), time).z - ro.z) / rd.z;
  }
  if (t <= 0.0) { return vec3f(0.0); }
  let f = staffField(ro + rd * t, time);
  let d = max(f.x, 0.0);
  let gain = select(1.0, 1.8, f.y < 3.5);
  // Au-delà de 0,2, staffField rend la distance à sa boîte englobante : le halo s'éteint avant.
  return GLOW * gain * (1.2 * exp(-d / 0.0025) + 0.1 * exp(-d / 0.02) + 0.025 * exp(-d / 0.07)) * smoothstep(0.19, 0.12, d);
}

fn sky(rd: vec3f, time: f32, uv: vec2f) -> vec3f { return background(rd, time) + staffGlow(rd, time); }

fn shade(p: vec3f, n: vec3f, rd: vec3f, t: f32, time: f32, uv: vec2f) -> vec3f {
  let hit = scene(p, time);
  if (hit.y > 3.5) { return GOLD * 0.95; }
  if (hit.y > 2.5) {
    // Note : or incandescent, presque blanc à la sortie du pavillon, orangé sur les bords.
    let flash = exp(-5.0 * hit.w);
    let rim = pow(1.0 - abs(dot(n, rd)), 2.0);
    return GOLD * (1.5 + 1.8 * flash) * (1.0 - 0.3 * rim) + WARM * rim;
  }
  var occ = 0.0;
  var weight = 1.0;
  for (var k = 1; k <= 4; k++) {
    let h = 0.015 + 0.03 * f32(k);
    occ += (h - scene(p + n * h, time).x) * weight;
    weight *= 0.75;
  }
  occ = clamp(1.0 - 3.0 * occ, 0.0, 1.0);
  let r = reflect(rd, n);
  let env = (background(r, time) * 1.5 + studio(r)) * occ;
  let nv = clamp(dot(n, -rd), 0.0, 1.0);
  // Lumière chaude de la portée, qui naît au pavillon, et éclat de l'attaque au fond du pavillon.
  let toFlash = MOUTH + FLOW * 0.35 - p;
  let flashDist = dot(toFlash, toFlash);
  let flashLight = WARM * (0.05 + 0.05 * bellFlash(time)) / (flashDist + 0.04)
    * (0.35 + 0.65 * max(dot(n, toFlash * inverseSqrt(flashDist)), 0.0));
  let key = normalize(vec3f(-0.6, 0.75, 0.55));
  let keyDiffuse = max(dot(n, key), 0.0);
  let keySpecular = pow(max(dot(n, normalize(key - rd)), 0.0), 90.0);
  if (hit.y < 0.5) {
    let f0 = vec3f(1.0, 0.74, 0.33);
    let fresnel = f0 + (vec3f(1.0) - f0) * pow(1.0 - nv, 5.0);
    return fresnel * env + f0 * (vec3f(1.0, 0.85, 0.65) * (0.1 * keyDiffuse + 4.0 * keySpecular) * occ + flashLight);
  }
  if (hit.y < 1.5) {
    let nacre = vec3f(0.92, 0.88, 0.82) + 0.06 * sin(vec3f(0.0, 2.1, 4.2) + 9.0 * nv);
    return nacre * ((0.05 + 0.5 * keyDiffuse) * occ + 0.6 * flashLight) + 0.06 * env + 0.6 * keySpecular;
  }
  return vec3f(0.012) * (0.2 + keyDiffuse) + (0.04 + 0.96 * pow(1.0 - nv, 5.0)) * env + 1.5 * keySpecular;
}

// Path tracer : couleur et matière (0 laiton, 1 nacre, 2 ébonite, 3 lumière chaude de la portée).
fn attributes(p: vec3f, time: f32) -> vec4f {
  let hit = scene(p, time);
  if (hit.y > 3.5) { return vec4f(WARM, 3.0); }
  if (hit.y > 2.5) { return vec4f(WARM * (1.2 + 1.5 * exp(-5.0 * hit.w)), 3.0); }
  if (hit.y > 1.5) { return vec4f(0.015, 0.014, 0.013, 2.0); }
  if (hit.y > 0.5) { return vec4f(0.9, 0.86, 0.8, 1.0); }
  return vec4f(1.0, 0.74, 0.33, 0.0);
}
`;

// --- Matériau du path tracer, lu dans les attributs du champ -----------------------------------
attribute = new Geompropvalue("vector4");
attribute.geomprop = "sdf";
tint = new Convert("ND_convert_vector4_color3");
tint.in = attribute.out;
channels = new Separate4("ND_separate4_vector4");
channels.in = attribute.out;
metal = new Ifgreater("float");
metal.value1 = 0.5;
metal.value2 = channels.outw;
metal.in1 = 1;
metal.in2 = 0;
glow = new Ifgreater("float");
glow.value1 = channels.outw;
glow.value2 = 2.5;
glow.in1 = 1.5;
glow.in2 = 0;
roughness = new Ifgreater("float");
roughness.value1 = channels.outw;
roughness.value2 = 0.5;
roughness.in1 = 0.3;
roughness.in2 = 0.16;
saxMaterial = new StandardSurface();
saxMaterial.base_color = tint.out;
saxMaterial.metalness = metal.out;
saxMaterial.specular_roughness = roughness.out;
saxMaterial.emission = glow.out;
saxMaterial.emission_color = tint.out;

// La caméra reste dans les bornes : tout l'écran passe par shade() et sky().
saxophone = new ImplicitSurface({
  sdf: wgsl,
  bounds: { min: [-20, -20, -20], max: [20, 20, 20] },
  maxSteps: 220,
  precision: 0.0004,
  stepScale: 0.8,
  normalEpsilon: 0.0006,
  material: saxMaterial,
});

// Path tracer seulement (le raster éclaire par shade()) : le ciel est une carte latlong HDR calculée
// ici, qui reprend le dégradé, le halo et les boîtes de lumière de background()/studio() (sans
// bokeh ni faisceaux) pour que le laiton ait de quoi refléter.
const smooth = (e0, e1, x) => { const k = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return k * k * (3 - 2 * k); };
const BOXES = [
  { dir: unit([-0.6, 0.75, 0.55]), color: [1, 0.8, 0.55], power: 2.6, from: 0.82, to: 0.97 },
  { dir: unit([-0.9, 0.2, -0.4]), color: [0.35, 0.55, 1], power: 1.2, from: 0.88, to: 0.97 },
  { dir: unit([0.95, 0.25, -0.2]), color: [1, 0.3, 0.35], power: 1.4, from: 0.75, to: 0.96 },
];
const skyRadiance = (x, y, z) => {
  const u = Math.atan2(x, -z), v = Math.asin(Math.max(-1, Math.min(1, y)));
  const side = smooth(-0.7, 0.9, u), lift = 0.6 + 0.4 * smooth(-0.8, 0.5, v);
  const halo = Math.exp(-7 * ((u + 0.2) ** 2 + (v - 0.05) ** 2));
  const overhead = 0.5 * smooth(0.3, 1, y);
  return [0, 1, 2].map(c => {
    let value = ([0.003, 0.011, 0.035][c] + ([0.035, 0.003, 0.016][c] - [0.003, 0.011, 0.035][c]) * side) * lift
      + [0.07, 0.028, 0.008][c] * halo + [1, 0.75, 0.45][c] * overhead;
    for (const box of BOXES) value += box.color[c] * box.power * smooth(box.from, box.to, x * box.dir[0] + y * box.dir[1] + z * box.dir[2]);
    return value;
  });
};
const skyTexture = (width, height) => {
  const header = `#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${height} +X ${width}\n`;
  const bytes = new Uint8Array(header.length + width * height * 4);
  for (let i = 0; i < header.length; i++) bytes[i] = header.charCodeAt(i);
  let offset = header.length;
  for (let row = 0; row < height; row++) {
    const theta = Math.PI * (row + 0.5) / height;
    for (let column = 0; column < width; column++) {
      const phi = 2 * Math.PI * (column + 0.5) / width;
      const rgb = skyRadiance(-Math.sin(theta) * Math.cos(phi), Math.cos(theta), -Math.sin(theta) * Math.sin(phi));
      const peak = Math.max(...rgb);
      const exponent = peak > 1e-32 ? Math.ceil(Math.log2(peak) + 1e-9) : -128;
      const scale = 256 / 2 ** exponent;
      // Une ligne uniforme ne doit pas commencer comme un marqueur RLE (2, 2).
      const g = Math.min(255, Math.floor(rgb[1] * scale));
      bytes.set([Math.min(255, Math.floor(rgb[0] * scale)), column === 0 && g === 2 ? 3 : g,
        Math.min(255, Math.floor(rgb[2] * scale)), peak > 1e-32 ? exponent + 128 : 0], offset);
      offset += 4;
    }
  }
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:image/vnd.radiance;base64,${btoa(binary)}`;
};
const pathTraced = MODE !== "raster";
if (pathTraced) new DomeLight({ texture: skyTexture(512, 256), intensity: 1 });

// --- Caméra : cadre le saxophone à gauche et le vol des notes à droite, lente respiration ---------
const target = [MOUTH[0] + 1.25, MOUTH[1] + 0.35, 0];
const finish = end + LIFE;
const cameraAt = t => ({
  eye: [target[0] - 0.2 + 0.5 * Math.sin(2 * Math.PI * t / 24), target[1] + 0.25 + 0.2 * Math.sin(2 * Math.PI * t / 17),
    5.2 - 0.3 * Math.sin(2 * Math.PI * t / 31)],
  target,
  fov: 40,
  projection: "perspective",
});
for (let t = 0; t <= finish + 1e-9; t += 0.25) {
  setCamera(cameraAt(t));
  await addCameraKeyframe(t * TC);
}
// Son : le saxophone alto de la bibliothèque du moteur, à gauche comme dans l'image ; la première
// réflexion du mur de droite, 23 ms plus tard, l'élargit avant la réverbération de salle.
sound = new SoundShader({ notes, reverb: 0.35 });
sound.code = /* wgsl */ `
fn mainSound(samp: i32, time: f32) -> vec2f {
  let dry = scoreInstrument(SAX, samp);
  let echo = scoreInstrument(SAX, samp - i32(0.023 * sampleRate()));
  return vec2f(1.1 * dry + 0.2 * echo, 0.7 * dry + 0.45 * echo);
}`;
await soundtrack(sound);

render.backend = pathTraced ? "pathtracing" : "raster";
grade = pathTraced ? new LensShader() : new ImageShader();
grade.bloomStrength = 1;
grade.bloomThreshold = 0.8;
grade.vignette = 0.45;
grade.contrast = 1.05;
grade.saturation = 1.1;
if (pathTraced) {
  grade.apertureRadius = 0.02;
  grade.focusDistance = 5;
}
await postprocess(grade.out);
render.tonemap = "acesFilmic";
render.denoise = pathTraced;
if (pathTraced) render.depth = 4;
render.resolution = mobile ? 256 : RESOLUTION.join("x");
await setTime(STILL * TC);
await setCameraTime(STILL * TC);
await render(pathTraced ? 128 : 1);
// Exports (décommenter) : image de l'instant courant, puis vidéo complète avec le saxophone.
// await save(`saxophone-notes-${MODE}.png`);
// await video("saxophone-notes.mp4", { start: 0, end: finish * TC, fps: FPS });
