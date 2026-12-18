// Script généré par Microsoft 365 Copilot en un seul prompt à partir de skills/materialx-scene-script/SKILL.md (non retouché).
// ARAIGNÉE : marche tétrapode, IK analytique, trajectoire Catmull-Rom et obstacles.
// Moteur MaterialX WebGPU : une Simulation GPU sans état et une ImplicitSurface.
// Vues : Corps, Squelette, Robot (chrome, path tracing débruité).
// Commandes : V = vue, F = suivi caméra, R = nouveau parcours.
// Recherche : cliquer sur le sol pour ajouter une destination.
// Timeline : Play / Stop / curseur. Image initiale à 6 secondes.
// Aucune texture externe requise.

const SEED = null;
const FPS = 24;
const RATE = 60;
const STILL = 6;
const SPEED = 0.42;
const STRIDE = 0.48;
const DUTY = 0.60;
const FEMUR = 0.34;
const TIBIA = 0.39;
const NPTS = 12;
const NSAMPLES = 128;
const NPROPS = 10;
const VIEWS = ["Corps", "Squelette", "Robot"];
const PI = Math.PI;

const SUN = [0.48, 0.75, 0.46].map(v => v / Math.hypot(0.48, 0.75, 0.46));
const SUN_COLOR = [1, 0.93, 0.81];
const SUN_INTENSITY = 2.2;
const HORIZON = [0.67, 0.77, 0.85];
const ZENITH = [0.17, 0.35, 0.62];
const UNDER = [0.40, 0.34, 0.27];

let seedValue, randomState, points, sampled, totalLength;
let durationSeconds, viewName, following, searching, shownCode;
let resync, robotFrozen, robotTime, glassBeads, frameBusy;
let simInputs, sceneSimulation, spiderField, clockKeeper;
let viewChoice, followButton, searchButton, helpText;

seedValue = SEED === null ? Math.floor(Math.random() * 1000000) + 1 : SEED;
viewName = "Corps";
following = true;
searching = false;
shownCode = STILL * FPS;
resync = false;
robotFrozen = false;
robotTime = STILL;
glassBeads = [];
frameBusy = false;

// Générateur reproductible.
const random01 = () => {
  randomState = (Math.imul(randomState, 1664525) + 1013904223) >>> 0;
  return randomState / 4294967296;
};

const hash01Js = key => {
  let h;
  h = (Math.imul(key >>> 0, 747796405) + 2891336453) >>> 0;
  h = Math.imul(((h >>> ((h >>> 28) + 4)) ^ h) >>> 0, 277803737) >>> 0;
  return (((h >>> 22) ^ h) >>> 8) / 16777216;
};

const clampJs = (x, a, b) => Math.max(a, Math.min(b, x));
const mixJs = (a, b, t) => a + (b - a) * t;
const smoothJs = x => {
  let u;
  u = clampJs(x, 0, 1);
  return u * u * (3 - 2 * u);
};

const catmullJs = (a, b, c, d, u) => {
  let u2, u3;
  u2 = u * u;
  u3 = u2 * u;
  return [
    0.5 * (2*b[0] + (c[0]-a[0])*u +
      (2*a[0]-5*b[0]+4*c[0]-d[0])*u2 +
      (3*b[0]-a[0]-3*c[0]+d[0])*u3),
    0.5 * (2*b[1] + (c[1]-a[1])*u +
      (2*a[1]-5*b[1]+4*c[1]-d[1])*u2 +
      (3*b[1]-a[1]-3*c[1]+d[1])*u3)
  ];
};

const curveJs = u => {
  let segment, index, f;
  segment = clampJs(u, 0, 1) * (NPTS - 1);
  index = Math.min(NPTS - 2, Math.floor(segment));
  f = segment - index;
  return catmullJs(
    points[Math.max(0, index - 1)],
    points[index],
    points[index + 1],
    points[Math.min(NPTS - 1, index + 2)],
    f
  );
};

const generateTrack = newSeed => {
  let heading, x, z, stepLength, turn, cx, cz, raw, accum, previous;
  let target, index, f;

  seedValue = newSeed;
  randomState = seedValue >>> 0;
  points = [];
  heading = -0.45;
  x = 0;
  z = 0;

  for (let i = 0; i < NPTS; i++) {
    if (i > 0) {
      // Alternance de courbes amples et de lacets plus serrés.
      turn = (random01() - 0.5) * (i % 4 === 0 ? 2.5 : 1.25);
      heading += turn;
      stepLength = 1.05 + random01() * 0.85;
      x += Math.sin(heading) * stepLength;
      z += Math.cos(heading) * stepLength;
    }
    points.push([x, z]);
  }

  // Centrage du parcours.
  cx = points.reduce((s, p) => s + p[0], 0) / NPTS;
  cz = points.reduce((s, p) => s + p[1], 0) / NPTS;
  points = points.map(p => [p[0] - cx, p[1] - cz]);

  // Rééchantillonnage à distance curviligne régulière.
  raw = [];
  accum = 0;
  previous = curveJs(0);
  raw.push({ p: previous, s: 0 });

  for (let i = 1; i <= 512; i++) {
    const p = curveJs(i / 512);
    accum += Math.hypot(p[0] - previous[0], p[1] - previous[1]);
    raw.push({ p, s: accum });
    previous = p;
  }

  totalLength = accum;
  sampled = [];
  index = 0;

  for (let i = 0; i < NSAMPLES; i++) {
    target = totalLength * i / (NSAMPLES - 1);
    while (index < raw.length - 2 && raw[index + 1].s < target) index++;
    f = (target - raw[index].s) /
      Math.max(1e-8, raw[index + 1].s - raw[index].s);
    sampled.push([
      mixJs(raw[index].p[0], raw[index + 1].p[0], f),
      mixJs(raw[index].p[1], raw[index + 1].p[1], f)
    ]);
  }

  durationSeconds = totalLength / SPEED + 5;
};

generateTrack(seedValue);

// Déplacement à vitesse variable de ±60 %, avec arrêt à l'arrivée.
const distanceAtJs = t => clampJs(
  SPEED * (Math.max(0, t) + 0.6 * Math.sin(0.9 * Math.max(0, t)) / 0.9),
  0, totalLength
);

const trackAtJs = s => {
  let u, i, f;
  u = clampJs(s / Math.max(totalLength, 0.001), 0, 1) * (NSAMPLES - 1);
  i = Math.min(NSAMPLES - 2, Math.floor(u));
  f = u - i;
  return [
    mixJs(sampled[i][0], sampled[i + 1][0], f),
    mixJs(sampled[i][1], sampled[i + 1][1], f)
  ];
};

