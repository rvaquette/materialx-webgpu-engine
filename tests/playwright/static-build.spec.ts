import { expect, test } from '@playwright/test';

test('le build statique initialise le workbench et ouvre le script', async ({ page }) => {
  test.skip(process.env['PLAYWRIGHT_PREVIEW'] !== '1', 'Exécuter avec PLAYWRIGHT_PREVIEW=1 après build:static.');
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');
  const script = page.locator('#open-script-editor');
  await expect(script).toBeVisible({ timeout: 30_000 });
  await script.click();
  await expect(page.locator('#script-editor-panel')).toBeVisible({ timeout: 30_000 });
  expect(errors).toEqual([]);
});
