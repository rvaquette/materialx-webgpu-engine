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
