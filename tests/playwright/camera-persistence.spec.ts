import { expect, test } from '@playwright/test';
import { openRenderView } from './mobile-navigation.ts';

test.use({
  channel: 'chrome', hasTouch: true,
  launchOptions: { args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--force_high_performance_gpu'] },
});

test('View saves and loads a camera per scene and restores it on replay and reload', async ({ page, baseURL }) => {
  test.setTimeout(240_000);
  const run = (code: string) => page.evaluate(async script => {
    const execute = (window as typeof window & {
      __mxRunScript: (code: string) => Promise<{ ok: boolean; message?: string }>;
    }).__mxRunScript;
    return execute(script);
  }, code);
  const sceneA = 'a = new Sphere(); await render(1);';
  const sceneB = 'b = new Sphere(); await render(1);';
  await page.goto(`${baseURL}/?backend=raster&res=128`);
  test.skip(!await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU unavailable.');
  await expect(page.locator('#app')).toHaveClass(/ui-ready/, { timeout: 120_000 });
  expect((await run(sceneA)).ok).toBe(true);
  expect((await run('await setCamera({ eye: [1, 0, 5], target: [0.25, 0, 0] });')).ok).toBe(true);
  await openRenderView(page);
  await page.locator('#view-save-camera').click();
  await expect(page.locator('#view-camera-status')).toHaveText('Cadrage enregistré.');

  expect((await run('await setCamera({ eye: [2, 0, 5], target: [0.75, 0, 0] });')).ok).toBe(true);
  await page.locator('#view-load-camera').click();
  await expect(page.locator('#view-camera-status')).toHaveText('Cadrage restauré.');
  await expect(page.locator('#camera-target-x')).toHaveValue('0.25');
  expect((await run('await setCamera({ eye: [2, 0, 5], target: [0.75, 0, 0] });')).ok).toBe(true);
  expect((await run(sceneB)).ok).toBe(true);
  await expect(page.locator('#camera-target-x')).toHaveValue('0.75');
  expect((await run(sceneA)).ok).toBe(true);
  await expect(page.locator('#camera-target-x')).toHaveValue('0.25');

  await page.reload();
  await expect(page.locator('#app')).toHaveClass(/ui-ready/, { timeout: 120_000 });
  expect((await run(sceneA)).ok).toBe(true);
  await expect(page.locator('#camera-target-x')).toHaveValue('0.25');
  expect((await run('await setCamera({ eye: [2, 0, 5], target: [0.75, 0, 0] });')).ok).toBe(true);
  await expect(page.locator('#camera-target-x')).toHaveValue('0.75');
});
