// ONELVXE : textures sous licence séparée, non incluses dans le dépôt ni dans les builds.
const SUFFIXES = ["DIF", "AO", "MTL", "RGH", "NRM", "DSP"];
const STORE = "onelvxe-textures";

function storeName(slot) {
  return slot ? STORE + "-" + slot : STORE;
}

function makeOnelvxeNodes(urls) {
  let albedo, ao, metallic, roughness, normal, height;
  albedo = new Image("color3");
  albedo.file = urls.DIF;
  albedo.colorspace = "srgb_texture";
  ao = new Image("float");
  ao.file = urls.AO;
  ao.colorspace = "data";
  metallic = new Image("float");
  metallic.file = urls.MTL;
  metallic.colorspace = "data";
  roughness = new Image("float");
  roughness.file = urls.RGH;
  roughness.colorspace = "data";
  normal = new Image("vector3");
  normal.file = urls.NRM;
  normal.colorspace = "data";
  height = new Image("float");
  height.file = urls.DSP;
  height.colorspace = "data";
  return { albedo, ao, metallic, roughness, normal, height };
}

/** Textures servies par HTTP depuis `directory/quality/setName_SUFFIX.png`. */
async function loadOnelvxeTextures(directory, setName, quality) {
  let root, response, urls;
  check(typeof directory === "string" && directory.length > 0, "Répertoire de textures requis");
  check(typeof setName === "string" && setName.length > 0, "Nom du jeu de textures requis");
  check(typeof quality === "string" && quality.length > 0, "Résolution des textures requise");
  root = directory.replace(/\/+$/, "") + "/" + quality + "/" + setName + "_";
  urls = {};
  for (const suffix of SUFFIXES) {
    // Absolue : assign() charge le matériau depuis une URL blob:, qui ne résout pas les chemins relatifs.
    urls[suffix] = new URL(root + suffix + ".png", document.baseURI).href;
    response = await fetch(urls[suffix], { method: "HEAD" });
    check(response.ok && (response.headers.get("content-type") || "").startsWith("image/"),
      "Texture locale disponible : " + urls[suffix]);
  }
  return makeOnelvxeNodes(urls);
}

function chooseFiles() {
  let input;
  if (navigator.userActivation && !navigator.userActivation.isActive) {
    throw new Error("Le sélecteur de dossier doit être ouvert depuis un bouton.");
  }
  input = document.createElement("input");
  input.type = "file";
  input.webkitdirectory = true;
  return new Promise(resolve => {
    input.onchange = () => resolve([...input.files]);
    input.oncancel = () => resolve([]);
    input.click();
  });
}

function findTextureSet(files, quality) {
  let groups, match, folders, key, group, complete, preferred;
  groups = new Map();
  for (const file of files) {
    match = /^(.+)_(DIF|AO|MTL|RGH|NRM|DSP)\.png$/i.exec(file.name);
    if (!match) continue;
    folders = (file.webkitRelativePath || file.name).split("/").slice(0, -1);
    key = folders.join("/") + "/" + match[1];
    group = groups.get(key) || { setName: match[1], quality: folders[folders.length - 1] || "", files: {} };
    group.files[match[2].toUpperCase()] = file;
    groups.set(key, group);
  }
  complete = [...groups.values()].filter(entry => SUFFIXES.every(suffix => entry.files[suffix]));
  preferred = complete.filter(entry => entry.quality.toLowerCase() === quality);
  if (preferred.length === 0) preferred = complete;
  if (preferred.length === 0) throw new Error("Aucun jeu complet (" + SUFFIXES.join(", ") + " en .png) dans ce dossier.");
  if (preferred.length > 1) {
    throw new Error("Plusieurs jeux ou résolutions trouvés : choisir le dossier d'un seul jeu contenant " + quality +
      ", ou directement un dossier de résolution.");
  }
  return preferred[0];
}

async function writeStored(folder, filename, content) {
  let writer;
  writer = await (await folder.getFileHandle(filename, { create: true })).createWritable();
  await writer.write(content);
  await writer.close();
}

/** Jeu précédemment copié dans le stockage local du navigateur (emplacement `slot`), ou undefined. */
async function storedOnelvxeTextures(slot) {
  let folder, manifest, urls, result;
  if (!navigator.storage || !navigator.storage.getDirectory) return undefined;
  try {
    folder = await (await navigator.storage.getDirectory()).getDirectoryHandle(storeName(slot));
    manifest = JSON.parse(await (await (await folder.getFileHandle("manifest.json")).getFile()).text());
    urls = {};
    for (const suffix of SUFFIXES) {
      urls[suffix] = URL.createObjectURL(await (await folder.getFileHandle(suffix + ".png")).getFile());
    }
  } catch (error) {
    if (error.name === "NotFoundError") return undefined;
    throw error;
  }
  result = makeOnelvxeNodes(urls);
  result.setName = manifest.setName;
  result.quality = manifest.quality;
  return result;
}

/**
 * Demande un dossier, copie les six cartes du jeu (une seule résolution) dans le stockage local
 * puis les charge. À appeler depuis un bouton ; undefined si l'utilisateur annule.
 */
async function importOnelvxeTextures(quality, slot) {
  let files, found, root, folder;
  files = await chooseFiles();
  if (files.length === 0) return undefined;
  found = findTextureSet(files, quality);
  root = await navigator.storage.getDirectory();
  await root.removeEntry(storeName(slot), { recursive: true }).catch(error => {
    if (error.name !== "NotFoundError") throw error;
  });
  folder = await root.getDirectoryHandle(storeName(slot), { create: true });
  for (const suffix of SUFFIXES) await writeStored(folder, suffix + ".png", found.files[suffix]);
  // Écrit en dernier : une copie interrompue est ignorée.
  await writeStored(folder, "manifest.json", JSON.stringify({ setName: found.setName, quality: found.quality }));
  return storedOnelvxeTextures(slot);
}

/** Dossier passé par `npm run script -- --arg textures=…` (liste de fichiers servie par le lanceur). */
async function loadOnelvxeFolder(url, quality) {
  let response, listing, files, found, urls, result;
  response = await fetch(url);
  check(response.ok, "Dossier de textures accessible : " + url);
  listing = await response.json();
  files = listing.files.map(path => ({ name: path.split("/").pop(), webkitRelativePath: path }));
  found = findTextureSet(files, quality);
  urls = {};
  for (const suffix of SUFFIXES) {
    // Le premier segment de la liste est le dossier servi lui-même.
    urls[suffix] = new URL(url + "/" + found.files[suffix].webkitRelativePath.split("/").slice(1).map(encodeURIComponent).join("/"),
      document.baseURI).href;
  }
  result = makeOnelvxeNodes(urls);
  result.setName = found.setName;
  result.quality = found.quality;
  return result;
}

return { loadOnelvxeTextures, loadOnelvxeFolder, storedOnelvxeTextures, importOnelvxeTextures };
