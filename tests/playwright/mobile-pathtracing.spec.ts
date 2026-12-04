import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';
import { androidDevice, openAndroidTab } from './android.ts';

// Path tracing in Chrome on the connected Android device, without material scripts: the viewer
// (index.html) opens each scene with ?backend=pathtracing and must accumulate samples with no error.
// npm run test:playwright:android (adb: MX_ADB, default D:\platform-tools\adb.exe; keep the device unlocked)

const SCENES = [
  './scenes/pathtracer/test_veach.usda',
  './scenes/standard-shader-ball/standard-shader-ball.usda',
  './scenes/bench/animated.usda',
  './scenes/bench/optics.usda',
  './scenes/compiled/pathtracer/coffee_pot.usda',
];
const SAMPLES = 16;

// `adb reverse` reaches the host on 127.0.0.1, where `npm run dev` (localhost, often ::1) may not listen.
let server: ViteDevServer;
test.beforeAll(async () => {
  server = await createServer({
    root: fileURLToPath(new URL('../..', import.meta.url)), logLevel: 'error',
    server: { host: '127.0.0.1', port: 0, open: false, hmr: false, watch: null },
  });
  await server.listen();
});
test.afterAll(async () => { await server?.close(); });

for (const entry of SCENES) {
  test(`path tracing mobile : ${entry.split('/').at(-1)}`, async ({}, info) => {
    test.setTimeout(600_000);
    const device = await androidDevice();
    test.skip(!device, 'Aucun appareil Android autorisé (adb devices).');
    const address = server.httpServer!.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const url = `http://localhost:${port}/?entry=${entry}&backend=pathtracing&res=256&mxTest=${Date.now()}`;
    const tab = await openAndroidTab(device!, url, port);
    try {
      info.annotations.push({ type: 'device', description: device!.label });
      const state = (): Promise<{ spp: string; status: string; shader: string; adapter: string }> => tab.evaluate(`({
        spp: document.getElementById('pathtracing-spp')?.hidden === false ? document.getElementById('pathtracing-spp').textContent : '',
        status: document.getElementById('status')?.hidden === false ? document.getElementById('status').textContent : '',
        shader: document.getElementById('shader-messages')?.textContent ?? '',
        adapter: String(globalThis.__mxGpu?.adapter?.info?.architecture ?? ''),
      })`);
      let last = { spp: '', status: '', shader: '', adapter: '' };
      for (const end = Date.now() + 540_000; ; await new Promise(resolve => setTimeout(resolve, 1000))) {
        last = await state();
        if (last.status || last.shader) throw new Error(`${last.status}\n${last.shader}`.trim().slice(0, 2000));
        if (Number(/^(\d+)/.exec(last.spp)?.[1] ?? 0) >= SAMPLES) break;
        if (Date.now() > end) throw new Error(`Pas ${SAMPLES} échantillons en 9 min (${last.spp || 'aucun échantillon'}).`);
      }

      info.annotations.push({ type: 'gpu', description: last.adapter }, { type: 'samples', description: last.spp });
    } finally {
      await info.attach('rendu', { body: await tab.screenshot().catch(() => new Uint8Array()) as never, contentType: 'image/png' });
      if (tab.errors.length) await info.attach('erreurs console', { body: tab.errors.join('\n'), contentType: 'text/plain' });
      await tab.close();
    }
  });
}

