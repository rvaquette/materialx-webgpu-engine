// Priorité 26 : vues nommées, pose clé et export vidéo du mouvement de caméra.
surface = new StandardSurface();
surface.base_color = [0.12, 0.38, 0.72];
surface.specular_roughness = 0.28;

floor = new StandardSurface();
floor.base_color = [0.16, 0.18, 0.22];

ball = new Sphere({ radius: 0.75, translate: [0, 0.75, 0], material: surface });
new Plane({ width: 5, length: 5, material: floor });
new PointLight({ translate: [-2, 4, 3], radius: 0.35, intensity: 30, color: [1, 0.86, 0.72] });

setCamera({ eye: [3.4, 2.2, 4.5], target: [0, 0.7, 0], fov: 42, near: 0.1, far: 100, projection: "perspective" });
await saveCameraView("Face");
await addCameraKeyframe(0);

setCamera({ eye: [-4.5, 1.8, 2.2], target: [0, 0.7, 0], fov: 38, near: 0.1, far: 100, projection: "perspective" });
await saveCameraView("Profil");
await addCameraKeyframe(24);
await setCameraTime(0);

render.backend = "raster";
render.resolution = 256;
// await video("p26-camera-motion.mp4", { start: 0, end: 24, fps: 24, samples: 1 });
