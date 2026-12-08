// npm run script -- examples/scripts/egypte-stele-gros-plan.js --out renders/egypte-gros-plan --timeout 1800000
// Independent close-up scene; the reference photograph is not used as a texture.
const mobile = capabilities()?.mobile === true;
const engravingDepth = 0.045;
const strokeRadius = 0.032;
const inscription = "MEMORIA";

const uv = new Texcoord("vector2");
const st = new Separate2();
st.in = uv.out;
const x = (st.outx - 0.5) * 2.1;
const y = (st.outy - 0.5) * 3;
const stonePosition = new Combine3("vector3");
stonePosition.in1 = x;
stonePosition.in2 = y;
stonePosition.in3 = 0;
const objectPosition = new Position();
objectPosition.space = "object";
const objectParts = new Separate3("ND_separate3_vector3");
objectParts.in = objectPosition.out;

const smooth = (value, low, high) => {
  const ramp = new Smoothstep("float");
  ramp.in = value;
  ramp.low = low;
  ramp.high = high;
  return ramp.out;
};
const fractal = (frequency, octaves) => {
  const field = new Fractal3d("float");
  field.position = stonePosition.out * frequency;
  field.octaves = octaves;
  return field.out;
};
const patches = fractal(2.6, 3);
const erosion = fractal(17, 3);
const grains = fractal(105, 2);
const cells = new Worleynoise3d("float");
cells.position = stonePosition.out * 32;
cells.style = 0;
const pits = 1 - smooth(cells.out, 0.12, 0.35);

