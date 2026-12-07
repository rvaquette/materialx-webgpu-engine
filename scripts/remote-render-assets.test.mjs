import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRemoteAssetCache, normalizeAssetBaseUrl, renderAssetBaseUrl, routeRenderRequest } from './remote-render-assets.mjs';

const BASE = 'https://mxassets.blob.core.windows.net/public/versions/abc/';

test('Azure cache restricts downloads to scene assets inside the configured pack', async () => {
  const cache = createRemoteAssetCache({ baseUrl: BASE, directory: 'unused' });
  assert.equal(cache.localUrl('/examples/scenes/model.glb'), `${BASE}examples/scenes/model.glb`);
  for (const path of ['scenes/model.obj', 'scenes/model.glb', 'scenes/image.exr', 'examples/scenes/map.png', 'scenes/buffers.bin.zst']) {
    assert.equal(cache.allows(`${BASE}${path}`), true);
  }
  for (const url of [
    'http://127.0.0.1/private.obj', 'https://other.blob.core.windows.net/public/scenes/model.obj',
    BASE.replace('/abc/', '/abcd/') + 'scenes/model.obj', `${BASE}scenes/a.obj?token=secret`,
    `${BASE}scenes/a.obj#fragment`, `${BASE}scenes/a.js`, `${BASE}secrets.json`,
    `${BASE}scenes/../../other.obj`, `${BASE}scenes/%2f..%2fother.obj`, `${BASE}scenes/%252e%252e/other.obj`,
    BASE.replace('https://', 'https://user:pass@') + 'scenes/a.obj',
  ]) {
    assert.equal(cache.allows(url), false, url);
    await assert.rejects(cache.get(url), /not allowed/);
  }
  for (const url of ['http://mxassets.blob.core.windows.net/public', 'https://localhost/public',
    'https://mxassets.blob.core.windows.net.evil.example/public', `${BASE}?sig=secret`, `${BASE}#x`]) {
    assert.throws(() => normalizeAssetBaseUrl(url));
  }
});

test('Azure downloads are deduplicated and reused from disk across cache instances', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mx-azure-cache-'));
  try {
    let downloads = 0;
    const bytes = Buffer.from([0x67, 0x6c, 0x54, 0x46, 0, 0xff]);
    const cache = createRemoteAssetCache({ baseUrl: BASE, directory, fetchImpl: async (url, options) => {
      downloads++;
      assert.equal(url, `${BASE}scenes/model.glb`);
      assert.equal(options.redirect, 'manual');
      assert.equal(options.method, 'GET');
      assert.equal(options.headers.Authorization, undefined);
      return new Response(bytes);
    } });
    const [first, second] = await Promise.all([cache.get(`${BASE}scenes/model.glb`), cache.get(`${BASE}scenes/model.glb`)]);
    assert.equal(first, second);
    assert.deepEqual(await readFile(first), bytes);
    const fresh = createRemoteAssetCache({ baseUrl: BASE, directory, fetchImpl: () => { throw new Error('Unexpected download'); } });
    assert.equal(await fresh.get(`${BASE}scenes/model.glb`), first);
    assert.equal(downloads, 1);
    assert.equal((await readdir(directory)).length, 1);
  } finally { await rm(directory, { recursive: true }); }
});

test('failed, redirected, oversized and interrupted downloads never populate the cache and can be retried', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mx-azure-errors-'));
  try {
    for (const response of [
      () => new Response('missing', { status: 404 }),
      () => new Response('', { status: 302, headers: { Location: 'http://127.0.0.1/private' } }),
      () => new Response('large', { headers: { 'Content-Length': '100' } }),
      () => new Response('larger than the stream limit'),
      () => new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array([1])); controller.error(new Error('Interrupted')); } })),
    ]) {
      let failed = false;
      const cache = createRemoteAssetCache({ baseUrl: BASE, directory, maxBytes: 4, fetchImpl: async () => {
        if (!failed) { failed = true; return response(); }
        return new Response('ok');
      } });
      await assert.rejects(cache.get(`${BASE}scenes/model.obj`));
      assert.deepEqual(await readdir(directory), []);
      assert.equal(await readFile(await cache.get(`${BASE}scenes/model.obj`), 'utf8'), 'ok');
      for (const file of await readdir(directory)) await rm(join(directory, file));
    }
  } finally { await rm(directory, { recursive: true }); }
});

test('built scene pack configuration is automatic and cannot be overridden with another pack', async () => {
  const dist = await mkdtemp(join(tmpdir(), 'mx-azure-config-'));
  try {
    assert.equal(await renderAssetBaseUrl(dist), undefined);
    assert.equal(await renderAssetBaseUrl(dist, BASE), BASE);
    await writeFile(join(dist, 'scene-assets.json'), JSON.stringify({ version: 1, baseUrl: BASE }));
    assert.equal(await renderAssetBaseUrl(dist), BASE);
    assert.equal(await renderAssetBaseUrl(dist, BASE.slice(0, -1)), BASE);
    await assert.rejects(renderAssetBaseUrl(dist, BASE.replace('/abc/', '/other/')), /does not match/);
    await writeFile(join(dist, 'scene-assets.json'), '{"version":2}');
    await assert.rejects(renderAssetBaseUrl(dist), /Invalid/);
  } finally { await rm(dist, { recursive: true }); }
});

test('render routing downloads local scene aliases and Azure reads, rejects other network access and surfaces failures', async () => {
  const appOrigin = 'http://127.0.0.1:1234';
  const errors = [];
  let downloads = 0;
  const assets = {
    ...createRemoteAssetCache({ baseUrl: BASE, directory: 'unused' }),
    async get(url) { downloads++; if (url.endsWith('bad.obj')) throw new Error('Download failed'); return 'cached-file'; },
  };
  async function route(url, method = 'GET', cache = assets) {
    let result;
    await routeRenderRequest({
      request: () => ({ url: () => url, method: () => method }),
      continue: () => { result = 'local'; },
      abort: () => { result = 'blocked'; },
      fulfill: value => { result = value; },
    }, { appOrigin, assets: cache, onError: error => errors.push(error.message) });
    return result;
  }
  assert.equal(await route(`${appOrigin}/assets/app.js`), 'local');
  assert.equal((await route(`${BASE}scenes/a.obj`)).path, 'cached-file');
  assert.equal((await route(`${appOrigin}/scenes/a.glb`)).contentType, 'model/gltf-binary');
  assert.equal((await route(`${BASE}scenes/a.png`, 'HEAD')).body, '');
  assert.equal((await route(`${BASE}scenes/a.png`)).headers['Access-Control-Allow-Origin'], appOrigin);
  assert.equal(downloads, 4);
  assert.equal(await route(`${BASE}scenes/a.obj`, 'POST'), 'blocked');
  assert.equal(await route(`${BASE}scenes/a.obj?secret=1`), 'blocked');
  assert.equal(await route('http://127.0.0.1:5678/private'), 'blocked');
  assert.equal(await route(`${BASE}scenes/a.obj`, 'GET', null), 'blocked');
  assert.equal(downloads, 4);
  assert.equal((await route(`${BASE}scenes/bad.obj`)).status, 502);
  assert.deepEqual(errors, ['Download failed']);
});
