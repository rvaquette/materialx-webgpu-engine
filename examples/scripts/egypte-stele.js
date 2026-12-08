// npm run script -- examples/scripts/egypte-stele.js --out renders/egypte --timeout 1800000
// All stone, sand and engraved marks use procedural MaterialX nodes.
const mobile = capabilities()?.mobile === true;
const inscription = "MEMORIA";
const engravingDepth = 0.012;

const position = new Position();
position.space = "world";
const uv = new Texcoord("vector2");
const st = new Separate2();
st.in = uv.out;
const x = (st.outx - 0.5) * 2.1, y = (st.outy - 0.5) * 3;
const faceNormal = new Normal();
const normalParts = new Separate3("ND_separate3_vector3");
normalParts.in = faceNormal.out;

const smooth = (value, low, high) => {
  const ramp = new Smoothstep("float");
  ramp.in = value;
  ramp.low = low;
  ramp.high = high;
  return ramp.out;
};
const noise = (frequency, octaves) => {
  const field = new Fractal3d("float");
  field.position = position.out * frequency;
  field.octaves = octaves;
  return field.out;
};
const mineral = noise(2.8, 4);
const weather = noise(11, 3);
const grain = noise(95, 2);

// Analytic stroke distances: no font, image, SVG or baked text texture.
const segment = (px, py, ax, ay, bx, by) => {
  const dx = bx - ax, dy = by - ay;
  if (dx === 0) {
    const gap = Math.max(Math.max(Math.min(ay, by) - py, py - Math.max(ay, by)), 0);
    return Math.sqrt((px - ax) ** 2 + gap ** 2);
  }
  if (dy === 0) {
    const gap = Math.max(Math.max(Math.min(ax, bx) - px, px - Math.max(ax, bx)), 0);
    return Math.sqrt((py - ay) ** 2 + gap ** 2);
  }
  const t = Math.min(Math.max(((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy), 0), 1);
  return Math.sqrt((px - ax - t * dx) ** 2 + (py - ay - t * dy) ** 2);
};
const ellipse = (px, py, cx, cy, rx, ry) =>
  Math.abs(Math.sqrt(((px - cx) / rx) ** 2 + ((py - cy) / ry) ** 2) - 1) * Math.min(rx, ry);
const glyphs = {
  M: [[0, 0, 0, 1], [0, 1, 0.5, 0.45], [0.5, 0.45, 1, 1], [1, 1, 1, 0]],
  E: [[0, 0, 0, 1], [0, 1, 1, 1], [0, 0.5, 0.8, 0.5], [0, 0, 1, 0]],
  R: [[0, 0, 0, 1], [0, 1, 0.8, 1], [0.8, 1, 1, 0.75], [1, 0.75, 0.8, 0.5],
    [0.8, 0.5, 0, 0.5], [0.45, 0.5, 1, 0]],
  I: [[0.5, 0, 0.5, 1], [0, 1, 1, 1], [0, 0, 1, 0]],
  A: [[0, 0, 0.5, 1], [0.5, 1, 1, 0], [0.22, 0.43, 0.78, 0.43]],
};
let lettering = 100;
const advance = 0.237, letterWidth = 0.153, letterHeight = 0.25;
const textWidth = (inscription.length - 1) * advance + letterWidth;
for (let i = 0; i < inscription.length; i++) {
  const left = -textWidth / 2 + i * advance;
  if (inscription[i] === "O") {
    lettering = Math.min(lettering, ellipse(x, y, left + letterWidth / 2, 0.35 + letterHeight / 2,
      letterWidth / 2, letterHeight / 2));
  } else {
    const strokes = glyphs[inscription[i]];
    check(strokes !== undefined, `Supported inscription letter: ${inscription[i]}`);
    for (const [ax, ay, bx, by] of strokes) {
      lettering = Math.min(lettering, segment(x, y, left + ax * letterWidth, 0.35 + ay * letterHeight,
        left + bx * letterWidth, 0.35 + by * letterHeight));
    }
  }
}

// Decorative winged sun and ankh, not a purported hieroglyphic translation.
let ornament = ellipse(x, y, 0, 1.01, 0.12, 0.12);
for (const side of [-1, 1]) {
  ornament = Math.min(ornament, segment(x, y, side * 0.16, 1.02, side * 0.71, 1.13));
  for (let feather = 0; feather < 5; feather++) {
    const start = 0.2 + feather * 0.105;
    ornament = Math.min(ornament, segment(x, y, side * start, 1.01 + feather * 0.018,
      side * (start + 0.1), 0.87 + feather * 0.035));
  }
}
ornament = Math.min(ornament, ellipse(x, y, 0, -0.15, 0.12, 0.17));
ornament = Math.min(ornament, segment(x, y, 0, -0.32, 0, -0.85));
ornament = Math.min(ornament, segment(x, y, -0.24, -0.4, 0.24, -0.4));
ornament = Math.min(ornament, segment(x, y, -0.47, -1.02, 0.47, -1.02));
ornament = Math.min(ornament, segment(x, y, -0.32, -1.1, 0.32, -1.1));

const frame = Math.abs(Math.max(Math.abs(x) - 0.88, Math.abs(y + 0.04) - 1.27));
const marks = Math.min(lettering, ornament, frame);
const front = smooth(normalParts.outz, 0.65, 0.9);
const carving = (1 - smooth(marks + weather * 0.0012, 0.002, 0.018)) * front;
const edgeDistance = Math.min(1.05 - Math.abs(x), 1.5 - Math.abs(y));
const wornEdges = 1 - smooth(edgeDistance + weather * 0.025, 0.015, 0.14);

const limestoneColor = new Mix("color3");
limestoneColor.bg = [0.49, 0.355, 0.215];
limestoneColor.fg = [0.73, 0.605, 0.425];
limestoneColor.mix = Math.min(Math.max(0.52 + mineral * 0.4 + weather * 0.08 + wornEdges * 0.18, 0), 1);
const recessColor = new Mix("color3");
recessColor.bg = limestoneColor.out;
recessColor.fg = [0.23, 0.155, 0.083];
recessColor.mix = carving * 0.58;

const pores = new Bump();
pores.height = grain * 0.00007 + weather * 0.00012;
const limestone = new StandardSurface();
limestone.base_color = recessColor.out;
limestone.specular = 0.25;
limestone.specular_roughness = Math.min(Math.max(0.79 + grain * 0.08 - wornEdges * 0.08, 0.6), 0.95);
limestone.normal = pores.out;
const engravedRelief = new Displacement("ND_displacement_float");
engravedRelief.displacement = carving * -engravingDepth;
const steleMaterial = new Surfacematerial();
steleMaterial.surfaceshader = limestone.out;
steleMaterial.displacementshader = engravedRelief.out;

const masonryBump = new Bump();
masonryBump.height = weather * 0.0003 + grain * 0.0001;
const masonry = new StandardSurface();
masonry.base_color = limestoneColor.out;
masonry.specular = 0.2;
masonry.specular_roughness = 0.87;
masonry.normal = masonryBump.out;
const blue = new StandardSurface();
blue.base_color = [0.025, 0.115, 0.16];
blue.specular_roughness = 0.65;

const sandPosition = new Position();
sandPosition.space = "world";
const sandParts = new Separate3("ND_separate3_vector3");
sandParts.in = sandPosition.out;
const sandNoise = new Fractal3d("float");
sandNoise.position = sandPosition.out * 4;
sandNoise.octaves = 3;
const sandGrain = new Noise3d("float");
sandGrain.position = sandPosition.out * 140;
const ripples = Math.sin(sandParts.outx * 23 + Math.sin(sandParts.outz * 1.5) * 2 + sandNoise.out * 1.8);
const sandBump = new Bump();
sandBump.height = ripples * 0.0003 + sandGrain.out * 0.00006;
const sandColor = new Mix("color3");
sandColor.bg = [0.46, 0.295, 0.13];
sandColor.fg = [0.69, 0.51, 0.28];
sandColor.mix = Math.min(Math.max(0.5 + sandNoise.out * 0.3, 0), 1);
const sand = new StandardSurface();
sand.base_color = sandColor.out;
sand.normal = sandBump.out;
sand.specular = 0.15;
sand.specular_roughness = 0.92;

// Round and erode the silhouette in geometry, independently of surface shading.
const roundedBlock = (half, radius, at, material, resolution) => {
  const block = new Cube({ size: 2, resolution, translate: at, material });
  block.deform = p => {
    const q = p.map((v, i) => v * half[i]);
    const core = q.map((v, i) => Math.max(-half[i] + radius, Math.min(half[i] - radius, v)));
    const delta = q.map((v, i) => v - core[i]);
    const length = Math.hypot(...delta);
    const wear = 0.008 * (0.5 + 0.5 * Math.sin(q[0] * 19 + q[1] * 13 + q[2] * 17))
      * (0.5 + 0.5 * Math.sin(q[1] * 31 - q[0] * 11));
    return core.map((v, i) => v + delta[i] / length * (radius - wear));
  };
  return block;
};

const stele = roundedBlock([1.05, 1.5, 0.24], 0.105, [0, 1.92, 0], steleMaterial, mobile ? 144 : 256);
const pedestal = roundedBlock([1.3, 0.21, 0.52], 0.075, [0, 0.21, 0], masonry, 12);
const step = roundedBlock([1.62, 0.1, 0.82], 0.045, [0, 0.065, 0.08], masonry, 10);
const desert = new Plane({ width: 180, length: 180, resolution: 100, material: sand });
desert.deform = p => [p[0], -0.08 + 0.055 * Math.sin(p[0] * 0.48) * Math.sin(p[2] * 0.6), p[2]];

for (const side of [-1, 1]) {
  for (let row = 0; row < 3; row++) {
    const cx = side * 3.65, cz = -2.6 - row * 4.1;
    new Cube({ size: 1, scale: [1.32, 0.27, 1.32], translate: [cx, 0.12, cz], material: masonry });
    new Cylinder({ radius: 0.6, height: 0.22, translate: [cx, 0.36, cz], material: masonry });
    const shaft = new Cylinder({ radius: 0.39, height: 3.85, resolution: 64,
      translate: [cx, 2.38, cz], material: masonry });
    shaft.deform = p => {
      const taper = 1 - (p[1] + 1.925) * 0.026;
      const flutes = 1 + 0.022 * Math.cos(Math.atan2(p[2], p[0]) * 16);
      return [p[0] * taper * flutes, p[1], p[2] * taper * flutes];
    };
    new Cone({ radius: 0.66, height: 0.6, scale: [1, -1, 1],
      translate: [cx, 4.34, cz], material: masonry });
    new Cylinder({ radius: 0.47, height: 0.09, translate: [cx, 4.1, cz], material: blue });
    new Cube({ size: 1, scale: [1.43, 0.3, 1.43], translate: [cx, 4.79, cz], material: masonry });
  }
  new Cube({ size: 1, scale: [1.1, 0.48, 10.1], translate: [side * 3.65, 5.12, -6.7], material: masonry });
  const obelisk = new Cube({ size: 1, resolution: 8, translate: [side * 2.13, 1.85, -4.4], material: masonry });
  obelisk.deform = p => {
    const width = 0.54 - (p[1] + 0.5) * 0.21;
    return [p[0] * width, p[1] * 3.7, p[2] * width];
  };
  new Cone({ radius: 0.2334, height: 0.42, resolution: 4, rotate: [0, 45, 0],
    translate: [side * 2.13, 3.91, -4.4], material: masonry });
}

new Cone({ radius: 7, height: 6.8, resolution: 4, rotate: [0, 45, 0],
  translate: [-8.7, 3.3, -19], material: masonry });
new Cone({ radius: 9.5, height: 9.2, resolution: 4, rotate: [0, 45, 0],
  translate: [5.8, 4.5, -27], material: masonry });
new Cone({ radius: 4.7, height: 4.6, resolution: 4, rotate: [0, 45, 0],
  translate: [-17, 2.2, -25], material: masonry });

for (let i = 0; i < 12; i++) {
  const side = i % 2 === 0 ? -1 : 1;
  roundedBlock([0.24 + (i % 3) * 0.07, 0.13, 0.22], 0.055,
    [side * (2.1 + (i % 4) * 0.51), 0.08, -0.4 - i * 0.66], masonry, 4);
}

const sky = new EnvironmentShader();
sky.model = "gradient";
sky.zenithColor = [0.16, 0.29, 0.39];
sky.horizonColor = [0.73, 0.61, 0.43];
sky.groundColor = [0.22, 0.15, 0.085];
sky.sunIntensity = 0;
await environment(sky.out);
new DistantLight({ rotate: [-38, -48, 0], intensity: 3.1, color: [1, 0.84, 0.63] });

// await save("stele-calcaire.mtlx", steleMaterial);
render.environment = true;
render.tonemap = "acesFilmic";
render.exposure = 0;
render.resolution = mobile ? 256 : 1024;
setCamera({ eye: [4.6, 3.8, 13], target: [0, 2.4, -3.5], fov: 52 });
render.backend = "raster";
// await save("egypte-raster.png");
check(stats().drawnBy === "raster", "Egyptian scene rendered with the raster backend");
// await save("egypte.png");

render.resolution = mobile ? 256 : 1024;
setCamera({ eye: [1.7, 2.6, 5.8], target: [0, 1.92, 0], fov: 39 });
await render(1);
// await save("stele-detail.png");
// await save("egypte.usda");
