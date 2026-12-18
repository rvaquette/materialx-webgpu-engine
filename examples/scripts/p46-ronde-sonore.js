// Priorité 46 — son spatialisé 3D. Huit cloches en cercle sonnent tour à tour, chacune à sa place
// (notes avec `position`, jouées par spatialScore), autour d'une caméra qui tourne lentement au
// centre : la caméra est l'auditeur, donc la ronde passe d'une oreille à l'autre et derrière la tête.
// Une luciole bourdonnante décrit un huit qui frôle la caméra : c'est un émetteur (sound.emitters)
// suivi depuis emitterSource, avec retard de propagation, différence interaurale et effet Doppler ;
// elle monte au-dessus de la caméra puis passe dessous : avec sound.elevation, les échos de l'oreille
// externe et de l'épaule (spatialEcho) donnent l'indice de hauteur.
// Tout est calculé dans le SoundShader : la lecture et l'export vidéo entendent la même chose.
// Écouter au casque. npm run script -- examples/scripts/p46-ronde-sonore.js --out docs/images/p46

const DURATION = 16;     // secondes
const TC = 24;           // codes temporels USD par seconde
const FPS = 30;
const STILL = 10;        // instant de l'image fixe (la luciole passe devant)
const BELLS = 8;
const RADIUS = 6;
const SCALE = [60, 62, 64, 65, 67, 69, 71, 72];
const RESOLUTION = [1280, 720];
const mobile = capabilities()?.mobile === true;

const bellAt = k => [RADIUS * Math.sin(k * 2 * Math.PI / BELLS), 1.3, -RADIUS * Math.cos(k * 2 * Math.PI / BELLS)];

// La ronde : une cloche toutes les 0,5 s, deux tours dans un sens puis deux dans l'autre.
const notes = [];
for (let i = 0; i < 30; i++) {
  const k = i < 16 ? i % BELLS : (BELLS - (i - 16) % BELLS) % BELLS;
  notes.push({ time: 0.5 + 0.5 * i, duration: 0.45, midi: SCALE[k] + (i >= 16 ? 12 : 0), velocity: 0.9, position: bellAt(k) });
}

// La luciole : un huit autour de la caméra, qui la frôle deux fois par tour, une fois au-dessus
// (5 unités) et une fois en dessous (1 unité ; la caméra est à 3).
const fireflyAt = t => {
  const a = 2 * Math.PI * t / 8;
  return [7 * Math.sin(a), 3 + 2 * Math.cos(a), 3.5 * Math.sin(2 * a) - 0.6];
};
const flight = [];
for (let t = 0; t <= DURATION + 1e-9; t += 0.125) flight.push({ time: t * TC, translate: fireflyAt(t) });

const glow = new StandardSurface();
glow.base_color = [0.2, 0.25, 0.05];
glow.emission = 6;
glow.emission_color = [0.75, 1, 0.3];
firefly = new Sphere({ radius: 0.12, material: glow });
firefly.translateKeyframes = flight;
// Sa trajectoire, en fil lumineux.
const traceGlow = new StandardSurface();
traceGlow.base_color = [0, 0, 0];
traceGlow.emission = 0.8;
traceGlow.emission_color = [0.5, 0.8, 0.25];
const tracePoints = [];
for (let t = 0; t <= 8 + 1e-9; t += 0.05) tracePoints.push(fireflyAt(t));
new Tube({ points: tracePoints, radius: 0.012, resolution: 6, material: traceGlow });