const frameAtJs = s => {
  let p, a, b, dx, dz, len;
  p = trackAtJs(s);
  a = trackAtJs(Math.max(0, s - 0.12));
  b = trackAtJs(Math.min(totalLength, s + 0.12));
  dx = b[0] - a[0];
  dz = b[1] - a[1];
  len = Math.max(0.00001, Math.hypot(dx, dz));
  return {
    p,
    f: [dx / len, dz / len],
    r: [-dz / len, dx / len]
  };
};

const propAtJs = i => {
  let s, fr, lateral, kind, height, radius;
  s = totalLength * (i + 0.65) / (NPROPS + 0.3);
  fr = frameAtJs(s);
  lateral = (hash01Js(seedValue * 131 + i * 16 + 1) - 0.5) * 0.35;
  kind = i % 2;
  height = 0.15 + 0.15 * hash01Js(seedValue * 131 + i * 16 + 2);
  radius = 0.28 + 0.16 * hash01Js(seedValue * 131 + i * 16 + 3);
  return {
    x: fr.p[0] + fr.r[0] * lateral,
    z: fr.p[1] + fr.r[1] * lateral,
    height, radius, kind,
    angle: Math.atan2(fr.f[1], fr.f[0])
  };
};

const terrainAtJs = (x, z) => {
  let h, prop, dx, dz, q, r;
  h = 0;
  for (let i = 0; i < NPROPS; i++) {
    prop = propAtJs(i);
    dx = x - prop.x;
    dz = z - prop.z;
    if (prop.kind === 0) {
      q = (dx * dx + dz * dz) / (prop.radius * prop.radius);
      if (q < 1) h = Math.max(h, prop.height * Math.sqrt(1 - q));
    } else {
      r = Math.abs(-Math.sin(prop.angle) * dx + Math.cos(prop.angle) * dz);
      if (r < prop.radius * 1.7) {
        h = Math.max(h, Math.sqrt(Math.max(0,
          prop.height * prop.height - r * r * 0.12)));
      }
    }
  }
  return h;
};

// Miroir JS de l'IK GPU : caméra et perles de verre.
const poseJs = t => {
  let s, fr, pose, phase, cycle, n, u, a, b, foot;
  let hip, ankle, knee, dir, pole, bend, d, ca, len;
  let offset, side, row, targetS, landing, x, z, h;
  let bodyHeight, bodyPitch, front, back;

  t = Math.floor(t * RATE + 1e-6) / RATE;
  s = distanceAtJs(t);
  fr = frameAtJs(s);
  front = frameAtJs(Math.min(totalLength, s + 0.22));
  back = frameAtJs(Math.max(0, s - 0.22));
  bodyHeight = 0.40 + 0.5 * (
    terrainAtJs(front.p[0], front.p[1]) +
    terrainAtJs(back.p[0], back.p[1])
  );
  bodyPitch = Math.atan2(
    terrainAtJs(front.p[0], front.p[1]) -
    terrainAtJs(back.p[0], back.p[1]), 0.44
  );

  pose = {
    center: [fr.p[0], bodyHeight, fr.p[1]],
    fr, bodyPitch, legs: []
  };

  for (let i = 0; i < 8; i++) {
    side = i < 4 ? -1 : 1;
    row = i % 4;
    offset = ((row + (i >= 4 ? 1 : 0)) % 2) * 0.5;
    cycle = s / STRIDE + offset;
    n = Math.floor(cycle);
    phase = cycle - n;

    const landingAt = k => {
      let lf, ls, lx, lz;
      ls = clampJs((k + 0.5 * DUTY - offset) * STRIDE, 0, totalLength);
      lf = frameAtJs(ls);
      lx = lf.p[0] + lf.r[0] * side * (0.48 + 0.035 * row) +
        lf.f[0] * (0.24 - row * 0.16);
      lz = lf.p[1] + lf.r[1] * side * (0.48 + 0.035 * row) +
        lf.f[1] * (0.24 - row * 0.16);
      return [lx, terrainAtJs(lx, lz) + 0.018, lz];
    };

    a = landingAt(n);
    b = landingAt(n + 1);

    if (phase < DUTY || s >= totalLength) {
      foot = a;
    } else {
      u = (phase - DUTY) / (1 - DUTY);
      foot = [
        mixJs(a[0], b[0], smoothJs(u)),
        mixJs(a[1], b[1], smoothJs(u)) + 0.24 * Math.sin(Math.PI * u),
        mixJs(a[2], b[2], smoothJs(u))
      ];
      foot[1] = Math.max(foot[1],
        terrainAtJs(foot[0], foot[2]) + 0.035);
    }

    hip = [
      fr.p[0] + fr.r[0] * side * 0.16 +
        fr.f[0] * (0.22 - row * 0.145),
      bodyHeight - 0.04,
      fr.p[1] + fr.r[1] * side * 0.16 +
        fr.f[1] * (0.22 - row * 0.145)
    ];

    ankle = [
      foot[0] - fr.r[0] * side * 0.045,
      foot[1] + 0.045,
      foot[2] - fr.r[1] * side * 0.045
    ];

    dir = ankle.map((v, j) => v - hip[j]);
    len = Math.max(1e-6, Math.hypot(...dir));
    dir = dir.map(v => v / len);
    d = clampJs(len, Math.abs(FEMUR - TIBIA) + 0.001,
      FEMUR + TIBIA - 0.001);
    ca = clampJs((FEMUR*FEMUR + d*d - TIBIA*TIBIA) /
      (2*FEMUR*d), -1, 1);

    pole = [fr.r[0] * side * 0.35, 1, fr.r[1] * side * 0.35];
    h = pole[0]*dir[0] + pole[1]*dir[1] + pole[2]*dir[2];
    bend = pole.map((v, j) => v - h * dir[j]);
    len = Math.max(1e-6, Math.hypot(...bend));
    bend = bend.map(v => v / len);

    knee = hip.map((v, j) => v + FEMUR *
      (ca * dir[j] + Math.sqrt(Math.max(0, 1-ca*ca)) * bend[j]));

    pose.legs.push({ hip, knee, ankle, foot });
  }

  return pose;
};

const chaseCamera = t => {
  let p, fr, cx, cy, cz;
  p = poseJs(t);
  fr = p.fr;
  cx = p.center[0];
  cy = p.center[1];
  cz = p.center[2];

  return {
    eye: [
      cx - fr.f[0] * 2.6 + fr.r[0] * 2.2,
      cy + 1.65,
      cz - fr.f[1] * 2.6 + fr.r[1] * 2.2
    ],
    target: [
      cx + fr.f[0] * 0.35,
      cy - 0.12,
      cz + fr.f[1] * 0.35
    ],
    fov: 42,
    projection: "perspective"
  };
};

