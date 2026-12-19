// Objets de script ajoutés à une scène chargée. Après scene(), les objets créés par le script
// rejoignent /World de la scène au lieu de la remplacer : la théière dorée RenderMan (USD, ses
// matériaux, lumières et caméra) reçoit un anneau en surface implicite (SDF évalué sur GPU à chaque
// rayon) et une sphère de verre. Les noms des objets de la scène restent réservés.
// npm run script -- examples/scripts/theiere-anneau-sdf.js --out docs/images/overlay

await scene("./scenes/pathtracer/renderman_teapot_gold.usda");

blue = new StandardSurface();
blue.base_color = [0.04, 0.2, 0.8];
blue.metalness = 1;
blue.specular_roughness = 0.15;

// Auréole inclinée au-dessus du couvercle (axe de la panse en x = -0,037, z = 0).
halo = new ImplicitSurface({
  bounds: { min: [-0.095, 0.1, -0.06], max: [0.02, 0.16, 0.06] },
  sdf: `
    fn sdf(p: vec3f, time: f32) -> f32 {
      let c = cos(0.3);
      let s = sin(0.3);
      let q = p - vec3f(-0.037, 0.13, 0.0);
      let r = vec3f(q.x, c * q.y - s * q.z, s * q.y + c * q.z);
      return length(vec2f(length(r.xz) - 0.04, r.y)) - 0.006;
    }`,
});
halo.material = blue;

glass = new StandardSurface();
glass.base_color = [1, 1, 1];
glass.specular_roughness = 0;
glass.transmission = 1;
glass.transmission_color = [0.85, 0.95, 1];

marble = new Sphere();
marble.radius = 0.025;
marble.translate = [0.02, 0.025, 0.1];
marble.material = glass;

log(objects().join(", "));
render.resolution = "1280x720";
render.backend = "pathtracing";
render.denoise = true;
await render(128);
// await save("theiere-anneau-sdf.png");
