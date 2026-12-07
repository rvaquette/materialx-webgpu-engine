import { chromium, expect, test } from '@playwright/test';
import { openRenderView, tapMobileNavigation } from './mobile-navigation.ts';

test('réglages contextuels : préréglages modifiables et conservation entre moteurs', async ({ baseURL }) => {
  test.setTimeout(300_000);
  const browser = await chromium.launch({
    channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--force_high_performance_gpu'],
  });

  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    await page.goto(`${baseURL}/?backend=raster&res=128`);
    test.skip(!await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU indisponible.');
    await expect(page.locator('#app')).toHaveClass(/ui-ready/, { timeout: 120_000 });
    const loadingLayout = await page.evaluate(() => {
      const indicator = document.getElementById('busy-indicator')!;
      const hidden = indicator.hidden;
      indicator.hidden = false;
      const bounds = indicator.getBoundingClientRect();
      const controls = document.getElementById('render-controls')!.getBoundingClientRect();
      const result = {
        bottom: bounds.bottom, top: bounds.top, height: bounds.height,
        fontSize: Number.parseFloat(getComputedStyle(indicator).fontSize),
        viewportHeight: innerHeight, controlsBottom: controls.bottom,
        global: indicator.parentElement === document.body,
      };
      indicator.hidden = hidden;
      return result;
    });
    expect(loadingLayout.global).toBe(true);
    expect(loadingLayout.bottom).toBeCloseTo(loadingLayout.viewportHeight, 0);
    expect(loadingLayout.top).toBeGreaterThanOrEqual(loadingLayout.controlsBottom);
    expect(loadingLayout.height).toBeLessThanOrEqual(26);
    expect(loadingLayout.fontSize).toBeLessThanOrEqual(12);
    await expect(page.locator('#busy-indicator')).toHaveAttribute('hidden', '', { timeout: 120_000 });
    await tapMobileNavigation(page, '[data-panel="render"]');
    const backend = page.locator('#render-backend');
    const preset = page.locator('#render-preset');
    const resolution = page.locator('#render-resolution');
    const quality = page.locator('#render-quality');
    const depth = page.locator('#render-depth');
    await expect(backend).toBeEnabled({ timeout: 120_000 });
    await expect(quality).toBeVisible();
    await expect(depth).toBeHidden();
    await preset.selectOption({ label: 'Draft' });
    await expect(resolution.locator('option:checked')).toHaveText('256 × 256', { timeout: 120_000 });
    await expect(preset.locator('option:checked')).toHaveText('Draft');
    await resolution.selectOption({ label: '128 × 128' });
    await expect(preset.locator('option:checked')).toHaveText('Custom', { timeout: 120_000 });
    await expect(quality).toBeEnabled({ timeout: 120_000 });
    await quality.selectOption({ label: 'Reference' });
    await expect(quality.locator('option:checked')).toHaveText('Reference', { timeout: 120_000 });
    await expect(backend).toBeEnabled({ timeout: 120_000 });
    await backend.selectOption({ label: 'Path tracing' });
    await expect(depth).toBeVisible({ timeout: 120_000 });
    await expect(quality).toBeHidden();
    await expect(depth).toBeEnabled({ timeout: 120_000 });
    await depth.selectOption({ label: '8 bounces' });
    await expect(depth.locator('option:checked')).toHaveText('8 bounces');
    await expect(backend).toBeEnabled({ timeout: 120_000 });
    await backend.selectOption({ label: 'Raster' });
    await expect(quality).toBeVisible({ timeout: 120_000 });
    await expect(quality.locator('option:checked')).toHaveText('Reference');
    await expect(backend).toBeEnabled({ timeout: 120_000 });
    await backend.selectOption({ label: 'Disney' });
    await expect(depth.locator('option:checked')).toHaveText('8 bounces', { timeout: 120_000 });
    await expect(page.locator('#render-compatibility')).toContainText('neural denoising');
    await page.getByText('Advanced settings', { exact: true }).tap();
    await expect(page.getByText('Turntable / capture')).toBeVisible();
  } finally {
    await browser.close();
  }
});