// Ciel partagé entre WGSL et DomeLight HDR.
const skyRadiance = (dx, dy, dz) => {
  let u, underFactor, sunDot, halo, col;
  u = Math.sqrt(clampJs(dy, 0, 1));
  underFactor = 1 - smoothJs((dy + 0.15) / 0.15);
  sunDot = Math.max(0, dx*SUN[0] + dy*SUN[1] + dz*SUN[2]);
  halo = Math.pow(sunDot, 48) * 1.2;
  col = HORIZON.map((v, i) => mixJs(v, ZENITH[i], u));
  return col.map((v, i) =>
    mixJs(v, UNDER[i], underFactor) + halo * SUN_COLOR[i]);
};

const skyTexture = (width, height) => {
  let header, bytes, offset, theta, phi, rgb, peak, exponent;
  let mantissa, green, binary;

  header = `#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${height} +X ${width}\n`;
  bytes = new Uint8Array(header.length + width * height * 4);

  for (let i = 0; i < header.length; i++)
    bytes[i] = header.charCodeAt(i);

  offset = header.length;

  for (let row = 0; row < height; row++) {
    theta = Math.PI * (row + 0.5) / height;
    for (let column = 0; column < width; column++) {
      phi = 2 * Math.PI * (column + 0.5) / width;
      rgb = skyRadiance(
        -Math.sin(theta)*Math.cos(phi),
        Math.cos(theta),
        -Math.sin(theta)*Math.sin(phi)
      );
      peak = Math.max(...rgb, 1e-6);
      exponent = Math.ceil(Math.log2(peak) + 1e-9);
      mantissa = 256 / 2 ** exponent;
      green = Math.min(255, Math.floor(rgb[1] * mantissa));

      bytes.set([
        Math.min(255, Math.floor(rgb[0] * mantissa)),
        column === 0 && green === 2 ? 3 : green,
        Math.min(255, Math.floor(rgb[2] * mantissa)),
        exponent + 128
      ], offset);
      offset += 4;
    }
  }

  binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));

  return `data:image/vnd.radiance;base64,${btoa(binary)}`;
};

const skyHdr = skyTexture(256, 128);

// Inputs : 12 points x/z = 24 floats ; 24..59 réservés.
// 60 = seed ; 61 = longueur ; 62 = vue ; 63 = temps figé Robot.
simInputs = () => {
  let data;
  data = points.flat();
  while (data.length < 60) data.push(0);
  data.push(seedValue, totalLength, VIEWS.indexOf(viewName), robotTime);
  return data;
};

