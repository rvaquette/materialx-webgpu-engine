// Textures ONELVXE sur Disney Studio : les tissus et cuirs habillent le drap, les autres jeux la sphère.
// Textures sous licence séparée : voir scenes/disney-studio/README.md.
//   npm run script -- examples/scripts/studio-textures.js --out renders --arg textures=D:\chemin\BlueJeans --arg output=rendu.png
// Arguments facultatifs : textures (dossier), resolution (1k, 2k, 4k), output (image), samples (128).

render.backend = "pathtracing";
await scene("./scenes/disney-studio/studio.usda");
const mobile = capabilities()?.mobile === true;
const ball = "/World/Geometry/SolidModel";
// Drap enregistré dans la scène, masqué par défaut.
const cloth = "/World/Geometry/Cloth";
check(objects().includes(ball) && objects().includes(cloth), "Disney Studio : sphère et drap disponibles");

const textureLibrary = await loadScriptModule("./script-modules/onelvxe-textures.js");
const textureInfo = addText("Aucune texture. Cliquer sur « Dossier de textures ».");

async function applyTextures(maps, setName, quality) {
  const isFabric = /fabric|leather|jeans|cloth/i.test(setName);
  const detail = new Normalmap();
  detail.in = maps.normal.out;
  detail.scale = isFabric ? 0.6 : 1;
  const surface = new StandardSurface();
  surface.base = 1;
  surface.base_color = maps.albedo.out * maps.ao.out;
  surface.metalness = maps.metallic.out;
  surface.specular_roughness = maps.roughness.out;
  surface.specular = isFabric ? 0.25 : 1;
  surface.normal = detail.out;
  const textured = new Surfacematerial();
  textured.surfaceshader = surface.out;
  const plain = new StandardSurface();
  plain.base_color = [0.64, 0.64, 0.64];
  await assign(cloth, isFabric ? textured : plain);
  await assign(ball, isFabric ? plain : textured);

  // Un sol plus sombre détache les tissus clairs.
  const studioFloor = new StandardSurface();
  studioFloor.base_color = isFabric ? [0.3, 0.3, 0.3] : [0.68, 0.68, 0.68];
  studioFloor.specular_roughness = 0.7;
  await assign("/World/Geometry/Studio_L", studioFloor);
  // Après les assign() : un changement de matériau recharge la scène et sa visibilité d'origine.
  await setVisibility(cloth, isFabric);
  render.exposure = isFabric ? -0.3 : 0;
  // Le débruiteur effacerait le tissage.
  render.denoise = !isFabric;
  textureInfo.text = "Textures : " + setName + " " + quality;
  log("Textures", setName, quality);
}

render.resolution = mobile ? 256 : 1024;
render.depth = 12;
render.environment = false;
render.tonemap = "acesFilmic";
render.stopOnConvergence = false;
render.timeBudget = 0;
await setCamera({ eye: [0, 2.7, 4.6], target: [0, 1.05, 0], fov: 44, projection: "perspective" });

// Dossier en argument, sinon copie locale du dernier dossier choisi, sinon jonction facultative.
const storedMaps = args.textures ? undefined : await textureLibrary.storedOnelvxeTextures("studio");
const defaultQuality = args.resolution || (mobile ? "1k" : "2k");
if (args.textures) {
  const argumentMaps = await textureLibrary.loadOnelvxeFolder(args.textures, defaultQuality);
  await applyTextures(argumentMaps, argumentMaps.setName, argumentMaps.quality);
} else if (storedMaps) {
  await applyTextures(storedMaps, storedMaps.setName, storedMaps.quality);
} else {
  let linkedMaps;
  try {
    linkedMaps = await textureLibrary.loadOnelvxeTextures(
      "./.cache/local-textures/ONELVXE/Fabric/BlueYellowPlaidFabric", "BlueYellowPlaidFabric", defaultQuality);
  } catch (error) {
    log("Aucune texture locale :", error.message);
  }
  if (linkedMaps) await applyTextures(linkedMaps, "BlueYellowPlaidFabric", defaultQuality);
}

// Un seul échantillon attendu : les boutons apparaissent sans délai, l'accumulation continue.
await render(1);

const resolutionChoice = addChoice("Résolution", ["1k", "2k", "4k"], () => {});
resolutionChoice.value = storedMaps ? storedMaps.quality : defaultQuality;
addButton("Dossier de textures…", async () => {
  try {
    const picked = await textureLibrary.importOnelvxeTextures(resolutionChoice.value, "studio");
    if (picked) {
      await applyTextures(picked, picked.setName, picked.quality);
      resolutionChoice.value = picked.quality;
      await render(1);
    }
  } catch (error) {
    textureInfo.text = "Textures : " + error.message;
    log(error.message);
  }
});

if (args.output) {
  await render(Number(args.samples || 128));
  await save(args.output);
}