test('Disney Principled Gold sur la shader ball en path tracing Android', async ({}, info) => {
  test.setTimeout(600_000);
  const device = await androidDevice();
  test.skip(!device, 'Aucun appareil Android autorisé (adb devices).');
  const address = server.httpServer!.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const tab = await openAndroidTab(device!, `http://localhost:${port}/?backend=raster&res=128&mxTest=${Date.now()}`, port);
  const material = './scenes/mtlx-library/Examples/DisneyPrincipled/disney_principled_gold.mtlx';
  try {
    info.annotations.push({ type: 'device', description: device!.label });
    await expect.poll(() => tab.evaluate<boolean>("document.getElementById('app')?.classList.contains('ui-ready') === true"),
      { timeout: 180_000 }).toBe(true);
    await expect.poll(() => tab.evaluate<string>("document.getElementById('view')?.getAttribute('aria-busy') ?? ''"),
      { timeout: 180_000 }).toBe('false');
    await tab.evaluate(`document.getElementById('open-material-library').click()`);
    await expect.poll(() => tab.evaluate<boolean>("document.getElementById('material-library')?.open === true")).toBe(true);
    await tab.evaluate(`(() => {
      const search = document.getElementById('material-library-search');
      search.value = 'disney principled gold';
      search.dispatchEvent(new Event('input', { bubbles: true }));
      const choice = document.querySelector(${JSON.stringify(`[data-material-path="${material}"]`)});
      if (!choice) throw new Error('Disney Principled Gold introuvable.');
      choice.click();
    })()`);
    await expect.poll(() => tab.evaluate<string>("document.getElementById('view')?.getAttribute('aria-busy') ?? ''"),
      { timeout: 180_000 }).toBe('false');
    await tab.evaluate(`document.getElementById('open-material-library').click()`);
    await expect.poll(() => tab.evaluate<boolean>(`document.querySelector(${JSON.stringify(`[data-material-path="${material}"]`)})?.disabled === true`),
      { timeout: 30_000 }).toBe(true);
    await tab.evaluate(`document.getElementById('material-library').close()`);
    await tab.evaluate(`document.getElementById('mobile-nav-toggle').click(); document.querySelector('#mobile-nav [data-panel="render"]').click()`);
    await expect.poll(() => tab.evaluate<boolean>("!!document.getElementById('render-backend')")).toBe(true);
    await tab.evaluate(`(() => {
      const backend = document.getElementById('render-backend');
      const option = [...backend.options].findIndex(option => option.textContent?.trim() === 'Path tracing');
      if (option < 0) throw new Error('Path tracing backend option is missing.');
      backend.selectedIndex = option;
      backend.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await tab.evaluate(`document.getElementById('quick-view')?.click()`);
    await expect.poll(() => tab.evaluate<boolean>("document.getElementById('quick-preview')?.hidden === false")).toBe(true);
    await tab.evaluate(`document.getElementById('quick-preview-open')?.click()`);
    await expect.poll(() => tab.evaluate<boolean>(
      "!!document.getElementById('view')?.isConnected && !!document.getElementById('render-progress')?.isConnected",
    )).toBe(true);
    let samples = 0;
    let last = { spp: '', progress: '', backend: '', viewBusy: '', error: '', shader: '' };
    for (const end = Date.now() + 360_000; samples < 2; await new Promise(resolve => setTimeout(resolve, 1000))) {
      last = await tab.evaluate<typeof last>(`({
        spp: document.getElementById('pathtracing-spp')?.textContent ?? '',
        progress: document.getElementById('render-progress')?.textContent ?? '',
        backend: document.getElementById('view-render-backend')?.value ?? document.getElementById('render-backend')?.value ?? '',
        viewBusy: document.getElementById('view')?.getAttribute('aria-busy') ?? '',
        error: document.getElementById('status')?.textContent ?? '',
        shader: document.getElementById('shader-messages')?.textContent ?? '',
      })`);
      if (last.error || last.shader) throw new Error(`${last.error}\n${last.shader}`.trim());
      if (last.progress.includes('erreur')) throw new Error(`Le rendu a échoué : ${tab.errors.join('\n') || last.progress}`);
      samples = Number(/^(\d+)/.exec(last.spp)?.[1] ?? 0);
      if (Date.now() > end) throw new Error(`Pas 2 échantillons en 6 min : ${JSON.stringify(last)}`);
    }
  } finally {
    await info.attach('rendu', { body: await tab.screenshot().catch(() => new Uint8Array()) as never, contentType: 'image/png' });
    if (tab.errors.length) await info.attach('erreurs console', { body: tab.errors.join('\n'), contentType: 'text/plain' });
    await tab.close();
  }
});
