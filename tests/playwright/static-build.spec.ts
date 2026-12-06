import { expect, test } from '@playwright/test';
import { openRenderView } from './mobile-navigation.ts';

test.use({ hasTouch: true });

test('le build statique initialise le workbench et ouvre le script', async ({ page }) => {
  test.skip(process.env['PLAYWRIGHT_PREVIEW'] !== '1', 'Exécuter avec PLAYWRIGHT_PREVIEW=1 après build:static.');
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');
  const lights = await page.request.get('/materialx/resources/Lights/environment_map.mtlx');
  expect(lights.ok()).toBe(true);
  expect(await lights.text()).toContain('nodegraph');
  await expect(page.locator('#mobile-nav-toggle')).toBeVisible({ timeout: 30_000 });
  await page.locator('#mobile-nav-toggle').click();
  await page.locator('#mobile-nav [data-panel="script"]').click();
  await expect(page.locator('#script-editor-panel')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('#script-editor-panel').getByTestId('script-apply')).toHaveCount(0);
  await openRenderView(page);
  const run = page.getByTestId('script-apply');
  await expect(run).toHaveCSS('flex-direction', 'column');
  await expect(run).toHaveCSS('border-radius', '10px');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#mobile-nav-toggle').click();
  await page.locator('#mobile-nav [data-panel="script"]').click();
  await openRenderView(page);
  await expect(run).toHaveCSS('flex-direction', 'column');
  await expect(run).toHaveCSS('border-radius', '10px');
  expect(errors).toEqual([]);
});