const sharedWgsl = /* wgsl */ `
const PI: f32 = 3.141592653589793;
const SPEED: f32 = ${SPEED.toFixed(5)};
const STRIDE: f32 = ${STRIDE.toFixed(5)};
const DUTY: f32 = ${DUTY.toFixed(5)};
const FEMUR: f32 = ${FEMUR.toFixed(5)};
const TIBIA: f32 = ${TIBIA.toFixed(5)};
const NPTS: i32 = 12;
const NSAMPLES: i32 = 128;
const NPROPS: i32 = 10;

fn ctrl(i: i32) -> vec2f {
  let k = clamp(i, 0, NPTS - 1);
  let v = gridInput(u32(k / 2));
  return select(v.xy, v.zw, (k & 1) == 1);
}

fn seedValueGpu() -> u32 { return u32(gridInput(15u).x); }
fn totalDistance() -> f32 { return max(0.001, gridInput(15u).y); }
fn viewMode() -> i32 { return i32(gridInput(15u).z + 0.5); }
fn freezeTime() -> f32 { return gridInput(15u).w; }

fn hashU(x: u32) -> u32 {
  var h = x * 747796405u + 2891336453u;
  h = ((h >> ((h >> 28u) + 4u)) ^ h) * 277803737u;
  return (h >> 22u) ^ h;
}
fn hash01(k: u32) -> f32 {
  return f32(hashU(k) >> 8u) / 16777216.0;
}

fn catmullRom(p0: vec2f, p1: vec2f, p2: vec2f, p3: vec2f, u: f32) -> vec2f {
  let u2 = u*u;
  return 0.5 * (2.0*p1 + (p2-p0)*u +
    (2.0*p0-5.0*p1+4.0*p2-p3)*u2 +
    (3.0*p1-p0-3.0*p2+p3)*u2*u);
}

fn curveAt(u: f32) -> vec2f {
  let v = clamp(u, 0.0, 1.0) * f32(NPTS - 1);
  let k = min(NPTS - 2, i32(floor(v)));
  return catmullRom(ctrl(k-1), ctrl(k), ctrl(k+1), ctrl(k+2), v-f32(k));
}

fn trackAt(s: f32) -> vec2f {
  let u = clamp(s / totalDistance(), 0.0, 1.0) * f32(NSAMPLES-1);
  let k = min(NSAMPLES-2, i32(floor(u)));
  return mix(gridLoad(0u, vec2i(k,0)).xy,
    gridLoad(0u, vec2i(k+1,0)).xy, fract(u));
}

struct FrameBasis {
  pos: vec2f,
  fwd: vec2f,
  right: vec2f
};

fn frameAt(s: f32) -> FrameBasis {
  let pos = trackAt(s);
  let a = trackAt(max(0.0, s-0.12));
  let b = trackAt(min(totalDistance(), s+0.12));
  let fwd = normalize(b-a+vec2f(0.000001,0.000001));
  return FrameBasis(pos, fwd, vec2f(-fwd.y,fwd.x));
}

fn distanceAt(t: f32) -> f32 {
  let tt = max(0.0,t);
  return clamp(SPEED*(tt+0.6*sin(0.9*tt)/0.9),0.0,totalDistance());
}

fn propInfo(i: i32) -> vec4f {
  return gridLoad(1u,vec2i(i,0));
}
fn propExtra(i: i32) -> vec4f {
  return gridLoad(1u,vec2i(i,1));
}

fn ellipsoid(p: vec3f, r: vec3f) -> f32 {
  let k0 = length(p/r);
  let k1 = length(p/(r*r));
  return k0*(k0-1.0)/max(k1,0.000001);
}
fn stick(p: vec3f,a: vec3f,b: vec3f,ra: f32,rb: f32) -> vec2f {
  let ba = b-a;
  let h = clamp(dot(p-a,ba)/max(dot(ba,ba),0.0000001),0.0,1.0);
  return vec2f(length(p-a-ba*h)-mix(ra,rb,h),h);
}
fn smin(a: f32,b: f32,k: f32) -> f32 {
  let h = max(k-abs(a-b),0.0);
  return min(a,b)-h*h*0.25/k;
}

fn terrainHeight(xz: vec2f) -> f32 {
  var heightValue = 0.0;
  for(var i=0;i<NPROPS;i++){
    let q = propInfo(i);
    let e = propExtra(i);
    let delta = xz-q.xy;
    let radiusValue = e.x;
    if(e.y<0.5){
      let rr = dot(delta,delta)/(radiusValue*radiusValue);
      heightValue=max(heightValue,q.z*sqrt(max(0.0,1.0-rr)));
    }else{
      let sideDistance = abs(dot(delta,vec2f(-sin(e.z),cos(e.z))));
      let alongDistance = abs(dot(delta,vec2f(cos(e.z),sin(e.z))));
      if(alongDistance<radiusValue*1.7){
        heightValue=max(heightValue,
          sqrt(max(0.0,q.z*q.z-sideDistance*sideDistance*0.12)));
      }
    }
  }
  return heightValue;
}

fn solveKnee(hip: vec3f,ankle: vec3f,l1: f32,l2: f32,pole: vec3f) -> vec3f {
  let delta = ankle-hip;
  let dir = normalize(delta+vec3f(0.000001));
  let d = clamp(length(delta),abs(l1-l2)+0.001,l1+l2-0.001);
  let ca = clamp((l1*l1+d*d-l2*l2)/(2.0*l1*d),-1.0,1.0);
  let bend = normalize(pole-dot(pole,dir)*dir+vec3f(0.000001));
  return hip+l1*(ca*dir+sqrt(max(0.0,1.0-ca*ca))*bend);
}

fn bodyPosition(t: f32) -> vec3f {
  let s = distanceAt(t);
  let fr = frameAt(s);
  let a = frameAt(max(0.0,s-0.22));
  let b = frameAt(min(totalDistance(),s+0.22));
  let relief = 0.5*(terrainHeight(a.pos)+terrainHeight(b.pos));
  let sway = 0.012*sin(2.0*PI*s/STRIDE);
  return vec3f(fr.pos.x,0.40+relief+sway,fr.pos.y);
}

fn landingPoint(k: f32,offset: f32,sideValue: f32,row: f32) -> vec3f {
  let s = clamp((k+0.5*DUTY-offset)*STRIDE,0.0,totalDistance());
  let fr = frameAt(s);
  let xz = fr.pos+fr.right*sideValue*(0.48+0.035*row)
    +fr.fwd*(0.24-row*0.16);
  return vec3f(xz.x,terrainHeight(xz)+0.018,xz.y);
}

fn legJoint(i: i32, t: f32, rowId: i32) -> vec3f {
  let s = distanceAt(t);
  let fr = frameAt(s);
  let center = bodyPosition(t);
  let sideValue = select(-1.0,1.0,i>=4);
  let row = f32(i%4);
  let offset = f32((i%4+select(0,1,i>=4))%2)*0.5;
  let cycle = s/STRIDE+offset;
  let n = floor(cycle);
  let phase = fract(cycle);
  let a = landingPoint(n,offset,sideValue,row);
  let b = landingPoint(n+1.0,offset,sideValue,row);
  var foot = a;

  if((phase>=DUTY)&&(s<totalDistance())){
    let u = (phase-DUTY)/(1.0-DUTY);
    let smoothU = u*u*(3.0-2.0*u);
    foot = mix(a,b,smoothU);
    foot.y += 0.24*sin(PI*u);
    foot.y = max(foot.y,terrainHeight(foot.xz)+0.035);
  }

  let hipXZ = fr.pos+fr.right*sideValue*0.16+
    fr.fwd*(0.22-row*0.145);
  let hip = vec3f(hipXZ.x,center.y-0.04,hipXZ.y);
  let ankle = foot-vec3f(fr.right.x*sideValue*0.045,
    -0.045,fr.right.y*sideValue*0.045);
  let pole = vec3f(fr.right.x*sideValue*0.35,1.0,
    fr.right.y*sideValue*0.35);
  let knee = solveKnee(hip,ankle,FEMUR,TIBIA,pole);

  if(rowId==0){return hip;}
  if(rowId==1){return knee;}
  if(rowId==2){return ankle;}
  return foot;
}
`;

// Passe 0 : rééchantillonnage GPU de la courbe à abscisse curviligne.
const simulationWgsl = /* wgsl */ `
fn track(pos: vec2f,frame: u32,time: f32) -> vec4f {
  let index = i32(pos.x);
  let targetDistance = totalDistance()*f32(index)/f32(NSAMPLES-1);
  var traveled = 0.0;
  var previous = curveAt(0.0);
  var answer = previous;
  var found = false;

  for(var j=1;j<=512;j++){
    let current = curveAt(f32(j)/512.0);
    let segmentLength = length(current-previous);
    if((!found)&&(traveled+segmentLength>=targetDistance)){
      let f = clamp((targetDistance-traveled)/
        max(segmentLength,0.000001),0.0,1.0);
      answer = mix(previous,current,f);
      found = true;
    }
    traveled += segmentLength;
    previous = current;
  }
  if(!found){answer=curveAt(1.0);}
  return vec4f(answer,0.0,0.0);
}

fn props(pos: vec2f,frame: u32,time: f32) -> vec4f {
  let i = i32(pos.x);
  let rowId = i32(pos.y);
  let key = seedValueGpu()*131u+u32(i)*16u;
  let s = totalDistance()*(f32(i)+0.65)/10.3;
  let fr = frameAt(s);
  let lateral = (hash01(key+1u)-0.5)*0.35;
  let xz = fr.pos+fr.right*lateral;
  let heightValue = 0.15+0.15*hash01(key+2u);
  let radiusValue = 0.28+0.16*hash01(key+3u);
  let kind = f32(i%2);
  let angleValue = atan2(fr.fwd.y,fr.fwd.x);
  if(rowId==0){
    return vec4f(xz,heightValue,s);
  }
  return vec4f(radiusValue,kind,angleValue,lateral);
}

fn pose(pos: vec2f,frame: u32,time: f32) -> vec4f {
  let i = i32(pos.x);
  let rowId = i32(pos.y);
  let effectiveTime = select(time,freezeTime(),viewMode()==2);
  if(rowId<4){
    return vec4f(legJoint(i,effectiveTime,rowId),1.0);
  }
  let center = bodyPosition(effectiveTime);
  let fr = frameAt(distanceAt(effectiveTime));
  return vec4f(center,atan2(fr.fwd.x,fr.fwd.y));
}
`;

