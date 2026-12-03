import { chromium, expect, test } from '@playwright/test';

test('atelier mobile : navigation et commandes du rendu interactif', async ({ baseURL }) => {
  test.setTimeout(300_000);
  const browser = await chromium.launch({
    channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--force_high_performance_gpu'],
  });

  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    await page.goto(`${baseURL}/?backend=pathtracing&res=128`);
    test.skip(!await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU indisponible.');
    await expect(page.locator('#app')).toHaveClass(/ui-ready/, { timeout: 120_000 });
    const nav = page.locator('#mobile-nav');
    await expect(nav).toBeVisible();
    await nav.locator('[data-panel="mobile-scene"]').tap();
    await expect(page.locator('#mobile-scene-select')).toBeVisible();
    await nav.locator('[data-panel="script"]').tap();
    await expect(page.locator('#script-editor-panel')).toBeVisible({ timeout: 60_000 });
    await nav.locator('[data-panel="render"]').tap();
    await expect(page.getByRole('heading', { name: 'Render', exact: true })).toBeVisible();
    await page.getByText('Advanced settings, scene and materials').tap();
    await expect(page.locator('#ui')).toBeVisible();
    await nav.locator('[data-panel="view"]').tap();
    await expect(page.locator('#view')).toBeVisible();
    for (const [id, label] of [['pause', 'Pause'], ['stop', 'Stop'], ['restart', 'Restart']] as const) {
      const button = page.locator(`#render-${id}`);
      await expect(button.locator('svg')).toHaveCount(1);
      await expect(button.locator('.mx-icon-caption')).toHaveText(label);
      await expect(button).toHaveCSS('flex-direction', 'column');
    }
    expect(await page.locator('#canvas-container #camera-panel').count()).toBe(0);
    await nav.locator('[data-panel="camera"]').tap();
    await expect(page.locator('#camera-fov')).toBeVisible();
    await expect(nav.locator('[data-panel="camera"]')).toHaveAttribute('aria-pressed', 'true');
    const near = page.locator('#camera-near');
    const originalNear = await near.inputValue();
    await near.fill(String(Number(await page.locator('#camera-far').inputValue()) + 1));
    await near.press('Tab');
    await expect(page.locator('#camera-status')).toContainText('Caméra invalide');
    await expect(near).toHaveValue(originalNear);
    await nav.locator('[data-panel="view"]').tap();
    await expect(page.locator('#status')).toContainText('Caméra invalide');

    const progress = page.locator('#render-progress');
    await expect(progress).toContainText('spp', { timeout: 180_000 });
    await expect.poll(async () => Number((await progress.textContent())?.match(/(\d+) spp/)?.[1] ?? 0),
      { timeout: 120_000 }).toBeGreaterThan(1);
    await page.locator('#render-pause').tap();
    await expect(progress).toContainText('paused');
    await expect(page.locator('#render-pause .mx-icon-caption')).toHaveText('Resume');
    const paused = await progress.textContent();
    await page.waitForTimeout(500);
    expect(await progress.textContent()).toBe(paused);
    await nav.locator('[data-panel="camera"]').tap();
    await page.locator('#camera-forward').tap();
    await nav.locator('[data-panel="view"]').tap();
    await expect(page.locator('#render-notice')).toBeVisible();
    await page.locator('#render-pause').tap();
    await expect(progress).toContainText('running');
    await expect(page.locator('#render-pause .mx-icon-caption')).toHaveText('Pause');
    await page.locator('#render-stop').tap();
    await expect(progress).toContainText('stopped');
    await expect(page.locator('#render-pause')).toBeDisabled();
    page.once('dialog', dialog => dialog.accept());
    await page.locator('#render-restart').tap();
    await expect(progress).toContainText('running');
    await page.locator('#mobile-tasks').tap();
    const renderTask = page.locator('.task-card').filter({ hasText: 'Interactive render' });
    await expect(renderTask).toContainText('Running');
    await renderTask.getByRole('button', { name: 'Pause', exact: true }).tap();
    await expect(renderTask).toContainText('Paused');
    await expect(renderTask).toContainText('preserves accumulation');
    await renderTask.getByRole('button', { name: 'Resume' }).tap();
    await expect(renderTask).toContainText('Running');
    await renderTask.getByRole('button', { name: 'Stop' }).tap();
    await expect(renderTask).toContainText('Stopped');
    page.once('dialog', dialog => dialog.accept());
    await renderTask.getByRole('button', { name: 'Restart' }).tap();
    await expect(renderTask).toContainText('Running');
    await page.locator('[data-tasks-close]').tap();

    const limited = await page.evaluate(async () => {
      const run = (globalThis as { __mxRunScript?: (code: string) => Promise<{ ok: boolean }> }).__mxRunScript;
      if (!run) throw new Error('Exécution de script indisponible.');
      return run('render.timeBudget = 0.1;');
    });
    expect(limited.ok).toBe(true);
    await page.locator('#mobile-tasks').tap();
    await expect(renderTask).toContainText('Finished', { timeout: 120_000 });
    await expect(renderTask).toContainText('Image available in the view.');
    await page.locator('[data-tasks-close]').tap();

    const switched = await page.evaluate(async () => {
      const run = (globalThis as { __mxRunScript?: (code: string) => Promise<{ ok: boolean }> }).__mxRunScript;
      if (!run) throw new Error('Exécution de script indisponible.');
      return run('render.backend = "raster"; await render();');
    });
    expect(switched.ok).toBe(true);
    await expect(progress).toContainText('raster');
    await expect(page.locator('#render-pause')).toBeDisabled();
    await nav.locator('[data-panel="mobile-scene"]').tap();
    const scene = page.locator('#mobile-scene-select');
    const [selected] = await scene.selectOption({ label: 'Pathtracer - test veach' }, { timeout: 30_000 });
    await expect(scene).toBeEnabled({ timeout: 120_000 });
    await expect(scene).toHaveValue(selected!);
    await nav.locator('[data-panel="view"]').tap();
    await expect(progress).toContainText('raster');
  } finally {
    await browser.close();
  }
});
