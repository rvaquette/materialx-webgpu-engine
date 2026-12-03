import { chromium, expect, test } from '@playwright/test';
import { tapMobileNavigation, tapRenderAction } from './mobile-navigation.ts';

test('navigation mobile unique : icônes et outils restent accessibles', async ({ baseURL }) => {
  test.setTimeout(300_000);
  const browser = await chromium.launch({
    channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--force_high_performance_gpu'],
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    await page.goto(`${baseURL}/?entry=./scenes/standard-shader-ball/standard-shader-ball.usda&backend=raster&res=128`);
    test.skip(!await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU indisponible.');
    await expect(page.locator('#app')).toHaveClass(/ui-ready/, { timeout: 120_000 });
    const nav = page.locator('#mobile-nav');
    const tools = page.locator('#mobile-tools-dialog');
    const toggle = page.locator('#mobile-nav-toggle');
    await expect(nav).toBeHidden();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(toggle.locator('svg')).toHaveCount(1);
    await expect(page.locator('#workbench .dv-tabs-and-actions-container').first()).toBeHidden();
    await toggle.tap();
    await expect(nav).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await toggle.tap();
    await expect(nav).toBeHidden();
    await toggle.tap();
    await page.keyboard.press('Escape');
    await expect(nav).toBeHidden();
    await toggle.tap();
    await expect(page.locator('#activity-bar')).toBeHidden();
    await expect(nav.locator('button')).toHaveCount(5);
    await expect(nav.locator('button svg')).toHaveCount(5);
    await expect(nav.locator('button .activity-caption')).toHaveText([
      'Scene / Project', 'Script / Graphs', 'Camera', 'Render', 'View',
    ]);
    await expect(nav.locator('[data-panel="view"]')).toHaveCSS('flex-direction', 'row');
    await expect(nav).toHaveCSS('flex-direction', 'column');
    const portraitNav = await nav.boundingBox();
    const portraitToolbar = await page.locator('#mobile-toolbar').boundingBox();
    expect(portraitToolbar!.y).toBe(0);
    expect(portraitNav!.y).toBeGreaterThanOrEqual(portraitToolbar!.y + portraitToolbar!.height);

    await tapMobileNavigation(page, '[data-panel="script"]');
    await expect(nav).toBeHidden();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    const previewButton = page.locator('#quick-view');
    await expect(previewButton.locator('svg')).toHaveCount(1);
    await expect(previewButton.locator('span')).toHaveCount(0);
    const previewButtonBounds = await previewButton.boundingBox();
    expect(previewButtonBounds!.x + previewButtonBounds!.width).toBe(390);
    await previewButton.tap();
    const previewCanvas = page.locator('#quick-preview-canvas');
    await expect(previewCanvas).toBeVisible();
    expect(await previewCanvas.boundingBox()).toMatchObject({ width: 128, height: 128 });
    await expect.poll(() => previewCanvas.evaluate(canvas => {
      const pixels = (canvas as HTMLCanvasElement).getContext('2d')!.getImageData(0, 0, 128, 128).data;
      return pixels.some((value, index) => index % 4 !== 3 && value > 0);
    }), { timeout: 60_000 }).toBe(true);
    await page.locator('#quick-preview-open').tap();
    await expect(page.locator('#view')).toBeVisible();
    await tapMobileNavigation(page, '[data-panel="script"]');
    const toolsButton = page.locator('#quick-tools');
    await expect(toolsButton.locator('svg')).toHaveCount(1);
    await expect(toolsButton.locator('span')).toHaveCount(0);
    expect((await toolsButton.boundingBox())!.x + (await toolsButton.boundingBox())!.width).toBe(previewButtonBounds!.x);
    await toolsButton.tap();
    await expect(tools).toBeVisible();
    await expect(toolsButton).toHaveAttribute('aria-expanded', 'true');
    await expect(tools.locator('button svg')).toHaveCount(3);
    await expect(tools.locator('.activity-caption')).toHaveText(['Nodes Library', 'Materials Library', 'Diagnostics']);
    await tools.locator('h2').tap();
    await expect(tools).toBeVisible();
    await page.touchscreen.tap(1, 1);
    await expect(tools).toBeHidden();
    await expect(toolsButton).toHaveAttribute('aria-expanded', 'false');
    await expect(toolsButton).toBeFocused();
    await toolsButton.tap();
    await expect(page.locator('#mobile-material-library')).toBeVisible({ timeout: 120_000 });
    await expect(tools.locator('#mobile-material-graph')).toHaveCount(0);
    await page.locator('#mobile-material-library').tap();
    await expect(page.locator('#material-library')).toBeVisible();
    await page.locator('#material-library header button').tap();
    await expect(page.locator('#script-editor-panel')).toBeVisible();
    await expect(page.locator('#mobile-material-graph')).toBeEnabled();
    await page.locator('#mobile-material-graph').tap();
    await expect(page.locator('#material-graph')).toBeVisible();

    await tapMobileNavigation(page, '[data-panel="mobile-scene"]');
    await page.locator('#mobile-project').tap();
    await expect(page.locator('#project-dialog')).toBeVisible();
    await page.locator('#close-project').tap();
    await expect(page.locator('#mobile-project')).toBeFocused();
    await toolsButton.tap();
    await page.locator('#mobile-node-reference').tap();
    await expect(page.locator('.mx-node-reference')).toBeVisible();

    await toolsButton.tap();
    const download = page.waitForEvent('download');
    await page.locator('#mobile-diagnostics').tap();
    expect((await download).suggestedFilename()).toMatch(/^materialx-diagnostics-.*\.json$/);

    await page.setViewportSize({ width: 844, height: 390 });
    await toggle.tap();
    await expect(nav).toHaveCSS('flex-direction', 'column');
    const landscapeNav = await nav.boundingBox();
    const landscapeToolbar = await page.locator('#mobile-toolbar').boundingBox();
    expect(landscapeToolbar!.x).toBe(0);
    expect(landscapeNav!.x).toBeGreaterThanOrEqual(landscapeToolbar!.x + landscapeToolbar!.width);
    await tapMobileNavigation(page, '[data-panel="camera"]');
    await expect(page.locator('#camera-fov')).toBeVisible();

    await toolsButton.tap();
    await page.setViewportSize({ width: 1200, height: 800 });
    await expect(tools).toBeVisible();
    await expect(nav).toBeHidden();
    await expect(toggle).toBeVisible();
    await expect(page.locator('#activity-bar')).toBeHidden();
    await expect(page.locator('#workbench .dv-tabs-and-actions-container').first()).toBeHidden();
    await page.touchscreen.tap(1, 1);
    await expect(tools).toBeHidden();
    await expect(page.locator('#camera-fov')).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(toggle).toBeVisible();
    await expect(nav).toBeHidden();
    await expect(page.locator('#activity-bar')).toBeHidden();
  } finally {
    await browser.close();
  }
});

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
    await expect(page.locator('#mobile-nav-toggle')).toBeVisible();
    await tapMobileNavigation(page, '[data-panel="mobile-scene"]');
    await expect(page.locator('#mobile-scene-select')).toBeVisible();
    await tapMobileNavigation(page, '[data-panel="script"]');
    await expect(page.locator('#script-editor-panel')).toBeVisible({ timeout: 60_000 });
    await tapMobileNavigation(page, '[data-panel="render"]');
    await expect(page.getByRole('heading', { name: 'Render', exact: true })).toBeVisible();
    await page.getByText('Advanced settings, scene and materials').tap();
    await expect(page.locator('#ui')).toBeVisible();
    await tapMobileNavigation(page, '[data-panel="view"]');
    await expect(page.locator('#view')).toBeVisible();
    for (const [id, label] of [['pause', 'Pause'], ['stop', 'Stop'], ['restart', 'Restart']] as const) {
      const button = page.locator(`#render-${id}`);
      await expect(button.locator('svg')).toHaveCount(1);
      await expect(button.locator('.mx-icon-caption')).toHaveText(label);
      await expect(button).toHaveCSS('flex-direction', 'column');
    }
    expect(await page.locator('#canvas-container #camera-panel').count()).toBe(0);
    await tapMobileNavigation(page, '[data-panel="camera"]');
    await expect(page.locator('#camera-fov')).toBeVisible();
    await expect(nav.locator('[data-panel="camera"]')).toHaveAttribute('aria-pressed', 'true');
    const near = page.locator('#camera-near');
    const originalNear = await near.inputValue();
    await near.fill(String(Number(await page.locator('#camera-far').inputValue()) + 1));
    await near.press('Tab');
    await expect(page.locator('#camera-status')).toContainText('Caméra invalide');
    await expect(near).toHaveValue(originalNear);
    await tapMobileNavigation(page, '[data-panel="view"]');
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
    await page.locator('#quick-view').tap();
    await expect.poll(() => page.locator('#quick-preview-canvas').evaluate(canvas => {
      const pixels = (canvas as HTMLCanvasElement).getContext('2d')!.getImageData(0, 0, 128, 128).data;
      return pixels.some((value, index) => index % 4 !== 3 && value > 0);
    }), { timeout: 60_000 }).toBe(true);
    await page.waitForTimeout(1200);
    expect(await progress.textContent()).toBe(paused);
    await page.locator('#quick-view').tap();
    await tapMobileNavigation(page, '[data-panel="camera"]');
    await page.locator('#camera-forward').tap();
    await tapMobileNavigation(page, '[data-panel="view"]');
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
    await tapRenderAction(page, 'tasks');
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
    await tapRenderAction(page, 'tasks');
    await expect(renderTask).toContainText('Finished', { timeout: 120_000 });
    await expect(renderTask).toContainText('Image available in the view.');
    await page.locator('[data-tasks-close]').tap();
    await tapMobileNavigation(page, '[data-panel="view"]');

    const switched = await page.evaluate(async () => {
      const run = (globalThis as { __mxRunScript?: (code: string) => Promise<{ ok: boolean }> }).__mxRunScript;
      if (!run) throw new Error('Exécution de script indisponible.');
      return run('render.backend = "raster"; await render();');
    });
    expect(switched.ok).toBe(true);
    await expect(progress).toContainText('raster');
    await expect(page.locator('#render-pause')).toBeDisabled();
    await tapMobileNavigation(page, '[data-panel="mobile-scene"]');
    const scene = page.locator('#mobile-scene-select');
    const [selected] = await scene.selectOption({ label: 'Pathtracer - test veach' }, { timeout: 30_000 });
    await expect(scene).toBeEnabled({ timeout: 120_000 });
    await expect(scene).toHaveValue(selected!);
    await tapMobileNavigation(page, '[data-panel="view"]');
    await expect(progress).toContainText('raster');
  } finally {
    await browser.close();
  }
});
