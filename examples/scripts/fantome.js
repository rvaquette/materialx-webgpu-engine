// Fantôme : le modèle ghost.glb (Ghost par berkayege, CC-BY 4.0,
// https://sketchfab.com/3d-models/ghost-2a22d7b9a2bb459697a8607fe7803464) avec un matériau MaterialX
// (public/examples/materials/fantome.mtlx) dont l'opacité dépend de l'angle de vue : presque
// transparent face à la caméra (normale alignée avec la vue), opaque sur les bords (angle proche
// de 90°). Le drap est légèrement blanc-bleuté et faiblement émissif.
// npm run script -- examples/scripts/fantome.js --out docs/images/fantome
await scene("./examples/scenes/ghost.glb");
for (const objectPath of objects()) await assign(objectPath, "./examples/materials/fantome.mtlx");

// Nuit bleue : un halo froid autour du fantôme, une lumière rasante pour dessiner les plis.
new DomeLight({ color: [0.02, 0.035, 0.08], intensity: 1 });
new DistantLight({ rotate: [-35, -40, 0], color: [0.55, 0.7, 1], intensity: 2.5 });

// Le modèle est centré près de (-0.44, 0.65, -0.8), haut d'environ 0,9.
setCamera({ eye: [-0.1, 0.85, 1.0], target: [-0.44, 0.65, -0.8], fov: 35, projection: "perspective" });

render.resolution = "1280x720";
render.environment = true;
render.tonemap = "acesFilmic";

render.backend = "raster";
await render(1);
// await save("fantome-raster.png");

render.backend = "pathtracing";
render.depth = 6;
await render(64);
// await save("fantome-pathtracing.png");
