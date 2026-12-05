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
  const documentUrl = new URL(documentBase);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.origin !== documentUrl.origin && !loopback) return entry;
  const appPath = new URL('.', documentUrl).pathname;
  const path = url.pathname.startsWith(appPath) ? url.pathname.slice(appPath.length) : url.pathname.replace(/^\//, '');
  const assetPath = /^(?:examples\/scenes|scenes)\/.+/.test(path) ? path : undefined;
  if (!assetPath || url.origin === assetBase.origin &&
      url.pathname.startsWith(`${assetBase.pathname.replace(/\/+$/, '')}/`)) return entry;
  return `${sceneAssetUrl(assetPath, assetBaseUrl)}${url.search}${url.hash}`;
}

/** Keep generated script paths portable across scene-pack versions. */
export function scriptSceneAssetPath(
  entry: string, assetBaseUrl = SCENE_ASSET_BASE_URL, documentBase = document.baseURI,
): string {
  if (!assetBaseUrl) return entry;
  const resolved = new URL(resolveSceneAssetEntry(entry, assetBaseUrl, documentBase), documentBase);
  const assetBase = new URL(`${assetBaseUrl.replace(/\/+$/, '')}/`);
  if (resolved.origin !== assetBase.origin || !resolved.pathname.startsWith(assetBase.pathname)) return entry;
  const path = resolved.pathname.slice(assetBase.pathname.length);
  if (!/^(?:scenes|examples\/scenes)\//.test(path)) return entry;
  return `./${path}${resolved.search}${resolved.hash}`;
}
