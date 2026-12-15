// Priorité 42, étape 1 : partition vectorielle extrudée sur papier Paper001 en relief.
const score = await scoreImage("./examples/music/korobeiniki-piano.musicxml", {
  animation: true, vector: true, excerptMeasures: 30,
});
const music = score.animation;
const kinds = {};
for (const glyph of music.glyphs) kinds[glyph.kind] = (kinds[glyph.kind] ?? 0) + 1;
log(`Partition : ${score.width} × ${score.height}, ${music.notes.length} notes, ${music.glyphs.length} glyphes`, JSON.stringify(kinds));
// Échelle : un interligne de portée vaut 0,1 unité de scène.
const spaces = [];
for (let i = 0; i + 1 < music.staffLines.length; i++) {
  const gap = music.staffLines[i + 1] - music.staffLines[i];
  if (gap < 0.06) spaces.push(gap);
}
const space = spaces.reduce((sum, gap) => sum + gap, 0) / spaces.length;
const length = 0.1 / space;
const width = length * score.width / score.height;
log(`Plan : ${width.toFixed(2)} × ${length.toFixed(2)} unités`);
const engraved = new Set(["notehead", "stem", "flag", "beam", "ledger", "barline", "staff", "clef", "keysignature",
  "timesignature", "modifier", "connector", "brace", "tie"]);

uv = new Texcoord("vector2");
tiling = new Multiply("vector2");
tiling.in1 = uv.out;
tiling.in2 = [width / 2.4, length / 2.4];
paperColor = new Image("color3");
paperColor.file = "./examples/music/paper001-color.jpg";
paperColor.colorspace = "srgb_texture";
paperColor.texcoord = tiling.out;
paperRough = new Image("float");
paperRough.file = "./examples/music/paper001-roughness.jpg";
paperRough.texcoord = tiling.out;
paperNormalMap = new Image("vector3");
paperNormalMap.file = "./examples/music/paper001-normal.jpg";
paperNormalMap.texcoord = tiling.out;
paperNormal = new Normalmap();
paperNormal.in = paperNormalMap.out;
paperNormal.scale = 1.6;
paper = new StandardSurface();
paper.base_color = paperColor.out * [0.92, 0.86, 0.78];
paper.specular = 0.35;
paper.specular_roughness = paperRough.out;
paper.normal = paperNormal.out;

ink = new StandardSurface();
ink.base_color = [0.012, 0.011, 0.01];
ink.specular = 0.6;
ink.specular_roughness = 0.32;

new Plane({ width: width + 4, length: length + 4, material: paper });
new Extrusion({
  shapes: music.glyphs.filter(glyph => engraved.has(glyph.kind)).map(glyph => glyph.contours),
  width, length, depth: 0.012, material: ink,
});

new DistantLight({ intensity: 1.4, rotate: [-28, -35, 0], color: [1, 0.86, 0.7] });
const first = music.notes[0];
const focus = [(first.x - 0.5) * width + 0.6, 0, (first.y - 0.5) * length];
setCamera({ eye: [focus[0] - 1.1, 0.45, focus[2] + 0.9], target: focus, fov: 38 });
render.backend = "raster";
render.resolution = "1280x720";
render.environment = true;
await render();
// await save("p42-etape-1.png");