sceneSimulation = new Simulation({
  code: sharedWgsl + simulationWgsl,
  passes: [
    { name: "track", width: NSAMPLES, height: 1 },
    { name: "props", width: NPROPS, height: 2 },
    { name: "pose", width: 8, height: 5 }
  ],
  width: 8,
  height: 5,
  rate: RATE,
  stateless: true,
  inputs: simInputs()
});

// Géométrie SDF : araignée, obstacles, terrain et vues.
const surfaceWgsl = /* wgsl */ `
const SUN_DIR: vec3f = vec3f(${SUN.map(v=>v.toFixed(6)).join(",")});
const SUN_RAD: vec3f = vec3f(${SUN_COLOR.map(v=>(v*SUN_INTENSITY/Math.PI).toFixed(6)).join(",")});
const HORIZON_COL: vec3f = vec3f(${HORIZON.join(",")});
const ZENITH_COL: vec3f = vec3f(${ZENITH.join(",")});
const UNDER_COL: vec3f = vec3f(${UNDER.join(",")});

fn hash2(p: vec2f) -> f32 {
  return fract(sin(dot(p,vec2f(127.1,311.7)))*43758.5453);
}
fn noise2(p: vec2f) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f*f*(3.0-2.0*f);
  return mix(mix(hash2(i),hash2(i+vec2f(1.0,0.0)),u.x),
    mix(hash2(i+vec2f(0.0,1.0)),hash2(i+vec2f(1.0)),u.x),u.y);
}

fn groundDistance(p: vec3f) -> f32 {
  let grit = 0.004*(noise2(p.xz*35.0)-0.5);
  return p.y+grit;
}

fn obstacleMap(p: vec3f) -> vec2f {
  var result = vec2f(1e5,-1.0);
  for(var i=0;i<NPROPS;i++){
    let q = propInfo(i);
    let e = propExtra(i);
    let delta = p-vec3f(q.x,0.0,q.y);
    var d = 1e5;

    if(e.y<0.5){
      let local = delta-vec3f(0.0,-0.025,0.0);
      d = max(ellipsoid(local,vec3f(e.x,q.z+0.025,e.x*0.83)),
        -delta.y);
      d += 0.006*(noise2(p.xz*24.0)-0.5);
    }else{
      let along = vec2f(cos(e.z),sin(e.z));
      let a = vec3f(-along.x*e.x*1.65,q.z*0.50,-along.y*e.x*1.65);
      let b = vec3f(along.x*e.x*1.65,q.z*0.50,along.y*e.x*1.65);
      let radial = stick(delta,a,b,q.z*0.50,q.z*0.50);
      d = radial.x+0.008*sin(radial.y*115.0+
        atan2(delta.z,delta.x)*13.0);
    }

    if(d<result.x){result=vec2f(d,f32(i));}
  }
  return result;
}

fn octaBone(p: vec3f,a: vec3f,b: vec3f,r: f32) -> f32 {
  let v = b-a;
  let len = max(length(v),0.00001);
  let axis = v/len;
  let h = clamp(dot(p-a,axis)/len,0.0,1.0);
  let radial = length((p-a)-axis*dot(p-a,axis));
  let profile = r*(0.18+0.82*(1.0-abs(2.0*h-1.0)));
  return max(radial-profile,abs(dot(p-a,axis)-len*0.5)-len*0.5);
}

fn bodyMap(p: vec3f) -> vec2f {
  let center4 = gridLoad(2u,vec2i(0,4));
  let center = center4.xyz;
  let yaw = center4.w;
  let forward = vec2f(sin(yaw),cos(yaw));
  let right = vec2f(-forward.y,forward.x);
  let delta = p-center;
  let local = vec3f(dot(delta.xz,right),delta.y,dot(delta.xz,forward));

  var best = vec2f(1e5,0.0);
  let mode = viewMode();

  if(mode!=1){
    let thorax = ellipsoid(local-vec3f(0.0,0.015,0.12),
      vec3f(0.18,0.115,0.23));
    let abdomen = ellipsoid(local-vec3f(0.0,0.045,-0.27),
      vec3f(0.235,0.17,0.30));
    let neck = stick(local,vec3f(0.0,0.0,-0.12),
      vec3f(0.0,0.0,-0.05),0.07,0.08).x;
    best = vec2f(smin(min(thorax,abdomen),neck,0.025),1.0);

    // Huit yeux noirs brillants sur le céphalothorax.
    for(var e=0;e<8;e++){
      let col = f32(e%4);
      let row = f32(e/4);
      let eye = vec3f((col-1.5)*0.055,
        0.09+0.012*row,0.25+row*0.045);
      let d = length(local-eye)-0.018;
      if(d<best.x){best=vec2f(d,2.0);}
    }

    // Chélicères.
    for(var j=0;j<2;j++){
      let sideValue = select(-1.0,1.0,j==1);
      let a = vec3f(sideValue*0.065,-0.025,0.29);
      let b = vec3f(sideValue*0.065,-0.12,0.36);
      let d = stick(local,a,b,0.038,0.007).x;
      if(d<best.x){best=vec2f(d,3.0);}
    }

    // Pédipalpes.
    for(var j=0;j<2;j++){
      let sideValue = select(-1.0,1.0,j==1);
      let a = vec3f(sideValue*0.11,-0.045,0.24);
      let b = vec3f(sideValue*0.20,-0.12,0.38);
      let c = vec3f(sideValue*0.16,-0.17,0.45);
      let d = min(stick(local,a,b,0.022,0.015).x,
        stick(local,b,c,0.016,0.005).x);
      if(d<best.x){best=vec2f(d,3.0);}
    }
  }else{
    // Squelette : axe central et articulations orange.
    let d = octaBone(local,vec3f(0.0,0.0,-0.32),
      vec3f(0.0,0.0,0.29),0.09);
    best = vec2f(d,6.0);
  }

  for(var i=0;i<8;i++){
    let hip = gridLoad(2u,vec2i(i,0)).xyz;
    let knee = gridLoad(2u,vec2i(i,1)).xyz;
    let ankle = gridLoad(2u,vec2i(i,2)).xyz;
    let foot = gridLoad(2u,vec2i(i,3)).xyz;

    if(mode==1){
      let d1 = octaBone(p,hip,knee,0.042);
      let d2 = octaBone(p,knee,ankle,0.034);
      let d3 = octaBone(p,ankle,foot,0.018);
      let d = min(d1,min(d2,d3));
      if(d<best.x){best=vec2f(d,6.0);}
      let joint = min(length(p-hip),min(length(p-knee),
        min(length(p-ankle),length(p-foot))))-0.044;
      if(joint<best.x){best=vec2f(joint,7.0);}
    }else if(mode==2){
      // Deux tiges parallèles par segment.
      let offset = vec3f(right.x*0.023,0.0,right.y*0.023);
      for(var j=0;j<2;j++){
        let signValue = select(-1.0,1.0,j==1);
        let shift = offset*signValue;
        let d = min(stick(p,hip+shift,knee+shift,0.014,0.014).x,
          stick(p,knee+shift,ankle+shift,0.011,0.011).x);
        if(d<best.x){best=vec2f(d,8.0);}
      }
      let tarse = stick(p,ankle,foot,0.012,0.003).x;
      if(tarse<best.x){best=vec2f(tarse,8.0);}
      let nut = min(length(p-hip),min(length(p-knee),
        length(p-ankle)))-0.038;
      if(nut<best.x){best=vec2f(nut,9.0);}
    }else{
      let d1 = stick(p,hip,knee,0.034,0.024);
      let d2 = stick(p,knee,ankle,0.025,0.012);
      let d3 = stick(p,ankle,foot,0.012,0.003);
      let d = min(d1.x,min(d2.x,d3.x));
      if(d<best.x){
        let band = select(0.0,1.0,
          sin(38.0*select(d2.y,d1.y,d1.x<d2.x))>0.25);
        best=vec2f(d,4.0+band);
      }
      let joint = min(length(p-hip),min(length(p-knee),
        length(p-ankle)))-0.037;
      if(joint<best.x){best=vec2f(joint,3.0);}
    }
  }
  return best;
}

fn mapScene(p: vec3f) -> vec2f {
  let ground = groundDistance(p);
  let obstacle = obstacleMap(p);
  var result = vec2f(ground,0.0);

  if(obstacle.x<result.x){
    result=vec2f(obstacle.x,10.0+obstacle.y);
  }

  let center = gridLoad(2u,vec2i(0,4)).xyz;
  let bound = length(p-center)-1.35;
  if(bound<0.1){
    let spider = bodyMap(p);
    if(spider.x<result.x){result=spider;}
  }
  return result;
}

fn sdf(p: vec3f,time: f32) -> f32 {
  return mapScene(p).x;
}

fn groundColor(p: vec3f) -> vec3f {
  let coarse = noise2(p.xz*2.5);
  let fine = noise2(p.xz*45.0);
  var col = mix(vec3f(0.25,0.19,0.125),
    vec3f(0.42,0.32,0.21),coarse);
  col *= 0.80+0.35*fine;

  // Cailloux répartis par cellules.
  let cell = floor(p.xz*6.0);
  let jitter = vec2f(hash2(cell),hash2(cell+17.3));
  let pebble = length(fract(p.xz*6.0)-jitter);
  if(pebble<0.16){
    col=mix(col,vec3f(0.45,0.43,0.38),0.65);
  }

  // Pointillés réguliers sur la trajectoire.
  var closest = 1e5;
  var distanceAlong = 0.0;
  for(var i=0;i<NSAMPLES;i++){
    let q = gridLoad(0u,vec2i(i,0)).xy;
    let d = length(p.xz-q);
    if(d<closest){
      closest=d;
      distanceAlong=totalDistance()*f32(i)/127.0;
    }
  }
  let dash = fract(distanceAlong/0.32);
  if((closest<0.035)&&(dash<0.60)){
    col=mix(col,vec3f(0.80,0.67,0.39),0.85);
  }

  return col;
}

fn surfaceColor(p: vec3f) -> vec4f {
  let hit = mapScene(p);
  let id = hit.y;
  let mode = viewMode();

  if(id<0.5){
    if(mode==1){
      let gx = abs(fract(p.x)-0.5);
      let gz = abs(fract(p.z)-0.5);
      var col = vec3f(0.31,0.33,0.35);
      if(min(gx,gz)>0.488){col=vec3f(0.46,0.48,0.50);}
      if(abs(p.x)<0.012){col=vec3f(0.78,0.16,0.12);}
      if(abs(p.z)<0.012){col=vec3f(0.16,0.73,0.23);}
      return vec4f(col,0.88);
    }
    return vec4f(groundColor(p),0.92);
  }

  if(id>=10.0){
    let index = i32(id-10.0+0.1);
    let extra = propExtra(index);
    if(extra.y<0.5){
      let n = noise2(p.xz*17.0);
      let lichen = noise2(p.xz*7.0);
      var col = mix(vec3f(0.29,0.31,0.32),
        vec3f(0.51,0.50,0.45),n);
      if(lichen>0.66){
        col=mix(col,vec3f(0.40,0.48,0.25),0.75);
      }
      return vec4f(col,0.90);
    }

    let prop = propInfo(index);
    let delta = p.xz-prop.xy;
    let along = dot(delta,vec2f(cos(extra.z),sin(extra.z)));
    let grain = noise2(vec2f(along*4.0,p.y*35.0));
    let bark = sin(along*18.0+grain*8.0);
    var col = mix(vec3f(0.16,0.085,0.045),
      vec3f(0.36,0.21,0.105),0.5+0.5*bark);

    // Cernes visibles sur les tranches.
    if(abs(along)>extra.x*1.52){
      let radial = length(vec2f(p.y-prop.z*0.5,
        dot(delta,vec2f(-sin(extra.z),cos(extra.z)))));
      let rings = 0.5+0.5*sin(radial*120.0+noise2(p.xz*8.0)*3.0);
      col=mix(vec3f(0.50,0.31,0.16),
        vec3f(0.29,0.16,0.08),rings);
    }
    return vec4f(col,0.94);
  }

  if(id<1.5){
    let center4 = gridLoad(2u,vec2i(0,4));
    let yaw = center4.w;
    let fwd = vec2f(sin(yaw),cos(yaw));
    let right = vec2f(-fwd.y,fwd.x);
    let delta = p-center4.xyz;
    let local = vec3f(dot(delta.xz,right),delta.y,dot(delta.xz,fwd));

    if(mode==2){
      return vec4f(0.76,0.81,0.87,1.09);
    }

    let pattern = sin(24.0*local.z+
      19.0*abs(local.x)+2.0*sin(local.z*13.0));
    let baseCol = mix(vec3f(0.18,0.085,0.040),
      vec3f(0.44,0.245,0.115),0.5+0.5*pattern);
    return vec4f(baseCol,0.42);
  }

  if(id<2.5){return vec4f(0.008,0.012,0.018,0.045);}
  if(id<3.5){return vec4f(0.12,0.055,0.028,0.34);}
  if(id<4.5){return vec4f(0.37,0.19,0.085,0.48);}
  if(id<5.5){return vec4f(0.13,0.065,0.035,0.55);}
  if(id<6.5){return vec4f(0.85,0.48,0.16,0.47);}
  if(id<7.5){return vec4f(1.0,0.43,0.08,0.33);}
  if(id<8.5){return vec4f(0.72,0.78,0.86,1.08);}
  return vec4f(0.44,0.48,0.54,1.14);
}

fn attributes(p: vec3f,time: f32) -> vec4f {
  return surfaceColor(p);
}

fn skyColor(rd: vec3f) -> vec3f {
  let u = sqrt(clamp(rd.y,0.0,1.0));
  var col = mix(HORIZON_COL,ZENITH_COL,u);
  col = mix(col,UNDER_COL,1.0-smoothstep(-0.15,0.0,rd.y));
  let halo = pow(max(dot(rd,SUN_DIR),0.0),48.0)*1.2;
  return col+SUN_RAD*(PI/2.2)*halo;
}

fn softShadow(ro: vec3f,rd: vec3f) -> f32 {
  var result = 1.0;
  var rayT = 0.012;
  for(var i=0;i<40;i++){
    let h = mapScene(ro+rd*rayT).x;
    result=min(result,12.0*h/rayT);
    rayT+=clamp(h,0.008,0.30);
    if((result<0.003)||(rayT>3.0)){break;}
  }
  return clamp(result,0.0,1.0);
}

fn occlusion(p: vec3f,n: vec3f) -> f32 {
  var occ = 0.0;
  var sca = 1.0;
  for(var i=0;i<5;i++){
    let h = 0.012+0.11*f32(i)/4.0;
    occ+=(h-mapScene(p+n*h).x)*sca;
    sca*=0.8;
  }
  return clamp(1.0-2.5*occ,0.0,1.0);
}

fn shade(p: vec3f,n: vec3f,rd: vec3f,t: f32,
  time: f32,uv: vec2f) -> vec3f {

  let materialData = surfaceColor(p);
  let rough = select(materialData.w,
    materialData.w-1.0,materialData.w>1.0);
  let shadow = softShadow(p+n*0.006,SUN_DIR);
  let occ = occlusion(p,n);
  let ndl = max(dot(n,SUN_DIR),0.0);
  let ndv = max(dot(n,-rd),0.05);
  let halfVector = normalize(SUN_DIR-rd);
  let ndh = max(dot(n,halfVector),0.0);
  let alpha2 = max(pow(rough,4.0),0.0005);
  let dd = ndh*ndh*(alpha2-1.0)+1.0;
  let fresnel = 0.04+0.96*
    pow(1.0-max(dot(halfVector,-rd),0.0),5.0);
  let spec = alpha2/(PI*dd*dd)*fresnel*ndl/
    (4.0*max(ndl,ndv));

  let ambient = mix(vec3f(0.18,0.13,0.09),
    0.45*HORIZON_COL+0.55*ZENITH_COL,0.5+0.5*n.y);

  var col = materialData.xyz*
    (SUN_RAD*ndl*shadow+ambient*occ)+
    SUN_RAD*spec*shadow;

  col+=skyColor(reflect(rd,n))*
    (0.04+0.96*pow(1.0-ndv,5.0))*occ*(1.0-rough);

  let fog = 1.0-exp(-pow(
    length((p-cameraEye()).xz)/20.0,4.0));

  return mix(col,
    skyColor(normalize(vec3f(rd.x,0.01,rd.z))),fog);
}

fn sky(rd: vec3f,time: f32,uv: vec2f) -> vec3f {
  return skyColor(rd);
}
`;

