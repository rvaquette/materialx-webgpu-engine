import { readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium, expect, test } from '@playwright/test';
import { createServer } from 'vite';
import { androidDevice, openAndroidTab } from './android.ts';
import type { Project } from '../../src/project.ts';

test('a project with an embedded texture transfers from desktop to Android', async ({}, info) => {
  test.setTimeout(600_000);
  const device = await androidDevice();
  test.skip(!device, 'Aucun appareil Android autorisé.');
  let blockTexture = false;
  let blockedRequests = 0;
  const server = await createServer({
    root: fileURLToPath(new URL('../..', import.meta.url)), logLevel: 'error',
    server: { host: '127.0.0.1', port: 0, open: false, hmr: false, watch: null },
    plugins: [{
      name: 'project-texture-offline',
      configureServer(vite) {
        vite.middlewares.use((request, response, next) => {
          if (blockTexture && 'url' in request && typeof request.url === 'string'
            && request.url.includes('/scenes/mtlx-library/nodes/image/textures/grid.png')) {
            blockedRequests++;
            response.statusCode = 404;
            response.end('Texture unavailable on the target device');
          } else next();
        });
      },
    }],
  });
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  let tab: Awaited<ReturnType<typeof openAndroidTab>> | undefined;
  try {
    await server.listen();
    const address = server.httpServer!.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    browser = await chromium.launch({ channel: 'chrome', headless: true,
      args: ['--enable-unsafe-webgpu', '--force_high_performance_gpu'] });
    const page = await browser.newPage({ acceptDownloads: true });
    await page.goto(`http://127.0.0.1:${port}/?res=128`);
    await expect(page.locator('#view')).toHaveAttribute('aria-busy', 'false', { timeout: 180_000 });
    const script = readFileSync('examples/scripts/p33-projet-portable.js', 'utf8')
      .replace('await save("p33-projet-portable.png");', '');
    await page.locator('#workflow-create').click();
    await page.locator('#script-editor-panel').evaluate((element, code) => {
      (element as HTMLElement & { script: string }).script = code;
    }, script);
    const result = await page.evaluate(async code => (globalThis as typeof globalThis & {
      __mxRunScript: (code: string) => Promise<{ ok: boolean; message?: string }>;
    }).__mxRunScript(code), script);
    expect(result.ok, result.message).toBe(true);
    await page.locator('#mobile-nav-toggle').click();
    await page.locator('#mobile-nav [data-panel="mobile-scene"]').click();
    await page.locator('#mobile-project').click();
    const download = page.waitForEvent('download', { timeout: 120_000 });
    await page.locator('#save-project').click();
    const projectText = readFileSync((await (await download).path())!, 'utf8');
    const project: Project = JSON.parse(projectText);
    expect(project.stage.materials.some(([, xml]) => xml.includes('data:image/png;base64,'))).toBe(true);
    await browser.close();
    browser = undefined;

    blockTexture = true;
    tab = await openAndroidTab(device!, `http://localhost:${port}/?res=128&mxProjectTest=${Date.now()}`, port);
    info.annotations.push({ type: 'device', description: device!.label });
    await expect.poll(() => tab!.evaluate<boolean>("document.getElementById('app')?.classList.contains('ui-ready') === true"),
      { timeout: 180_000 }).toBe(true);
    await expect.poll(() => tab!.evaluate<string>("document.getElementById('view')?.getAttribute('aria-busy') ?? ''"),
      { timeout: 180_000 }).toBe('false');
    await tab.evaluate(`document.getElementById('mobile-nav-toggle').click()`);
    const point = await tab.evaluate<{ x: number; y: number }>(`(() => {
      const rect = document.querySelector('#mobile-nav [data-panel="mobile-scene"]').getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    })()`);
    await tab.tap(point.x, point.y);
    await expect.poll(() => tab!.evaluate<boolean>("document.getElementById('mobile-project') !== null")).toBe(true);
    const projectPoint = await tab.evaluate<{ x: number; y: number }>(`(() => {
      const button = document.querySelector('#mobile-project');
      button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      const rect = button.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    })()`);
    await tab.tap(projectPoint.x, projectPoint.y);
    await expect.poll(() => tab!.evaluate<boolean>("document.getElementById('project-dialog')?.open === true")).toBe(true);
    await tab.evaluate(`(() => {
      const input = document.getElementById('project-file');
      const transfer = new DataTransfer();
      transfer.items.add(new File([${JSON.stringify(projectText)}], 'portable.mxproject', { type: 'application/json' }));
      input.files = transfer.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await expect.poll(() => tab!.evaluate<string>("document.getElementById('project-status')?.textContent ?? ''"),
      { timeout: 240_000 }).toContain('Projet ouvert.');
    await expect.poll(() => tab!.evaluate<string>("document.getElementById('view')?.getAttribute('aria-busy') ?? ''"),
      { timeout: 120_000 }).toBe('false');
    expect(blockedRequests).toBe(0);
    await tab.evaluate(`(() => {
      const create = URL.createObjectURL;
      URL.createObjectURL = blob => {
        if (blob.type === 'application/json') blob.text().then(text => { window.__mobileProject = text; });
        return create.call(URL, blob);
      };
      const click = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function() {
        if (!this.download.endsWith('.mxproject')) click.call(this);
      };
      document.getElementById('save-project').click();
    })()`);
    await expect.poll(() => tab!.evaluate<boolean>("typeof window.__mobileProject === 'string'"),
      { timeout: 120_000 }).toBe(true);
    const resaved: Project = JSON.parse(await tab.evaluate<string>('window.__mobileProject'));
    expect(resaved.source?.kind).toBe('script');
    expect(resaved.stage.materials.some(([, xml]) => xml.includes('data:image/png;base64,'))).toBe(true);
    expect(resaved.scene.camera.projection).toBe(project.scene.camera.projection);
    for (const [index, coordinate] of resaved.scene.camera.eye.entries()) {
      expect(coordinate).toBeCloseTo(project.scene.camera.eye[index]!, 10);
    }
    expect(blockedRequests).toBe(0);
    await tab.evaluate("document.getElementById('close-project').click()");
    const screenshot = await tab.screenshot();
    expect([...screenshot.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    const screenshotPath = info.outputPath('projet-sur-android.png');
    await writeFile(screenshotPath, screenshot);
    await info.attach('projet-sur-android', { path: screenshotPath, contentType: 'image/png' });
  } finally {
    await tab?.close();
    await browser?.close();
    await server.close();
  }
});
