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
    await expect(page.getByRole('heading', { name: 'Rendu', exact: true })).toBeVisible();
    await page.getByText('Réglages avancés, scène et matériaux').tap();
    await expect(page.locator('#ui')).toBeVisible();
    await nav.locator('[data-panel="view"]').tap();
    await expect(page.locator('#view')).toBeVisible();
    await page.locator('#camera-panel summary').tap();
    await expect(page.locator('#camera-fov')).toBeVisible();
    await page.locator('#camera-panel summary').tap();

    const progress = page.locator('#render-progress');
    await expect(progress).toContainText('spp', { timeout: 180_000 });
    await expect.poll(async () => Number((await progress.textContent())?.match(/(\d+) spp/)?.[1] ?? 0),
      { timeout: 120_000 }).toBeGreaterThan(1);
    await page.locator('#render-pause').tap();
    await expect(progress).toContainText('en pause');
    const paused = await progress.textContent();
    await page.waitForTimeout(500);
    expect(await progress.textContent()).toBe(paused);
    await page.locator('#camera-panel summary').tap();
    await page.locator('#camera-forward').tap();
    await expect(page.locator('#render-notice')).toBeVisible();
    await page.locator('#camera-panel summary').tap();
    await page.locator('#render-pause').tap();
    await expect(progress).toContainText('en cours');
    await page.locator('#render-stop').tap();
    await expect(progress).toContainText('arrêté');
    await expect(page.locator('#render-pause')).toBeDisabled();
    page.once('dialog', dialog => dialog.accept());
    await page.locator('#render-restart').tap();
    await expect(progress).toContainText('en cours');
    await page.locator('#mobile-tasks').tap();
    const renderTask = page.locator('.task-card').filter({ hasText: 'Rendu interactif' });
    await expect(renderTask).toContainText('En cours');
    await renderTask.getByRole('button', { name: 'Pause', exact: true }).tap();
    await expect(renderTask).toContainText('En pause');
    await expect(renderTask).toContainText('conserve l’accumulation');
    await renderTask.getByRole('button', { name: 'Reprendre' }).tap();
    await expect(renderTask).toContainText('En cours');
    await renderTask.getByRole('button', { name: 'Arrêter' }).tap();
    await expect(renderTask).toContainText('Arrêté');
    page.once('dialog', dialog => dialog.accept());
    await renderTask.getByRole('button', { name: 'Relancer' }).tap();
    await expect(renderTask).toContainText('En cours');
    await page.locator('[data-tasks-close]').tap();

    const limited = await page.evaluate(async () => {
      const run = (globalThis as { __mxRunScript?: (code: string) => Promise<{ ok: boolean }> }).__mxRunScript;
      if (!run) throw new Error('Exécution de script indisponible.');
      return run('render.timeBudget = 0.1;');
    });
    expect(limited.ok).toBe(true);
    await page.locator('#mobile-tasks').tap();
    await expect(renderTask).toContainText('Terminé', { timeout: 120_000 });
    await expect(renderTask).toContainText('Image disponible dans la vue.');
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