spiderField = new ImplicitSurface({
  simulation: sceneSimulation,
  follow: true,
  bounds: {
    min: [-30, -0.45, -30],
    max: [30, 3.0, 30]
  },
  maxSteps: 256,
  precision: 0.0005,
  normalEpsilon: 0.0008,
  stepScale: 0.78,
  sdf: sharedWgsl + surfaceWgsl
});

// Matériau à attributs SDF : couleur, métal et rugosité.
sdfAttributes = new Geompropvalue("vector4");
sdfAttributes.geomprop = "sdf";

sdfTint = new Convert("ND_convert_vector4_color3");
sdfTint.in = sdfAttributes.out;

sdfChannels = new Separate4("ND_separate4_vector4");
sdfChannels.in = sdfAttributes.out;

sdfMetal = new Ifgreater("float");
sdfMetal.value1 = sdfChannels.outw;
sdfMetal.value2 = 1;
sdfMetal.in1 = 1;
sdfMetal.in2 = 0;

spiderMaterial = new StandardSurface();
spiderMaterial.base_color = sdfTint.out;
spiderMaterial.metalness = sdfMetal.out;
spiderMaterial.specular_roughness = sdfChannels.outw - sdfMetal.out;
spiderMaterial.specular = 1;
spiderField.material = spiderMaterial;

