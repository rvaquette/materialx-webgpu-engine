import { chromium, expect, test } from '@playwright/test';
import { tapMobileNavigation } from './mobile-navigation.ts';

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
    await preset.selectOption('draft');
    await expect(resolution).toHaveValue('256', { timeout: 120_000 });
    await expect(preset).toHaveValue('draft');
    await resolution.selectOption('128');
    await expect(preset).toHaveValue('', { timeout: 120_000 });
    await expect(quality).toBeEnabled({ timeout: 120_000 });
    await quality.selectOption('reference');
    await expect(quality).toHaveValue('reference', { timeout: 120_000 });
    await expect(backend).toBeEnabled({ timeout: 120_000 });
    await backend.selectOption('pathtracing');
    await expect(depth).toBeVisible({ timeout: 120_000 });
    await expect(quality).toBeHidden();
    await expect(depth).toBeEnabled({ timeout: 120_000 });
    await depth.selectOption('8');
    await expect(depth).toHaveValue('8');
    await expect(backend).toBeEnabled({ timeout: 120_000 });
    await backend.selectOption('raster');
    await expect(quality).toBeVisible({ timeout: 120_000 });
    await expect(quality).toHaveValue('reference');
    await expect(backend).toBeEnabled({ timeout: 120_000 });
    await backend.selectOption('disney');
    await expect(depth).toHaveValue('8', { timeout: 120_000 });
    await expect(page.locator('#render-compatibility')).toContainText('neural denoising');
    await page.getByText('Advanced settings, scene and materials').tap();
    await expect(page.locator('#ui')).toBeVisible();
  } finally {
    await browser.close();
  }
});
