// ONELVXE : les six fichiers doivent être servis localement et ne sont pas inclus.
async function loadOnelvxeTextures(directory, setName, quality) {
  let root, response, albedo, ao, metallic, roughness, normal, height;
  check(typeof directory === "string" && directory.length > 0, "Répertoire de textures requis");
  check(typeof setName === "string" && setName.length > 0, "Nom du jeu de textures requis");
  check(typeof quality === "string" && quality.length > 0, "Résolution des textures requise");
  root = directory.replace(/\/+$/, "") + "/" + quality + "/" + setName + "_";
  for (const suffix of ["DIF", "AO", "MTL", "RGH", "NRM", "DSP"]) {
    response = await fetch(root + suffix + ".png", { method: "HEAD" });
    check(response.ok && (response.headers.get("content-type") || "").startsWith("image/"),
      "Texture locale disponible : " + root + suffix + ".png");
  }
  albedo = new Image("color3");
  albedo.file = root + "DIF.png";
  albedo.colorspace = "srgb_texture";
  ao = new Image("float");
  ao.file = root + "AO.png";
  ao.colorspace = "data";
  metallic = new Image("float");
  metallic.file = root + "MTL.png";
  metallic.colorspace = "data";
  roughness = new Image("float");
  roughness.file = root + "RGH.png";
  roughness.colorspace = "data";
  normal = new Image("vector3");
  normal.file = root + "NRM.png";
  normal.colorspace = "data";
  height = new Image("float");
  height.file = root + "DSP.png";
  height.colorspace = "data";
  return { albedo, ao, metallic, roughness, normal, height };
}

return { loadOnelvxeTextures };