// Verre légèrement bleuté : vraies sphères réfractantes en mode Robot.
glassMaterial = new StandardSurface();
glassMaterial.base_color = [0.85, 0.94, 1.0];
glassMaterial.specular = 1;
glassMaterial.specular_roughness = 0.035;
glassMaterial.specular_IOR = 1.48;
glassMaterial.transmission = 0.96;
glassMaterial.transmission_color = [0.82, 0.93, 1.0];

for (let i = 0; i < 8; i++) {
  for (let j = 0; j < 3; j++) {
    const bead = new Sphere({
      radius: j === 1 ? 0.044 : 0.037,
      resolution: 24,
      visible: false,
      material: glassMaterial
    });
    glassBeads.push(bead);
  }
}

const updateGlass = t => {
  let pose, index, leg, joints;
  pose = poseJs(t);
  index = 0;
  for (let i = 0; i < 8; i++) {
    leg = pose.legs[i];
    joints = [leg.hip, leg.knee, leg.ankle];
    for (let j = 0; j < 3; j++) {
      glassBeads[index].translate = joints[j];
      index++;
    }
  }
};

// Lumière et environnement cohérents entre les deux moteurs.
skyDome = new DomeLight({
  texture: skyHdr,
  intensity: 1
});

sunLight = new DistantLight({
  rotate: [
    -Math.asin(SUN[1]) * 180 / Math.PI,
    Math.atan2(SUN[0], SUN[2]) * 180 / Math.PI,
    0
  ],
  color: SUN_COLOR,
  intensity: SUN_INTENSITY
});

// Horloge de la timeline USD : 24 codes temporels par seconde.
clockKeeper = new Sphere({
  radius: 0.001,
  translate: [0, -5, 0],
  visible: false,
  visibilityKeyframes: [
    { time: 0, visible: false },
    { time: Math.ceil(durationSeconds * FPS), visible: false }
  ]
});

