import { chromium, expect, test } from '@playwright/test';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRemoteAssetCache, routeRenderRequest } from '../../scripts/remote-render-assets.mjs';
import { startStaticServer } from '../../scripts/remote-render-server.mjs';
import { probeRenderGpu } from '../../scripts/render-gpu-probe.mjs';

test('service GPU probe executes hardware compute and refuses a software adapter', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mx-service-gpu-'));
  await writeFile(join(directory, 'index.html'), '<!doctype html><title>GPU probe</title>');
  const app = await startStaticServer(directory);
  const browser = await chromium.launch({
    channel: 'chrome', args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--force_high_performance_gpu'],
  });
  try {
    const page = await browser.newPage();
    await page.goto(app.origin);
    test.skip(!await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU unavailable.');
    const gpu = await probeRenderGpu(page, 'high-performance', true);
    expect(gpu.hardware).toBe(true);
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'gpu', { value: {
        async requestAdapter() {
          return { info: { vendor: 'google', architecture: 'swiftshader', device: '', description: 'Software', isFallbackAdapter: true } };
        },
      } });
    });
    await expect(probeRenderGpu(page, 'high-performance', true)).rejects.toThrow(/software rendering is refused/);
  } finally {
    await browser.close();
    await app.close();
    await rm(directory, { recursive: true });
  }
});

test('remote browser loads Azure meshes and textures through the disk cache without opening other network access', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mx-render-assets-browser-'));
  const dist = join(directory, 'dist');
  await mkdir(dist);
  await writeFile(join(dist, 'index.html'), '<!doctype html><title>Asset transport</title>');
  const app = await startStaticServer(dist);
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    const baseUrl = 'https://mxassets.blob.core.windows.net/public/versions/test/';
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1sAAAAASUVORK5CYII=', 'base64');
    const json = JSON.stringify({ asset: { version: '2.0' } });
    const chunk = Buffer.from(json.padEnd(Math.ceil(json.length / 4) * 4, ' '));
    const glb = Buffer.alloc(20 + chunk.length);
    glb.writeUInt32LE(0x46546c67, 0);
    glb.writeUInt32LE(2, 4);
    glb.writeUInt32LE(glb.length, 8);
    glb.writeUInt32LE(chunk.length, 12);
    glb.writeUInt32LE(0x4e4f534a, 16);
    chunk.copy(glb, 20);
    const fixtures = new Map([
      ['scenes/model.obj', Buffer.from('mtllib material.mtl\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n')],
      ['scenes/material.mtl', Buffer.from('newmtl surface\nmap_Kd image.png\n')],
      ['scenes/image.png', png], ['scenes/model.glb', glb],
      ['scenes/model.gltf', Buffer.from(JSON.stringify({ asset: { version: '2.0' }, buffers: [{ uri: 'mesh.bin', byteLength: 4 }] }))],
      ['scenes/mesh.bin', Buffer.from([1, 2, 3, 4])],
    ]);
    let downloads = 0;
    const cacheDirectory = join(directory, 'cache');
    let assets = createRemoteAssetCache({ baseUrl, directory: cacheDirectory, fetchImpl: async url => {
      downloads++;
      const bytes = fixtures.get(url.slice(baseUrl.length));
      return bytes ? new Response(bytes) : new Response('Not found', { status: 404 });
    } });
    const errors = [];
    const context = await browser.newContext({ serviceWorkers: 'block' });
    await context.route('**/*', route => routeRenderRequest(route, { appOrigin: app.origin, assets, onError: error => errors.push(error.message) }));
    const page = await context.newPage();
    await page.goto(app.origin);
    const result = await page.evaluate(async base => {
      const objUrl = `${base}scenes/model.obj`;
      const obj = await (await fetch(objUrl)).text();
      const materialUrl = new URL(obj.match(/^mtllib (.+)$/m)[1], objUrl);
      const material = await (await fetch(materialUrl)).text();
      const image = new Image();
      image.crossOrigin = 'anonymous';
      image.src = new URL(material.match(/^map_Kd (.+)$/m)[1], materialUrl).href;
      await image.decode();
      const glb = await (await fetch(`${base}scenes/model.glb`)).arrayBuffer();
      const gltfUrl = `${base}scenes/model.gltf`;
      const gltf = await (await fetch(gltfUrl)).json();
      const buffer = await (await fetch(new URL(gltf.buffers[0].uri, gltfUrl))).arrayBuffer();
      const local = await (await fetch('/scenes/model.obj')).text();
      const denied = await Promise.all([
        fetch('https://untrusted.invalid/scenes/model.obj'),
        fetch(`${objUrl}?leak=anything`),
        fetch(objUrl, { method: 'POST', body: 'not allowed' }),
      ].map(request => request.then(() => false, () => true)));
      return { obj, local, imageWidth: image.naturalWidth, magic: new DataView(glb).getUint32(0, true),
        buffer: Array.from(new Uint8Array(buffer)), denied, isolated: crossOriginIsolated };
    }, baseUrl);
    expect(result.obj).toContain('f 1 2 3');
    expect(result.local).toBe(result.obj);
    expect(result.imageWidth).toBe(1);
    expect(result.magic).toBe(0x46546c67);
    expect(result.buffer).toEqual([1, 2, 3, 4]);
    expect(result.denied).toEqual([true, true, true]);
    expect(result.isolated).toBe(true);
    expect(downloads).toBe(fixtures.size);
    expect(errors).toEqual([]);
    assets = createRemoteAssetCache({ baseUrl, directory: cacheDirectory, fetchImpl: () => { throw new Error('Cache miss after restart'); } });
    await page.reload();
    expect(await page.evaluate(async url => (await fetch(url)).text(), `${baseUrl}scenes/model.obj`)).toBe(result.obj);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await app.close();
    await rm(directory, { recursive: true });
  }
});
