import { chromium, expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';

test('material thumbnails start only on request and can be paused, resumed and stopped', async ({ page }) => {
  const html = readFileSync('index.html', 'utf8');
  const dialog = html.match(/<dialog id="material-library"[\s\S]*?<\/dialog>/)?.[0];
  if (!dialog) throw new Error('Material library dialog missing.');
  await page.route('**/__material_library_test__', route => route.fulfill({
    contentType: 'text/html', body: `<!doctype html>${dialog}`,
  }));
  await page.goto('/__material_library_test__');
  await page.evaluate(async () => {
    Reflect.deleteProperty(window, 'IntersectionObserver');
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
  const start = page.locator('#material-library-preview-start');
  const pause = page.locator('#material-library-preview-pause');
  const stop = page.locator('#material-library-preview-stop');
  await expect(page.locator('#material-library-preview-controls button svg')).toHaveCount(3);
  await expect(pause).toBeDisabled();
  await expect(stop).toBeDisabled();
  await page.waitForTimeout(100);
  expect(await calls()).toEqual([]);
  await start.click();
  await expect.poll(calls).toEqual(['a.mtlx']);
  await pause.click();
  await expect(page.locator('#material-library-preview-state')).toHaveText('Previews paused.');
  await page.waitForTimeout(100);
  expect(await calls()).toEqual(['a.mtlx']);
  await start.click();
  await expect.poll(calls).toEqual(['a.mtlx', 'a.mtlx']);
  await finish();
  await expect.poll(calls).toEqual(['a.mtlx', 'a.mtlx', 'b.mtlx']);
  await stop.click();
  await expect(page.locator('#material-library-preview-state')).toHaveText('Previews stopped.');
  await start.click();
  await expect.poll(calls).toEqual(['a.mtlx', 'a.mtlx', 'b.mtlx', 'b.mtlx']);
  await finish();
  await expect.poll(() => page.locator('#material-library-results canvas').nth(1).getAttribute('width')).toBe('1');
  await stop.click();
  await start.click();
  await page.waitForTimeout(100);
  expect(await calls()).toEqual(['a.mtlx', 'a.mtlx', 'b.mtlx', 'b.mtlx']);
  await page.locator('#material-library header button').click();
  await page.evaluate(() => (window as typeof window & { openLibrary: () => void }).openLibrary());
  await expect(start).toBeEnabled();
  await page.waitForTimeout(100);
  expect(await calls()).toEqual(['a.mtlx', 'a.mtlx', 'b.mtlx', 'b.mtlx']);
  await start.click();
  await expect.poll(calls).toEqual(['a.mtlx', 'a.mtlx', 'b.mtlx', 'b.mtlx', 'a.mtlx']);
  await page.locator('#material-library header button').click();
  await page.evaluate(() => (window as typeof window & { openLibrary: () => void }).openLibrary());
  await expect(start).toBeEnabled();
  await page.waitForTimeout(100);
  expect(await calls()).toEqual(['a.mtlx', 'a.mtlx', 'b.mtlx', 'b.mtlx', 'a.mtlx']);
  await page.locator('#material-library-restore').click();
  await expect(page.locator('#material-library')).not.toHaveAttribute('open');
  expect(await page.evaluate(() => (window as typeof window & { applied: string[] }).applied)).toEqual(['']);
});

test('material library renders a 64-pixel path-traced thumbnail on demand', async ({ baseURL }) => {
  test.setTimeout(300_000);
  const browser = await chromium.launch({
    channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--force_high_performance_gpu'],
  });
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  try {
    await page.goto(`${baseURL}/?entry=./scenes/standard-shader-ball/standard-shader-ball.usda&backend=raster&res=128`);
    test.skip(!await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU indisponible.');
    await expect(page.locator('#app')).toHaveClass(/ui-ready/, { timeout: 120_000 });
    await page.locator('#mobile-nav-toggle').click();
    await page.locator('#mobile-nav [data-panel="mobile-scene"]').click();
    await page.locator('#quick-tools').click();
    await expect(page.locator('#mobile-material-library')).toBeVisible({ timeout: 120_000 });
    await page.locator('#mobile-material-library').click();
    const first = page.locator('#material-library-results li').first();
    const label = await first.locator('button[data-material-path]').textContent();
    if (!label) throw new Error('No material available for the preview.');
    await page.locator('#material-library-search').fill(label);
    const preview = page.locator('#material-library-results li').first().locator('.material-library-preview');
    const canvas = preview.locator('canvas');
    await expect(canvas).toHaveAttribute('width', '64');
    await expect(canvas).toHaveAttribute('height', '64');
    expect(await canvas.evaluate(element => (element as HTMLCanvasElement).getContext('2d')!.getImageData(0, 0, 1, 1).data[3])).toBe(0);
    await page.locator('#material-library-preview-start').click();
    await expect.poll(async () => {
      const error = await preview.locator('small').textContent();
      if (error?.startsWith('Preview unavailable:')) return error;
      const pixels = await canvas.evaluate(element => (element as HTMLCanvasElement).getContext('2d')!.getImageData(0, 0, 64, 64).data);
      return Object.values(pixels).some(value => value > 0) ? 'ready' : 'pending';
    }, { timeout: 180_000 }).toBe('ready');
    await page.locator('#material-library header button').click();
  } finally {
    await browser.close();
  }
});
