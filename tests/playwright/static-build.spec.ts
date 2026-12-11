import { expect, test } from '@playwright/test';
import { openRenderView, tapMobileNavigation } from './mobile-navigation.ts';

test.use({ hasTouch: true });

test('le build statique initialise le workbench et ouvre le script', async ({ page }) => {
  test.skip(process.env['PLAYWRIGHT_PREVIEW'] !== '1', 'Exécuter avec PLAYWRIGHT_PREVIEW=1 après build:static.');
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');
  const lights = await page.request.get('/materialx/resources/Lights/environment_map.mtlx');
  expect(lights.ok()).toBe(true);
  expect(await lights.text()).toContain('nodegraph');
  await expect(page.locator('#scene-project-button')).toBeVisible({ timeout: 30_000 });
  await tapMobileNavigation(page, '[data-panel="script"]');
  await expect(page.locator('#script-editor-panel')).toBeVisible({ timeout: 30_000 });
  const script = page.locator('#script-editor-panel');
  await expect(script.getByTestId('script-apply-material')).toBeVisible();
  await expect(script.getByTestId('script-apply')).toBeHidden();
  await openRenderView(page);
  await page.locator('#view-scene-script').tap();
  await expect(script).toBeVisible();
  for (const command of ['apply', 'debug', 'pause', 'step', 'stop']) {
    await expect(script.getByTestId(`script-${command}`)).toBeVisible();
    await expect(page.locator('#canvas-container').getByTestId(`script-${command}`)).toHaveCount(0);
  }
  const run = script.getByTestId('script-apply');
  await expect(run).toHaveCSS('flex-direction', 'column');
  await expect(run).toHaveCSS('border-radius', '10px');
  await page.setViewportSize({ width: 390, height: 844 });
  await tapMobileNavigation(page, '[data-panel="script"]');
  for (const command of ['apply', 'debug', 'pause', 'step', 'stop']) {
    await expect(script.getByTestId(`script-${command}`)).toBeVisible();
  }
  await expect(run).toHaveCSS('flex-direction', 'column');
  await expect(run).toHaveCSS('border-radius', '10px');
  expect(errors).toEqual([]);
});
