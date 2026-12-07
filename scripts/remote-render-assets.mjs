import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const ASSET_PATH = /^(?:scenes|examples\/scenes)\/.+/;
const EXTENSIONS = new Set((
  '.obj .mtl .glb .gltf .bin .json .usda .usdc .usd .usdz .mtlx .xml .zst .wgsl ' +
  '.png .jpg .jpeg .webp .hdr .exr .ktx .ktx2 .basis .dds .tga .bmp .tif .tiff .avif'
).split(' '));

export function normalizeAssetBaseUrl(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash
    || url.port || !/^[a-z0-9-]+(?:\.[a-z0-9-]+)?\.(?:blob|web)\.core\.windows\.net$/.test(url.hostname)
    || url.pathname === '/' || /%|\\/.test(url.pathname)) {
    throw new Error('Asset base URL must be a public HTTPS Azure Blob/website directory without credentials, query or fragment.');
  }
  return `${url.href.replace(/\/+$/, '')}/`;
}

export async function renderAssetBaseUrl(dist, configured) {
  let manifest;
  try { manifest = JSON.parse(await readFile(join(dist, 'scene-assets.json'), 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (manifest !== undefined && (!manifest || manifest.version !== 1 || manifest.baseUrl !== null && typeof manifest.baseUrl !== 'string')) {
    throw new Error('Invalid scene-assets.json in the render build.');
  }
  const built = manifest?.baseUrl ? normalizeAssetBaseUrl(manifest.baseUrl) : undefined;
  const explicit = configured ? normalizeAssetBaseUrl(configured) : undefined;
  if (built && explicit && built !== explicit) throw new Error('Asset base URL does not match the scene pack in dist/scene-assets.json.');
  return explicit ?? built;
}

/** Downloads public scene assets only; the rendering page never contacts Azure directly. */
export function createRemoteAssetCache({ baseUrl, directory, fetchImpl = fetch, maxBytes = 512 * 1024 ** 2 }) {
  const base = new URL(normalizeAssetBaseUrl(baseUrl));
  const pending = new Map();
  function allows(value) {
    const url = new URL(value);
    if (url.origin !== base.origin || url.username || url.password || url.search || url.hash
      || !url.pathname.startsWith(base.pathname) || /%(?:2f|5c|00|25)/i.test(url.pathname)) return false;
    let path;
    try { path = decodeURIComponent(url.pathname.slice(base.pathname.length)); }
    catch { return false; }
    return ASSET_PATH.test(path) && !path.split('/').some(part => part === '.' || part === '..')
      && !/[\\\0]/.test(path) && EXTENSIONS.has(extname(path).toLowerCase());
  }
  async function download(url) {
    const file = join(directory, createHash('sha256').update(url).digest('hex'));
    try {
      const cached = await stat(file);
      if (!cached.isFile() || cached.size > maxBytes) throw new Error('Invalid cached Azure asset.');
      return file;
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    await mkdir(directory, { recursive: true });
    const temporary = `${file}.${randomUUID()}.tmp`;
    const signal = AbortSignal.timeout(120_000);
    try {
      const response = await fetchImpl(url, {
        method: 'GET', redirect: 'manual', signal,
        headers: { 'Accept-Encoding': 'identity' },
      });
      if (response.status !== 200 || !response.body) {
        await response.body?.cancel();
        throw new Error(`Azure asset download failed (HTTP ${response.status}): ${url}`);
      }
      if (Number(response.headers.get('content-length')) > maxBytes) {
        await response.body.cancel();
        throw new Error(`Azure asset exceeds ${maxBytes} bytes: ${url}`);
      }
      let bytes = 0;
      const limit = new Transform({
        transform(chunk, _encoding, done) {
          bytes += chunk.length;
          done(bytes > maxBytes ? new Error(`Azure asset exceeds ${maxBytes} bytes: ${url}`) : null, chunk);
        },
      });
      await pipeline(Readable.fromWeb(response.body), limit, createWriteStream(temporary, { flags: 'wx' }), { signal });
      await rename(temporary, file);
      return file;
    } finally { await rm(temporary, { force: true }); }
  }
  return {
    baseUrl: base.href,
    allows,
    localUrl(pathname) {
      const url = new URL(pathname.replace(/^\//, ''), base);
      return allows(url) ? url.href : undefined;
    },
    async get(value) {
      const url = new URL(value).href;
      if (!allows(url)) throw new Error(`Azure asset URL is not allowed: ${url}`);
      if (!pending.has(url)) pending.set(url, download(url).finally(() => pending.delete(url)));
      return pending.get(url);
    },
  };
}

/** Preserve local-only script networking, allowing only cached read-only scene assets in addition. */
export async function routeRenderRequest(route, { appOrigin, assets, onError }) {
  const request = route.request();
  const url = new URL(request.url());
  const local = url.origin === appOrigin;
  const assetUrl = local ? assets?.localUrl(url.pathname) : assets?.allows(url) ? url.href : undefined;
  if (local && !assetUrl) return route.continue();
  if (!assetUrl || !['GET', 'HEAD'].includes(request.method()) || url.search || url.hash) return route.abort('blockedbyclient');
  try {
    const path = await assets.get(assetUrl);
    await route.fulfill({
      status: 200, ...(request.method() === 'HEAD' ? { body: '' } : { path }),
      contentType: ({ '.json': 'application/json', '.gltf': 'model/gltf+json', '.glb': 'model/gltf-binary',
        '.obj': 'text/plain', '.mtl': 'text/plain', '.png': 'image/png', '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.avif': 'image/avif' })[extname(url.pathname).toLowerCase()] ?? 'application/octet-stream',
      headers: { 'Access-Control-Allow-Origin': appOrigin, 'Cross-Origin-Resource-Policy': 'cross-origin' },
    });
  } catch (error) {
    onError(error);
    await route.fulfill({ status: 502, contentType: 'text/plain', body: 'Azure scene asset download failed. See server logs.' });
  }
}
