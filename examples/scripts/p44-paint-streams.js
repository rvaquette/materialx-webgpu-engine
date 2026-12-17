// Priorité 44 : simulations GPU sur grille (buffers multi-passes à la Shadertoy).
// Portage de « Paint streams » de michael0884 (2020, https://www.shadertoy.com/view/WtfyDj,
// CC BY-NC-SA 4.0) : un fluide conservatif où chaque cellule porte une particule virtuelle
// (reintegration tracking, https://michaelmoroz.github.io/Reintegration-Tracking/).
// Ses trois buffers deviennent les trois passes d'une Simulation, avancée de 60 pas par seconde de
// scène : A déplace et redistribue les particules (lit B de l'image précédente), B applique pression,
// gravité, parois et les deux jets de peinture (lit A), C calcule la densité (lit A). Son passage Image
// est repris tel quel dans le sky() d'une ImplicitSurface qui ne touche jamais (raster temps réel).
// npm run script -- examples/scripts/p44-paint-streams.js --out docs/images/p44

const STILL = 12;           // instant du rendu, en secondes (la simulation rejoue ses pas depuis 0)
const TC = 24;              // codes temporels USD par seconde
const GRID = [800, 450];    // cellules : la taille de l'aperçu Shadertoy, qui fixe l'échelle des jets
const mobile = capabilities()?.mobile === true;

// Common : particules codées sur 4 entiers (position relative et vitesse en 2 × 16 bits, masse et
// couleur en flottants). Les buffers de l'original les rangeaient dans des flottants par
// uintBitsToFloat ; une Simulation stocke directement des vec4u.
const common = /* wgsl */ `
const A = 0u;
const B = 1u;
const C = 2u;
const PI = 3.14159265;
const dt = 1.5;
const border_h = 5.0;
const fluid_rho = 0.5;

struct Particle { X: vec2f, V: vec2f, M: vec2f };

// texelFetch : zéro hors de la grille.
fn texel(b: u32, p: vec2f) -> vec4u { return gridLoadBits(b, vec2i(floor(p))); }

fn Pf(rho: vec2f) -> f32 {
  let GF = 1.0;
  return mix(0.5 * rho.x, 0.04 * rho.x * (rho.x / fluid_rho - 1.0), GF);
}
fn Dir(ang: f32) -> vec2f { return vec2f(cos(ang), sin(ang)); }
fn sdBox(p: vec2f, b: vec2f) -> f32 {
  let d = abs(p) - b;
  return length(max(d, vec2f(0.0))) + min(max(d.x, d.y), 0.0);
}
fn border(p: vec2f) -> f32 {
  let R = gridSize();
  let bound = -sdBox(p - R * 0.5, R * vec2f(0.5, 0.5));
  let box = sdBox(p - R * vec2f(0.5, 0.6), R * vec2f(0.05, 0.01));
  let drain = -sdBox(p - R * vec2f(0.5, 0.7), R * vec2f(1.5, 0.5));
  return max(drain, min(bound, box));
}
fn bN(p: vec2f) -> vec3f {
  let dx = vec3f(-1.0, 0.0, 1.0);
  let idx = vec4f(-1.0, 0.0, 1.0, 0.25);
  let r = idx.zyw * border(p + dx.zy) + idx.xyw * border(p + dx.xy)
    + idx.yzw * border(p + dx.yz) + idx.yxw * border(p + dx.yx);
  return vec3f(normalize(r.xy), r.z + 1e-4);
}
fn pack(xIn: vec2f) -> u32 {
  let x = 65534.0 * clamp(0.5 * xIn + 0.5, vec2f(0.0), vec2f(1.0));
  return u32(round(x.x)) + 65535u * u32(round(x.y));
}
fn unpack(a: u32) -> vec2f {
  let x = vec2f(f32(a % 65535u), f32(a / 65535u));
  return clamp(x / 65534.0, vec2f(0.0), vec2f(1.0)) * 2.0 - 1.0;
}
fn getParticle(data: vec4u, pos: vec2f) -> Particle {
  return Particle(unpack(data.x) + pos, unpack(data.y), bitcast<vec2f>(data.zw));
}
fn saveParticle(P: Particle, pos: vec2f) -> vec4u {
  return vec4u(pack(clamp(P.X - pos, vec2f(-0.5), vec2f(0.5))), pack(P.V), bitcast<vec2u>(P.M));
}
fn G(x: vec2f) -> f32 { return exp(-dot(x, x)); }
`;