const segment = (ax, ay, bx, by) => {
  const dx = bx - ax, dy = by - ay;
  if (dx === 0) {
    const gap = Math.max(Math.max(Math.min(ay, by) - y, y - Math.max(ay, by)), 0);
    return Math.sqrt((x - ax) ** 2 + gap ** 2);
  }
  if (dy === 0) {
    const gap = Math.max(Math.max(Math.min(ax, bx) - x, x - Math.max(ax, bx)), 0);
    return Math.sqrt((y - ay) ** 2 + gap ** 2);
  }
  const t = Math.min(Math.max(((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy), 0), 1);
  return Math.sqrt((x - ax - t * dx) ** 2 + (y - ay - t * dy) ** 2);
};
const ellipse = (cx, cy, rx, ry) =>
  Math.abs(Math.sqrt(((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2) - 1) * Math.min(rx, ry);
const glyphs = {
  M: [[0, 0, 0, 1], [0, 1, 0.5, 0.45], [0.5, 0.45, 1, 1], [1, 1, 1, 0]],
  E: [[0, 0, 0, 1], [0, 1, 1, 1], [0, 0.5, 0.8, 0.5], [0, 0, 1, 0]],
  R: [[0, 0, 0, 1], [0, 1, 0.8, 1], [0.8, 1, 1, 0.75], [1, 0.75, 0.8, 0.5],
    [0.8, 0.5, 0, 0.5], [0.45, 0.5, 1, 0]],
  I: [[0.5, 0, 0.5, 1], [0, 1, 1, 1], [0, 0, 1, 0]],
  A: [[0, 0, 0.5, 1], [0.5, 1, 1, 0], [0.22, 0.43, 0.78, 0.43]],
};
let letters = 100;
const letterWidth = 0.155, letterHeight = 0.29, advance = 0.245;
const textWidth = advance * (inscription.length - 1) + letterWidth;
for (let i = 0; i < inscription.length; i++) {
  const left = -textWidth / 2 + advance * i;
  if (inscription[i] === "O") {
    letters = Math.min(letters, ellipse(left + letterWidth / 2, 0.46 + letterHeight / 2,
      letterWidth / 2, letterHeight / 2));
  } else {
    const strokes = glyphs[inscription[i]];
    check(strokes !== undefined, `Supported inscription letter: ${inscription[i]}`);
    for (const [ax, ay, bx, by] of strokes) {
      letters = Math.min(letters, segment(left + ax * letterWidth, 0.46 + ay * letterHeight,
        left + bx * letterWidth, 0.46 + by * letterHeight));
    }
  }
}

// Broad decorative incisions, rather than a transcription of the photographed wall.
let symbols = ellipse(0, 1.08, 0.145, 0.145);
for (const side of [-1, 1]) {
  symbols = Math.min(symbols, segment(side * 0.22, 1.12, side * 0.69, 1.21));
  for (let feather = 0; feather < 3; feather++) {
    const offset = feather * 0.15;
    symbols = Math.min(symbols, segment(side * (0.25 + offset), 1.08 + offset * 0.15,
      side * (0.35 + offset), 0.94 + offset * 0.15));
  }
  symbols = Math.min(symbols, segment(side * 0.55, -0.75, side * 0.55, -0.18));
  symbols = Math.min(symbols, segment(side * 0.55, -0.3, side * 0.7, -0.13));
}
symbols = Math.min(symbols, ellipse(0, -0.13, 0.16, 0.21));
symbols = Math.min(symbols, segment(0, -0.34, 0, -0.89));
symbols = Math.min(symbols, segment(-0.27, -0.43, 0.27, -0.43));
symbols = Math.min(symbols, segment(-0.58, -1.08, 0.58, -1.08));
const border = Math.abs(Math.max(Math.abs(x) - 0.9, Math.abs(y + 0.015) - 1.3));
const distance = Math.min(letters, symbols, border);
const front = smooth(objectParts.outz, 0.16, 0.21);
const damagedDistance = distance + erosion * 0.004 + grains * 0.0007;
// A broad floor and sloping shoulders give the thicker strokes a visibly cut profile.
const carving = (1 - smooth(damagedDistance, strokeRadius * 0.34, strokeRadius)) * front;
const poreDepth = pits * 0.006 + smooth(erosion, 0.18, 0.55) * 0.007;
const stoneRelief = erosion * 0.0035 + patches * 0.003 - poreDepth;
const relief = new Displacement("ND_displacement_float");
relief.displacement = stoneRelief - carving * engravingDepth;

const stoneColor = new Mix("color3");
stoneColor.bg = [0.43, 0.345, 0.25];
stoneColor.fg = [0.67, 0.57, 0.445];
stoneColor.mix = Math.min(Math.max(0.58 + patches * 0.3 + erosion * 0.1 + grains * 0.07, 0), 1);
const recessColor = new Mix("color3");
recessColor.bg = stoneColor.out;
recessColor.fg = [0.31, 0.24, 0.165];
recessColor.mix = carving * 0.28 + pits * 0.07;
const stone = new StandardSurface();
stone.base_color = recessColor.out;
stone.specular = 0.18;
stone.specular_roughness = Math.min(Math.max(0.88 + grains * 0.06, 0.78), 0.97);
const steleMaterial = new Surfacematerial();
steleMaterial.surfaceshader = stone.out;
steleMaterial.displacementshader = relief.out;

const support = new StandardSurface();
support.base_color = [0.49, 0.395, 0.28];
support.specular = 0.12;
support.specular_roughness = 0.92;
const ground = new StandardSurface();
ground.base_color = [0.38, 0.3, 0.205];
ground.specular = 0.1;
ground.specular_roughness = 0.95;

const stele = new Cube({
  size: 2, resolution: mobile ? 192 : 320, material: steleMaterial, translate: [0, 1.83, 0],
});
stele.deform = p => {
  const half = [1.05, 1.5, 0.27], radius = 0.09;
  const q = p.map((v, i) => v * half[i]);
  const core = q.map((v, i) => Math.max(-half[i] + radius, Math.min(half[i] - radius, v)));
  const delta = q.map((v, i) => v - core[i]);
  const length = Math.hypot(...delta);
  const proximity = q.map((v, i) => Math.abs(v) / half[i]);
  const edge = Math.max(Math.min(proximity[0], proximity[1]),
    Math.min(proximity[0], proximity[2]), Math.min(proximity[1], proximity[2]));
  const edgeWeight = Math.max(0, Math.min(1, (edge - 0.78) / 0.22));
  const wear = edgeWeight * (0.013 * (0.5 + 0.5 * Math.sin(q[0] * 22 + q[1] * 17 + q[2] * 9))
    + 0.009 * (0.5 + 0.5 * Math.sin(q[1] * 41 - q[0] * 13)));
  return core.map((v, i) => v + delta[i] / length * (radius - wear));
};
const base = new Cube({ size: 1, resolution: 8, scale: [2.5, 0.24, 0.92],
  translate: [0, 0.2, 0.03], material: support });
const step = new Cube({ size: 1, scale: [2.9, 0.12, 1.22],
  translate: [0, 0.06, 0.08], material: support });
new Plane({ width: 200, length: 200, material: ground });

const sky = new EnvironmentShader();
sky.model = "gradient";
sky.zenithColor = [0.22, 0.28, 0.32];
sky.horizonColor = [0.48, 0.425, 0.34];
sky.groundColor = [0.24, 0.19, 0.13];
sky.sunIntensity = 0;
await environment(sky.out);
new DistantLight({ rotate: [-32, -52, 0], intensity: 2.8, color: [1, 0.94, 0.82] });
render.resolution = mobile ? 256 : 1024;
render.environment = true;
render.backend = "raster";
render.quality = "interactive";
render.tonemap = "acesFilmic";
render.exposure = -0.15;
setCamera({ eye: [0.72, 2.15, 5.85], target: [0, 1.8, 0], fov: 36 });
await render(1);
check(stats().drawnBy === "raster", "Focused scene rendered with the raster backend");
// await save("stele-gros-plan.png");
// await save("stele-calcaire-grave.mtlx", steleMaterial);
// await save("stele-gros-plan.usda");
// await save("diagnostics.json");