// Cloches : une sphère dorée sur un pilier, qui grossit et s'allume quand elle sonne.
const bronze = new StandardSurface();
bronze.base_color = [0.9, 0.62, 0.25];
bronze.metalness = 1;
bronze.specular_roughness = 0.22;
bronze.emission = 0.6;
bronze.emission_color = [1, 0.55, 0.2];
const stone = new StandardSurface();
stone.base_color = [0.32, 0.3, 0.28];
stone.specular_roughness = 0.7;
for (let k = 0; k < BELLS; k++) {
  const [x, y, z] = bellAt(k);
  const pillar = new Cylinder({ radius: 0.18, height: y - 0.35, material: stone });
  pillar.translate = [x, (y - 0.35) / 2, z];
  const bell = new Sphere({ radius: 0.35, material: bronze });
  bell.translate = [x, y, z];
  const keys = [{ time: 0, scale: 1 }];
  for (const note of notes) {
    if (note.position[0] !== x || note.position[2] !== z) continue;
    keys.push({ time: (note.time - 0.02) * TC, scale: 1 }, { time: note.time * TC, scale: 1.45 }, { time: (note.time + 0.4) * TC, scale: 1 });
  }
  keys.push({ time: DURATION * TC, scale: 1 });
  bell.scaleKeyframes = keys;
}

const ground = new StandardSurface();
ground.base_color = [0.05, 0.05, 0.06];
ground.specular = 0.6;
ground.specular_roughness = 0.35;
new Plane({ width: 200, length: 200, material: ground });
new DomeLight({ intensity: 0.15, color: [0.45, 0.55, 1] });
new DistantLight({ rotate: [-35, 20, 0], color: [1, 0.85, 0.7], intensity: 0.7 });

// La caméra (l'auditeur), dans le cercle, fait un demi-tour en regardant la ronde.
const cameraAt = t => {
  const c = Math.PI * t / DURATION - 0.35;
  return { eye: [-2.5 * Math.sin(c), 3, 2.5 * Math.cos(c)], target: [6 * Math.sin(c), 1, -6 * Math.cos(c)], fov: 55, projection: "perspective" };
};
for (let t = 0; t <= DURATION + 1e-9; t += 0.5) {
  setCamera(cameraAt(t));
  await addCameraKeyframe(t * TC);
}

// Son : cloches au piano du moteur, chacune entendue depuis sa place ; bourdonnement de la luciole
// (dents de scie à 190 Hz, battement des ailes à 23 Hz) entendu depuis l'émetteur 0, là où il était
// quand le son l'a quitté, à travers les échos de l'oreille (indice de hauteur).
sound = new SoundShader({ notes, duration: DURATION, reverb: 0.25, elevation: true });
sound.emitters = [firefly];
sound.code = /* wgsl */ `
const TAU = 6.283185307;
fn buzz(t: f32) -> f32 {
  var s = 0.0;
  for (var k = 1; k <= 8; k++) { s += sin(TAU * fract(f32(k) * 190.0 * t)) / f32(k); }
  return s * (0.65 + 0.35 * sin(TAU * fract(23.0 * t)));
}
fn mainSound(samp: i32, time: f32) -> vec2f {
  let source = emitterSource(0u, time);
  let ears = spatial(source, time);
  let direction = spatialDirection(source, time);
  var bee = vec2f(0.0);
  // k = 2 × écho + oreille : un seul appel de buzz (compilation rapide).
  for (var k = 0u; k < 2u * spatialEchoCount(); k++) {
    let echo = spatialEcho(direction, k / 2u);
    let ear = k % 2u;
    bee[ear] += echo.y * buzz(time - ears[2u + ear] - echo.x);
  }
  return 3.0 * spatialScore(PIANO, samp) + 0.35 * bee * ears.xy;
}`;
await soundtrack(sound);

grade = new ImageShader();
grade.bloomStrength = 0.9;
grade.bloomThreshold = 1.2;
grade.vignette = 0.3;
await postprocess(grade.out);

render.backend = "raster";
render.resolution = mobile ? 256 : RESOLUTION.join("x");
render.environment = true;
render.tonemap = "acesFilmic";
await setTime(STILL * TC);
await setCameraTime(STILL * TC);
await render(1);
// await save("p46-ronde-sonore.png");
// await video("p46-ronde-sonore.mp4", { start: 0, end: DURATION * TC, fps: FPS });
// La scène démarre au début : « Play with sound » joue la ronde depuis 0.
await setTime(0);
await setCameraTime(0);