const simulationCode = /* wgsl */ `${common}
fn distribution(x: vec2f, p: vec2f, K: f32) -> vec3f {
  let omin = clamp(x - K * 0.5, p - 0.5, p + 0.5);
  let omax = clamp(x + K * 0.5, p - 0.5, p + 0.5);
  return vec3f(0.5 * (omin + omax), (omax.x - omin.x) * (omax.y - omin.y) / (K * K));
}

// Buffer A : advection et diffusion conservatives (intégrale des voisins déposée dans la cellule).
fn advect(pos: vec2f, frame: u32, time: f32) -> vec4u {
  var P = Particle(vec2f(0.0), vec2f(0.0), vec2f(0.0));
  for (var i = -2; i <= 2; i++) {
    for (var j = -2; j <= 2; j++) {
      let tpos = pos + vec2f(f32(i), f32(j));
      var P0 = getParticle(texel(B, tpos), tpos);
      P0.X += P0.V * dt;
      let difR = 0.9 + 0.21 * smoothstep(fluid_rho * 0.0, fluid_rho * 0.333, P0.M.x);
      let D = distribution(P0.X, pos, difR);
      let m = P0.M.x * D.z;
      P.X += D.xy * m;
      P.V += P0.V * m;
      P.M.y += P0.M.y * m;
      P.M.x += m;
    }
  }
  if (P.M.x != 0.0) {
    P.X /= P.M.x;
    P.V /= P.M.x;
    P.M.y /= P.M.x;
  }
  // Condition initiale : le vide (le tirage aléatoire de l'original ne crée aucune particule).
  if (frame < 1u) { P = Particle(pos, vec2f(0.0), vec2f(1e-6)); }
  return saveParticle(P, pos);
}

// Buffer B : forces SPH, gravité, parois et jets de peinture.
fn forces(pos: vec2f, frame: u32, time: f32) -> vec4u {
  let R = gridSize();
  var P = getParticle(texel(A, pos), pos);
  if (P.M.x != 0.0) {
    var F = vec2f(0.0);
    for (var i = -2; i <= 2; i++) {
      for (var j = -2; j <= 2; j++) {
        let tpos = pos + vec2f(f32(i), f32(j));
        let P0 = getParticle(texel(A, tpos), tpos);
        let dx = P0.X - P.X;
        let avgP = 0.5 * P0.M.x * (Pf(P.M) + Pf(P0.M));
        F -= 0.5 * G(dx) * avgP * dx;
      }
    }
    F += P.M.x * vec2f(0.0, -0.0004);
    P.V += F * dt / P.M.x;
    let N = bN(P.X);
    let vdotN = step(N.z, border_h) * dot(-N.xy, P.V);
    P.V += 0.5 * (N.xy * vdotN + N.xy * abs(vdotN));
    if (N.z < 0.0) { P.V = vec2f(0.0); }
    let v = length(P.V);
    P.V /= select(1.0, v, v > 1.0);
  }
  if (length(P.X - R * vec2f(0.8, 0.9)) < 10.0) {
    P.X = pos;
    P.V = 0.5 * Dir(-PI * 0.25 - PI * 0.5 + 0.3 * sin(0.4 * time));
    P.M = mix(P.M, vec2f(fluid_rho, 1.0), 0.4);
  }
  if (length(P.X - R * vec2f(0.2, 0.9)) < 10.0) {
    P.X = pos;
    P.V = 0.5 * Dir(-PI * 0.25 + 0.3 * sin(0.3 * time));
    P.M = mix(P.M, vec2f(fluid_rho, 0.0), 0.4);
  }
  return saveParticle(P, pos);
}

// Buffer C : densité, vitesse et couleur lissées.
fn density(pos: vec2f, frame: u32, time: f32) -> vec4f {
  let P = getParticle(texel(A, pos), pos);
  var rho = vec4f(0.0);
  for (var i = -1; i <= 1; i++) {
    for (var j = -1; j <= 1; j++) {
      let ij = vec2f(f32(i), f32(j));
      let P0 = getParticle(texel(A, pos + ij), pos + ij);
      rho += vec4f(P.V, P.M) * G((pos - P0.X) / 0.75);
    }
  }
  return rho;
}
`;

