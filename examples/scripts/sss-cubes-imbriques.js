// Diffusion sous la surface (SSS) à travers plusieurs épaisseurs : des cubes « peau » et « beurre »
// faits de coques creuses emboîtées, avec un octant découpé. Unités : 1 = 1 cm.
// Les coques sont séparées par de l'air : le path tracer n'a pas de pile de milieux, deux volumes
// translucides ne doivent donc pas se toucher ni se pénétrer.

skin = new StandardSurface();
skin.base_color = [0.72, 0.36, 0.25];
skin.subsurface = 1;
skin.subsurface_color = [0.78, 0.39, 0.27];
skin.subsurface_radius = [1.0, 0.45, 0.25];
skin.subsurface_scale = 0.22;
skin.specular = 0.5;
skin.specular_roughness = 0.45;
skin.specular_IOR = 1.4;

butter = new StandardSurface();
butter.base_color = [0.9, 0.64, 0.2];
butter.subsurface = 1;
butter.subsurface_color = [0.93, 0.67, 0.22];
butter.subsurface_radius = [1.0, 0.75, 0.4];
butter.subsurface_scale = 0.3;
butter.specular = 0.6;
butter.specular_roughness = 0.3;
butter.specular_IOR = 1.45;

paper = new StandardSurface();
paper.base_color = [0.27, 0.3, 0.38];
paper.specular_roughness = 0.7;
ground = new Plane({ width: 60, length: 60, material: paper });

// Côtés (cm) des coques : [extérieur, intérieur] ; le cœur est plein.
const SHELLS = [[2.4, 2.1], [1.65, 1.15]];
const CORE = 0.55;
const CUT_AWAY = 20;
const cutters = [];

function nestedCube(material, position, yaw) {
  const solids = SHELLS.map(([outer, inner]) => new Difference({
    base: new Cube({ size: outer }),
    tool: new Cube({ size: inner }),
  }));
  solids.push(new Cube({ size: CORE }));
  solids.forEach(solid => {
    // Octant avant-haut-droit : même plan de coupe pour toutes les couches.
    const cutter = new Cube({ size: 3, translate: [1.5, 1.5, 1.5] });
    cutters.push(cutter);
    const piece = new Difference({ base: solid, tool: cutter });
    piece.material = material;
    piece.translate = position;
    piece.rotate = [0, yaw, 0];
  });
}

nestedCube(skin, [-1.6, 1.201, -0.5], -18);
nestedCube(butter, [1.6, 1.201, 0.5], -28);

sky = new DomeLight({ color: [0.5, 0.58, 0.75], intensity: 0.35 });
sun = new DistantLight({ color: [1, 0.93, 0.84], intensity: 2.2, rotate: [-38, 135, 0] });
fill = new DistantLight({ color: [1, 0.96, 0.92], intensity: 0.25, rotate: [-25, 30, 0] });

setCamera({ eye: [2.4, 7.2, 9.6], target: [0, 0.9, 0], fov: 32 });
render.backend = "pathtracing";
render.resolution = "1280x720";
render.depth = 16;
render.environment = true;
render.tonemap = "acesFilmic";
render.denoise = true;

addText(
  "SSS et épaisseur — PEAU (gauche) · BEURRE (droite)\n" +
  "Côté 24 mm : coque de 1,5 mm, coque de 2,5 mm, cœur plein de 5,5 mm\n" +
  "Bouton « Coupe » : cubes entiers ou découpés"
);

cutButton = addButton("Coupe", button => {
  button.active = !button.active;
  const offset = button.active ? 1.5 : CUT_AWAY;
  for (const cutter of cutters) cutter.translate = [offset, offset, offset];
});
cutButton.active = true;
