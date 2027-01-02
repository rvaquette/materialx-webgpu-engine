// Fumée simulée sur GPU qui contourne une boule et une poutre (public/script-modules/smoke-sim.js).
// Touches : flèches gauche/droite = vent, F = flammes.
// npm run script -- examples/scripts/smoke-obstacle.js --out <dossier>
library = await loadScriptModule("./script-modules/smoke-sim.js");
smoke = library.smokeSim({
  source: { position: [0, 0.35, 0], radius: 0.4 },
  obstacles: [
    { center: [0.15, 2, 0], radius: 0.65 },
    { center: [-0.4, 3.7, 0], size: [1.4, 0.2, 1.4] },
  ],
  wind: [0.15, 0, 0],
});

setCamera({ eye: [1.8, 3.4, 9], target: [0, 2.5, 0], fov: 40, projection: "perspective" });
render.backend = "raster";
render.resolution = "1280x720";
render.environment = false;
await setTime(4 * 24);
await render(1);
// await save("smoke-obstacle.png");

windX = 0.15;
burning = false;
onKey(async ({ key }) => {
  if (key === "ArrowLeft" || key === "ArrowRight") {
    windX += key === "ArrowLeft" ? -0.4 : 0.4;
    smoke.set({ wind: [windX, 0, 0] });
  } else if (key === "f" || key === "F") {
    burning = !burning;
    smoke.set({ fire: burning ? 4 : 0, color: burning ? [0.2, 0.2, 0.22] : [0.75, 0.76, 0.8] });
  }
});
onFrame(async ({ elapsed }) => { await setTime((4 + elapsed) * 24); });
