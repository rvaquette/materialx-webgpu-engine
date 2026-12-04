export const SCENE_ASSET_BASE_URL = (import.meta.env.VITE_SCENE_ASSET_BASE_URL ?? '').replace(/\/+$/, '');

export function sceneAssetUrl(path: string, baseUrl = SCENE_ASSET_BASE_URL): string {
  const relativePath = path.replace(/^\.?\//, '');
  if (!baseUrl) return `./${relativePath}`;
  return new URL(relativePath, `${baseUrl.replace(/\/+$/, '')}/`).href;
}

export function resolveSceneAssetEntry(
  entry: string, assetBaseUrl = SCENE_ASSET_BASE_URL, documentBase = document.baseURI,
): string {
  if (!assetBaseUrl) return entry;
  const url = new URL(entry, documentBase);
  const assetBase = new URL(assetBaseUrl);
  const match = /(?:^|\/)(scenes\/.+|examples\/scenes\/.+)$/.exec(url.pathname);
  const assetPath = match?.[1];
  if (!assetPath || url.origin === assetBase.origin &&
      url.pathname.startsWith(`${assetBase.pathname.replace(/\/+$/, '')}/`)) return entry;
  return sceneAssetUrl(assetPath, assetBaseUrl);
}
