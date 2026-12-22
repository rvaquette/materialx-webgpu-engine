// Ornithoptère Atréides : animation de nœuds glTF (ailes pilotées par IK, cuites en clés TRS).
//   npm run script -- examples/scripts/ornithoptere-gltf.js --out renders/ornithoptere
// Le temps est en codes temporels (30 par seconde) ; l'animation dure 34 s (0 → 1020).

await scene("./scenes/ornithopter/ornithopter.glb");
render.resolution = "1280x720";
render.tonemap = "acesFilmic";
setCamera({ eye: [0, 10, 40], target: [0, 2, 0], fov: 40, projection: "perspective" });
render.backend = "raster";
await setTime(0);
await render(1);
// await save("ornithoptere-t0.png");
await setTime(300);
await render(1);
// await save("ornithoptere-t300.png");
// await video("ornithoptere-raster.mp4", { start: 0, end: 300, fps: 30 });
render.backend = "pathtracing";
render.depth = 4;
await render(32);
// await save("ornithoptere-pathtracing.png");
