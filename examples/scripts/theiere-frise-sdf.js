// Théière gravée d'une frise grecque par un champ SDF ancré à son maillage (ImplicitSurface.base).
// Les triangles de la théière entièrement contenus dans bounds quittent le maillage ; le champ les
// remplace : surfaceDistance(p).x est la distance signée à ces triangles, à laquelle on ajoute le
// motif. Le maillage d'origine (2,8 mm entre sommets) n'est pas raffiné : le motif est exact, en
// creux ou en relief, et la surface rejoint le reste du maillage sans couture.
// npm run script -- examples/scripts/theiere-frise-sdf.js --out docs/images/frise-sdf

const MODE = "creux";          // "creux" : gravure ; "bosses" : relief
const PATH_TRACED = true;
const SAMPLES = 256;

const metal = "./scenes/lama/conductor/materials.mtlx#conductor_tint";
const groundLook = "./scenes/lama/layer/lama_layer_gold_modes.mtlx#ground";

teapot = await importMesh("./scenes/pathtracer/renderman/teapot.obj", "/World/Mesh");
teapot.material = metal;
stand = await importMesh("./scenes/pathtracer/renderman/teapot_base.obj", "/World/Mesh");
stand.material = metal;
backdrop = await importMesh("./scenes/pathtracer/renderman/background.obj", "/World/Mesh");
backdrop.material = groundLook;

// Panse de la théière (mètres) : axe vertical en (x, z) = AXIS, frise entre BAND_LOW et
// BAND_LOW + BAND_HEIGHT, MODULES motifs sur le tour, gravure de DEPTH, paroi extérieure seulement.
frieze = new ImplicitSurface({
  base: teapot,
  bounds: { min: [-0.091, 0.052, -0.056], max: [0.017, 0.077, 0.052] },
  precision: 0.00005,
  normalEpsilon: 0.00005,
  stepScale: 0.5,
  sdf: `
    const AXIS = vec2f(-0.037, -0.002);
    const BAND_LOW = 0.057;
    const BAND_HEIGHT = 0.016;
    const MODULES = 18.0;
    const DEPTH = ${MODE === "creux" ? 0.0007 : -0.0005};
    const OUTER = vec2f(0.038, 0.049);
    const SOFT = 0.05;
    const W = 0.05;
    fn ramp(x: f32) -> f32 { return clamp(x / SOFT, 0.0, 1.0); }
    fn bar(u: f32, v: f32, uc: f32, vc: f32, hu: f32, hv: f32) -> f32 {
      return ramp(hu - abs(u - uc)) * ramp(hv - abs(v - vc));
    }
    // Grecque : deux filets et une clé en spirale par module (u autour, v en hauteur, 0 à 1).
    fn pattern(p: vec3f) -> f32 {
      let d = p.xz - AXIS;
      let radius = max(length(d), 0.001);
      let u = fract((atan2(d.y, d.x) / 6.2831853 + 0.5) * MODULES);
      let v = (p.y - BAND_LOW) / BAND_HEIGHT;
      var m = max(bar(u, v, 0.5, 0.06, 0.6, W), bar(u, v, 0.5, 0.94, 0.6, W));
      m = max(m, bar(u, v, 0.1, 0.405, W, 0.345 + W));
      m = max(m, bar(u, v, 0.475, 0.75, 0.375 + W, W));
      m = max(m, bar(u, v, 0.85, 0.5, W, 0.25 + W));
      m = max(m, bar(u, v, 0.6, 0.25, 0.25 + W, W));
      m = max(m, bar(u, v, 0.35, 0.375, W, 0.125 + W));
      m = max(m, bar(u, v, 0.475, 0.5, 0.125 + W, W));
      let wall = ramp((radius - OUTER.x) * SOFT / 0.002) * ramp((OUTER.y - radius) * SOFT / 0.002);
      return m * wall;
    }
    fn sdf(p: vec3f, time: f32) -> f32 {
      let base = surfaceDistance(p).x;
      // Loin de la panse, le motif (au plus |DEPTH|) n'est pas évalué.
      if (base > 3.0 * abs(DEPTH)) { return base - abs(DEPTH); }
      return base + DEPTH * pattern(p);
    }`,
});
frieze.material = metal;

new DomeLight({ texture: "./scenes/pathtracer/HDR/photo_studio_01_1k.hdr", intensity: 0.06 });
new RectLight({ translate: [0.4, 0.22, 0.3], rotate: [0, 53.13, 0], width: 0.18, height: 0.35, intensity: 10 });
new RectLight({ translate: [0.4048555, 0.3710285, -0.4083235], rotate: [-132.15, 17.22, -71.88], width: 0.2, height: 0.204,
  intensity: 2.5, color: [0.975609756098, 1, 1] });

setCamera({ eye: [0.69, 0.33, 0], target: [0, 0.07, 0], fov: 12.5, projection: "perspective" });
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
// await save(`theiere-frise-sdf-${MODE}.png`);
// Gros plan sur la frise.
// setCamera({ eye: [0.3, 0.11, 0.05], target: [-0.01, 0.065, 0], fov: 12, projection: "perspective" });
// await render(SAMPLES);
// await save(`theiere-frise-sdf-${MODE}-detail.png`);
