import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';
import { androidDevice, openAndroidTab } from './android.ts';

let server: ViteDevServer;
test.beforeAll(async () => {
  server = await createServer({
    root: fileURLToPath(new URL('../..', import.meta.url)), logLevel: 'error',
    server: { host: '127.0.0.1', port: 0, open: false, hmr: false, watch: null },
  });
  await server.listen();
});
test.afterAll(async () => { await server?.close(); });

test('atelier et pause sur Android', async ({}, info) => {
  test.setTimeout(600_000);
  const device = await androidDevice();
  test.skip(!device, 'Aucun appareil Android autorisé.');
  const address = server.httpServer!.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const tab = await openAndroidTab(device!, `http://localhost:${port}/?backend=pathtracing&res=128&mxTest=${Date.now()}`, port);
  try {
    const tap = async (selector: string): Promise<void> => {
      const point = await tab.evaluate<{ x: number; y: number }>(`(() => {
        const element = document.querySelector(${JSON.stringify(selector)});
        if (!element) throw new Error('Contrôle introuvable : ' + ${JSON.stringify(selector)});
        const rect = element.getBoundingClientRect();
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
      })()`);
      await tab.tap(point.x, point.y);
    };
    info.annotations.push({ type: 'device', description: device!.label });
    await expect.poll(() => tab.evaluate<boolean>("document.getElementById('app')?.classList.contains('ui-ready') === true"),
      { timeout: 180_000 }).toBe(true);
    await expect.poll(() => tab.evaluate<string>("document.getElementById('render-progress')?.textContent ?? ''"),
      { timeout: 360_000 }).toContain('spp');
    await tap('#mobile-nav-toggle');
    await tap('#mobile-nav [data-panel="script"]');
    await expect.poll(() => tab.evaluate<boolean>("!!document.querySelector('#script-editor-panel')"),
      { timeout: 30_000 }).toBe(true);
    await tap('#mobile-nav-toggle');
    await tap('#mobile-nav [data-panel="view"]');
    await tap('#render-pause');
    await expect.poll(() => tab.evaluate<string>("document.getElementById('render-progress')?.textContent ?? ''"))
      .toContain('paused');
    await tap('#render-stop');
    await expect.poll(() => tab.evaluate<string>("document.getElementById('render-progress')?.textContent ?? ''"))
      .toContain('stopped');
  } finally {
    await info.attach('atelier', { body: await tab.screenshot().catch(() => new Uint8Array()) as never, contentType: 'image/png' });
    await tab.close();
  }
});