// Configuration initiale du rendu.
render.backend = "raster";
render.resolution = "1280x720";
render.environment = true;
render.tonemap = "acesFilmic";
render.exposure = 0;
render.depth = 8;
render.denoise = false;

setCamera(chaseCamera(STILL));
await setTime(STILL * FPS);
await render(1);

// Application centralisée des trois vues.
const setView = async selected => {
  let t;
  viewName = selected;
  viewChoice.value = selected;
  t = time() / FPS;

  if (selected === "Robot") {
    robotTime = t;
    robotFrozen = true;
    updateGlass(robotTime);
    for (const bead of glassBeads) bead.visible = true;

    sceneSimulation.inputs = simInputs();
    render.backend = "pathtracing";
    render.depth = 10;
    render.denoise = true;
    render.environment = true;
    render.resolution = "1280x720";

    await setTime(Math.round(t * FPS));
    await render(256);
  } else {
    robotFrozen = false;
    for (const bead of glassBeads) bead.visible = false;

    sceneSimulation.inputs = simInputs();
    render.backend = "raster";
    render.depth = 8;
    render.denoise = false;
    render.resolution = "1280x720";

    await setTime(Math.round(t * FPS));
    await render(1);
  }

  resync = true;
};

const setFollowing = enabled => {
  following = enabled;
  followButton.active = enabled;
  if (enabled) setCamera(chaseCamera(time() / FPS));
};

const setSearching = enabled => {
  searching = enabled;
  searchButton.active = enabled;
  searchButton.label = enabled ? "Recherche : active" : "Recherche";
};

// Ajout d'un point : la limite de 12 contrôles est conservée.
// Les points les plus anciens sont retirés après insertion.
const addDestination = (x, z) => {
  let last, dx, dz, d;
  last = points[points.length - 1];
  dx = x - last[0];
  dz = z - last[1];
  d = Math.hypot(dx, dz);

  if (d < 0.15) return;

  points.push([x, z]);
  if (points.length > NPTS) points.shift();

  // Recalcul de la longueur, de l'horloge et des entrées GPU.
  let raw, previous, accum, target, index, f;
  raw = [];
  previous = curveJs(0);
  accum = 0;
  raw.push({ p: previous, s: 0 });

  for (let i = 1; i <= 512; i++) {
    const p = curveJs(i / 512);
    accum += Math.hypot(p[0]-previous[0],p[1]-previous[1]);
    raw.push({ p, s: accum });
    previous = p;
  }

  totalLength = accum;
  sampled = [];
  index = 0;

  for (let i = 0; i < NSAMPLES; i++) {
    target = totalLength*i/(NSAMPLES-1);
    while(index<raw.length-2 && raw[index+1].s<target) index++;
    f = (target-raw[index].s)/
      Math.max(1e-8,raw[index+1].s-raw[index].s);
    sampled.push([
      mixJs(raw[index].p[0],raw[index+1].p[0],f),
      mixJs(raw[index].p[1],raw[index+1].p[1],f)
    ]);
  }

  durationSeconds = totalLength/SPEED+5;
  sceneSimulation.inputs = simInputs();
  clockKeeper.visibilityKeyframes = [
    { time: 0, visible: false },
    { time: Math.ceil(durationSeconds*FPS), visible: false }
  ];
  resync = true;
};

const restart = async () => {
  let newSeed;
  newSeed = Math.floor(Math.random()*1000000)+1;
  generateTrack(newSeed);

  robotTime = STILL;
  sceneSimulation.inputs = simInputs();

  clockKeeper.visibilityKeyframes = [
    { time: 0, visible: false },
    { time: Math.ceil(durationSeconds*FPS), visible: false }
  ];

  if (viewName === "Robot") {
    updateGlass(robotTime);
  }

  shownCode = STILL*FPS;
  await setTime(shownCode);
  if (following) setCamera(chaseCamera(STILL));

  if (viewName === "Robot") {
    await render(256);
  } else {
    await render(1);
  }

  resync = true;
};

// Interface utilisateur.
viewChoice = addChoice("Vue", VIEWS, async value => {
  await setView(value);
});

followButton = addButton("Suivi caméra", () => {
  setFollowing(!following);
});
followButton.active = following;

searchButton = addButton("Recherche", () => {
  setSearching(!searching);
});
searchButton.active = searching;

newTrackButton = addButton("Nouveau parcours", async () => {
  await restart();
});

helpText = addText(
  "ARAIGNÉE · MaterialX WebGPU\n" +
  "8 pattes · IK analytique · marche tétrapode alternée\n" +
  "12 points Catmull-Rom · 10 obstacles · 60 pas/s\n\n" +
  "Play / Stop : contrôler la marche\n" +
  "Curseur : choisir un instant de la simulation\n" +
  "Vue : Corps / Squelette / Robot\n" +
  "Suivi caméra : poursuivre ou libérer la caméra\n" +
  "Recherche : cliquer sur le sol pour ajouter une destination\n" +
  "Nouveau parcours : générer un autre chemin\n\n" +
  "V : changer de vue\n" +
  "F : activer / désactiver le suivi caméra\n" +
  "R : nouveau parcours\n\n" +
  "Robot : pose figée, chrome et verre,\n" +
  "path tracing débruité à 256 échantillons.\n" +
  "Image initiale : t = 6 s · 1280 × 720"
);

onKey(async event => {
  if (event.type !== "down" || event.repeat) return;

  if (event.code === "KeyV") {
    await setView(VIEWS[(VIEWS.indexOf(viewName)+1)%VIEWS.length]);
  } else if (event.code === "KeyF") {
    setFollowing(!following);
  } else if (event.code === "KeyR") {
    await restart();
  } else {
    return;
  }

  event.preventDefault();
});

onClick(({ ray }) => {
  let hit, x, z;
  if (!searching) return;
  if (ray.direction[1] >= -0.0001) return;

  hit = -ray.origin[1]/ray.direction[1];
  if (hit <= 0) return;

  x = ray.origin[0]+hit*ray.direction[0];
  z = ray.origin[2]+hit*ray.direction[2];

  addDestination(x,z);
});

onFrame(async ({ dt, elapsed, keys }) => {
  let now;

  if (frameBusy) return;
  frameBusy = true;

  try {
    if (resync) {
      resync = false;
      await setTime(shownCode);
      return;
    }

    now = time();

    if (now !== shownCode) {
      shownCode = now;

      if (following) {
        setCamera(chaseCamera(now/FPS));
      }
    }
  } finally {
    frameBusy = false;
  }
});