for (const mobile of [false, true]) {
  test(`rendu distant : paramètres dans Settings (${mobile ? 'mobile' : 'ordinateur'})`, async ({ baseURL }) => {
    test.setTimeout(180_000);
    const browser = await chromium.launch({
      channel: 'chrome',
      args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--force_high_performance_gpu'],
    });
    const page = await browser.newPage({
      viewport: mobile ? { width: 390, height: 844 } : { width: 1200, height: 800 },
      isMobile: mobile, hasTouch: true,
    });
    await page.addInitScript(() => {
      const nativeFetch = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input), location.href);
        if (url.href !== 'http://localhost:8787/jobs') return nativeFetch(input, init);
        Object.assign(window, {
          remoteSettingsRequest: { url: url.href, authorization: new Headers(init?.headers).get('Authorization') },
        });
        return new Response('event: job\ndata: {"id":"settings-test"}\n\nevent: done\ndata: {"ok":true}\n\n', {
          headers: { 'Content-Type': 'text/event-stream' },
        });
      };
    });
    try {
      await page.goto(`${baseURL}/?backend=raster&res=128`);
      test.skip(!await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU indisponible.');
      await expect(page.locator('#app')).toHaveClass(/ui-ready/, { timeout: 120_000 });
      await expect(page.locator('#mobile-nav, #mobile-nav-toggle')).toHaveCount(0);
      const sceneProject = page.getByRole('button', { name: 'Scene and project', exact: true });
      await expect(sceneProject.locator('svg')).toHaveCount(1);
      await expect(sceneProject.locator('span')).toHaveCount(0);
      await sceneProject.click();
      await expect(page.locator('#mobile-scene')).toBeVisible();
      await expect(sceneProject).toHaveAttribute('aria-pressed', 'true');
      await openRenderView(page);
      await page.locator('#view-settings-button').click();
      const settings = page.locator('#view-render-settings');
      await expect(settings.getByRole('tab')).toHaveText(['Render', 'Camera', 'Remote']);
      await expect(settings.getByRole('tab', { name: 'Render', exact: true })).toHaveAttribute('aria-selected', 'true');
      await expect(settings.getByLabel('Render server URL')).toBeHidden();
      await settings.getByRole('tab', { name: 'Render', exact: true }).focus();
      await page.keyboard.press('ArrowRight');
      await expect(settings.getByRole('tab', { name: 'Camera', exact: true })).toBeFocused();
      const camera = settings.getByRole('group', { name: 'Camera and views' });
      await expect(camera).toBeVisible();
      const fov = camera.getByLabel('Vertical field of view in degrees');
      await fov.fill('50');
      await fov.press('Tab');
      await expect.poll(async () => Number(await fov.inputValue())).toBe(50);
      const near = camera.getByLabel('Near clipping plane');
      const originalNear = await near.inputValue();
      await near.fill(String(Number(await camera.getByLabel('Far clipping plane').inputValue()) + 1));
      await near.press('Tab');
      await expect(settings.locator('#camera-status')).toContainText('Caméra invalide');
      await expect(near).toHaveValue(originalNear);
      await page.keyboard.press('Escape');
      await page.locator('#view-settings-button').click();
      await expect.poll(async () => Number(await fov.inputValue())).toBe(50);
      await settings.getByRole('tab', { name: 'Remote', exact: true }).click();
      await expect(camera).toBeHidden();
      await expect(settings.getByLabel('Render server URL')).toBeVisible();
      await settings.getByLabel('Render server URL').fill('http://localhost:8787/');
      await settings.getByLabel('Render server token').fill('test-remote-settings-token');
      await expect(settings.getByLabel('Render server token')).toHaveAttribute('type', 'password');
      await settings.getByTestId('script-grid-mode').check();
      await expect(settings.getByTestId('script-grid-workers')).toBeVisible();
      await settings.getByTestId('script-grid-mode').uncheck();
      await page.keyboard.press('Escape');
      await expect(page.locator('#view')).toBeVisible();
      await page.reload();
      await expect(page.locator('#app')).toHaveClass(/ui-ready/, { timeout: 120_000 });
      await openRenderView(page);
      await page.locator('#view-settings-button').click();
      await settings.locator('#view-render-remote').click();
      const remote = page.locator('#script-remote-panel');
      await expect(remote.getByTestId('script-remote-url')).toHaveCount(0);
      await remote.getByTestId('script-remote-settings').click();
      await expect(settings.getByRole('tab', { name: 'Remote', exact: true })).toHaveAttribute('aria-selected', 'true');
      await expect(settings.getByLabel('Render server URL')).toHaveValue('http://localhost:8787/');
      await expect(settings.getByLabel('Render server token')).toHaveValue('test-remote-settings-token');
      await page.keyboard.press('Escape');
      await remote.getByTestId('script-remote-run').click();
      await expect.poll(() => page.evaluate(() => Reflect.get(window, 'remoteSettingsRequest'))).toEqual({
        url: 'http://localhost:8787/jobs', authorization: 'Bearer test-remote-settings-token',
      });
      await expect(remote.locator('[data-shared-status]')).toContainText('Rendu distant terminé.');
    } finally {
      await browser.close();
    }
  });

  test(`vue : réglages et taille réelle (${mobile ? 'mobile' : 'ordinateur'})`, async ({ baseURL }) => {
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
      await page.goto(`${baseURL}/?backend=raster&res=128`);
      test.skip(!await page.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU indisponible.');
      await expect(page.locator('#app')).toHaveClass(/ui-ready/, { timeout: 120_000 });
      await expect(page.locator('#busy-indicator')).toHaveAttribute('hidden', '', { timeout: 120_000 });
      await openRenderView(page);
      const view = page.locator('#view');
      const settings = page.locator('#view-render-settings');
      const settingsButton = page.locator('#view-settings-button');
      const toggle = page.locator('#view-size-toggle');
      await expect(view).toBeVisible();
      await settingsButton.click();
      await expect(settings).toBeVisible();
      await expect(settings.locator('#view-render-backend option:checked')).toHaveText('Raster');
      await settings.locator('#view-render-resolution').selectOption({ label: '1024 × 768' });
      await expect.poll(() => view.evaluate((canvas: HTMLCanvasElement) => [canvas.width, canvas.height]), { timeout: 120_000 })
        .toEqual([1024, 768]);
      await settings.getByText('Advanced settings', { exact: true }).click();
      await expect(settings.getByText('Turntable / capture')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(settings).toBeHidden();
      await expect(settingsButton).toBeFocused();
      await expect(view).toBeVisible();
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-pressed', 'true');
      await expect.poll(() => view.evaluate(element => {
        const rect = element.getBoundingClientRect();
        return [rect.width, rect.height];
      })).toEqual([1024, 768]);
      const surface = page.locator('#view-surface');
      expect(await surface.evaluate(element => element.scrollWidth)).toBeGreaterThanOrEqual(1024);
      if (mobile) {
        expect(await surface.evaluate(element => { element.scrollLeft = 100; return element.scrollLeft; })).toBe(100);
        await expect(view).toHaveCSS('touch-action', 'pan-x pan-y');
      }
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-pressed', 'false');
      await expect(view).toHaveCSS('object-fit', 'contain');
      await tapMobileNavigation(page, '[data-panel="render"]');
      await expect(page.locator('#render-resolution option:checked')).toHaveText('1024 × 768');
      await page.locator('#render-resolution').selectOption({ label: '128 × 128' });
      await openRenderView(page);
      await settingsButton.click();
      await expect(settings.locator('#view-render-resolution option:checked')).toHaveText('128 × 128', { timeout: 120_000 });
      await expect(settings.locator('#view-render-backend')).toBeEnabled({ timeout: 120_000 });
      await settings.locator('#view-render-backend').selectOption({ label: 'Path tracing' });
      await expect(settings.locator('#view-render-depth')).toBeVisible({ timeout: 120_000 });
      await page.mouse.click(1, 1);
      await expect(settings).toBeHidden();
      await tapMobileNavigation(page, '[data-panel="render"]');
      await expect(page.locator('#render-backend option:checked')).toHaveText('Path tracing', { timeout: 120_000 });
      await page.getByText('Advanced settings', { exact: true }).click();
      await expect(page.getByText('Turntable / capture')).toBeVisible();
    } finally {
      await browser.close();
    }
  });
}
