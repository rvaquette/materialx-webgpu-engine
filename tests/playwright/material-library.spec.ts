import { chromium, expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';

test('each material has independent preview controls, including source thumbnails', async ({ page }) => {
  const html = readFileSync('index.html', 'utf8');
  const dialog = html.match(/<dialog id="material-library"[\s\S]*?<\/dialog>/)?.[0];
  if (!dialog) throw new Error('Material library dialog missing.');
  await page.route('**/__material_library_test__', route => route.fulfill({
    contentType: 'text/html', body: `<!doctype html>${dialog}`,
  }));
  await page.goto('/__material_library_test__');
  await page.evaluate(async () => {
    const { bindMaterialLibrary } = await (new Function('return import("/src/material-library.ts")')() as Promise<typeof import('../../src/material-library.ts')>);
    const state = window as typeof window & { calls: string[]; applied: string[]; finish: () => void; openLibrary: () => void };
    state.calls = [];
    state.applied = [];
    const open = bindMaterialLibrary(document.querySelector<HTMLDialogElement>('#material-library')!, [
      { path: 'a.mtlx', label: 'A', group: 'Test' },
      { path: 'b.mtlx', label: 'B', group: 'Test' },
      { path: 'c.mtlx', label: 'C', group: 'Test', preview: 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==' },
    ], path => state.applied.push(path), {
      capturePreview: (entry, signal) => new Promise((resolve, reject) => {
        state.calls.push(entry.path);
        state.finish = () => resolve({ width: 1, height: 1, rgba: new Uint8Array([255, 0, 0, 255]) });
        signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
      }),
    });

    state.openLibrary = () => open('/World/Ball', '');
    state.openLibrary();
  });
  const calls = () => page.evaluate(() => (window as typeof window & { calls: string[] }).calls);
  const finish = () => page.evaluate(() => (window as typeof window & { finish: () => void }).finish());
  const first = page.getByRole('group', { name: 'Preview rendering: A', exact: true });
  const second = page.getByRole('group', { name: 'Preview rendering: B', exact: true });
  const third = page.getByRole('group', { name: 'Preview rendering: C', exact: true });
  const start = first.getByRole('button', { name: 'Render raster preview: A', exact: true });
  const startSecond = second.getByRole('button', { name: 'Render raster preview: B', exact: true });
  await expect(page.locator('#material-library-preview-controls')).toHaveCount(0);
  await expect(page.locator('.material-library-preview-controls button svg')).toHaveCount(3);
  await expect(page.getByRole('button', { name: /^(Pause|Stop) preview:/ })).toHaveCount(0);
  await page.waitForTimeout(100);
  expect(await calls()).toEqual([]);
  await start.click();
  await expect.poll(calls).toEqual(['a.mtlx']);
  await expect(startSecond).toBeEnabled();
  await startSecond.click();
  await expect(startSecond).toBeDisabled();
  await expect(start).toBeDisabled();
  await page.waitForTimeout(100);
  expect(await calls()).toEqual(['a.mtlx']);
  await finish();
  await expect.poll(calls).toEqual(['a.mtlx', 'b.mtlx']);
  await expect(page.locator('#material-library-results canvas').first()).toHaveAttribute('width', '1');
  await finish();
  await expect(startSecond).toBeEnabled();
  await expect(page.locator('#material-library-results canvas').first()).toHaveAttribute('width', '1');
  await third.getByRole('button', { name: 'Render raster preview: C', exact: true }).click();
  await expect.poll(calls).toEqual(['a.mtlx', 'b.mtlx', 'c.mtlx']);
  await finish();
  await expect(page.locator('#material-library-results canvas').nth(2)).toBeVisible();
  await expect(page.locator('#material-library-results img')).toBeHidden();
  await page.locator('#material-library header button').click();
  await page.evaluate(() => (window as typeof window & { openLibrary: () => void }).openLibrary());
  await expect(start).toBeEnabled();
  await page.waitForTimeout(100);
  expect(await calls()).toEqual(['a.mtlx', 'b.mtlx', 'c.mtlx']);
  await start.click();
  await expect.poll(calls).toEqual(['a.mtlx', 'b.mtlx', 'c.mtlx', 'a.mtlx']);
  await page.locator('#material-library header button').click();
  await page.evaluate(() => (window as typeof window & { openLibrary: () => void }).openLibrary());
  await expect(start).toBeEnabled();
  await page.waitForTimeout(100);
  expect(await calls()).toEqual(['a.mtlx', 'b.mtlx', 'c.mtlx', 'a.mtlx']);
  await page.locator('#material-library-restore').click();
  await expect(page.locator('#material-library')).not.toHaveAttribute('open');
  expect(await page.evaluate(() => (window as typeof window & { applied: string[] }).applied)).toEqual(['']);
});

for (const mobile of [false, true]) {
test(`material library renders a 64-pixel raster thumbnail on demand (${mobile ? 'mobile' : 'desktop'})`, async ({ baseURL }) => {
  test.setTimeout(300_000);
  const browser = await chromium.launch({
    channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--force_high_performance_gpu'],
  });
  const page = await browser.newPage({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1200, height: 800 },
    isMobile: mobile, hasTouch: true,
  });
  try {
    await page.goto(`${baseURL}/?entry=./scenes/standard-shader-ball/standard-shader-ball.usda&backend=raster&res=128`);
    test.skip(!await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU indisponible.');
    await expect(page.locator('#app')).toHaveClass(/ui-ready/, { timeout: 120_000 });
    await page.locator('#view-select-toggle').click();
    const renderCanvas = await page.locator('#view').boundingBox();
    if (!renderCanvas) throw new Error('Render view missing.');
    await page.mouse.click(renderCanvas.x + renderCanvas.width / 2, renderCanvas.y + renderCanvas.height / 2);
    await expect(page.locator('#view-selection-label')).toBeVisible();
    await page.evaluate(async () => {
      const moduleUrl = performance.getEntriesByType('resource')
        .find(entry => new URL(entry.name).pathname === '/src/render/viewer.ts')?.name;
      if (!moduleUrl) throw new Error('Viewer module URL missing.');
      const { InteractiveViewer } = await import(/* @vite-ignore */ moduleUrl) as typeof import('../../src/render/viewer.ts');
      const original = InteractiveViewer.prototype.captureObjectMaterialPreview;
      const state = window as typeof window & { previewBackends: string[] };
      state.previewBackends = [];
      InteractiveViewer.prototype.captureObjectMaterialPreview = function(path, options, signal) {
        state.previewBackends.push(options.backend);
        return original.call(this, path, options, signal);
      };
    });
    await page.locator('#quick-tools').click();
    await expect(page.locator('#mobile-material-library')).toBeVisible({ timeout: 120_000 });
    await page.locator('#mobile-material-library').click();
    const first = page.locator('#material-library-results li').first();
    const label = await first.locator('button[data-material-path]').textContent();
    if (!label) throw new Error('No material available for the preview.');
    await page.locator('#material-library-search').fill(label);
    expect(await page.locator('#material-library').evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    const preview = page.locator('#material-library-results li').first().locator('.material-library-preview');
    const canvas = preview.locator('canvas');
    await expect(canvas).toHaveAttribute('width', '64');
    await expect(canvas).toHaveAttribute('height', '64');
    expect(await canvas.evaluate(element => (element as HTMLCanvasElement).getContext('2d')!.getImageData(0, 0, 1, 1).data[3])).toBe(0);
    const renderPreview = preview.getByRole('button', { name: `Render raster preview: ${label}`, exact: true });
    const imageBounds = await canvas.boundingBox();
    const buttonBounds = await renderPreview.boundingBox();
    expect(buttonBounds!.x).toBeGreaterThanOrEqual(imageBounds!.x + imageBounds!.width);
    expect(buttonBounds!.y + buttonBounds!.height / 2).toBeCloseTo(imageBounds!.y + imageBounds!.height / 2, 0);
    await renderPreview.click();
    await expect.poll(async () => {
      const error = await preview.locator('small').textContent();
      if (error?.startsWith('Preview unavailable:')) return error;
      const pixels = await canvas.evaluate(element => (element as HTMLCanvasElement).getContext('2d')!.getImageData(0, 0, 64, 64).data);
      return Object.values(pixels).some(value => value > 0) ? 'ready' : 'pending';
    }, { timeout: 180_000 }).toBe('ready');
    expect(await page.evaluate(() => (window as typeof window & { previewBackends: string[] }).previewBackends)).toEqual(['raster']);
    await page.locator('#material-library header button').click();
  } finally {
    await browser.close();
  }
});
}
