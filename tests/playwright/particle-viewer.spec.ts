import { chromium, expect, test, type Locator, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';

type Screenshot = Awaited<ReturnType<Locator['screenshot']>>;

async function difference(page: Page, a: Screenshot, b: Screenshot): Promise<number> {
  return page.evaluate(async images => {
    const read = async (data: string) => {
      const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
      const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
      context.drawImage(bitmap, 0, 0);
      return context.getImageData(0, 0, bitmap.width, bitmap.height).data;
    };
    const first = await read(images[0]), second = await read(images[1]);
    let sum = 0;
    for (let i = 0; i < first.length; i++) sum += Math.abs(first[i]! - second[i]!);
    return sum / first.length;
  }, [a.toString('base64'), b.toString('base64')]);
}

test('particle path-traced shutter samples change the captured image', async ({ baseURL }) => {
  test.setTimeout(360_000);
  const browser = await chromium.launch({
    channel: 'chrome', headless: true,
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--force_high_performance_gpu'],
  });
  const page = await browser.newPage({ acceptDownloads: true });
  const downloads: import('@playwright/test').Download[] = [];
  page.on('download', download => downloads.push(download));
  try {
    await page.goto(baseURL!);
    await page.waitForFunction(() => typeof (globalThis as { __mxRunScript?: unknown }).__mxRunScript === 'function', null, { timeout: 120_000 });
    const result = await page.evaluate(async () => {
      const execute = (globalThis as unknown as { __mxRunScript(code: string): Promise<{ ok: boolean; message?: string }> }).__mxRunScript;
      return execute(`
        light = new StandardSurface(); light.base = 0; light.specular = 0;
        light.emission = 2; light.emission_color = [1, 0.4, 0.1];
        drop = new Sphere({ radius: 1, resolution: 6, material: light });
        system = new ParticleSystem({ prototype: drop, count: 8, rate: 4, size: 0.25, duration: 24 });
        system.origin = [-1, 0, 0]; system.velocity = [2, 0, 0]; system.gravity = [0, 0, 0];
        render.resolution = 128; render.backend = "pathtracing"; render.depth = 2;
        setCamera({ eye: [0, 0, 6], target: [0, 0, 0], fov: 40 });
        await render(1); await setTime(12);
        await capture("particle-still.png", { samples: 16 });
        await capture("particle-blur.png", { samples: 16, shutter: [6, 18], steps: 4 });
      `);
    });
    expect(result.message).toBeUndefined();
    expect(result.ok).toBe(true);
    await expect.poll(() => downloads.length, { timeout: 30_000 }).toBe(2);
    const still = downloads.find(download => download.suggestedFilename() === 'particle-still.png')!;
    const blur = downloads.find(download => download.suggestedFilename() === 'particle-blur.png')!;
    const [stillPath, blurPath] = await Promise.all([still.path(), blur.path()]);
    expect(stillPath).not.toBeNull();
    expect(blurPath).not.toBeNull();
    expect(await difference(page, await readFile(stillPath!), await readFile(blurPath!))).toBeGreaterThan(0.1);
    const times = await page.evaluate(() => performance.getEntriesByName('particles:compute')
      .map(entry => (entry as PerformanceMeasure).detail.time as number));
    expect(new Set(times.filter(time => time > 6 && time < 18)).size).toBeGreaterThanOrEqual(4);
  } finally {
    await browser.close();
  }
});

for (const backend of ['raster', 'pathtracing'] as const) {
  test(`particles animate in the ${backend} viewer`, async ({ baseURL }) => {
    test.setTimeout(360_000);
    const browser = await chromium.launch({
      channel: 'chrome', headless: true,
      args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--force_high_performance_gpu'],
    });
    const page = await browser.newPage();
    try {
      await page.goto(baseURL!);
      await page.waitForFunction(() => typeof (globalThis as { __mxRunScript?: unknown }).__mxRunScript === 'function', null, { timeout: 120_000 });
      const run = (script: string) => page.evaluate(async text => {
        const execute = (globalThis as unknown as { __mxRunScript(code: string): Promise<{ ok: boolean; message?: string }> }).__mxRunScript;
        return execute(text);
      }, script);
      const initial = await run(`
        surface = new StandardSurface(); surface.base = 0; surface.specular = 0;
        surface.emission = 1; surface.emission_color = [1, 0.4, 0.1];
        drop = new Sphere({ radius: 1, resolution: 8, material: surface });
        system = new ParticleSystem({ prototype: drop, count: 8, rate: 4, size: 0.3, duration: 24 });
        system.origin = [-1, 0, 0]; system.velocity = [2, 0, 0]; system.gravity = [0, 0, 0];
        render.resolution = 128; render.backend = "${backend}"; render.depth = 2;
        setCamera({ eye: [0, 0, 6], target: [0, 0, 0], fov: 40 });
        await render(1); await setTime(3); await render(4);
      `);
      expect(initial.message).toBeUndefined();
      expect(initial.ok).toBe(true);
      const firstUpdates = await page.evaluate(() => performance.getEntriesByName('particles:compute').length);
      expect(firstUpdates).toBeGreaterThan(0);
      await expect(page.locator('#view-timeline-time')).toHaveAttribute('max', '24');
      await page.waitForTimeout(1000);
      const before = await page.locator('#view').screenshot();
      const next = await run('await setTime(21); await render(4);');
      expect(next.message).toBeUndefined();
      expect(next.ok).toBe(true);
      expect(await page.evaluate(() => performance.getEntriesByName('particles:compute').length)).toBeGreaterThan(firstUpdates);
      await page.waitForTimeout(1000);
      const after = await page.locator('#view').screenshot();
      expect(await difference(page, before, after)).toBeGreaterThan(0.1);
    } finally {
      await browser.close();
    }
  });
}