const paint = new Simulation({
  code: simulationCode,
  passes: ["advect", "forces", "density"],
  width: GRID[0],
  height: GRID[1],
  rate: 60,
});

// Passage Image d'origine : pos est le fragCoord de l'écran ramené à la grille.
const screen = new ImplicitSurface({
  simulation: paint,
  sdf: /* wgsl */ `${common}
fn mixN(a: vec3f, b: vec3f, k: f32) -> vec3f { return sqrt(mix(a * a, b * b, clamp(k, 0.0, 1.0))); }
fn V(p: vec2f) -> vec4f { return gridSample(C, p / gridSize()); }

fn image(pos: vec2f) -> vec3f {
  let bord = 1.0 - smoothstep(border_h * 0.5, 2.0 * border_h, border(pos));
  let rho = V(pos);
  let dx = vec3f(-2.0, 0.0, 2.0);
  let grad = -0.5 * vec4f(V(pos + dx.zy).zw - V(pos + dx.xy).zw, V(pos + dx.yz).zw - V(pos + dx.yx).zw);
  let N = pow(length(grad.xz), 0.2) * normalize(grad.xz + 1e-5);
  let specular = pow(max(dot(N, Dir(1.4)), 0.0), 3.5);
  let a = pow(smoothstep(fluid_rho * 0.0, fluid_rho * 2.0, rho.z), 0.1);
  let b = exp(-1.7 * smoothstep(fluid_rho * 1.0, fluid_rho * 7.5, rho.z));
  let col0 = vec3f(1.0, 0.5, 0.0);
  let col1 = vec3f(0.1, 0.4, 1.0);
  let fcol = mixN(col0, col1, tanh(3.0 * (rho.w - 0.7)) * 0.5 + 0.5);
  var col = vec3f(3.0);
  col = mixN(col, fcol * (1.5 * b + specular * 5.0), a);
  col = mixN(col, vec3f(0.0), bord);
  return tanh(col);
}

// Le champ ne touche jamais : la caméra est dans les bornes et tout l'écran passe par sky().
fn sdf(p: vec3f, time: f32) -> f32 { return 1e4; }
fn sky(rd: vec3f, time: f32, uv: vec2f) -> vec3f {
  let col = clamp(image(uv * gridSize()), vec3f(0.0), vec3f(1.0));
  // Valeurs d'affichage : on annule l'encodage sRGB du moteur (render.tonemap = "none").
  return select(pow((col + 0.055) / 1.055, vec3f(2.4)), col / 12.92, col <= vec3f(0.04045));
}
fn shade(p: vec3f, n: vec3f, rd: vec3f, t: f32, time: f32, uv: vec2f) -> vec3f { return sky(rd, time, uv); }
`,
  bounds: { min: [-50, -50, -50], max: [50, 50, 50] },
  maxSteps: 4,
  material: new StandardSurface(),
});

setCamera({ eye: [0, 0, 0], target: [0, 0, -1], fov: 60, projection: "perspective" });
render.backend = "raster";
render.resolution = mobile ? 256 : "1280x720";
render.environment = true;
render.tonemap = "none";
await setTime(STILL * TC);
await render(1);
// await save("p44-paint-streams.png");
// await video("p44-paint-streams.mp4", { start: 0, end: 20 * TC, fps: 30 });

// Dans la vue, la simulation repart de zéro et avance en temps réel, comme iTime sur Shadertoy :
// chaque image rejoue les pas de 1/60 s écoulés depuis la précédente.
onFrame(async ({ elapsed }) => { await setTime(elapsed * TC); });
