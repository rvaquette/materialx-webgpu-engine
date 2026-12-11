import { chromium, expect, test } from '@playwright/test';
import { openRenderView, tapMobileNavigation } from './mobile-navigation.ts';

test('camera keyframes animate the exported video', async ({ baseURL }) => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage();
  try {
    await page.route('**/__p26_camera_video_test__', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
    await page.goto(new URL('/__p26_camera_video_test__', baseURL).href);
    const result = await page.evaluate(async () => {
      const video = document.createElement('video');
      video.preload = 'auto';
      video.src = '/docs/images/p26/p26-camera-motion.mp4';
      await new Promise<void>((resolve, reject) => {
        video.onloadeddata = () => resolve();
        video.onerror = () => reject(new Error(`camera video error ${video.error?.code}`));
      });
      const canvas = new OffscreenCanvas(video.videoWidth, video.videoHeight);
      const context = canvas.getContext('2d')!;
      const frames: Uint8ClampedArray[] = [];
      for (const fraction of [0.1, 0.9]) {
        await new Promise<void>((resolve, reject) => {
          video.onseeked = () => resolve();
          video.onerror = () => reject(new Error(`camera video seek error ${video.error?.code}`));
          video.currentTime = video.duration * fraction;
        });
        context.drawImage(video, 0, 0);
        frames.push(context.getImageData(0, 0, canvas.width, canvas.height).data);
      }
      let difference = 0;
      for (let i = 0; i < frames[0]!.length; i++) difference += Math.abs(frames[0]![i]! - frames[1]![i]!);
      return { duration: video.duration, width: video.videoWidth, height: video.videoHeight, difference: difference / frames[0]!.length };
    });
    expect(result.duration).toBeGreaterThan(0);
    expect(result.width).toBeGreaterThan(0);
    expect(result.height).toBeGreaterThan(0);
    expect(result.difference).toBeGreaterThan(0.05);
  } finally {
    await browser.close();
  }
});

test('camera inspector edits projection and rejects invalid clipping planes', async ({ baseURL }) => {
  const browser = await chromium.launch({
    channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--force_high_performance_gpu'],
  });

  const page = await browser.newPage();
  try {
    await page.goto(new URL('/?entry=./scenes/standard-shader-ball/standard-shader-ball.usda', baseURL).href);
    await expect(page.locator('#app')).toHaveClass(/ui-ready/, { timeout: 120_000 });
    await tapMobileNavigation(page, '[data-panel="mobile-scene"]');
    await page.locator('#mobile-object-select').selectOption({ index: 1 });
    await openRenderView(page);
    await page.locator('#view-settings-button').click();
    await page.locator('#view-render-settings').getByRole('tab', { name: 'Camera', exact: true }).click();
    const projection = page.locator('#camera-projection');
    const focus = page.locator('#camera-focus-object');
    const targetX = page.locator('#camera-target-x');
    const near = page.locator('#camera-near');
    const far = page.locator('#camera-far');
    const aperture = page.locator('#camera-aperture');
    const focusDistance = page.locator('#camera-focus-distance');
    await expect(projection).toBeEnabled({ timeout: 60_000 });
    await expect(focus).toBeEnabled();

    await projection.selectOption('orthographic');
    await expect(projection).toHaveValue('orthographic');
    await page.keyboard.press('Escape');
    await expect(projection).toBeHidden();
    await page.locator('#view-settings-button').click();
    await expect(projection).toHaveValue('orthographic');
    await focus.click();
    await targetX.fill('0.25');
    await targetX.press('Tab');
    await expect(targetX).toHaveValue('0.25');
    const originalNear = await near.inputValue();
    const originalFar = Number(await far.inputValue());
    await near.fill(String(originalFar + 1));
    await near.press('Tab');
    await expect(page.locator('#camera-status')).toContainText('Caméra invalide');
    await expect(near).toHaveValue(originalNear);

    const switchBackend = await page.evaluate(async () => {
      const run = (window as typeof window & {
        __mxRunScript: (code: string) => Promise<{ ok: boolean; message?: string }>;
      }).__mxRunScript;
      return run('render.backend = "pathtracing";');
    });
    expect(switchBackend.ok, switchBackend.message).toBe(true);
    await expect(aperture).toBeEnabled();
    await aperture.fill('0.05');
    await aperture.press('Tab');
    await focusDistance.fill('3');
    await focusDistance.press('Tab');
    await expect(aperture).toHaveValue('0.05');
    await expect(focusDistance).toHaveValue('3');

    const result = await page.evaluate(async () => {
      const run = (window as typeof window & {
        __mxRunScript: (code: string) => Promise<{ ok: boolean; message?: string }>;
      }).__mxRunScript;
      return run('await addCameraKeyframe(0);');
    });
    expect(result.ok, result.message).toBe(true);
    const timeline = page.locator('#camera-time');
    const removeKey = page.locator('#camera-remove-keyframe');
    await expect(timeline).toBeVisible();
    await expect(removeKey).toBeEnabled();
    await removeKey.click();
    await expect(timeline).toBeHidden();
  } finally {
    await browser.close();
  }
});

test('View saves a camera per scripted scene and restores it on replay and reload', async ({ baseURL }) => {
  test.setTimeout(240_000);
  const browser = await chromium.launch({
    channel: 'chrome', headless: true,
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--force_high_performance_gpu'],
  });
  const page = await browser.newPage({ hasTouch: true });
  const run = (code: string) => page.evaluate(async script => {
    const execute = (window as typeof window & {
      __mxRunScript: (code: string) => Promise<{ ok: boolean; message?: string }>;
    }).__mxRunScript;
    return execute(script);
  }, code);
  const sceneA = 'a = new Sphere(); await render(1);';
  const sceneB = 'b = new Sphere(); await render(1);';
  try {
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
  } finally {
    await browser.close();
  }
});
