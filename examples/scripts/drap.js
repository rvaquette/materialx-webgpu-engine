// Drap posé au sol, rendu statique (aucune déformation).
//   npm run script -- examples/scripts/drap.js --out renders/drap
// Géométrie : old_dirty_sheetrug_floor_prop (Sketchfab), matériau ambientCG Fabric068 (CC0).

sheet = await importMesh("./scenes/sheet-rug/sheet-rug.obj", "/World/Sheet");
sheet.material = "./scenes/sheet-rug/sheet-rug.mtlx#Fabric068";

floorSurface = new StandardSurface();
floorSurface.base_color = [0.32, 0.3, 0.28];
floorSurface.specular_roughness = 0.8;
ground = new Plane({ width: 80, length: 80, axis: "Y", material: floorSurface });

new DomeLight({ color: [0.55, 0.62, 0.75], intensity: 1 });
new DistantLight({ rotate: [-45, 30, 0], color: [1, 0.95, 0.85], intensity: 3 });

render.resolution = "1280x720";
render.tonemap = "acesFilmic";
setCamera({ eye: [-0.3, 6, 16], target: [-0.3, 1.2, 0.6], fov: 40, projection: "perspective" });
render.backend = "raster";
await render(1);
// await save("drap-raster.png");
render.backend = "pathtracing";
render.depth = 4;
await render(16);
// await save("drap-pathtracing.png");
